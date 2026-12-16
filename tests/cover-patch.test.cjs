const assert = require("node:assert/strict");
const test = require("node:test");
const patch = require("../latemar/patch.js");

const tags = {"natural=scrub": true, "landuse=forest": true};
const geometry = {type: "Polygon", coordinates: [[[11,46], [12,46], [12,47], [11,46]]]};
const original = {id: "way/42", version: 5, tag: "natural=scrub", geometry};
const unchanged = {...original, id: "relation/42"};
const at = [46.1, 11.5];
const edit = patch.edit(original, "landuse=forest", at);
const addition = {id: "local/11111111-2222-3333-4444-555555555555", op: "add", after: "natural=scrub", at, geometry};

function indexed(...items) {
  return new Map(items.map(item => [item.id, item]));
}

function roundTrip(...changes) {
  return patch.read(JSON.stringify({format: patch.format, changes}), tags);
}

test("same cover is a no-op, reclassification preserves source and stores no geometry", () => {
  assert.equal(patch.edit(original, original.tag, at), null);
  assert.ok(!("geometry" in edit));
  const base = indexed(original, unchanged);
  const edits = roundTrip(edit);
  assert.deepEqual(patch.compose(base, edits, "osm").features, [original, unchanged]);
  const {features} = patch.compose(base, edits, "local");
  assert.equal(features[0].tag, edit.after);
  assert.equal(features[0].geometry, original.geometry);
  assert.equal(features[1], unchanged);
  assert.equal(original.tag, "natural=scrub");
  assert.deepEqual(patch.compose(base, edits, "diff").features, [features[0]]);
});

test("removals suppress only local cover and additions render without a baseline", () => {
  const removal = patch.edit(original, null, at);
  assert.ok(!("geometry" in removal));
  const edits = roundTrip(removal, addition);
  const base = indexed(original);
  assert.deepEqual(patch.compose(base, edits, "osm").features, [original]);
  assert.deepEqual(patch.compose(base, edits, "local").features.map(f => f.op), ["add"]);
  assert.deepEqual(patch.compose(base, edits, "diff").features.map(f => f.op), ["remove", "add"]);
  assert.deepEqual(patch.compose(new Map(), edits, "diff").features.map(f => f.op), ["add"]);
  assert.equal(edits.size, 2);
});

test("source version, tag and member geometry changes require review", () => {
  for (const changed of [{version: 6}, {tag: "landuse=forest"}, {geometry: {...geometry, coordinates: []}}]) {
    const source = {...original, ...changed};
    for (const change of [edit, patch.edit(original, null, at)]) {
      const {features, stale} = patch.compose(indexed(source), indexed(change), "local");
      assert.ok(stale.has(original.id));
      assert.deepEqual(features, [{...source, op: "conflict"}]);
    }
  }
});

test("invalid patches fail before merging and OSM shapes are never imported", () => {
  assert.throws(() => roundTrip(edit, edit));
  assert.throws(() => roundTrip({...edit, id: "node/42"}));
  assert.throws(() => roundTrip({...edit, after: "invalid"}));
  assert.throws(() => roundTrip({...edit, at: [89, 181]}));
  assert.throws(() => roundTrip({...addition, geometry: {type: "Polygon", coordinates: [[]]}}));
  assert.deepEqual(roundTrip({...edit, geometry}).get(edit.id), edit);
});
