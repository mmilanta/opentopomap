// Draw the same elevation paths as hand-inked ledges where they cross bare rock.
(function () {
  const indexInk = { color: "#625f59", width: 1.55 };
  const lines = (window.MAP_CONTOURS || []).map(([elevation, path]) => {
    const p = Float64Array.from(path, (v) => v / 10);
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      left = Math.min(left, p[i]); right = Math.max(right, p[i]);
      top = Math.min(top, p[i + 1]); bottom = Math.max(bottom, p[i + 1]);
    }
    return { p, elevation, bb: [left, top, right, bottom], index: elevation % 100 === 0 };
  });

  const slopeBin = 120, slopeStep = 35;
  const slopeSamples = new Map();
  let slopeBins;

  function indexSlopeSegments() {
    const bins = new Map();
    for (const { p, elevation } of lines) {
      for (let i = 2; i < p.length; i += 2) {
        const x = p[i - 2], y = p[i - 1], dx = p[i] - x, dy = p[i + 1] - y;
        const length = Math.hypot(dx, dy);
        if (!length) continue;
        const segment = { x, y, dx, dy, length, elevation };
        const left = Math.floor(Math.min(x, x + dx) / slopeBin);
        const right = Math.floor(Math.max(x, x + dx) / slopeBin);
        const top = Math.floor(Math.min(y, y + dy) / slopeBin);
        const bottom = Math.floor(Math.max(y, y + dy) / slopeBin);
        for (let row = top; row <= bottom; row++) {
          for (let col = left; col <= right; col++) {
            const key = `${col},${row}`;
            if (!bins.has(key)) bins.set(key, []);
            bins.get(key).push(segment);
          }
        }
      }
    }
    return bins;
  }

  function sampleFallLine(col, row) {
    const key = `${col},${row}`;
    if (slopeSamples.has(key)) return slopeSamples.get(key);
    slopeBins ||= indexSlopeSegments();
    const x = col * slopeStep, y = row * slopeStep;
    const nearX = Math.floor(x / slopeBin), nearY = Math.floor(y / slopeBin);
    const levels = new Map();
    for (let j = nearY - 1; j <= nearY + 1; j++) {
      for (let i = nearX - 1; i <= nearX + 1; i++) {
        for (const segment of slopeBins.get(`${i},${j}`) || []) {
          const { x: sx, y: sy, dx, dy, length, elevation } = segment;
          const t = Math.max(0, Math.min(1, ((x - sx) * dx + (y - sy) * dy) / (length * length)));
          const footX = sx + t * dx, footY = sy + t * dy;
          const d2 = (x - footX) ** 2 + (y - footY) ** 2;
          if (d2 >= (levels.get(elevation)?.d2 ?? slopeBin ** 2)) continue;
          levels.set(elevation, { x: footX, y: footY, d2, elevation, nx: -dy / length, ny: dx / length });
        }
      }
    }

    const nearby = [...levels.values()].sort((a, b) => a.d2 - b.d2).slice(0, 4);
    const closest = nearby[0];
    if (!closest) {
      slopeSamples.set(key, null);
      return null;
    }
    let nx = closest.nx, ny = closest.ny, downhill = 0;
    for (const contour of nearby.slice(1)) {
      const agreement = contour.nx * closest.nx + contour.ny * closest.ny;
      if (Math.abs(agreement) < 0.65) continue;
      const weight = 25 / (25 + Math.sqrt(contour.d2));
      nx += contour.nx * Math.sign(agreement) * weight;
      ny += contour.ny * Math.sign(agreement) * weight;
      const across = (contour.x - closest.x) * closest.nx + (contour.y - closest.y) * closest.ny;
      if (Math.abs(across) > 4) downhill += Math.sign(across * (closest.elevation - contour.elevation)) * weight;
    }
    const norm = Math.hypot(nx, ny) * (downhill < 0 ? -1 : 1);
    const direction = [nx / norm, ny / norm];
    slopeSamples.set(key, direction);
    return direction;
  }

  function fallLine(x, y) {
    const u = x / slopeStep, v = y / slopeStep;
    const col = Math.floor(u), row = Math.floor(v);
    const fx = u - col, fy = v - row;
    const samples = [
      [sampleFallLine(col, row), (1 - fx) * (1 - fy)],
      [sampleFallLine(col + 1, row), fx * (1 - fy)],
      [sampleFallLine(col, row + 1), (1 - fx) * fy],
      [sampleFallLine(col + 1, row + 1), fx * fy],
    ];
    samples.sort((a, b) => b[1] - a[1]);
    const reference = samples.find(([direction, weight]) => direction && weight > 0)?.[0];
    if (!reference) return null;
    let dx = 0, dy = 0;
    for (const [direction, weight] of samples) {
      if (!direction) continue;
      // Interpolate an axis through sharp terrain changes without canceling it.
      const [nx, ny] = direction;
      const sign = nx * reference[0] + ny * reference[1] < 0 ? -1 : 1;
      dx += nx * weight * sign;
      dy += ny * weight * sign;
    }
    const length = Math.hypot(dx, dy);
    return [dx / length, dy / length];
  }

  function polygonPath(rings) {
    const path = new Path2D();
    for (const ring of rings) {
      path.moveTo(...ring[0]);
      for (let i = 1; i < ring.length; i++) path.lineTo(...ring[i]);
      path.closePath();
    }
    return path;
  }

  // Clip in screen space while keeping the full path distance for stable ink
  // variation and gaps as the viewport moves.
  function visibleSamples(line, env, step) {
    const [ox, oy] = env.origin, scale = env.scale;
    const [left, top, right, bottom] = env.view;
    const b = line.bb;
    if (b[2] * scale + ox < left || b[0] * scale + ox > right ||
        b[3] * scale + oy < top || b[1] * scale + oy > bottom) return [];
    return samplePath(line.p, env, step);
  }

  function samplePath(p, env, step, keepCorners = false) {
    const [ox, oy] = env.origin, scale = env.scale;
    const [left, top, right, bottom] = env.view;
    const runs = [];
    let run = [], distance = 0, lastSample = -Infinity;
    for (let i = 2; i < p.length; i += 2) {
      const x = p[i - 2] * scale + ox, y = p[i - 1] * scale + oy;
      const dx = (p[i] - p[i - 2]) * scale, dy = (p[i + 1] - p[i - 1]) * scale;
      const length = Math.hypot(dx, dy);
      if (!length) continue;
      const tx0 = dx > 0 ? (left - x) / dx : (right - x) / dx;
      const tx1 = dx > 0 ? (right - x) / dx : (left - x) / dx;
      const ty0 = dy > 0 ? (top - y) / dy : (bottom - y) / dy;
      const ty1 = dy > 0 ? (bottom - y) / dy : (top - y) / dy;
      if ((dx || (x >= left && x <= right)) && (dy || (y >= top && y <= bottom))) {
        const start = Math.max(0, dx ? tx0 : 0, dy ? ty0 : 0);
        const end = Math.min(1, dx ? tx1 : 1, dy ? ty1 : 1);
        const first = distance + start * length, last = distance + end * length;
        const append = (d) => {
          if (d <= lastSample) return;
          if (d - lastSample > step * 1.5 && run.length) { runs.push(run); run = []; }
          const t = (d - distance) / length;
          run.push([x + t * dx, y + t * dy, d]);
          lastSample = d;
        };
        if (keepCorners && start <= end) append(first);
        for (let d = Math.ceil(first / step) * step; d <= last; d += step) append(d);
        if (keepCorners && start <= end) append(last);
      }
      distance += length;
    }
    if (run.length) runs.push(run);
    return runs;
  }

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

  function inkPoint(run, i, k, seed, width, wobble = 1, reentrant = 0) {
    const [x, y, d] = run[i];
    const before = run[Math.max(0, i - 1)], after = run[Math.min(run.length - 1, i + 1)];
    const dx = after[0] - before[0], dy = after[1] - before[1];
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length, ny = dx / length;
    const wave = (Math.sin(d / (5.7 * k) + seed) * 0.82 +
      Math.sin(d / (2.05 * k) + seed * 0.7) * 0.28) * k * wobble - reentrant;
    const weight = width * (0.46 + 0.18 * Math.sin(d / (8.6 * k) + seed) +
      0.11 * Math.sin(d / (3.7 * k) + seed * 0.3));
    return [x + nx * wave, y + ny * wave, nx * weight, ny * weight];
  }

  function inkZoom(scale) {
    return Math.max(0.55, Math.min(1.45, Math.sqrt(scale / 0.3)));
  }

  function paint(ctx, env) {
    const k = env.symbolScale || 1;
    const step = Math.max(1, 2 * k);
    const zoomWeight = inkZoom(env.scale);
    for (const line of lines) {
      const runs = visibleSamples(line, env, step);
      if (!runs.length) continue;
      const seed = (Math.sin(line.p[0] * 0.27 + line.p[1] * 0.13 + line.elevation) + 1) * 43;
      const period = (line.index ? 113 : 83) * k;
      const width = (line.index ? indexInk.width : 0.85) * zoomWeight * k;
      ctx.fillStyle = line.index ? indexInk.color : "#8c8981";
      ctx.beginPath();
      for (const run of runs) {
        let ink = [];
        for (let i = 0; i < run.length; i++) {
          const d = run[i][2];
          const cycle = Math.floor((d + seed) / period);
          const phase = (d + seed) / period - cycle;
          const gap = 0.62 + 0.21 * Math.sin(cycle * 2.78 + seed);
          if (phase > gap && phase < gap + 0.062) {
            inkRibbon(ctx, ink);
            ink = [];
            continue;
          }
          ink.push(inkPoint(run, i, k, seed, width));
        }
        inkRibbon(ctx, ink);
      }
      ctx.fill();
    }
  }

  function paintCliff(ctx, rings, env, closed) {
    const k = env.symbolScale || 1, scale = env.scale || 1;
    const width = indexInk.width * k * inkZoom(scale);
    const [ox, oy] = env.origin;
    const view = env.view || [-Infinity, -Infinity, Infinity, Infinity];
    const paths = [];
    for (const ring of rings) {
      const p = ring.flat();
      if (closed) p.push(...ring[0]);
      const seed = ((p[0] - ox) * 0.27 + (p[1] - oy) * 0.13) / scale;
      const runs = samplePath(p, { origin: [0, 0], scale: 1, view }, Math.max(1, 2 * k), true);
      for (const run of runs) {
        if (run.length < 2) continue;
        const start = run[0][2], end = run.at(-1)[2];
        // Keep adjoining cliff ways joined where their endpoints meet.
        paths.push(run.map(([, , d], i) => {
          const wobble = Math.min(1, Math.min(d - start, end - d) / (4 * k));
          // Cliff ways put the drop on the right, so the line bends left at
          // short gullies. One flank of each bend is longer than the other.
          const position = d / (23 * k) + seed / 41;
          const cycle = Math.floor(position), phase = position - cycle;
          const centre = 0.49 + 0.12 * Math.sin(cycle * 2.4 + seed);
          const flank = phase < centre ? 0.24 : 0.13;
          const notch = Math.max(0, 1 - Math.abs(phase - centre) / flank);
          const depth = (2.8 + 0.85 * Math.sin(cycle * 1.6 + seed)) * k;
          return inkPoint(run, i, k, seed, width, wobble * 0.68, notch * depth * wobble);
        }));
      }
    }
    if (!paths.length) return;

    ctx.strokeStyle = indexInk.color;
    ctx.lineWidth = width * 0.45;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.beginPath();
    for (const path of paths) {
      ctx.moveTo(path[0][0], path[0][1]);
      for (let i = 1; i < path.length; i++) ctx.lineTo(path[i][0], path[i][1]);
    }
    ctx.stroke();
    ctx.fillStyle = indexInk.color;
    ctx.beginPath();
    for (const path of paths) inkRibbon(ctx, path);
    ctx.fill();
  }

  function paintRidge(ctx, rings, env, closed) {
    const k = env.symbolScale || 1, scale = env.scale || 1;
    const zoom = inkZoom(scale);
    const width = indexInk.width * k * zoom;
    const [ox, oy] = env.origin;
    const view = env.view || [-Infinity, -Infinity, Infinity, Infinity];
    const paths = [], spurs = [];
    for (const ring of rings) {
      const p = ring.flat();
      if (closed) p.push(...ring[0]);
      const seed = ((p[0] - ox) * 0.27 + (p[1] - oy) * 0.13) / scale;
      const runs = samplePath(p, { origin: [0, 0], scale: 1, view }, Math.max(1, 2 * k), true);
      for (const run of runs) {
        if (run.length < 2) continue;
        const start = run[0][2], end = run.at(-1)[2];
        const spacing = 11.5 * k;
        const spine = run.map(([, , d], i) => {
          const wobble = Math.min(1, Math.min(d - start, end - d) / (4 * k));
          const position = d / spacing + seed / 41;
          const cycle = Math.floor(position), phase = position - cycle;
          const side = (cycle & 1) === 0 ? 1 : -1;
          const centre = 0.49 + 0.11 * Math.sin(cycle * 2.4 + seed);
          const flank = phase < centre ? 0.24 : 0.13;
          const notch = Math.max(0, 1 - Math.abs(phase - centre) / flank);
          const depth = (1.55 + 0.45 * Math.sin(cycle * 1.6 + seed)) * k;
          return inkPoint(run, i, k, seed, width * 0.95, wobble * 0.65, -side * notch * depth * wobble);
        });
        paths.push(spine);

        // Bilateral rock spurs alternating on both flanks of the crest.
        const firstCycle = Math.floor(start / spacing + seed / 41);
        const lastCycle = Math.floor(end / spacing + seed / 41);
        let idx = 0;
        for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
          const centre = 0.49 + 0.11 * Math.sin(cycle * 2.4 + seed);
          const targetD = (cycle + centre - seed / 41) * spacing;
          if (targetD < start + 3 * k || targetD > end - 3 * k) continue;
          while (idx < run.length - 2 && run[idx + 1][2] < targetD) idx++;
          const i = Math.abs(run[idx + 1][2] - targetD) < Math.abs(run[idx][2] - targetD) ? idx + 1 : idx;
          const before = run[Math.max(0, i - 1)], after = run[Math.min(run.length - 1, i + 1)];
          const dx = after[0] - before[0], dy = after[1] - before[1];
          const len = Math.hypot(dx, dy) || 1;
          const tx = dx / len, ty = dy / len;
          const side = (cycle & 1) === 0 ? 1 : -1;
          const nx = (-dy / len) * side, ny = (dx / len) * side;

          const [bx, by] = spine[i];
          const fade = Math.min(1, Math.min(targetD - start, end - targetD) / (6 * k));
          const reach = (3.4 + 1.15 * Math.sin(cycle * 3.1 + seed * 1.3)) * k * (0.75 + 0.25 * zoom) * fade;
          const slant = Math.sin(cycle * 1.9 + seed * 0.7) * 0.38;
          const sx = nx + tx * slant, sy = ny + ty * slant;
          const sLen = Math.hypot(sx, sy) || 1;
          const ux = sx / sLen, uy = sy / sLen;
          const px = -uy, py = ux;
          const bend = Math.sin(cycle * 4.3 + seed) * 0.65 * k * fade;
          const baseW = width * (0.44 + 0.1 * Math.sin(cycle * 2.7 + seed)) * fade;
          // Ordered tip -> mid -> base so inkRibbon tapers to a fine point at the tip.
          spurs.push([
            [bx + ux * reach + px * bend * 0.4, by + uy * reach + py * bend * 0.4, 0, 0],
            [bx + ux * reach * 0.48 + px * bend, by + uy * reach * 0.48 + py * bend, px * baseW * 0.56, py * baseW * 0.56],
            [bx - ux * width * 0.18, by - uy * width * 0.18, px * baseW, py * baseW],
          ]);
        }
      }
    }
    if (!paths.length) return;

    ctx.strokeStyle = indexInk.color;
    ctx.lineWidth = width * 0.45;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.beginPath();
    for (const path of paths) {
      ctx.moveTo(path[0][0], path[0][1]);
      for (let i = 1; i < path.length; i++) ctx.lineTo(path[i][0], path[i][1]);
    }
    ctx.stroke();
    ctx.fillStyle = indexInk.color;
    ctx.beginPath();
    for (const path of paths) inkRibbon(ctx, path);
    for (const spur of spurs) inkRibbon(ctx, spur);
    ctx.fill();
  }

  function jointNoise(col, row, channel) {
    const n = Math.sin(col * 127.1 + row * 311.7 + channel * 74.7) * 43758.5453;
    return n - Math.floor(n);
  }

  // Rock joints use their own map-anchored pattern and can cross the contour ink.
  function paintFractures(ctx, env) {
    const k = env.symbolScale || 1, cell = 54 * k;
    const [ox, oy] = env.origin;
    const [left, top, right, bottom] = env.view;
    const firstCol = Math.floor((left - ox) / cell) - 1, lastCol = Math.ceil((right - ox) / cell);
    const firstRow = Math.floor((top - oy) / cell) - 1, lastRow = Math.ceil((bottom - oy) / cell);
    ctx.fillStyle = "rgba(80,76,70,0.72)";
    ctx.beginPath();
    for (let row = firstRow; row <= lastRow; row++) {
      for (let col = firstCol; col <= lastCol; col++) {
        const n = (channel) => jointNoise(col, row, channel);
        if (n(1) > 0.74) continue;
        const x = ox + (col + 0.14 + n(2) * 0.72) * cell;
        const y = oy + (row + 0.14 + n(3) * 0.72) * cell;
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
          points.push([x + tx * along - ty * bend, y + ty * along + tx * bend, -ty * weight, tx * weight]);
        }
        inkRibbon(ctx, points);

        if (n(24) < 0.48) {
          const [bx, by] = points[n(25) < 0.5 ? 3 : 4];
          const branchAngle = angle + (n(26) < 0.5 ? -1 : 1) * (0.63 + 0.4 * n(27));
          const dx = Math.cos(branchAngle) * span * 0.29, dy = Math.sin(branchAngle) * span * 0.29;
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

  window.RockContours = { lines, polygonPath, paint, paintCliff, paintRidge, paintFractures, fallLine };
})();
