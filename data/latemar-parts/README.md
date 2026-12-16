# Latemar OSM review package

Read the [preflight report](../latemar-preflight.md) before using these files.
The [ZIP](../latemar-parts.zip) includes the JOSM review layer and a copy of
the resolver from `scripts/split_osc.py`.

This is a local proposal. Nothing has been uploaded. The 18 parts describe **one coordinated change**. The complete review layer is in `latemar-reconciled.osm` alongside this package. Open that file in JOSM to review the complete geometry, including unchanged reference nodes. Do not upload both the combined file and the parts.

## Contents

- `01-terrain.osc` has the original 24 terrain lines and 60 selected boulders. Skip this file if that earlier export has already been applied.
- `02-cover.osc` through `17-cover.osc` create areas and shared boundary geometry. All references to new objects resolve within each file. The areas overlap older cover until the final replacement. These files include 275 supporting ways whose parent relations come later. Do not use them as individual finished map edits.
- `pending/18-join.osc` is a **template**. It includes all modifications to existing land-cover objects. It depends on 44,708 distinct new node and way IDs from the preceding cover files. Sending the template directly will fail.
- `manifest.json` lists SHA-256 checksums, element counts, and approximate bounds of changed nodes in longitude/latitude order. All 107,629 changes occur exactly once. The largest part contains 9,497 objects.

## Mapping review

The original saved layer had 10,942 survey faces, one explicit retag and 24 terrain edits. The compiler split and joined cover on the original OSM boundaries. It kept existing way and relation IDs where possible, preserved holes, inserted junctions, merged small fragments and emitted no deletes. Forest uses landuse=forest. Grassland, bare rock, scree, scrub, water and shingle use their natural tags.

Review the proposed grassland on exposed rock, the survey seams, the full scrub-to-grassland change on [relation 17213371](https://www.openstreetmap.org/relation/17213371), and the large forest [relation 17293301](https://www.openstreetmap.org/relation/17293301). The explicit retag takes priority over paint in the same area. Review the scoped exceptions in `latemar-reconciled-review.geojson`. Of its 2,112 original footprints, 203 were applied only in part. Others include ambiguous alpine or bare-ground labels, unconfirmed stones, protected sites, tiny fragments and superseded paint. Small slivers below five square metres were merged with a longer adjacent edge within the same source area where possible. The original file is unchanged.

Geometry checks used a downloaded OSM extract. Recheck live versions, shared boundaries, roles, classification, source rights and attribution before any upload. Base data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). The survey used South Tyrol, Trentino and AGEA imagery, and relief from Mapterhorn. See the project's [source notes](http://127.0.0.1:8767/sources.html). OSM reuse permission for every source has not been verified. Discuss the plan and intermediate states with local mappers under the applicable [import guidelines](https://wiki.openstreetmap.org/wiki/Import/Guidelines) and [automated edit guidelines](https://wiki.openstreetmap.org/wiki/Automated_Edits_code_of_conduct).

## Resolving the last file

The bundled Python 3 script is offline. The command below assumes the extracted ZIP. In a Git checkout use `../../scripts/split_osc.py` from this directory instead. It cannot upload. OSM assigns permanent IDs when a changeset is uploaded. A suitable client must preserve the original negative placeholder IDs in each request and retain the complete XML [diffResult](https://wiki.openstreetmap.org/wiki/API_v0.6#Diff_upload:_POST_/api/0.6/changeset/#id/upload) from each cover request. An editor that renumbers objects or discards these responses cannot supply the mapping directly.

1. Keep the original parts intact. Any reviewed geometry changes require a fresh split. Plan for recovery from interrupted uploads before starting.
2. For actual accepted cover requests, save the raw results as `results/02-cover.xml` through `results/17-cover.xml`. The terrain response is independent.
3. From this directory run the command below. The script verifies checksums and the response IDs, refuses missing results, and creates a separate resolved file. It never overwrites an existing output.

```sh
python3 split_osc.py resolve . 18-resolved.osc
```

The resolved file still needs current OSM versions and an open changeset ID for a direct API upload. These are editor-format OSC files. The package has been tested with simulated diffResult replies, which are deliberately excluded. No actual permanent IDs exist yet.
