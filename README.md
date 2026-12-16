# OpenbergMap

OpenStreetMap topographic mapping and land-cover review. The topographic study area is
the southern tip of the Rosengarten / Catinaccio. The land-cover editor works worldwide.

## World land-cover editor

Run `python3 scripts/latemar_notes.py serve` and open [the world map](http://127.0.0.1:8767/).
Use **Editing file** in the sidebar to choose a map from `data/`. The default
is [data/edits.json](data/edits.json). **+ New** creates an empty map without
overwriting an existing file. **Copy link** copies a local URL such as
`http://127.0.0.1:8767/?file=edits.json`. It opens that file on the same server.
Each tab has its own selection. Changing files keeps the view and background.
**Reload** checks the folder and reads the selected file again after external edits.
An outdated tab cannot overwrite a newer revision.

Each map contains edits, reviews and note text. Git tracks the original survey
and the reconciled Latemar map. Newly created maps stay local by default.
Download them to share them. Nothing is uploaded to OpenStreetMap.

- **OSM** shows the worldwide [Shortbread preview](https://shortbread-tiles.org/schema/1.0/)
  from zoom 9. **Load OSM here** at zoom 16 or closer fetches editable polygons from
  the [OSM API](https://operations.osmfoundation.org/policies/api/), including up to
  twelve incomplete multipolygon relations. A large way with no vertices in the
  viewport can be missing from the API response. Try loading near its boundary.
- **Local** draws the file's area corrections on top of OSM. Explicit edits to
  individual objects take priority. Select a loaded polygon to change or remove
  cover, or use **Draw area** to draw a new polygon.
- **Differences** shows the stored changes. Area corrections compare with the OSM
  objects present when the outlines were compiled. The preview is generalised and
  has no stable IDs. Loading full objects checks their tags and available versions.
  Purple marks conflicts. Review the current source before reapplying a change.
- Right-click to add a note. **Show open notes** controls the markers separately
  from the overlay. Resolved entries remain in the list and can be reopened.
- **Download** saves the complete file. **Import v1** merges manual edits from
  older `openberg-cover/v1` patches. The first visit also imports old local edits,
  notes and matching review decisions from that browser origin without deleting
  the backup. The server file takes precedence for duplicate IDs.

Search by name or enter `latitude, longitude`. **Auto** uses Esri World Imagery,
adding [AGEA 2023](https://geoportale.agea.gov.it/) around Latemar from zoom 12.
Use the imagery picker to choose the AGEA mosaic, Esri, OpenStreetMap, custom
HTTPS XYZ tiles or no background. Imagery stays fixed when switching overlays.
Use imagery you have permission to trace. See [source credits](latemar/sources.html).

### Editing OSM objects

Open a map file in the sidebar and select **Load OSM here** at zoom 16 or
closer. Retagging a way saves the way's ordered node references, version and
tags. Retagging a multipolygon saves its original member IDs and roles. The
saved object's geometry and unrelated tags stay intact. **Undo** restores the
previous state. **Remove local cover** is a display mask and does not delete
an OSM object. An unresolved mask on an already staged area blocks export.

**Draw area** checks for a complete loaded layer and creates a closed way
with negative IDs on unmapped ground. It rejects crossings, self-intersections,
touching boundaries and containment in other loaded cover. The API can omit
areas with no nodes in view, so inspect the surroundings. To change existing
cover, select the area instead of drawing over it.

**Download OSC** serializes the staged objects for the selected file. The
status shows how many objects will be exported and how many legacy or
display-only edits are excluded. The server checks the file revision.
Reload OSM and verify sources before uploading. Nothing is sent to OSM.
Use [Differences](http://127.0.0.1:8767/?file=latemar-reconciled.json#changes)
for the locally generated Latemar review file. It shows changed OSM objects,
including unchanged portions of modified multipolygons. The original
`edits.json` retains the detailed survey, including unresolved classes.

The optional `osm.changes` list holds reconciled primitives. `osm.context`
holds just the unchanged dependencies required to display those primitives.
Individual edits store their ready-to-export primitives in `objects`. These
override the matching primitive in the original diff until undone. Older
survey paint, local masks and v1 imports are still readable.

### Latemar OSC review files

The [combined OSC](data/latemar-reconciled.osc) and [18 parts](data/latemar-parts/)
represent the same 107,629 changes. [Download the ZIP](data/latemar-parts.zip)
for the parts, the JOSM review layer, the resolver and the review notes.
The smaller [latemar.osc](data/latemar.osc) contains just the terrain and
selected stones already included in part 1.

**Review only.** The [local replay](data/latemar-preflight.md) found 5,711
overlapping areas and 275 untagged ways awaiting parent relations after
part 17. Part 18 is a template that needs the permanent IDs assigned to
earlier parts. Source permissions and community review remain outstanding.

The one-time Latemar conversion needs a complete node-first OSM XML extract,
Shapely 2.1+, and the previously checked terrain/stone OSC and manifest.
Keep the source, outputs and subsequent
edits in separate files. The split package is a snapshot and needs regenerating
after edits. Its last part needs the permanent IDs assigned to earlier parts.

```sh
python3 scripts/reconcile_cover.py /path/to/complete.osm --seed data/latemar.osc --out data/rebuilt
python3 scripts/split_osc.py split data/rebuilt.osc data/latemar.osc data/rebuilt-parts
python3 scripts/split_osc.py resolve data/rebuilt-parts data/last-resolved.osc
```

The final command requires the cover files' XML diffResult responses saved
in `data/rebuilt-parts/results/` with the same file stems. Splitting preserves
dependencies and keeps existing land-cover modifications in the last request.
Earlier parts can temporarily overlap existing areas and contain ways awaiting
their parent relations. Review the whole change together before any upload.

### Terrain review

Open the [Latemar crest comparison](http://127.0.0.1:8767/#crest) or select
**Latemar crest** to see the relief with land cover hidden. Switch overlays
without changing the background. Click a feature to inspect it or leave a note.
Cliff ticks point downhill, ridges and arêtes are dashed, triangles mark peaks
and paired triangles mark saddles. Point heights are OSM values. The
[Mapterhorn](https://mapterhorn.com/attribution/) background is shaded in
the browser. Its resolution varies by region. The local lines were drawn by
hand using the relief, elevation cross sections and AGEA 2023 imagery.

At zoom 13 or closer **Load terrain here** requests a view from
[Overpass](https://overpass-api.de/). **Load OSM here** also imports the
terrain in the returned OSM extract. Both services may omit ways with no
nodes in view. For a reusable local reference, run
`python3 scripts/cache_landforms.py path/to/extract.osm` with a node-first XML
extract containing complete ways and reload. This replaces the ignored
`latemar/cache/landforms.json` cache. Without the cache the first view of a
revised line at zoom 13 or higher requests terrain automatically. Use the
load buttons when moving elsewhere or refreshing an old extract.

### File format

`openberg-map/v1` has three collections. Each geometry is GeoJSON in longitude,
latitude order. The `at` locator is in latitude, longitude order.

- `edits` contains only changes. A `paint` record replaces cover inside a polygon
  with its `after` class. Its `before` array holds [object ID, tag, optional version]
  references or is empty for previously unmapped ground. These polygons have
  disjoint interiors. Matching cover is inherited from OSM. A `trace` ID links
  an original survey face to its review queue.
- In the same array, `add` stores a new polygon. `modify` and `remove` store an
  OSM ID, version, geometry fingerprint, original and proposed tags and a locator.
  The map fetches these objects as their locators come into view. Changes to the
  source suspend the edit until review. Removing cover leaves the OSM object intact.
- A `terrain` edit stores a hand-drawn LineString, kind, reason and locator.
  A new line has a `terrain/` ID. A replacement has an OSM way ID, version and
  geometry fingerprint. Unverified replacements wait for their source. Pink
  dashes show the original in Differences and purple flags changed OSM sources.
- `notes` keeps an ID, point, text, resolution status, version and timestamp.
  `resolved_by` optionally links to the edits that addressed a note.
  `reviews` holds original survey decisions and their comments. A correction
  regenerates just the affected area records, including on undo.

The world view uses Leaflet, osmtogeojson and the vector tile decoder in
`latemar/vendor/`. Preview tiles come from the [OSM vector tile service](https://operations.osmfoundation.org/policies/vector/).
Place names are sent to [Nominatim](https://operations.osmfoundation.org/policies/nominatim/)
on submission. Map tiles are requested from the selected provider.

### Updating the hand traces

[Additional outlines](latemar/adjacent-traces.txt) were drawn by eye using AGEA
2023, South Tyrol 2023 and Trentino 2015 aerial imagery. Each line gives a cover
type followed by x,y vertices on a 1538 × 1620 grid spanning 11.50–11.64° E and
46.333–46.435° N, starting in the northwest. Earlier traces win at overlaps.
A leading `+` fills only gaps, extending across matching cover in the authoring
preview. The compiler protects the original survey and unrelated OSM classes.

Use GDAL with Python bindings, NumPy, Shapely 2.1+ and an extract covering the grid.
The first command creates an intermediate comparison. The second replaces only
the `outline/` edits. Keep the original survey review files for the separate
review tool. The world map reads the resulting patch directly.

```sh
python3 scripts/extend_latemar.py extract.osm.pbf
python3 scripts/survey_patch.py --outlines
```

## Latemar imagery comparison

Select **Review Latemar** in the Latemar area of the sidebar or open [the survey](latemar/index.html#survey) directly.
This view keeps the original imagery, OSM snapshot and traces for South Tyrol.
On the local server it shares point notes and review decisions with the world map.
**Background imagery** offers aerial, infrared
and satellite images. **Open aligned image…** loads a local JPEG, PNG or WebP for this session.
The image must already match the full map extent and projection below. It stays in the browser.

The **Land cover** switch keeps the current view and imagery. Each overlay remembers its
own filters during the session.

- **OSM** shows the bundled OpenStreetMap land-cover extract.
- **Local** shows the refined polygons including saved review corrections.
- **Differences** highlights different cover in orange, gaps in the OSM extract in turquoise
  and conflicting OSM classes in purple. Matching areas stay transparent. Click a highlight
  to compare the tags, open the OSM object or review the local polygon. On returning to
  Explore, the comparison reflects saved review decisions.

Differences compares broad classes. It groups forest and wood together, groups grass,
meadow and grassland together, and ignores leaf type. It compares boundaries by splitting
areas wherever either layer changes. Local cover spans the full footprint. Gaps refer
only to the selected OSM land-cover tags. The comparison does not identify OSM deletions.

Use **Zoom to…** to inspect a detail. **Hold to compare** temporarily hides the polygons without
changing your class filters. Set fill opacity to zero for outlines alone. Click or tap a polygon
to see its cover type, tag and source. Press Escape or use the close button to dismiss the label.
**Download GeoJSON** exports the whole selected layer in WGS 84 longitude and latitude.
The differences export includes the local polygon ID and tag and all matching OSM IDs and tags.

### Leaving notes for map corrections

Run `python3 scripts/latemar_notes.py serve` and open [the local survey](http://127.0.0.1:8767/#survey).
Right-click a location, describe the change and choose **Save note**. On touch screens,
choose **Notes → Place a note**, then tap the map. Click a red dot to edit or resolve it.
The **Notes** menu lists open and resolved items. Select a note there to zoom to it or reopen it.

The server writes the selected editing file. Pass `--file NAME.json` to the commands below to select another file in `data/`. Run
`python3 scripts/latemar_notes.py list` to see open notes with geographic coordinates. After correcting the source and rebuilding the coverage, run
`python3 scripts/latemar_notes.py resolve NOTE_ID`. Reload the map to see the revised layer.
Resolution only changes the note status. Notes stay at their coordinates across rebuilds.

Opening the HTML directly saves point notes in the browser instead. Use
**Notes → Download notes as GeoJSON** to share them. After a coverage fix, record the
exported note ID and version in `resolvedNotes` in `latemar/feedback.js`. Reloading the
offline map resolves that version only. Later edits and reopened notes stay open.
Point notes are separate from polygon reviews.

### Reviewing polygons

Choose **Review** to resume the last queue, or select a refined polygon and choose **Review this
polygon**. A new session opens on **Stones**. The queue menu also offers all polygons, priority
areas, individual original cover types, flagged boundaries and previously reviewed polygons.

1. Compare the highlighted shape with the aerial image by holding **Space** or **Hold to compare**.
   Use **Outline only** to see texture through the polygon. **Fit polygon** recentres it after panning.
2. Approve with **A**, or select a different land cover and save the correction. **F** flags a
   boundary for later redrawing. Both actions save the selected class and any note, then advance.
   **S** skips without a decision. The arrows revisit other polygons. **Undo** reverses the last
   decision in this session.
3. The server writes decisions to the selected map file. When opened directly from disk,
   the review tool uses browser storage. Drafts are temporary.
   Export before changing browsers, rebuilding the layer or clearing storage. The top download
   includes the full layer. **Download queue as GeoJSON** includes only the current queue.
   Class queues retain their original members after corrections. Saved features include
   `original_tag`, the current `tag`, `review_status` and `review_note`. Flags keep `review` true.
   The browser leaves the source files and polygon geometry unchanged.

### Imagery and coverage

The default [South Tyrol 2023 orthophoto](https://www.dati.gov.it/node/view-dataset/dataset?id=efd9ce5b-f265-4fc1-8f0b-fbb036cf772a)
comes from the province's 20 cm aerial survey. The local 7960 × 7731 image is reprojected and cropped
at roughly 1 m per ground pixel under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Use **Zoom to… → Latemar Labyrinth** or **Above Absam–Maierl** to inspect the boulder fields.
At close zoom, the same survey provides roughly 20 cm per pixel. The original 17 close-ups
are stored together in `stone-details.webp` in the order of `detailCentres` in `map.js`,
with five 800 × 800 images per row. The map loads larger tiles from `details/` as they come
into view. Their filenames give the top-left x and y in base orthophoto pixels.

The 688 `cover=stone` candidates include hand traces and outlines extracted from the close-ups.
The scan used local brightness, colour, adjacent shadows and shape to identify individual
rock faces, separating touching faces at narrow points. All candidates remain flagged for review.
Small stones, deep shade and blocks embedded in scree are particularly ambiguous.

The alternate image is the EOxCloudless 2025 Sentinel-2 mosaic at roughly 10 m, under
[CC BY-NC-SA 4.0](https://cloudless.eox.at/license-non-commercial).

All three images span `[1283179.7703740646, 5836615.465848792, 1294311.7194533919, 5847427.445904016]`
in EPSG:3857 (west, south, east, north at the outer pixel edges). The view and polygon export are clipped
to [the provincial boundary](https://geonetwork1.civis.bz.it/geonetwork/srv/api/records/p_bz%3AAdministrativeUnits).

To refresh the OpenStreetMap reference, run `python3 scripts/build_latemar.py extract.osm.pbf`
with GDAL Python bindings installed. Use an OSM XML or PBF extract that includes the Latemar
bounds and full multipolygon member ways. The polygons are a comparison reference for the imagery
and can overlap or leave areas unmapped.

The refined layer combines visual interpretation with image and terrain measurements. The editable
[`cover-mask.png`](latemar/cover-mask.png) is an indexed land-cover grid aligned to the aerial image
at about 1.93 m per cell. Its outlines use brightness, texture, near-infrared vegetation contrast,
canopy height, slope and visual guides across the shadowed cliffs. The scrub revision uses
groups of dark crown shadows and local image contrast alongside height and slope. This retains
forest above 2,090 m where stands are visible and allows for clearings where the older surface
measurements still show tall trees. No model was trained. Additional
sources are South Tyrol's [2023 infrared imagery](https://data.civis.bz.it/dataset/ortofoto-2023-cir),
[terrain](https://data.civis.bz.it/dataset/modello-digitale-del-terreno-dtm-25m) and
[surface heights](https://data.civis.bz.it/dataset/modello-digitale-della-superficie-dsm-25m),
and [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL).

For broad edits, preserve the PNG palette indices (see `COVERS` in the script). For precise edits,
add polygons to [`traces.txt`](latemar/traces.txt) using full-resolution x,y pixels from the top left.
The script simplifies shared boundaries together, applies manual edits, clips to the study boundary
and checks the resulting coverage. Both layers and their exports focus on land cover. The refined
layer generalizes the surrounding cover across roads, parking and buildings to keep it continuous.
Use the aerial image to see individual structures and roads.

**Outline areas needing review** highlights pending scrub, mixed alpine cover, stones and other flagged features.
This flag is included in the GeoJSON. Other limits include tree shadows, seasonal water levels,
rock versus scree in shade and differences between the survey dates. Geometry checks do not verify labels.

To regenerate the polygon layer from these sources, use NumPy, Pillow and Shapely 2.1 or later
with GEOS 3.12 or later.

```sh
python3 scripts/trace_latemar.py
```

Both layer builders refresh `latemar/comparison.js` when the two inputs and the Python
geometry dependencies are available. To rebuild only the boundary intersections, run
`python3 scripts/build_latemar_diff.py`. The map disables Differences if the stored vertex
order no longer matches the source geometry.

## Data

```sh
scripts/fetch_osm.sh                  # Overpass download -> data/rosengarten_south.osm.json (gitignored)
python3 scripts/extract_surfaces.py   # tags found + sample outlines -> debug/surfaces.js
python3 scripts/build_map_data.py     # areas/lines/labels for the map -> map/data.js
```

## Map

Open `map/index.html`: drag to pan, scroll / pinch / double-click to zoom. The view is kept in the URL hash.
It uses the same styles (`lib/styles.js`) as the debugger.

Contours are labelled every 100 m. The intermediate 20 m lines appear in bare rock at all
zoom levels, and across the rest of the map when zoomed in. Use the **Contours** checkbox to
hide the layer. The map loads its contour data locally.

Within bare rock, the contours are painted as wavy gray lines with small breaks and variable
width. The 100 m index contours are thicker. Stylized fractures cross the contour pattern.
Cliffs use the same ink as the 100 m rock contours, with continuous strokes and short bends
that point uphill. Bare rock and scree share a base color.
In scree, some of the dots form short trails that run downhill across the elevation contours.
The terrain relief is lit from the north.

To regenerate `map/contours.js` and `map/hillshade.js`, run `python3 scripts/build_contours.py` with
GDAL 3.11 or newer and curl installed. The script downloads the terrain for the study area.
Pass a local TINITALY GeoTIFF as an argument to generate both layers offline.

Elevation contours and relief are derived from Tarquini S., Isola I., Favalli M., Battistini A., Dotta G. (2023),
*TINITALY, a digital elevation model of Italy with a 10 meters cell size (Version 1.1)*,
Istituto Nazionale di Geofisica e Vulcanologia (INGV).
[Dataset](https://doi.org/10.13127/tinitaly/1.1) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

## Surface texture debugger

Open `debug/index.html` in a browser (no server needed). Draw a polygon on the left; on the right
every surface / edge tag found in the extract is painted with its style. Tags with no style yet
show up in pink. Styles live in `lib/styles.js`.

Select `natural=bare_rock` in the sample menu and click **Load** to preview the contour texture
on a real outline. Load a `natural=scree` sample to preview the downhill dot trails.

## Rock tuner

`debug/rocks.html`: sliders and colours for the `natural=stone` boulder style, with live previews.
Tuned values are saved in the browser (localStorage) and used by the map and the debugger; copy the
generated code into `lib/styles.js` to make them permanent.

## OSM Slippy Map tiles (worldwide, 4K/Retina + LiDAR)

Generate standard EPSG:3857 `{z}/{x}/{y}.png` (or `.mbtiles`) raster tiles at **4K/Retina
(`512×512 @2x`)** for any bounding box on Earth using OSM data (Geofabrik `.osm.pbf`, local
Overpass JSON, or chunked Overpass into a SQLite R-Tree store) and **Mapterhorn global LiDAR
elevation tiles** (`512×512` WebP Terrarium: `1.6 m–6.6 m` national LiDAR across Europe/Alps/US
with automatic Copernicus GLO-30 fallback worldwide):

```sh
node scripts/generate_tiles.mjs --bbox 46.15,11.45,46.78,12.48 --zoom 10-15 --osm-pbf data/cache/nord-est-latest.osm.pbf --mbtiles data/dolomites_4k.mbtiles
node scripts/tile_server.mjs --mbtiles data/dolomites_4k.mbtiles --osm-db data/dolomites_osm.sqlite --port 8766
```

`tile_server.mjs` serves pre-rendered zooms instantly from MBTiles and renders deeper zooms
(`z=16–20`, using `3.3 m/px` LiDAR) on demand with permanent MBTiles caching.

To export a compact static WebP site (suitable for GitHub Pages):

```sh
node scripts/export_static_site.mjs --mbtiles data/dolomites_4k.mbtiles --out data/gh-pages --max-zoom 15 --quality 86
```
