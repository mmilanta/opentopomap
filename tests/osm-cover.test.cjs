const assert = require("node:assert/strict");
const test = require("node:test");
const editingCover = require("../latemar/osm-cover.js");
const convert = require("../latemar/vendor/osmtogeojson.js");

const colors = {"natural=bare_rock": true, "landuse=forest": true, "natural=water": true};
function sample(tags) {
  const nodes = [[11,46], [12,46], [12,47], [11,47], [11.2,46.2], [11.4,46.2], [11.4,46.5]]
    .map(([lon,lat],i) => ({type:"node", id:i+1, lon, lat, version:1}));
  const outer = {type:"way", id:9, nodes:[1,2,3,4,1], version:1};
  const inner = {type:"way", id:10, nodes:[5,6,7,5], version:1};
  const relation = {type:"relation", id:11, version:4, tags:{type:"multipolygon", ...tags},
    members:[{type:"way",ref:9,role:"outer"},{type:"way",ref:10,role:"inner"}]};
  return {
    partial:{elements:[...nodes.slice(0,4),outer,relation]},
    full:{elements:[...nodes,outer,inner,relation]},
  };
}
for (const tags of [{natural:"bare_rock"}, {landuse:"forest"}]) {
  test("recover complete " + Object.values(tags)[0] + " geometry and retain the hole", async () => {
    const {partial, full} = sample(tags);
    const queries = [];
    const {base, incomplete} = await editingCover(partial, colors, async id => {
      queries.push(id);
      return full;
    }, convert, () => {});
    assert.deepEqual(queries, [11]);
    assert.equal(incomplete, 0);
    assert.equal(base.size, 1);
    const area = base.get("relation/11");
    assert.equal(area.geometry.coordinates.length, 2);
    assert.equal(area.version, 4);
    assert.equal(area.tag, Object.entries(tags)[0].join("="));
  });
}

test("do not request complete or unrelated multipolygons", async () => {
  let requests = 0;
  for (const data of [sample({landuse:"forest"}).full, sample({landuse:"winter_sports"}).partial]) {
    const result = await editingCover(data, colors, async () => requests++, convert, () => {});
    assert.equal(result.incomplete, 0);
  }
  assert.equal(requests, 0);
});

test("a failed relation request never exposes the partial shape as editable", async () => {
  const {partial} = sample({natural:"bare_rock"});
  const {base, incomplete} = await editingCover(partial, colors, async () => {
    throw Error("No connection");
  }, convert, () => {});
  assert.equal(base.size, 0);
  assert.equal(incomplete, 1);
});

test("OSM objects keep original members, tags and references for export", async () => {
  const {full} = sample({natural:"bare_rock",name:"Rock"});
  const original = structuredClone(full);
  const {base} = await editingCover(full, colors, null, convert, () => {});
  assert.deepEqual(base.get("relation/11").object, original.elements.at(-1));
  assert.deepEqual(full, original);
  const graph = {changes:full.elements.slice(-1), context:full.elements.slice(0,-1)};
  const {features} = editingCover.nativeCover(graph, colors, convert);
  assert.equal(features.get("relation/11").geometry.coordinates.length, 2);
  assert.deepEqual(full, original);
});

test("new cover rejects overlaps, containment and crossings but allows a hole", () => {
  const box = (a,b) => [[a,a],[a,b],[b,b],[b,a],[a,a]];
  const areas = [{id:"way/1",geometry:{type:"Polygon",coordinates:[box(1,9),box(3,7)]}}];
  for (const ring of [box(0,2),box(0,10),box(1.5,2),box(9,12)]) {
    assert.match(editingCover.checkNewRing(ring, areas), /way\/1/);
  }
  assert.equal(editingCover.checkNewRing(box(4,6), areas), undefined);
  assert.match(editingCover.checkNewRing([[0,0],[1,1],[0,1],[1,0],[0,0]],[]), /itself/);
});
