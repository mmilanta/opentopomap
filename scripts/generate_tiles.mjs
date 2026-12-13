#!/usr/bin/env node
/**
 * Generate 4K/Retina-ready OSM-style Slippy Map raster PNG tiles ({z}/{x}/{y}.png or .mbtiles, EPSG:3857)
 * matching OpenBergMap's cartographic style for any bounding box on Earth.
 *
 * Uses Mapterhorn global 512x512 LiDAR DEM tiles (1.6m-6.6m LiDAR in Alps/Europe/US +
 * Copernicus GLO-30 worldwide) and SQLite R-Tree indexed OSM data.
 *
 * Options:
 *   --bbox S,W,N,E       Geographic bounding box (default: Rosengarten 46.395,11.575,46.450,11.670)
 *   --zoom ZMIN-ZMAX     Zoom range or comma list (default: 12-16)
 *   --out DIR            Output tile directory for loose PNGs (default: tiles)
 *   --mbtiles PATH       Write tiles into a standard MBTiles SQLite archive instead of loose PNGs
 *   --workers N          Parallel headless Chromium workers (default: auto, up to 6)
 *   --tile-size PX       Logical CSS tile size (default: 256)
 *   --dpr N              Device pixel ratio: 2 = 512x512 4K/Retina (default), 1 = 256x256
 *   --suffix STR         Optional filename suffix before .png (e.g. @2x)
 *   --meta-size N        Metatile grid size in tiles (default: 4)
 *   --gutter PX          Metatile render buffer in CSS px (default: 128)
 *   --dem-source SRC     mapterhorn (default, 512px LiDAR WebP) or terrarium (AWS 256px PNG)
 *   --dem-zoom Z|auto    DEM tile zoom level (default: auto -> 14 for z>=16, 13 for z=13..15)
 *   --osm-pbf PATH       Ingest OSM features from a local .osm.pbf extract (Geofabrik / planet)
 *   --osm-file PATH      Ingest OSM features from a local Overpass JSON file
 *   --osm-db PATH        Path to persistent SQLite R-Tree store (default: data/osm_world.sqlite)
 *   --fetch-only         Download & cache OSM + DEM data, then exit without rendering
 *   --dem-only           Download & cache DEM data only, then exit
 *   --skip-fetch         Offline render using already-cached OSM DB + DEM tiles
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  HALF_WORLD,
  WORLD_SIZE,
  bboxToTileRange,
  mercScale,
  planMetatiles,
  tileBoundsMerc,
  tileRangeToBboxLatLon,
} from "./tile_pipeline/mercator.mjs";
import { OsmSpatialStore, fetchOsmChunks } from "./tile_pipeline/osm_store.mjs";
import { ingestOsmPbf } from "./tile_pipeline/pbf_reader.mjs";
import {
  TerrariumTerrain,
  buildContours,
  buildFallLineField,
  buildNorthLitHillshade,
} from "./tile_pipeline/dem_terrain.mjs";
import { MBTilesStore } from "./tile_pipeline/mbtiles.mjs";
import { ChromiumTileRenderer } from "./tile_pipeline/renderer_host.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const defaultWorkers = Math.max(1, Math.min(6, os.cpus().length - 2));
  const opts = {
    bbox: [46.395, 11.575, 46.450, 11.670],
    zooms: [12, 13, 14, 15, 16],
    out: path.join(ROOT, "tiles"),
    mbtiles: null,
    workers: defaultWorkers,
    tileSize: 256,
    dpr: 2,
    suffix: "",
    metaSize: 4,
    gutter: 128,
    demSource: "mapterhorn",
    demZoom: "auto",
    osmPbf: null,
    osmFile: null,
    osmDb: path.join(ROOT, "data", "osm_world.sqlite"),
    fetchOnly: false,
    demOnly: false,
    skipFetch: false,
    name: "OpenBergMap",
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--bbox") {
      opts.bbox = next().split(",").map(Number);
      if (opts.bbox.length !== 4 || opts.bbox.some((v) => !Number.isFinite(v))) {
        throw new Error("--bbox must be S,W,N,E");
      }
    } else if (a === "--zoom" || a === "-z") {
      const raw = next();
      const set = new Set();
      for (const part of raw.split(",")) {
        if (part.includes("-")) {
          const [a0, a1] = part.split("-").map(Number);
          for (let z = a0; z <= a1; z++) set.add(z);
        } else {
          set.add(Number(part));
        }
      }
      opts.zooms = [...set].sort((x, y) => x - y);
    } else if (a === "--out") {
      opts.out = path.resolve(next());
    } else if (a === "--mbtiles") {
      opts.mbtiles = path.resolve(next());
    } else if (a === "--workers" || a === "-j") {
      opts.workers = Math.max(1, Number(next()));
    } else if (a === "--name") {
      opts.name = next();
    } else if (a === "--tile-size") {
      opts.tileSize = Number(next());
    } else if (a === "--dpr") {
      opts.dpr = Number(next());
    } else if (a === "--suffix") {
      opts.suffix = next();
    } else if (a === "--meta-size") {
      opts.metaSize = Number(next());
    } else if (a === "--gutter") {
      opts.gutter = Number(next());
    } else if (a === "--dem-source") {
      opts.demSource = next();
    } else if (a === "--dem-zoom") {
      const v = next();
      opts.demZoom = v === "auto" ? "auto" : Number(v);
    } else if (a === "--osm-pbf") {
      opts.osmPbf = path.resolve(next());
    } else if (a === "--osm-file") {
      opts.osmFile = path.resolve(next());
    } else if (a === "--osm-db") {
      opts.osmDb = path.resolve(next());
    } else if (a === "--fetch-only") {
      opts.fetchOnly = true;
    } else if (a === "--dem-only") {
      opts.demOnly = true;
      opts.fetchOnly = true;
    } else if (a === "--skip-fetch") {
      opts.skipFetch = true;
    } else if (a === "--help" || a === "-h") {
      console.log("See header comments in scripts/generate_tiles.mjs for usage.");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

export function chooseDemZoom(z, setting = "auto") {
  if (typeof setting === "number") return setting;
  // Mapterhorn 512px LiDAR:
  //   demZ=13 -> 6.6 m/px (sharper than TINITALY 10m) for z=13..15
  //   demZ=14 -> 3.3 m/px LiDAR for deep zoom z=16..20
  if (z >= 16) return 14;
  if (z >= 13) return 13;
  return Math.max(8, z);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const [south, west, north, east] = opts.bbox;
  const cacheDir = path.join(ROOT, "data", "cache");
  const osmCacheDir = path.join(cacheDir, "osm");
  const demCacheDir = path.join(cacheDir, opts.demSource === "mapterhorn" ? "mapterhorn" : "terrarium");

  const ranges = opts.zooms.map((z) => bboxToTileRange(south, west, north, east, z));
  let totalTiles = 0;
  for (const r of ranges) {
    const count = (r.xMax - r.xMin + 1) * (r.yMax - r.yMin + 1);
    totalTiles += count;
    console.log(`z=${r.z}: x=${r.xMin}..${r.xMax}, y=${r.yMin}..${r.yMax} (${count.toLocaleString()} tiles)`);
  }
  console.log(
    `Total requested tiles: ${totalTiles.toLocaleString()} ` +
    `(${opts.tileSize * opts.dpr}x${opts.tileSize * opts.dpr}px @${opts.dpr}x, DEM=${opts.demSource})`
  );

  let uS = south, uW = west, uN = north, uE = east;
  for (const r of ranges) {
    const [rs, rw, rn, re] = tileRangeToBboxLatLon(r);
    if (rs < uS) uS = rs;
    if (rw < uW) uW = rw;
    if (rn > uN) uN = rn;
    if (re > uE) uE = re;
  }
  const padLat = Math.max(0.01, (uN - uS) * 0.04);
  const padLon = Math.max(0.015, (uE - uW) * 0.04);
  const fetchBbox = [
    Math.max(-85, uS - padLat),
    Math.max(-180, uW - padLon),
    Math.min(85, uN + padLat),
    Math.min(180, uE + padLon),
  ];

  // 1. OSM data acquisition & spatial SQLite indexing
  let store = null;
  if (!opts.demOnly) {
    store = new OsmSpatialStore(opts.osmDb);
    if (opts.osmPbf) {
      console.log(`Ingesting OSM PBF ${opts.osmPbf} for bbox [${fetchBbox.map((v) => v.toFixed(3)).join(",")}]...`);
      ingestOsmPbf(opts.osmPbf, store, fetchBbox, { log: console.log });
    } else if (opts.osmFile) {
      store.ingestOsmJsonFile(opts.osmFile, { log: console.log });
    } else if (!opts.skipFetch) {
      const chunks = await fetchOsmChunks(fetchBbox, osmCacheDir, { log: console.log });
      for (const file of chunks) {
        store.ingestOsmJsonFile(file, { log: console.log });
      }
    }
    const counts = store.counts();
    console.log(
      `OSM spatial store ready: ${counts.areas.toLocaleString()} areas, ` +
      `${counts.lines.toLocaleString()} lines, ${counts.points.toLocaleString()} points`
    );
  }

  // 2. Global LiDAR DEM acquisition
  const terrain = new TerrariumTerrain(demCacheDir, {
    source: opts.demSource,
    maxMemTiles: 768,
    log: console.log,
  });
  const demTP = terrain.tilePx;
  if (!opts.skipFetch) {
    const seenDemZ = new Set();
    for (const range of ranges) {
      const demZ = chooseDemZoom(range.z, opts.demZoom);
      if (seenDemZ.has(demZ)) continue;
      seenDemZ.add(demZ);
      const scale = mercScale(range.z, opts.tileSize);
      const contourBufMerc = (opts.gutter + 64) / scale;
      const [mx0, my0] = tileBoundsMerc(range.z, range.xMin, range.yMin);
      const [, , mx1, my1] = tileBoundsMerc(range.z, range.xMax, range.yMax);
      const totalPx = demTP * Math.pow(2, demZ);
      const ix0 = Math.floor(((mx0 - contourBufMerc + HALF_WORLD) / WORLD_SIZE) * totalPx) - 10;
      const iy0 = Math.floor(((my0 - contourBufMerc + HALF_WORLD) / WORLD_SIZE) * totalPx) - 10;
      const ix1 = Math.ceil(((mx1 + contourBufMerc + HALF_WORLD) / WORLD_SIZE) * totalPx) + 10;
      const iy1 = Math.ceil(((my1 + contourBufMerc + HALF_WORLD) / WORLD_SIZE) * totalPx) + 10;
      await terrain.ensureTiles(
        demZ,
        Math.floor(ix0 / demTP),
        Math.floor(ix1 / demTP),
        Math.floor(iy0 / demTP),
        Math.floor(iy1 / demTP)
      );
    }
  }

  if (opts.fetchOnly) {
    terrain.close();
    if (store) store.close();
    console.log("Fetch complete (--fetch-only).");
    return;
  }

  // 3. Render metatiles in parallel headless Chromium workers
  const mbtiles = opts.mbtiles ? new MBTilesStore(opts.mbtiles) : null;
  if (!mbtiles) fs.mkdirSync(opts.out, { recursive: true });

  const renderer = new ChromiumTileRenderer(ROOT, { workers: opts.workers });
  const tStart = performance.now();
  console.log(`\nStarting ${opts.workers} parallel Chromium render workers...`);
  await renderer.start();

  let renderedTiles = 0;
  try {
    for (const range of ranges) {
      const z = range.z;
      const demZ = chooseDemZoom(z, opts.demZoom);
      const metaSize = z >= 17 ? Math.min(2, opts.metaSize) : opts.metaSize;
      const metatiles = planMetatiles(range, metaSize);
      const scale = mercScale(z, opts.tileSize);
      const gutterMerc = opts.gutter / scale;
      const labelBufMerc = Math.max(256, opts.gutter + 128) / scale;
      const contourBufMerc = (opts.gutter + 64) / scale;
      const minAreaSpanMerc = (z <= 10 ? 2.5 : z === 11 ? 1.8 : z <= 12 ? 1.4 : z === 13 ? 0.9 : z <= 16 ? 0.6 : 0.35) / scale;
      const contourInterval = z >= 13 ? 20 : z === 12 ? 100 : z === 11 ? 200 : 0;
      const simplifyGroundM = z <= 12 ? 4 : z >= 16 ? 0.8 : 1.2;

      console.log(`Rendering z=${z} (${metatiles.length} metatiles, demZ=${demZ})...`);
      const zStart = performance.now();
      let zDoneMeta = 0;
      let zDoneTiles = 0;
      let cursor = 0;

      const runWorker = async () => {
        while (cursor < metatiles.length) {
          const mt = metatiles[cursor++];
          const [mx0, my0] = tileBoundsMerc(z, mt.tx0, mt.ty0);
          const [, , mx1, my1] = tileBoundsMerc(z, mt.tx0 + mt.metaW - 1, mt.ty0 + mt.metaH - 1);

          const geomBox = [mx0 - gutterMerc, my0 - gutterMerc, mx1 + gutterMerc, my1 + gutterMerc];
          const labelBox = [mx0 - labelBufMerc, my0 - labelBufMerc, mx1 + labelBufMerc, my1 + labelBufMerc];
          const terrainBox = [mx0 - contourBufMerc, my0 - contourBufMerc, mx1 + contourBufMerc, my1 + contourBufMerc];

          const { areas, lines, points } = store.queryMetatile(geomBox, labelBox, minAreaSpanMerc);

          const demPatch = await terrain.sampleGrid(terrainBox, demZ, 6, { allowFetch: !opts.skipFetch });
          const hillshade = buildNorthLitHillshade(demPatch);
          const contours = contourInterval
            ? buildContours(demPatch, { interval: contourInterval, simplifyGroundM })
            : [];
          const fallLineField = z >= 12 ? buildFallLineField(demPatch) : null;

          const res = await renderer.renderMetatile({
            z,
            tx0: mt.tx0,
            ty0: mt.ty0,
            metaW: mt.metaW,
            metaH: mt.metaH,
            tileSize: opts.tileSize,
            gutter: opts.gutter,
            dpr: opts.dpr,
            areas,
            lines,
            points,
            contours,
            hillshade,
            fallLineField,
            tiles: mt.tiles,
          });

          if (mbtiles) {
            mbtiles.putTilesBatch(
              z,
              res.tiles.map((t) => ({ x: t.x, y: t.y, buf: Buffer.from(t.pngBase64, "base64") }))
            );
          } else {
            for (const tile of res.tiles) {
              const dir = path.join(opts.out, String(z), String(tile.x));
              fs.mkdirSync(dir, { recursive: true });
              fs.writeFileSync(
                path.join(dir, `${tile.y}${opts.suffix}.png`),
                Buffer.from(tile.pngBase64, "base64")
              );
            }
          }

          zDoneMeta++;
          zDoneTiles += res.tiles.length;
          renderedTiles += res.tiles.length;

          const step = Math.max(1, Math.min(25, Math.ceil(metatiles.length / 8)));
          if (zDoneMeta % step === 0 || zDoneMeta === metatiles.length) {
            const elapsed = (performance.now() - zStart) / 1000;
            const rate = (zDoneTiles / Math.max(0.01, elapsed)).toFixed(0);
            console.log(
              `  z=${z}: ${zDoneMeta}/${metatiles.length} metatiles ` +
              `(${zDoneTiles.toLocaleString()} tiles, ${elapsed.toFixed(1)}s, ~${rate} tiles/s)`
            );
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(opts.workers, metatiles.length) }, runWorker));
    }
  } finally {
    await renderer.close();
    terrain.close();
    store.close();
  }

  const centerLon = (west + east) / 2;
  const centerLat = (south + north) / 2;
  const centerZ = Math.min(13, opts.zooms[opts.zooms.length - 1]);
  const attrib = opts.demSource === "mapterhorn"
    ? "© OpenStreetMap contributors · Elevation Mapterhorn (LiDAR / Copernicus DEM)"
    : "© OpenStreetMap contributors · Elevation AWS Terrain Tiles (Terrarium)";

  if (mbtiles) {
    const prev = mbtiles.getMetadata();
    const minz = prev.minzoom != null ? Math.min(Number(prev.minzoom), opts.zooms[0]) : opts.zooms[0];
    const maxz = prev.maxzoom != null ? Math.max(Number(prev.maxzoom), opts.zooms[opts.zooms.length - 1]) : opts.zooms[opts.zooms.length - 1];
    mbtiles.setMetadata({
      name: opts.name,
      format: "png",
      type: "baselayer",
      version: "2.0",
      tileSize: opts.tileSize,
      dpr: opts.dpr,
      demSource: opts.demSource,
      minzoom: minz,
      maxzoom: maxz,
      bounds: `${west},${south},${east},${north}`,
      center: `${centerLon},${centerLat},${centerZ}`,
      attribution: attrib,
    });
    const szMB = (fs.statSync(opts.mbtiles).size / (1024 * 1024)).toFixed(1);
    mbtiles.close();
    const elapsed = ((performance.now() - tStart) / 1000).toFixed(1);
    console.log(
      `\nDone: generated ${renderedTiles.toLocaleString()}/${totalTiles.toLocaleString()} tiles ` +
      `in ${elapsed}s -> ${path.relative(ROOT, opts.mbtiles)} (${szMB} MiB)`
    );
  } else {
    const metadata = {
      name: opts.name,
      format: "png",
      tileSize: opts.tileSize,
      dpr: opts.dpr,
      demSource: opts.demSource,
      minzoom: opts.zooms[0],
      maxzoom: opts.zooms[opts.zooms.length - 1],
      bounds: [west, south, east, north],
      center: [centerLon, centerLat, Math.min(14, opts.zooms[opts.zooms.length - 1])],
      tiles: [`{z}/{x}/{y}${opts.suffix}.png`],
      attribution: attrib,
    };
    fs.writeFileSync(path.join(opts.out, "metadata.json"), JSON.stringify(metadata, null, 2) + "\n");
    const elapsed = ((performance.now() - tStart) / 1000).toFixed(1);
    console.log(
      `\nDone: generated ${renderedTiles.toLocaleString()}/${totalTiles.toLocaleString()} tiles ` +
      `in ${elapsed}s -> ${path.relative(ROOT, opts.out)}/`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
