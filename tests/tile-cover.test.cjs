const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("tile ingestion keeps alpine cover, boulder outlines and ridge lines distinct", async () => {
  const {OsmSpatialStore} = await import("../scripts/tile_pipeline/osm_store.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tile-cover-"));
  const store = new OsmSpatialStore(":memory:");
  try {
    const geometry = [[11.55,46.36],[11.551,46.36],[11.551,46.361],[11.55,46.36]]
      .map(([lon,lat]) => ({lon,lat}));
    const file = path.join(dir, "terrain.json");
    const elements = ["ridge","stone","fell"].map((natural, i) => ({
      type:"way", id:i+1, tags:{natural}, nodes:[1,2,3,1], geometry,
    }));
    fs.writeFileSync(file, JSON.stringify({elements}));
    store.ingestOsmJsonFile(file);
    const box = [-2e7,-2e7,2e7,2e7];
    const {areas,lines,points} = store.queryMetatile(box, box);
    assert.deepEqual(lines.map(l => l.t), ["natural=ridge"]);
    assert.deepEqual(areas.map(a => a.t), ["natural=fell","natural=stone"]);
    assert.equal(areas[1].r[0].length, 6);
    assert.equal(points.length, 0);
  } finally {
    store.close();
    fs.rmSync(dir, {recursive:true,force:true});
  }
});
