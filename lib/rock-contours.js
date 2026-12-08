// Draw the same elevation paths as hand-inked ledges where they cross bare rock.
(function () {
  const lines = (window.MAP_CONTOURS || []).map(([elevation, path]) => {
    const p = Float64Array.from(path, (v) => v / 10);
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      left = Math.min(left, p[i]); right = Math.max(right, p[i]);
      top = Math.min(top, p[i + 1]); bottom = Math.max(bottom, p[i + 1]);
    }
    return { p, elevation, bb: [left, top, right, bottom], index: elevation % 100 === 0 };
  });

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

    const runs = [];
    let run = [], distance = 0, lastSample = -Infinity;
    const p = line.p;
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
        for (let d = Math.ceil((distance + start * length) / step) * step;
             d <= distance + end * length; d += step) {
          if (d <= lastSample) continue;
          if (d - lastSample > step * 1.5 && run.length) { runs.push(run); run = []; }
          const t = (d - distance) / length;
          run.push([x + t * dx, y + t * dy, d]);
          lastSample = d;
        }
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

  function paint(ctx, env) {
    const k = env.symbolScale || 1;
    const step = Math.max(1, 2 * k);
    const zoomWeight = Math.max(0.55, Math.min(1.45, Math.sqrt(env.scale / 0.3)));
    for (const line of lines) {
      const runs = visibleSamples(line, env, step);
      if (!runs.length) continue;
      const seed = (Math.sin(line.p[0] * 0.27 + line.p[1] * 0.13 + line.elevation) + 1) * 43;
      const period = (line.index ? 113 : 83) * k;
      const width = (line.index ? 1.55 : 0.85) * zoomWeight * k;
      ctx.fillStyle = line.index ? "#625f59" : "#8c8981";
      ctx.beginPath();
      for (const run of runs) {
        let ink = [];
        for (let i = 0; i < run.length; i++) {
          const [x, y, d] = run[i];
          const cycle = Math.floor((d + seed) / period);
          const phase = (d + seed) / period - cycle;
          const gap = 0.62 + 0.21 * Math.sin(cycle * 2.78 + seed);
          if (phase > gap && phase < gap + 0.062) {
            inkRibbon(ctx, ink);
            ink = [];
            continue;
          }
          const before = run[Math.max(0, i - 1)], after = run[Math.min(run.length - 1, i + 1)];
          const dx = after[0] - before[0], dy = after[1] - before[1];
          const length = Math.hypot(dx, dy) || 1;
          const nx = -dy / length, ny = dx / length;
          const wave = (Math.sin(d / (5.7 * k) + seed) * 0.82 +
            Math.sin(d / (2.05 * k) + seed * 0.7) * 0.28) * k;
          const weight = width * (0.46 + 0.18 * Math.sin(d / (8.6 * k) + seed) +
            0.11 * Math.sin(d / (3.7 * k) + seed * 0.3));
          ink.push([x + nx * wave, y + ny * wave, nx * weight, ny * weight]);
        }
        inkRibbon(ctx, ink);
      }
      ctx.fill();
    }
  }

  window.RockContours = { lines, polygonPath, paint };
})();
