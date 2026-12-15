"use strict";

const canvas = document.querySelector("#map");
const context = canvas.getContext("2d");
const image = document.querySelector("#imagery");
const basemap = document.querySelector("#basemap");
const coverage = document.querySelector("#coverage");
const review = document.querySelector("#review");
const compare = document.querySelector("#compare");
const locationPicker = document.querySelector("#location");
const featureOutput = document.querySelector("#feature");
const opacity = document.querySelector("#opacity");
const allLayers = document.querySelector("#all");
const noLayers = document.querySelector("#none");
const summary = document.querySelector("#summary");
const layers = document.querySelector("#layers");
const sources = { traced: window.LATEMAR_TRACED, osm: window.LATEMAR_COVERS };
const imageWidth = 7960;
const imageHeight = 7731;
const extent = [1283179.7703740646, 5836615.465848792, 1294311.7194533919, 5847427.445904016];
const radius = 6378137;
const radians = Math.PI / 180;
const hitContext = document.createElement("canvas").getContext("2d");
// Each 800 px aerial close-up covers a 160 px square of the base orthophoto.
// The centres are in base image coordinates, in row order, five per row.
const details = new Image();
const detailCentres = [
  [826, 6430], [4400, 2991], [3735, 3098], [4416, 2571], [844, 6487],
  [3639, 2878], [811, 6815], [4581, 2728], [4521, 2789], [628, 6317],
  [999, 5907], [1851, 6222], [747, 6508], [4727, 2790], [980, 6441],
  [1064, 6448], [4446, 2857],
];

const styles = {
  "cover=forest": ["Forest", "#98d792"],
  "cover=scrub": ["Scrub", "#69d8af"],
  "cover=grassland": ["Grassland and meadow", "#ebdd7b"],
  "cover=bare-rock": ["Bare rock", "#f4a8bd"],
  "cover=scree": ["Scree", "#f8aa68"],
  "cover=water": ["Water", "#78cff7"],
  "cover=stone": ["Stone", "#71e6ed"],
  "cover=bare-ground": ["Bare ground and gravel", "#e3bc96"],
  "cover=mixed-alpine": ["Mixed alpine rock and vegetation", "#c0b6ef"],
  "landuse=forest": ["Forest", "#98d792"],
  "natural=wood": ["Wood", "#a7e8a9"],
  "natural=bare_rock": ["Bare rock", "#f4a8bd"],
  "natural=scree": ["Scree", "#f8aa68"],
  "natural=scrub": ["Scrub", "#69d8af"],
  "natural=grassland": ["Grassland", "#ebdd7b"],
  "natural=fell": ["Fell", "#e5ba67"],
  "landuse=meadow": ["Meadow", "#cde97f"],
  "landuse=grass": ["Grass", "#dbf0a4"],
  "natural=water": ["Water", "#78cff7"],
  "natural=wetland": ["Wetland", "#92e4eb"],
  "natural=shingle": ["Shingle", "#e1bfa4"],
  "natural=heath": ["Heath", "#c0c680"],
};
const colors = ["#b6c7ef", "#e9b3a4", "#c5cb9f", "#99d7e0", "#d5b9eb"];
const leafLabels = { needleleaved: "needleleaf", broadleaved: "broadleaf", mixed: "mixed" };
const groups = new Map();

let width = 0;
let height = 0;
let pixelRatio = 1;
let fit = 1;
let zoom = 1;
let centerX = imageWidth / 2;
let centerY = imageHeight / 2;
let drag;
let selection;
let areas = [];
let renderPending = false;
let exportUrl;
let comparing = false;
let reviewing = false;
let reviewTarget;

function imagePoint([lon, lat]) {
  const east = radius * lon * radians;
  const north = radius * Math.log(Math.tan(Math.PI / 4 + lat * radians / 2));
  return [
    (east - extent[0]) * imageWidth / (extent[2] - extent[0]),
    (extent[3] - north) * imageHeight / (extent[3] - extent[1]),
  ];
}

function pathFor(geometry) {
  const path = new Path2D();
  let area = 0;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  for (const polygon of polygons) {
    polygon.forEach((ring, index) => {
      const points = ring.map(imagePoint);
      let sum = 0;
      points.forEach(([x, y], i) => {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
        if (i === 0) path.moveTo(x, y);
        else {
          path.lineTo(x, y);
          const [previousX, previousY] = points[i - 1];
          sum += previousX * y - x * previousY;
        }
      });
      path.closePath();
      area += (index === 0 ? 1 : -1) * Math.abs(sum);
    });
  }
  return { path, area, x0, y0, x1, y1 };
}

const footprint = window.LATEMAR_FOOTPRINT && pathFor(window.LATEMAR_FOOTPRINT).path;

function makeGroup(tag) {
  const [base, leaf] = tag.split("+leaf_type=");
  const value = base.split("=")[1];
  const fallbackLabel = value.replaceAll("_", " ").replace(/^./, letter => letter.toUpperCase());
  const [label, color] = styles[base] ?? [fallbackLabel, colors[groups.size % colors.length]];
  return {
    label: leaf ? `${label} (${leafLabels[leaf] ?? leaf})` : label,
    color, count: 0, checkbox: null,
  };
}

function loadAreas(data) {
  showFeature(null);
  groups.clear();
  layers.replaceChildren();
  areas = data.features.map(feature => {
    const tag = feature.properties.tag;
    if (!groups.has(tag)) groups.set(tag, makeGroup(tag));
    const group = groups.get(tag);
    group.count++;
    return { feature, group, ...pathFor(feature.geometry) };
  }).sort((a, b) => b.area - a.area);

  const entries = [...groups].sort(([tagA, a], [tagB, b]) => {
    const order = Object.keys(styles);
    const rank = tag => {
      const index = order.indexOf(tag.split("+")[0]);
      return index === -1 ? order.length : index;
    };
    return rank(tagA) - rank(tagB) || a.label.localeCompare(b.label);
  });
  for (const [tag, group] of entries) {
    const row = document.createElement("label");
    row.className = "layer";
    row.style.setProperty("--swatch", group.color);
    row.innerHTML = '<input type="checkbox" checked><span class="swatch" aria-hidden="true"></span><span><strong></strong><code></code></span><span class="count"></span>';
    group.checkbox = row.querySelector("input");
    row.querySelector("strong").textContent = group.label;
    row.querySelector("code").textContent = tag;
    row.querySelector(".count").textContent = group.count;
    group.checkbox.addEventListener("change", updateLayers);
    layers.append(row);
  }

  document.querySelector("#review-control").hidden = coverage.value !== "traced";
  document.querySelector("#terrain-credit").hidden = coverage.value === "osm";
  updateLayers();
}

// Build the download at click time so it includes decisions from this session.
function prepareDownload(link, data, filename) {
  if (exportUrl) URL.revokeObjectURL(exportUrl);
  exportUrl = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/geo+json" }));
  link.href = exportUrl;
  link.download = filename;
}
const exportLink = document.querySelector("#export");
exportLink.href = "#";
exportLink.addEventListener("click", () => {
  prepareDownload(exportLink, sources[coverage.value],
    coverage.value === "osm" ? "latemar-osm-covers.geojson" : "latemar-traced-covers.geojson");
});

function updateLayers() {
  let visible = 0;
  for (const group of groups.values()) {
    if (group.checkbox.checked) visible += group.count;
  }
  const source = coverage.value === "osm" ? "OpenStreetMap" : "refined";
  summary.textContent = `${visible.toLocaleString()} of ${areas.length.toLocaleString()} ${source} areas`;
  allLayers.disabled = visible === areas.length;
  noLayers.disabled = visible === 0;
  if (selection && !selection.group.checkbox.checked) showFeature(null);
  requestRender();
}

function showFeature(area, x, y) {
  selection = area ? { ...area, x, y } : null;
  featureOutput.hidden = true;
  requestRender();
  if (!area) return;
  const { feature, group } = area;
  featureOutput.style.setProperty("--swatch", group.color);
  document.querySelector("#feature-type").textContent = group.label;
  document.querySelector("#feature-tag").textContent = feature.properties.tag;
  const source = document.querySelector("#feature-source");
  document.querySelector("#review-one").hidden = coverage.value !== "traced";
  if (coverage.value === "traced") {
    const status = feature.properties.review_status || (feature.properties.review ? "Needs review" : "");
    source.textContent = "Refined land cover" + (status ? " · " + status : "");
    return;
  }
  const name = feature.properties.tags.name;
  const link = document.createElement("a");
  link.href = `https://www.openstreetmap.org/${feature.id}`;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = "OpenStreetMap";
  source.replaceChildren(name ? name + " · " : "", link);
}

function placeFeature(x, y) {
  featureOutput.hidden = x < 0 || x > width || y < 0 || y > height;
  if (featureOutput.hidden) return;
  const w = featureOutput.offsetWidth;
  const h = featureOutput.offsetHeight;
  const left = x + w + 22 <= width ? x + 14 : x - w - 14;
  const top = y - h - 14 > 64 ? y - h - 14 : y + 14;
  featureOutput.style.left = `${Math.max(8, Math.min(left, width - w - 8))}px`;
  featureOutput.style.top = `${Math.min(top, height - h - 8)}px`;
}

function view() {
  const scale = fit * zoom;
  return { scale, left: width / 2 - centerX * scale, top: height / 2 - centerY * scale };
}

function draw() {
  renderPending = false;
  if (!width || !height) return;
  const { scale, left, top } = view();
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.clearRect(0, 0, width, height);
  context.translate(left, top);
  context.scale(scale, scale);
  context.save();
  context.beginPath();
  context.rect(0, 0, imageWidth, imageHeight);
  context.clip();
  if (footprint) context.clip(footprint, "evenodd");
  if (image.complete && image.naturalWidth) context.drawImage(image, 0, 0, imageWidth, imageHeight);
  if (basemap.value === "orthophoto" && scale * pixelRatio > 1) {
    if (!details.src) {
      details.onload = requestRender;
      details.src = "stone-details.webp";
    }
    if (details.complete && details.naturalWidth) {
      detailCentres.forEach(([x, y], i) => {
        if (Math.abs(x - centerX) > width / (2 * scale) + 80 ||
            Math.abs(y - centerY) > height / (2 * scale) + 80) return;
        context.drawImage(details, i % 5 * 800, Math.floor(i / 5) * 800, 800, 800, x - 80, y - 80, 160, 160);
      });
    }
  }
  const visible = comparing || reviewing ? [] : areas.filter(a => a.group.checkbox.checked &&
    a.x1 * scale + left >= 0 && a.x0 * scale + left <= width &&
    a.y1 * scale + top >= 0 && a.y0 * scale + top <= height);
  const fill = Number(opacity.value) / 100;
  const stroke = coverage.value === "osm" || !fill ? .84 : Math.min(.8, .15 + scale * .72);
  context.lineJoin = "round";
  for (const { path, group } of visible) {
    context.fillStyle = context.strokeStyle = group.color;
    if (fill) {
      context.globalAlpha = fill;
      context.fill(path, "evenodd");
    }
    context.globalAlpha = stroke;
    context.lineWidth = .85 / scale;
    context.stroke(path);
  }
  if (reviewing && reviewTarget && !comparing) {
    const color = styles[document.querySelector("#correct").value][1];
    if (document.querySelector("#outline").ariaPressed !== "true") {
      context.fillStyle = color;
      context.globalAlpha = .21;
      context.fill(reviewTarget.path, "evenodd");
    }
    context.globalAlpha = 1;
    context.strokeStyle = "#111b17bf";
    context.lineWidth = 3.5 / scale;
    context.stroke(reviewTarget.path);
    context.strokeStyle = color;
    context.lineWidth = 1.8 / scale;
    context.stroke(reviewTarget.path);
  }
  if (!reviewing && coverage.value === "traced" && review.checked) {
    context.globalAlpha = 1;
    context.lineWidth = 1.4 / scale;
    context.strokeStyle = "#fff6a0";
    context.setLineDash([3 / scale, 3 / scale]);
    for (const { feature, path } of visible) {
      if (feature.properties.review) context.stroke(path);
    }
  }
  if (selection && !comparing) {
    context.globalAlpha = 1;
    context.setLineDash([]);
    context.lineWidth = 2 / scale;
    context.strokeStyle = "#fff";
    context.stroke(selection.path);
    context.beginPath();
    context.arc(selection.x, selection.y, 5 / scale, 0, Math.PI * 2);
    context.fillStyle = selection.group.color;
    context.fill();
    context.stroke();
    placeFeature(selection.x * scale + left, selection.y * scale + top);
  }
  context.restore();

  const north = extent[3] - centerY * (extent[3] - extent[1]) / imageHeight;
  const latitude = 2 * Math.atan(Math.exp(north / radius)) - Math.PI / 2;
  const metresPerPixel = (extent[2] - extent[0]) * Math.cos(latitude) / imageWidth / scale;
  const target = metresPerPixel * 105;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const units = [1, 2, 5].filter(value => value * magnitude <= target).at(-1) ?? 1;
  const metres = units * magnitude;
  document.querySelector("#scale-line").style.width = `${metres / metresPerPixel}px`;
  document.querySelector("#scale-label").textContent = metres >= 1000 ? `${metres / 1000} km` : `${metres} m`;
}

function requestRender() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(draw);
}

function clampCenter() {
  const halfWidth = Math.min(imageWidth, width / (fit * zoom)) / 2;
  const halfHeight = Math.min(imageHeight, height / (fit * zoom)) / 2;
  centerX = Math.max(halfWidth, Math.min(imageWidth - halfWidth, centerX));
  centerY = Math.max(halfHeight, Math.min(imageHeight - halfHeight, centerY));
}

function zoomTo(next, x = width / 2, y = height / 2) {
  const old = view();
  zoom = Math.max(1, Math.min(reviewing ? 240 : 100, next));
  centerX = (x - old.left) / old.scale - (x - width / 2) / (fit * zoom);
  centerY = (y - old.top) / old.scale - (y - height / 2) / (fit * zoom);
  clampCenter();
  requestRender();
}

function resize() {
  const bounds = canvas.getBoundingClientRect();
  width = bounds.width;
  height = bounds.height;
  if (!width || !height) return;
  pixelRatio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  fit = Math.min(width / imageWidth, height / imageHeight);
  clampCenter();
  requestRender();
}

allLayers.addEventListener("click", () => {
  for (const group of groups.values()) group.checkbox.checked = true;
  updateLayers();
});
noLayers.addEventListener("click", () => {
  for (const group of groups.values()) group.checkbox.checked = false;
  updateLayers();
});
opacity.addEventListener("input", () => {
  document.querySelector("#opacity-value").value = `${opacity.value}%`;
  requestRender();
});
document.querySelector("#zoom-in").addEventListener("click", () => zoomTo(zoom * 1.5));
document.querySelector("#zoom-out").addEventListener("click", () => zoomTo(zoom / 1.5));
document.querySelector("#reset").addEventListener("click", () => zoomTo(1));
locationPicker.addEventListener("change", () => {
  if (!locationPicker.value) return;
  const [x, y, span] = locationPicker.value.split(",").map(Number);
  locationPicker.value = "";
  showFeature(null);
  centerX = x;
  centerY = y;
  zoomTo(Math.min(width, height * 1.4) / (span * fit));
});
function compareImage(active) {
  comparing = active;
  if (active) featureOutput.hidden = true;
  requestRender();
}
compare.addEventListener("pointerdown", event => {
  compare.setPointerCapture(event.pointerId);
  compareImage(true);
});
compare.addEventListener("lostpointercapture", () => compareImage(false));
compare.addEventListener("keydown", event => {
  if (event.key === " " || event.key === "Enter") compareImage(true);
});
compare.addEventListener("keyup", () => compareImage(false));
compare.addEventListener("blur", () => compareImage(false));
window.addEventListener("blur", () => compareImage(false));
canvas.addEventListener("wheel", event => {
  event.preventDefault();
  zoomTo(zoom * Math.exp(-Math.sign(event.deltaY) * 0.18), event.offsetX, event.offsetY);
}, { passive: false });
canvas.addEventListener("pointerdown", event => {
  if (!event.isPrimary || event.button !== 0) return;
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, centerX, centerY, moved: false };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", event => {
  if (!drag || drag.id !== event.pointerId) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  drag.moved ||= Math.hypot(dx, dy) > 4;
  if (!drag.moved) return;
  centerX = drag.centerX - dx / (fit * zoom);
  centerY = drag.centerY - dy / (fit * zoom);
  clampCenter();
  requestRender();
});
canvas.addEventListener("pointerup", event => {
  if (!drag || drag.id !== event.pointerId) return;
  const moved = drag.moved;
  drag = null;
  if (moved || comparing) return;
  const { scale, left, top } = view();
  const x = (event.offsetX - left) / scale;
  const y = (event.offsetY - top) / scale;
  const area = areas.findLast(item => (reviewing || item.group.checkbox.checked)
    && x >= item.x0 && x <= item.x1 && y >= item.y0 && y <= item.y1
    && hitContext.isPointInPath(item.path, x, y, "evenodd"));
  if (reviewing) {
    if (area && area !== reviewTarget) reviewer.pick(area);
  } else showFeature(area, x, y);
});
document.querySelector("#feature-close").addEventListener("click", () => showFeature(null));
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && selection) showFeature(null);
});
canvas.addEventListener("lostpointercapture", () => { drag = null; });
canvas.addEventListener("keydown", event => {
  if (event.key === "+" || event.key === "=") zoomTo(zoom * 1.5);
  else if (event.key === "-") zoomTo(zoom / 1.5);
  else {
    const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const offset = offsets[event.key];
    if (!offset) return;
    centerX += offset[0] * 50 / (fit * zoom);
    centerY += offset[1] * 50 / (fit * zoom);
    clampCenter();
    requestRender();
  }
  event.preventDefault();
});

function showError(message) {
  const output = document.querySelector("#map-error");
  output.textContent = message;
  output.hidden = false;
}

image.addEventListener("load", requestRender);
image.addEventListener("error", () => showError("The selected image could not be loaded."));
if (image.complete && !image.naturalWidth) showError("The selected image could not be loaded.");
basemap.addEventListener("change", () => {
  const satellite = basemap.value === "satellite";
  image.src = satellite ? "satellite.jpg" : "orthophoto.webp";
  document.querySelector("#map-error").hidden = true;
  document.querySelector("#orthophoto-credit").hidden = satellite;
  document.querySelector("#satellite-credit").hidden = !satellite;
  requestRender();
});
for (const option of coverage.options) option.disabled = !sources[option.value];
if (!sources[coverage.value]) coverage.value = sources.osm ? "osm" : "traced";
coverage.addEventListener("change", () => loadAreas(sources[coverage.value]));
review.addEventListener("change", requestRender);
if (sources[coverage.value]) loadAreas(sources[coverage.value]);
else {
  summary.textContent = "Land-cover areas could not be loaded.";
  allLayers.disabled = noLayers.disabled = true;
  document.querySelector("#export").hidden = true;
}
new ResizeObserver(resize).observe(canvas);
resize();
