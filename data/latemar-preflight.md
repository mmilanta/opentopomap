# Latemar upload preflight · 16 December 2026

**Production writes 0 of 18.** No changeset opened. All steps below were read-only or local. No permanent IDs have been assigned.

I verified every part against its manifest and compared all 891 proposed modifications with current OSM objects in seven read-only requests. All 61 nodes, 696 ways and 134 relations matched the saved versions and source fields. This does not establish that every unchanged child object is current.

I applied each file to a local copy of the OSM extract, assigned simulated IDs and passed the simulated diffResult XML to the final resolver. The result matched the 107,629 objects in the combined file. Simulated results were confined to a temporary directory.

## Why this sequence is unsafe to publish

At the end of part 17, 5,711 of 7,585 newly created cover areas overlap at least one original area scheduled for modification by at least 1 m². The estimate uses local longitude and latitude scales. At that point 275 untagged ways still lack a parent. Part 18 needs 44,708 distinct permanent IDs from the preceding cover requests. Its success in a local replay cannot guarantee uninterrupted publication.

The large [forest relation](https://www.openstreetmap.org/relation/17293301) would grow from 232 to 1,127 members. The [scrub relation](https://www.openstreetmap.org/relation/17213371) would be changed to grassland on approximately 105 hectares. Both need individual review. A safer plan would start with a small, field-checked area and keep all its dependent changes together. Any revised plan needs a fresh split and replay.

The [OSM automated edits code](https://wiki.openstreetmap.org/wiki/Automated_Edits_code_of_conduct) calls for public discussion and a recorded decision. I could not verify one for this proposal. The [Italian AgEA source page](https://wiki.openstreetmap.org/wiki/IT%3AOrtofoto_AgEA) reports that the permission request is being prepared. This affects the terrain file too. See [OSMF licence compatibility](https://osmfoundation.org/wiki/Licence/Licence_Compatibility) and the [Italian community forum](https://community.openstreetmap.org/c/communities/it/60). No authenticated OSM upload client was configured in this workspace.

## Local replay

| File | Objects | Created | Modified | Untagged ways awaiting a parent after this step |
|---|---:|---:|---:|---:|
| 01-terrain.osc | 441 | 375 | 66 | 0 |
| 02-cover.osc | 5,605 | 5,605 | 0 | 39 |
| 03-cover.osc | 5,618 | 5,618 | 0 | 68 |
| 04-cover.osc | 5,675 | 5,675 | 0 | 88 |
| 05-cover.osc | 6,403 | 6,403 | 0 | 108 |
| 06-cover.osc | 6,236 | 6,236 | 0 | 122 |
| 07-cover.osc | 6,412 | 6,412 | 0 | 135 |
| 08-cover.osc | 6,221 | 6,221 | 0 | 140 |
| 09-cover.osc | 6,341 | 6,341 | 0 | 150 |
| 10-cover.osc | 6,804 | 6,804 | 0 | 160 |
| 11-cover.osc | 5,435 | 5,435 | 0 | 172 |
| 12-cover.osc | 5,408 | 5,408 | 0 | 191 |
| 13-cover.osc | 6,692 | 6,692 | 0 | 197 |
| 14-cover.osc | 6,367 | 6,367 | 0 | 216 |
| 15-cover.osc | 6,556 | 6,556 | 0 | 236 |
| 16-cover.osc | 5,034 | 5,034 | 0 | 262 |
| 17-cover.osc | 6,884 | 6,884 | 0 | 275 |
| pending/18-join.osc | 9,497 | 8,672 | 825 | 0 |
