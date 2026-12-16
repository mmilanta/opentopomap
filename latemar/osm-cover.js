"use strict";

// The editing API includes relations that touch the viewport, but only those
// member ways that intersect it. Assemble full boundaries before converting.
async function editingCover(data, colors, fetchRelation, convert, progress) {
  function coverTag(tags) {
    if (!tags || tags.area === "no") return;
    return ["natural", "landuse", "landcover"].map(k => k + "=" + tags[k]).find(t => Object.hasOwn(colors, t));
  }
  const objects = new Map(data.elements.map(e => [e.type + "/" + e.id, e]));
  const candidates = new Set(objects.keys());
  function incomplete(relation) {
    return relation.members.some(m => m.type === "way" && !objects.has("way/" + m.ref));
  }
  const partial = data.elements.filter(e => e.type === "relation" && e.tags?.type === "multipolygon" &&
    coverTag(e.tags) && incomplete(e));
  // Avoid fan-out on large or dense edits. The tile preview fills gaps for
  // objects that couldn't be loaded for editing.
  const limit = Math.min(partial.length, 12);
  for (let i = 0; i < limit; i++) {
    const relation = partial[i];
    if (!incomplete(relation)) continue;
    progress(i + 1, limit);
    try {
      const full = await fetchRelation(relation.id);
      for (const item of full.elements) {
        const key = item.type + "/" + item.id;
        if (!objects.has(key) || objects.get(key).version < item.version) objects.set(key, item);
      }
    } catch (error) {
      if (error.status === 429 || error.status === 509 || error.name === "TimeoutError") break;
    }
  }
  const pending = new Set(partial.map(r => "relation/" + r.id));
  const geojson = convert({elements: structuredClone([...objects.values()])}, {flatProperties: false});
  const base = new Map();
  for (const {id, properties, geometry} of geojson.features) {
    if (!candidates.has(id)) continue;
    const {tags, meta, tainted} = properties;
    const tag = coverTag(tags);
    if (!tag) continue;
    if (tainted) { pending.add(id); continue; }
    if (!["Polygon", "MultiPolygon"].includes(geometry.type) || !meta.version) continue;
    pending.delete(id);
    base.set(id, {id, tag, geometry, version: meta.version, object: objects.get(id)});
  }
  return {base, objects, incomplete: pending.size};
}

if (typeof module !== "undefined") module.exports = editingCover;

// Context contains only unchanged dependencies of the saved diff. A tiled
// preview never supplies an ID, node list or relation member for editing.
function nativeCover(graph, colors, convert) {
  const objects = new Map(), features = new Map(), versions = new Map();
  if (graph) {
    for (const o of graph.changes) objects.set(o.type + "/" + o.id, o);
    const elements = [...graph.context, ...graph.changes];
    for (const o of elements) if (o.id > 0) versions.set(o.type + "/" + o.id, o.version);
    for (const {id, geometry, properties} of convert({elements: structuredClone(elements)}, {flatProperties: false}).features) {
      const object = objects.get(id);
      if (!object || !["Polygon", "MultiPolygon"].includes(geometry.type)) continue;
      const tag = ["natural", "landuse"].map(k => k + "=" + object.tags?.[k]).find(t => colors[t]);
      if (!tag) continue;
      if (properties.tainted) throw Error("Missing OSM geometry for " + id);
      features.set(id, {id, geometry, tag, version: object.version, object, native: true});
    }
  }
  return {objects, features, versions, conflicts: new Set()};
}

// New independent polygons must fit on unmapped ground. Check containment
// in both directions (including holes) and all segment crossings.
function checkNewRing(ring, existing) {
  const cross = ([x,y], [a,b], [u,v]) => (a-x)*(v-y) - (b-y)*(u-x);
  function segments(a,b,c,d) {
    for (let axis = 0; axis < 2; axis++) {
      if (Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis]) ||
          Math.min(a[axis], b[axis]) > Math.max(c[axis], d[axis])) return false;
    }
    return cross(a,b,c)*cross(a,b,d) <= 0 && cross(c,d,a)*cross(c,d,b) <= 0;
  }
  function inside([x,y], path) {
    let hit = false;
    for (let i=1; i<path.length; i++) {
      const [a,b] = path[i-1], [c,d] = path[i];
      if ((b>y) !== (d>y) && x < a + (y-b)*(c-a)/(d-b)) hit = !hit;
    }
    return hit;
  }
  if (ring.length > 2000) return "OSM ways allow at most 2,000 nodes.";
  for (let i=1; i<ring.length; i++) {
    for (let j=i+2; j<ring.length; j++) {
      if (i === 1 && j === ring.length-1) continue;
      if (segments(ring[i-1],ring[i],ring[j-1],ring[j])) return "The outline crosses itself.";
    }
  }
  for (const f of existing) {
    const g = f.geometry;
    const polygons = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    for (const poly of polygons) {
      if (inside(poly[0][0], ring) || poly.reduce((v,p) => v !== inside(ring[0], p), false) ||
          poly.some(p => p.some((pt,j) => j && ring.some((q,i) => i && segments(p[j-1],pt,ring[i-1],q))))) {
        return "This outline touches " + f.id + ". Select the existing area to edit it.";
      }
    }
  }
}

if (typeof module !== "undefined") Object.assign(module.exports, {nativeCover, checkNewRing});
