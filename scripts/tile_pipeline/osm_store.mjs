// World-generic OSM data ingestion and SQLite R-Tree spatial store (EPSG:3857).
// Supports chunked Overpass API downloads for any global bbox as well as local Overpass JSON files.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { lonLatToMerc, mercToLat } from "./mercator.mjs";

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];

// Classification faithful to scripts/build_map_data.py, extended for worldwide OSM coverage.
export const AREA_KEYS = ["natural", "landuse", "landcover", "leisure", "water", "wetland"];
export const NOT_AREAS = new Set([
  "mountain_range", "valley", "ridge", "peak", "volcano", "saddle",
  "tree_row", "cliff", "earth_bank", "tree", "arete", "gorge", "spring",
]);

export const AREA_RANK = {
  "landuse=residential": 0, "landuse=commercial": 0, "landuse=retail": 0,
  "landuse=industrial": 0, "landuse=garages": 0, "landuse=construction": 0,
  "landuse=farmland": 0, "landuse=farmyard": 0, "landuse=orchard": 1, "landuse=vineyard": 1,
  "landuse=allotments": 1, "landuse=recreation_ground": 1, "landuse=village_green": 1,
  "landuse=quarry": 4, "landuse=basin": 7, "landuse=reservoir": 7,
  "landuse=winter_sports": 9, "leisure=nature_reserve": 9,
  "landuse=grass": 1, "landuse=meadow": 1, "natural=grassland": 1,
  "natural=fell": 1, "natural=heath": 1, "natural=moor": 2, "leisure=golf_course": 1,
  "leisure=park": 2, "leisure=garden": 2, "leisure=playground": 2, "leisure=common": 2,
  "leisure=pitch": 3, "leisure=stadium": 3, "leisure=sports_centre": 3, "leisure=swimming_pool": 7,
  "landuse=cemetery": 2, "landuse=greenhouse_horticulture": 2,
  "natural=scrub": 3, "natural=wetland": 4, "wetland=wet_meadow": 4, "natural=mud": 4,
  "natural=sand": 4, "natural=beach": 4,
  "natural=scree": 5, "natural=shingle": 5, "natural=bare_rock": 5, "natural=glacier": 5,
  "natural=stone": 6,
  "landuse=forest": 4, "natural=wood": 4,
  "natural=water": 7, "water=lake": 7, "water=reservoir": 7, "water=pond": 7,
  "water=river": 7, "water=canal": 7, "water=basin": 7,
  "amenity=parking": 8, "aeroway=helipad": 8,
  "building=*": 10,
};

export const LINE_KEYS = ["highway", "waterway", "aerialway", "railway", "power"];

export function areaTag(t) {
  if (t.building && t.building !== "no") return "building=*";
  for (const k of AREA_KEYS) {
    const v = t[k];
    if (v && !NOT_AREAS.has(v)) {
      let base = `${k}=${v}`;
      if (k === "water" && t.natural === "water") base = "natural=water";
      const ltMap = { needleleaf: "needleleaved", broadleaf: "broadleaved" };
      const lt = ltMap[t.leaf_type] ?? t.leaf_type;
      if (lt && (base === "landuse=forest" || base === "natural=wood")) {
        return `${base}+leaf_type=${lt}`;
      }
      return base;
    }
  }
  if (t.amenity === "parking") return "amenity=parking";
  if (t.aeroway === "helipad") return "aeroway=helipad";
  return null;
}

export function lineTag(t) {
  if (t.natural === "cliff" || t.natural === "earth_bank" || t.natural === "ridge") return `natural=${t.natural}`;
  for (const k of LINE_KEYS) {
    if (t[k]) return `${k}=${t[k]}`;
  }
  return null;
}

export function pointKind(t) {
  if (t.natural === "peak" || t.natural === "volcano") return "peak";
  if (t.natural === "saddle") return "saddle";
  if (t.tourism === "alpine_hut" || t.tourism === "wilderness_hut") return "hut";
  if (
    t.place === "city" || t.place === "town" || t.place === "suburb" ||
    t.place === "village" || t.place === "hamlet" ||
    t.place === "isolated_dwelling" || t.place === "locality"
  ) {
    return t.place;
  }
  return null;
}

function stitch(parts) {
  const key = (p) => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)}`;
  const pool = parts.filter((p) => p.length >= 2).map((p) => p.slice());
  const rings = [];
  while (pool.length) {
    let ring = pool.pop();
    while (key(ring[0]) !== key(ring[ring.length - 1])) {
      let matched = false;
      const tail = key(ring[ring.length - 1]);
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i];
        if (key(p[0]) === tail) {
          ring = ring.concat(p.slice(1));
        } else if (key(p[p.length - 1]) === tail) {
          ring = ring.concat(p.slice(0, -1).reverse());
        } else {
          continue;
        }
        pool.splice(i, 1);
        matched = true;
        break;
      }
      if (!matched) break;
    }
    if (key(ring[0]) === key(ring[ring.length - 1]) && ring.length >= 4) {
      rings.push(ring.slice(0, -1));
    }
  }
  return rings;
}

function ringAreaMerc(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  }
  return a / 2;
}

function bboxOfRings(rings) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rings) {
    for (const [x, y] of r) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return [x0, y0, x1, y1];
}

function encodeFlat(pts) {
  // Store coordinates in decimetres (0.1 Mercator m) for compact JSON and exact round-trip.
  const out = new Array(pts.length * 2);
  for (let i = 0; i < pts.length; i++) {
    out[i * 2] = Math.round(pts[i][0] * 10);
    out[i * 2 + 1] = Math.round(pts[i][1] * 10);
  }
  return out;
}

function baseAreaTag(tag) {
  const plus = tag.indexOf("+");
  return plus >= 0 ? tag.slice(0, plus) : tag;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Fetch OSM elements for any global bbox via Overpass API, splitting large bboxes into chunks.
export async function fetchOsmChunks(bbox, cacheDir, { chunkDeg = 0.09, log = console.log } = {}) {
  const [south, west, north, east] = bbox;
  fs.mkdirSync(cacheDir, { recursive: true });
  const files = [];

  // Snap chunk grid to a global lattice so neighboring runs share cached Overpass chunks.
  const lat0 = Math.floor(south / chunkDeg) * chunkDeg;
  const lon0 = Math.floor(west / chunkDeg) * chunkDeg;

  const chunks = [];
  for (let s = lat0; s < north - 1e-9; s += chunkDeg) {
    const cs = Math.max(s, south);
    const cn = Math.min(s + chunkDeg, north);
    if (cn <= cs) continue;
    for (let w = lon0; w < east - 1e-9; w += chunkDeg) {
      const cw = Math.max(w, west);
      const ce = Math.min(w + chunkDeg, east);
      if (ce <= cw) continue;
      chunks.push([cs, cw, cn, ce]);
    }
  }

  // If the entire requested bbox fits comfortably in one chunk, fetch it as one clean query.
  const toFetch = (north - south <= chunkDeg && east - west <= chunkDeg) ? [bbox] : chunks;

  for (let idx = 0; idx < toFetch.length; idx++) {
    const [s, w, n, e] = toFetch[idx];
    const tag = `${s.toFixed(4)}_${w.toFixed(4)}_${n.toFixed(4)}_${e.toFixed(4)}`;
    const outPath = path.join(cacheDir, `osm_${tag}.json`);
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 20) {
      files.push(outPath);
      continue;
    }
    const bb = `${s.toFixed(6)},${w.toFixed(6)},${n.toFixed(6)},${e.toFixed(6)}`;
    // Query only map-relevant nodes, ways, and multipolygon relations (avoids huge
    // administrative/route relations that make generic Overpass queries time out).
    const query =
      `[out:json][timeout:120];(` +
      `node["name"]["natural"~"^(peak|volcano|saddle)$"](${bb});` +
      `node["name"]["tourism"~"^(alpine_hut|wilderness_hut)$"](${bb});` +
      `node["name"]["place"~"^(city|town|suburb|village|hamlet|isolated_dwelling|locality)$"](${bb});` +
      `way["building"](${bb});` +
      `way["natural"](${bb});` +
      `way["landuse"](${bb});` +
      `way["landcover"](${bb});` +
      `way["leisure"](${bb});` +
      `way["water"](${bb});` +
      `way["wetland"](${bb});` +
      `way["amenity"="parking"](${bb});` +
      `way["aeroway"="helipad"](${bb});` +
      `way["highway"](${bb});` +
      `way["waterway"](${bb});` +
      `way["aerialway"](${bb});` +
      `way["railway"](${bb});` +
      `way["power"="line"](${bb});` +
      `relation["type"="multipolygon"]["natural"](${bb});` +
      `relation["type"="multipolygon"]["landuse"](${bb});` +
      `relation["type"="multipolygon"]["landcover"](${bb});` +
      `relation["type"="multipolygon"]["leisure"](${bb});` +
      `relation["type"="multipolygon"]["water"](${bb});` +
      `relation["type"="multipolygon"]["wetland"](${bb});` +
      `relation["type"="multipolygon"]["building"](${bb});` +
      `);out geom;`;
    log(`Fetching OSM chunk ${idx + 1}/${toFetch.length} (${bb})...`);

    let ok = false;
    let waitMs = 4000;
    for (let attempt = 0; attempt < 6 && !ok; attempt++) {
      const endpoint = OVERPASS_ENDPOINTS[attempt % OVERPASS_ENDPOINTS.length];
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "openbergmap-tiles/1.0",
          },
          body: new URLSearchParams({ data: query }),
          signal: AbortSignal.timeout(190000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (!text.trimStart().startsWith("{")) throw new Error("Non-JSON response");
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed.elements)) throw new Error("Missing elements array");
        const tmp = `${outPath}.tmp`;
        fs.writeFileSync(tmp, text);
        fs.renameSync(tmp, outPath);
        log(`  Saved ${parsed.elements.length} OSM elements -> ${path.basename(outPath)}`);
        ok = true;
      } catch (err) {
        const code = err?.cause?.code || err?.code;
        if (code === "EPERM" || code === "EACCES" || code === "ENETUNREACH") {
          throw new Error(`Network unavailable (${code}): ${err.message}`);
        }
        log(`  Overpass attempt ${attempt + 1} failed (${err.message}), retrying in ${waitMs / 1000}s...`);
        await sleep(waitMs);
        waitMs = Math.min(waitMs * 2, 30000);
      }
    }
    if (!ok) throw new Error(`Failed to fetch OSM chunk ${bb}`);
    files.push(outPath);
  }
  return files;
}

export class OsmSpatialStore {
  constructor(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

      CREATE TABLE IF NOT EXISTS areas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        osm_id TEXT UNIQUE,
        tag TEXT NOT NULL,
        rank INTEGER NOT NULL,
        area REAL NOT NULL,
        geom TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS areas_rtree USING rtree(id, minX, maxX, minY, maxY);

      CREATE TABLE IF NOT EXISTS lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        osm_id TEXT UNIQUE,
        tag TEXT NOT NULL,
        name TEXT,
        ref TEXT,
        geom TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS lines_rtree USING rtree(id, minX, maxX, minY, maxY);

      CREATE TABLE IF NOT EXISTS points (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        osm_id TEXT UNIQUE,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        ele REAL,
        x REAL NOT NULL,
        y REAL NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS points_rtree USING rtree(id, minX, maxX, minY, maxY);
    `);

    this._qAreas = this.db.prepare(`
      SELECT a.tag, a.geom, r.minX, r.minY, r.maxX, r.maxY
      FROM areas a JOIN areas_rtree r ON a.id = r.id
      WHERE r.maxX >= ? AND r.minX <= ? AND r.maxY >= ? AND r.minY <= ?
        AND ((r.maxX - r.minX) >= ? OR (r.maxY - r.minY) >= ?)
      ORDER BY a.rank ASC, a.area DESC
    `);

    this._qLines = this.db.prepare(`
      SELECT l.tag, l.name, l.ref, l.geom, r.minX, r.minY, r.maxX, r.maxY
      FROM lines l JOIN lines_rtree r ON l.id = r.id
      WHERE r.maxX >= ? AND r.minX <= ? AND r.maxY >= ? AND r.minY <= ?
    `);

    this._qPoints = this.db.prepare(`
      SELECT p.osm_id, p.kind, p.name, p.ele, p.x, p.y
      FROM points p JOIN points_rtree r ON p.id = r.id
      WHERE r.maxX >= ? AND r.minX <= ? AND r.maxY >= ? AND r.minY <= ?
    `);
  }

  close() {
    this.db.close();
  }

  counts() {
    const a = this.db.prepare("SELECT COUNT(*) AS c FROM areas").get().c;
    const l = this.db.prepare("SELECT COUNT(*) AS c FROM lines").get().c;
    const p = this.db.prepare("SELECT COUNT(*) AS c FROM points").get().c;
    return { areas: a, lines: l, points: p };
  }

  ingestOsmJsonFile(filePath, { log = () => {} } = {}) {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const els = raw.elements || [];

    const insArea = this.db.prepare(
      "INSERT OR IGNORE INTO areas (osm_id, tag, rank, area, geom) VALUES (?, ?, ?, ?, ?)"
    );
    const insAreaIdx = this.db.prepare(
      "INSERT OR IGNORE INTO areas_rtree (id, minX, maxX, minY, maxY) VALUES (?, ?, ?, ?, ?)"
    );
    const insLine = this.db.prepare(
      "INSERT OR IGNORE INTO lines (osm_id, tag, name, ref, geom) VALUES (?, ?, ?, ?, ?)"
    );
    const insLineIdx = this.db.prepare(
      "INSERT OR IGNORE INTO lines_rtree (id, minX, maxX, minY, maxY) VALUES (?, ?, ?, ?, ?)"
    );
    const insPoint = this.db.prepare(
      "INSERT OR IGNORE INTO points (osm_id, kind, name, ele, x, y) VALUES (?, ?, ?, ?, ?, ?)"
    );
    const insPointIdx = this.db.prepare(
      "INSERT OR IGNORE INTO points_rtree (id, minX, maxX, minY, maxY) VALUES (?, ?, ?, ?, ?)"
    );

    const geomPts = (g) => {
      const out = [];
      for (const p of g) {
        if (p && p.lat != null && p.lon != null) out.push(lonLatToMerc(p.lon, p.lat));
      }
      return out;
    };

    const parseEle = (v) => {
      if (v == null) return null;
      const n = parseFloat(String(v).replace(",", "."));
      return Number.isFinite(n) ? n : null;
    };

    let nA = 0, nL = 0, nP = 0;
    this.db.exec("BEGIN");
    try {
      for (const e of els) {
        const t = e.tags;
        if (!t) continue;

        if (e.type === "node") {
          const kind = pointKind(t);
          const name = t.name;
          if (kind && name && e.lat != null && e.lon != null) {
            const [x, y] = lonLatToMerc(e.lon, e.lat);
            const res = insPoint.run(`n/${e.id}`, kind, name, parseEle(t.ele), x, y);
            if (res.changes) {
              insPointIdx.run(res.lastInsertRowid, x, x, y, y);
              nP++;
            }
          }
          continue;
        }

        if (e.type === "way" && Array.isArray(e.geometry) && e.geometry.length >= 2) {
          const pts = geomPts(e.geometry);
          if (pts.length < 2) continue;
          const nodes = e.nodes || [];
          const closed = nodes.length >= 4 && nodes[0] === nodes[nodes.length - 1];
          const at = closed && t.area !== "no" ? areaTag(t) : null;
          if (at) {
            const ring = pts.slice(0, -1);
            if (ring.length >= 3) {
              const bb = bboxOfRings([ring]);
              const cosLat = Math.cos((mercToLat((bb[1] + bb[3]) / 2) * Math.PI) / 180);
              const groundArea = Math.abs(ringAreaMerc(ring)) * cosLat * cosLat;
              const rank = AREA_RANK[at] ?? AREA_RANK[baseAreaTag(at)] ?? 5;
              const res = insArea.run(
                `w/${e.id}`,
                at,
                rank,
                groundArea,
                JSON.stringify([encodeFlat(ring)])
              );
              if (res.changes) {
                insAreaIdx.run(res.lastInsertRowid, bb[0], bb[2], bb[1], bb[3]);
                nA++;
              }
            }
            if ((t.tourism === "alpine_hut" || t.tourism === "wilderness_hut") && t.name) {
              let cx = 0, cy = 0;
              for (const [x, y] of pts) { cx += x; cy += y; }
              cx /= pts.length; cy /= pts.length;
              const res = insPoint.run(`wh/${e.id}`, "hut", t.name, parseEle(t.ele), cx, cy);
              if (res.changes) {
                insPointIdx.run(res.lastInsertRowid, cx, cx, cy, cy);
                nP++;
              }
            }
          }
          const lt = lineTag(t);
          if (lt && !(at && lt.startsWith("highway"))) {
            const bb = bboxOfRings([pts]);
            const res = insLine.run(
              `w/${e.id}`,
              lt,
              t.name ?? null,
              t.ref ?? null,
              JSON.stringify(encodeFlat(pts))
            );
            if (res.changes) {
              insLineIdx.run(res.lastInsertRowid, bb[0], bb[2], bb[1], bb[3]);
              nL++;
            }
          }
          continue;
        }

        if (e.type === "relation" && t.type === "multipolygon" && Array.isArray(e.members)) {
          const at = areaTag(t);
          if (!at) continue;
          const outerParts = [];
          const innerParts = [];
          for (const m of e.members) {
            if (!Array.isArray(m.geometry) || m.geometry.length < 2) continue;
            const pts = geomPts(m.geometry);
            if (m.role === "inner") innerParts.push(pts);
            else outerParts.push(pts);
          }
          const outer = stitch(outerParts);
          const inner = stitch(innerParts);
          const rings = outer.concat(inner).filter((r) => r.length >= 3);
          if (!rings.length) continue;
          const bb = bboxOfRings(rings);
          const cosLat = Math.cos((mercToLat((bb[1] + bb[3]) / 2) * Math.PI) / 180);
          let areaMerc = 0;
          for (const r of outer) areaMerc += Math.abs(ringAreaMerc(r));
          for (const r of inner) areaMerc -= Math.abs(ringAreaMerc(r));
          const groundArea = Math.max(0, areaMerc) * cosLat * cosLat;
          const rank = AREA_RANK[at] ?? AREA_RANK[baseAreaTag(at)] ?? 5;
          const res = insArea.run(
            `r/${e.id}`,
            at,
            rank,
            groundArea,
            JSON.stringify(rings.map(encodeFlat))
          );
          if (res.changes) {
            insAreaIdx.run(res.lastInsertRowid, bb[0], bb[2], bb[1], bb[3]);
            nA++;
          }
        }
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    log(`Ingested ${path.basename(filePath)}: +${nA} areas, +${nL} lines, +${nP} points`);
  }

  queryMetatile(geomBox, labelBox, minAreaSpanMerc = 0) {
    const [gx0, gy0, gx1, gy1] = geomBox;
    const [lx0, ly0, lx1, ly1] = labelBox;

    const areas = this._qAreas.all(gx0, gx1, gy0, gy1, minAreaSpanMerc, minAreaSpanMerc).map((r) => ({
      t: r.tag,
      r: JSON.parse(r.geom),
      bb: [r.minX, r.minY, r.maxX, r.maxY],
    }));

    const lines = this._qLines.all(gx0, gx1, gy0, gy1).map((r) => ({
      t: r.tag,
      p: JSON.parse(r.geom),
      bb: [r.minX, r.minY, r.maxX, r.maxY],
      n: r.name || undefined,
      ref: r.ref || undefined,
    }));

    const points = this._qPoints.all(lx0, lx1, ly0, ly1).map((r) => ({
      id: r.osm_id,
      k: r.kind,
      n: r.name,
      e: r.ele,
      x: r.x,
      y: r.y,
    }));

    return { areas, lines, points };
  }
}
