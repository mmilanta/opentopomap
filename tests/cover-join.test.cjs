const assert = require("node:assert/strict");
const test = require("node:test");
const coverBoundary = require("../latemar/cover-join.js");

const a = {x: 0, y: 0}, b = {x: 6, y: 0};

test("matching cover merges across the crop, leaving genuine edges and gaps", () => {
  const neighbour = (x, y) => y > 0 ? "forest" : "scrub";
  assert.deepEqual(coverBoundary(a, b, "forest", neighbour), []);
  assert.deepEqual(coverBoundary(a, b, "grassland", neighbour), [[a, b]]);
  assert.deepEqual(coverBoundary(a, b, "forest", () => undefined), [[a, b]]);
  assert.deepEqual(coverBoundary(b, a, "scrub", neighbour), []);
});

test("a diagonal crop can cross several different neighbouring areas", () => {
  const end = {x: 8, y: 4};
  const spans = coverBoundary(a, end, "bare-rock", (x, y) => {
    assert.ok(y > x / 2);
    const along = (x + y / 2) / 1.25;
    if (along < 1 || along > 7) return "scree";
    if (along > 3 && along < 4) return undefined;
    return "bare-rock";
  });
  assert.equal(spans.length, 3);
  const expected = [0, 1, 3, 4, 7, 8];
  spans.flat().forEach(({x, y}, i) => {
    assert.ok(Math.abs(x - expected[i]) < .002);
    assert.equal(y, x / 2);
  });
});

test("a zero length edge has no stroke", () => {
  assert.deepEqual(coverBoundary(a, a, "forest", () => assert.fail()), []);
});
