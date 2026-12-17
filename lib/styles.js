// Surface styles: how each OSM area / edge tag is painted.
//
// A style is a list of layers painted in order. All sizes are in CSS pixels at
// symbolScale = 1. Symbols are placed on a jittered grid anchored to the map origin
// (not the polygon), so they stay put while a polygon is edited, and only symbols
// that fit entirely inside the polygon are drawn: no tree is ever cut in half.

(function () {
  const PAPER = "#f8f6f0";

  // ---------- small utilities ----------
  function hash(i, j, seed) {
    let h = (i * 374761393 + j * 668265263 + seed * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function strSeed(s) {
    let h = 2166136261;
    for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return h >>> 0;
  }
  // Geometry helpers take `rings`: an array of rings, each an array of [x, y]. Filling and
  // inside tests use the even-odd rule, so inner rings of a multipolygon are holes.
  function tracePath(ctx, rings, closed = true) {
    ctx.beginPath();
    for (const ring of rings) {
      ring.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (closed) ctx.closePath();
    }
  }
  function pointInPoly(x, y, rings) {
    let inside = false;
    for (const poly of rings) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    return inside;
  }
  function distToEdges(x, y, rings, limit = Infinity) {
    let best2 = limit * limit;
    for (const poly of rings) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [ax, ay] = poly[j], [bx, by] = poly[i];
        const dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        const ex = x - ax - t * dx, ey = y - ay - t * dy, d2 = ex * ex + ey * ey;
        if (d2 < best2) best2 = d2;
      }
    }
    return Math.sqrt(best2);
  }
  function bbox(rings) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const poly of rings) for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    return { x0, y0, x1, y1 };
  }
  function signedArea(poly) {
    let a = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
    return a / 2;
  }

  let grainPattern = null;
  function grain(ctx) {
    if (!grainPattern) {
      const c = document.createElement("canvas");
      c.width = c.height = 128;
      const g = c.getContext("2d"), img = g.createImageData(128, 128), r = rng(7);
      for (let i = 0; i < img.data.length; i += 4) {
        const v = r() * 255;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v > 127 ? 255 : 0;
        img.data[i + 3] = Math.abs(v - 127) * 2;
      }
      g.putImageData(img, 0, 0);
      grainPattern = ctx.createPattern(c, "repeat");
    }
    return grainPattern;
  }

  // ---------- symbols: (ctx, x, y, size, r) where r() is a seeded random in [0,1) ----------
  const SYMBOLS = {
    tuft(ctx, x, y, s, r) {
      ctx.lineWidth = 0.7; ctx.lineCap = "round";
      ctx.beginPath();
      for (const [dx, h] of [[-0.55, 0.8], [0, 1.15], [0.55, 0.8]]) {
        ctx.moveTo(x + dx * s * 0.35, y);
        ctx.lineTo(x + dx * s + (r() - 0.5) * s * 0.2, y - h * s);
      }
      ctx.stroke();
    },
    dot(ctx, x, y, s) {
      ctx.beginPath(); ctx.arc(x, y, s, 0, Math.PI * 2); ctx.fill();
    },
    pebble(ctx, x, y, s, r) {
      ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.ellipse(x, y, s, s * (0.55 + r() * 0.3), r() * Math.PI, 0, Math.PI * 2); ctx.stroke();
    },
    boulder(ctx, x, y, s, r) {
      const n = 5 + Math.floor(r() * 3), rot = r() * Math.PI;
      ctx.beginPath();
      for (let k = 0; k < n; k++) {
        const a = rot + (k / n) * Math.PI * 2, rad = s * (0.7 + r() * 0.4);
        const px = x + Math.cos(a) * rad, py = y + Math.sin(a) * rad * 0.8;
        k ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.closePath();
      const c = ctx.fillStyle;
      ctx.fillStyle = "rgba(255,255,255,0.65)"; ctx.fill();
      ctx.fillStyle = c; ctx.lineWidth = 0.75; ctx.stroke();
      ctx.beginPath(); ctx.arc(x + s * 0.25, y + s * 0.3, s * 0.18, 0, Math.PI * 2); ctx.fill();
    },
    marsh(ctx, x, y, s) {
      ctx.lineWidth = 0.8; ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x - s, y); ctx.lineTo(x + s, y);
      ctx.moveTo(x - s * 0.6, y + s * 0.55); ctx.lineTo(x + s * 0.6, y + s * 0.55);
      ctx.moveTo(x - s * 0.25, y + s * 1.1); ctx.lineTo(x + s * 0.25, y + s * 1.1);
      ctx.stroke();
    },
    cross(ctx, x, y, s) {
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(x, y - s); ctx.lineTo(x, y + s);
      ctx.moveTo(x - s * 0.55, y - s * 0.35); ctx.lineTo(x + s * 0.55, y - s * 0.35);
      ctx.stroke();
    },
  };

  // ---------- layers ----------
  function innerStroke(ctx, poly, color, width, alpha = 1, bands = 1) {
    ctx.save();
    tracePath(ctx, poly); ctx.clip("evenodd");
    ctx.strokeStyle = color; ctx.lineJoin = "round";
    for (let b = bands; b >= 1; b--) {
      ctx.globalAlpha = alpha / bands;
      ctx.lineWidth = (width * 2 * b) / bands;
      tracePath(ctx, poly); ctx.stroke();
    }
    ctx.restore();
  }

  function teeth(ctx, rings, closed, o, k) {
    for (const ring of rings) teethRing(ctx, ring, closed, o, k);
  }
  function teethRing(ctx, poly, closed, o, k) {
    // Small triangles hanging off the right-hand side of the line (OSM: cliff drops to the right).
    const pts = closed ? [...poly, poly[0]] : poly;
    const r = rng(strSeed("teeth"));
    ctx.fillStyle = o.color;
    let carry = o.spacing * k * 0.5;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const len = Math.hypot(bx - ax, by - ay);
      if (!len) continue;
      const ux = (bx - ax) / len, uy = (by - ay) / len, nx = -uy, ny = ux;
      for (let d = carry; d < len; d += o.spacing * k) {
        const px = ax + ux * d, py = ay + uy * d;
        const L = o.length * k * (0.6 + r() * 0.8), w = o.base * k;
        ctx.beginPath();
        ctx.moveTo(px - ux * w, py - uy * w);
        ctx.lineTo(px + ux * w, py + uy * w);
        ctx.lineTo(px + nx * L + ux * w * 0.3, py + ny * L + uy * w * 0.3);
        ctx.closePath(); ctx.fill();
        carry = d + o.spacing * k - len;
      }
      if (carry < 0) carry = 0;
    }
    ctx.strokeStyle = o.color; ctx.lineWidth = o.width; ctx.lineJoin = "round";
    tracePath(ctx, [poly], closed); ctx.stroke();
  }

  // Edges bucketed into horizontal bands, so inside / distance tests on big multipolygons
  // only look at the edges near the point.
  function edgeIndex(rings, band) {
    const { y0, y1 } = bbox(rings);
    const n = Math.max(1, Math.ceil((y1 - y0) / band) + 1);
    const buckets = Array.from({ length: n }, () => []);
    for (const poly of rings) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const e = [poly[j][0], poly[j][1], poly[i][0], poly[i][1]];
        const b0 = Math.floor((Math.min(e[1], e[3]) - y0) / band), b1 = Math.floor((Math.max(e[1], e[3]) - y0) / band);
        for (let b = b0; b <= b1; b++) buckets[b].push(e);
      }
    }
    const bucket = (y) => buckets[Math.floor((y - y0) / band)] || [];
    return {
      inside(x, y) {
        let ins = false;
        for (const [ax, ay, bx, by] of bucket(y)) if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) ins = !ins;
        return ins;
      },
      near(x, y, m) { // is any edge closer than m?
        const m2 = m * m, seen = new Set();
        for (let b = Math.floor((y - m - y0) / band); b <= Math.floor((y + m - y0) / band); b++) {
          for (const e of buckets[b] || []) {
            if (seen.has(e)) continue;
            seen.add(e);
            const [ax, ay, bx, by] = e, dx = bx - ax, dy = by - ay;
            const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
            const ex = x - ax - t * dx, ey = y - ay - t * dy;
            if (ex * ex + ey * ey < m2) return true;
          }
        }
        return false;
      },
    };
  }

  // ---------- hand-drawn edges ----------
  const LIGHT = [-Math.SQRT1_2, -Math.SQRT1_2]; // light comes from the top-left

  // A seed that stays the same while the map pans or zooms: from the ring's first vertex in map units.
  function ringSeed(ring, env) {
    const sc = env.scale || 1, [ox, oy] = env.origin;
    return strSeed(`${Math.round((ring[0][0] - ox) / sc)},${Math.round((ring[0][1] - oy) / sc)},${ring.length}`);
  }
  function noise1(seed) { // smooth 1-D value noise in [0, 1]
    return (t) => {
      const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
      return hash(i, 0, seed) * (1 - u) + hash(i + 1, 0, seed) * u;
    };
  }
  // Walk a closed ring at a fixed step, giving position, tangent, outward normal and arc length.
  function walkRing(ring, rings, step, fn) {
    const n = ring.length;
    // outward side: test a point just to the left of the longest edge
    let li = 0, ll = 0;
    for (let i = 0; i < n; i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % n], l = Math.hypot(bx - ax, by - ay);
      if (l > ll) { ll = l; li = i; }
    }
    const [ax, ay] = ring[li], [bx, by] = ring[(li + 1) % n];
    const tx = (bx - ax) / ll, ty = (by - ay) / ll, e = Math.min(0.5, ll / 4);
    const leftInside = pointInPoly((ax + bx) / 2 + ty * e, (ay + by) / 2 - tx * e, rings);
    const sgn = leftInside ? -1 : 1; // multiply the left normal (ty, -tx) by sgn to point outwards
    let s = 0;
    for (let i = 0; i < n; i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % n], l = Math.hypot(bx - ax, by - ay);
      if (!l) continue;
      const ux = (bx - ax) / l, uy = (by - ay) / l, nx = uy * sgn, ny = -ux * sgn;
      for (let d = 0; d < l; d += step) fn(ax + ux * d, ay + uy * d, ux, uy, nx, ny, s + d, Math.min(step, l - d));
      s += l;
    }
  }
  // Outline drawn like an ink pen: the width wanders along the edge and swells on the shaded side.
  function inkRing(ctx, ring, rings, L, env) {
    const k = env.symbolScale, nz = noise1(ringSeed(ring, env));
    ctx.strokeStyle = L.color; ctx.lineCap = "round";
    walkRing(ring, rings, 1.5, (x, y, ux, uy, nx, ny, s, len) => {
      const shade = Math.max(0, -(nx * LIGHT[0] + ny * LIGHT[1])); // 1 on edges facing away from the light
      const w = L.width * k * (1 - L.vary / 2 + L.vary * nz(s / (6 * k))) + L.shade * k * shade * shade;
      ctx.lineWidth = Math.max(0.25, w);
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + ux * len, y + uy * len); ctx.stroke();
    });
  }
  function noise2(seed) { // smooth 2-D value noise in [0, 1]
    return (x, y) => {
      const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
      const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
      const a = hash(i, j, seed), b = hash(i + 1, j, seed), c = hash(i, j + 1, seed), d = hash(i + 1, j + 1, seed);
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    };
  }
  const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

  // Delaunay triangulation (Bowyer-Watson) of points [x, y, ...]; returns index triples.
  function delaunay(pts) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const d = Math.max(x1 - x0, y1 - y0) * 20 + 1, mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const P = [...pts, [mx - d, my - d], [mx + d, my - d], [mx, my + d]], n = pts.length;
    const circ = (a, b, c) => {
      const [ax, ay] = P[a], [bx, by] = P[b], [cx, cy] = P[c];
      const D = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by)) || 1e-12;
      const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / D;
      const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / D;
      return { a, b, c, ux, uy, r2: (ax - ux) ** 2 + (ay - uy) ** 2 };
    };
    let tris = [circ(n, n + 1, n + 2)];
    for (let i = 0; i < n; i++) {
      const [x, y] = P[i], bad = [], keep = [];
      for (const t of tris) ((x - t.ux) ** 2 + (y - t.uy) ** 2 < t.r2 ? bad : keep).push(t);
      const edges = new Map();
      for (const t of bad) for (const [u, v] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]]) {
        const key = u < v ? `${u},${v}` : `${v},${u}`;
        edges.set(key, edges.has(key) ? null : [u, v]);
      }
      for (const e of edges.values()) if (e) keep.push(circ(e[0], e[1], i));
      tris = keep;
    }
    return tris.filter((t) => t.a < n && t.b < n && t.c < n).map((t) => [t.a, t.b, t.c]);
  }

  // Paint a rock as a lit 3-D mesh. Points are spread over the rock (its outline, subdivided,
  // plus a jittered grid inside); each point gets an elevation from its distance d to the
  // outline, h = relief * sqrt(d * size), plus noise: smooth lumps and a random offset per point.
  // The points are triangulated and every triangle is painted in one flat tone, given by how
  // much it faces the light. Nothing is painted on top but the outline.
  function relief(ctx, rings, L, env) {
    const k = env.symbolScale;
    const { x0, y0, x1, y1 } = bbox(rings);
    const size = Math.min(x1 - x0, y1 - y0);
    if (size < 1.5) return;
    const seed = ringSeed(rings[0], env), r = rng(seed);
    const cell = Math.max(size * (L.spacing ?? 0.14), (L.minSpacing ?? 2.5) * k);

    // the points: outline vertices and subdivisions (height 0), then the interior grid
    const pts = [];
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length];
        const m = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / cell));
        for (let j = 0; j < m; j++) pts.push([ax + ((bx - ax) * j) / m, ay + ((by - ay) * j) / m, 0]);
      }
    }
    const lumps = [0, 1, 2].map((o) => noise2(seed + o * 101));
    const fl = 1 / (size * (L.lumpSize ?? 0.45)), lumpAmp = (L.lump ?? 0) * L.relief * size;
    const lumpAt = (x, y) => {
      let v = 0, a = 1, f = fl, norm = 0;
      for (const nz of lumps) { v += a * (nz((x - x0) * f, (y - y0) * f) - 0.5); norm += a; a *= 0.5; f *= 2.1; }
      return (v / norm) * 2 * lumpAmp;
    };
    // per-point noise: Gaussian, standard deviation `jitter` (relative to relief * size)
    const sigma = (L.jitter ?? 0.1) * L.relief * size;
    const gauss = (gx, gy) => { // Box-Muller from two hashes
      const u = Math.max(1e-9, hash(gx, gy, seed + 2)), v = hash(gx, gy, seed + 3);
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
    for (let gy = 0; y0 + gy * cell <= y1; gy++) {
      for (let gx = 0; x0 + gx * cell <= x1; gx++) {
        const x = x0 + (gx + 0.5 + (hash(gx, gy, seed) - 0.5) * 0.8) * cell;
        const y = y0 + (gy + 0.5 + (hash(gx, gy, seed + 1) - 0.5) * 0.8) * cell;
        if (!pointInPoly(x, y, rings)) continue;
        const d = distToEdges(x, y, rings);
        if (d < cell * 0.3) continue; // too close to the outline points
        const h = L.relief * Math.sqrt(d * size) + lumpAt(x, y) + gauss(gx, gy) * sigma;
        pts.push([x, y, Math.max(0, h)]);
      }
    }

    // triangulate, keep the triangles inside the rock, shade each flat
    const ll = Math.hypot(LIGHT[0], LIGHT[1], L.lightZ), lx = LIGHT[0] / ll, ly = LIGHT[1] / ll, lz = L.lightZ / ll;
    const dark = hexRgb(L.dark), light = hexRgb(L.light), [r0, r1] = L.range;
    ctx.save();
    tracePath(ctx, rings); ctx.clip("evenodd");
    ctx.lineJoin = "round"; ctx.lineWidth = 0.6; // a hairline in the face colour hides seams between faces
    for (const [a, b, c] of delaunay(pts)) {
      const A = pts[a], B = pts[b], C = pts[c];
      if (!pointInPoly((A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3, rings)) continue;
      const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
      const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const nl = Math.hypot(nx, ny, nz) || 1;
      const lambert = Math.max(0, (nx * lx + ny * ly + nz * lz) / nl);
      const t = Math.max(0, Math.min(1, (lambert - r0) / (r1 - r0)));
      const col = `rgb(${dark.map((v, i) => Math.round(v + (light[i] - v) * t)).join(",")})`;
      ctx.fillStyle = col; ctx.strokeStyle = col;
      ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.lineTo(C[0], C[1]); ctx.closePath();
      ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }

  function scatter(ctx, poly, o, env) {
    const k = env.symbolScale;
    const cell = o.spacing * k, size = o.size * k;
    const margin = size * (o.margin ?? 1.3) + 0.5;
    const seed = strSeed(o.symbol + (o.seed || ""));
    let { x0, y0, x1, y1 } = bbox(poly);
    if (env.view) { // only the visible part
      x0 = Math.max(x0, env.view[0]); y0 = Math.max(y0, env.view[1]);
      x1 = Math.min(x1, env.view[2]); y1 = Math.min(y1, env.view[3]);
      if (x0 > x1 || y0 > y1) return;
    }
    const idx = edgeIndex(poly, Math.max(cell, 8));
    const [ox, oy] = env.origin;
    const draw = SYMBOLS[o.symbol];
    ctx.fillStyle = o.color; ctx.strokeStyle = o.color;
    ctx.globalAlpha = o.alpha ?? 1;
    const jitter = o.jitter ?? 0.85;
    for (let i = Math.floor((x0 - ox) / cell) - 1; i <= Math.ceil((x1 - ox) / cell); i++) {
      for (let j = Math.floor((y0 - oy) / cell) - 1; j <= Math.ceil((y1 - oy) / cell); j++) {
        if (hash(i, j, seed + 3) > (o.keep ?? 1)) continue;
        const stagger = (o.stagger && j & 1) ? 0.5 : 0;
        const x = ox + (i + stagger + 0.5 + (hash(i, j, seed) - 0.5) * jitter) * cell;
        const y = oy + (j + 0.5 + (hash(i, j, seed + 1) - 0.5) * jitter) * cell;
        const s = size * (1 + (hash(i, j, seed + 2) - 0.5) * (o.sizeVar ?? 0.3));
        if (!idx.inside(x, y) || idx.near(x, y, margin * (s / size))) continue;
        draw(ctx, x, y, s, rng((seed ^ (i * 73856093) ^ (j * 19349663)) >>> 0), o);
      }
    }
    ctx.globalAlpha = 1;
  }

  function screeTrails(ctx, poly, style, env) {
    if (!env.fallLine) return;
    const k = env.symbolScale, cell = style.spacing * k;
    const [ox, oy] = env.origin;
    let { x0, y0, x1, y1 } = bbox(poly);
    if (env.view) {
      x0 = Math.max(x0, env.view[0]); y0 = Math.max(y0, env.view[1]);
      x1 = Math.min(x1, env.view[2]); y1 = Math.min(y1, env.view[3]);
      if (x0 > x1 || y0 > y1) return;
    }

    const seed = strSeed("scree trails");
    const directionAt = (x, y) => env.fallLine((x - ox) / env.scale, (y - oy) / env.scale);
    tracePath(ctx, poly); ctx.clip("evenodd");
    ctx.fillStyle = style.color;
    ctx.globalAlpha = style.alpha;
    ctx.beginPath();
    for (let row = Math.floor((y0 - oy) / cell) - 1; row <= Math.ceil((y1 - oy) / cell); row++) {
      for (let col = Math.floor((x0 - ox) / cell) - 1; col <= Math.ceil((x1 - ox) / cell); col++) {
        if (hash(col, row, seed) > style.keep) continue;
        const r = rng((seed ^ (col * 73856093) ^ (row * 19349663)) >>> 0);
        let x = ox + (col + 0.14 + r() * 0.72) * cell;
        let y = oy + (row + 0.14 + r() * 0.72) * cell;
        const initial = directionAt(x, y);
        if (!initial) continue;
        let [dx, dy] = initial;
        const count = 4 + Math.floor(r() * 6), step = (2.35 + r() * 0.85) * k;
        x -= dx * step * (count - 1) / 2;
        y -= dy * step * (count - 1) / 2;
        for (let i = 0; i < count; i++) {
          const next = directionAt(x, y);
          if (next) {
            const sign = dx * next[0] + dy * next[1] < 0 ? -1 : 1;
            const vx = dx * 0.45 + next[0] * sign * 0.55, vy = dy * 0.45 + next[1] * sign * 0.55;
            const length = Math.hypot(vx, vy);
            dx = vx / length; dy = vy / length;
          }
          if (r() > 0.18) {
            const along = (r() - 0.5) * k * 1.1, across = (r() - 0.5) * k * 2.2;
            const px = x + dx * along - dy * across, py = y + dy * along + dx * across;
            const radius = (0.42 + r() * (0.46 + 0.26 * i / count)) * k;
            ctx.moveTo(px + radius, py);
            ctx.arc(px, py, radius, 0, Math.PI * 2);
          }
          x += dx * step;
          y += dy * step;
        }
      }
    }
    ctx.fill();
  }

  function paintLayer(ctx, poly, L, env, closed) {
    const k = env.symbolScale;
    ctx.save();
    switch (L.type) {
      case "shadow": {
        const f = L.scaled ? k : 1;
        ctx.translate(L.dx * f, L.dy * f); ctx.fillStyle = L.color; tracePath(ctx, poly); ctx.fill("evenodd");
        break;
      }
      case "bevel": {
        // the base fill is the shaded colour; the same shape shifted towards the light, clipped to
        // the original, is the lit face, leaving a dark rim on the bottom-right edges
        const off = L.offset * k;
        tracePath(ctx, poly); ctx.clip("evenodd");
        ctx.save(); ctx.translate(-off, -off);
        ctx.fillStyle = L.light; tracePath(ctx, poly); ctx.fill("evenodd");
        ctx.restore();
        if (L.highlight) {
          // thin bright rim on the edges facing the light: stroke the outline, masked to outside
          // the shape shifted away from the light (which only leaves the top-left edges)
          ctx.save();
          ctx.beginPath(); ctx.rect(-1e5, -1e5, 2e5, 2e5);
          for (const ring of poly) { ring.forEach(([x, y], i) => (i ? ctx.lineTo(x + off, y + off) : ctx.moveTo(x + off, y + off))); ctx.closePath(); }
          ctx.clip("evenodd");
          ctx.strokeStyle = L.highlight; ctx.lineWidth = off * 1.6; ctx.lineJoin = "round";
          tracePath(ctx, poly); ctx.stroke();
          ctx.restore();
        }
        break;
      }
      case "fill":
        ctx.fillStyle = L.color; tracePath(ctx, poly); ctx.fill("evenodd");
        break;
      case "grain": {
        tracePath(ctx, poly); ctx.clip("evenodd");
        const pat = grain(ctx), sc = (L.scale || 1) * k, per = 128 * sc;
        const ox = ((env.origin[0] % per) + per) % per, oy = ((env.origin[1] % per) + per) % per;
        pat.setTransform(new DOMMatrix().translate(ox, oy).scale(sc)); // anchored to the map
        ctx.globalAlpha = L.alpha; ctx.fillStyle = pat;
        let { x0, y0, x1, y1 } = bbox(poly);
        if (env.view) { x0 = Math.max(x0, env.view[0]); y0 = Math.max(y0, env.view[1]); x1 = Math.min(x1, env.view[2]); y1 = Math.min(y1, env.view[3]); }
        if (x1 >= x0 && y1 >= y0) ctx.fillRect(x0 - 2, y0 - 2, x1 - x0 + 4, y1 - y0 + 4);
        break;
      }
      case "hatch": {
        tracePath(ctx, poly); ctx.clip("evenodd");
        let { x0, y0, x1, y1 } = bbox(poly);
        if (env.view) { x0 = Math.max(x0, env.view[0]); y0 = Math.max(y0, env.view[1]); x1 = Math.min(x1, env.view[2]); y1 = Math.min(y1, env.view[3]); }
        if (x1 < x0 || y1 < y0) break;
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, R = Math.hypot(x1 - x0, y1 - y0) / 2 + 2;
        const rad = (L.angle * Math.PI) / 180, sp = L.spacing * k;
        // Project (cx - ox, cy - oy) onto hatch normal in float64 so global origins stay exact.
        const ny = -(cx - env.origin[0]) * Math.sin(rad) + (cy - env.origin[1]) * Math.cos(rad);
        const shift = ((ny % sp) + sp) % sp;
        ctx.translate(cx, cy); ctx.rotate(rad);
        ctx.strokeStyle = L.color; ctx.lineWidth = L.width; ctx.globalAlpha = L.alpha ?? 1;
        if (L.dash) ctx.setLineDash(L.dash);
        ctx.beginPath();
        for (let y = Math.floor((-R - shift) / sp) * sp - shift; y <= R; y += sp) { ctx.moveTo(-R, y); ctx.lineTo(R, y); }
        ctx.stroke();
        break;
      }
      case "symbols":
        scatter(ctx, poly, L, env);
        break;
      case "scree-trails":
        screeTrails(ctx, poly, L, env);
        break;
      case "inner":
        innerStroke(ctx, poly, L.color, L.width * k, L.alpha ?? 1, L.bands ?? 1);
        break;
      case "outline":
        ctx.strokeStyle = L.color; ctx.lineWidth = L.width; ctx.lineJoin = "round"; ctx.lineCap = "round";
        if (L.dash) ctx.setLineDash(L.dash.map((d) => d * k));
        ctx.globalAlpha = L.alpha ?? 1;
        tracePath(ctx, poly, closed); ctx.stroke();
        break;
      case "teeth":
        teeth(ctx, poly, closed, L, k);
        break;
      case "cliff-ink":
        window.RockContours.paintCliff(ctx, poly, env, closed);
        break;
      case "ridge-ink":
        window.RockContours.paintRidge(ctx, poly, env, closed);
        break;
      case "ink":
        for (const ring of poly) inkRing(ctx, ring, poly, L, env);
        break;
      case "relief":
        relief(ctx, poly, L, env);
        break;
      case "label": {
        const { x0, y0, x1, y1 } = bbox(poly);
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, fs = L.size * k;
        if (pointInPoly(cx, cy, poly) && distToEdges(cx, cy, poly) > fs * 0.8) {
          ctx.font = `700 ${fs}px "Helvetica Neue", Arial, sans-serif`;
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillStyle = L.color; ctx.fillText(L.text, cx, cy + 0.5);
        }
        break;
      }
    }
    ctx.restore();
  }

  // ---------- the styles ----------
  const forest = [{ type: "fill", color: "#c7dca6" }];
  const rockGround = { type: "fill", color: "#eeebe5" };
  const water = [
    { type: "fill", color: "#aed6ef" },
    { type: "inner", color: "#82bde3", width: 5, alpha: 0.6, bands: 4 },
    { type: "outline", color: "#4a92c6", width: 0.9 },
  ];

  const STYLES = {
    "landuse=forest": forest,
    "landuse=forest+leaf_type=needleleaved": forest,
    "landuse=forest+leaf_type=broadleaved": forest,
    "landuse=forest+leaf_type=mixed": forest,
    "natural=wood": forest,
    "natural=wood+leaf_type=needleleaved": forest,
    "natural=scrub": [{ type: "fill", color: "#d9e6c0" }],
    "natural=fell": [{ type: "fill", color: "#eef0d9" }],
    "natural=grassland": [{ type: "fill", color: "#e6efcf" }],
    "landuse=meadow": [{ type: "fill", color: "#e1eec6" }],
    "landuse=grass": [{ type: "fill", color: "#dcebc2" }],
    "natural=scree": [
      rockGround,
      { type: "grain", alpha: 0.05 },
      { type: "symbols", symbol: "dot", color: "#8f8a82", spacing: 4.5, size: 0.5, sizeVar: 0.8, keep: 0.75, margin: 1 },
      { type: "symbols", symbol: "dot", color: "#827c74", spacing: 12, size: 1.1, sizeVar: 0.6, keep: 0.45, seed: "big" },
      { type: "scree-trails", color: "#797269", alpha: 0.78, spacing: 14, keep: 0.71 },
    ],
    "natural=shingle": [
      { type: "fill", color: "#efebe2" },
      { type: "symbols", symbol: "pebble", color: "#a2998b", spacing: 6.5, size: 1.4, sizeVar: 0.6, keep: 0.8 },
    ],
    // natural=stone is ONE big boulder, not an area covered with stones: paint it as a solid,
    // lit rock (light from the top-left) with a cast shadow.
    "natural=stone": [
      { type: "shadow", color: "rgba(60,50,40,0.10)", dx: 0.8, dy: 0.9, scaled: true },
      { type: "fill", color: "#cdc7bd" },
      { type: "relief", light: "#f4f1ec", dark: "#a8a196", relief: 0.55, lightZ: 1.0, range: [0.35, 1],
        spacing: 0.14, minSpacing: 2.5, jitter: 0.1, lump: 0.35, lumpSize: 0.45 },
      { type: "ink", color: "#47423c", width: 0.75, vary: 0.9, shade: 1.0 },
    ],
    "natural=bare_rock": [rockGround],
    "natural=water": water,
    "water=lake": water,
    "water=reservoir": water,
    "water=pond": water,
    "natural=wetland": [
      { type: "fill", color: "#e3eed2" },
      { type: "symbols", symbol: "marsh", color: "#5b9bcc", spacing: 13, size: 2.6, keep: 0.85, stagger: true },
    ],
    "wetland=wet_meadow": [
      { type: "fill", color: "#e1eec6" },
      { type: "symbols", symbol: "marsh", color: "#5b9bcc", spacing: 15, size: 2.4, keep: 0.6, stagger: true },
      { type: "symbols", symbol: "tuft", color: "#8fb067", spacing: 15, size: 2.6, keep: 0.4, seed: "wm" },
    ],
    "landuse=residential": [{ type: "fill", color: "#ece6df" }, { type: "outline", color: "#ddd4ca", width: 0.6 }],
    "landuse=commercial": [{ type: "fill", color: "#ede1dc" }, { type: "outline", color: "#dccbc3", width: 0.6 }],
    "landuse=garages": [{ type: "fill", color: "#e6e2dd" }, { type: "outline", color: "#cfc8c0", width: 0.6 }],
    "building=*": [
      { type: "shadow", color: "rgba(60,50,40,0.18)", dx: 1.2, dy: 1.2 },
      { type: "fill", color: "#857e77" },
      { type: "outline", color: "#5c5650", width: 0.7 },
    ],
    "amenity=parking": [
      { type: "fill", color: "#eeeeec" },
      { type: "outline", color: "#bdbcb8", width: 0.8 },
      { type: "label", text: "P", color: "#3f73c9", size: 11 },
    ],
    "aeroway=helipad": [
      { type: "fill", color: "#e9e9e6" },
      { type: "outline", color: "#b5b4b0", width: 0.8 },
      { type: "label", text: "H", color: "#6b6760", size: 11 },
    ],
    "landuse=winter_sports": [
      { type: "inner", color: "#8fc0e8", width: 5, alpha: 0.35, bands: 3 },
      { type: "outline", color: "#6aa3d6", width: 0.8, dash: [4, 3] },
    ],
    "leisure=nature_reserve": [
      { type: "inner", color: "#7fb35a", width: 6, alpha: 0.35, bands: 3 },
      { type: "outline", color: "#5f9440", width: 0.9, dash: [7, 2, 1.5, 2] },
    ],
    "landuse=cemetery": [
      { type: "fill", color: "#d6e3c6" },
      { type: "symbols", symbol: "cross", color: "#6d8a5c", spacing: 10, size: 2.4, stagger: true, jitter: 0.1 },
      { type: "outline", color: "#a9c191", width: 0.7 },
    ],
    "leisure=golf_course": [{ type: "fill", color: "#d9edc3" }, { type: "outline", color: "#b6d698", width: 0.7 }],
    "leisure=pitch": [
      { type: "fill", color: "#cde6b5" },
      { type: "inner", color: "#ffffff", width: 4.2 },
      { type: "inner", color: "#cde6b5", width: 3.2 },
      { type: "outline", color: "#a9cf8c", width: 0.7 },
    ],
    "leisure=playground": [{ type: "fill", color: "#e3f0d3" }, { type: "outline", color: "#b9d59d", width: 0.7 }],
    "leisure=park": [{ type: "fill", color: "#d9ebc3" }, { type: "outline", color: "#bcd8a0", width: 0.6 }],
    "leisure=garden": [{ type: "fill", color: "#dcecc6" }, { type: "outline", color: "#bfd8a5", width: 0.6 }],
    "landuse=greenhouse_horticulture": [
      { type: "fill", color: "#e8eedd" },
      { type: "hatch", color: "#bccdab", spacing: 3.5, width: 0.7, angle: 45 },
      { type: "outline", color: "#b3c69f", width: 0.7 },
    ],
    // edges (line features): painted along the boundary of the drawn shape
    "natural=cliff": [{ type: "cliff-ink" }],
    "natural=ridge": [{ type: "ridge-ink" }],
    "natural=earth_bank": [{ type: "teeth", color: "#9f8a6b", width: 0.9, spacing: 5, length: 3.4, base: 0.9 }],
  };

  // Styles tuned in debug/rocks.html are kept in localStorage and override the ones above,
  // so the map and the debugger show them. Reset them from the tuner.
  const OVERRIDE_KEY = "mapStyleOverrides";
  const overridden = [];
  const BUILTIN = JSON.parse(JSON.stringify(STYLES)); // the styles as written in this file
  try {
    const o = JSON.parse(localStorage.getItem(OVERRIDE_KEY) || "{}");
    for (const tag in o) { STYLES[tag] = o[tag]; overridden.push(tag); }
  } catch (e) { /* storage unavailable: use the built-in styles */ }

  const MISSING = [
    { type: "fill", color: "#fbe3f1" },
    { type: "hatch", color: "#e04fa3", spacing: 6, width: 1, angle: 45 },
    { type: "outline", color: "#e04fa3", width: 1.2 },
  ];

  /**
   * Paint `poly` (array of [x, y] in CSS px) with the style for `tag`.
   * env: { symbolScale, origin: [x, y] (screen position of the map origin), closed }
   */
  function paint(ctx, poly, tag, env) {
    if (!poly.length) return;
    const rings = typeof poly[0][0] === "number" ? [poly] : poly; // one ring, or a multipolygon
    if (rings[0].length < 2) return;
    const style = STYLES[tag] || MISSING;
    const closed = env.closed !== false;
    for (const L of style) paintLayer(ctx, rings, L, env, closed);
  }

  // ---------- line styles (used by the map) ----------
  // Painted in two passes ("casing", then "fill") so every road casing sits below every road fill.
  // Widths are CSS px, multiplied by env.widthScale, which grows with zoom.
  const LINES = {
    "contour=minor":        { fill: { color: "rgba(133,86,55,0.37)", width: 0.65 } },
    "contour=index":        { fill: { color: "rgba(133,86,55,0.72)", width: 1.05 } },
    "highway=primary":      { casing: { color: "#9b7448", width: 5.2 }, fill: { color: "#f3c57e", width: 3.8 } },
    "highway=secondary":    { casing: { color: "#a08b62", width: 4.6 }, fill: { color: "#f8e3a3", width: 3.3 } },
    "highway=unclassified": { casing: { color: "#a7a196", width: 3.6 }, fill: { color: "#ffffff", width: 2.5 } },
    "highway=residential":  { casing: { color: "#a7a196", width: 3.4 }, fill: { color: "#ffffff", width: 2.3 } },
    "highway=pedestrian":   { casing: { color: "#b3ada3", width: 3.0 }, fill: { color: "#f7f5f0", width: 2.0 } },
    "highway=service":      { casing: { color: "#b3ada3", width: 2.6 }, fill: { color: "#ffffff", width: 1.6 } },
    "highway=track":        { fill: { color: "#8c7c66", width: 1.0 } },
    "highway=cycleway":     { fill: { color: "#7a8fb0", width: 0.9, dash: [4, 2] } },
    "highway=path":         { fill: { color: "#c0453b", width: 1.0, dash: [3.5, 2.2] } },
    "highway=footway":      { fill: { color: "#c0453b", width: 0.9, dash: [2.5, 2] } },
    "highway=steps":        { fill: { color: "#c0453b", width: 2.2, dash: [0.8, 1.2], cap: "butt" } },
    "highway=via_ferrata":  { fill: { color: "#c0453b", width: 1.2, dash: [1, 2.4] }, ticks: { color: "#c0453b", spacing: 7, length: 2.5, width: 0.9 } },
    "waterway=river":       { fill: { color: "#4a92c6", width: 2.4 } },
    "waterway=stream":      { fill: { color: "#4a92c6", width: 1.1 } },
    "waterway=drain":       { fill: { color: "#5d9ecf", width: 0.7 } },
    "waterway=ditch":       { fill: { color: "#5d9ecf", width: 0.7 } },
    "waterway=weir":        { fill: { color: "#4a92c6", width: 1.6 } },
    "aerialway=cable_car":  { fill: { color: "#2f2c29", width: 1.0 }, ticks: { color: "#2f2c29", spacing: 14, length: 3, width: 1.4 } },
    "aerialway=gondola":    { fill: { color: "#2f2c29", width: 1.0 }, ticks: { color: "#2f2c29", spacing: 9, length: 2.5, width: 1.2 } },
    "aerialway=chair_lift": { fill: { color: "#3d3a36", width: 0.9 }, ticks: { color: "#3d3a36", spacing: 7, length: 2, width: 1 } },
    "aerialway=platter":    { fill: { color: "#55514c", width: 0.8, dash: [5, 2] } },
    "aerialway=magic_carpet": { fill: { color: "#55514c", width: 0.8, dash: [2, 2] } },
    "aerialway=goods":      { fill: { color: "#6e6a64", width: 0.7, dash: [6, 3] } },
    "power=line":           { fill: { color: "#9a958e", width: 0.6 } },
  };
  // paint order of line classes, bottom to top
  const LINE_ORDER = ["power=line", "waterway=drain", "waterway=ditch", "waterway=stream", "waterway=river",
    "waterway=weir", "natural=earth_bank", "natural=cliff", "natural=ridge", "highway=track", "highway=cycleway", "highway=steps",
    "highway=footway", "highway=path", "highway=via_ferrata", "highway=service", "highway=pedestrian",
    "highway=residential", "highway=unclassified", "highway=secondary", "highway=primary", "aerialway=goods",
    "aerialway=magic_carpet", "aerialway=platter", "aerialway=chair_lift", "aerialway=gondola", "aerialway=cable_car"];

  /** Paint polylines (each an array of [x, y]) of one class. pass: "casing" | "fill". */
  function paintLines(ctx, lines, tag, env, pass) {
    if (STYLES[tag]) { // edge styles (cliff, earth bank) reuse the area-edge code
      if (pass === "fill") for (const l of lines) paint(ctx, l, tag, { ...env, closed: false });
      return;
    }
    const st = LINES[tag];
    if (!st) return;
    const w = env.widthScale || 1, part = st[pass];
    ctx.save();
    ctx.lineJoin = "round";
    if (part) {
      ctx.strokeStyle = part.color; ctx.lineWidth = part.width * w; ctx.lineCap = part.cap || "round";
      ctx.setLineDash(part.dash ? part.dash.map((d) => d * w) : []);
      ctx.beginPath();
      for (const l of lines) l.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    }
    if (pass === "fill" && st.ticks) { // cross ticks: lifts, via ferrata
      const t = st.ticks, sp = t.spacing * w, L = t.length * w;
      ctx.setLineDash([]); ctx.strokeStyle = t.color; ctx.lineWidth = t.width * w; ctx.lineCap = "butt";
      ctx.beginPath();
      for (const l of lines) {
        let carry = sp / 2;
        for (let i = 1; i < l.length; i++) {
          const [ax, ay] = l[i - 1], [bx, by] = l[i], len = Math.hypot(bx - ax, by - ay);
          if (!len) continue;
          const ux = (bx - ax) / len, uy = (by - ay) / len;
          let d = carry;
          for (; d < len; d += sp) {
            const px = ax + ux * d, py = ay + uy * d;
            ctx.moveTo(px - uy * L, py + ux * L); ctx.lineTo(px + uy * L, py - ux * L);
          }
          carry = d - len;
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  window.MapStyles = { PAPER, STYLES, LINES, LINE_ORDER, paint, paintLines, hasStyle: (t) => t in STYLES, signedArea,
    OVERRIDE_KEY, overridden, BUILTIN };
})();
