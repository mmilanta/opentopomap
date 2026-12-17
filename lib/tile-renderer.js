// Seamless Web Mercator metatile renderer reusing MapStyles (lib/styles.js) and
// RockContours (lib/rock-contours.js). Designed so adjacent tiles and metatiles anywhere
// on Earth stitch together with zero visible seams.
(function () {
  const WORLD_SIZE = 2 * Math.PI * 6378137;
  const HALF_WORLD = WORLD_SIZE / 2;

  const { PAPER, STYLES, LINES, LINE_ORDER, paint, paintLines } = window.MapStyles;
  const { polygonPath } = window.RockContours;

  // Worldwide fallback styles for common OSM tags beyond the Rosengarten study extract.
  // Existing tags in MapStyles.STYLES / MapStyles.LINES are NEVER overridden.
  const EXTRA_AREAS = {
    "natural=glacier": [
      { type: "fill", color: "#edf6fb" },
      { type: "inner", color: "#b6daf0", width: 5, alpha: 0.45, bands: 3 },
      { type: "outline", color: "#7db6dc", width: 0.8 },
    ],
    "natural=sand": [{ type: "fill", color: "#f3ebd0" }],
    "natural=beach": [{ type: "fill", color: "#f3ebd0" }],
    "natural=heath": [{ type: "fill", color: "#e9ebd0" }],
    "natural=moor": [{ type: "fill", color: "#e3e8cc" }],
    "natural=mud": [{ type: "fill", color: "#e0dcd0" }],
    "landuse=farmland": [{ type: "fill", color: "#f2f0e2" }],
    "landuse=farmyard": [{ type: "fill", color: "#ebe4d8" }],
    "landuse=orchard": [{ type: "fill", color: "#d8e9bd" }],
    "landuse=vineyard": [{ type: "fill", color: "#dcebc1" }],
    "landuse=allotments": [{ type: "fill", color: "#dce8c6" }],
    "landuse=recreation_ground": [{ type: "fill", color: "#dcebc2" }],
    "landuse=village_green": [{ type: "fill", color: "#dcebc2" }],
    "landuse=industrial": [{ type: "fill", color: "#e8e3df" }, { type: "outline", color: "#d5cec8", width: 0.6 }],
    "landuse=retail": [{ type: "fill", color: "#efe1dc" }, { type: "outline", color: "#dec9c1", width: 0.6 }],
    "landuse=quarry": [{ type: "fill", color: "#e3dfd8" }, { type: "outline", color: "#bab4aa", width: 0.7 }],
    "landuse=construction": [{ type: "fill", color: "#e9e4db" }],
    "landuse=basin": STYLES["natural=water"],
    "landuse=reservoir": STYLES["natural=water"],
    "water=river": STYLES["natural=water"],
    "water=canal": STYLES["natural=water"],
    "water=basin": STYLES["natural=water"],
    "leisure=stadium": STYLES["leisure=pitch"],
    "leisure=sports_centre": STYLES["leisure=park"],
    "leisure=common": STYLES["leisure=park"],
    "leisure=swimming_pool": STYLES["natural=water"],
  };

  const EXTRA_LINES = {
    "highway=motorway":       { casing: { color: "#9c6036", width: 6.4 }, fill: { color: "#ee9d64", width: 4.8 } },
    "highway=motorway_link":  { casing: { color: "#9c6036", width: 4.4 }, fill: { color: "#ee9d64", width: 3.1 } },
    "highway=trunk":          { casing: { color: "#9c6d3e", width: 5.8 }, fill: { color: "#f1b572", width: 4.3 } },
    "highway=trunk_link":     { casing: { color: "#9c6d3e", width: 4.2 }, fill: { color: "#f1b572", width: 2.9 } },
    "highway=primary_link":   { casing: { color: "#9b7448", width: 4.0 }, fill: { color: "#f3c57e", width: 2.8 } },
    "highway=secondary_link": { casing: { color: "#a08b62", width: 3.6 }, fill: { color: "#f8e3a3", width: 2.5 } },
    "highway=tertiary":       { casing: { color: "#a49d90", width: 4.0 }, fill: { color: "#fdf5d4", width: 2.8 } },
    "highway=tertiary_link":  { casing: { color: "#a49d90", width: 3.3 }, fill: { color: "#fdf5d4", width: 2.2 } },
    "highway=living_street":  { casing: { color: "#b3ada3", width: 3.2 }, fill: { color: "#f7f5f0", width: 2.1 } },
    "highway=bridleway":      { fill: { color: "#9c7c56", width: 0.9, dash: [4, 2.2] } },
    "waterway=canal":         { fill: { color: "#4a92c6", width: 2.2 } },
    "railway=rail":           { casing: { color: "#4f4a45", width: 2.4 }, fill: { color: "#f8f6f0", width: 1.2, dash: [4, 4], cap: "butt" } },
    "railway=narrow_gauge":   { fill: { color: "#4f4a45", width: 1.1 }, ticks: { color: "#4f4a45", spacing: 6, length: 2.2, width: 0.9 } },
    "railway=light_rail":     { fill: { color: "#57524c", width: 1.1 }, ticks: { color: "#57524c", spacing: 6, length: 2.0, width: 0.8 } },
    "railway=funicular":      { fill: { color: "#3d3a36", width: 1.0 }, ticks: { color: "#3d3a36", spacing: 7, length: 2.2, width: 1.0 } },
    "railway=tram":           { fill: { color: "#6a645d", width: 0.9 } },
  };

  for (const [k, v] of Object.entries(EXTRA_AREAS)) {
    if (!(k in STYLES)) STYLES[k] = v;
  }
  for (const [k, v] of Object.entries(EXTRA_LINES)) {
    if (!(k in LINES)) LINES[k] = v;
  }

  // Alpine hiking trail & forest road overrides: thicker, high-legibility red lines
  // (continuous red for strade forestali, dashed red for paths, bold red crosses for via ferrata)
  // plus continuous glacial-blue contours on glaciers.
  LINES["highway=track"] = {
    casing: { color: "rgba(248,246,240,0.65)", width: 2.85 },
    fill:   { color: "#c0453b", width: 1.75 },
  };
  LINES["highway=path"] = {
    casing: { color: "rgba(248,246,240,0.55)", width: 2.65 },
    fill:   { color: "#c0453b", width: 1.65, dash: [4.2, 2.6] },
  };
  LINES["highway=footway"] = {
    casing: { color: "rgba(248,246,240,0.50)", width: 2.35 },
    fill:   { color: "#c0453b", width: 1.45, dash: [3.0, 2.2] },
  };
  LINES["highway=steps"] = {
    casing: { color: "rgba(248,246,240,0.55)", width: 3.8 },
    fill:   { color: "#c0453b", width: 2.8, dash: [1.1, 1.4], cap: "butt" },
  };
  LINES["contour=glacier-minor"] = {
    fill: { color: "rgba(52,126,188,0.58)", width: 0.72 },
  };
  LINES["contour=glacier-index"] = {
    fill: { color: "rgba(32,98,162,0.88)", width: 1.15 },
  };

  function paintViaFerrata(ctx, lines, env, pass) {
    const w = env.widthScale || 1;
    const sp = 8.5 * w;
    const sz = 3.0 * w;
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    if (pass === "casing") {
      // Soft light halo behind crosses and path so Klettersteig reads clearly over dense rock ink
      ctx.strokeStyle = "rgba(248,246,240,0.78)";
      ctx.lineWidth = 3.0 * w;
      ctx.beginPath();
      for (const l of lines) {
        let carry = sp / 2;
        for (let i = 1; i < l.length; i++) {
          const [ax, ay] = l[i - 1], [bx, by] = l[i], len = Math.hypot(bx - ax, by - ay);
          if (!len) continue;
          const ux = (bx - ax) / len, uy = (by - ay) / len;
          // 45-degree rotated axes for crisp X crosses aligned to the trail direction
          const c1x = (ux - uy) * Math.SQRT1_2 * sz, c1y = (uy + ux) * Math.SQRT1_2 * sz;
          const c2x = (ux + uy) * Math.SQRT1_2 * sz, c2y = (uy - ux) * Math.SQRT1_2 * sz;
          let d = carry;
          for (; d < len; d += sp) {
            const px = ax + ux * d, py = ay + uy * d;
            ctx.moveTo(px - c1x, py - c1y); ctx.lineTo(px + c1x, py + c1y);
            ctx.moveTo(px - c2x, py - c2y); ctx.lineTo(px + c2x, py + c2y);
          }
          carry = d - len;
        }
      }
      ctx.stroke();
    } else {
      // Subtle connecting red dashed backbone
      ctx.strokeStyle = "#b82d24";
      ctx.lineWidth = 1.2 * w;
      ctx.setLineDash([1.6 * w, 2.6 * w]);
      ctx.beginPath();
      for (const l of lines) l.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();

      // Bold red X crosses along the Klettersteig
      ctx.setLineDash([]);
      ctx.strokeStyle = "#b82d24";
      ctx.lineWidth = 1.65 * w;
      ctx.beginPath();
      for (const l of lines) {
        let carry = sp / 2;
        for (let i = 1; i < l.length; i++) {
          const [ax, ay] = l[i - 1], [bx, by] = l[i], len = Math.hypot(bx - ax, by - ay);
          if (!len) continue;
          const ux = (bx - ax) / len, uy = (by - ay) / len;
          const c1x = (ux - uy) * Math.SQRT1_2 * sz, c1y = (uy + ux) * Math.SQRT1_2 * sz;
          const c2x = (ux + uy) * Math.SQRT1_2 * sz, c2y = (uy - ux) * Math.SQRT1_2 * sz;
          let d = carry;
          for (; d < len; d += sp) {
            const px = ax + ux * d, py = ay + uy * d;
            ctx.moveTo(px - c1x, py - c1y); ctx.lineTo(px + c1x, py + c1y);
            ctx.moveTo(px - c2x, py - c2y); ctx.lineTo(px + c2x, py + c2y);
          }
          carry = d - len;
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  const FULL_LINE_ORDER = [
    "power=line",
    "waterway=drain", "waterway=ditch", "waterway=stream", "waterway=canal", "waterway=river", "waterway=weir",
    "natural=earth_bank", "natural=cliff", "natural=ridge",
    "highway=track", "highway=bridleway", "highway=cycleway", "highway=steps",
    "highway=footway", "highway=path", "highway=via_ferrata",
    "highway=service", "highway=living_street", "highway=pedestrian",
    "highway=residential", "highway=unclassified",
    "highway=tertiary_link", "highway=tertiary",
    "highway=secondary_link", "highway=secondary",
    "highway=primary_link", "highway=primary",
    "highway=trunk_link", "highway=trunk",
    "highway=motorway_link", "highway=motorway",
    "railway=tram", "railway=light_rail", "railway=narrow_gauge", "railway=funicular", "railway=rail",
    "aerialway=goods", "aerialway=magic_carpet", "aerialway=platter",
    "aerialway=chair_lift", "aerialway=gondola", "aerialway=cable_car",
  ];

  // ---------- deterministic world-space noise helpers ----------
  function hash2(i, j, seed) {
    let h = (Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function smoothNoise2(x, y, seed) {
    const i = Math.floor(x), j = Math.floor(y);
    const fx = x - i, fy = y - j;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const a = hash2(i, j, seed), b = hash2(i + 1, j, seed);
    const c = hash2(i, j + 1, seed), d = hash2(i + 1, j + 1, seed);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  function jointNoise(col, row, channel) {
    const n = Math.sin(col * 127.1 + row * 311.7 + channel * 74.7) * 43758.5453;
    return n - Math.floor(n);
  }

  // ---------- Sutherland-Hodgman polygon clipper for huge polygons ----------
  function clipRing(ring, x0, y0, x1, y1) {
    const edges = [
      [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
      [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
      [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
      [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
    ];
    let out = ring;
    for (const [inside, cut] of edges) {
      const src = out;
      out = [];
      for (let i = 0; i < src.length; i++) {
        const cur = src[i];
        const prev = src[(i - 1 + src.length) % src.length];
        if (inside(cur)) {
          if (!inside(prev)) out.push(cut(prev, cur));
          out.push(cur);
        } else if (inside(prev)) {
          out.push(cut(prev, cur));
        }
      }
      if (!out.length) return [];
    }
    return out;
  }

  // ---------- seamless world-anchored rock contours & fractures ----------
  function inkRibbon(ctx, points) {
    if (points.length < 2) return;
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) {
      const [x, y, dx, dy] = points[i];
      ctx.lineTo(x + dx, y + dy);
    }
    for (let i = points.length - 1; i > 0; i--) {
      const [x, y, dx, dy] = points[i];
      ctx.lineTo(x - dx, y - dy);
    }
    ctx.closePath();
  }

  function inkZoom(scale) {
    return Math.max(0.55, Math.min(1.45, Math.sqrt(scale / 0.3)));
  }

  // Sample a polyline clipped to canvas view, returning runs of [cx, cy, gx, gy].
  function sampleContourRuns(flat, toCanvasX, toCanvasY, gxOff, gyOff, view, step) {
    const [left, top, right, bottom] = view;
    const runs = [];
    let run = [];
    let acc = 0;
    let lastSample = -Infinity;

    for (let i = 2; i < flat.length; i += 2) {
      const x = toCanvasX(flat[i - 2] / 10), y = toCanvasY(flat[i - 1] / 10);
      const x2 = toCanvasX(flat[i] / 10), y2 = toCanvasY(flat[i + 1] / 10);
      const dx = x2 - x, dy = y2 - y;
      const len = Math.hypot(dx, dy);
      if (!len) continue;
      const tx0 = dx > 0 ? (left - x) / dx : (right - x) / dx;
      const tx1 = dx > 0 ? (right - x) / dx : (left - x) / dx;
      const ty0 = dy > 0 ? (top - y) / dy : (bottom - y) / dy;
      const ty1 = dy > 0 ? (bottom - y) / dy : (top - y) / dy;
      if ((dx || (x >= left && x <= right)) && (dy || (y >= top && y <= bottom))) {
        const start = Math.max(0, dx ? tx0 : 0, dy ? ty0 : 0);
        const end = Math.min(1, dx ? tx1 : 1, dy ? ty1 : 1);
        if (start <= end) {
          const first = acc + start * len, last = acc + end * len;
          const append = (d) => {
            if (d <= lastSample) return;
            if (d - lastSample > step * 1.6 && run.length) { runs.push(run); run = []; }
            const t = (d - acc) / len;
            const px = x + t * dx, py = y + t * dy;
            run.push([px, py, px + gxOff, py + gyOff]);
            lastSample = d;
          };
          for (let d = Math.ceil(first / step) * step; d <= last; d += step) append(d);
        }
      }
      acc += len;
    }
    if (run.length) runs.push(run);
    return runs;
  }

  function paintWorldRockContours(ctx, contours, env, toCanvasX, toCanvasY, gxOff, gyOff) {
    const k = env.symbolScale || 1;
    const step = Math.max(1, 2 * k);
    const zoomWeight = inkZoom(env.effScale);

    for (const line of contours) {
      const runs = sampleContourRuns(line.p, toCanvasX, toCanvasY, gxOff, gyOff, env.view, step);
      if (!runs.length) continue;

      const elevSeed = (Math.sin(line.e * 0.371 + 1.2) + 1) * 43;
      const elevInt = Math.round(line.e * 13) + 911;
      const gapCell = (line.idx ? 113 : 83) * k * 0.28;
      const width = (line.idx ? 1.55 : 0.85) * zoomWeight * k;
      ctx.fillStyle = line.idx ? "#625f59" : "#8c8981";
      ctx.beginPath();

      for (const run of runs) {
        if (run.length < 2) continue;
        let ink = [];
        for (let i = 0; i < run.length; i++) {
          const [x, y, gx, gy] = run[i];
          // Isotropic world-anchored gap field (~6% natural hand-inked breaks)
          if (smoothNoise2(gx / gapCell, gy / gapCell, elevInt) > 0.845) {
            inkRibbon(ctx, ink);
            ink = [];
            continue;
          }
          const before = run[Math.max(0, i - 1)];
          const after = run[Math.min(run.length - 1, i + 1)];
          const dx = after[0] - before[0], dy = after[1] - before[1];
          const len = Math.hypot(dx, dy) || 1;
          const nx = -dy / len, ny = dx / len;

          // Isotropic world-anchored wave & width modulation matching lib/rock-contours.js
          const u1 = (gx * 0.83 + gy * 0.55) / (5.7 * k) + elevSeed;
          const u2 = (-gx * 0.45 + gy * 0.89) / (5.7 * k) + elevSeed * 1.37;
          const u3 = (gx * 0.62 - gy * 0.78) / (2.05 * k) + elevSeed * 0.7;
          const wave = ((Math.sin(u1) * 0.55 + Math.sin(u2) * 0.45) * 0.82 + Math.sin(u3) * 0.28) * k;

          const w1 = (gx * 0.71 + gy * 0.70) / (8.6 * k) + elevSeed;
          const w2 = (-gx * 0.68 + gy * 0.73) / (3.7 * k) + elevSeed * 0.3;
          const weight = width * (0.46 + 0.18 * Math.sin(w1) + 0.11 * Math.sin(w2));

          ink.push([x + nx * wave, y + ny * wave, nx * weight, ny * weight]);
        }
        inkRibbon(ctx, ink);
      }
      ctx.fill();
    }
  }

  function paintWorldFractures(ctx, env, gxOff, gyOff) {
    const k = env.symbolScale || 1;
    const cell = 54 * k;
    const [left, top, right, bottom] = env.view;
    const firstCol = Math.floor((left + gxOff) / cell) - 1;
    const lastCol = Math.ceil((right + gxOff) / cell) + 1;
    const firstRow = Math.floor((top + gyOff) / cell) - 1;
    const lastRow = Math.ceil((bottom + gyOff) / cell) + 1;

    ctx.fillStyle = "rgba(80,76,70,0.72)";
    ctx.beginPath();
    for (let row = firstRow; row <= lastRow; row++) {
      for (let col = firstCol; col <= lastCol; col++) {
        const n = (channel) => jointNoise(col, row, channel);
        if (n(1) > 0.74) continue;
        const x = (col + 0.14 + n(2) * 0.72) * cell - gxOff;
        const y = (row + 0.14 + n(3) * 0.72) * cell - gyOff;
        const angle = (n(4) < 0.55 ? -0.95 : 0.54) + (n(5) - 0.5) * 0.94;
        const tx = Math.cos(angle), ty = Math.sin(angle);
        const span = (36 + 33 * n(6)) * k;
        const width = (0.52 + 0.56 * n(7)) * k;
        const points = [];
        for (let i = 0; i <= 7; i++) {
          const t = i / 7;
          const along = (t - 0.5) * span;
          const bend = (n(8 + i) - 0.5) * span * 0.19;
          const weight = width * Math.sin(t * Math.PI) * (0.56 + 0.44 * n(16 + i));
          points.push([
            x + tx * along - ty * bend,
            y + ty * along + tx * bend,
            -ty * weight,
            tx * weight,
          ]);
        }
        inkRibbon(ctx, points);

        if (n(24) < 0.48) {
          const [bx, by] = points[n(25) < 0.5 ? 3 : 4];
          const branchAngle = angle + (n(26) < 0.5 ? -1 : 1) * (0.63 + 0.4 * n(27));
          const dx = Math.cos(branchAngle) * span * 0.29;
          const dy = Math.sin(branchAngle) * span * 0.29;
          inkRibbon(ctx, [
            [bx, by, 0, 0],
            [bx + dx * 0.53 + ty * 1.2 * k, by + dy * 0.53 - tx * 1.2 * k, -ty * width * 0.36, tx * width * 0.36],
            [bx + dx, by + dy, 0, 0],
          ]);
        }
      }
    }
    ctx.fill();
  }

  // ---------- DEM fall-line bilinear sampler ----------
  function makeFallLineSampler(field, effToMerc) {
    if (!field || !field.cols || !field.rows) return null;
    const { mx0, my0, stepMerc, cols, rows, vx, vy } = field;
    return function fallLine(ux, uy) {
      const mx = ux * effToMerc;
      const my = uy * effToMerc;
      const u = (mx - mx0) / stepMerc;
      const v = (my - my0) / stepMerc;
      const c0 = Math.floor(u), r0 = Math.floor(v);
      if (c0 < 0 || r0 < 0 || c0 >= cols - 1 || r0 >= rows - 1) return null;
      const fx = u - c0, fy = v - r0;
      const i00 = r0 * cols + c0;
      const i10 = i00 + 1;
      const i01 = i00 + cols;
      const i11 = i01 + 1;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const dx = vx[i00] * w00 + vx[i10] * w10 + vx[i01] * w01 + vx[i11] * w11;
      const dy = vy[i00] * w00 + vy[i10] * w10 + vy[i01] * w01 + vy[i11] * w11;
      const len = Math.hypot(dx, dy);
      if (len < 0.05) return null;
      return [dx / len, dy / len];
    };
  }

  // ---------- labels ----------
  const LABEL = {
    city:              { font: "700 16px",       color: "#22201d", prio: 7 },
    town:              { font: "600 15px",       color: "#272522", prio: 6 },
    village:           { font: "600 14px",       color: "#2d2a26", prio: 5 },
    suburb:            { font: "600 12.5px",     color: "#3a3631", prio: 3.5 },
    hut:               { font: "600 11.5px",     color: "#2a6db0", prio: 4 },
    peak:              { font: "italic 600 12px", color: "#4a3f36", prio: 3 },
    hamlet:            { font: "500 12px",       color: "#3a3631", prio: 2 },
    locality:          { font: "italic 500 11px", color: "#6a635a", prio: 1 },
    saddle:            { font: "italic 500 10.5px", color: "#5a5048", prio: 0.5 },
    isolated_dwelling: { font: "500 10.5px",     color: "#4a4540", prio: 0 },
  };
  const FAMILY = '"Helvetica Neue", Arial, sans-serif';

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function screenRing(flat, toX, toY, minStep) {
    const out = [];
    let lx = Infinity, ly = Infinity;
    for (let i = 0; i < flat.length; i += 2) {
      const x = toX(flat[i] / 10), y = toY(flat[i + 1] / 10);
      if (Math.abs(x - lx) + Math.abs(y - ly) < minStep && i < flat.length - 2) continue;
      out.push([x, y]);
      lx = x; ly = y;
    }
    return out;
  }

  // Reusable offscreen canvases for contour compositing
  const mainCanvas = document.createElement("canvas");
  const contourCanvas = document.createElement("canvas");
  const rockMaskCanvas = document.createElement("canvas");
  const glacierMaskCanvas = document.createElement("canvas");
  const sliceCanvas = document.createElement("canvas");

  function prepLayer(canvas, w, h, dpr) {
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, w, h);
    return ctx;
  }

  /**
   * Render a metatile and slice out requested PNG tiles as base64 strings.
   * payload:
   *   z, tx0, ty0, metaW, metaH, tileSize, gutter, dpr,
   *   areas, lines, points, contours,
   *   hillshade: { dataUrl, boundsMerc } | null,
   *   fallLineField: { mx0, my0, stepMerc, cols, rows, vx, vy } | null,
   *   tiles: [{ x, y, dx, dy }]
   */
  async function renderMetatile(payload) {
    const {
      z, tx0, ty0, metaW, metaH,
      tileSize = 256,
      gutter = 128,
      dpr = 1,
      areas, lines, points, contours,
      hillshade, fallLineField, tiles,
    } = payload;

    const W = metaW * tileSize + 2 * gutter;
    const H = metaH * tileSize + 2 * gutter;

    // Global zoom-z pixel offset of canvas (0, 0)
    const gxOff = tx0 * tileSize - gutter;
    const gyOff = ty0 * tileSize - gutter;

    const mercScale = (tileSize * Math.pow(2, z)) / WORLD_SIZE;
    const effScale = mercScale / Math.SQRT1_2; // canonical 45 deg ground px/m

    const toX = (mx) => (mx + HALF_WORLD) * mercScale - gxOff;
    const toY = (my) => (my + HALF_WORLD) * mercScale - gyOff;

    const symbolScale = z <= 10 ? 0.55 : z === 11 ? 0.62 : z <= 12 ? 0.72 : z === 13 ? 0.86 : 1.0;
    const widthScale = Math.max(0.55, Math.min(2.4, Math.pow(2, Math.log2(effScale) * 0.5)));

    // Use effScale in env.scale so MapStyles.ringSeed, RockContours.paintCliff inkZoom,
    // and screeTrails all match map/index.html seamlessly across every metatile.
    const env = {
      symbolScale,
      widthScale,
      origin: [toX(0), toY(0)],
      scale: effScale,
      effScale,
      fallLine: z >= 12 ? makeFallLineSampler(fallLineField, effScale / mercScale) : null,
      view: [-16, -16, W + 16, H + 16],
    };

    const ctx = prepLayer(mainCanvas, W, H, dpr);
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);

    // 1. Areas (sorted by rank ASC, area DESC from SQLite store)
    const rocks = [], stones = [];
    const glaciers = [];
    const minAreaPx = z <= 10 ? 2.5 : z === 11 ? 1.8 : z <= 12 ? 1.4 : z === 13 ? 0.9 : z <= 16 ? 0.6 : 0.35;
    const minStep = 0.4 / Math.max(1, dpr);
    const clipPad = 180;

    for (const a of areas) {
      if (!(a.t in STYLES)) continue;
      if (a.t === "landuse=winter_sports") continue;
      if (z <= 12 && (a.t === "building=*" || a.t === "natural=stone")) continue;
      if (z <= 11 && (a.t === "amenity=parking" || a.t === "aeroway=helipad" || a.t === "leisure=playground" || a.t === "leisure=garden" || a.t === "leisure=pitch")) continue;
      const bw = (a.bb[2] - a.bb[0]) * mercScale;
      const bh = (a.bb[3] - a.bb[1]) * mercScale;
      if (bw < minAreaPx && bh < minAreaPx) continue;

      const x0 = toX(a.bb[0]), y0 = toY(a.bb[1]), x1 = toX(a.bb[2]), y1 = toY(a.bb[3]);
      const huge =
        a.t !== "natural=stone" &&
        (x0 < -clipPad || y0 < -clipPad || x1 > W + clipPad || y1 > H + clipPad);

      const rings = [];
      for (const flat of a.r) {
        let ring = screenRing(flat, toX, toY, minStep);
        if (huge && ring.length > 60) {
          ring = clipRing(ring, -clipPad, -clipPad, W + clipPad, H + clipPad);
        }
        if (ring.length >= 3) rings.push(ring);
      }
      if (!rings.length) continue;

      if (z <= 11 && (a.t === "natural=scree" || a.t === "natural=shingle")) {
        // Clean fast rock-ground fill at overview zooms (skip microscopic stippling)
        paint(ctx, rings, "natural=bare_rock", env);
      } else {
        paint(ctx, rings, a.t, env);
      }
      if (z >= 12 && a.t === "natural=bare_rock") rocks.push(polygonPath(rings));
      if (a.t === "natural=stone") stones.push(polygonPath(rings));
      if (a.t === "natural=glacier") glaciers.push(polygonPath(rings));
    }

    // 2. North-lit hillshade
    if (hillshade && hillshade.dataUrl) {
      const img = await loadImage(hillshade.dataUrl);
      const [hx0, hy0, hx1, hy1] = hillshade.boundsMerc;
      const dx = toX(hx0), dy = toY(hy0);
      const dw = toX(hx1) - dx, dh = toY(hy1) - dy;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, dx, dy, dw, dh);
    }

    // 3. Elevation contours:
    //    - warm brown on ground
    //    - hand-inked wavy broken gray + fractures on bare rock
    //    - smooth continuous glacial blue on glaciers (glaciers always override bare rock)
    const showMinorOutsideRock = effScale >= 0.18; // z >= 15 (same threshold as map/map.js!)
    const showMinorOnGlacier = z >= 14;
    const indexContours = [];
    const minorPaths = [];
    const glacierMinorPaths = [];
    const indexPaths = [];

    for (const c of contours) {
      if (c.idx) {
        indexContours.push(c);
        indexPaths.push(screenRing(c.p, toX, toY, minStep));
      } else {
        if (showMinorOutsideRock) {
          const pts = screenRing(c.p, toX, toY, minStep);
          minorPaths.push(pts);
          if (glaciers.length) glacierMinorPaths.push(pts);
        } else if (showMinorOnGlacier && glaciers.length) {
          glacierMinorPaths.push(screenRing(c.p, toX, toY, minStep));
        }
      }
    }

    const hasMask = rocks.length > 0 || glaciers.length > 0;
    const cLayer = hasMask ? prepLayer(contourCanvas, W, H, dpr) : ctx;
    // Scale down contour thickness and contrast at overview zooms (z=10..13) so relief breathes cleanly.
    const cWidthScale = z <= 11 ? 0.48 : z === 12 ? 0.50 : z === 13 ? 0.75 : 1.0;
    const cAlpha = z <= 11 ? 0.42 : z === 12 ? 0.46 : z === 13 ? 0.72 : 1.0;

    cLayer.save();
    cLayer.globalAlpha = cAlpha;
    if (minorPaths.length) paintLines(cLayer, minorPaths, "contour=minor", { widthScale: cWidthScale }, "fill");
    if (indexPaths.length) paintLines(cLayer, indexPaths, "contour=index", { widthScale: cWidthScale }, "fill");
    cLayer.restore();

    if (glaciers.length) {
      const gMask = prepLayer(glacierMaskCanvas, W, H, dpr);
      gMask.fillStyle = "#000";
      for (const gl of glaciers) gMask.fill(gl, "evenodd");
    }

    if (rocks.length) {
      const rockMaskCtx = prepLayer(rockMaskCanvas, W, H, dpr);
      rockMaskCtx.fillStyle = "#000";
      for (const rock of rocks) rockMaskCtx.fill(rock, "evenodd");
      if (glaciers.length) {
        // Glaciers always take precedence over overlapping bare_rock polygons
        rockMaskCtx.globalCompositeOperation = "destination-out";
        rockMaskCtx.drawImage(glacierMaskCanvas, 0, 0, W, H);
      }
    }

    if (hasMask) {
      // Cut out bare rock and glacier regions from brown ground contours
      cLayer.globalCompositeOperation = "destination-out";
      if (rocks.length) cLayer.drawImage(rockMaskCanvas, 0, 0, W, H);
      if (glaciers.length) cLayer.drawImage(glacierMaskCanvas, 0, 0, W, H);
      ctx.drawImage(contourCanvas, 0, 0, W, H);

      // Bare rock: hand-inked wavy broken gray contours + fractures
      if (rocks.length) {
        // The full mask already hid the ground contours. Keep the rock
        // texture off individual boulders within a bare-rock polygon.
        const mask = rockMaskCanvas.getContext("2d");
        mask.globalCompositeOperation = "destination-out";
        for (const stone of stones) mask.fill(stone, "evenodd");
        prepLayer(contourCanvas, W, H, dpr);
        const rockContours = z >= 13 ? contours : indexContours;
        cLayer.save();
        if (z <= 12) cLayer.globalAlpha = 0.45;
        else if (z === 13) cLayer.globalAlpha = 0.78;
        paintWorldRockContours(cLayer, rockContours, env, toX, toY, gxOff, gyOff);
        if (z >= 13) paintWorldFractures(cLayer, env, gxOff, gyOff);
        cLayer.restore();
        cLayer.globalCompositeOperation = "destination-in";
        cLayer.drawImage(rockMaskCanvas, 0, 0, W, H);
        ctx.drawImage(contourCanvas, 0, 0, W, H);
      }

      // Glaciers: smooth, continuous, unbroken glacial-blue contours
      if (glaciers.length) {
        prepLayer(contourCanvas, W, H, dpr);
        cLayer.save();
        cLayer.globalAlpha = cAlpha;
        if (glacierMinorPaths.length) {
          paintLines(cLayer, glacierMinorPaths, "contour=glacier-minor", { widthScale: cWidthScale }, "fill");
        }
        if (indexPaths.length) {
          paintLines(cLayer, indexPaths, "contour=glacier-index", { widthScale: cWidthScale }, "fill");
        }
        cLayer.restore();
        cLayer.globalCompositeOperation = "destination-in";
        cLayer.drawImage(glacierMaskCanvas, 0, 0, W, H);
        ctx.drawImage(contourCanvas, 0, 0, W, H);
      }
    }

    // 4. Lines: all casings, then all fills, in class order
    const LOW_ZOOM_LINES = new Set([
      "highway=motorway", "highway=motorway_link", "highway=trunk", "highway=trunk_link",
      "highway=primary", "highway=primary_link", "highway=secondary", "highway=secondary_link",
      "highway=tertiary", "highway=tertiary_link",
      "waterway=river", "waterway=canal", "railway=rail",
      "aerialway=cable_car", "aerialway=gondola",
    ]);
    const linesByTag = {};
    for (const l of lines) {
      if (!(l.t in LINES) && !(l.t in STYLES)) continue;
      if (z <= 11 && !LOW_ZOOM_LINES.has(l.t)) continue;
      if (z === 12 && (l.t === "highway=service" || l.t === "highway=steps" || l.t === "highway=footway" || l.t === "waterway=ditch" || l.t === "waterway=drain")) {
        continue;
      }
      const pts = screenRing(l.p, toX, toY, minStep);
      if (pts.length >= 2) (linesByTag[l.t] ||= []).push(pts);
    }
    const TRAIL_TAGS = new Set([
      "highway=track", "highway=path", "highway=footway", "highway=steps", "highway=via_ferrata",
    ]);
    // Explicit zoom progression for alpine trails/tracks/via ferrata (independent of the
    // 0.55 low-zoom clamp on road widthScale) so z<=13 stays light while z=14-15+ pops clearly.
    const trailWidthScale =
      z <= 12 ? 0.28 :
      z === 13 ? 0.36 :
      z === 14 ? 0.82 :
      z === 15 ? 1.00 :
      Math.max(1.08, env.widthScale * 1.12);
    const trailEnv = { ...env, widthScale: trailWidthScale };

    for (const pass of ["casing", "fill"]) {
      for (const tag of FULL_LINE_ORDER) {
        const list = linesByTag[tag];
        if (!list || !list.length) continue;
        const isTrail = TRAIL_TAGS.has(tag);
        // Skip trail halo casing at z<=12 so dense overview trail networks stay crisp and light
        if (isTrail && pass === "casing" && z <= 12) continue;
        const lineEnv = isTrail ? trailEnv : env;
        if (tag === "highway=via_ferrata") paintViaFerrata(ctx, list, lineEnv, pass);
        else paintLines(ctx, list, tag, lineEnv, pass);
      }
    }

    // 5. Labels (point labels + world-grid-anchored index contour elevation labels)
    drawTileLabels(ctx, points, indexContours, rocks, glaciers, stones, z, W, H, dpr, toX, toY, gxOff, gyOff);

    // 6. Slice requested tiles out of the rendered metatile
    const pw = Math.round(tileSize * dpr);
    const ph = Math.round(tileSize * dpr);
    if (sliceCanvas.width !== pw || sliceCanvas.height !== ph) {
      sliceCanvas.width = pw;
      sliceCanvas.height = ph;
    }
    const sctx = sliceCanvas.getContext("2d");
    const outTiles = [];
    for (const t of tiles) {
      const sx = Math.round((gutter + t.dx * tileSize) * dpr);
      const sy = Math.round((gutter + t.dy * tileSize) * dpr);
      sctx.clearRect(0, 0, pw, ph);
      sctx.drawImage(mainCanvas, sx, sy, pw, ph, 0, 0, pw, ph);
      const dataUrl = sliceCanvas.toDataURL("image/png");
      outTiles.push({
        x: t.x,
        y: t.y,
        pngBase64: dataUrl.slice("data:image/png;base64,".length),
      });
    }
    return { tiles: outTiles, nAreas: areas.length };
  }

  function drawTileLabels(ctx, points, indexContours, rocks, glaciers, stones, z, W, H, dpr, toX, toY, gxOff, gyOff) {
    const placed = [];
    const hits = (b) => placed.some((p) => b[0] < p[2] && b[2] > p[0] && b[1] < p[3] && b[3] > p[1]);

    // Filter point kinds at overview zooms so labels stay uncluttered (huts only at z>=14).
    const allowedKinds =
      z <= 10
        ? new Set(["city", "town", "village", "peak"])
        : z <= 12
          ? new Set(["city", "town", "village", "peak"])
          : z === 13
            ? new Set(["city", "town", "suburb", "village", "peak", "hamlet", "saddle"])
            : null;
    const minPeakEle = z <= 10 ? 2500 : z === 11 ? 2100 : -Infinity;

    const order = points
      .filter((p) => LABEL[p.k] && (!allowedKinds || allowedKinds.has(p.k)) && (p.k !== "peak" || (p.e ?? 0) >= minPeakEle))
      .map((p) => ({
        p,
        s: (LABEL[p.k].prio ?? 0) * 10000 + (p.e != null ? p.e : 0),
      }))
      .sort((a, b) => (b.s !== a.s ? b.s - a.s : (a.p.id < b.p.id ? -1 : a.p.id > b.p.id ? 1 : 0)));

    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";

    for (const { p } of order) {
      const st = LABEL[p.k];
      const x = toX(p.x), y = toY(p.y);
      const lines = [p.n];
      if (p.e != null && (p.k === "peak" || p.k === "hut" || p.k === "saddle")) {
        lines.push(`${Math.round(p.e)} m`);
      }
      ctx.font = `${st.font} ${FAMILY}`;
      const lh = parseFloat(st.font.match(/([\d.]+)px/)[1]) * 1.15;
      const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
      const top = y + 6;
      const box = [x - tw / 2 - 2, y - 6, x + tw / 2 + 2, top + lh * lines.length];
      if (hits(box)) continue;
      placed.push(box);

      // Only paint if label overlaps canvas
      if (box[2] < -4 || box[0] > W + 4 || box[3] < -4 || box[1] > H + 4) continue;

      ctx.fillStyle = st.color;
      ctx.strokeStyle = st.color;
      if (p.k === "peak") {
        ctx.beginPath();
        ctx.moveTo(x, y - 4); ctx.lineTo(x + 4, y + 3); ctx.lineTo(x - 4, y + 3);
        ctx.closePath();
        ctx.fill();
      } else if (p.k === "hut") {
        ctx.fillStyle = "#fff";
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(x - 5, y + 4); ctx.lineTo(x - 5, y - 1); ctx.lineTo(x, y - 5.5);
        ctx.lineTo(x + 5, y - 1); ctx.lineTo(x + 5, y + 4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (p.k === "saddle") {
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(x - 5, y, 4, -0.9, 0.9); ctx.stroke();
        ctx.beginPath(); ctx.arc(x + 5, y, 4, Math.PI - 0.9, Math.PI + 0.9); ctx.stroke();
      }

      const centered = p.k === "city" || p.k === "town" || p.k === "suburb" ||
                       p.k === "village" || p.k === "hamlet" || p.k === "locality";
      lines.forEach((l, i) => {
        const ly = (centered ? y - lh / 2 : top) + i * lh;
        ctx.strokeStyle = "rgba(255,255,255,0.85)";
        ctx.lineWidth = 3;
        ctx.strokeText(l, x, ly);
        ctx.fillStyle = st.color;
        ctx.fillText(l, x, ly);
      });
    }

    // Tile-invariant contour elevation labels anchored to a global pixel cell grid.
    // Uses exact point-to-segment projection onto each cell's deterministic target point
    // so label position and angle are bit-identical across metatile boundaries.
    if (z >= 13 && indexContours.length) {
      const cellSize = z === 13 ? 300 : 250;

      const cMin = Math.floor(gxOff / cellSize) - 1;
      const cMax = Math.floor((gxOff + W) / cellSize) + 1;
      const rMin = Math.floor(gyOff / cellSize) - 1;
      const rMax = Math.floor((gyOff + H) / cellSize) + 1;

      // Convert each index contour to global zoom-z pixel coordinates + cumulative arc length.
      const globalLines = [];
      for (const line of indexContours) {
        const flat = line.p;
        const n = flat.length >> 1;
        if (n < 2) continue;
        const gx = new Float64Array(n);
        const gy = new Float64Array(n);
        const cum = new Float64Array(n);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let i = 0; i < n; i++) {
          const x = toX(flat[i * 2] / 10) + gxOff;
          const y = toY(flat[i * 2 + 1] / 10) + gyOff;
          gx[i] = x; gy[i] = y;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (i > 0) cum[i] = cum[i - 1] + Math.hypot(x - gx[i - 1], y - gy[i - 1]);
        }
        if (cum[n - 1] < 28) continue;
        globalLines.push({ e: line.e, n, gx, gy, cum, bb: [minX, minY, maxX, maxY] });
      }

      const pointAtArc = (gl, targetS) => {
        const s = Math.max(0, Math.min(gl.cum[gl.n - 1], targetS));
        let lo = 0, hi = gl.n - 1;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >> 1;
          if (gl.cum[mid] <= s) lo = mid;
          else hi = mid;
        }
        const seg = gl.cum[hi] - gl.cum[lo];
        const t = seg > 0 ? (s - gl.cum[lo]) / seg : 0;
        return [gl.gx[lo] + t * (gl.gx[hi] - gl.gx[lo]), gl.gy[lo] + t * (gl.gy[hi] - gl.gy[lo])];
      };

      ctx.font = `600 10px ${FAMILY}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";

      for (let row = rMin; row <= rMax; row++) {
        for (let col = cMin; col <= cMax; col++) {
          const cellX0 = col * cellSize, cellY0 = row * cellSize;
          const cellX1 = cellX0 + cellSize, cellY1 = cellY0 + cellSize;
          const tx = (col + 0.22 + 0.56 * hash2(col, row, 17)) * cellSize;
          const ty = (row + 0.22 + 0.56 * hash2(col, row, 31)) * cellSize;

          const cands = [];
          for (const gl of globalLines) {
            if (gl.bb[2] < cellX0 || gl.bb[0] > cellX1 || gl.bb[3] < cellY0 || gl.bb[1] > cellY1) continue;
            let bestD2 = Infinity, bestSeg = -1, bestT = 0, bestGx = 0, bestGy = 0;
            for (let i = 0; i < gl.n - 1; i++) {
              const ax = gl.gx[i], ay = gl.gy[i], bx = gl.gx[i + 1], by = gl.gy[i + 1];
              const dx = bx - ax, dy = by - ay;
              const len2 = dx * dx + dy * dy;
              if (!len2) continue;
              const t = Math.max(0, Math.min(1, ((tx - ax) * dx + (ty - ay) * dy) / len2));
              const px = ax + t * dx, py = ay + t * dy;
              if (px < cellX0 || px >= cellX1 || py < cellY0 || py >= cellY1) continue;
              const d2 = (px - tx) * (px - tx) + (py - ty) * (py - ty);
              if (d2 < bestD2) {
                bestD2 = d2; bestSeg = i; bestT = t; bestGx = px; bestGy = py;
              }
            }
            if (bestSeg < 0) continue;
            const sMid = gl.cum[bestSeg] + bestT * (gl.cum[bestSeg + 1] - gl.cum[bestSeg]);
            if (sMid < 14 || sMid > gl.cum[gl.n - 1] - 14) continue;
            const [bx0, by0] = pointAtArc(gl, sMid - 14);
            const [bx1, by1] = pointAtArc(gl, sMid + 14);
            const dx = bx1 - bx0, dy = by1 - by0;
            if (Math.hypot(dx, dy) < 23) continue; // avoid labels on tight bends
            const angle = dx < 0 ? Math.atan2(-dy, -dx) : Math.atan2(dy, dx);
            cands.push({
              x: bestGx - gxOff,
              y: bestGy - gyOff,
              d2: bestD2,
              angle,
              elevation: gl.e,
            });
          }

          if (!cands.length) continue;
          cands.sort((a, b) => a.d2 - b.d2);

          for (const cand of cands) {
            const box = [cand.x - 30, cand.y - 22, cand.x + 30, cand.y + 22];
            if (hits(box)) continue;
            if (stones.some(stone => ctx.isPointInPath(stone, cand.x * dpr, cand.y * dpr, "evenodd"))) continue;
            placed.push(box);

            if (cand.x < -30 || cand.x > W + 30 || cand.y < -25 || cand.y > H + 25) break;

            const onGlacier = glaciers.some((gl) =>
              ctx.isPointInPath(gl, cand.x * dpr, cand.y * dpr, "evenodd")
            );
            const onRock = !onGlacier && rocks.some((rock) =>
              ctx.isPointInPath(rock, cand.x * dpr, cand.y * dpr, "evenodd")
            );
            ctx.save();
            ctx.translate(cand.x, cand.y);
            ctx.rotate(cand.angle);
            ctx.lineWidth = 3;
            ctx.strokeStyle = onGlacier ? "#edf6fb" : PAPER;
            ctx.fillStyle = onGlacier ? "#2062a2" : onRock ? "#625f59" : "#795236";
            ctx.strokeText(String(cand.elevation), 0, 0);
            ctx.fillText(String(cand.elevation), 0, 0);
            ctx.restore();
            break;
          }
        }
      }
    }
  }

  window.TileRenderer = { renderMetatile };
})();
