"use strict";

// Return just the exposed spans of a survey edge. Survey exteriors run CCW
// in WGS84, so after projecting to screen coordinates the outside normal is
// (-dy, dx). All distances are in fixed z14 map units, independent of zoom.
function coverBoundary(a, b, cover, outside) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (!length) return [];
  const nx = -dy * .012 / length, ny = dx * .012 / length;
  const point = t => ({x: a.x + dx * t, y: a.y + dy * t});
  const exposed = t => outside(a.x + dx * t + nx, a.y + dy * t + ny) !== cover;
  // A long straight edge can cross several different OSM polygons. Walk it
  // at survey resolution and bisect each change to locate the join.
  const count = Math.ceil(length / .3);
  const spans = [];
  let start = exposed(.5 / count) ? 0 : null;
  for (let i = 1; i < count; i++) {
    let lo = (i - .5) / count, hi = (i + .5) / count;
    const visible = exposed(hi);
    if (visible === (start !== null)) continue;
    for (let j = 0; j < 7; j++) {
      const middle = (lo + hi) / 2;
      if (exposed(middle) === visible) hi = middle;
      else lo = middle;
    }
    const split = (lo + hi) / 2;
    if (visible) start = split;
    else {
      spans.push([point(start), point(split)]);
      start = null;
    }
  }
  if (start !== null) spans.push([point(start), b]);
  return spans;
}

if (typeof module !== "undefined") module.exports = coverBoundary;
