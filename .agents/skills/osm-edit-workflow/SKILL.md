---
name: osm-edit-workflow
description: Prepare, modify, reconcile, split, and verify OpenStreetMap edits and OsmChange (.osc) files. Use for OpenbergMap JSON patches and review notes, manual coverage and terrain corrections, shared boundaries, multipolygons, near-node cleanup, upload recovery, and confirming published changesets.
---

# OSM edit workflow

Start at the user's current stage. For a status question, verify existing changesets first. For an existing OSC, preserve the original and work on a copy. For new work, prefer an editable JSON patch backed by versioned OSM objects, then export a deterministic OSC. Avoid rebuilding published edits from an old survey.

## Establish the baseline

1. Identify the selected project, extent, requested features, notes and constraints. Check the active file, its revision and any previous publication receipts. Do not assume the default file is current.
2. Distinguish untouched live OSM, unpublished edits, historical exports and changes already accepted by OSM. Keep public baselines independent of local overlays. Save an immutable source snapshot or enough provenance to retrieve the exact versions.
3. Fetch complete affected ways, nodes, multipolygon members, parent ways and relations, and relevant neighbors across the crop. Tile fragments and clipped displays cannot establish topology. Key objects by **type and ID**. A partial extract cannot prove a deletion safe.

## Choose the task

- **Map edits or review notes**. Read [Editing and JSON](references/editing.md). Trace manually when requested. Keep a small local diff and resolve notes only after checking their location in the saved result.
- **New cover, terrain, double borders, merges or close vertices**. Read [Geometry checks](references/geometry.md) before altering geometry. Protect original identities, tags and shared references. Keep distinct rings of each land-cover multipolygon disjoint, even at a single point.
- **Stones, small features and reused boundaries**. Follow [feature and parent checks](references/geometry.md#stones-and-reused-boundaries). Map the dominant cover at a maintainable level of detail. Inspect all parent roles before retagging or deleting a way. Check for contradictory classifications even when the rings are valid.
- **Large multipolygons and repairs**. Aim for at most 300 members per relation. Follow the [split and replay checks](references/geometry.md#split-and-verify-large-multipolygons) before merging areas or exporting land cover. Check final member counts in the OSC and ring contacts after replay. Hold back unresolved repairs.
- **Export, split, recover, or verify**. Read [OSC and publication](references/osc.md). It includes offline commands, limits, dependencies, ID mapping, conflict handling and evidence of completion.

Use the bundled Python 3.9+ scripts for local structural checks and comparison with downloaded changesets. They perform no uploads. Check geometry separately. A file that parses, a successful HTTP response, and an exact published match answer different questions.

## Deliver the requested result

In this repository keep project data, imagery, notes, OSC files and verification receipts local and ignored. Track the editor, tools and skill. Use the repository's `.agents/skills/osm-edit-workflow` directory as `SKILL` for the commands below.

Keep review files separate from upload candidates and from archived uploads. Give exact paths, counts by action, exceptions and verification scope. Distinguish new, fixed and inherited issues. When there are alternatives, clearly label the combined file and the numbered sequence as mutually exclusive. Tell the user which part is next only after establishing the preceding state.

Preparing files grants no permission to publish, commit, push or contact others. Before any requested public mutation, confirm the actual scope is authorized and check current source permissions and applicable OSM community requirements. Keep unresolved proposals local. Never blindly retry an uncertain upload.
