"use strict";

// Render the generalised OSM preview, full editable polygons and survey on
// one transparent canvas. Clear the underlying fill wherever a more precise
// source supplies geometry, including holes and local removals.
function worldCover(map, colors, operations, label) {
  const el = id => document.getElementById(id);
  const canvas = L.DomUtil.create("canvas", "leaflet-zoom-hide", map.getPanes().overlayPane);
  canvas.id = "world-cover";
  const ctx = canvas.getContext("2d");
  function surveyPoint(x, y) {
    return L.Projection.SphericalMercator.unproject(L.point(
      extent[0] + x * (extent[2] - extent[0]) / imageWidth,
      extent[3] - y * (extent[3] - extent[1]) / imageHeight));
  }
  const surveyBounds = L.latLngBounds(surveyPoint(0, 0), surveyPoint(imageWidth, imageHeight));
  const surveyCredit = '<a href="https://creativecommons.org/licenses/by/4.0/">South Tyrol · CC BY 4.0</a>';
  const localColors = {
    forest: "#98d792", scrub: "#48d1ad", grassland: "#ebdd7b", "bare-rock": "#f4a8bd",
    scree: "#f8aa68", water: "#78cff7", stone: "#71e6ed", "bare-ground": "#e3bc96", "mixed-alpine": "#c0b6ef",
  };
  const cache = new WeakMap();
  let dataset, loading, surveyActive = false;
  let live = [], base = new Map(), mode = "local", hits = [], frame;
  const visibleTiles = new Map();
  const server = location.protocol.startsWith("http");
  const zoom = 14;

  // Keep path coordinates near their origin to retain sub-metre precision
  // when the same path is drawn at several zoom levels.
  function shape(geometry) {
    if (cache.has(geometry)) return cache.get(geometry);
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    const path = new Path2D();
    const box = new L.Bounds();
    let origin;
    for (const polygon of polygons) for (const ring of polygon) {
      ring.forEach(([lng, lat], i) => {
        const p = map.project([lat, lng], zoom);
        origin ??= p;
        box.extend(p);
        if (i) path.lineTo(p.x - origin.x, p.y - origin.y);
        else path.moveTo(p.x - origin.x, p.y - origin.y);
      });
      path.closePath();
    }
    const item = {path, origin, box};
    cache.set(geometry, item);
    return item;
  }

  function script(name) {
    return new Promise((resolve, reject) => {
      const node = document.createElement("script");
      node.onload = resolve;
      node.onerror = reject;
      node.src = name + ".js";
      document.head.append(node);
    });
  }
  async function loadSurvey() {
    await Promise.all(["covers", "traced", "comparison"].map(script));
    const local = window.LATEMAR_TRACED;
    const osm = window.LATEMAR_COVERS;
    const {saved} = readSurveyReviews(local.features);
    for (const f of local.features) {
      const choice = saved.decisions?.[f.id];
      if (choice) f.properties.tag = choice.tag;
    }
    const differences = comparisonLayer(local, osm, window.LATEMAR_COMPARISON);
    if (!differences) throw Error("Survey geometry mismatch");
    // The cropped snapshot is a comparison input only. Its boundary cuts
    // through real polygons and must never replace the worldwide OSM layer.
    dataset = {local: local.features, diff: differences().features};
    update();
  }
  el("survey-enabled").onchange = update;
  el("survey-detail").onchange = event => {
    if (!event.target.value) return;
    const [x,y] = event.target.value.split(",").map(Number);
    map.setView(surveyPoint(x, y), 18, {animate: false});
    event.target.value = "";
  };

  // Automatic imagery follows the survey. Explicit worldwide backgrounds
  // stay fixed when switching between overlays.
  const aerial = L.imageOverlay("orthophoto.webp", surveyBounds, {pane: "tilePane", zIndex: 5});
  const details = surveyTiles.map(([x,y,w,h]) => L.imageOverlay("details/" + x + "-" + y + ".webp",
    [surveyPoint(x, y), surveyPoint(x + w, y + h)], {pane: "tilePane", zIndex: 6}));
  function updateImagery() {
    const show = surveyActive && el("basemap").value === "auto";
    el("auto-imagery").textContent = surveyActive ? "Auto · Latemar aerial 2023" : "Auto · Esri World Imagery";
    if (show && !map.hasLayer(aerial)) {
      aerial.addTo(map);
      const clip = window.LATEMAR_FOOTPRINT.coordinates[0].map(([lng, lat]) => {
        const p = L.Projection.SphericalMercator.project(L.latLng(lat, lng));
        return (p.x - extent[0]) * 100 / (extent[2] - extent[0]) + "% " +
          (extent[3] - p.y) * 100 / (extent[3] - extent[1]) + "%";
      });
      aerial.getElement().style.clipPath = "polygon(" + clip.join(",") + ")";
    } else if (!show && map.hasLayer(aerial)) {
      aerial.remove();
    }
    for (const tile of details) {
      if (show && map.getZoom() >= 17 && tile.getBounds().intersects(map.getBounds())) tile.addTo(map);
      else tile.remove();
    }
  }
  el("basemap").addEventListener("change", updateImagery);

  function tileShapes(buffer) {
    const layers = decodeCoverTile(buffer);
    const shapes = [];
    for (const layer of [layers.land, layers.sites, layers.water_polygons]) {
      if (!layer) continue;
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        if (f.type !== 3) continue;
        const kind = f.properties.kind;
        let tag = ["natural=", "landuse="].map(k => k + kind).find(t => Object.hasOwn(colors, t));
        if (!tag && layer === layers.water_polygons) tag = "natural=water";
        if (!tag) continue;
        const path = new Path2D();
        for (const ring of f.loadGeometry()) {
          ring.forEach(({x, y}, j) => {
            if (j) path.lineTo(x, y);
            else path.moveTo(x, y);
          });
          path.closePath();
        }
        shapes.push({tag, path, extent: f.extent});
      }
    }
    return shapes;
  }
  function requestTile(key, start, size) {
    const abort = new AbortController();
    const tile = {start, size, abort};
    visibleTiles.set(key, tile);
    fetch("https://vector.openstreetmap.org/shortbread_v1/" + key + ".mvt", {signal: abort.signal})
      .then(response => {
        if (!response.ok) throw Error("Tile unavailable");
        return response.arrayBuffer();
      }).then(buffer => { tile.shapes = tileShapes(buffer); })
      .catch(() => { tile.failed = true; })
      .finally(schedule);
  }

  function update() {
    const here = map.getZoom() >= 11 && surveyBounds.intersects(map.getBounds());
    el("survey-panel").hidden = !here;
    el("survey-toggle").hidden = el("survey-info").hidden = mode === "osm";
    const enabled = mode !== "osm" && here && el("survey-enabled").checked;
    if (enabled && !dataset && !loading) {
      el("survey-info").textContent = "Opening local survey…";
      loading = loadSurvey().catch(() => {
        el("survey-info").textContent = "Survey unavailable. Check the local map files and retry.";
        loading = null;
      });
    }
    if (surveyActive !== Boolean(enabled && dataset)) {
      surveyActive = Boolean(enabled && dataset);
      if (surveyActive) map.attributionControl.addAttribution(surveyCredit);
      else map.attributionControl.removeAttribution(surveyCredit);
    }
    updateImagery();
    if (!enabled || dataset) {
      const names = {local: "local polygons including review edits", diff: "differences from the survey OSM snapshot"};
      el("survey-info").textContent = surveyActive
        ? dataset[mode].length.toLocaleString() + " " + names[mode] + "."
        : "Survey hidden. Showing world data only.";
    }
    const needed = new Set();
    if (server && mode !== "diff" && map.getZoom() >= 9) {
      const z = Math.min(zoom, Math.floor(map.getZoom()));
      const size = 256 * map.getZoomScale(zoom, z);
      const bounds = map.getPixelBounds();
      const width = 256 * map.getZoomScale(map.getZoom(), z);
      const first = bounds.min.divideBy(width).floor(), last = bounds.max.divideBy(width).floor();
      for (let y = first.y; y <= last.y; y++) for (let x = first.x; x <= last.x; x++) {
        if (x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) continue;
        const key = [z,x,y].join("/");
        needed.add(key);
        if (!visibleTiles.has(key)) requestTile(key, L.point(x * size, y * size), size);
      }
    }
    for (const [key, tile] of visibleTiles) {
      if (needed.has(key)) continue;
      tile.abort.abort();
      visibleTiles.delete(key);
    }
    schedule();
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function draw() {
    frame = null;
    hits = [];
    const legend = new Map();
    const ratio = window.devicePixelRatio || 1;
    const size = map.getSize();
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0,0]));
    canvas.width = size.x * ratio;
    canvas.height = size.y * ratio;
    canvas.style.width = size.x + "px";
    canvas.style.height = size.y + "px";
    const scale = map.getZoomScale(map.getZoom(), zoom);
    const pixels = map.getPixelBounds();
    const viewport = L.bounds(pixels.min.divideBy(scale), pixels.max.divideBy(scale));
    const opacity = el("opacity").value / 100;
    function transform(origin, units = 1) {
      const x = origin.x * scale - pixels.min.x, y = origin.y * scale - pixels.min.y;
      const factor = scale * units;
      ctx.setTransform(factor * ratio, 0, 0, factor * ratio, x * ratio, y * ratio);
      return factor;
    }
    function paint(path, color, factor, width, dashed) {
      ctx.fillStyle = ctx.strokeStyle = color;
      ctx.globalAlpha = opacity;
      ctx.fill(path, "evenodd");
      ctx.globalAlpha = .92;
      ctx.lineWidth = width / factor;
      ctx.setLineDash(dashed ? [5 / factor, 3 / factor] : []);
      ctx.stroke(path);
    }
    function polygon(geometry, style, feature) {
      const item = shape(geometry);
      if (!viewport.intersects(item.box)) return;
      const factor = transform(item.origin);
      if (!style) {
        ctx.globalCompositeOperation = "destination-out";
        ctx.globalAlpha = 1;
        ctx.fill(item.path, "evenodd");
        ctx.globalCompositeOperation = "source-over";
        hits.push({item}); // Erased preview areas must not accept clicks.
        return;
      }
      const [name, color] = style;
      legend.set(name, color);
      const width = feature.survey ? Math.min(1.4, Math.max(.25, scale * .32)) : 1.6;
      paint(item.path, color, factor, width, ["remove", "conflict"].includes(feature.op));
      hits.push({item, feature});
    }

    let pending = 0, failed = 0;
    for (const tile of visibleTiles.values()) {
      if (tile.failed) { failed++; continue; }
      if (!tile.shapes) { pending++; continue; }
      ctx.save();
      transform(tile.start);
      ctx.beginPath();
      ctx.rect(0, 0, tile.size, tile.size);
      ctx.clip();
      for (const {tag, path, extent} of tile.shapes) {
        const factor = transform(tile.start, tile.size / extent);
        paint(path, colors[tag], factor, .9);
        legend.set(label(tag), colors[tag]);
      }
      ctx.restore();
    }
    el("preview-info").textContent = mode === "diff" ? "" :
      !server ? "Use the local server for the worldwide OSM preview." :
      failed ? "Some OSM preview tiles are unavailable." :
      pending ? "Loading OSM preview…" : visibleTiles.size ? "Select a cover area to inspect it." :
      "Zoom to level 9 for an OSM preview.";

    // Live objects replace their generalised counterparts. The original
    // outline is erased even when the local edit removes that cover.
    if (mode !== "diff") {
      for (const f of base.values()) polygon(f.geometry);
    }
    function editable(f) {
      const style = mode === "diff" || f.op === "conflict" ? operations[f.op] : [label(f.tag), colors[f.tag]];
      polygon(f.geometry, style, f);
    }
    for (const f of live) if (!f.op) editable(f);
    if (surveyActive) {
      if (mode === "local") polygon(window.LATEMAR_FOOTPRINT);
      for (const f of dataset[mode]) {
        const tag = f.properties.tag;
        const style = mode === "diff" ? differenceStyles[tag] :
          [label(tag), localColors[tag.slice(6)]];
        polygon(f.geometry, style, {...f, survey: true});
      }
    }
    // Explicit user edits take precedence over a bundled survey.
    for (const f of live) if (f.op) editable(f);
    el("legend").replaceChildren();
    for (const [name, color] of legend) {
      const node = document.createElement("span");
      node.textContent = name;
      node.style.setProperty("--swatch", color);
      el("legend").append(node);
    }
  }

  function contains(item, p) {
    return item.box.contains(p) &&
      ctx.isPointInPath(item.path, p.x - item.origin.x, p.y - item.origin.y, "evenodd");
  }
  function sourcesAt(latlng) {
    const p = map.project(latlng, zoom);
    ctx.resetTransform();
    return [...base.values()].filter(f => contains(shape(f.geometry), p));
  }
  function pick(latlng) {
    if (canvas.hidden) return;
    const p = map.project(latlng, zoom);
    ctx.resetTransform();
    for (let i = hits.length - 1; i >= 0; i--) {
      const {item, feature} = hits[i];
      if (contains(item, p)) return feature;
    }
    // Shortbread has generalised geometry without stable OSM IDs. Pick
    // the visible path in its tile coordinates, respecting clipping and holes.
    for (const {start, size, shapes} of visibleTiles.values()) {
      const x = (p.x - start.x) / size, y = (p.y - start.y) / size;
      if (!shapes || x < 0 || x >= 1 || y < 0 || y >= 1) continue;
      for (let i = shapes.length - 1; i >= 0; i--) {
        const {path, tag, extent} = shapes[i];
        if (ctx.isPointInPath(path, x * extent, y * extent, "evenodd")) return {tag, preview: true};
      }
    }
  }
  map.on("moveend resize", update);
  return {
    set(features, source, overlay) { live = features; base = source; mode = overlay; update(); },
    hide(hidden) { canvas.hidden = hidden; },
    pick, sourcesAt, redraw: schedule,
  };
}
