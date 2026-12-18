# Manual review and editable patches

## Start with the map

Load current OSM across the entire viewport and apply the selected patch by typed ID. The OSM view stays independent of project boundaries. The local view overlays creations and replacements. The difference view includes old and new footprints, removed areas, and tag-only changes. Compare at multiple zoom levels with fills and outlines independently visible. Check whether a suspicious line comes from clipping, an editor highlight, stale tiles, overlapping layers or actual way geometry.

Use permitted, dated orthophotos at a useful scale. Check alignment against reliable landmarks and compare dates or seasons in shadow, snow and avalanche terrain. Record provider, coverage, date, attribution, alignment uncertainty and evidence of OSM reuse permission. Access alone doesn't establish permission.

For manual tracing, inspect every requested sector and its joins. Use a coverage index or review grid to track omissions. Avoid pixel classification and automated interpolation of missing cover. Use computation to check geometry. Distinguish forest canopy from low scrub using crowns, shadows and continuity. Separate coherent bedrock from loose scree and individual boulders. Preserve real gaps and mixed areas. Leave ambiguous claims for review. For elevation-assisted lines see [geometry.md](geometry.md).

## Review a group of small features

Show an overview with landmarks and selectable locations alongside matched close-ups of the imagery, current OSM and replayed proposal. Allow the reviewer to hide outlines and inspect each cover layer. Show typed IDs, area, parent tags and roles. Distinguish the full inventory from a filtered list of suspected errors. Area can help sort the review queue. It cannot establish that a feature should be removed.

Record decisions by typed ID and version against the reviewed snapshot. Keep unreviewed features distinct from accepted ones. If a location name covers several clusters, establish which group the user means before deleting anything. Freeze the selected IDs and verify them against the final OSC. At Mayrl Alm, only 38 of 179 nearby stone ways were selected. The separate Labyrinth case was outside scope.

## OpenbergMap project adapter

Use these paths from the project root **only when present**. Inspect current implementations before relying on the contract. Elsewhere follow the host editor's schema or keep versioned before/after primitives and explicit actions in a separate working JSON document.

- Run `python3 scripts/latemar_notes.py serve` and use `http://127.0.0.1:8767/?file=NAME.json#changes` with a URL-encoded basename. Reuse a running server if available. Check `/api/files` and read `/api/edits?file=NAME.json`. Map files live directly under `data/`. Verify the file selector and saved revision after reload.
- Start new work with `map_store.create_map(name)` or the file picker. The `openberg-map/v1` document contains `edits`, `notes`, `reviews` and optionally `osm.changes` and `osm.context`. Store affected reference objects only. Unknown top-level fields may be discarded by the encoder. Keep source and publication metadata in a companion manifest.
- `at` is [latitude, longitude]. GeoJSON positions are [longitude, latitude]. Use WGS84, seven decimal places for OSM coordinates. Note IDs, versions, review state and edit links persist independently of exports. Inspect notes with `python3 scripts/latemar_notes.py list --file NAME.json`. Respect explicit exclusions. Resolve verified notes via `python3 scripts/latemar_notes.py resolve NOTE_ID --file NAME.json --edit EDIT_ID` when those edit IDs are present. Keep a separate crosswalk when compilation replaces IDs.
- For native edits call `map_store.apply` with `native=True`, `edits` and `sources` keyed by typed ID, inside `map_store.update` with the previously read revision. Supply complete versioned original primitives and the actual editor shape fingerprint. Use the existing UI or inspect `valid_edit` and `tests/test_osm_change.py` for the payload. On conflict reload and reapply intent. Never discard concurrent notes.
- `osm_change.stage` materializes `edit.objects`. The serializer uses `osm.changes` plus per-edit overrides by typed ID. `osm.context` supplies unchanged dependencies for review. A local `remove` hides cover and carries no server deletion. A drawn `add` supports a simple single ring. It allocates fresh nodes, so shared boundaries and holes need explicit topology work. Compare saved primitives to intended geometry after changing an existing drawing.
- Keep the saved graph authoritative. For complex edits, build complete changed primitives with shared node references, store them in `osm.changes`, and include required unchanged context. Validate the graph and check for stale per-edit overrides. This format's normal serializer supports create and modify only. Stage real deletions with explicit intent and versions in a separate action ledger and use a deletion-aware exporter. Never encode a deletion as a missing feature or a tagless way.

### Export already staged records

From the repository root, set `PATCH` and `OUT` to a selected input path and a fresh output path. Inspect `osm_change.changes(data)` against the requested edits before export. Check every unstaged edit, including terrain that may already be represented by a compiled graph. For the editor endpoint send the quoted revision in `If-Match` to `/api/changes.osc?file=NAME.json`.

```sh
PYTHONPATH=scripts python3 - "$PATCH" "$OUT" <<'PY'
from pathlib import Path
import sys
import map_store, osm_change

source, target = map(Path, sys.argv[1:])
data, rev = map_store.read(source)
for edit in data["edits"]:
    if not edit.get("objects") and edit["op"] != "remove":
        if edit["op"] != "terrain" or not data.get("osm", {}).get("changes"):
            raise SystemExit("Review unstaged edit " + edit["id"])
    if edit["op"] in ("remove", "terrain"):
        print("Check export scope", edit["op"], edit["id"])
payload = osm_change.serialize(data)
if map_store.revision(source.read_bytes()) != rev:
    raise SystemExit("Source changed, reload")
with target.open("xb") as stream:
    stream.write(payload)
print(rev, len(osm_change.changes(data)), target)
PY
```

Audit the result with [osc.md](osc.md). Confirm notes, reviews and unchanged context were excluded.

### Legacy survey conversion

`paint`, unstaged retags and terrain sketches may be intent only. For an **unpublished** compatible Latemar survey, inspect `scripts/reconcile_cover.py`. It needs Shapely 2.1+, a complete versioned XML extract, a distinct output stem, and a matching seed and manifest if the input includes terrain or other precompiled features.

```sh
python3 scripts/reconcile_cover.py "$BASE_OSM" --source "$PATCH" --seed "$SEED_OSC" --out "$NEW_STEM"
```

Omit the seed for supported cover-only inputs. Check the seed's source hash and included edit IDs. Review the generated JSON, OSC, review OSM and deferred GeoJSON individually. The compiler contains Latemar-specific area approximations, sliver handling and a historic snap. Audit them before adapting elsewhere. Its grouping by original ownership can leave adjacent same-tag fragments. Perform the seam checks before publication. For previously uploaded work, start instead from current positive IDs and versions.
