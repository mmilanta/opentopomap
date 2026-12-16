"use strict";

// Keep linear features separate from polygon conversion. In particular, a
// cliff that returns to its first node still has an oriented edge.
function osmLandforms(elements) {
  const nodes = new Map();
  for (const e of elements) if (e.type === "node") nodes.set(e.id, e);
  const result = [];
  for (const e of elements) {
    const kind = e.tags?.natural;
    let coordinates;
    if (e.type === "node" && ["peak", "saddle"].includes(kind)) {
      coordinates = [e.lon, e.lat];
    } else if (e.type === "way" && e.tags?.area !== "yes" && ["ridge", "arete", "cliff"].includes(kind)) {
      const points = e.geometry || e.nodes.map(id => nodes.get(id));
      if (points.length < 2 || points.some(p => !p)) continue;
      coordinates = points.map(p => [p.lon, p.lat]);
    } else continue;
    result.push({id: e.type + "/" + e.id, version: e.version, name: e.tags.name, ele: e.tags.ele, kind, coordinates});
  }
  return result;
}

function worldLandforms(map, notify) {
  const el = id => document.getElementById(id);
  const canvas = L.DomUtil.create("canvas", "leaflet-zoom-hide", map.getPanes().overlayPane);
  canvas.id = "world-terrain";
  const ctx = canvas.getContext("2d");
  const base = new Map(), hits = [];
  let mode = "local", edits = new Map(), loading = false, cacheReady = false;
  const controls = {cliff: "cliffs", ridge: "ridges", arete: "ridges", peak: "summits", saddle: "summits"};
  const load = el("load-terrain");

  function feature(f) {
    const point = f.kind === "peak" || f.kind === "saddle";
    const coords = point ? [f.coordinates] : f.coordinates;
    const points = coords.map(([lng, lat]) => L.latLng(lat, lng));
    return {...f, point, points, bounds: L.latLngBounds(points)};
  }
  function ingest(items, initial = false) {
    for (const item of items) {
      if (!initial || !base.has(item.id)) base.set(item.id, feature(item));
    }
    redraw();
  }
  function refresh() {
    if (loading || map.getZoom() < 13) return;
    const b = map.getBounds();
    const box = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map(x => x.toFixed(7)).join(",");
    const query = '[out:json][timeout:20];(way[natural~"^(cliff|ridge|arete)$"](' + box +
      ');node[natural~"^(peak|saddle)$"](' + box + '););out meta geom;';
    loading = true;
    load.textContent = "Loading…";
    load.disabled = true;
    fetch("https://overpass-api.de/api/interpreter?data=" + encodeURIComponent(query),
      {signal: AbortSignal.timeout(26000)})
      .then(res => { if (!res.ok) throw Error(); return res.json(); })
      .then(data => {
        if (data.remark) throw Error();
        const items = osmLandforms(data.elements);
        // Overpass selects ways with at least one node in the box.
        for (const f of base.values()) if (f.points.some(p => b.contains(p))) base.delete(f.id);
        ingest(items);
        notify("Loaded " + items.length + " OSM terrain features.");
      })
      .catch(() => notify("Terrain request failed. Zoom to 16 and use Load OSM here to retry."))
      .finally(() => {
        loading = false;
        load.textContent = "Load terrain here";
        redraw();
      });
  }
  load.onclick = refresh;

  function stroke(path, color, width, dash = []) {
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke(path);
    ctx.setLineDash([]);
  }
  // Screen-space ticks on the right, the downhill side of an OSM cliff.
  function cliffTicks(path, points, size) {
    let next = 6;
    for (let i = 1; i < points.length; i++) {
      const a = points[i-1], b = points[i], length = b.distanceTo(a);
      if (!length) continue;
      const dx = (b.x-a.x)/length, dy = (b.y-a.y)/length;
      for (; next < length; next += 12) {
        const x = a.x + dx*next, y = a.y + dy*next;
        if (x < -8 || y < -8 || x > size.x+8 || y > size.y+8) continue;
        path.moveTo(x, y);
        path.lineTo(x - dy*6, y + dx*6);
      }
      next -= length;
    }
  }
  function draw(f, state, size, zoom) {
    const pts = f.points.map(p => map.latLngToContainerPoint(p));
    const path = new Path2D();
    const {x, y} = pts[0];
    const cliff = f.kind === "cliff";
    const color = {conflict: "#df9cff", original: "#ff96a6", added: "#45e5cf", changed: "#ffad45"}[state] ||
      (cliff ? "#ffcc92" : "#7ae8ff");
    if (f.point) {
      if (f.kind === "peak") {
        path.moveTo(x,y-7); path.lineTo(x-6,y+5); path.lineTo(x+6,y+5); path.closePath();
      } else {
        path.moveTo(x-6,y-5); path.lineTo(x+6,y+5); path.lineTo(x+6,y-5); path.lineTo(x-6,y+5); path.closePath();
      }
      stroke(path, "#14212b", 3);
      ctx.fillStyle = f.kind === "peak" ? "#fff4bc" : "#bafaea";
      ctx.fill(path);
      if (f.ele && zoom >= 15) {
        ctx.font = "bold 11px system-ui";
        ctx.strokeText(f.ele, x+9, y+4);
        ctx.fillText(f.ele, x+9, y+4);
      }
    } else {
      path.moveTo(x, y);
      for (const p of pts.slice(1)) path.lineTo(p.x, p.y);
      if (cliff && zoom >= 14 && state !== "original") cliffTicks(path, pts, size);
      const dash = state === "original" ? [3,6] : cliff ? [] : [8,5];
      stroke(path, "#17222be6", 4, dash);
      stroke(path, color, 2, dash);
    }
    hits.push({f, state, path});
  }
  function redraw() {
    if (map.getZoom() === undefined) return;
    const zoom = map.getZoom(), bounds = map.getBounds();
    load.disabled = loading || zoom < 13;
    hits.length = 0;
    const size = map.getSize(), scale = Math.min(devicePixelRatio || 1, 2);
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0,0]));
    canvas.width = size.x * scale;
    canvas.height = size.y * scale;
    canvas.style.width = size.x + "px";
    canvas.style.height = size.y + "px";
    ctx.scale(scale,scale);
    ctx.lineCap = ctx.lineJoin = "round";
    const visible = f => el(controls[f.kind]).checked && bounds.intersects(f.bounds);
    const layers = [], points = [];
    let pending = 0;
    if (zoom >= 12) {
      for (const f of base.values()) {
        const change = mode !== "osm" && edits.get(f.id);
        if (!visible(f) && !(change && visible(change))) continue;
        if (!change) {
          if (mode !== "diff") (f.point ? points : layers).push([f, "osm"]);
          continue;
        }
        const geometry = {type: "LineString", coordinates: f.coordinates};
        if (change.version !== f.version || change.kind !== f.kind || change.shape !== CoverPatch.fingerprint(geometry)) {
          layers.push([f, "conflict"]);
        } else {
          if (mode === "diff") layers.push([f, "original"]);
          layers.push([{...change, name: f.name}, mode === "diff" ? "changed" : "local"]);
        }
      }
      if (mode !== "osm") for (const f of edits.values()) {
        if (!visible(f)) continue;
        if (f.id.startsWith("terrain/")) layers.push([f, mode === "diff" ? "added" : "local"]);
        else if (!base.has(f.id)) pending++;
      }
    }
    for (const [f,state] of [...layers, ...points]) draw(f, state, size, zoom);
    ctx.resetTransform();
    ctx.lineWidth = 12;
    el("terrain-info").textContent = zoom < 12 ? "Zoom to 12 for terrain." :
      pending ? pending + " edits need OSM terrain. Load this view to compare." :
      mode === "diff" ? "Pink dashes show OSM. Orange marks revisions and teal marks additions." :
      hits.length ? "Cliff ticks point downhill. Dashed lines follow ridges." :
      zoom < 13 ? "Zoom to 13 to load terrain." : "Load terrain for the current view.";
  }
  let tried = false;
  function initialLoad() {
    if (!cacheReady || tried || map.getZoom() < 13) return;
    if ([...edits.values()].some(f => f.version && !base.has(f.id) && f.bounds.intersects(map.getBounds()))) {
      tried = true;
      refresh();
    }
  }
  const cached = window.localAssets.terrain
    ? fetch("cache/landforms.json").then(r => r.ok ? r.json() : []) : Promise.resolve([]);
  cached.then(items => ingest(items, true))
    .catch(() => {}).finally(() => { cacheReady = true; initialLoad(); });
  for (const id of new Set(Object.values(controls))) el(id).onchange = redraw;
  map.on("moveend resize", () => { redraw(); initialLoad(); });
  return {
    setEdits(changes) {
      edits = new Map(changes.map(e => [e.id, feature({...e, coordinates: e.geometry.coordinates})]));
      initialLoad();
    },
    setMode(value) { mode = value; redraw(); },
    ingest(elements) { ingest(osmLandforms(elements)); },
    pick(latlng) {
      const p = map.latLngToContainerPoint(latlng);
      for (let i = hits.length-1; i >= 0; i--) {
        const hit = hits[i];
        if (ctx.isPointInStroke(hit.path, p.x, p.y)) return hit;
      }
    },
  };
}
