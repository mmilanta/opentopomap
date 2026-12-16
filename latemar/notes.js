"use strict";

// Notes use base orthophoto coordinates, independent of polygon IDs and rebuilds.
pointNotes = (() => {
  const el = id => document.getElementById("notes-" + id);
  const panel = document.getElementById("point-notes");
  const editor = el("editor");
  const input = el("text");
  const key = "latemar-point-notes-v1";
  let shared = location.hostname === "127.0.0.1";
  let notes = [];
  let active = null;
  let placing = false;
  let saving = false;
  let ready = false;
  let revision = 0;

  function status(message) {
    el("status").textContent = message || (shared
      ? "Notes save to " + MapStore.path
      : "Browser only · Download notes to share them.");
  }

  function update() {
    el("count").textContent = notes.filter(n => !n.resolved).length;
    const resolved = el("filter").value === "resolved";
    const list = el("list");
    list.replaceChildren();
    for (const note of notes.slice().reverse()) {
      if (note.resolved !== resolved) continue;
      const button = document.createElement("button");
      button.textContent = note.text;
      button.onclick = () => {
        centerX = note.x;
        centerY = note.y;
        zoomTo(Math.max(zoom, Math.min(width, height) / (180 * fit)));
        edit(note);
      };
      list.append(button);
    }
    if (!list.childElementCount) list.textContent = resolved ? "No resolved notes" : "No open notes";
    el("download").hidden = !notes.length;
    requestRender();
  }

  async function refresh() {
    const token = ++revision;
    try {
      let data;
      if (shared) {
        const response = await fetch(MapStore.url("notes"), { cache: "no-store" });
        if (response.status === 404 && !ready && MapStore.isDefault) shared = false;
        else if (response.ok) data = await response.json();
        else throw new Error();
      }
      if (!shared) {
        data = JSON.parse(localStorage.getItem(key) || "[]");
        let changed = false;
        for (const note of data) {
          if (!note.resolved && resolvedNotes.get(note.id) === note.version) {
            note.resolved = true;
            note.version++;
            note.updated = new Date().toISOString();
            changed = true;
          }
        }
        if (changed) localStorage.setItem(key, JSON.stringify(data));
      }
      if (token !== revision || saving) return;
      if (!Array.isArray(data)) throw new Error();
      notes = data;
      if (!ready) status();
      ready = true;
      update();
      if (!active) status();
    } catch {
      status("Cannot load notes. Check storage or restart the local map server.");
    }
  }

  function close() {
    if (saving) return;
    panel.hidden = el("place").hidden = true;
    el("toggle").ariaExpanded = "false";
    placing = false;
    active = null;
    canvas.classList.remove("placing");
    requestRender();
  }

  function open(note) {
    showFeature(null);
    active = note;
    panel.hidden = false;
    editor.hidden = !note;
    el("browser").hidden = !!note;
    el("toggle").ariaExpanded = "true";
    panel.style.left = panel.style.top = "";
    if (ready) status();
  }

  function edit(note) {
    if (saving) return;
    if (active && input.value !== active.text) {
      status("Save this note or close it before choosing another point.");
      return;
    }
    close();
    open(note);
    el("title").textContent = !note.version ? "New map note" : note.resolved ? "Resolved note" : "Open note";
    el("position").textContent = `Map pixel ${note.x}, ${note.y}`;
    el("resolve").hidden = !note.version;
    el("resolve").textContent = note.resolved ? "Reopen" : "Resolve";
    input.value = note.text;
    input.focus({ preventScroll: true });
    requestRender();
  }

  function create(x, y) {
    if (x < 0 || y < 0 || x > imageWidth || y > imageHeight ||
        (footprint && !hitContext.isPointInPath(footprint, x, y, "evenodd"))) {
      if (!active) {
        close();
        open(null);
        el("title").textContent = "Map notes";
        status("Choose a point inside the mapped area.");
      }
      return;
    }
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16)).join("-");
    edit({ id, x: +x.toFixed(2), y: +y.toFixed(2), text: "", version: 0, resolved: false });
  }

  async function save(resolved) {
    if (saving || !active) return;
    if (!ready) {
      await refresh();
      if (!ready || saving || !active) return;
    }
    const change = { ...active, resolved, text: input.value.trim() };
    if (!change.text) {
      status("Enter a note before saving.");
      input.focus();
      return;
    }
    saving = true;
    revision++;
    input.readOnly = true;
    try {
      if (shared) {
        const response = await fetch(MapStore.url("notes"), {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change),
        });
        if (response.status === 409) throw new Error("Note changed elsewhere. Copy your edits and reopen it.");
        if (!response.ok) throw new Error();
        notes = await response.json();
      } else {
        const stored = JSON.parse(localStorage.getItem(key) || "[]");
        const previous = stored.find(n => n.id === change.id);
        if ((previous?.version || 0) !== change.version) throw new Error("Note changed. Reopen it before saving.");
        change.version++;
        change.updated = new Date().toISOString();
        const next = stored.filter(n => n.id !== change.id).concat(change);
        localStorage.setItem(key, JSON.stringify(next));
        notes = next;
      }
    } catch (error) {
      status(error.message.startsWith("Note changed") ? error.message : "Could not save. Keep this note open and retry.");
      return;
    } finally {
      saving = false;
      input.readOnly = false;
    }
    close();
    update();
    canvas.focus({ preventScroll: true });
  }

  function draw(scale, left, top) {
    if (comparing) return;
    context.save();
    context.lineWidth = 2 / scale;
    context.strokeStyle = "white";
    context.shadowColor = "#151b19";
    context.shadowBlur = 4;
    function dot(note, selected) {
      context.beginPath();
      context.arc(note.x, note.y, (selected ? 8 : 5.5) / scale, 0, 2 * Math.PI);
      context.fillStyle = note.resolved ? "#527655" : "#e34c2f";
      context.fill();
      context.stroke();
    }
    for (const note of notes) {
      if (!note.resolved && note.id !== active?.id) dot(note, false);
    }
    if (active) {
      dot(active, true);
      const x = left + scale * active.x, y = top + scale * active.y;
      const w = panel.offsetWidth, h = panel.offsetHeight;
      const px = x + w + 26 <= width ? x + 18 : x - w - 18;
      const py = y < height / 2 ? y + 18 : y - h - 18;
      panel.style.left = Math.max(8, Math.min(px, width - w - 8)) + "px";
      panel.style.top = Math.max(8, Math.min(py, height - h - 8)) + "px";
    }
    context.restore();
  }

  function nearest(x, y, distance) {
    let hit;
    for (const note of notes) {
      const d = Math.hypot(x - note.x, y - note.y);
      if (!note.resolved && d <= distance) { hit = note; distance = d; }
    }
    return hit;
  }

  function pick(x, y, scale) {
    if (placing) {
      create(x, y);
      return true;
    }
    const hit = nearest(x, y, 11 / scale);
    if (hit) { edit(hit); return true; }
    if (active && input.value !== active.text) return true;
    if (!panel.hidden) close();
    return false;
  }

  canvas.addEventListener("contextmenu", event => {
    event.preventDefault();
    if (comparing) return;
    drag = null;
    const { left, top, scale } = view();
    const x = (event.offsetX - left) / scale;
    const y = (event.offsetY - top) / scale;
    const hit = nearest(x, y, 6 / scale);
    if (hit) edit(hit);
    else create(x, y);
  });
  el("toggle").onclick = () => {
    if (!panel.hidden) return close();
    close();
    open(null);
    el("title").textContent = "Map notes";
    refresh();
  };
  el("close").onclick = el("place").querySelector("button").onclick = close;
  el("add").onclick = () => {
    close();
    placing = true;
    canvas.classList.add("placing");
    el("place").hidden = false;
  };
  el("filter").onchange = update;
  editor.onsubmit = event => { event.preventDefault(); save(active.resolved); };
  el("resolve").onclick = () => save(!active.resolved);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && (!panel.hidden || placing)) {
      event.stopImmediatePropagation();
      close();
      canvas.focus({ preventScroll: true });
    }
    if (event.target === input && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      editor.requestSubmit();
    }
  }, true);
  el("download").onclick = event => {
    const features = notes.map(({ id, x, y, ...rest }) => {
      const lon = (extent[0] + x * (extent[2] - extent[0]) / imageWidth) / radius / radians;
      const north = extent[3] - y * (extent[3] - extent[1]) / imageHeight;
      const lat = Math.atan(Math.sinh(north / radius)) / radians;
      return { type: "Feature", id, properties: { x, y, ...rest },
        geometry: { type: "Point", coordinates: [lon, lat] } };
    });
    prepareDownload(event.currentTarget, { type: "FeatureCollection", features }, "latemar-notes.geojson");
  };
  window.addEventListener("focus", refresh);
  window.addEventListener("storage", event => { if (!shared && event.key === key) refresh(); });
  refresh();
  return { draw, pick };
})();
