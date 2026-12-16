"use strict";

// A revision represents exactly the file the user saw. Atomic writes reject
// stale tabs, including edits made directly to the file in the meantime.
function mapStore(name) {
  const isDefault = name === "edits.json";
  const path = "data/" + name;
  const url = endpoint => "/api/" + endpoint + (isDefault ? "" : "?file=" + encodeURIComponent(name));
  let revision;
  async function read(endpoint = "edits") {
    const response = await fetch(url(endpoint), {cache: "no-store"});
    if (!response.ok || !response.headers.has("ETag")) throw Error("Cannot open " + path + ". Check the filename and local server.");
    revision = response.headers.get("ETag");
    return response.json();
  }
  async function write(changes, endpoint = "edits") {
    if (!revision) throw Error("Open the map file before saving.");
    const response = await fetch(url(endpoint), {
      method: "POST", headers: {"Content-Type": "application/json", "If-Match": revision},
      body: JSON.stringify(changes),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "Could not save " + path + ".");
    revision = response.headers.get("ETag");
    return result;
  }

  // Import each browser's legacy data once. Leave the original values intact
  // for recovery. The server preserves records already present in the file.
  async function open(colors) {
    const data = await read();
    if (data.format !== "openberg-map/v1") throw Error("Unsupported map file.");
    if (!isDefault) return data;
    const marker = "openberg-imported/v1";
    let edits, notes, old, latest;
    try {
      const imported = localStorage.getItem(marker);
      if (imported && (!window.localAssets.survey || localStorage.getItem("openberg-reviews-imported/v1"))) return data;
      if (window.localAssets.survey) latest = localStorage.getItem("latemar-review-latest");
      if (!imported) {
        edits = localStorage.getItem(CoverPatch.format);
        notes = localStorage.getItem("openberg-notes/v1");
        old = localStorage.getItem("latemar-point-notes-v1");
      }
    } catch { return data; }
    const changes = {
      migrate: true, edits: edits ? [...CoverPatch.read(edits, colors).values()] : [],
      notes: [...JSON.parse(notes || "[]"), ...JSON.parse(old || "[]")],
    };
    if (!localStorage.getItem("openberg-reviews-imported/v1") && latest?.startsWith("latemar-review-v1-") &&
        Object.keys(JSON.parse(localStorage.getItem(latest) || "{}").decisions || {}).length) {
      // The old viewer keyed decisions by a hash of the original geometry.
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.onload = resolve;
        script.onerror = reject;
        script.src = "traced.js";
        document.head.append(script);
      });
      changes.reviews = readSurveyReviews(window.LATEMAR_TRACED.features).saved.decisions;
    }
    const migrate = changes.notes.length || changes.edits.length || changes.reviews;
    if (migrate) await write(changes);
    try {
      localStorage.setItem(marker, "1");
      if (window.localAssets.survey) localStorage.setItem("openberg-reviews-imported/v1", "1");
    } catch {}
    return migrate ? read() : data;
  }
  async function osc() {
    const response = await fetch(url("changes.osc"), {headers: {"If-Match": revision}});
    if (!response.ok) throw Error((await response.json()).error);
    return response.blob();
  }
  return {name, path, isDefault, url, read, write, open, osc};
}

const MapStore = mapStore(new URLSearchParams(location.search).get("file") ?? "edits.json");
