// Pan/zoom map of the study area, painted with the same styles as the texture debugger.
//
// While you drag or zoom, the last full render is stretched for instant feedback; a full
// render (all symbols placed afresh) follows once the view has been still for a moment.
(function () {
  const { PAPER, LINE_ORDER, paint, paintLines } = window.MapStyles;
  const { lines: contours, polygonPath, paint: paintRockContours, paintFractures, fallLine } = window.RockContours;
  const D = window.MAP_DATA;
  const canvas = document.getElementById("map");
  const $ = (id) => document.getElementById(id);
  const contourLayer = document.createElement("canvas");
  const rockMask = document.createElement("canvas");
  const hillshade = new Image();

  // ---------- data: decimetres -> metres, with bounding boxes ----------
  function decode(flat) {
    const pts = new Float64Array(flat.length);
    for (let i = 0; i < flat.length; i++) pts[i] = flat[i] / 10;
    return pts;
  }
  function bboxOf(list) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of list) for (let i = 0; i < p.length; i += 2) {
      if (p[i] < x0) x0 = p[i]; if (p[i] > x1) x1 = p[i];
      if (p[i + 1] < y0) y0 = p[i + 1]; if (p[i + 1] > y1) y1 = p[i + 1];
    }
    return [x0, y0, x1, y1];
  }
  const areas = D.areas.map((a) => { const rings = a.r.map(decode); return { tag: a.t, rings, bb: bboxOf(rings) }; });
  const linesByTag = {};
  for (const l of D.lines) {
    const p = decode(l.p);
    (linesByTag[l.t] ||= []).push({ p, bb: bboxOf([p]), name: l.n, ref: l.ref });
  }
  const points = D.points.map((p) => ({ ...p, x: p.x / 10, y: p.y / 10 }));
  const B = D.bounds.map((v) => v / 10);

  // ---------- view ----------
  let W = 0, H = 0, dpr = 1;
  const view = { cx: 0, cy: 0, scale: 0.2 }; // scale: CSS px per metre
  const MIN_SCALE = 0.05, MAX_SCALE = 8;

  function fit() {
    view.cx = (B[0] + B[2]) / 2; view.cy = (B[1] + B[3]) / 2;
    view.scale = Math.min(W / (B[2] - B[0]), H / (B[3] - B[1])) * 0.95;
  }
  function resize() {
    dpr = devicePixelRatio || 1;
    W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  }
  const toScreen = (v, x, y) => [(x - v.cx) * v.scale + W / 2, (y - v.cy) * v.scale + H / 2];

  function readHash() {
    const m = location.hash.match(/^#([\d.]+)\/(-?[\d.]+)\/(-?[\d.]+)$/);
    if (!m) return false;
    view.scale = +m[1]; view.cx = +m[2]; view.cy = +m[3];
    return true;
  }
  function writeHash() {
    history.replaceState(null, "", `#${view.scale.toFixed(3)}/${view.cx.toFixed(0)}/${view.cy.toFixed(0)}`);
  }

  // ---------- full render ----------
  function screenRing(flat, v, minStep) {
    const out = [];
    let lx = Infinity, ly = Infinity;
    for (let i = 0; i < flat.length; i += 2) {
      const x = (flat[i] - v.cx) * v.scale + W / 2, y = (flat[i + 1] - v.cy) * v.scale + H / 2;
      if (Math.abs(x - lx) + Math.abs(y - ly) < minStep && i < flat.length - 2) continue; // drop sub-pixel steps
      out.push([x, y]); lx = x; ly = y;
    }
    return out;
  }
  function visible(bb, v, pad = 0) {
    const [x0, y0] = toScreen(v, bb[0], bb[1]), [x1, y1] = toScreen(v, bb[2], bb[3]);
    return x1 >= -pad && y1 >= -pad && x0 <= W + pad && y0 <= H + pad;
  }

  function clearContourCanvas(layer) {
    if (layer.width !== canvas.width || layer.height !== canvas.height) {
      layer.width = canvas.width; layer.height = canvas.height;
    }
    const ctx = layer.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, W, H);
    return ctx;
  }

  function drawContours(ctx, v, env, rocks) {
    const index = [], minor = [];
    for (const line of contours) {
      if (!visible(line.bb, v, 2)) continue;
      if (line.index) index.push(line);
      else if (v.scale >= 0.18) minor.push(screenRing(line.p, v, 0.4));
    }
    const layer = rocks.length ? clearContourCanvas(contourLayer) : ctx;
    if (minor.length) paintLines(layer, minor, "contour=minor", {}, "fill");
    if (index.length) paintLines(layer, index.map((line) => screenRing(line.p, v, 0.4)), "contour=index", {}, "fill");
    if (rocks.length) {
      const mask = clearContourCanvas(rockMask);
      for (const rock of rocks) mask.fill(rock, "evenodd");
      const w = contourLayer.width / dpr, h = contourLayer.height / dpr;

      layer.globalCompositeOperation = "destination-out";
      layer.drawImage(rockMask, 0, 0, w, h);
      ctx.drawImage(contourLayer, 0, 0, w, h);

      clearContourCanvas(contourLayer);
      paintRockContours(layer, env);
      paintFractures(layer, env);
      layer.globalCompositeOperation = "destination-in";
      layer.drawImage(rockMask, 0, 0, w, h);
      ctx.drawImage(contourLayer, 0, 0, w, h);
    }
    return index;
  }

  function render(target, v) {
    const t0 = performance.now();
    const ctx = target.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#e6e2d9"; ctx.fillRect(0, 0, W, H);
    const [bx0, by0] = toScreen(v, B[0], B[1]), [bx1, by1] = toScreen(v, B[2], B[3]);
    ctx.fillStyle = PAPER; ctx.fillRect(bx0, by0, bx1 - bx0, by1 - by0);

    const z = Math.log2(v.scale);
    const env = {
      symbolScale: +$("symbolScale").value,
      widthScale: Math.max(0.55, Math.min(2.4, Math.pow(2, z * 0.5))),
      origin: toScreen(v, 0, 0),
      scale: v.scale,
      fallLine,
      view: [-10, -10, W + 10, H + 10],
    };
    const showContours = $("showContours").checked;
    const rocks = [];
    let nAreas = 0;
    ctx.save();
    ctx.beginPath(); ctx.rect(bx0, by0, bx1 - bx0, by1 - by0); ctx.clip();
    for (const a of areas) {
      if (!visible(a.bb, v, 10)) continue;
      const w = (a.bb[2] - a.bb[0]) * v.scale, h = (a.bb[3] - a.bb[1]) * v.scale;
      if (w < 0.6 && h < 0.6) continue;
      const rings = a.rings.map((r) => screenRing(r, v, 0.4));
      paint(ctx, rings, a.tag, env);
      if (showContours && a.tag === "natural=bare_rock") rocks.push(polygonPath(rings));
      nAreas++;
    }
    if (hillshade.complete && hillshade.naturalWidth) {
      ctx.drawImage(hillshade, bx0, by0, bx1 - bx0, by1 - by0);
    }
    const indexContours = showContours ? drawContours(ctx, v, env, rocks) : [];
    // lines: all casings, then all fills, in class order
    const vis = {};
    for (const tag of LINE_ORDER) {
      vis[tag] = (linesByTag[tag] || []).filter((l) => visible(l.bb, v, 20)).map((l) => screenRing(l.p, v, 0.4));
    }
    for (const pass of ["casing", "fill"]) for (const tag of LINE_ORDER) if (vis[tag].length) paintLines(ctx, vis[tag], tag, env, pass);
    ctx.restore();

    if ($("showLabels").checked) drawLabels(ctx, v, indexContours, [bx0, by0, bx1, by1], rocks);
    ctx.strokeStyle = "#b9b1a4"; ctx.lineWidth = 1; ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
    const tuned = window.MapStyles.overridden.length ? ` · tuned: ${window.MapStyles.overridden.join(", ")}` : "";
    $("stats").textContent = `${nAreas} areas · ${Math.round(performance.now() - t0)} ms${tuned}`;
  }

  // ---------- labels ----------
  const LABEL = {
    peak:    { font: "italic 600 12px", color: "#4a3f36", prio: 3 },
    hut:     { font: "600 11.5px", color: "#2a6db0", prio: 4 },
    village: { font: "600 14px", color: "#2d2a26", prio: 5 },
    hamlet:  { font: "500 12px", color: "#3a3631", prio: 2 },
    isolated_dwelling: { font: "500 10.5px", color: "#4a4540", prio: 0 },
    locality:{ font: "italic 500 11px", color: "#6a635a", prio: 1 },
    saddle:  { font: "italic 500 10.5px", color: "#5a5048", prio: 0.5 },
  };
  const FAMILY = '"Helvetica Neue", Arial, sans-serif';
  function drawLabels(ctx, v, indexContours, bounds, rocks) {
    const placed = [];
    const hits = (b) => placed.some((p) => b[0] < p[2] && b[2] > p[0] && b[1] < p[3] && b[3] > p[1]);
    const order = points
      .map((p) => ({ p, s: (LABEL[p.k]?.prio ?? 0) * 10000 + (parseFloat(p.e) || 0) }))
      .sort((a, b) => b.s - a.s);
    ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.lineJoin = "round";
    for (const { p } of order) {
      const st = LABEL[p.k];
      if (!st) continue;
      const [x, y] = toScreen(v, p.x, p.y);
      if (x < -50 || y < -50 || x > W + 50 || y > H + 50) continue;
      const lines = [p.n];
      if (p.e && (p.k === "peak" || p.k === "hut" || p.k === "saddle")) lines.push(`${Math.round(parseFloat(p.e))} m`);
      ctx.font = `${st.font} ${FAMILY}`;
      const lh = parseFloat(st.font.match(/([\d.]+)px/)[1]) * 1.15;
      const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
      const top = y + 6;
      const box = [x - tw / 2 - 2, y - 6, x + tw / 2 + 2, top + lh * lines.length];
      if (hits(box)) continue;
      placed.push(box);
      // symbol
      ctx.fillStyle = st.color; ctx.strokeStyle = st.color;
      if (p.k === "peak") {
        ctx.beginPath(); ctx.moveTo(x, y - 4); ctx.lineTo(x + 4, y + 3); ctx.lineTo(x - 4, y + 3); ctx.closePath(); ctx.fill();
      } else if (p.k === "hut") {
        ctx.fillStyle = "#fff"; ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.moveTo(x - 5, y + 4); ctx.lineTo(x - 5, y - 1); ctx.lineTo(x, y - 5.5); ctx.lineTo(x + 5, y - 1); ctx.lineTo(x + 5, y + 4); ctx.closePath();
        ctx.fill(); ctx.stroke();
      } else if (p.k === "saddle") {
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(x - 5, y, 4, -0.9, 0.9); ctx.stroke();
        ctx.beginPath(); ctx.arc(x + 5, y, 4, Math.PI - 0.9, Math.PI + 0.9); ctx.stroke();
      }
      // text with halo
      lines.forEach((l, i) => {
        const ly = (p.k === "village" || p.k === "hamlet" || p.k === "locality" ? y - lh / 2 : top) + i * lh;
        ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = 3; ctx.strokeText(l, x, ly);
        ctx.fillStyle = st.color; ctx.fillText(l, x, ly);
      });
    }

    const [left, top, right, bottom] = bounds;
    ctx.font = `600 10px ${FAMILY}`;
    ctx.textBaseline = "middle";
    for (const line of indexContours) {
      const path = screenRing(line.p, v, 14);
      let best;
      for (let i = 1; i < path.length - 1; i++) {
        const [x, y] = path[i];
        const inset = Math.min(x, W - x, y, H - y, x - left, right - x, y - top, bottom - y);
        if (inset < 20 || inset <= (best?.inset ?? 0)) continue;
        const box = [x - 30, y - 22, x + 30, y + 22];
        if (hits(box)) continue;
        const dx = path[i + 1][0] - path[i - 1][0], dy = path[i + 1][1] - path[i - 1][1];
        if (Math.hypot(dx, dy) < 23) continue; // avoid labels on tight bends
        const angle = dx < 0 ? Math.atan2(-dy, -dx) : Math.atan2(dy, dx);
        best = { x, y, angle, box, inset };
      }
      if (!best) continue;
      placed.push(best.box);
      const onRock = rocks.some((rock) => ctx.isPointInPath(rock, best.x * dpr, best.y * dpr, "evenodd"));
      ctx.save();
      ctx.translate(best.x, best.y);
      ctx.rotate(best.angle);
      ctx.lineWidth = 3;
      ctx.strokeStyle = PAPER;
      ctx.fillStyle = onRock ? "#625f59" : "#795236";
      ctx.strokeText(line.elevation, 0, 0);
      ctx.fillText(line.elevation, 0, 0);
      ctx.restore();
    }
  }

  // ---------- scale bar ----------
  function updateScale() {
    const target = 110 / view.scale; // metres in ~110 px
    const nice = [1, 2, 5].flatMap((m) => [1, 10, 100, 1000, 10000].map((e) => m * e)).sort((a, b) => a - b);
    const m = nice.filter((n) => n <= target).pop() || 1;
    $("scaleBar").style.width = m * view.scale + "px";
    $("scaleText").textContent = m >= 1000 ? `${m / 1000} km` : `${m} m`;
  }

  // ---------- draw loop: preview while moving, full render when still ----------
  let snapshot = null, snapView = null, idleTimer = 0;
  function fullRender() {
    const off = document.createElement("canvas");
    off.width = canvas.width; off.height = canvas.height;
    const v = { ...view };
    render(off, v);
    snapshot = off; snapView = v;
    blit();
  }
  function blit() {
    const ctx = canvas.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#e6e2d9"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!snapshot) return;
    const s = view.scale / snapView.scale;
    const wx0 = snapView.cx - W / 2 / snapView.scale, wy0 = snapView.cy - H / 2 / snapView.scale;
    const [dx, dy] = toScreen(view, wx0, wy0);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(snapshot, dx * dpr, dy * dpr, canvas.width * s, canvas.height * s);
  }
  function changed() {
    updateScale();
    writeHash();
    requestAnimationFrame(blit);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(fullRender, 140);
  }

  // ---------- interaction ----------
  function zoomAt(f, sx = W / 2, sy = H / 2) {
    const ns = Math.max(MIN_SCALE, Math.min(MAX_SCALE, view.scale * f));
    const wx = view.cx + (sx - W / 2) / view.scale, wy = view.cy + (sy - H / 2) / view.scale;
    view.scale = ns;
    view.cx = wx - (sx - W / 2) / ns; view.cy = wy - (sy - H / 2) / ns;
    changed();
  }
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const k = e.ctrlKey ? 0.01 : 0.0022; // pinch on a trackpad arrives as ctrl+wheel
    zoomAt(Math.exp(-e.deltaY * k), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  let dragFrom = null;
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    dragFrom = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy };
    canvas.classList.add("dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragFrom) return;
    view.cx = dragFrom.cx - (e.clientX - dragFrom.x) / view.scale;
    view.cy = dragFrom.cy - (e.clientY - dragFrom.y) / view.scale;
    changed();
  });
  const endDrag = () => { dragFrom = null; canvas.classList.remove("dragging"); };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("dblclick", (e) => {
    const r = canvas.getBoundingClientRect();
    zoomAt(e.shiftKey ? 0.5 : 2, e.clientX - r.left, e.clientY - r.top);
  });
  $("zin").onclick = () => zoomAt(2);
  $("zout").onclick = () => zoomAt(0.5);
  $("zfit").onclick = () => { fit(); changed(); };
  window.addEventListener("keydown", (e) => {
    if (e.key === "+" || e.key === "=") zoomAt(2);
    if (e.key === "-") zoomAt(0.5);
    const step = 120 / view.scale;
    if (e.key === "ArrowLeft") { view.cx -= step; changed(); }
    if (e.key === "ArrowRight") { view.cx += step; changed(); }
    if (e.key === "ArrowUp") { view.cy -= step; changed(); }
    if (e.key === "ArrowDown") { view.cy += step; changed(); }
  });
  $("symbolScale").addEventListener("input", changed);
  $("showContours").addEventListener("change", changed);
  $("showLabels").addEventListener("change", changed);
  window.addEventListener("resize", () => { resize(); changed(); });

  resize();
  if (!readHash()) fit();
  updateScale();
  if (window.MAP_HILLSHADE) {
    hillshade.addEventListener("load", fullRender, { once: true });
    hillshade.src = window.MAP_HILLSHADE;
  }
  fullRender();
})();
