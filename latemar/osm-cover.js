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
  const geojson = convert({elements: [...objects.values()]}, {flatProperties: false});
  const base = new Map();
  for (const {id, properties, geometry} of geojson.features) {
    if (!candidates.has(id)) continue;
    const {tags, meta, tainted} = properties;
    const tag = coverTag(tags);
    if (!tag) continue;
    if (tainted) { pending.add(id); continue; }
    if (!["Polygon", "MultiPolygon"].includes(geometry.type) || !meta.version) continue;
    pending.delete(id);
    base.set(id, {id, tag, geometry, version: meta.version});
  }
  return {base, incomplete: pending.size};
}

if (typeof module !== "undefined") module.exports = editingCover;
