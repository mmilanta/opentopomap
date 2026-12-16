"use strict";

// Compare broad land cover, ignoring leaf_type and the distinction between
// managed and unmanaged grass/wood. Keep unmapped OSM classes distinct.
const osmClasses = {
  "landuse=forest": "forest", "natural=wood": "forest",
  "natural=grassland": "grassland", "landuse=grass": "grassland", "landuse=meadow": "grassland",
  "natural=scrub": "scrub", "natural=bare_rock": "bare-rock", "natural=scree": "scree",
  "natural=water": "water", "natural=stone": "stone",
};

const differenceStyles = {
  "diff=changed": ["Different cover", "#ffad45", "OSM and local classes differ"],
  "diff=local": ["Local only", "#45e5cf", "No OSM cover polygon"],
  "diff=overlap": ["OSM overlap", "#df9cff", "Conflicting OSM classes"],
};

function comparisonLayer(local, osm, comparison) {
  if (!local || !osm || !comparison) return null;
  const vertices = [];
  let hash = 2166136261;
  for (const { geometry } of [...local.features, ...osm.features]) {
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    for (const polygon of polygons) {
      for (const ring of polygon) {
        for (const point of ring) {
          vertices.push(point);
          for (const n of point) hash = Math.imul(hash ^ Math.round(n * 1e9), 16777619);
        }
      }
    }
  }
  if ((hash >>> 0) !== comparison.checksum) return null;

  const coords = vertices.concat(comparison.extra);
  const parts = comparison.parts.map(([owner, refs, rings], i) => {
    const matches = refs.map(index => osm.features[index]);
    const tags = matches.map(f => f.properties.tag);
    const classes = new Set(tags.map(tag => {
      const base = tag.split("+")[0];
      return osmClasses[base] ?? base;
    }));
    const geometry = { type: "Polygon", coordinates: rings.map(ring => ring.map(index => coords[index])) };
    const properties = { osm_ids: matches.map(f => f.id), osm_tags: tags, local_id: local.features[owner].id };
    return { id: "diff-" + (i + 1), geometry, properties, owner, classes };
  });

  // Re-evaluate on entering Differences so corrections and undo are reflected
  // without rebuilding any boundaries or comparing incompatible feature IDs.
  return function differences() {
    const features = [];
    for (const { id, geometry, properties, owner, classes } of parts) {
      const localTag = local.features[owner].properties.tag;
      if (classes.size === 1 && classes.has(localTag.slice("cover=".length))) continue;
      const tag = !classes.size ? "diff=local" : classes.size > 1 ? "diff=overlap" : "diff=changed";
      features.push({ type: "Feature", id, geometry, properties: { ...properties, tag, local_tag: localTag } });
    }
    return { type: "FeatureCollection", features };
  };
}
