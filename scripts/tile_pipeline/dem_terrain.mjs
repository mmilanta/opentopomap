// World-generic high-resolution terrain engine powered by Mapterhorn global LiDAR DEM
// (512x512 Terrarium-encoded WebP tiles: 1.6m-6.6m national LiDAR across Alps/Europe/US,
// seamlessly backed by Copernicus GLO-30 worldwide, with automatic parent-zoom fallback).
// Also supports legacy AWS Terrarium 256x256 PNG tiles.
//
// Outputs:
//   - Crisp unsmoothed north-lit Horn hillshade (matching scripts/build_contours.py)
//   - Consistently-oriented Marching Squares elevation contours (20m minor, 100m index)
//   - Smooth downhill fall-line vector field for scree dot trails
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { HALF_WORLD, WORLD_SIZE, mercToLat } from "./mercator.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");

const MAPTERHORN_URL = "https://tiles.mapterhorn.com";
const AWS_TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";

// ---------- pure-JS PNG decoder & encoder ----------
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(buf) {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("Invalid PNG signature");
  }
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idats = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idats.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
  const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0;
  if (!channels) throw new Error(`Unsupported PNG color type: ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * channels;
  const out = new Uint8Array(width * height * channels);

  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const rowOff = y * stride;
    const prevOff = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src++];
      const a = x >= channels ? out[rowOff + x - channels] : 0;
      const b = y > 0 ? out[prevOff + x] : 0;
      const c = x >= channels && y > 0 ? out[prevOff + x - channels] : 0;
      let recon;
      if (filter === 0) recon = v;
      else if (filter === 1) recon = (v + a) & 0xff;
      else if (filter === 2) recon = (v + b) & 0xff;
      else if (filter === 3) recon = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (v + paeth(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter: ${filter}`);
      out[rowOff + x] = recon;
    }
  }
  return { width, height, channels, data: out };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodePngRgba(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const dst = y * (stride + 1);
    raw[dst] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, dst + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 5 });
  return Buffer.concat([
    PNG_SIG,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- persistent fast libwebpdecoder worker ----------
class FastWebpDecoder {
  constructor() {
    this.proc = null;
    this.buf = Buffer.alloc(0);
    this.queue = [];
    this.active = null;
  }

  _ensureStarted() {
    if (this.proc) return;
    const binPath = path.join(ROOT, "data", "cache", "webp_decode");
    if (!fs.existsSync(binPath)) {
      const srcPath = path.join(__dirname, "webp_decode.c");
      fs.mkdirSync(path.dirname(binPath), { recursive: true });
      execFileSync("gcc", ["-O2", srcPath, "-lwebpdecoder", "-o", binPath]);
    }
    this.proc = spawn(binPath, [], { stdio: ["pipe", "pipe", "inherit"] });
    this.proc.stdout.on("data", (chunk) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
      this._drain();
    });
    this.proc.on("exit", () => {
      this.proc = null;
      if (this.active) {
        this.active.reject(new Error("webp_decode exited unexpectedly"));
        this.active = null;
      }
      while (this.queue.length) {
        this.queue.shift().reject(new Error("webp_decode exited unexpectedly"));
      }
    });
  }

  _drain() {
    while (this.active) {
      if (this.active.w === null) {
        if (this.buf.length < 8) return;
        this.active.w = this.buf.readUInt32LE(0);
        this.active.h = this.buf.readUInt32LE(4);
        this.buf = this.buf.subarray(8);
        if (this.active.w === 0 || this.active.h === 0) {
          const cur = this.active;
          this.active = null;
          cur.resolve(null);
          this._next();
          continue;
        }
        this.active.need = this.active.w * this.active.h * 3;
      }
      if (this.buf.length < this.active.need) return;
      const rgb = Buffer.from(this.buf.subarray(0, this.active.need));
      this.buf = this.buf.subarray(this.active.need);
      const cur = this.active;
      this.active = null;
      cur.resolve({ width: cur.w, height: cur.h, channels: 3, data: rgb });
      this._next();
    }
  }

  _next() {
    if (this.active || !this.queue.length) return;
    this._ensureStarted();
    this.active = this.queue.shift();
    const pbuf = Buffer.from(this.active.filePath, "utf8");
    const hdr = Buffer.allocUnsafe(4);
    hdr.writeUInt32LE(pbuf.length, 0);
    this.proc.stdin.write(hdr);
    this.proc.stdin.write(pbuf);
  }

  decode(filePath) {
    return new Promise((resolve, reject) => {
      this.queue.push({ filePath, w: null, h: null, need: 0, resolve, reject });
      this._next();
    });
  }

  close() {
    if (this.proc) {
      try { this.proc.stdin.end(); } catch {}
      try { this.proc.kill("SIGTERM"); } catch {}
      this.proc = null;
    }
  }
}

// ---------- Terrarium / Mapterhorn tile store ----------
export class TerrariumTerrain {
  constructor(cacheDir, { source = "mapterhorn", maxMemTiles = 512, log = console.log } = {}) {
    this.source = source;
    this.tilePx = source === "mapterhorn" ? 512 : 256;
    this.ext = source === "mapterhorn" ? "webp" : "png";
    this.baseUrl = source === "mapterhorn" ? MAPTERHORN_URL : AWS_TERRARIUM_URL;
    this.cacheDir = cacheDir;
    this.maxMemTiles = maxMemTiles;
    this.log = log;
    this.memCache = new Map();
    this.webp = source === "mapterhorn" ? new FastWebpDecoder() : null;
    fs.mkdirSync(cacheDir, { recursive: true });
  }

  close() {
    if (this.webp) this.webp.close();
  }

  _tilePath(z, x, y) {
    return path.join(this.cacheDir, String(z), String(x), `${y}.${this.ext}`);
  }

  _missPath(z, x, y) {
    return path.join(this.cacheDir, String(z), String(x), `${y}.404`);
  }

  async ensureTiles(z, xMin, xMax, yMin, yMax) {
    const n = Math.pow(2, z);
    const missing = [];
    const fallbackParents = new Set();

    for (let y = Math.max(0, yMin); y <= Math.min(n - 1, yMax); y++) {
      for (let x = xMin; x <= xMax; x++) {
        const wx = ((x % n) + n) % n;
        const fp = this._tilePath(z, wx, y);
        const mp = this._missPath(z, wx, y);
        if (fs.existsSync(fp)) continue;
        if (fs.existsSync(mp)) {
          if (z > 0) fallbackParents.add(`${wx >> 1},${y >> 1}`);
          continue;
        }
        missing.push({ z, x: wx, y, fp, mp });
      }
    }

    if (missing.length) {
      this.log(`Fetching ${missing.length} ${this.source} DEM tiles (z=${z}, ${this.tilePx}px)...`);
      const concurrency = 20;
      let cursor = 0;
      let done = 0;

      const worker = async () => {
        while (cursor < missing.length) {
          const item = missing[cursor++];
          fs.mkdirSync(path.dirname(item.fp), { recursive: true });
          const url = `${this.baseUrl}/${item.z}/${item.x}/${item.y}.${this.ext}`;
          let ok = false;
          for (let attempt = 0; attempt < 4 && !ok; attempt++) {
            try {
              const res = await fetch(url, {
                headers: { "User-Agent": "openbergmap-tiles/2.0" },
                signal: AbortSignal.timeout(30000),
              });
              if (res.status === 404) {
                fs.writeFileSync(item.mp, "");
                if (item.z > 0) fallbackParents.add(`${item.x >> 1},${item.y >> 1}`);
                ok = true;
                break;
              }
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const buf = Buffer.from(await res.arrayBuffer());
              const tmp = `${item.fp}.tmp`;
              fs.writeFileSync(tmp, buf);
              fs.renameSync(tmp, item.fp);
              ok = true;
            } catch (err) {
              if (attempt === 3) throw new Error(`Failed to fetch DEM ${url}: ${err.message}`);
              await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
            }
          }
          done++;
          if (missing.length >= 200 && (done % 400 === 0 || done === missing.length)) {
            this.log(`  DEM z=${z}: ${done}/${missing.length} tiles downloaded`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, worker));
    }

    // If any tiles at this zoom were 404 (outside regional LiDAR coverage), fetch their parent tiles.
    if (fallbackParents.size && z > 0) {
      let pxMin = Infinity, pxMax = -Infinity, pyMin = Infinity, pyMax = -Infinity;
      for (const k of fallbackParents) {
        const [px, py] = k.split(",").map(Number);
        if (px < pxMin) pxMin = px; if (px > pxMax) pxMax = px;
        if (py < pyMin) pyMin = py; if (py > pyMax) pyMax = py;
      }
      await this.ensureTiles(z - 1, pxMin, pxMax, pyMin, pyMax);
    }
  }

  async _loadTileElev(z, x, y) {
    const n = Math.pow(2, z);
    const wx = ((x % n) + n) % n;
    const cy = Math.max(0, Math.min(n - 1, y));
    const key = `${z}/${wx}/${cy}`;
    if (this.memCache.has(key)) {
      const v = this.memCache.get(key);
      this.memCache.delete(key);
      this.memCache.set(key, v);
      return v;
    }

    const TP = this.tilePx;
    const fp = this._tilePath(z, wx, cy);
    const elev = new Float32Array(TP * TP);

    if (fs.existsSync(fp)) {
      const img = this.ext === "webp"
        ? await this.webp.decode(fp)
        : decodePng(fs.readFileSync(fp));
      if (img) {
        const { width, height, channels, data } = img;
        const len = Math.min(width * height, TP * TP);
        for (let i = 0; i < len; i++) {
          const o = i * channels;
          const r = data[o], g = channels > 1 ? data[o + 1] : r, b = channels > 2 ? data[o + 2] : 0;
          elev[i] = r * 256 + g + b / 256 - 32768;
        }
      }
    } else if (z > 0) {
      // Bilinearly upsample the matching quadrant from parent tile (seamless global fallback!)
      const parent = await this._loadTileElev(z - 1, wx >> 1, cy >> 1);
      const qx = (wx & 1) * (TP >> 1);
      const qy = (cy & 1) * (TP >> 1);
      for (let py = 0; py < TP; py++) {
        const sy = qy + (py + 0.5) * 0.5 - 0.5;
        const y0 = Math.max(0, Math.min(TP - 1, Math.floor(sy)));
        const y1 = Math.min(TP - 1, y0 + 1);
        const fy = Math.max(0, Math.min(1, sy - y0));
        const r0 = y0 * TP, r1 = y1 * TP, dstRow = py * TP;
        for (let px = 0; px < TP; px++) {
          const sx = qx + (px + 0.5) * 0.5 - 0.5;
          const x0 = Math.max(0, Math.min(TP - 1, Math.floor(sx)));
          const x1 = Math.min(TP - 1, x0 + 1);
          const fx = Math.max(0, Math.min(1, sx - x0));
          const v00 = parent[r0 + x0], v10 = parent[r0 + x1];
          const v01 = parent[r1 + x0], v11 = parent[r1 + x1];
          elev[dstRow + px] =
            (v00 * (1 - fx) + v10 * fx) * (1 - fy) +
            (v01 * (1 - fx) + v11 * fx) * fy;
        }
      }
    }

    if (this.memCache.size >= this.maxMemTiles) {
      const oldest = this.memCache.keys().next().value;
      this.memCache.delete(oldest);
    }
    this.memCache.set(key, elev);
    return elev;
  }

  // Extract a globally-aligned stitched DEM patch covering Mercator bbox [mx0, my0, mx1, my1].
  async sampleGrid(bboxMerc, demZ, padPx = 8, { allowFetch = false } = {}) {
    const [mx0, my0, mx1, my1] = bboxMerc;
    const TP = this.tilePx;
    const totalPx = TP * Math.pow(2, demZ);
    const stepMerc = WORLD_SIZE / totalPx;

    const ix0 = Math.floor(((mx0 + HALF_WORLD) / WORLD_SIZE) * totalPx) - padPx;
    const iy0 = Math.floor(((my0 + HALF_WORLD) / WORLD_SIZE) * totalPx) - padPx;
    const ix1 = Math.ceil(((mx1 + HALF_WORLD) / WORLD_SIZE) * totalPx) + padPx;
    const iy1 = Math.ceil(((my1 + HALF_WORLD) / WORLD_SIZE) * totalPx) + padPx;

    const txMin = Math.floor(ix0 / TP);
    const txMax = Math.floor(ix1 / TP);
    const tyMin = Math.floor(iy0 / TP);
    const tyMax = Math.floor(iy1 / TP);
    if (allowFetch) {
      await this.ensureTiles(demZ, txMin, txMax, tyMin, tyMax);
    }

    const w = ix1 - ix0 + 1;
    const h = iy1 - iy0 + 1;
    const grid = new Float32Array(w * h);

    for (let ty = tyMin; ty <= tyMax; ty++) {
      for (let tx = txMin; tx <= txMax; tx++) {
        const tile = await this._loadTileElev(demZ, tx, ty);
        const startX = Math.max(ix0, tx * TP);
        const endX = Math.min(ix1, (tx + 1) * TP - 1);
        const startY = Math.max(iy0, ty * TP);
        const endY = Math.min(iy1, (ty + 1) * TP - 1);
        for (let gy = startY; gy <= endY; gy++) {
          const srcRow = (gy - ty * TP) * TP;
          const dstRow = (gy - iy0) * w;
          for (let gx = startX; gx <= endX; gx++) {
            grid[dstRow + (gx - ix0)] = tile[srcRow + (gx - tx * TP)];
          }
        }
      }
    }

    return {
      w,
      h,
      ix0,
      iy0,
      stepMerc,
      originMx: -HALF_WORLD + (ix0 + 0.5) * stepMerc,
      originMy: -HALF_WORLD + (iy0 + 0.5) * stepMerc,
      grid,
      isLidar: this.source === "mapterhorn",
    };
  }
}

// Gentle separable smoothing kernel (weight `wSide` on neighbors, `1 - 2*wSide` on center).
function smoothGrid(grid, w, h, passes = 1, wSide = 0.2) {
  const wMid = 1 - 2 * wSide;
  let src = grid;
  for (let p = 0; p < passes; p++) {
    const tmp = new Float32Array(w * h);
    const dst = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const xm = x > 0 ? x - 1 : x;
        const xp = x < w - 1 ? x + 1 : x;
        tmp[row + x] = wSide * src[row + xm] + wMid * src[row + x] + wSide * src[row + xp];
      }
    }
    for (let y = 0; y < h; y++) {
      const ym = (y > 0 ? y - 1 : y) * w;
      const yc = y * w;
      const yp = (y < h - 1 ? y + 1 : y) * w;
      for (let x = 0; x < w; x++) {
        dst[yc + x] = wSide * tmp[ym + x] + wMid * tmp[yc + x] + wSide * tmp[yp + x];
      }
    }
    src = dst;
  }
  return src;
}

// ---------- North-lit Horn hillshade (exact match to scripts/build_contours.py) ----------
// On high-res Mapterhorn LiDAR, runs directly on unsmoothed terrain (smoothPasses = 0)
// so every alpine pinnacle, ridge crest, gully, and cliff face renders razor-sharp.
export function buildNorthLitHillshade(patch) {
  const { w, h, stepMerc, originMx, originMy } = patch;
  const z = patch.isLidar ? patch.grid : smoothGrid(patch.grid, w, h, 1, 0.2);
  const outW = w - 2;
  const outH = h - 2;
  const rgba = new Uint8Array(outW * outH * 4);

  const zFactor = 0.85;
  const altRad = (30 * Math.PI) / 180;
  const sinAlt = Math.sin(altRad);
  const cosAlt = Math.cos(altRad);

  for (let y = 1; y < h - 1; y++) {
    const my = originMy + y * stepMerc;
    const cosLat = Math.cos((mercToLat(my) * Math.PI) / 180);
    const cellGround = stepMerc * cosLat;
    const inv8 = 1 / (8 * cellGround);

    const r0 = (y - 1) * w, r1 = y * w, r2 = (y + 1) * w;
    const outRow = (y - 1) * outW;

    for (let x = 1; x < w - 1; x++) {
      const a = z[r0 + x - 1], b = z[r0 + x], c = z[r0 + x + 1];
      const d = z[r1 + x - 1],                f = z[r1 + x + 1];
      const g = z[r2 + x - 1], hh = z[r2 + x], ii = z[r2 + x + 1];

      const dzdx = ((c + 2 * f + ii) - (a + 2 * d + g)) * inv8;
      // y increases South -> dzdy > 0 means slope faces North (lit!)
      const dzdy = ((g + 2 * hh + ii) - (a + 2 * b + c)) * inv8;

      const gx = zFactor * dzdx;
      const gy = zFactor * dzdy;
      const nDotS = (gy * cosAlt + sinAlt) / Math.sqrt(gx * gx + gy * gy + 1);
      const hs = 1 + 254 * Math.max(0, Math.min(1, nDotS));

      const o = (outRow + (x - 1)) * 4;
      if (hs < 127) {
        const t = (127 - hs) / 126;
        rgba[o] = 78;
        rgba[o + 1] = 75;
        rgba[o + 2] = 70;
        rgba[o + 3] = Math.round(88 * t);
      } else if (hs > 128) {
        const t = (hs - 128) / 127;
        rgba[o] = 255;
        rgba[o + 1] = 255;
        rgba[o + 2] = 255;
        rgba[o + 3] = Math.round(112 * t);
      }
    }
  }

  const png = encodePngRgba(outW, outH, rgba);
  const hsMx0 = originMx + 0.5 * stepMerc;
  const hsMy0 = originMy + 0.5 * stepMerc;
  const hsMx1 = hsMx0 + outW * stepMerc;
  const hsMy1 = hsMy0 + outH * stepMerc;

  return {
    dataUrl: "data:image/png;base64," + png.toString("base64"),
    boundsMerc: [hsMx0, hsMy0, hsMx1, hsMy1],
  };
}

// ---------- Seamless downhill fall-line field for scree dot trails ----------
export function buildFallLineField(patch) {
  const { w, h, stepMerc, originMx, originMy } = patch;
  const z = smoothGrid(patch.grid, w, h, patch.isLidar ? 4 : 3, 0.22);
  const stride = Math.max(1, Math.round(30 / Math.max(2, stepMerc * 0.7)));
  const cols = Math.floor((w - 2) / stride);
  const rows = Math.floor((h - 2) / stride);
  const vx = new Array(cols * rows);
  const vy = new Array(cols * rows);

  for (let r = 0; r < rows; r++) {
    const y = 1 + r * stride;
    const my = originMy + y * stepMerc;
    const cellGround = stepMerc * Math.cos((mercToLat(my) * Math.PI) / 180);
    const inv8 = 1 / (8 * cellGround);
    const r0 = (y - 1) * w, r1 = y * w, r2 = (y + 1) * w;
    for (let c = 0; c < cols; c++) {
      const x = 1 + c * stride;
      const dzdx = ((z[r0 + x + 1] + 2 * z[r1 + x + 1] + z[r2 + x + 1]) -
                    (z[r0 + x - 1] + 2 * z[r1 + x - 1] + z[r2 + x - 1])) * inv8;
      const dzdy = ((z[r2 + x - 1] + 2 * z[r2 + x] + z[r2 + x + 1]) -
                    (z[r0 + x - 1] + 2 * z[r0 + x] + z[r0 + x + 1])) * inv8;
      const mag = Math.hypot(dzdx, dzdy);
      const idx = r * cols + c;
      if (mag > 0.03) {
        vx[idx] = Math.round((-dzdx / mag) * 1000) / 1000;
        vy[idx] = Math.round((-dzdy / mag) * 1000) / 1000;
      } else {
        vx[idx] = 0;
        vy[idx] = 0;
      }
    }
  }

  return {
    mx0: originMx + stepMerc,
    my0: originMy + stepMerc,
    stepMerc: stepMerc * stride,
    cols,
    rows,
    vx,
    vy,
  };
}

// ---------- Douglas-Peucker simplification ----------
function simplifyPolyline(pts, tol) {
  if (pts.length <= 2) return pts;
  const tol2 = tol * tol;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];

  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a][0], ay = pts[a][1];
    const bx = pts[b][0], by = pts[b][1];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let maxD2 = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0], py = pts[i][1];
      let d2;
      if (len2 === 0) {
        d2 = (px - ax) * (px - ax) + (py - ay) * (py - ay);
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
        const ex = px - (ax + t * dx), ey = py - (ay + t * dy);
        d2 = ex * ex + ey * ey;
      }
      if (d2 > maxD2) { maxD2 = d2; idx = i; }
    }
    if (maxD2 > tol2 && idx > a && idx < b) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }

  const out = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

// ---------- Consistently-oriented Marching Squares contours ----------
export function buildContours(patch, { interval = 20, simplifyGroundM = 1.2 } = {}) {
  const { w, h, stepMerc, originMx, originMy } = patch;
  // Ultra-light filter on LiDAR removes 1px micro-noise/boulders while keeping sharp alpine ribs.
  const z = smoothGrid(patch.grid, w, h, 1, patch.isLidar ? 0.14 : 0.2);

  let minE = Infinity, maxE = -Infinity;
  for (let i = 0; i < z.length; i++) {
    const v = z[i];
    if (v < minE) minE = v;
    if (v > maxE) maxE = v;
  }
  if (!Number.isFinite(minE) || maxE <= minE) return [];

  const firstLevel = Math.ceil(minE / interval) * interval;
  const lastLevel = Math.floor(maxE / interval) * interval;
  const midLat = mercToLat(originMy + (h * 0.5) * stepMerc);
  const tolMerc = simplifyGroundM / Math.max(0.15, Math.cos((midLat * Math.PI) / 180));

  const contours = [];

  for (let level = firstLevel; level <= lastLevel; level += interval) {
    if (level <= 0) continue;

    const segments = [];
    const byStart = new Map();
    const edgeKey = (edge, c, r) => {
      if (edge === 0) return `h:${c},${r}`;
      if (edge === 1) return `v:${c + 1},${r}`;
      if (edge === 2) return `h:${c},${r + 1}`;
      return `v:${c},${r}`;
    };

    const edgePos = (edge, c, r, tl, tr, br, bl) => {
      if (edge === 0) {
        const t = (level - tl) / (tr - tl || 1e-6);
        return [originMx + (c + t) * stepMerc, originMy + r * stepMerc];
      }
      if (edge === 1) {
        const t = (level - tr) / (br - tr || 1e-6);
        return [originMx + (c + 1) * stepMerc, originMy + (r + t) * stepMerc];
      }
      if (edge === 2) {
        const t = (level - bl) / (br - bl || 1e-6);
        return [originMx + (c + t) * stepMerc, originMy + (r + 1) * stepMerc];
      }
      const t = (level - tl) / (bl - tl || 1e-6);
      return [originMx + c * stepMerc, originMy + (r + t) * stepMerc];
    };

    const addSeg = (eA, eB, c, r, tl, tr, br, bl) => {
      const kA = edgeKey(eA, c, r);
      const kB = edgeKey(eB, c, r);
      const seg = {
        kA,
        kB,
        pA: edgePos(eA, c, r, tl, tr, br, bl),
        pB: edgePos(eB, c, r, tl, tr, br, bl),
        used: false,
      };
      segments.push(seg);
      let list = byStart.get(kA);
      if (!list) { list = []; byStart.set(kA, list); }
      list.push(seg);
    };

    for (let r = 0; r < h - 1; r++) {
      const row0 = r * w, row1 = (r + 1) * w;
      for (let c = 0; c < w - 1; c++) {
        let tl = z[row0 + c], tr = z[row0 + c + 1];
        let bl = z[row1 + c], br = z[row1 + c + 1];
        if (tl === level) tl += 1e-4;
        if (tr === level) tr += 1e-4;
        if (bl === level) bl += 1e-4;
        if (br === level) br += 1e-4;

        const code =
          (tl > level ? 8 : 0) |
          (tr > level ? 4 : 0) |
          (br > level ? 2 : 0) |
          (bl > level ? 1 : 0);

        if (code === 0 || code === 15) continue;
        switch (code) {
          case 1:  addSeg(2, 3, c, r, tl, tr, br, bl); break;
          case 2:  addSeg(1, 2, c, r, tl, tr, br, bl); break;
          case 3:  addSeg(1, 3, c, r, tl, tr, br, bl); break;
          case 4:  addSeg(0, 1, c, r, tl, tr, br, bl); break;
          case 5: {
            const center = (tl + tr + br + bl) * 0.25;
            if (center > level) {
              addSeg(0, 3, c, r, tl, tr, br, bl);
              addSeg(2, 1, c, r, tl, tr, br, bl);
            } else {
              addSeg(0, 1, c, r, tl, tr, br, bl);
              addSeg(2, 3, c, r, tl, tr, br, bl);
            }
            break;
          }
          case 6:  addSeg(0, 2, c, r, tl, tr, br, bl); break;
          case 7:  addSeg(0, 3, c, r, tl, tr, br, bl); break;
          case 8:  addSeg(3, 0, c, r, tl, tr, br, bl); break;
          case 9:  addSeg(2, 0, c, r, tl, tr, br, bl); break;
          case 10: {
            const center = (tl + tr + br + bl) * 0.25;
            if (center > level) {
              addSeg(3, 2, c, r, tl, tr, br, bl);
              addSeg(1, 0, c, r, tl, tr, br, bl);
            } else {
              addSeg(3, 0, c, r, tl, tr, br, bl);
              addSeg(1, 2, c, r, tl, tr, br, bl);
            }
            break;
          }
          case 11: addSeg(1, 0, c, r, tl, tr, br, bl); break;
          case 12: addSeg(3, 1, c, r, tl, tr, br, bl); break;
          case 13: addSeg(2, 1, c, r, tl, tr, br, bl); break;
          case 14: addSeg(3, 2, c, r, tl, tr, br, bl); break;
        }
      }
    }

    if (!segments.length) continue;

    const hasIncoming = new Set();
    for (const s of segments) hasIncoming.add(s.kB);

    const traceChain = (startSeg) => {
      startSeg.used = true;
      const pts = [startSeg.pA, startSeg.pB];
      let curKey = startSeg.kB;
      while (true) {
        const nextList = byStart.get(curKey);
        if (!nextList) break;
        const next = nextList.find((s) => !s.used);
        if (!next) break;
        next.used = true;
        pts.push(next.pB);
        curKey = next.kB;
        if (curKey === startSeg.kA) break;
      }
      return pts;
    };

    const rawChains = [];
    for (const s of segments) {
      if (!s.used && !hasIncoming.has(s.kA)) rawChains.push(traceChain(s));
    }
    for (const s of segments) {
      if (!s.used) rawChains.push(traceChain(s));
    }

    const isIndex = level % 100 === 0;
    for (const chain of rawChains) {
      if (chain.length < 2) continue;
      const simp = simplifyPolyline(chain, tolMerc);
      if (simp.length < 2) continue;
      const flat = new Array(simp.length * 2);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < simp.length; i++) {
        const mx = simp[i][0], my = simp[i][1];
        flat[i * 2] = Math.round(mx * 10);
        flat[i * 2 + 1] = Math.round(my * 10);
        if (mx < x0) x0 = mx;
        if (mx > x1) x1 = mx;
        if (my < y0) y0 = my;
        if (my > y1) y1 = my;
      }
      contours.push({
        e: level,
        idx: isIndex ? 1 : 0,
        p: flat,
        bb: [x0, y0, x1, y1],
      });
    }
  }

  return contours;
}
