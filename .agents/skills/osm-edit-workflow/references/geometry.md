# Geometry checks

## Review first

Reconstruct full rings from the versioned graph. Inspect the source geometry alongside original OSM and edited coverage. Distinguish two outlines for one shared way from two physical boundaries. Trace a screenshot to actual vertices, identify both parent features and examine the intervening strip. In the Latemar example only the bare-rock to bare-rock edge was redundant. The neighboring bare-rock to scree edge was correct.

Use a local metric projection for distances and areas. Use integer OSM precision for exact node and edge comparisons. Compare against the original topology before attributing defects. A visual gap can be legitimate unmapped cover. Do not fill it just to close a partition.

## Cover and terrain

- Keep existing OSM semantics, including land use versus natural vegetation. A similar color is insufficient to convert `natural=wood` to `landuse=forest`. Preserve names, sources, access, leaf details and unrelated tags where still valid. Check any semantic conflicts.
- For terrain, inspect high-resolution terrain elevation, contours, slope and relief illuminated from several directions together with imagery. Check DEM resolution, datum, artifacts, vegetation and source terms. Trace ridges along actual crests and cliffs at the upper break with the lower ground on the right in way direction. Verify against the [OSM cliff guidance](https://wiki.openstreetmap.org/wiki/Tag:natural%3Dcliff). Use review endpoints as constraints. Check paths, existing ridges, arêtes, gullies and rocks before creating duplicates. Steepness alone cannot establish a cliff.
- Preserve area rings by **node ID**, with the same closing node. Open member ways can form a valid multipolygon. Reassemble outer shells, disconnected islands and inner holes independently of way orientation. Verify each member's role and that every member edge belongs to exactly one intended ring for that relation.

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
