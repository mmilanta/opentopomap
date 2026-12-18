#!/usr/bin/env node
/**
 * Export an MBTiles archive to a compact, GitHub-Pages-ready static web directory
 * with 4K/Retina WebP tiles ({z}/{x}/{y}.webp), index.html, metadata.json, and .nojekyll.
 *
 * Uses a fast native libwebp encoder helper (compiled automatically with gcc -lwebp)
 * across parallel worker processes so 10,000+ 512x512 tiles export in ~20 seconds.
 *
 * Usage:
 *   node scripts/export_static_site.mjs --mbtiles data/dolomites_4k.mbtiles --out data/gh-pages --max-zoom 15 --quality 86
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MBTilesStore } from "./tile_pipeline/mbtiles.mjs";
import { decodePng } from "./tile_pipeline/dem_terrain.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const WEBP_ENC_C = `
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <webp/encode.h>

static int read_exact(void *buf, size_t n) {
  return fread(buf, 1, n, stdin) == n;
}

int main(int argc, char **argv) {
  float quality = (argc > 1) ? (float)atof(argv[1]) : 86.0f;
  uint32_t hdr[4]; // w, h, channels, path_len
  while (read_exact(hdr, 16)) {
    uint32_t w = hdr[0], h = hdr[1], ch = hdr[2], plen = hdr[3];
    if (!w || !h || (ch != 3 && ch != 4) || plen == 0 || plen > 65535) break;
    char *out_path = (char *)malloc(plen + 1);
    size_t pix_bytes = (size_t)w * (size_t)h * (size_t)ch;
    uint8_t *pix = (uint8_t *)malloc(pix_bytes);
    if (!out_path || !pix || !read_exact(out_path, plen) || !read_exact(pix, pix_bytes)) {
      free(out_path); free(pix); break;
    }
    out_path[plen] = '\\0';

    uint8_t *webp = NULL;
    size_t sz = (ch == 4)
      ? WebPEncodeRGBA(pix, (int)w, (int)h, (int)(w * 4), quality, &webp)
      : WebPEncodeRGB(pix, (int)w, (int)h, (int)(w * 3), quality, &webp);
    free(pix);

    uint32_t out_sz = 0;
    if (webp && sz > 0) {
      FILE *f = fopen(out_path, "wb");
      if (f) {
        fwrite(webp, 1, sz, f);
        fclose(f);
        out_sz = (uint32_t)sz;
      }
      WebPFree(webp);
    }
    free(out_path);
    fwrite(&out_sz, 4, 1, stdout);
    fflush(stdout);
  }
  return 0;
}
`;

function ensureEncoderBin() {
  const binPath = path.join(ROOT, "data", "cache", "webp_encode");
  if (!fs.existsSync(binPath)) {
    const srcPath = path.join(ROOT, "data", "cache", "webp_encode.c");
    fs.mkdirSync(path.dirname(binPath), { recursive: true });
    fs.writeFileSync(srcPath, WEBP_ENC_C);
    execFileSync("gcc", ["-O2", srcPath, "-lwebp", "-o", binPath]);
  }
  return binPath;
}

class WebpEncWorker {
  constructor(binPath, quality) {
    this.proc = spawn(binPath, [String(quality)], { stdio: ["pipe", "pipe", "inherit"] });
    this.buf = Buffer.alloc(0);
    this.queue = [];
    this.proc.stdout.on("data", (chunk) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
      while (this.buf.length >= 4 && this.queue.length) {
        const sz = this.buf.readUInt32LE(0);
        this.buf = this.buf.subarray(4);
        this.queue.shift().resolve(sz);
      }
    });
  }

  encode(width, height, channels, data, outPath) {
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      const pbuf = Buffer.from(outPath, "utf8");
      const hdr = Buffer.allocUnsafe(16);
      hdr.writeUInt32LE(width, 0);
      hdr.writeUInt32LE(height, 4);
      hdr.writeUInt32LE(channels, 8);
      hdr.writeUInt32LE(pbuf.length, 12);
      this.proc.stdin.write(hdr);
      this.proc.stdin.write(pbuf);
      this.proc.stdin.write(data);
    });
  }

  close() {
    try { this.proc.stdin.end(); } catch {}
    try { this.proc.kill("SIGTERM"); } catch {}
  }
}

function parseArgs(argv) {
  const opts = {
    mbtiles: path.join(ROOT, "data", "latemar_rosengarten_4k.mbtiles"),
    out: path.join(ROOT, "data", "gh-pages"),
    minZoom: null,
    maxZoom: null,
    centerZoom: null,
    cacheBust: "",
    quality: 86,
    workers: Math.max(2, Math.min(8, os.cpus().length)),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => argv[++i];
    if (a === "--mbtiles") opts.mbtiles = path.resolve(next());
    else if (a === "--out") opts.out = path.resolve(next());
    else if (a === "--min-zoom") opts.minZoom = Number(next());
    else if (a === "--max-zoom") opts.maxZoom = Number(next());
    else if (a === "--center-zoom") opts.centerZoom = Number(next());
    else if (a === "--cache-bust") opts.cacheBust = next();
    else if (a === "--quality") opts.quality = Number(next());
    else if (a === "--workers") opts.workers = Number(next());
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const binPath = ensureEncoderBin();
  const mb = new MBTilesStore(opts.mbtiles);
  const rawMeta = mb.getMetadata();
  if (opts.minZoom == null) opts.minZoom = Number(rawMeta.minzoom ?? 10);
  if (opts.maxZoom == null) opts.maxZoom = Number(rawMeta.maxzoom ?? 17);

  fs.rmSync(opts.out, { recursive: true, force: true });
  fs.mkdirSync(opts.out, { recursive: true });

  const keys = mb.db
    .prepare(
      "SELECT zoom_level AS z, tile_column AS x, tile_row AS tmsY FROM tiles " +
      "WHERE zoom_level >= ? AND zoom_level <= ? ORDER BY zoom_level, tile_column, tile_row"
    )
    .all(opts.minZoom, opts.maxZoom);

  console.log(
    `Exporting ${keys.length.toLocaleString()} tiles (z=${opts.minZoom}..${opts.maxZoom}) ` +
    `to WebP (q=${opts.quality}) using ${opts.workers} workers...`
  );

  // Pre-create all z/x directories once
  const dirs = new Set();
  for (const k of keys) dirs.add(path.join(opts.out, String(k.z), String(k.x)));
  for (const d of dirs) fs.mkdirSync(d, { recursive: true });

  const getStmt = mb.db.prepare(
    "SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?"
  );

  const t0 = performance.now();
  let cursor = 0;
  let done = 0;
  let totalBytes = 0;

  const workers = Array.from({ length: opts.workers }, () => new WebpEncWorker(binPath, opts.quality));

  const run = async (wIdx) => {
    const enc = workers[wIdx];
    while (cursor < keys.length) {
      const k = keys[cursor++];
      const y = (1 << k.z) - 1 - k.tmsY;
      const row = getStmt.get(k.z, k.x, k.tmsY);
      if (!row) continue;
      const img = decodePng(Buffer.from(row.tile_data));
      const outPath = path.join(opts.out, String(k.z), String(k.x), `${y}.webp`);
      const sz = await enc.encode(img.width, img.height, img.channels, img.data, outPath);
      totalBytes += sz;
      done++;
      if (done % 1000 === 0 || done === keys.length) {
        const sec = (performance.now() - t0) / 1000;
        console.log(
          `  ${done.toLocaleString()}/${keys.length.toLocaleString()} tiles ` +
          `(${(totalBytes / (1024 * 1024)).toFixed(1)} MiB, ${sec.toFixed(1)}s)`
        );
      }
    }
  };

  try {
    await Promise.all(workers.map((_, i) => run(i)));
  } finally {
    for (const w of workers) w.close();
    mb.close();
  }

  const bounds = (rawMeta.bounds || "11.50,46.33,11.68,46.46").split(",").map(Number);
  const center = (rawMeta.center || "11.59,46.395,13").split(",").map(Number);
  const round5 = (v) => Math.round(v * 1e5) / 1e5;
  const centerLon = round5(center[0]);
  const centerLat = round5(center[1]);
  const centerZ = opts.centerZoom ?? Math.min(13, opts.maxZoom);
  const tileSuffix = opts.cacheBust ? `?v=${encodeURIComponent(opts.cacheBust)}` : "";
  const hiZ = Math.min(opts.maxZoom, 16);
  const detailZ = Math.min(opts.maxZoom, 17);
  const candidatePlaces = [
    ["Overview", round5((bounds[1] + bounds[3]) / 2), round5((bounds[0] + bounds[2]) / 2), centerZ],
    ["Latemar", 46.3846, 11.573, hiZ],
    ["Latemar Labyrinth", 46.3921, 11.5830, detailZ],
    ["Karersee / Carezza", 46.4092, 11.5751, hiZ],
    ["Karerpass", 46.4046, 11.6082, Math.min(opts.maxZoom, 15)],
    ["Rotwand / Roda di Vael", 46.4254, 11.6199, hiZ],
    ["Kölner Hütte", 46.4427, 11.6120, hiZ],
    ["Gardeccia", 46.4472, 11.6401, hiZ],
    ["Obereggen", 46.3850, 11.5260, Math.min(opts.maxZoom, 15)],
  ];
  const [bw, bs, be, bn] = bounds;
  const places = candidatePlaces.filter(
    ([, lat, lon]) => lat >= bs && lat <= bn && lon >= bw && lon <= be
  );

  const metadata = {
    name: rawMeta.name || "Latemar & South Rosengarten — 4K LiDAR",
    format: "webp",
    tileSize: Number(rawMeta.tileSize || 256),
    dpr: Number(rawMeta.dpr || 2),
    minzoom: opts.minZoom,
    maxzoom: opts.maxZoom,
    maxDisplayZoom: opts.maxZoom + 1.5,
    bounds,
    center: [centerLon, centerLat, centerZ],
    tiles: [`{z}/{x}/{y}.webp${tileSuffix}`],
    attribution: rawMeta.attribution || "© OpenStreetMap contributors · Elevation Mapterhorn LiDAR",
    places,
  };

  fs.writeFileSync(path.join(opts.out, "metadata.json"), JSON.stringify(metadata, null, 2) + "\n");
  fs.copyFileSync(path.join(ROOT, "tiles", "index.html"), path.join(opts.out, "index.html"));
  fs.writeFileSync(path.join(opts.out, ".nojekyll"), "");

  const sec = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(
    `\nStatic site exported in ${sec}s -> ${path.relative(ROOT, opts.out)}/ ` +
    `(${done.toLocaleString()} WebP tiles, ${(totalBytes / (1024 * 1024)).toFixed(1)} MiB total)`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
