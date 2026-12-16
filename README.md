# OpenbergMap

OpenStreetMap topographic mapping and land-cover review. The topographic study area is
the southern tip of the Rosengarten / Catinaccio. The land-cover editor works worldwide.

## World land-cover editor

Run `python3 scripts/latemar_notes.py serve` and open [the world map](http://127.0.0.1:8767/).
Search by name or enter `latitude, longitude`. **World** fits the overview and
[Latemar](http://127.0.0.1:8767/#latemar-map) jumps to the mountains. **Auto** uses
Esri World Imagery worldwide and adds the South Tyrol aerial survey and close-ups
only when viewing the Latemar survey in **Local** or **Differences**. Choose Esri
World Imagery explicitly to keep the same imagery across overlays.
Other choices include OpenStreetMap, a custom HTTPS XYZ tile URL and a blank
canvas. Use imagery you have permission to trace. When opening the HTML directly, name
search, automatic OSM preview and the OSM street background are unavailable.

1. Zoom to level 9 or closer for a generalised [Shortbread](https://shortbread-tiles.org/schema/1.0/)
   OSM preview. Click an area to inspect the cover class, load the object for editing
   or leave a note. Click an unfilled location to load nearby data or place a note.
   The preview has no editable IDs. The editor checks the actual polygons at that point.
2. **Load OSM here** at level 16 or closer fetches full geometry from the
   [OSM editing API](https://operations.osmfoundation.org/policies/api/) for one viewport.
   The editor requests missing members of up to 12 land-cover relations sequentially.
   A very large area with no vertices in the viewport may only appear in the preview.
   If the request is too dense, zoom in. If a polygon is missing, try loading near its edge.
3. Select an OSM polygon to change or remove its local cover, or **Draw area** for a new
   polygon. Drawing adds an independent shape and does not split overlapping areas.
   Compare **OSM** (source), **Local** (source with survey corrections and edits), and
   **Differences** (survey differences and manual edits).
4. **OSM** uses the same worldwide sources across the entire region. The Latemar
   survey loads at level 11 in **Local** and **Differences**. **Local** uses
   the survey inside its boundary, including browser review decisions. Click a trace
   or a difference to review that polygon. **Differences** compares the survey to its
   bundled OSM snapshot. The survey checkbox lets you inspect world coverage alone.
5. Use **Manual edits** or the colored map dots to return to an edit. Reload OSM for
   that area to see the shape of a modified or removed feature after reopening the map.
   A purple warning means the underlying data changed. Inspect and reapply or undo.
6. **Export diff** downloads a JSON patch of manual world edits. **Import** restores
   patches, keeping existing edits on duplicate IDs. Browser storage is specific to the
   origin and browser profile. Notes and survey reviews are stored separately.

The `openberg-cover/v1` patch stores one record per changed object. A modification or
removal records the OSM way/relation ID, version, original and proposed tags, a geometry
fingerprint and a locator in latitude/longitude order. Only additions include full GeoJSON
geometry (longitude/latitude). The source extract stays in memory. Removing cover hides
it locally. The tool never sends edits to OSM. A patch is for local review and cannot
be uploaded as an OSMChange file. Run `node --test tests/*.test.cjs` to check
composition, source conflicts, patch parsing and multipolygon completion.

The world view uses Leaflet 1.9.4 and osmtogeojson 3.0.0-beta.5 from `latemar/vendor/`.
The same directory contains the bundled vector tile decoder using @mapbox/vector-tile
2.0.4 and pbf 4.0.1. Preview tiles come from the [OSM vector tile service](https://operations.osmfoundation.org/policies/vector/).
Place names are sent to [Nominatim](https://operations.osmfoundation.org/policies/nominatim/)
only on submission. Map tiles are requested from the selected provider.

## Latemar imagery comparison

Select **Review Latemar** or open [the survey](latemar/index.html#survey) directly.
This offline view keeps its original imagery, OSM snapshot, traces, notes
and review decisions for the Latemar area in South Tyrol.
**Background imagery** offers aerial, infrared
and satellite images. **Open aligned image…** loads a local JPEG, PNG or WebP for this session.
The image must already match the full map extent and projection below. It stays in the browser.

The **Land cover** switch keeps the current view and imagery. Each overlay remembers its
own filters during the session.

- **OSM** shows the bundled OpenStreetMap land-cover extract.
- **Local** shows the refined polygons including corrections saved in this browser.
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

The server writes `data/latemar-notes.json` in this workspace. Run
`python3 scripts/latemar_notes.py list` to see open notes with coordinates in the same
pixel grid as `traces.txt`. After correcting the source and rebuilding the coverage, run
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
3. Decisions persist in local browser storage. A new layer carries forward reviews for
   matching outlines and original classes. Changed polygons need a fresh review. Drafts are temporary.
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
