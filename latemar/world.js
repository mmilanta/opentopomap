"use strict";

(() => {
  const el = id => document.getElementById(id);
  const popup = () => L.popup({autoPanPaddingTopLeft: [14, 85], autoPanPaddingBottomRight: [14, 38]});
  const map = L.map("world-map", {
    preferCanvas: true, minZoom: 0, maxZoom: 21, maxBounds: [[-85.05113, -180], [85.05113, 180]],
    maxBoundsViscosity: 1, zoomSnap: 0,
  });
  const overlay = el("coverage").elements.overlay;
  const editMarkers = L.layerGroup().addTo(map);
  const pins = L.layerGroup().addTo(map);
  const colors = {
    "landuse=forest": "#98d792", "natural=wood": "#83db96", "natural=scrub": "#48d1ad",
    "natural=grassland": "#ebdd7b", "landuse=meadow": "#cde97f", "landuse=grass": "#dbf0a4",
    "natural=stone": "#71e6ed", "natural=bare_rock": "#f4a8bd", "natural=scree": "#f8aa68",
    "natural=water": "#78cff7", "natural=wetland": "#92e4eb", "natural=sand": "#ffc375",
    "natural=glacier": "#c9f4ff", "natural=heath": "#c0c680", "natural=fell": "#e5ba67",
    "natural=shingle": "#e1bfa4", "natural=beach": "#fcba75", "landuse=farmland": "#dabe72",
    "landuse=orchard": "#9fb74a", "landuse=vineyard": "#b5b674", "landuse=quarry": "#d19b99",
  };
  const operations = {
    add: ["Added", "#45e5cf"], modify: ["Changed", "#ffad45"],
    remove: ["Removed", "#fd8e98"], conflict: ["Check OSM", "#df9cff"],
  };
  const cover = worldCover(map, colors, operations, text);
  function text(tag) {
    const name = tag.split("=")[1].replace(/[_-]/g, " ");
    return name[0].toUpperCase() + name.slice(1);
  }
  function element(type, content) {
    const node = document.createElement(type);
    node.textContent = content;
    return node;
  }
  function button(label, action) {
    const node = element("button", label);
    node.onclick = action;
    return node;
  }
  function fillSelect(select, value) {
    for (const tag of Object.keys(colors)) select.add(new Option(text(tag), tag));
    select.value = value;
    return select;
  }
  function position(point) {
    const {lat, lng} = L.latLng(point);
    return [lat, lng].map(n => +n.toFixed(7));
  }
  let noticeTimer;
  function notify(message) {
    clearTimeout(noticeTimer);
    el("notice").hidden = !message;
    el("notice").textContent = message;
    noticeTimer = setTimeout(() => { el("notice").hidden = true; }, 6000);
  }

  const key = CoverPatch.format;
  let edits = new Map(), notes = new Map(), base = new Map();
  let bounds, boundary, loading = false, unavailable = false;
  let storedEdits, storedNotes;
  const noteKey = "openberg-notes/v1";
  try {
    storedEdits = localStorage.getItem(key);
    storedNotes = localStorage.getItem(noteKey);
    if (storedEdits) edits = CoverPatch.read(storedEdits, colors);
    notes = new Map(JSON.parse(storedNotes || "[]").map(n => [n.id, n]));
  } catch {
    unavailable = true;
    notify("Cannot read browser storage. Saving is disabled.");
  }
  function serialize(values) { return JSON.stringify({format: key, changes: [...values.values()]}); }
  function save(store, id, value) {
    const next = new Map(store);
    if (value) next.set(id, value);
    else next.delete(id);
    if (commit(store, next)) {
      if (value?.op && overlay.value === "osm") overlay.value = "local";
      render();
      return true;
    }
    return false;
  }
  function commit(store, next) {
    try {
      if (unavailable) throw Error();
      const storageKey = store === edits ? key : noteKey;
      if (localStorage.getItem(storageKey) !== (store === edits ? storedEdits : storedNotes)) {
        notify("Changes were made in another tab. Reload before saving.");
        return false;
      }
      const encoded = store === edits ? serialize(next) : JSON.stringify([...next.values()]);
      localStorage.setItem(storageKey, encoded);
      if (store === edits) storedEdits = encoded;
      else storedNotes = encoded;
    } catch {
      notify("Could not save this change. Check browser storage.");
      return false;
    }
    if (store === edits) edits = next;
    else notes = next;
    map.closePopup();
    return true;
  }
  el("restore").onclick = () => el("import-file").click();
  el("import-file").onchange = async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    let incoming;
    try {
      incoming = CoverPatch.read(await file.text(), colors);
    } catch { return notify("Invalid cover patch. No edits imported."); }
    const merged = new Map(edits);
    for (const [id, change] of incoming) {
      if (!merged.has(id)) merged.set(id, change);
    }
    const count = merged.size - edits.size;
    if (!count || commit(edits, merged)) {
      render();
      notify("Imported " + count + " edits. Kept " + (incoming.size - count) + " existing edits.");
    }
  };
  el("download").onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([serialize(edits)], {type: "application/json"}));
    link.download = "openberg-cover.patch.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  let tiles, tileError = false;
  const http = location.protocol.startsWith("http");
  const streets = el("basemap").querySelector('[value="streets"]');
  streets.disabled = !http;
  if (!http) streets.textContent += " · use local server";
  const osmCredit = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
  map.attributionControl.addAttribution(osmCredit);
  function background(custom) {
    const name = el("basemap").value;
    el("xyz").hidden = name !== "custom";
    const aerial = name === "aerial" || name === "auto";
    if (name === "custom" && !custom) return;
    if (tiles) tiles.remove();
    tileError = false;
    if (name === "blank") return;
    const url = custom || (name === "streets" ? "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
      : "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}");
    tiles = L.tileLayer(url, {
      maxNativeZoom: aerial ? 18 : 19, maxZoom: 21, noWrap: true, bounds: [[-85, -179.99999], [85, 179.99999]],
      attribution: aerial ? 'Esri, Maxar, Earthstar Geographics &amp; <a href="https://esriurl.com/WorldImageryContributors">partners</a>' : "",
    }).on("tileerror", () => {
      if (!tileError) notify("Some tiles are unavailable. Try another background.");
      tileError = true;
    }).addTo(map);
  }
  el("basemap").onchange = () => background();
  el("xyz").onsubmit = event => {
    event.preventDefault();
    const url = event.target.querySelector("input").value;
    if (!url.startsWith("https://") || !["{x}", "{y}", "{z}"].every(t => url.includes(t)) ||
        /[{}]/.test(url.replaceAll(/\{[xyz]\}/g, ""))) return notify("Use an HTTPS URL containing {z}, {x} and {y}.");
    background(url);
  };
  const go = (at, zoom = 17) => map.setView(at, zoom, {animate: false});
  function resizeWorld() {
    const size = map.getSize();
    // Fit both coasts at the overview without requesting tiles beyond the date line.
    map.setMinZoom(Math.log2(Math.max(size.x, size.y) / 256));
  }
  resizeWorld();
  map.on("resize", resizeWorld);
  el("fit-world").onclick = () => go([24, 0], map.getMinZoom());
  el("latemar").onclick = () => go([46.3919, 11.583], 16);
  const placeCache = new Map();
  let lastSearch = 0;
  if (!http) el("query").placeholder = "Latitude, longitude";
  el("find").onsubmit = async event => {
    event.preventDefault();
    const q = el("query").value.trim();
    const coords = q.split(/[,\s]+/).map(Number);
    if (coords.length === 2 && coords.every(Number.isFinite)) {
      if (Math.abs(coords[0]) > 85.05113 || Math.abs(coords[1]) > 180) return notify("Coordinates outside Web Mercator.");
      return go(coords);
    }
    if (!http) return notify("For place names use the local server, or enter latitude, longitude.");
    if (!q || Date.now() - lastSearch < 1100) return;
    const submit = el("find").querySelector("button");
    submit.disabled = true;
    try {
      if (!placeCache.has(q)) {
        lastSearch = Date.now();
        const params = new URLSearchParams({q, format: "jsonv2", limit: 1});
        const response = await fetch("https://nominatim.openstreetmap.org/search?" + params, {signal: AbortSignal.timeout(10000)});
        if (!response.ok) throw Error();
        placeCache.set(q, (await response.json())[0]);
      }
      const result = placeCache.get(q);
      if (!result) return notify("Place not found.");
      const [s, n, w, e] = result.boundingbox.map(Number);
      map.fitBounds([[s, w], [n, e]], {maxZoom: 17, animate: false});
      notify(result.display_name);
    } catch { notify("Search unavailable. Enter latitude, longitude instead."); }
    finally { submit.disabled = false; }
  };

  // Only explicit editing requests fetch full OSM objects.
  let loadedInfo = "";
  function status() {
    const visible = map.getBounds();
    const close = map.getZoom() >= 16;
    const inside = bounds?.contains(visible);
    el("load-osm").disabled = loading || !close;
    el("load-osm").textContent = loading ? "Loading…" : inside ? "Refresh OSM" : "Load OSM here";
    el("draw").disabled = map.getZoom() < 14 || Boolean(draft);
    el("position").textContent = position(map.getCenter()).map(n => n.toFixed(5)).join(", ") + " · Zoom " + +map.getZoom().toFixed(1);
    el("load-status").textContent = loading ? "Reading OSM for the selected area…" :
      !close ? "Zoom to level 16 to load editable polygons." :
      inside ? loadedInfo : bounds?.intersects(visible) ? "OSM loaded only inside the dotted outline." :
      "Load the current view to inspect and edit OSM polygons.";
  }

  el("load-osm").onclick = () => loadOsm();
  async function loadOsm() {
    const area = map.getBounds();
    const bbox = area.toBBoxString();
    if (loading || map.getZoom() < 16) return;
    loading = true;
    status();
    try {
      const response = await fetch("https://api.openstreetmap.org/api/0.6/map.json?bbox=" + bbox,
        {signal: AbortSignal.timeout(25000), cache: "no-store"});
      if (response.status === 400) return notify("This area is too dense. Zoom in and load again.");
      if (!response.ok) throw Error();
      const result = await editingCover(await response.json(), colors, async id => {
        const reply = await fetch("https://api.openstreetmap.org/api/0.6/relation/" + id + "/full.json",
          {signal: AbortSignal.timeout(18000)});
        if (!reply.ok) throw Object.assign(Error("Incomplete OSM relation"), {status: reply.status});
        return reply.json();
      }, osmtogeojson, (i, total) => {
        el("load-status").textContent = "Completing OSM boundaries " + i + " of " + total + "…";
      });
      base = result.base;
      const {incomplete} = result;
      bounds = area;
      boundary?.remove();
      boundary = L.rectangle(bounds, {interactive: false, fill: false, color: "#fff", opacity: .8, weight: 2, dashArray: "3 6"}).addTo(map);
      loadedInfo = base.size + " OSM cover polygons loaded." +
        (incomplete ? " Skipped " + incomplete + " incomplete shapes." : "");
      map.closePopup();
      render();
      return true;
    } catch { notify("OSM request failed. Try a smaller area or retry later."); }
    finally {
      loading = false;
      status();
    }
  }

  function inspect(feature, latlng) {
    const {id, tag} = feature;
    const source = base.get(id);
    const change = edits.get(id);
    const conflict = source && change && CoverPatch.conflicts(source, change);
    const panel = element("div", "");
    panel.style.display = "contents";
    if (source) {
      const link = element("a", id + " · v" + source.version);
      link.href = "https://www.openstreetmap.org/" + id;
      link.target = "_blank";
      link.rel = "noopener";
      panel.append(link, element("strong", "OSM · " + source.tag));
    }
    if (change) panel.append(element("strong", "Local · " + (change.after || "removed")));
    if (conflict) panel.append(element("small", "OSM changed. Check the new shape and save again to apply your edit."));
    const select = fillSelect(element("select", ""), change?.after || tag);
    select.setAttribute("aria-label", "Land cover");
    const update = after => save(edits, id, source ? CoverPatch.edit(source, after, position(latlng)) : {...change, after});
    panel.append(select, button("Save locally", () => update(select.value)));
    if (source && (change?.op !== "remove" || conflict)) {
      panel.append(button("Remove local cover", () => update(null)));
    }
    if (change) panel.append(button("Discard edit", () => save(edits, id, null)));
    popup().setLatLng(latlng).setContent(panel).openOn(map);
  }

  function entry(title, detail, click, discard) {
    const row = element("div", "");
    row.className = "world-entry";
    const item = button(title, click);
    item.append(element("small", detail));
    row.append(item);
    if (discard) row.append(button("Undo", discard));
    return row;
  }
  function locate(change) {
    const {id, at, after, before, op} = change;
    go(at);
    if (op !== "add" && !base.has(id)) return notify("Load OSM here to check the source polygon.");
    overlay.value = "diff";
    render();
    inspect({id, tag: after || before}, at);
  }
  function showEditMarkers() {
    editMarkers.clearLayers();
    if (overlay.value === "osm") return;
    for (const change of edits.values()) {
      const {op, id, at} = change;
      const pending = op !== "add" && !base.has(id);
      if (map.getZoom() >= 14 && !pending) continue;
      L.circleMarker(at, {
        radius: 6, weight: 2, color: "#16241b", fillOpacity: 1,
        fillColor: operations[op][1], bubblingMouseEvents: false,
      }).on("click", e => {
        if (draft || placing) placePoint(e.latlng);
        else locate(change);
      }).addTo(editMarkers);
    }
  }
  map.on("zoomend", showEditMarkers);
  function render() {
    const { features, stale } = CoverPatch.compose(base, edits, overlay.value);
    cover.set(features, base, overlay.value);
    el("summary").textContent = {
      osm: "OSM land cover. Load full polygons to edit them locally.",
      local: "OSM with local survey corrections and your edits applied.",
      diff: "Survey differences and manual changes. Load OSM to check edits to existing polygons.",
    }[overlay.value];
    el("edits").replaceChildren();
    el("download").disabled = !edits.size;
    el("saved").textContent = unavailable ? "Storage unavailable." : edits.size ?
      edits.size + (edits.size === 1 ? " change saved" : " changes saved") + " in this browser." :
      "Draw a polygon or select a loaded OSM area to make an edit.";
    for (const change of edits.values()) {
      const {id, after, before, op} = change;
      const pending = op !== "add" && !base.has(id);
      const detail = stale.has(id) ? "Source changed · review" : pending ? "Locate and load OSM" :
        op === "add" ? "New polygon" : id;
      const title = (before ? text(before) + " → " : "") + (after ? text(after) : "Removed");
      const item = entry(title, detail, () => locate(change), () => save(edits, id, null));
      item.classList.toggle("conflict", stale.has(id));
      el("edits").append(item);
    }
    showEditMarkers();
    showNotes();
  }
  el("coverage").onchange = () => { map.closePopup(); render(); };
  el("opacity").oninput = () => {
    el("opacity-value").value = el("opacity").value + "%";
    cover.redraw();
  };
  el("peek").onpointerdown = e => {
    e.target.setPointerCapture(e.pointerId);
    cover.hide(true);
    editMarkers.remove();
  };
  el("peek").onlostpointercapture = () => {
    cover.hide(false);
    editMarkers.addTo(map);
    pins.eachLayer(pin => pin.bringToFront());
  };

  let draft, preview, placing = false;
  fillSelect(el("new-tag"), "landuse=forest");
  function drawPreview() {
    preview?.remove();
    el("finish").disabled = draft.length < 3;
    el("back-point").disabled = !draft.length;
    preview = draft.length === 1 ? L.circleMarker(draft[0], {color: "#fff", radius: 4, interactive: false})
      : L.polygon(draft, {color: "#fff", interactive: false, dashArray: "5 3"});
    preview.addTo(map);
  }
  function cancel() {
    preview?.remove();
    draft = null;
    placing = false;
    el("place").textContent = "+ Place note";
    el("drawing").hidden = true;
    el("world-map").classList.remove("placing");
    map.doubleClickZoom.enable();
    status();
  }
  el("draw").onclick = () => {
    cancel();
    map.closePopup();
    draft = [];
    map.doubleClickZoom.disable();
    el("world-map").classList.add("placing");
    el("drawing").hidden = false;
    drawPreview();
    status();
    notify("Click each corner of the new area, then choose Finish.");
  };
  el("cancel").onclick = cancel;
  document.addEventListener("keydown", event => { if (event.key === "Escape") cancel(); });
  el("back-point").onclick = () => { draft.pop(); drawPreview(); };
  el("finish").onclick = () => {
    if (draft.length < 3) return;
    const ring = draft.map(([lat, lng]) => [lng, lat]);
    ring.push(ring[0]);
    const area = ring.slice(1).reduce((sum, [x,y], i) => sum + (x - ring[i][0]) * (y + ring[i][1]), 0);
    if (Math.abs(area) < 1e-14) return notify("Choose corners that enclose an area.");
    if (area > 0) ring.reverse();
    const id = "local/" + crypto.randomUUID();
    const geometry = {type: "Polygon", coordinates: [ring]};
    const at = position(L.latLngBounds(draft).getCenter());
    if (save(edits, id, {id, op: "add", after: el("new-tag").value, at, geometry})) cancel();
  };

  function openNote(at, note) {
    const editor = element("div", "");
    editor.style.display = "contents";
    const input = element("textarea", note?.text || "");
    input.setAttribute("aria-label", "Map note");
    input.maxLength = 1000;
    input.placeholder = "What needs fixing here?";
    input.rows = 3;
    const id = note?.id ?? crypto.randomUUID();
    editor.append(element("strong", "Map note"), input, button("Save note", () => {
      if (input.value.trim()) save(notes, id, {id, at, text: input.value.trim(), resolved: note?.resolved ?? false});
    }));
    if (note) editor.append(button(note.resolved ? "Reopen" : "Resolve", () => save(notes, id, {...note, resolved: !note.resolved})));
    popup().setLatLng(at).setContent(editor).openOn(map);
    input.focus({preventScroll: true});
  }
  function showNotes() {
    pins.clearLayers();
    el("world-notes").replaceChildren();
    for (const n of notes.values()) {
      if (!n.resolved) L.circleMarker(n.at, {color: "#fff", fillColor: "#f55353", fillOpacity: 1,
        weight: 2, radius: 7, bubblingMouseEvents: false}).on("click", () => openNote(n.at, n)).addTo(pins);
      el("world-notes").append(entry(n.text, n.resolved ? "Resolved" : "Open", () => {
        go(n.at);
        openNote(n.at, n);
      }));
    }
  }
  function placePoint(latlng) {
    const at = position(latlng);
    if (draft) {
      if (!draft.some(([lat, lon]) => lat === at[0] && lon === at[1])) draft.push(at);
      drawPreview();
    } else if (placing) {
      cancel();
      openNote(at);
    }
  }
  el("place").onclick = () => {
    if (placing) return cancel();
    if (draft) return notify("Finish drawing first.");
    placing = true;
    el("place").textContent = "Cancel";
    el("world-map").classList.add("placing");
    notify("Tap the map to leave a note.");
  };
  function loadAtButton(latlng) {
    const action = button(map.getZoom() < 16 ? "Zoom in and load OSM" : "Load OSM to edit", async () => {
      if (loading) return notify("Wait for the current OSM request to finish.");
      map.closePopup();
      go(latlng, Math.max(16, map.getZoom()));
      if (!await loadOsm() || !map.getBounds().contains(latlng)) return;
      // Use only real IDs returned by the editing API. Several objects
      // can cover a point and the preview can simplify their boundaries.
      const choices = cover.sourcesAt(latlng);
      if (choices.length === 1) return inspect(choices[0], latlng);
      if (!choices.length) return inspectPoint(null, latlng, true);
      const panel = element("div", "");
      panel.style.display = "contents";
      panel.append(element("strong", "Choose an OSM area"));
      for (const f of choices) panel.append(button(text(f.tag) + " · " + f.id, () => inspect(f, latlng)));
      popup().setLatLng(latlng).setContent(panel).openOn(map);
    });
    action.className = "primary";
    return action;
  }
  function inspectPoint(feature, latlng, checked = false) {
    const panel = element("div", "");
    panel.style.display = "contents";
    panel.append(element("strong", feature ? "OSM preview · " + text(feature.tag) : "Map location"),
      element("small", position(latlng).map(n => n.toFixed(6)).join(", ")));
    if (checked) {
      panel.append(element("small", "No complete OSM polygon found here. Try loading a wider view at zoom 16."));
    } else {
      panel.append(loadAtButton(latlng));
    }
    panel.append(button("Leave a note", () => openNote(position(latlng))));
    popup().setLatLng(latlng).setContent(panel).openOn(map);
  }
  function inspectSurvey(feature, latlng) {
    const {id, properties} = feature;
    const trace = properties.local_id || id;
    const panel = element("div", "");
    panel.style.display = "contents";
    panel.append(element("strong", "Latemar · " + text(properties.local_tag || properties.tag)));
    if (properties.osm_tags) panel.append(element("small", "OSM · " + (properties.osm_tags.join(", ") || "No mapped cover")));
    const link = element("a", "Review " + trace + " →");
    link.href = "#survey/" + trace;
    panel.append(link);
    popup().setLatLng(latlng).setContent(panel).openOn(map);
  }
  map.on("click", e => {
    if (draft || placing) return placePoint(e.latlng);
    const feature = cover.pick(e.latlng);
    if (!feature || feature.preview) inspectPoint(feature, e.latlng);
    else if (feature.survey) inspectSurvey(feature, e.latlng);
    else inspect(feature, e.latlng);
  });
  map.on("mousemove", e => {
    if (draft || placing) return;
    el("world-map").classList.toggle("can-inspect", Boolean(cover.pick(e.latlng)));
  });
  map.on("contextmenu", e => {
    if (!draft) { cancel(); openNote(position(e.latlng)); }
  });
  const viewKey = "openberg-view/v1";
  let previous;
  try { previous = JSON.parse(localStorage.getItem(viewKey)); } catch {}
  map.on("moveend", () => {
    status();
    try { localStorage.setItem(viewKey, JSON.stringify([position(map.getCenter()), map.getZoom()])); } catch {}
  });
  if (location.hash === "#latemar-map") el("latemar").click();
  else if (previous) go(...previous);
  else el("fit-world").click();
  background();
  L.control.scale({imperial: false}).addTo(map);
  render();
  status();
})();
