#!/usr/bin/env node
/**
 * Live 4K/Retina OSM Slippy Map tile server backed by an MBTiles archive + on-demand
 * metatile renderer (z=10..20) powered by Mapterhorn LiDAR elevation tiles.
 *
 * - Pre-rendered tiles (e.g. Dolomites z=10-15 at 512x512 @2x) serve in <1 ms from SQLite.
 * - Deep-zoom tiles (z=16-20) render on demand in ~60-120 ms using 3.3m Mapterhorn LiDAR
 *   and cache permanently into the MBTiles archive.
 *
 * Usage:
 *   node scripts/tile_server.mjs --mbtiles data/dolomites_4k.mbtiles --osm-db data/dolomites_osm.sqlite [--port 8766]
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  mercScale,
  tileBoundsMerc,
  tileRangeToBboxLatLon,
} from "./tile_pipeline/mercator.mjs";
import { OsmSpatialStore } from "./tile_pipeline/osm_store.mjs";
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
  const opts = {
    mbtiles: path.join(ROOT, "data", "dolomites_4k.mbtiles"),
    osmDb: path.join(ROOT, "data", "dolomites_osm.sqlite"),
    port: 8766,
    maxZoom: 20,
    dpr: 2,
    demSource: "mapterhorn",
    metaSize: 4,
    gutter: 128,
    workers: 3,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => argv[++i];
    if (a === "--mbtiles") opts.mbtiles = path.resolve(next());
    else if (a === "--osm-db") opts.osmDb = path.resolve(next());
    else if (a === "--port") opts.port = Number(next());
    else if (a === "--max-zoom") opts.maxZoom = Number(next());
    else if (a === "--dpr") opts.dpr = Number(next());
    else if (a === "--dem-source") opts.demSource = next();
    else if (a === "--workers") opts.workers = Number(next());
  }
  return opts;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

const VIEWER_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>OpenBergMap — Dolomites 4K LiDAR Tiles</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: #e6e2d9; font: 12px -apple-system, "Helvetica Neue", Arial, sans-serif; color: #2d2a26; user-select: none; }
  #viewport { position: absolute; inset: 0; overflow: hidden; cursor: grab; touch-action: none; }
  #viewport.dragging { cursor: grabbing; }
  .tile-layer { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
  .tile { position: absolute; pointer-events: none; display: block; }
  .tile-box { position: absolute; box-sizing: border-box; border: 1px solid rgba(192, 69, 59, 0.45); pointer-events: none; font: 600 10px ui-monospace, SFMono-Regular, Menlo, monospace; color: rgba(140, 38, 30, 0.85); padding: 3px 5px; text-shadow: 0 0 3px rgba(255,255,255,0.9); }
  .panel { position: absolute; background: rgba(255,255,255,0.93); border: 1px solid #ddd6ca; border-radius: 6px; box-shadow: 0 1px 4px rgba(0,0,0,0.08); z-index: 10; }
  #zoom { top: 12px; left: 12px; display: flex; flex-direction: column; overflow: hidden; }
  #zoom button { width: 32px; height: 32px; border: 0; background: none; font-size: 18px; cursor: pointer; color: #2d2a26; }
  #zoom button + button { border-top: 1px solid #e5dfd4; }
  #zoom button:hover { background: #f4f1ec; }
  #info { top: 12px; right: 12px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; max-width: 250px; }
  #info label { display: flex; gap: 6px; align-items: center; color: #5d574f; cursor: pointer; }
  #places { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
  #places button { font: 500 11px inherit; padding: 3px 6px; border-radius: 4px; border: 1px solid #d8d0c4; background: #faf8f4; color: #3a3631; cursor: pointer; }
  #places button:hover { background: #efeae0; }
  #stats { color: #8c857b; font-variant-numeric: tabular-nums; }
  #scale { bottom: 12px; left: 12px; padding: 5px 8px 6px; }
  #scale .bar { height: 5px; border: 1.5px solid #2d2a26; border-top: 0; margin-top: 2px; }
  #attrib { bottom: 0; right: 0; border-radius: 6px 0 0 0; padding: 3px 7px; font-size: 11px; color: #5d574f; }
  #attrib a { color: inherit; }
</style>
</head>
<body>
<div id="viewport"></div>
<div id="zoom" class="panel">
  <button id="zin" title="Zoom in">+</button>
  <button id="zout" title="Zoom out">−</button>
  <button id="zfit" title="Whole Dolomites">⤢</button>
</div>
<div id="info" class="panel">
  <strong style="font-size:12.5px" id="title">Dolomites 4K LiDAR Tiles</strong>
  <label><input id="showGrid" type="checkbox"> Tile grid (z/x/y)</label>
  <span id="stats">Loading…</span>
  <div id="places"></div>
</div>
<div id="scale" class="panel"><span id="scaleText"></span><div class="bar" id="scaleBar"></div></div>
<div id="attrib" class="panel">© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors · Elevation <a href="https://mapterhorn.com/attribution" target="_blank">Mapterhorn LiDAR</a></div>
<script>
(async function () {
  const WORLD = 2 * Math.PI * 6378137;
  const MAX_LAT = 85.0511287798066;
  const $ = (id) => document.getElementById(id);
  const viewport = $("viewport");

  const meta = await (await fetch("metadata.json", { cache: "no-store" })).json();
  if (meta.name) $("title").textContent = meta.name;
  const TILE = meta.tileSize || 256;
  const DPR = meta.dpr || 2;
  const BUILD = meta.buildId || Date.now();
  const MIN_Z = meta.minzoom ?? 10;
  const MAX_Z = meta.maxzoom ?? 20;
  const TEMPLATE = (meta.tiles && meta.tiles[0]) || \`{z}/{x}/{y}.png?v=\${BUILD}\`;

  const PLACES = [
    ["Whole Dolomites", 46.465, 11.96, 11],
    ["Tre Cime (z15)", 46.6187, 12.3025, 15],
    ["Tre Cime Wall (z17)", 46.6187, 12.3025, 17],
    ["Marmolada (z15)", 46.4345, 11.8655, 15],
    ["Sella / Sassolungo", 46.517, 11.795, 14],
    ["Seceda / Odle", 46.599, 11.742, 15],
    ["Rosengarten (z15)", 46.4225, 11.6225, 15],
    ["Rotwand Boulders (z18)", 46.4215, 11.6165, 18],
    ["Boulders Close (z19)", 46.4215, 11.6165, 19],
    ["Cortina / Tofane", 46.548, 12.085, 14],
    ["Pale di S. Martino", 46.275, 11.845, 14],
    ["Lago di Braies (z16)", 46.6943, 12.0854, 16],
  ];

  const lonToU = (lon) => (lon + 180) / 360;
  const latToV = (lat) => {
    const c = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
    const s = Math.sin((c * Math.PI) / 180);
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  };
  const uToLon = (u) => u * 360 - 180;
  const vToLat = (v) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI;

  const view = { u: lonToU(meta.center[0]), v: latToV(meta.center[1]), z: meta.center[2] ?? 11 };

  for (const [label, lat, lon, z] of PLACES) {
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.onclick = () => { view.v = latToV(lat); view.u = lonToU(lon); view.z = z; render(); };
    $("places").appendChild(btn);
  }

  function readHash() {
    const m = location.hash.match(/^#([\\d.]+)\\/(-?[\\d.]+)\\/(-?[\\d.]+)$/);
    if (!m) return false;
    view.z = Math.max(MIN_Z, Math.min(MAX_Z, +m[1]));
    view.v = latToV(+m[2]);
    view.u = lonToU(+m[3]);
    return true;
  }
  function writeHash() {
    history.replaceState(null, "", "#" + view.z.toFixed(2) + "/" + vToLat(view.v).toFixed(5) + "/" + uToLon(view.u).toFixed(5));
  }

  // Multi-zoom layer pool anchored to local tile origins (ox, oy) so CSS coordinates never
  // exceed Blink's 33.5M px LayoutUnit limit AND previously loaded zoom layers stay visible
  // underneath until the active zoom layer's tiles finish BOTH download and img.decode().
  const layers = new Map();
  let activeZ = null;
  let pruneToken = 0;

  function positionLayer(layer, W, H) {
    const scale = Math.pow(2, view.z - layer.z);
    const worldPx = TILE * Math.pow(2, layer.z);
    const cx = view.u * worldPx - layer.ox * TILE;
    const cy = view.v * worldPx - layer.oy * TILE;
    let tx = W / 2 - cx * scale;
    let ty = H / 2 - cy * scale;
    if (Math.abs(scale - 1) < 1e-4) {
      const snap = window.devicePixelRatio || 1;
      tx = Math.round(tx * snap) / snap;
      ty = Math.round(ty * snap) / snap;
      layer.el.style.transform = \`translate3d(\${tx}px, \${ty}px, 0)\`;
    } else {
      layer.el.style.transform = \`translate3d(\${tx}px, \${ty}px, 0) scale(\${scale})\`;
    }
  }

  function isLayerReady(layer) {
    if (!layer || !layer.tiles.size) return false;
    for (const entry of layer.tiles.values()) if (!entry.ready) return false;
    return true;
  }

  function hasAnyReady(layer) {
    for (const entry of layer.tiles.values()) if (entry.ready) return true;
    return false;
  }

  function pruneLayers() {
    const active = layers.get(activeZ);
    if (!isLayerReady(active)) return;
    const token = ++pruneToken;
    requestAnimationFrame(() => {
      if (token !== pruneToken || !isLayerReady(layers.get(activeZ))) return;
      for (const [z, layer] of layers) {
        if (z !== activeZ) {
          layer.el.remove();
          layers.delete(z);
        }
      }
    });
  }

  function render() {
    const W = viewport.clientWidth, H = viewport.clientHeight;
    // Pick ceil(view.z - 0.05) so tiles are NEVER upscaled >1.03x (always native 4K sharpness!)
    const intZ = Math.max(MIN_Z, Math.min(MAX_Z, Math.ceil(view.z - 0.05)));
    const scale = Math.pow(2, view.z - intZ);
    const n = Math.pow(2, intZ);
    const worldPx = TILE * n;

    const cxWorld = view.u * worldPx;
    const cyWorld = view.v * worldPx;
    const curTileX = Math.floor(cxWorld / TILE);
    const curTileY = Math.floor(cyWorld / TILE);

    activeZ = intZ;
    let active = layers.get(intZ);
    if (!active) {
      const el = document.createElement("div");
      el.className = "tile-layer";
      viewport.appendChild(el);
      active = { z: intZ, ox: curTileX, oy: curTileY, el, tiles: new Map() };
      layers.set(intZ, active);
    } else if (Math.abs(curTileX - active.ox) > 64 || Math.abs(curTileY - active.oy) > 64) {
      active.ox = curTileX;
      active.oy = curTileY;
      for (const entry of active.tiles.values()) {
        entry.el.style.left = ((entry.x - active.ox) * TILE) + "px";
        entry.el.style.top = ((entry.y - active.oy) * TILE) + "px";
      }
    }

    // Drop completely unloaded intermediate zoom layers so they never shadow loaded fallbacks,
    // and position every retained layer in lockstep during zoom/pan.
    for (const [z, layer] of layers) {
      if (z !== activeZ && !hasAnyReady(layer)) {
        layer.el.remove();
        layers.delete(z);
        continue;
      }
      layer.el.style.zIndex = z === activeZ ? "100" : String(50 - Math.min(49, Math.abs(z - activeZ)));
      positionLayer(layer, W, H);
    }

    const halfW = W / 2 / scale, halfH = H / 2 / scale;
    let x0 = Math.max(0, Math.floor((cxWorld - halfW) / TILE) - 1);
    let x1 = Math.min(n - 1, Math.floor((cxWorld + halfW) / TILE) + 1);
    let y0 = Math.max(0, Math.floor((cyWorld - halfH) / TILE) - 1);
    let y1 = Math.min(n - 1, Math.floor((cyWorld + halfH) / TILE) + 1);
    if (meta.bounds && meta.bounds.length === 4) {
      const [bw, bs, be, bn] = meta.bounds;
      x0 = Math.max(x0, Math.floor(lonToU(bw) * n));
      x1 = Math.min(x1, Math.floor(lonToU(be) * n));
      y0 = Math.max(y0, Math.floor(latToV(bn) * n));
      y1 = Math.min(y1, Math.floor(latToV(bs) * n));
    }

    const showGrid = $("showGrid").checked;
    const needed = new Set();

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const key = \`\${intZ}/\${x}/\${y}\`;
        needed.add(key);
        let entry = active.tiles.get(key);
        if (!entry) {
          const wrap = document.createElement("div");
          const lx = (x - active.ox) * TILE;
          const ly = (y - active.oy) * TILE;
          wrap.style.cssText = \`position:absolute;left:\${lx}px;top:\${ly}px;width:\${TILE}px;height:\${TILE}px;\`;

          const img = document.createElement("img");
          img.className = "tile";
          img.width = TILE;
          img.height = TILE;
          img.style.visibility = "hidden";

          entry = { el: wrap, x, y, ready: false };
          const markReady = () => {
            img.style.visibility = "visible";
            entry.ready = true;
            pruneLayers();
            updateStats();
          };
          img.onload = () => {
            if (img.decode) img.decode().then(markReady, markReady);
            else markReady();
          };
          img.onerror = () => {
            img.style.display = "none";
            entry.ready = true;
            pruneLayers();
            updateStats();
          };
          img.src = TEMPLATE.replace("{z}", intZ).replace("{x}", x).replace("{y}", y);
          wrap.appendChild(img);

          const box = document.createElement("div");
          box.className = "tile-box";
          box.style.width = TILE + "px";
          box.style.height = TILE + "px";
          box.textContent = key;
          box.style.display = showGrid ? "block" : "none";
          wrap.appendChild(box);

          active.el.appendChild(wrap);
          active.tiles.set(key, entry);
        } else {
          entry.el.lastChild.style.display = showGrid ? "block" : "none";
        }
      }
    }

    for (const [key, entry] of active.tiles) {
      if (!needed.has(key)) { entry.el.remove(); active.tiles.delete(key); }
    }
    pruneLayers();

    const lat = vToLat(view.v);
    const pxPerM = (TILE * Math.pow(2, view.z)) / (WORLD * Math.cos((lat * Math.PI) / 180));
    const target = 110 / pxPerM;
    const nice = [1, 2, 5].flatMap((m) => [1, 10, 100, 1000, 10000].map((e) => m * e)).sort((a, b) => a - b);
    const m = nice.filter((v) => v <= target).pop() || 1;
    $("scaleBar").style.width = (m * pxPerM) + "px";
    $("scaleText").textContent = m >= 1000 ? (m / 1000) + " km" : m + " m";
    updateStats();
    writeHash();
  }

  function updateStats() {
    const active = layers.get(activeZ);
    let pending = 0;
    if (active) for (const e of active.tiles.values()) if (!e.ready) pending++;
    const loadTxt = pending ? \` · loading \${pending}…\` : "";
    $("stats").textContent = \`z \${view.z.toFixed(1)} (z\${activeZ}, \${TILE * DPR}px @\${DPR}x)\${loadTxt}\`;
  }

  function zoomAt(dz, sx, sy) {
    const W = viewport.clientWidth, H = viewport.clientHeight;
    const newZ = Math.max(MIN_Z, Math.min(MAX_Z, view.z + dz));
    const oldW = TILE * Math.pow(2, view.z), newW = TILE * Math.pow(2, newZ);
    const uAt = view.u + (sx - W / 2) / oldW, vAt = view.v + (sy - H / 2) / oldW;
    view.z = newZ;
    view.u = uAt - (sx - W / 2) / newW; view.v = vAt - (sy - H / 2) / newW;
    render();
  }

  viewport.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = viewport.getBoundingClientRect();
    zoomAt(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0025), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  let drag = null;
  viewport.addEventListener("pointerdown", (e) => {
    viewport.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, u: view.u, v: view.v };
    viewport.classList.add("dragging");
  });
  viewport.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const world = TILE * Math.pow(2, view.z);
    view.u = drag.u - (e.clientX - drag.x) / world;
    view.v = drag.v - (e.clientY - drag.y) / world;
    render();
  });
  const endDrag = () => { drag = null; viewport.classList.remove("dragging"); };
  viewport.addEventListener("pointerup", endDrag);
  viewport.addEventListener("pointercancel", endDrag);
  viewport.addEventListener("dblclick", (e) => {
    const r = viewport.getBoundingClientRect();
    const target = Math.max(MIN_Z, Math.min(MAX_Z, Math.round(view.z) + (e.shiftKey ? -1 : 1)));
    zoomAt(target - view.z, e.clientX - r.left, e.clientY - r.top);
  });
  $("zin").onclick = () => {
    const target = Math.min(MAX_Z, Math.floor(view.z + 1e-6) + 1);
    zoomAt(target - view.z, viewport.clientWidth / 2, viewport.clientHeight / 2);
  };
  $("zout").onclick = () => {
    const target = Math.max(MIN_Z, Math.ceil(view.z - 1e-6) - 1);
    zoomAt(target - view.z, viewport.clientWidth / 2, viewport.clientHeight / 2);
  };
  $("zfit").onclick = () => { view.u = lonToU(meta.center[0]); view.v = latToV(meta.center[1]); view.z = meta.center[2] ?? 11; render(); };
  $("showGrid").addEventListener("change", render);
  window.addEventListener("resize", render);
  window.addEventListener("keydown", (e) => {
    const W = viewport.clientWidth, H = viewport.clientHeight;
    if (e.key === "+" || e.key === "=") $("zin").click();
    if (e.key === "-") $("zout").click();
    const step = 120 / (TILE * Math.pow(2, view.z));
    if (e.key === "ArrowLeft") { view.u -= step; render(); }
    if (e.key === "ArrowRight") { view.u += step; render(); }
    if (e.key === "ArrowUp") { view.v -= step; render(); }
    if (e.key === "ArrowDown") { view.v += step; render(); }
  });

  if (!readHash()) { view.u = lonToU(meta.center[0]); view.v = latToV(meta.center[1]); view.z = meta.center[2] ?? 11; }
  render();
})();
</script>
</body>
</html>`;

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const mbtiles = new MBTilesStore(opts.mbtiles);
  const store = fs.existsSync(opts.osmDb) ? new OsmSpatialStore(opts.osmDb) : null;
  const demCacheDir = path.join(ROOT, "data", "cache", opts.demSource === "mapterhorn" ? "mapterhorn" : "terrarium");
  const terrain = new TerrariumTerrain(demCacheDir, {
    source: opts.demSource,
    maxMemTiles: 512,
    log: () => {},
  });

  const rawMeta = mbtiles.getMetadata();
  const bounds = (rawMeta.bounds || "11.45,46.15,12.48,46.78").split(",").map(Number);
  const center = (rawMeta.center || "11.96,46.465,11").split(",").map(Number);
  const minzoom = Number(rawMeta.minzoom ?? 10);
  const maxzoom = store ? Math.max(Number(rawMeta.maxzoom ?? 15), opts.maxZoom) : Number(rawMeta.maxzoom ?? 15);
  const dpr = Number(rawMeta.dpr ?? opts.dpr);
  const buildId = String(Math.floor(fs.statSync(opts.mbtiles).mtimeMs));

  let renderer = null;
  let rendererReady = null;
  const inFlightMeta = new Map();

  function ensureRenderer() {
    if (!rendererReady) {
      renderer = new ChromiumTileRenderer(ROOT, { workers: opts.workers });
      rendererReady = renderer.start();
    }
    return rendererReady.then(() => renderer);
  }

  // Pre-warm headless Chromium workers on startup so the first deep zoom is instant!
  if (store) {
    ensureRenderer().catch((err) => console.error("Worker prewarm failed:", err));
  }

  async function renderOnDemand(z, x, y) {
    if (!store || z < minzoom || z > maxzoom) return null;
    const m = z >= 17 ? 2 : opts.metaSize;
    const tx0 = Math.floor(x / m) * m;
    const ty0 = Math.floor(y / m) * m;
    const key = `${z}/${tx0}/${ty0}`;

    let promise = inFlightMeta.get(key);
    if (!promise) {
      promise = (async () => {
        const r = await ensureRenderer();
        const scale = mercScale(z, 256);
        const gutterMerc = opts.gutter / scale;
        const labelBufMerc = Math.max(256, opts.gutter + 128) / scale;
        const contourBufMerc = (opts.gutter + 64) / scale;
        const minAreaSpanMerc = (z <= 10 ? 2.5 : z === 11 ? 1.8 : z <= 12 ? 1.4 : z === 13 ? 0.9 : z <= 16 ? 0.6 : 0.35) / scale;
        const demZ = z >= 16 ? 14 : z >= 13 ? 13 : Math.max(8, z);
        const contourInterval = z >= 13 ? 20 : z === 12 ? 100 : z === 11 ? 200 : 0;
        const simplifyGroundM = z <= 12 ? 4 : z >= 16 ? 0.8 : 1.2;

        const n = Math.pow(2, z);
        const metaW = Math.min(m, n - tx0);
        const metaH = Math.min(m, n - ty0);
        const tiles = [];
        for (let dy = 0; dy < metaH; dy++) {
          for (let dx = 0; dx < metaW; dx++) {
            tiles.push({ x: tx0 + dx, y: ty0 + dy, dx, dy });
          }
        }
        const [mx0, my0] = tileBoundsMerc(z, tx0, ty0);
        const [, , mx1, my1] = tileBoundsMerc(z, tx0 + metaW - 1, ty0 + metaH - 1);

        const geomBox = [mx0 - gutterMerc, my0 - gutterMerc, mx1 + gutterMerc, my1 + gutterMerc];
        const labelBox = [mx0 - labelBufMerc, my0 - labelBufMerc, mx1 + labelBufMerc, my1 + labelBufMerc];
        const terrainBox = [mx0 - contourBufMerc, my0 - contourBufMerc, mx1 + contourBufMerc, my1 + contourBufMerc];

        const { areas, lines, points } = store.queryMetatile(geomBox, labelBox, minAreaSpanMerc);
        const demPatch = await terrain.sampleGrid(terrainBox, demZ, 6, { allowFetch: false });
        const hillshade = buildNorthLitHillshade(demPatch);
        const contours = contourInterval
          ? buildContours(demPatch, { interval: contourInterval, simplifyGroundM })
          : [];
        const fallLineField = z >= 12 ? buildFallLineField(demPatch) : null;

        const res = await r.renderMetatile({
          z, tx0, ty0, metaW, metaH,
          tileSize: 256, gutter: opts.gutter, dpr,
          areas, lines, points, contours, hillshade, fallLineField, tiles,
        });

        const batch = res.tiles.map((t) => ({ x: t.x, y: t.y, buf: Buffer.from(t.pngBase64, "base64") }));
        mbtiles.putTilesBatch(z, batch);
        return batch;
      })();
      inFlightMeta.set(key, promise);
      promise.finally(() => inFlightMeta.delete(key));
    }

    await promise;
    return mbtiles.getTile(z, x, y);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = new URL(req.url, "http://127.0.0.1").pathname;

      if (urlPath === "/" || urlPath === "/dolomites" || urlPath === "/dolomites/") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(VIEWER_HTML);
        return;
      }

      if (urlPath === "/metadata.json" || urlPath === "/dolomites/metadata.json") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify({
          name: rawMeta.name || "Dolomites — 4K LiDAR",
          format: "png",
          tileSize: 256,
          dpr,
          buildId,
          minzoom,
          maxzoom,
          bounds,
          center,
          tiles: [`{z}/{x}/{y}.png?v=${buildId}`],
        }));
        return;
      }

      const m = urlPath.match(/^(?:\/dolomites)?\/(\d+)\/(\d+)\/(\d+)\.png$/);
      if (m) {
        const z = Number(m[1]), x = Number(m[2]), y = Number(m[3]);
        let buf = mbtiles.getTile(z, x, y);
        if (!buf) {
          const [ts, tw, tn, te] = tileRangeToBboxLatLon({ z, xMin: x, xMax: x, yMin: y, yMax: y });
          const inBounds = te >= bounds[0] && tw <= bounds[2] && tn >= bounds[1] && ts <= bounds[3];
          if (inBounds) {
            try { buf = await renderOnDemand(z, x, y); } catch (err) {
              console.error(`On-demand render failed for ${z}/${x}/${y}:`, err.message);
            }
          }
        }
        if (!buf) {
          res.writeHead(404);
          res.end("Tile not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=31536000, immutable",
        });
        res.end(buf);
        return;
      }

      const fp = path.join(ROOT, urlPath);
      if (fp.startsWith(ROOT) && fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        const ext = path.extname(fp);
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
        res.end(fs.readFileSync(fp));
        return;
      }

      res.writeHead(404);
      res.end("Not found");
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });

  server.listen(opts.port, "127.0.0.1", () => {
    console.log(`OpenBergMap 4K LiDAR Tile Server listening on http://127.0.0.1:${opts.port}/`);
    console.log(`  MBTiles:  ${path.relative(ROOT, opts.mbtiles)} (${mbtiles.tileCount().toLocaleString()} cached tiles)`);
    console.log(`  Format:   ${256 * dpr}x${256 * dpr}px (@${dpr}x Retina, buildId=${buildId}), DEM=${opts.demSource}`);
    console.log(`  Zooms:    z=${minzoom}..${maxzoom} (on-demand cache enabled: ${Boolean(store)})`);
  });

  const cleanup = async () => {
    server.close();
    if (renderer) await renderer.close();
    terrain.close();
    if (store) store.close();
    mbtiles.close();
    process.exit(0);
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
