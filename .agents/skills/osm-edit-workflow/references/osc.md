# OSC and publication

## Local audit

Use Python 3.9+ and set `SKILL` to this skill's installed directory. These helpers are offline. Use the current [OSM capabilities](https://api.openstreetmap.org/api/0.6/capabilities.json) for the target server's way, relation and changeset limits. The numbers below are examples from Latemar.

```sh
python3 "$SKILL/scripts/check_osc.py" proposal.osc --base before.osm --max-multipolygon-members 300
python3 "$SKILL/scripts/check_osc.py" 01-merge.osc 02-unused-nodes.osc \
  --combined proposal.osc --limit 10000 --max-way-nodes 2000 --base before.osm
```

The first command checks the proposal. The second compares the ordered parts against the unsplit original using globally unique placeholder IDs. Each object must occur once across the sequence. The comparison preserves section action, conditional deletion flags, tag and member order and payloads, ignoring XML formatting. Output includes counts and SHA-256 hashes. Compare before any server ID substitution. A pending join that still refers to another file's placeholders will fail by design.

The checker reports the count and largest size of created and modified `type=multipolygon` relations in each file. Use `--max-multipolygon-members 300` for land-cover proposals, including ordered parts, to reject larger relations. Without the option, the size report is informational. Review affected parents absent from the XML separately. Always [check ring contacts and coverage after replay](geometry.md#split-and-verify-large-multipolygons).

With `--base`, inspect `stone_outer_review` for every part. The checker flags closed `natural=stone` ways listed directly as `outer` in forest, wood or scrub multipolygons. It compares all supplied memberships before and after each part, including unchanged parents. The statuses `added`, `removed` and `retained` describe membership matches. Review the [actual geometry](geometry.md#stones-and-reused-boundaries) before drawing conclusions. A split can change relation IDs while retaining a conflict. The check cannot detect separate coincident ways, multi-way rings, implicit roles or missing parents. Without a base the field is `null`.

`--base` expects positive-ID, versioned, pre-edit OSM XML with all affected references and parents. Omit it for a structural check only. The helper checks versions and known references. Check extract completeness, resulting topology, classification, source rights and live state independently. It rejects unconditional node deletion by default. Do not relax this just to pass the check.

## Write, split and replay

- Use `osmChange` 0.6. In this workflow creations have unique negative IDs and version zero. Existing changes use positive IDs and the actual pre-edit version. Serialize full tags, ordered way nodes, and typed ordered relation members with roles. Write referenced creations before dependents. A local proposal normally receives a changeset ID from the uploading client.
- Remove references before deleting objects. Delete relations before ways and ways before nodes. Check upstream uses for each deletion. Use [conditional deletion](https://wiki.openstreetmap.org/wiki/OsmChange) for unused node cleanup and verify client support. A skipped conditional delete needs investigation, not a forced retry. Fail on required deletions still in use.
- Count operations across all action sections. Keep connected edits with their dependencies wherever possible. If a group cannot fit, redesign or document a staged plan with valid intermediate states. Never slice XML by bytes or split way nodes arbitrarily. A separate final cleanup can contain positive-ID unused nodes after the structural edits. Temporary negative IDs are local to one request.
- Prove the ordered sequence yields the combined state, including every intermediate graph. Inspect duplicate paths, changed external parents, temporary overlaps and orphan objects. Keep snapshots, file hashes, ordered names, dependencies, counts, deferred items, before/after review geometry and receipts. Avoid placing pending templates among ready files. Keep archived uploads separate from new work.
- For OpenbergMap's historical **create/modify only** seed-and-join format, inspect `scripts/split_osc.py`. The command `python3 scripts/split_osc.py split SOURCE.osc SEED.osc FRESH_FOLDER` checks the seed and writes a pending join. The planner may stage untagged ways and temporary overlaps. Treat this as a plan requiring review of intermediate states. It cannot process deletions. Preserve exact original `diffResult` XML under `FRESH_FOLDER/results/PART_STEM.xml`. With verified receipts, `python3 scripts/split_osc.py resolve FRESH_FOLDER NEW_JOIN.osc` rewrites external placeholders. Recheck hashes and dependencies before using the result.

## Verification and recovery

1. For a status request, read the relevant public changeset history and compare changeset IDs, owner, time, affected area, counts and open/closed status. Download the public changeset XML via `GET /api/0.6/changeset/ID/download`. Do not infer success from rendered tiles, a reloaded tab, counts alone or an empty changeset.
2. Compare each exact submitted file with its download. Substitute permanent IDs using typed mappings and compare action, version increment, visibility, coordinates, tags, node order, member types, references and roles. Deletions use identity, action, visibility and version because public tombstones can omit geometry.

```sh
python3 "$SKILL/scripts/verify_published.py" part.osc downloaded.osc --changeset "$ID"
```

Add `--result receipt.xml` to supply the original `diffResult`. Without it the helper infers **only unique** matches in node, way, relation order. It expects one clean transaction per changeset with no repeated object versions. Nested forward dependencies, duplicate signatures, skipped deletes, partial results and unexpected extra objects require further reconciliation. Its JSON is a verification report, not an XML receipt. Do not guess an ID or assign by order. Check public metadata separately for closure. Preserve the original files and mappings. Verify shared boundaries, orphans and affected parents again on the published graph if the task includes geometry QA.

3. If status is uncertain, stop dependent work. Query public history first, reconcile confirmed changes, and rebuild only the outstanding delta against fresh versions. Never re-upload successful creations. For conflicts, compare the earlier base, local intent and live features. Resolve the conflict without overwriting newer work. For HTTP 429 honor server guidance, including Retry-After if present. Avoid blind retries, account switching and splitting to evade a rate limit. Size errors and rate limits are separate problems.
4. Maintain separate states for planned, exported, submitted, matched and still unresolved. After verified publication use the accepted positive IDs and current versions as the next baseline. Archive the old patch and receipts, retain open notes and unrelated pending work, and avoid applying historical creations a second time.

## Publication boundary

When a mapper reports a problem, check the cited versions and parent roles against the current graph. Distinguish geometric defects, incorrect tags and maintenance concerns. For a reply, explain which steps used scripts or AI, what was manually reviewed and how the upload was initiated. State exactly which fixes were verified and which warnings remain. A scoped repair that introduced no new errors can still leave inherited issues. Coordinate with anyone considering a revert before another upload.

Before a requested upload check the [API documentation](https://wiki.openstreetmap.org/wiki/API_v0.6), [automated edit code](https://wiki.openstreetmap.org/wiki/Automated_Edits_code_of_conduct), [import guidelines](https://wiki.openstreetmap.org/wiki/Import/Guidelines) and relevant local guidance for applicability. Confirm source rights, attribution, required discussion, accurate changeset descriptions, review and recovery arrangements. Never treat a local proposal or successful earlier upload as proof of permission. Recheck live versions and parents immediately before a public mutation. If the user only requested files or verification, deliver those locally and stop.
