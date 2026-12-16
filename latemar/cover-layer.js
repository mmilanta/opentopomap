"use strict";

// Render the generalised OSM preview, full editable polygons and file edits on
// one transparent canvas. Clear the underlying fill wherever a more precise
// source supplies geometry, including holes and local removals.
function worldCover(map, colors, operations, label) {
  const el = id => document.getElementById(id);
  const canvas = L.DomUtil.create("canvas", "leaflet-zoom-hide", map.getPanes().overlayPane);
  canvas.id = "world-cover";
  const ctx = canvas.getContext("2d");
  // In Local the OSM strokes must stay independent of fill opacity. Draw
  // them separately so area edits can replace them along with OSM cover.
  const borders = document.createElement("canvas").getContext("2d");
  let merged, areas = [], areaBounds;
  function surveyPoint(x, y) {
    return L.Projection.SphericalMercator.unproject(L.point(
      extent[0] + x * (extent[2] - extent[0]) / imageWidth,
      extent[3] - y * (extent[3] - extent[1]) / imageHeight));
  }
  const studyBounds = L.latLngBounds([[46.333, 11.50], [46.435, 11.64]]);
  const surveyCredit = '<a href="https://creativecommons.org/licenses/by/4.0/">South Tyrol · CC BY 4.0</a> · <a href="sources.html" target="_blank">Trentino · AGEA · Sources</a>';
  const localColors = {
    shingle: colors["natural=shingle"],
    forest: "#98d792", scrub: "#48d1ad", grassland: "#ebdd7b", "bare-rock": "#f4a8bd",
    scree: "#f8aa68", water: "#78cff7", stone: "#71e6ed", "bare-ground": "#e3bc96", "mixed-alpine": "#c0b6ef",
  };
  const cache = new WeakMap();
  let active = false;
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

  el("survey-detail").onchange = event => {
    if (!event.target.value) return;
    const [x, y, level = 18] = event.target.value.split(",").map(Number);
    map.setView(surveyPoint(x, y), level, {animate: false});
    event.target.value = "";
  };

  // The same aerial layer is used for all three modes, across both provinces.
  const agea = L.tileLayer("https://geoportale.agea.gov.it/image/rest/services/AgEA/Ortofoto_AgEA_2023/ImageServer/tile/{z}/{y}/{x}", {
    minZoom: 12, maxNativeZoom: 18, maxZoom: 21, bounds: studyBounds, noWrap: true, zIndex: 4,
    attribution: '© <a href="https://geoportale.agea.gov.it/">AGEA · 2023</a> · <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>',
  });
  function updateImagery() {
    const here = map.getZoom() >= 12 && studyBounds.intersects(map.getBounds());
    const name = el("basemap").value;
    el("auto-imagery").textContent = here ? "Auto · AGEA aerial 2023" : "Auto · Esri World Imagery";
    if (here && (name === "auto" || name === "agea")) agea.addTo(map);
    else agea.remove();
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
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (const ring of f.loadGeometry()) {
          ring.forEach(({x, y}, j) => {
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
            if (j) path.lineTo(x, y);
            else path.moveTo(x, y);
          });
          path.closePath();
        }
        shapes.push({tag, path, extent: f.extent, left, right, top, bottom});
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
    const here = map.getZoom() >= 11 && studyBounds.intersects(map.getBounds());
    el("survey-panel").hidden = !here || !window.localAssets.survey;
    const enabled = mode !== "osm" && map.getZoom() >= 9 && Boolean(areaBounds?.intersects(map.getBounds()));
    if (active !== enabled) {
      active = enabled;
      if (active) map.attributionControl.addAttribution(surveyCredit);
      else map.attributionControl.removeAttribution(surveyCredit);
    }
    updateImagery();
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
    merged = null;
    redraw();
  }
  function redraw() {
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
    const surveyWidth = Math.min(1.4, Math.max(.25, scale * .32));
    let joining = active && mode === "local";
    if (joining) {
      borders.canvas.width = canvas.width;
      borders.canvas.height = canvas.height;
    }
    function transform(origin, units = 1) {
      const x = origin.x * scale - pixels.min.x, y = origin.y * scale - pixels.min.y;
      const factor = scale * units;
      ctx.setTransform(factor * ratio, 0, 0, factor * ratio, x * ratio, y * ratio);
      if (joining) borders.setTransform(factor * ratio, 0, 0, factor * ratio, x * ratio, y * ratio);
      return factor;
    }
    // Retain the visible source paths, grouped by class, for joining edges
    // against both the tiled preview and the full OSM polygons.
    const sources = new Map();
    let tileClip;
    function paint(path, color, factor, width, dashed) {
      if (joining) {
        if (!sources.has(color)) sources.set(color, []);
        sources.get(color).push({path, matrix: ctx.getTransform(), tileClip});
      }
      ctx.fillStyle = color;
      ctx.globalAlpha = joining ? 1 : opacity;
      ctx.fill(path, "evenodd");
      const pen = joining ? borders : ctx;
      pen.strokeStyle = color;
      pen.globalAlpha = .92;
      pen.lineWidth = width / factor;
      pen.setLineDash(dashed ? [5 / factor, 3 / factor] : []);
      pen.stroke(path);
    }
    function polygon(geometry, style, feature) {
      const item = shape(geometry);
      if (!viewport.intersects(item.box)) return;
      const factor = transform(item.origin);
      if (!style) {
        for (const target of joining ? [ctx, borders] : [ctx]) {
          target.globalCompositeOperation = "destination-out";
          target.globalAlpha = 1;
          target.fill(item.path, "evenodd");
          target.globalCompositeOperation = "source-over";
        }
        hits.push({item}); // Erased preview areas must not accept clicks.
        return;
      }
      const [name, color] = style;
      legend.set(name, color);
      const width = feature.op === "paint" ? surveyWidth : 1.6;
      paint(item.path, color, factor, width, ["remove", "conflict"].includes(feature.op));
      hits.push({item, feature});
    }

    // Faces are disjoint. Collect them by cover, and clip strokes to the
    // exterior of the compound path so OSM splits never outline a stand twice.
    function collect() {
      const groups = new Map(), features = [];
      for (const f of areas) {
        const item = shape(f.geometry);
        if (!viewport.intersects(item.box)) continue;
        const name = f.after.slice(6);
        const conflict = f.before.some(([id, tag, version]) => {
          const source = base.get(id);
          return source && (tag.split("+")[0] !== source.tag || (version && version !== source.version));
        });
        const style = conflict ? operations.conflict : mode === "local" ?
          [label(f.after), localColors[name]] : !f.before.length ? operations.add : operations.modify;
        const [title, color] = style;
        if (!groups.has(color)) groups.set(color, {title, path: new Path2D()});
        const offset = item.origin.subtract(viewport.min);
        groups.get(color).path.addPath(item.path, new DOMMatrix().translate(offset.x, offset.y));
        features.push({item, feature: f});
      }
      return {features, groups};
    }
    function drawAreas() {
      merged ??= collect();
      const {features, groups} = merged;
      hits.push(...features);
      const factor = transform(viewport.min);
      ctx.globalAlpha = 1;
      borders.globalCompositeOperation = "destination-out";
      for (const [color, {title, path}] of groups) {
        legend.set(title, color);
        ctx.fillStyle = color;
        ctx.fill(path, "evenodd");
        if (joining) {
          borders.globalAlpha = 1;
          borders.fill(path, "evenodd");
          borders.lineWidth = 1.8 / factor;
          borders.stroke(path);
        }
      }
      ctx.save();
      ctx.resetTransform();
      ctx.globalCompositeOperation = "destination-in";
      ctx.globalAlpha = opacity;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      if (joining) ctx.drawImage(borders.canvas, 0, 0);
      ctx.restore();
      const local = joining;
      joining = false;
      for (const [color, {path}] of groups) {
        // Stroke outside the combined cover. Where the adjoining OSM class
        // matches, remove just that span from the outline before compositing.
        const matching = local && sources.get(color);
        const pen = matching ? borders : ctx;
        pen.save();
        if (matching) {
          pen.resetTransform();
          pen.clearRect(0, 0, canvas.width, canvas.height);
          pen.setTransform(ctx.getTransform());
          pen.globalCompositeOperation = "source-over";
        }
        const outside = new Path2D(path);
        outside.rect(-1, -1, size.x / factor + 2, size.y / factor + 2);
        pen.clip(outside, "evenodd");
        pen.strokeStyle = color;
        pen.lineWidth = 2 * surveyWidth / factor;
        pen.lineJoin = "round";
        pen.globalAlpha = .92;
        pen.stroke(path);
        pen.restore();
        if (!matching) continue;
        pen.globalCompositeOperation = "destination-out";
        pen.globalAlpha = 1;
        for (const source of matching) {
          pen.save();
          pen.resetTransform();
          if (source.tileClip) pen.clip(source.tileClip);
          pen.setTransform(source.matrix);
          pen.fill(source.path, "evenodd");
          pen.restore();
        }
        ctx.save();
        ctx.resetTransform();
        ctx.globalAlpha = 1;
        ctx.drawImage(pen.canvas, 0, 0);
        ctx.restore();
      }
    }

    function baseColor(tag) {
      return joining ? localColors[osmClasses[tag]] || colors[tag] : colors[tag];
    }
    let pending = 0, failed = 0;
    for (const tile of visibleTiles.values()) {
      if (tile.failed) { failed++; continue; }
      if (!tile.shapes) { pending++; continue; }
      const targets = joining ? [ctx, borders] : [ctx];
      for (const target of targets) target.save();
      transform(tile.start);
      if (joining) {
        const rect = new Path2D();
        rect.rect(0, 0, tile.size, tile.size);
        tileClip = new Path2D();
        tileClip.addPath(rect, ctx.getTransform());
      }
      for (const target of targets) {
        target.beginPath();
        target.rect(0, 0, tile.size, tile.size);
        target.clip();
      }
      for (const {tag, path, extent} of tile.shapes) {
        const factor = transform(tile.start, tile.size / extent);
        const color = baseColor(tag);
        paint(path, color, factor, joining ? Math.min(surveyWidth, .9) : .9);
        legend.set(label(tag), color);
      }
      for (const target of targets) target.restore();
      tileClip = null;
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
      const style = mode === "diff" || f.op === "conflict" ? operations[f.op] : [label(f.tag), baseColor(f.tag)];
      polygon(f.geometry, style, f);
    }
    for (const f of live) if (!f.op) editable(f);
    if (active) drawAreas();
    // User edits win over earlier area corrections, including removals.
    if (mode === "local") {
      const visible = new Set(live.map(item => item.id));
      for (const f of base.values()) {
        if (!visible.has(f.id)) polygon(f.geometry);
      }
    }
    for (const f of live) if (f.op) {
      if (mode === "local") polygon(f.geometry);
      editable(f);
    }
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
      if (!contains(item, p)) continue;
      return feature;
    }
    if (mode !== "diff") return previewAt(p);
  }
  function previewAt(p) {
    // Shortbread has generalised geometry without stable OSM IDs. Pick
    // the visible path in its tile coordinates, respecting clipping and holes.
    for (const {start, size, shapes} of visibleTiles.values()) {
      const x = (p.x - start.x) / size, y = (p.y - start.y) / size;
      if (!shapes || x < 0 || x >= 1 || y < 0 || y >= 1) continue;
      for (let i = shapes.length - 1; i >= 0; i--) {
        const {path, tag, extent, left, top, right, bottom} = shapes[i];
        const u = x * extent, v = y * extent;
        if (u < left || v < top || u > right || v > bottom) continue;
        if (ctx.isPointInPath(path, u, v, "evenodd")) return {tag, preview: true};
      }
    }
  }
  map.on("moveend resize", update);
  return {
    set(features, source, overlay, patches) {
      if (areas !== patches) {
        areas = patches;
        areaBounds = L.latLngBounds([]);
        for (const edit of areas) for (const [lon, lat] of edit.geometry.coordinates[0]) {
          areaBounds.extend([lat, lon]);
        }
        if (!areaBounds.isValid()) areaBounds = null;
      }
      live = features;
      base = source;
      mode = overlay;
      update();
    },
    hide(hidden) { canvas.hidden = hidden; },
    pick, sourcesAt, redraw,
  };
}
