"use strict";

// A patch describes land cover, never deletion of the underlying OSM object.
// Unchanged geometry is resolved against the loaded editing area at render time.
const CoverPatch = (() => {
  const format = "openberg-cover/v1";

  // Moving a member node doesn't necessarily bump a way or relation version.
  function fingerprint(geometry) {
    const raw = JSON.stringify(geometry);
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) h = Math.imul(h ^ raw.charCodeAt(i), 16777619);
    return (h >>> 0).toString(16);
  }

  function edit(feature, after, at) {
    const { id, tag: before, version, geometry } = feature;
    if (before === after) return null;
    return { id, op: after ? "modify" : "remove", version, before, after, at, shape: fingerprint(geometry) };
  }

  function conflicts(feature, change) {
    return feature.version !== change.version || feature.tag !== change.before ||
      fingerprint(feature.geometry) !== change.shape;
  }

  function compose(base, edits, mode) {
    const features = [];
    const stale = new Set();
    for (const feature of base.values()) {
      const change = edits.get(feature.id);
      if (change && conflicts(feature, change)) stale.add(feature.id);
      if (mode === "osm" || !change) {
        if (mode !== "osm" && feature.native) {
          features.push({...feature, op: feature.version ? "modify" : "add"});
        } else if (mode !== "diff") features.push(feature);
      } else if (stale.has(feature.id)) {
        features.push({ ...feature, op: "conflict" });
      } else if (mode === "diff" || change.op === "modify") {
        features.push({ ...feature, op: change.op, tag: change.after ?? feature.tag });
      }
    }
    if (mode !== "osm") {
      for (const { id, after, op, geometry } of edits.values()) {
        if (op === "add") features.push({ id, tag: after, geometry, op });
      }
    }
    return { features, stale };
  }

  function validPoint(point, latFirst) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) return false;
    const [lat, lon] = latFirst ? point : [point[1], point[0]];
    return Math.abs(lat) <= 85.05113 && Math.abs(lon) <= 180;
  }

  // Restore only supported patch fields. Never let a patch replace geometry
  // or tags belonging to the loaded OSM source.
  function read(raw, colors, native = new Map()) {
    const patch = JSON.parse(raw);
    if (patch?.format !== format || !Array.isArray(patch.changes)) throw Error("Unknown patch format");
    const validTag = tag => typeof tag === "string" && Object.hasOwn(colors, tag);
    const changes = new Map();
    for (const change of patch.changes) {
      const {id, op, at, before, after, version, shape, geometry} = change;
      if (typeof id !== "string" || changes.has(id) || !validPoint(at, true)) throw Error("Invalid edit");
      if (op === "add") {
        const ring = geometry?.coordinates?.[0];
        if (!/^local\/[a-f0-9-]{36}$/.test(id) || !validTag(after) ||
            geometry?.type !== "Polygon" || !Array.isArray(geometry.coordinates) ||
            geometry.coordinates.length !== 1 || !Array.isArray(ring) || ring.length < 4 ||
            !ring.every(p => validPoint(p, false)) ||
            ring[0].some((v, i) => v !== ring.at(-1)[i])) throw Error("Invalid polygon");
        changes.set(id, {id, op, after, at, geometry: {type: "Polygon", coordinates: [ring]}});
      } else {
        const created = native.has(id) && native.get(id).version === 0;
        if ((!created && !/^(way|relation)\/[1-9]\d*$/.test(id)) || !Number.isSafeInteger(version) || (created ? version !== 0 : version < 1) ||
            typeof shape !== "string" || !/^[0-9a-f]{1,8}$/.test(shape) ||
            !validTag(before) || before === after ||
            !(op === "remove" && after === null || op === "modify" && validTag(after))) {
          throw Error("Invalid OSM edit");
        }
        changes.set(id, {id, op, version, before, after, at, shape});
      }
    }
    return changes;
  }

  return { format, edit, compose, conflicts, fingerprint, read };
})();
if (typeof module !== "undefined") module.exports = CoverPatch;
