# Geometry checks

## Review first

Reconstruct full rings from the versioned graph. Inspect the source geometry alongside original OSM and edited coverage. Distinguish two outlines for one shared way from two physical boundaries. Trace a screenshot to actual vertices, identify both parent features and examine the intervening strip. In the Latemar example only the bare-rock to bare-rock edge was redundant. The neighboring bare-rock to scree edge was correct.

Use a local metric projection for distances and areas. Use integer OSM precision for exact node and edge comparisons. Compare against the original topology before attributing defects. A visual gap can be legitimate unmapped cover. Do not fill it just to close a partition.

## Cover and terrain

- Keep existing OSM semantics, including land use versus natural vegetation. A similar color is insufficient to convert `natural=wood` to `landuse=forest`. Preserve names, sources, access, leaf details and unrelated tags where still valid. Check any semantic conflicts.
- For terrain, inspect high-resolution terrain elevation, contours, slope and relief illuminated from several directions together with imagery. Check DEM resolution, datum, artifacts, vegetation and source terms. Trace ridges along actual crests and cliffs at the upper break with the lower ground on the right in way direction. Verify against the [OSM cliff guidance](https://wiki.openstreetmap.org/wiki/Tag:natural%3Dcliff). Use review endpoints as constraints. Check paths, existing ridges, arêtes, gullies and rocks before creating duplicates. Steepness alone cannot establish a cliff.
- Preserve area rings by **node ID**, with the same closing node. Open member ways can form a valid multipolygon. Reassemble outer shells, disconnected islands and inner holes independently of way orientation. Verify each member's role and that every member edge belongs to exactly one intended ring for that relation.

## Stones and reused boundaries

Map the dominant, verifiable cover. Prefer a simple closed way when one outline describes the feature. Avoid cutting a hole for every small object, shadow or color variation. A visually continuous map does not require every square metre to belong to exactly one feature.

- Use [natural=stone](https://wiki.openstreetmap.org/wiki/Tag:natural%3Dstone) for a notable freestanding boulder. Use a node if its outline cannot be traced reliably, or an accurate outline when warranted and requested. Check for an existing point before drawing an area. Preserve its identity, tags and memberships where possible, and avoid representing one object twice.
- Scattered stones can coexist with [grassland](https://wiki.openstreetmap.org/wiki/Tag:natural%3Dgrassland). The [stones=yes proposal](https://wiki.openstreetmap.org/wiki/Proposal%3AStone%3D%2A) was withdrawn. Reserve [blockfield](https://wiki.openstreetmap.org/wiki/Tag:natural%3Dblockfield) for ground covered by large blocks. Use [fell](https://wiki.openstreetmap.org/wiki/Tag:natural%3Dfell) where above-tree-line vegetation supports it. Do not use it as a catch-all for uncertain cover.

### Before reusing or removing a way

1. Inspect the way, node uses, relation history and **every parent role**. An untagged closed way can define an entire vegetated island. Matching coordinates alone do not justify adding a tag. Rebuild each parent and compare its components and holes to the feature footprint.
2. A stone that exactly doubles as a forest or scrub outer needs review. An inner excludes that footprint, so it has a different meaning. Sharing only part of an edge can be intentional. Check geometry even when different IDs or several ways describe the same ring. Repeat after any split, merge or retag.
3. If retaining a stone, remove only confirmed incorrect memberships and preserve unrelated boundaries. If removing one, determine which cover belongs underneath. Remove the corresponding inner only when the whole hole should be filled. For a stone on the edge of a larger hole, follow the surviving boundary and preserve the rest of the hole. Check for remaining uses before deleting the way and conditionally remove only unused, untagged nodes.
4. Replay the exported XML. Verify the intended classification at each selected footprint, unchanged cover outside them, and no new gaps, overlaps, contacts or orphan objects. Compare each cover class separately. A forest-to-grassland change can leave the combined footprint identical. A purely structural split can preserve an existing classification mistake.

## Avoid touching rings in land cover

For this workflow, separate rings within one land-cover relation must never touch. Check inner–inner, inner–outer and outer–outer pairs. A geometry library can report a valid polygon despite point contacts. Test the boundaries explicitly, using both node IDs and projected segments to detect coincident positions with different IDs. Record the relation, roles, member ways and location of each problem. Distinguish touches from crossings and shared segments.

Apply this check to the source, proposed geometry and reloaded OSC, including parent relations affected through member edits. Joining consecutive member ways into one ring is expected. Adjacent features in separate relations may share nodes or a common boundary way. Preserve those joins.

Do not fill a hole or invent a narrow gap to silence a warning. Skip a same-tag merge or node collapse if it would recreate a touching ring. If no sound repair is available, keep the affected change out of the upload and report it.

## Split and verify large multipolygons

OSM [recommends about 300 members or fewer](https://wiki.openstreetmap.org/wiki/Relation#Size) for maintainability. Treat this as a design target separate from the server's technical limits. Count every member entry, including every way used to assemble a ring. Splitting an OSC into smaller files leaves relation sizes unchanged.

1. Inspect the current full relation, its history and its parents. Check the parent relations of every way you plan to split. Record the original boundary edges, holes, connected components, member counts and contacts. Compare reported errors with this snapshot before choosing a repair.
2. Separate disconnected patches first. For continuous areas, review possible divisions along mapped boundaries or narrow connections between clearings. Prefer existing vertices. Use one shared way for each new division, referenced as an outer by both neighbors. Keep the original relation ID on the section that best preserves its identity. Review which tags apply to each section.
3. Preserve tagged features and outside memberships. When splitting a private untagged way, retain its ID on a substantial original section. Check for duplicate paths and orphan ways. Recount after adding all shared ways and split arcs. Leave room for future edits and skip merges that undo the repair.
4. Run the [OSC size check](osc.md#local-audit) and replay the actual XML. For each relation, verify degree two at each boundary node, simple closed rings, role agreement, no repeated edges and no contacts between distinct rings. Confirm each new internal edge occurs exactly twice in different sections and each original boundary edge survives once across the split.
5. For a structural repair, require an empty symmetric difference between the original area and the union of the sections. Check separately for overlapping interiors, lost holes and changes to neighboring features. Review a map of the divisions and inspect each original contact. Report the largest final relation, remaining contacts and any exceptions. Refresh the source before upload, especially if another mapper is considering a revert.

## Merge same-tag areas

1. Define eligible features from the requested scope and receipts. Distinguish created features, modified originals and neighbors only used for context. Compare all tags, ignoring only structural `type=multipolygon` when comparing a simple area to a relation. Respect separately meaningful identities even with equal tags.
2. Index undirected consecutive node pairs by owners. Require a positive-length common edge. Exclude point contacts. Investigate coincident coordinates with distinct IDs, unmatched segmentation, gaps, overlaps and three-way ownership before union.
3. Group connected eligible pieces. Preserve historical IDs. When authorized, absorb new parts into a reshaped original. If several originals compete, preserve each and use a reviewed allocation such as the longest shared boundary for the new piece. Leave unresolved tagged islands intact. Record exceptions.
4. Dissolve internal edges and preserve every exterior vertex and hole. Reuse shared ways and IDs wherever possible. Keep unrelated tags and outside memberships intact. Restrict edits to private runs of the affected geometry. Reuse identical resulting paths, recognizing reversal and cyclic rotation of closed rings. Split overly long rings into legal member ways. Avoid untagged orphans.
5. Compare the output with the exact union before any simplification. Confirm no area change, missing islands, newly overlapping interiors, broken rings, changed external features or surviving redundant tags. Re-run the adjacency index, including the project perimeter. Report residual seams and why they remain.

## Near-node pass

Run separately after exact unions. Measure in metres, inspect the distance distribution and select a conservative tolerance appropriate to the evidence. Latemar used 0.20 m as a candidate radius. It is not a global snapping rule.

Prefer collapsing a short existing edge to a retained coordinate. Protect older, tagged, unconnected, crossing, external, or junction nodes. Prefer dropping only a new untagged degree-two vertex when all uses are known and eligible. Avoid transitive chains beyond tolerance. Apply the same substitution to all affected ways, remove consecutive repeats, and preserve endpoints and closure. Reject a collapse that degenerates a way, merges separate structures, introduces a crossing or overlap, loses a hole, changes components, or exceeds the reviewed displacement or area budget. Measure symmetric difference per feature as well as total area drift. Recheck for duplicate ways after collapsing.

## Independent validation

Reload the serialized OSC onto a fresh copy of the baseline. Test changed primitives, affected parents and neighboring features. Check ring assembly with roles, valid polygons, simple ways where appropriate, node limits, exact edge sharing, surviving references, and unused members. Compare coverage errors before and after within a single mutually exclusive layer. Report inherited overlaps separately. A valid union alone cannot prove the XML is correct. Produce a review overlay for removed edges, collapsed vertices and unresolved cases when useful.
