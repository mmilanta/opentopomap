"use strict";

// Keep source geometry and the original queue memberships stable across corrections.
let reviewer;
(async () => {
  const el = id => document.getElementById(id);
  const queue = el("queue");
  const correct = el("correct");
  const note = el("note");
  const features = sources.traced?.features;
  if (!features) {
    el("start-review").disabled = true;
    return;
  }
  const original = new Map(features.map(f => [f.id, { ...f.properties }]));
  const history = [];
  const drafts = new Map();
  const store = readSurveyReviews(features);
  let {saved, storageOK} = store;
  const shared = location.hostname === "127.0.0.1";
  const start = el("start-review");
  start.disabled = true;
  let decisions = saved.decisions || {};
  if (shared) {
    try {
      const file = await MapStore.read("reviews");
      const marker = "openberg-reviews-imported/v1";
      if (MapStore.isDefault && !localStorage.getItem(marker) && Object.keys(decisions).length) {
        await MapStore.write({migrate: true, reviews: decisions});
        decisions = await MapStore.read("reviews");
      } else decisions = file;
      if (MapStore.isDefault) localStorage.setItem(marker, "1");
    } catch {
      el("save-status").textContent = "Could not open reviews. Reload the map.";
      return;
    }
  }
  start.disabled = false;
  let written = JSON.stringify(decisions);
  let writes = Promise.resolve();
  let items = [];
  let previousView;

  function apply(feature) {
    const { id } = feature;
    const source = original.get(id);
    const choice = decisions[id];
    feature.properties = { ...source };
    if (!choice) return;
    Object.assign(feature.properties, {
      original_tag: source.tag, tag: choice.tag, review: choice.status === "flagged",
      review_status: choice.status, review_note: choice.note,
    });
  }
  features.forEach(apply);
  if (Object.keys(decisions).length && coverage.value !== "osm") loadAreas();

  const classes = Object.keys(styles).filter(tag => tag.startsWith("cover="));
  const scopes = [
    ["cover=stone", "Stones"], ["priority", "Priority areas"], ["all", "All land cover"],
    ["flagged", "Flagged boundaries"], ["done", "Reviewed"],
    ...classes.filter(tag => tag !== "cover=stone").map(tag => [tag, styles[tag][0]]),
  ];
  for (const [value, label] of scopes) queue.add(new Option(label, value));
  for (const tag of classes) correct.add(new Option(styles[tag][0], tag));
  if (saved.queue && scopes.some(([v]) => v === saved.queue)) queue.value = saved.queue;

  function matches(id, scope) {
    const source = original.get(id);
    if (scope === "priority") return source.review;
    if (scope === "flagged") return decisions[id]?.status === "flagged";
    if (scope === "done") return Boolean(decisions[id]);
    return scope === "all" || source.tag === scope;
  }

  function save(message = "") {
    saved = { decisions, queue: queue.value, id: reviewTarget?.feature.id };
    if (shared) {
      const state = JSON.stringify(decisions);
      if (state === written) return;
      written = state;
      const status = el("save-status");
      status.textContent = "Saving…";
      writes = writes.then(() => MapStore.write(JSON.parse(state), "reviews"))
        .then(() => {
          if (written === state) status.textContent = message + " · Saved in " + MapStore.path;
        }).catch(error => {
          written = null;
          status.textContent = error.message;
        });
      return;
    }
    try {
      store.persist(saved);
      storageOK = true;
    } catch { storageOK = false; }
    el("save-status").textContent = storageOK
      ? (message ? message + " · " : "") + "Saved in this browser"
      : "Storage unavailable. Download GeoJSON before closing.";
  }

  function buildQueue() {
    items = areas.filter(a => matches(a.feature.id, queue.value));
    for (const [i, [value, label]] of scopes.entries()) {
      const n = features.filter(f => matches(f.id, value)).length;
      queue.options[i].text = label + " · " + n.toLocaleString();
    }
  }

  function focusPolygon() {
    if (!reviewTarget) return;
    const { x0, y0, x1, y1 } = reviewTarget;
    centerX = (x0 + x1) / 2;
    centerY = (y0 + y1) / 2;
    const scale = Math.min(width * .70 / (x1 - x0), height * .64 / (y1 - y0), 12);
    zoomTo(scale / fit);
  }

  function show(target, message = "") {
    reviewTarget = target;
    const reviewed = items.filter(a => decisions[a.feature.id]).length;
    const total = items.length;
    const index = items.indexOf(target);
    const flagged = queue.value === "flagged";
    el("progress-label").textContent = flagged ? total.toLocaleString() + " awaiting a boundary check"
      : reviewed.toLocaleString() + " of " + total.toLocaleString() + " reviewed";
    el("percent").hidden = el("progress").hidden = flagged;
    el("export-queue").hidden = !total;
    el("progress").max = total || 1;
    el("progress").value = reviewed;
    el("percent").textContent = (total ? Math.round(100 * reviewed / total) : 0) + "%";
    el("undo").disabled = !history.length;
    el("previous").disabled = el("next").disabled = total < 2 || !target;
    el("position").textContent = target ? "Polygon " + (index + 1) + " / " + total.toLocaleString() : "End of queue";
    el("decision").hidden = !target;
    el("complete").hidden = Boolean(target);
    el("complete").querySelector("h3").textContent = total ? "Queue complete" : "No polygons here";
    el("revisit").hidden = !total;
    el("refocus").disabled = !target;
    if (target) {
      const { id, properties } = target.feature;
      const source = original.get(id);
      const draft = drafts.get(id);
      const [label, color] = styles[properties.tag];
      const squareMetres = target.area * .965 ** 2 / 2;
      el("size").textContent = "≈ " + (squareMetres >= 10000
        ? (squareMetres / 10000).toFixed(2) + " ha" : Math.round(squareMetres).toLocaleString() + " m²");
      el("state").textContent = properties.review_status || (source.review ? "Needs review" : "Unreviewed");
      el("area-id").textContent = id;
      el("current-cover").textContent = label;
      el("current-tag").textContent = properties.tag;
      el("decision").style.setProperty("--swatch", color);
      el("cue").textContent = source.tag !== properties.tag ? "Originally " + styles[source.tag][0]
        : source.tag === "cover=stone" ? "Look for a distinct boulder. Check that the outline excludes its shadow."
        : "Check the cover type and follow the outline against the aerial image.";
      correct.value = draft?.tag || properties.tag;
      note.value = draft?.note ?? properties.review_note ?? "";
      updateButton();
      focusPolygon();
    }
    save(message);
    if (target && drafts.has(target.feature.id)) el("save-status").textContent = "Draft · Approve or flag to save";
    requestRender();
  }

  function openQueue(id) {
    buildQueue();
    const target = items.find(a => a.feature.id === id) || items.find(a => !decisions[a.feature.id]);
    const revisit = queue.value === "flagged" || queue.value === "done";
    show(target || (revisit ? items[0] : null));
  }

  function pick(area) {
    if (!items.includes(area)) {
      queue.value = original.get(area.feature.id).tag;
      buildQueue();
    }
    show(area);
  }

  function move(step) {
    if (!items.length || !reviewTarget) return;
    show(items[(items.indexOf(reviewTarget) + step + items.length) % items.length]);
  }

  function advance(message) {
    const index = items.indexOf(reviewTarget);
    const rest = items.slice(index + 1).concat(items.slice(0, index));
    const revisit = queue.value === "flagged" || queue.value === "done";
    buildQueue();
    const next = rest.find(a => revisit ? items.includes(a) : !decisions[a.feature.id]);
    show(next || (items.includes(reviewTarget) && !decisions[reviewTarget.feature.id] ? reviewTarget : null), message);
  }

  function decide(flag) {
    if (!reviewTarget) return;
    const { feature } = reviewTarget;
    const { id } = feature;
    history.push({ feature, choice: decisions[id], scope: queue.value });
    const status = flag ? "flagged" : correct.value === original.get(id).tag ? "approved" : "corrected";
    decisions[id] = { tag: correct.value, status, note: note.value.trim() };
    drafts.delete(id);
    apply(feature);
    advance(flag ? "Boundary flagged" : status === "corrected" ? "Cover corrected" : "Approved");
  }

  function undo() {
    if (!history.length) return;
    const { feature, choice, scope } = history.pop();
    if (choice) decisions[feature.id] = choice;
    else delete decisions[feature.id];
    drafts.delete(feature.id);
    apply(feature);
    queue.value = scope;
    buildQueue();
    show(areas.find(a => a.feature === feature), "Undone");
  }

  function updateButton() {
    const changed = correct.value !== reviewTarget.feature.properties.tag;
    el("accept").querySelector("span").textContent = changed ? "Save correction & next" : "Approve & next";
    requestRender();
  }

  function edit() {
    if (!reviewTarget) return;
    drafts.set(reviewTarget.feature.id, { tag: correct.value, note: note.value });
    updateButton();
    el("save-status").textContent = "Draft · Approve or flag to save";
  }

  function setMode(active) {
    if (active === reviewing) return;
    reviewing = active;
    document.body.classList.toggle("reviewing", active);
    el("explore").ariaPressed = String(!active);
    el("start-review").ariaPressed = String(active);
    el("workbench").hidden = !active;
    document.querySelector("aside[aria-labelledby]").hidden = active;
    el("refocus").hidden = el("outline").hidden = !active;
    locationPicker.hidden = active;
    compareImage(false);
    const picker = el("imagery-picker");
    if (active) {
      const localId = selection?.feature.properties.local_id;
      const picked = localId ? features.find(f => f.id === localId) : coverage.value === "traced" && selection?.feature;
      previousView = { zoom, centerX, centerY, source: coverage.value };
      el("workbench").prepend(picker);
      showFeature(null);
      if (coverage.value !== "traced") {
        coverage.value = "traced";
        loadAreas();
      }
      if (picked) {
        queue.value = original.get(picked.id).tag;
        openQueue(picked.id);
      } else openQueue(saved.id);
    } else {
      document.querySelector(".sidebar-top").prepend(picker);
      reviewTarget = null;
      ({ centerX, centerY, zoom } = previousView);
      coverage.value = previousView.source;
      loadAreas();
      clampCenter();
    }
  }

  el("start-review").onclick = el("review-one").onclick = () => setMode(true);
  el("export-queue").onclick = event => {
    const data = { type: "FeatureCollection", features: items.map(a => a.feature) };
    prepareDownload(event.currentTarget, data, "latemar-" + queue.value.replace("cover=", "") + "-queue.geojson");
  };
  el("explore").onclick = () => setMode(false);
  el("refocus").onclick = focusPolygon;
  el("outline").onclick = event => {
    event.currentTarget.ariaPressed = String(event.currentTarget.ariaPressed !== "true");
    requestRender();
  };
  queue.onchange = () => { openQueue(); queue.blur(); };
  correct.onchange = () => { edit(); correct.blur(); };
  note.oninput = edit;
  el("accept").onclick = () => decide(false);
  el("flag").onclick = () => decide(true);
  el("skip").onclick = () => advance("Skipped");
  el("undo").onclick = undo;
  el("revisit").onclick = () => show(items[0]);
  el("previous").onclick = () => move(-1);
  el("next").onclick = () => move(1);
  document.addEventListener("keydown", event => {
    if (!reviewing || event.target.closest("#point-notes, #notes-toggle, #notes-place, select, textarea, input") || event.altKey) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (key === "z" && !event.shiftKey) { event.preventDefault(); undo(); }
      return;
    }
    if (key === " ") {
      event.preventDefault();
      compareImage(true);
    } else if (!event.repeat) {
      if (key === "a") decide(false);
      if (key === "f") decide(true);
      if (key === "s" && reviewTarget) advance("Skipped");
      if (key === "escape") setMode(false);
    }
  });
  document.addEventListener("keyup", event => {
    if (reviewing && event.key === " ") compareImage(false);
  });
  const requested = location.hash.split("/")[1];
  if (original.has(requested)) {
    selection = areas.find(a => a.feature.id === requested);
    setMode(true);
  }
  reviewer = { pick };
})();
