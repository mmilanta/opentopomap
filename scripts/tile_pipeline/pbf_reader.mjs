// Pure Node.js streaming OSM PBF (.osm.pbf) reader — zero external dependencies.
// Reads any Geofabrik / planet .osm.pbf file in a single linear pass, filters to a
// geographic bounding box (with generous margin for cross-border polygons/lines),
// and ingests areas (closed ways + stitched multipolygons), lines, and points
// directly into OsmSpatialStore (SQLite R-Tree in EPSG:3857).
import fs from "node:fs";
import zlib from "node:zlib";
import { lonLatToMerc, mercToLat } from "./mercator.mjs";
import { AREA_RANK, areaTag, lineTag, pointKind } from "./osm_store.mjs";

// ---------- minimal protobuf wire decoder ----------
function readVarint(buf, pos) {
  let lo = 0, hi = 0, shift = 0;
  while (pos < buf.length) {
    const b = buf[pos++];
    if (shift < 28) {
      lo |= (b & 0x7f) << shift;
    } else if (shift === 28) {
      lo |= (b & 0x0f) << 28;
      hi |= (b & 0x70) >>> 4;
    } else {
      hi |= (b & 0x7f) << (shift - 32);
    }
    if (!(b & 0x80)) {
      // Exact up to 2^53 (covers all OSM IDs & nano-degrees)
      const val = (lo >>> 0) + hi * 4294967296;
      return [val, pos];
    }
    shift += 7;
  }
  throw new Error("Truncated varint");
}

function readSignedVarint64(buf, pos) {
  // ZigZag-decoded sint64 via BigInt only when > 32 bits; fast path for common small deltas.
  let b = buf[pos++];
  if (!(b & 0x80)) return [(b >>> 1) ^ -(b & 1), pos];
  let result = BigInt(b & 0x7f);
  let shift = 7n;
  while (pos < buf.length) {
    b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) {
      const signed = (result >> 1n) ^ -(result & 1n);
      return [Number(signed), pos];
    }
    shift += 7n;
  }
  throw new Error("Truncated sint64");
}

function skipField(buf, pos, wireType) {
  if (wireType === 0) return readVarint(buf, pos)[1];
  if (wireType === 1) return pos + 8;
  if (wireType === 2) {
    const [len, p] = readVarint(buf, pos);
    return p + len;
  }
  if (wireType === 5) return pos + 4;
  throw new Error(`Unsupported protobuf wireType ${wireType}`);
}

function parseBlobHeader(buf) {
  let pos = 0, type = "", datasize = 0;
  while (pos < buf.length) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3, wire = tag & 7;
    if (field === 1 && wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      type = buf.toString("utf8", p2, p2 + len);
      pos = p2 + len;
    } else if (field === 3 && wire === 0) {
      [datasize, pos] = readVarint(buf, pos);
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return { type, datasize };
}

function parseBlob(buf) {
  let pos = 0, raw = null, zlibData = null;
  while (pos < buf.length) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3, wire = tag & 7;
    if (field === 1 && wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      raw = buf.subarray(p2, p2 + len);
      pos = p2 + len;
    } else if (field === 3 && wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      zlibData = buf.subarray(p2, p2 + len);
      pos = p2 + len;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  if (raw) return raw;
  if (zlibData) return zlib.inflateSync(zlibData);
  return null;
}

function parseStringTable(buf) {
  const strings = [];
  let pos = 0;
  while (pos < buf.length) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const field = tag >>> 3, wire = tag & 7;
    if (field === 1 && wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      strings.push(buf.toString("utf8", p2, p2 + len));
      pos = p2 + len;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return strings;
}

function parsePackedSint(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const [v, p] = readSignedVarint64(buf, pos);
    out.push(v);
    pos = p;
  }
  return out;
}

function parsePackedUint(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    const [v, p] = readVarint(buf, pos);
    out.push(v);
    pos = p;
  }
  return out;
}

// ---------- geometry helpers ----------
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
        if (key(p[0]) === tail) ring = ring.concat(p.slice(1));
        else if (key(p[p.length - 1]) === tail) ring = ring.concat(p.slice(0, -1).reverse());
        else continue;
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

function parseEle(v) {
  if (v == null) return null;
  const n = parseFloat(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/**
 * Stream an .osm.pbf file and ingest all map features intersecting `bbox`
 * ([south, west, north, east]) into `store` (OsmSpatialStore).
 */
export function ingestOsmPbf(pbfPath, store, bbox, { nodePadDeg = 0.06, log = console.log } = {}) {
  const [south, west, north, east] = bbox;
  const nSouth = south - nodePadDeg, nNorth = north + nodePadDeg;
  const nWest = west - nodePadDeg, nEast = east + nodePadDeg;

  const [bMx0, bMy1] = lonLatToMerc(west, south);
  const [bMx1, bMy0] = lonLatToMerc(east, north);

  const fd = fs.openSync(pbfPath, "r");
  const fileSize = fs.fstatSync(fd).size;

  // Flat typed-array node store (16 bytes/node, zero GC pressure, no V8 2^24 Map limit).
  // OSM PBF DenseNodes are strictly ascending by ID; binary search gives O(log N) lookup.
  // If an unsorted PBF is ever encountered, we automatically build a 64-shard fallback index.
  let cap = 1 << 20;
  let nodeIds = new Float64Array(cap);
  let nodeLon = new Int32Array(cap);
  let nodeLat = new Int32Array(cap);
  let nodeCount = 0;
  let lastNodeId = -Infinity;
  let isSorted = true;
  let fallbackShards = null;

  function putNode(id, lon, lat) {
    if (nodeCount >= cap) {
      cap = Math.round(cap * 1.5);
      const ni = new Float64Array(cap); ni.set(nodeIds); nodeIds = ni;
      const nl = new Int32Array(cap); nl.set(nodeLon); nodeLon = nl;
      const na = new Int32Array(cap); na.set(nodeLat); nodeLat = na;
    }
    if (id <= lastNodeId) isSorted = false;
    lastNodeId = id;
    const idx = nodeCount++;
    nodeIds[idx] = id;
    nodeLon[idx] = Math.round(lon * 1e7);
    nodeLat[idx] = Math.round(lat * 1e7);
  }

  function findNode(id) {
    if (isSorted) {
      let lo = 0, hi = nodeCount - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const v = nodeIds[mid];
        if (v === id) return mid;
        if (v < id) lo = mid + 1;
        else hi = mid - 1;
      }
      return -1;
    }
    if (!fallbackShards) {
      fallbackShards = Array.from({ length: 64 }, () => new Map());
      for (let i = 0; i < nodeCount; i++) {
        const nid = nodeIds[i];
        fallbackShards[nid & 63].set(nid, i);
      }
    }
    const idx = fallbackShards[id & 63].get(id);
    return idx === undefined ? -1 : idx;
  }

  // Sharded Map for way geometries (supports >16M ways for continental PBFs)
  const wayShards = Array.from({ length: 32 }, () => new Map());
  const setWay = (id, pts) => wayShards[id & 31].set(id, pts);
  const getWay = (id) => wayShards[id & 31].get(id);

  const db = store.db;
  const insArea = db.prepare("INSERT OR IGNORE INTO areas (osm_id, tag, rank, area, geom) VALUES (?, ?, ?, ?, ?)");
  const insAreaIdx = db.prepare("INSERT OR IGNORE INTO areas_rtree (id, minX, maxX, minY, maxY) VALUES (?, ?, ?, ?, ?)");
  const insLine = db.prepare("INSERT OR IGNORE INTO lines (osm_id, tag, name, ref, geom) VALUES (?, ?, ?, ?, ?)");
  const insLineIdx = db.prepare("INSERT OR IGNORE INTO lines_rtree (id, minX, maxX, minY, maxY) VALUES (?, ?, ?, ?, ?)");
  const insPoint = db.prepare("INSERT OR IGNORE INTO points (osm_id, kind, name, ele, x, y) VALUES (?, ?, ?, ?, ?, ?)");
  const insPointIdx = db.prepare("INSERT OR IGNORE INTO points_rtree (id, minX, maxX, minY, maxY) VALUES (?, ?, ?, ?, ?)");

  let nAreas = 0, nLines = 0, nPoints = 0, blocks = 0;
  let filePos = 0;
  const lenBuf = Buffer.allocUnsafe(4);
  const t0 = performance.now();

  db.exec("BEGIN");
  try {
    while (filePos + 4 <= fileSize) {
      fs.readSync(fd, lenBuf, 0, 4, filePos);
      filePos += 4;
      const headerLen = lenBuf.readUInt32BE(0);
      const headerBuf = Buffer.allocUnsafe(headerLen);
      fs.readSync(fd, headerBuf, 0, headerLen, filePos);
      filePos += headerLen;

      const { type, datasize } = parseBlobHeader(headerBuf);
      if (type !== "OSMData") {
        filePos += datasize;
        continue;
      }

      const blobBuf = Buffer.allocUnsafe(datasize);
      fs.readSync(fd, blobBuf, 0, datasize, filePos);
      filePos += datasize;

      const raw = parseBlob(blobBuf);
      if (!raw) continue;
      blocks++;

      // Parse PrimitiveBlock
      let strings = [];
      let gran = 100, latOff = 0, lonOff = 0;
      const groups = [];
      let pos = 0;
      while (pos < raw.length) {
        const [tag, p1] = readVarint(raw, pos);
        pos = p1;
        const field = tag >>> 3, wire = tag & 7;
        if (field === 1 && wire === 2) {
          const [len, p2] = readVarint(raw, pos);
          strings = parseStringTable(raw.subarray(p2, p2 + len));
          pos = p2 + len;
        } else if (field === 2 && wire === 2) {
          const [len, p2] = readVarint(raw, pos);
          groups.push(raw.subarray(p2, p2 + len));
          pos = p2 + len;
        } else if (field === 17 && wire === 0) {
          [gran, pos] = readVarint(raw, pos);
        } else if (field === 19 && wire === 0) {
          [latOff, pos] = readVarint(raw, pos);
        } else if (field === 20 && wire === 0) {
          [lonOff, pos] = readVarint(raw, pos);
        } else {
          pos = skipField(raw, pos, wire);
        }
      }

      for (const grp of groups) {
        let gpos = 0;
        while (gpos < grp.length) {
          const [tag, p1] = readVarint(grp, gpos);
          gpos = p1;
          const field = tag >>> 3, wire = tag & 7;

          if (field === 2 && wire === 2) {
            // DenseNodes
            const [len, p2] = readVarint(grp, gpos);
            const sub = grp.subarray(p2, p2 + len);
            gpos = p2 + len;
            let ids = null, lats = null, lons = null, kvs = null;
            let sp = 0;
            while (sp < sub.length) {
              const [dt, dp1] = readVarint(sub, sp);
              sp = dp1;
              const df = dt >>> 3, dw = dt & 7;
              if (df === 1 && dw === 2) {
                const [dl, dp2] = readVarint(sub, sp);
                ids = parsePackedSint(sub.subarray(dp2, dp2 + dl));
                sp = dp2 + dl;
              } else if (df === 8 && dw === 2) {
                const [dl, dp2] = readVarint(sub, sp);
                lats = parsePackedSint(sub.subarray(dp2, dp2 + dl));
                sp = dp2 + dl;
              } else if (df === 9 && dw === 2) {
                const [dl, dp2] = readVarint(sub, sp);
                lons = parsePackedSint(sub.subarray(dp2, dp2 + dl));
                sp = dp2 + dl;
              } else if (df === 10 && dw === 2) {
                const [dl, dp2] = readVarint(sub, sp);
                kvs = parsePackedUint(sub.subarray(dp2, dp2 + dl));
                sp = dp2 + dl;
              } else {
                sp = skipField(sub, sp, dw);
              }
            }
            if (!ids || !lats || !lons) continue;

            let id = 0, dlat = 0, dlon = 0, kvIdx = 0;
            const n = ids.length;
            const hasKv = kvs && kvs.length > 0;
            for (let i = 0; i < n; i++) {
              id += ids[i];
              dlat += lats[i];
              dlon += lons[i];
              const lat = 1e-9 * (latOff + gran * dlat);
              const lon = 1e-9 * (lonOff + gran * dlon);

              const inPad = lat >= nSouth && lat <= nNorth && lon >= nWest && lon <= nEast;
              if (inPad) putNode(id, lon, lat);

              if (hasKv) {
                const kvStart = kvIdx;
                while (kvIdx < kvs.length && kvs[kvIdx] !== 0) kvIdx += 2;
                const kvEnd = kvIdx;
                if (kvIdx < kvs.length) kvIdx++; // skip 0 separator
                if (kvEnd > kvStart && lat >= south && lat <= north && lon >= west && lon <= east) {
                  const t = {};
                  for (let k = kvStart; k < kvEnd; k += 2) {
                    t[strings[kvs[k]]] = strings[kvs[k + 1]];
                  }
                  const kind = pointKind(t);
                  if (kind && t.name) {
                    const [x, y] = lonLatToMerc(lon, lat);
                    const res = insPoint.run(`n/${id}`, kind, t.name, parseEle(t.ele), x, y);
                    if (res.changes) {
                      insPointIdx.run(res.lastInsertRowid, x, x, y, y);
                      nPoints++;
                    }
                  }
                }
              }
            }
          } else if (field === 3 && wire === 2) {
            // Way
            const [len, p2] = readVarint(grp, gpos);
            const sub = grp.subarray(p2, p2 + len);
            gpos = p2 + len;
            let id = 0, keys = null, vals = null, refs = null;
            let sp = 0;
            while (sp < sub.length) {
              const [wt, wp1] = readVarint(sub, sp);
              sp = wp1;
              const wf = wt >>> 3, ww = wt & 7;
              if (wf === 1 && ww === 0) [id, sp] = readVarint(sub, sp);
              else if (wf === 2 && ww === 2) {
                const [wl, wp2] = readVarint(sub, sp);
                keys = parsePackedUint(sub.subarray(wp2, wp2 + wl));
                sp = wp2 + wl;
              } else if (wf === 3 && ww === 2) {
                const [wl, wp2] = readVarint(sub, sp);
                vals = parsePackedUint(sub.subarray(wp2, wp2 + wl));
                sp = wp2 + wl;
              } else if (wf === 8 && ww === 2) {
                const [wl, wp2] = readVarint(sub, sp);
                refs = parsePackedSint(sub.subarray(wp2, wp2 + wl));
                sp = wp2 + wl;
              } else {
                sp = skipField(sub, sp, ww);
              }
            }
            if (!refs || refs.length < 2) continue;

            // Resolve node coordinates (skip ways with zero nodes in our padded region)
            let nid = 0, anyFound = false, allFound = true;
            const idxs = new Int32Array(refs.length);
            const nids = new Float64Array(refs.length);
            for (let i = 0; i < refs.length; i++) {
              nid += refs[i];
              nids[i] = nid;
              const idx = findNode(nid);
              idxs[i] = idx;
              if (idx >= 0) anyFound = true;
              else allFound = false;
            }
            if (!anyFound) continue;

            const pts = [];
            for (let i = 0; i < idxs.length; i++) {
              const idx = idxs[i];
              if (idx >= 0) {
                pts.push(lonLatToMerc(nodeLon[idx] * 1e-7, nodeLat[idx] * 1e-7));
              }
            }
            if (pts.length < 2) continue;

            const bb = bboxOfRings([pts]);
            const intersectsBbox = bb[2] >= bMx0 && bb[0] <= bMx1 && bb[3] >= bMy0 && bb[1] <= bMy1;

            // Store way coords for multipolygon relation assembly (even untagged member ways!)
            setWay(id, pts);

            if (!intersectsBbox || !keys || !vals || !keys.length) continue;

            const t = {};
            for (let i = 0; i < keys.length; i++) t[strings[keys[i]]] = strings[vals[i]];

            const closed = allFound && nids.length >= 4 && nids[0] === nids[nids.length - 1];
            const at = closed && t.area !== "no" ? areaTag(t) : null;
            if (at) {
              const ring = pts.slice(0, -1);
              if (ring.length >= 3) {
                const cosLat = Math.cos((mercToLat((bb[1] + bb[3]) / 2) * Math.PI) / 180);
                const groundArea = Math.abs(ringAreaMerc(ring)) * cosLat * cosLat;
                const rank = AREA_RANK[at] ?? AREA_RANK[baseAreaTag(at)] ?? 5;
                const res = insArea.run(`w/${id}`, at, rank, groundArea, JSON.stringify([encodeFlat(ring)]));
                if (res.changes) {
                  insAreaIdx.run(res.lastInsertRowid, bb[0], bb[2], bb[1], bb[3]);
                  nAreas++;
                }
              }
              if ((t.tourism === "alpine_hut" || t.tourism === "wilderness_hut") && t.name) {
                let cx = 0, cy = 0;
                for (const [x, y] of pts) { cx += x; cy += y; }
                cx /= pts.length; cy /= pts.length;
                const res = insPoint.run(`wh/${id}`, "hut", t.name, parseEle(t.ele), cx, cy);
                if (res.changes) {
                  insPointIdx.run(res.lastInsertRowid, cx, cx, cy, cy);
                  nPoints++;
                }
              }
            }
            const lt = lineTag(t);
            if (lt && !(at && lt.startsWith("highway"))) {
              const res = insLine.run(`w/${id}`, lt, t.name ?? null, t.ref ?? null, JSON.stringify(encodeFlat(pts)));
              if (res.changes) {
                insLineIdx.run(res.lastInsertRowid, bb[0], bb[2], bb[1], bb[3]);
                nLines++;
              }
            }
          } else if (field === 4 && wire === 2) {
            // Relation (multipolygons)
            const [len, p2] = readVarint(grp, gpos);
            const sub = grp.subarray(p2, p2 + len);
            gpos = p2 + len;
            let id = 0, keys = null, vals = null, roles = null, memids = null, types = null;
            let sp = 0;
            while (sp < sub.length) {
              const [rt, rp1] = readVarint(sub, sp);
              sp = rp1;
              const rf = rt >>> 3, rw = rt & 7;
              if (rf === 1 && rw === 0) [id, sp] = readVarint(sub, sp);
              else if (rf === 2 && rw === 2) {
                const [rl, rp2] = readVarint(sub, sp);
                keys = parsePackedUint(sub.subarray(rp2, rp2 + rl));
                sp = rp2 + rl;
              } else if (rf === 3 && rw === 2) {
                const [rl, rp2] = readVarint(sub, sp);
                vals = parsePackedUint(sub.subarray(rp2, rp2 + rl));
                sp = rp2 + rl;
              } else if (rf === 8 && rw === 2) {
                const [rl, rp2] = readVarint(sub, sp);
                roles = parsePackedUint(sub.subarray(rp2, rp2 + rl));
                sp = rp2 + rl;
              } else if (rf === 9 && rw === 2) {
                const [rl, rp2] = readVarint(sub, sp);
                memids = parsePackedSint(sub.subarray(rp2, rp2 + rl));
                sp = rp2 + rl;
              } else if (rf === 10 && rw === 2) {
                const [rl, rp2] = readVarint(sub, sp);
                types = parsePackedUint(sub.subarray(rp2, rp2 + rl));
                sp = rp2 + rl;
              } else {
                sp = skipField(sub, sp, rw);
              }
            }
            if (!keys || !vals || !memids || !types) continue;
            const t = {};
            for (let i = 0; i < keys.length; i++) t[strings[keys[i]]] = strings[vals[i]];
            if (t.type !== "multipolygon") continue;
            const at = areaTag(t);
            if (!at) continue;

            const outerParts = [], innerParts = [];
            let mid = 0;
            for (let i = 0; i < memids.length; i++) {
              mid += memids[i];
              if (types[i] !== 1) continue; // 1 = WAY
              const pts = getWay(mid);
              if (!pts) continue;
              const role = roles ? strings[roles[i]] : "";
              if (role === "inner") innerParts.push(pts);
              else outerParts.push(pts);
            }
            if (!outerParts.length) continue;

            const outer = stitch(outerParts);
            const inner = stitch(innerParts);
            const rings = outer.concat(inner).filter((r) => r.length >= 3);
            if (!rings.length) continue;

            const bb = bboxOfRings(rings);
            if (bb[2] < bMx0 || bb[0] > bMx1 || bb[3] < bMy0 || bb[1] > bMy1) continue;

            const cosLat = Math.cos((mercToLat((bb[1] + bb[3]) / 2) * Math.PI) / 180);
            let areaMerc = 0;
            for (const r of outer) areaMerc += Math.abs(ringAreaMerc(r));
            for (const r of inner) areaMerc -= Math.abs(ringAreaMerc(r));
            const groundArea = Math.max(0, areaMerc) * cosLat * cosLat;
            const rank = AREA_RANK[at] ?? AREA_RANK[baseAreaTag(at)] ?? 5;

            const res = insArea.run(`r/${id}`, at, rank, groundArea, JSON.stringify(rings.map(encodeFlat)));
            if (res.changes) {
              insAreaIdx.run(res.lastInsertRowid, bb[0], bb[2], bb[1], bb[3]);
              nAreas++;
            }
          } else {
            gpos = skipField(grp, gpos, wire);
          }
        }
      }

      if (blocks % 500 === 0) {
        const pct = ((filePos / fileSize) * 100).toFixed(0);
        log(`  PBF scan ${pct}% (${nodeCount.toLocaleString()} nodes cached, ${nAreas} areas, ${nLines} lines, ${nPoints} points)...`);
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  } finally {
    fs.closeSync(fd);
  }

  const sec = ((performance.now() - t0) / 1000).toFixed(1);
  log(`Ingested ${pbfPath} in ${sec}s: +${nAreas} areas, +${nLines} lines, +${nPoints} points (${nodeCount.toLocaleString()} padded nodes)`);
}
