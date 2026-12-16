"use strict";

// Both viewers resolve decisions against the exact same original traces.
function readSurveyReviews(features) {
  // A rebuild can reuse trace numbers. Isolate decisions by dataset contents.
  function hash(raw) {
    let value = 2166136261;
    for (let i = 0; i < raw.length; i++) value = Math.imul(value ^ raw.charCodeAt(i), 16777619);
    return value;
  }
  const version = hash(JSON.stringify(features));
  const key = "latemar-review-v1-" + version;
  const latest = "latemar-review-latest";
  // Match only unchanged geometry and original class when trace numbers shift.
  const fingerprints = new Map(features.map(({ id, geometry, properties }) => {
    const raw = JSON.stringify(geometry);
    return [id, [properties.tag, raw.length, hash(raw), ...geometry.coordinates[0][0]].join("/")];
  }));
  let saved = {};
  let storageOK = true;
  function persist(next = saved) {
    saved = next;
    const ids = [...Object.keys(saved.decisions), saved.id].filter(Boolean);
    saved.shapes = Object.fromEntries(ids.map(id => [id, fingerprints.get(id)]));
    localStorage.setItem(key, JSON.stringify(saved));
    localStorage.setItem(latest, key);
  }

  try {
    const existing = localStorage.getItem(key);
    if (existing) {
      saved = JSON.parse(existing);
      if (!saved.shapes) persist();
    } else {
      const previous = localStorage.getItem(latest) ||
        (version === legacyReviews.to ? "latemar-review-v1-" + legacyReviews.from : null);
      if (previous?.startsWith("latemar-review-v1-")) {
        const last = JSON.parse(localStorage.getItem(previous));
        if (last && !last.shapes && version === legacyReviews.to &&
            previous === "latemar-review-v1-" + legacyReviews.from) {
          last.shapes = {};
          for (const id of [...Object.keys(last.decisions), last.id].filter(Boolean)) {
            const n = Number(id.slice(6));
            const match = legacyReviews.unchanged.find(([a, b]) => a <= n && n <= b);
            if (match) last.shapes[id] = fingerprints.get("trace-" + (n + match[2]));
          }
        }
        if (last?.shapes) {
          const ids = new Map([...fingerprints].map(([id, shape]) => [shape, id]));
          saved = { queue: last.queue, id: ids.get(last.shapes[last.id]), decisions: {} };
          for (const [old, choice] of Object.entries(last.decisions)) {
            const id = ids.get(last.shapes[old]);
            if (id) saved.decisions[id] = choice;
          }
          persist();
        }
      }
    }
  }
  catch { storageOK = false; }
  return { saved, storageOK, persist };
}
