"use strict";

(() => {
  const el = id => document.getElementById(id);
  const popup = () => L.popup({autoPanPaddingTopLeft: [14, 14], autoPanPaddingBottomRight: [14, 38]});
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
  const terrain = worldLandforms(map, notify);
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
  let native = nativeCover(null), staged = new Map(), incompleteArea = false;
  const sourceFor = id => native.features.get(id) || base.get(id);
  function editableBase() {
    if (!native.objects.size) return base;
    const result = new Map(base);
    for (const id of base.keys()) if (native.objects.has(id)) result.delete(id);
    for (const [id, f] of native.features) result.set(id, f);
    return result;
  }
  let bounds, boundary, loading = false, unavailable = false;
  let terrainEdits = [], areas = [], saving = false, ready = false;
  const picker = el("editing-file");
  const createForm = el("create-file");
  let file = MapStore, opening = false;
  let filenames = new Set([file.name]);
  function showFiles() {
    picker.replaceChildren(...[...filenames].sort().map(name => new Option(name, name)));
    picker.value = file.name;
    picker.disabled = opening;
    el("reload-file").disabled = opening;
    el("copy-link").disabled = opening || !ready;
    el("new-file").disabled = opening;
    createForm.querySelector("button").disabled = opening;
    el("file-status").textContent = ready ? file.path + " · Local only" : unavailable ? "No file open" : "Opening map…";
  }
  async function listFiles() {
    try {
      const response = await fetch("/api/files", {cache: "no-store"});
      if (!response.ok) throw Error();
      filenames = new Set([...await response.json(), file.name]);
      showFiles();
    } catch { notify("Could not list files in data/. Check the local map server."); }
  }
  function newFileForm(show) {
    createForm.hidden = !show;
    el("new-file").textContent = show ? "Cancel" : "+ New";
    el("new-file").setAttribute("aria-expanded", String(show));
    if (show) el("filename").focus();
    else createForm.reset();
  }
  el("new-file").onclick = () => newFileForm(createForm.hidden);
  createForm.onsubmit = event => {
    event.preventDefault();
    const name = el("filename").value.trim().replace(/\.json$/i, "");
    if (!name) return notify("Enter a filename.");
    openMap(mapStore(name + ".json"), true);
  };
  picker.onchange = () => {
    const next = picker.value;
    picker.value = file.name;
    if (next !== file.name) openMap(mapStore(next));
  };
  el("reload-file").onclick = () => {
    listFiles();
    openMap(mapStore(file.name));
  };
  el("copy-link").onclick = async () => {
    const url = new URL(location.href);
    url.searchParams.set("file", file.name);
    try {
      await navigator.clipboard.writeText(url.href);
      notify("Local map link copied.");
    } catch { notify("Copy the map link from the address bar."); }
  };
  async function openMap(next = MapStore, create = false, retries = 0) {
    if (saving || opening) return notify("Wait for the current file operation to finish.");
    const note = el("world-map").querySelector("textarea");
    if (draft || placing || (note && note.value !== note.defaultValue)) {
      return notify("Finish or cancel your current edit before switching files.");
    }
    opening = true;
    el("world-map").inert = true;
    showFiles();
    // Keep this tab's active file and revision intact until the next one opens.
    try {
      if (create) {
        const response = await fetch("/api/files", {
          method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({name: next.name}),
        });
        const result = await response.json();
        if (!response.ok) throw Error(result.error);
      }
      const data = await next.open(colors);
      const manual = data.edits.filter(e => !["paint", "terrain"].includes(e.op));
      const layer = nativeCover(data.osm, colors, osmtogeojson);
      const nextEdits = CoverPatch.read(serialize(new Map(manual.map(e => [e.id, e]))), colors, layer.features);
      for (const [id, f] of base) {
        if (layer.versions.has(id) && layer.versions.get(id) !== f.version) layer.conflicts.add(id);
      }
      native = layer;
      staged = new Map(manual.map(e => [e.id, e.objects?.length || 0]));
      const nextNotes = new Map(data.notes.map(n => [n.id, n]));
      const nextTerrain = data.edits.filter(e => e.op === "terrain");
      terrain.setEdits(nextTerrain);
      areas = data.edits.filter(e => e.op === "paint");
      terrainEdits = nextTerrain;
      edits = nextEdits;
      notes = nextNotes;
      if (next.name !== file.name) {
        const url = new URL(location.href);
        url.searchParams.set("file", next.name);
        history.replaceState(null, "", url);
      }
      file = next;
      filenames.add(file.name);
      ready = true;
      unavailable = false;
      newFileForm(false);
      map.closePopup();
      render();
      fetchTargets();
    } catch (error) {
      if (!ready) {
        unavailable = true;
        el("saved").textContent = error.message;
      }
      if (!ready && retries > 0) {
        setTimeout(() => {
          if (!ready && !opening && file === next) openMap(next, false, retries - 1);
        }, 2500);
      } else notify(error.message);
    } finally {
      opening = false;
      el("world-map").inert = false;
      showFiles();
    }
  }
  function serialize(values) { return JSON.stringify({format: key, changes: [...values.values()]}); }
  async function save(store, id, value) {
    if (store !== edits && store !== notes) return notify("Map changed. Reopen this item.");
    const next = new Map(store);
    if (value) next.set(id, value);
    else next.delete(id);
    if (await commit(store, next)) {
      if (value?.op && overlay.value === "osm") overlay.value = "local";
      render();
      return true;
    }
    return false;
  }
  async function commit(store, next, importing = false) {
    if (!ready || saving || opening) return notify("Wait for the map file to finish loading or saving.");
    saving = true;
    try {
      const changed = [...next.values()].filter(item => item !== store.get(item.id));
      const discard = [...store.keys()].filter(id => !next.has(id));
      const sources = {};
      for (const item of changed) {
        if (store !== edits || importing || item.op === "add" || native.features.has(item.id)) continue;
        const source = base.get(item.id);
        if (!source?.object || CoverPatch.conflicts(source, item)) throw Error("Refresh OSM before saving.");
        sources[item.id] = source.object;
      }
      const result = await file.write(store === edits ?
        {edits: changed, discard, sources, native: !importing} : {notes: changed});
      if (store === edits) {
        edits = next;
        for (const id of discard) staged.delete(id);
        for (const e of changed) staged.set(e.id, result.staged[e.id] || 0);
      }
      else for (const note of result.notes) notes.set(note.id, note);
      map.closePopup();
      return true;
    } catch (error) {
      notify(error.message);
      return false;
    } finally { saving = false; }
  }
  el("restore").onclick = () => el("import-file").click();
  el("import-file").onchange = async event => {
    const incomingFile = event.target.files[0];
    const destination = file;
    event.target.value = "";
    if (!incomingFile || opening) return;
    let incoming;
    try {
      incoming = CoverPatch.read(await incomingFile.text(), colors);
    } catch { return notify("Invalid cover patch. No edits imported."); }
    if (destination !== file) return notify("File changed. Choose the import again.");
    const merged = new Map(edits);
    for (const [id, change] of incoming) {
      if (!merged.has(id)) merged.set(id, change);
    }
    const count = merged.size - edits.size;
    if (!count || await commit(edits, merged, true)) {
      render();
      notify("Imported " + count + " edits. Kept " + (incoming.size - count) + " existing edits.");
    }
  };
  el("download").onclick = () => {
    const link = document.createElement("a");
    link.href = file.url("edits");
    link.download = file.name;
    link.click();
  };
  el("osc").onclick = async () => {
    if (saving || opening || !ready) return notify("Wait for the current file operation.");
    const current = file;
    try {
      const blob = await current.osc();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = current.name.replace(/\.json$/, ".osc");
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (error) { notify(error.message); }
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
    if (name === "blank" || name === "agea") return;
    const url = custom || (name === "streets" ? "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
      : "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}");
    tiles = (name === "relief" ? shadedRelief() : L.tileLayer(url, {
      maxNativeZoom: aerial ? 18 : 19, maxZoom: 21, noWrap: true, bounds: [[-85, -179.99999], [85, 179.99999]],
      attribution: aerial ? 'Esri, Maxar, Earthstar Geographics &amp; <a href="https://esriurl.com/WorldImageryContributors">partners</a>' : "",
    })).on("tileerror", () => {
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
  el("crest").onclick = () => {
    el("basemap").value = "relief";
    el("basemap").dispatchEvent(new Event("change"));
    el("show-cover").checked = false;
    el("show-cover").dispatchEvent(new Event("change"));
    map.fitBounds([[46.3568, 11.551], [46.392, 11.59]], {padding: [25, 35], maxZoom: 16, animate: false});
  };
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

  // Resolve saved OSM IDs as they come into view. Only the delta and
  // fingerprint live on disk, so a reload never applies an old geometry.
  const targets = new Map(), pending = new Set();
  async function fetchTargets() {
    if (!ready || map.getZoom() < 11) return;
    for (const edit of edits.values()) {
      const {id, op, at} = edit;
      if (op === "add" || native.features.has(id) || targets.has(id) || base.has(id) || pending.has(id) || !map.getBounds().pad(.25).contains(at)) continue;
      pending.add(id);
      try {
        const reply = await fetch("https://api.openstreetmap.org/api/0.6/" + id + "/full.json",
          {signal: AbortSignal.timeout(18000)});
        if (!reply.ok) throw Error();
        const raw = await reply.json();
        const object = raw.elements.find(o => o.type + "/" + o.id === id);
        const feature = osmtogeojson(structuredClone(raw), {flatProperties: false}).features.find(f => f.id === id);
        if (!feature || feature.properties.tainted) throw Error();
        const {tags, meta} = feature.properties;
        const tag = ["natural", "landuse"].map(k => k + "=" + tags[k]).find(t => colors[t]);
        if (!tag) throw Error();
        targets.set(id, {id, object, geometry: feature.geometry, tag, version: meta.version});
        if (!base.has(id)) base.set(id, targets.get(id));
        render();
      } catch { notify("Could not verify " + id + ". Load OSM here to retry."); }
      finally { pending.delete(id); }
    }
  }
  map.on("moveend", fetchTargets);
  let loadedInfo = "";
  function status() {
    const visible = map.getBounds();
    const close = map.getZoom() >= 16;
    const inside = bounds?.contains(visible);
    el("load-osm").disabled = loading || !close;
    el("load-osm").textContent = loading ? "Loading…" : inside ? "Refresh OSM" : "Load OSM here";
    el("draw").disabled = !close || loading || Boolean(draft);
    el("draw").title = close ? "Draw on unmapped ground" : "Zoom to 16 to draw on loaded OSM data";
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
      const raw = await response.json();
      terrain.ingest(raw.elements);
      const result = await editingCover(raw, colors, async id => {
        const reply = await fetch("https://api.openstreetmap.org/api/0.6/relation/" + id + "/full.json",
          {signal: AbortSignal.timeout(18000)});
        if (!reply.ok) throw Object.assign(Error("Incomplete OSM relation"), {status: reply.status});
        return reply.json();
      }, osmtogeojson, (i, total) => {
        el("load-status").textContent = "Completing OSM boundaries " + i + " of " + total + "…";
      });
      base = new Map([...targets, ...result.base]);
      for (const [id, o] of result.objects) {
        if (native.versions.has(id) && native.versions.get(id) !== o.version) native.conflicts.add(id);
      }
      const {incomplete} = result;
      incompleteArea = Boolean(incomplete);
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
    if (overlay.value === "osm" && native.objects.has(id)) {
      overlay.value = "local";
      render();
      return notify("This boundary has been edited. Select the local area to update it.");
    }
    const source = sourceFor(id);
    const change = edits.get(id);
    const conflict = source && change && CoverPatch.conflicts(source, change);
    const panel = element("div", "");
    panel.style.display = "contents";
    if (source?.native && !source.version) {
      panel.append(element("strong", "New " + id + " · " + text(source.tag)));
    } else if (source) {
      const link = element("a", id + " · v" + source.version);
      link.href = "https://www.openstreetmap.org/" + id;
      link.target = "_blank";
      link.rel = "noopener";
      panel.append(link, element("strong", (source.native ? "Reconciled · " : "OSM · ") + source.tag));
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
    if (op !== "add" && !sourceFor(id)) return notify("Load OSM here to check the source polygon.");
    overlay.value = "diff";
    render();
    inspect({id, tag: after || before}, at);
  }
  function showEditMarkers() {
    editMarkers.clearLayers();
    if (overlay.value === "osm") return;
    for (const change of edits.values()) {
      const {op, id, at} = change;
      const pending = op !== "add" && !sourceFor(id);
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
    const source = overlay.value === "osm" ? base : editableBase();
    const {features, stale} = CoverPatch.compose(source, edits, overlay.value);
    for (const [id, change] of edits) {
      const original = sourceFor(id);
      if (original && CoverPatch.conflicts(original, change)) stale.add(id);
    }
    cover.set(features, source, overlay.value, areas);
    let count = native.objects.size;
    for (const [id, n] of staged) if (!native.objects.has(id)) count += n;
    const legacy = areas.length + (native.objects.size ? 0 : terrainEdits.length) +
      [...staged.values()].filter(n => !n).length;
    const conflict = native.conflicts.size || stale.size;
    const mask = [...edits.values()].some(e => e.op === "remove" && native.objects.has(e.id));
    el("osc").disabled = !ready || !count || Boolean(conflict) || mask;
    el("osc-info").textContent = mask ? "Undo local masks on staged objects before exporting." :
      conflict ? "OSM has changed. Review conflicts before export." :
      count.toLocaleString() + " OSM objects" + (legacy ? " · " + legacy.toLocaleString() + " local-only edits excluded" : "") +
      (count > 10000 ? " · Requires multiple changesets" : "");
    terrain.setMode(overlay.value);
    el("summary").textContent = {
      osm: "Original OSM cover and terrain. Load polygons to edit cover.",
      local: "OSM with the changes from " + file.name + ".",
      diff: "Local changes only. Purple marks source conflicts.",
    }[overlay.value];
    el("edits").replaceChildren();
    const list = el("terrain-edits");
    list.hidden = !terrainEdits.length;
    list.replaceChildren(element("summary", "Review terrain edits (" + terrainEdits.length + ")"));
    for (const e of terrainEdits) {
      const title = (e.version ? "Revised " : "New ") + e.kind;
      list.append(entry(title, e.reason, () => {
        overlay.value = "diff";
        el(e.kind === "cliff" ? "cliffs" : "ridges").checked = true;
        go(e.at, 17);
        render();
      }));
    }
    el("download").disabled = !ready;
    if (!unavailable) el("saved").textContent = ready
      ? (native.features.size ? native.features.size.toLocaleString() + " OSM areas · " :
        areas.length.toLocaleString() + " area patches · ") + edits.size + (edits.size === 1 ? " manual edit" : " manual edits") + " · " + terrainEdits.length + " terrain edits"
      : "Opening " + file.path + "…";
    for (const change of edits.values()) {
      const {id, after, before, op} = change;
      const pending = op !== "add" && !sourceFor(id);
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
  el("show-cover").onchange = () => {
    map.closePopup();
    const hidden = !el("show-cover").checked;
    cover.hide(hidden);
    if (hidden) editMarkers.remove();
    else editMarkers.addTo(map);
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
  el("draw").onclick = async () => {
    if (loading || opening || !ready) return;
    if ((!bounds?.contains(map.getBounds()) || incompleteArea) && !await loadOsm()) return;
    if (incompleteArea) return notify("Some OSM boundaries are missing. Zoom in and load again.");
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
  el("finish").onclick = async () => {
    if (draft.length < 3) return;
    const ring = draft.map(([lat, lng]) => [lng, lat]);
    ring.push(ring[0]);
    const area = ring.slice(1).reduce((sum, [x,y], i) => sum + (x - ring[i][0]) * (y + ring[i][1]), 0);
    if (Math.abs(area) < 1e-14) return notify("Choose corners that enclose an area.");
    if (area > 0) ring.reverse();
    if (!bounds?.contains(L.latLngBounds(draft)) || incompleteArea || loading) {
      return notify("Load complete OSM here at zoom 16 or closer before finishing.");
    }
    const check = checkNewRing(ring, [...editableBase().values(), ...areas, ...[...edits.values()].filter(e => e.op === "add")]);
    if (check) return notify(check);
    const id = "local/" + crypto.randomUUID();
    const geometry = {type: "Polygon", coordinates: [ring]};
    const at = position(L.latLngBounds(draft).getCenter());
    if (await save(edits, id, {id, op: "add", after: el("new-tag").value, at, geometry})) cancel();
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
      if (input.value.trim()) save(notes, id, {...note, id, at, text: input.value.trim(), resolved: note?.resolved ?? false});
    }));
    if (note) editor.append(button(note.resolved ? "Reopen" : "Resolve", () => save(notes, id, {...note, resolved: !note.resolved})));
    popup().setLatLng(at).setContent(editor).openOn(map);
    input.focus({preventScroll: true});
  }
  el("show-notes").onchange = showNotes;
  function showNotes() {
    pins.clearLayers();
    el("world-notes").replaceChildren();
    for (const n of notes.values()) {
      if (!n.resolved && el("show-notes").checked) L.circleMarker(n.at, {color: "#fff", fillColor: "#f55353", fillOpacity: 1,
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
  function inspectArea(feature, latlng) {
    const panel = element("div", "");
    panel.style.display = "contents";
    panel.append(element("strong", "Local · " + text(feature.after)),
      element("small", "OSM reference · " + (feature.before.map(([id, tag]) => tag + " · " + id).join(", ") || "No mapped cover")));
    if (feature.trace && window.localAssets.survey) {
      const link = element("a", "Review " + feature.trace + " →");
      link.href = "#survey/" + feature.trace;
      panel.append(link);
    }
    panel.append(loadAtButton(latlng), button("Leave a note", () => openNote(position(latlng))));
    popup().setLatLng(latlng).setContent(panel).openOn(map);
  }
  function inspectLandform({f, state}, latlng) {
    const panel = element("div", "");
    panel.style.display = "contents";
    const kind = {cliff: "Cliff", ridge: "Ridge", arete: "Arête", peak: "Peak", saddle: "Saddle"}[f.kind];
    panel.append(element("strong", f.name || kind));
    const source = {conflict: "OSM changed · review required", osm: "OSM", original: "Original OSM",
      added: "New", changed: "Revised", local: "Local"}[state];
    panel.append(element("small", [source, f.name && kind, f.ele && f.ele + " m"].filter(Boolean).join(" · ")));
    if (f.reason) panel.append(element("span", f.reason));
    if (f.version) {
      const link = element("a", f.id + " · v" + f.version + " ↗");
      link.href = "https://www.openstreetmap.org/" + f.id;
      link.target = "_blank";
      panel.append(link);
    }
    panel.append(button("Leave a note", () => openNote(position(latlng))));
    popup().setLatLng(latlng).setContent(panel).openOn(map);
  }
  map.on("click", e => {
    if (draft || placing) return placePoint(e.latlng);
    const landform = terrain.pick(e.latlng);
    if (landform) return inspectLandform(landform, e.latlng);
    const feature = cover.pick(e.latlng);
    if (!feature || feature.preview) inspectPoint(feature, e.latlng);
    else if (feature.op === "paint") inspectArea(feature, e.latlng);
    else inspect(feature, e.latlng);
  });
  map.on("mousemove", e => {
    if (draft || placing) return;
    el("world-map").classList.toggle("can-inspect", Boolean(terrain.pick(e.latlng) || cover.pick(e.latlng)));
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
  if (location.hash === "#changes") {
    overlay.value = "diff";
    go([46.383, 11.575], 14);
  } else if (location.hash === "#crest") {
    overlay.value = "diff";
    el("crest").click();
  } else if (location.hash === "#latemar-map") go([46.3919, 11.583], 16);
  else if (previous) go(...previous);
  else go([24, 0], map.getMinZoom());
  if (!tiles) background();
  L.control.scale({imperial: false}).addTo(map);
  render();
  status();
  listFiles();
  openMap(MapStore, false, 3);
})();
