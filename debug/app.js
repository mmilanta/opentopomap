// Texture debugger: draw a polygon on the left, see it painted with every surface style on the right.
(function () {
  const BOX = 600; // drawing box in logical units; samples in surfaces.js use the same box
  const surfaces = window.SURFACES || Object.keys(window.MapStyles.STYLES).map(tag => ({
    tag, kind: "area", count: 0, samples: [],
  }));
  const { paint, hasStyle, PAPER } = window.MapStyles;
  const ROCK = "natural=bare_rock";
  const SCREE = "natural=scree";
  const terrainSurfaces = [ROCK, SCREE];

  const $ = (id) => document.getElementById(id);
  const draw = $("draw"), grid = $("grid");
  const state = { poly: [], closed: false, hover: null, terrainFrame: null };
  let drag = null, down = null, freehand = false, sampleIdx = {};

  // ---------- shapes ----------
  function blob(seed = Math.random() * 1e9) {
    let a = seed >>> 0;
    const r = () => ((a = (a * 1664525 + 1013904223) >>> 0) / 4294967296);
    const waves = [1, 2, 3, 5].map((f) => ({ f, amp: (0.22 / f) * (0.4 + r()), ph: r() * 7 }));
    const pts = [];
    for (let i = 0; i < 40; i++) {
      const t = (i / 40) * Math.PI * 2;
      let rad = 1;
      for (const w of waves) rad += w.amp * Math.sin(w.f * t + w.ph);
      pts.push([BOX / 2 + Math.cos(t) * rad * 190, BOX / 2 + Math.sin(t) * rad * 170]);
    }
    return pts;
  }
  function simplify(pts, eps) {
    if (pts.length < 3) return pts;
    const [a, b] = [pts[0], pts[pts.length - 1]];
    let idx = 0, best = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = segDist(pts[i], a, b);
      if (d > best) { best = d; idx = i; }
    }
    if (best <= eps) return [a, b];
    return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
  }
  function segDist([x, y], [ax, ay], [bx, by]) {
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy);
  }
  function setShape(pts, closed = true, terrainFrame = null) {
    state.poly = pts.map((p) => [...p]);
    state.closed = closed;
    state.terrainFrame = terrainFrame;
    $("sampleInfo").textContent = "";
    schedule();
  }

  // ---------- drawing canvas ----------
  function toBox(e) {
    const r = draw.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * BOX, ((e.clientY - r.top) / r.height) * BOX];
  }
  const tol = () => (8 * BOX) / draw.getBoundingClientRect().width;
  function hitVertex(p) {
    return state.poly.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < tol());
  }
  function hitEdge(p) {
    const n = state.poly.length;
    for (let i = 0; i < n; i++) {
      if (segDist(p, state.poly[i], state.poly[(i + 1) % n]) < tol() * 0.7) return i + 1;
    }
    return -1;
  }

  draw.addEventListener("pointerdown", (e) => {
    draw.setPointerCapture(e.pointerId);
    const p = toBox(e);
    if (state.closed) {
      const v = hitVertex(p);
      if (v >= 0) {
        if (e.altKey && state.poly.length > 3) { state.poly.splice(v, 1); schedule(); return; }
        drag = v; return;
      }
      const ed = hitEdge(p);
      if (ed >= 0) { state.poly.splice(ed, 0, p); drag = ed; schedule(); return; }
      state.poly = []; state.closed = false;
      state.terrainFrame = null;
      $("sampleInfo").textContent = "";
    } else if (state.poly.length >= 3 && hitVertex(p) === 0) {
      state.closed = true; schedule(); return;
    }
    down = { p, fresh: state.poly.length === 0 };
  });
  draw.addEventListener("pointermove", (e) => {
    const p = toBox(e);
    state.hover = p;
    if (drag !== null) { state.poly[drag] = p; schedule(); return; }
    if (down && down.fresh && !freehand && Math.hypot(p[0] - down.p[0], p[1] - down.p[1]) > 4) {
      freehand = true; state.poly = [down.p];
    }
    if (freehand) {
      const last = state.poly[state.poly.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 3) state.poly.push(p);
    }
    schedule();
  });
  draw.addEventListener("pointerup", () => {
    if (freehand) {
      const s = simplify([...state.poly, state.poly[0]], 1.2).slice(0, -1);
      state.poly = s; state.closed = s.length >= 3;
    } else if (down) {
      state.poly.push(down.p);
    }
    drag = null; down = null; freehand = false;
    schedule();
  });
  draw.addEventListener("pointerleave", () => { state.hover = null; schedule(); });
  draw.addEventListener("dblclick", () => {
    // the two clicks of a double-click each added a vertex at the same spot: drop the duplicate
    const P = state.poly;
    while (P.length > 1 && Math.hypot(P.at(-1)[0] - P.at(-2)[0], P.at(-1)[1] - P.at(-2)[1]) < tol()) P.pop();
    if (P.length >= 3) state.closed = true;
    schedule();
  });
  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;
    if (e.key === "Enter" && state.poly.length >= 3) { state.closed = true; schedule(); }
    if (e.key === "Escape" && !state.closed) { state.poly = []; schedule(); }
  });

  function renderDraw() {
    const dpr = devicePixelRatio || 1, W = draw.clientWidth;
    draw.width = draw.height = Math.round(W * dpr);
    const ctx = draw.getContext("2d");
    ctx.setTransform((dpr * W) / BOX, 0, 0, (dpr * W) / BOX, 0, 0);
    ctx.fillStyle = PAPER; ctx.fillRect(0, 0, BOX, BOX);
    ctx.strokeStyle = "rgba(0,0,0,0.045)"; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let g = 50; g < BOX; g += 50) { ctx.moveTo(g, 0); ctx.lineTo(g, BOX); ctx.moveTo(0, g); ctx.lineTo(BOX, g); }
    ctx.stroke();

    const P = state.poly;
    if (!P.length) {
      ctx.fillStyle = "#b3aca1"; ctx.font = "16px -apple-system, sans-serif"; ctx.textAlign = "center";
      ctx.fillText("click or drag to draw a polygon", BOX / 2, BOX / 2);
      return;
    }
    ctx.beginPath();
    P.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (state.closed) ctx.closePath();
    else if (state.hover && !freehand) ctx.lineTo(...state.hover);
    if (state.closed || P.length >= 3) { ctx.fillStyle = "rgba(70,110,160,0.10)"; ctx.fill(); }
    ctx.strokeStyle = "#3d5f88"; ctx.lineWidth = 1.6; ctx.lineJoin = "round"; ctx.stroke();

    // Direction arrows point toward the drop for cliff and earth-bank previews.
    const n = state.closed ? P.length : P.length - 1;
    ctx.fillStyle = "rgba(61,95,136,0.55)";
    for (let i = 0; i < n; i++) {
      const [ax, ay] = P[i], [bx, by] = P[(i + 1) % P.length], L = Math.hypot(bx - ax, by - ay);
      if (L < 40) continue;
      const ux = (bx - ax) / L, uy = (by - ay) / L, mx = (ax + bx) / 2, my = (ay + by) / 2;
      ctx.beginPath();
      ctx.moveTo(mx + ux * 5, my + uy * 5);
      ctx.lineTo(mx - ux * 4 - uy * 4, my - uy * 4 + ux * 4);
      ctx.lineTo(mx - ux * 4 + uy * 4, my - uy * 4 - ux * 4);
      ctx.fill();
    }
    if (!freehand && P.length < 150) {
      P.forEach(([x, y], i) => {
        ctx.beginPath(); ctx.arc(x, y, i === 0 && !state.closed ? 6 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = "#fff"; ctx.fill(); ctx.lineWidth = 1.4; ctx.stroke();
      });
    }
  }

  // ---------- cards ----------
  const cards = [];
  function buildCards() {
    grid.innerHTML = "";
    cards.length = 0;
    const f = $("filter").value.trim().toLowerCase();
    for (const kind of ["area", "edge"]) {
      const list = surfaces.filter((s) => s.kind === kind && (!f || s.tag.toLowerCase().includes(f)));
      if (!list.length) continue;
      const h = document.createElement("h2");
      h.textContent = kind === "area" ? `Surfaces (${list.length})` : `Edges (${list.length})`;
      grid.appendChild(h);
      for (const s of list) {
        const el = document.createElement("div");
        el.className = "card" + (hasStyle(s.tag) ? "" : " missing");
        el.innerHTML = `<div class="view"><canvas></canvas></div><div class="meta"><span class="tag" title="${s.tag}">${s.tag}</span>` +
          `<span class="count">${hasStyle(s.tag) ? "" : "no style · "}${s.count}×</span></div>`;
        el.addEventListener("click", () => { el.classList.toggle("big"); schedule(); });
        grid.appendChild(el);
        cards.push({ el, canvas: el.querySelector("canvas"), surface: s });
      }
    }
    schedule();
  }

  function renderCard({ canvas, surface }) {
    const dpr = devicePixelRatio || 1, W = canvas.clientWidth;
    if (!W) return;
    canvas.width = canvas.height = Math.round(W * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = PAPER; ctx.fillRect(0, 0, W, W);
    const P = state.poly;
    if (P.length < 2) return;
    const s = (W / BOX) * +$("zoom").value;
    const tx = (x) => (x - BOX / 2) * s + W / 2;
    const poly = P.map(([x, y]) => [tx(x), tx(y)]);
    const edge = surface.kind === "edge";
    if (!edge && P.length < 3) return;
    const frame = terrainSurfaces.includes(surface.tag) ? state.terrainFrame : null;
    const scale = frame ? s / frame.metresPerPx : s;
    const env = {
      symbolScale: +$("symbolScale").value,
      origin: frame ? frame.centre.map((coord) => W / 2 - coord * scale) : [tx(0), tx(0)],
      scale,
      fallLine: frame ? window.RockContours.fallLine : undefined,
      view: [-8, -8, W + 8, W + 8],
      closed: edge ? state.closed : true,
    };
    paint(ctx, poly, surface.tag, env);
    if (surface.tag === ROCK) {
      ctx.save();
      ctx.clip(window.RockContours.polygonPath([poly]), "evenodd");
      if (frame) window.RockContours.paint(ctx, env);
      window.RockContours.paintFractures(ctx, env);
      ctx.restore();
    }
  }

  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      $("zoomOut").textContent = (+$("zoom").value).toFixed(2);
      $("symbolOut").textContent = (+$("symbolScale").value).toFixed(2);
      $("cardOut").textContent = $("cardSize").value;
      grid.style.setProperty("--card", $("cardSize").value + "px");
      renderDraw();
      for (const c of cards) renderCard(c);
    });
  }

  // ---------- controls ----------
  $("clear").onclick = () => setShape([], false);
  $("blob").onclick = () => setShape(blob());
  $("rect").onclick = () => setShape([[150, 170], [450, 170], [450, 430], [150, 430]]);
  for (const id of ["zoom", "symbolScale", "cardSize"]) $(id).addEventListener("input", schedule);
  $("filter").addEventListener("input", buildCards);
  window.addEventListener("resize", schedule);

  // Map polygons retain their location so these previews can use their terrain.
  for (const tag of terrainSurfaces) {
    const surface = surfaces.find((item) => item.tag === tag);
    const areas = window.MAP_DATA?.areas.filter((a) => a.t === tag && a.r.length === 1);
    if (!surface || !areas?.length || !window.RockContours.lines.length) continue;
    surface.samples = areas.slice(0, 4).map(({ r: [path] }) => {
      const pts = [];
      for (let i = 0; i < path.length; i += 2) pts.push([path[i] / 10, path[i + 1] / 10]);
      const x = pts.map((p) => p[0]), y = pts.map((p) => p[1]);
      const left = Math.min(...x), right = Math.max(...x), top = Math.min(...y), bottom = Math.max(...y);
      const centre = [(left + right) / 2, (top + bottom) / 2];
      const metresPerPx = Math.max(right - left, bottom - top) / (BOX - 80);
      const points = pts.map(([px, py]) => [
        BOX / 2 + (px - centre[0]) / metresPerPx, BOX / 2 + (py - centre[1]) / metresPerPx,
      ]);
      return { points, metresPerPx, terrainFrame: { centre, metresPerPx } };
    });
  }

  const sel = $("sampleTag");
  if (!window.SURFACES) {
    sel.disabled = $("sampleNext").disabled = true;
    $("sampleInfo").textContent = "Showing built-in styles. Run scripts/extract_surfaces.py for local samples.";
  }
  for (const s of surfaces.filter((s) => s.samples.length)) {
    const o = document.createElement("option");
    o.value = s.tag; o.textContent = `${s.tag} (${s.samples.length})`;
    sel.appendChild(o);
  }
  $("sampleNext").onclick = () => {
    const s = surfaces.find((x) => x.tag === sel.value);
    if (!s) return;
    const i = (sampleIdx[s.tag] = ((sampleIdx[s.tag] ?? -1) + 1) % s.samples.length);
    const sm = s.samples[i];
    setShape(sm.points, true, sm.terrainFrame);
    $("sampleInfo").textContent = `${s.tag} sample ${i + 1}/${s.samples.length} · ${sm.points.length} vertices · ` +
      `${Math.round(sm.metresPerPx * BOX)} m across the box${sm.terrainFrame ? " · elevation contours" : ""}`;
  };

  setShape(blob(42));
  buildCards();
})();
