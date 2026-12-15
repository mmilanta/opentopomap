# OpenbergMap

A beautiful topographic map built from OpenStreetMap data. Study area for now: the southern
tip of the Rosengarten / Catinaccio (Rotwand / Roda di Vaèl, Karerpass, Kölner Hütte, Malga Vael).

## Latemar imagery comparison

Open [the Latemar map](latemar/index.html) directly in a browser. It runs offline
and shows the Latemar area within South Tyrol. Use **Imagery** to switch between aerial and satellite
imagery and **Cover layer** to switch between the refined coverage and the OpenStreetMap reference.
Use **Zoom to…** to inspect a detail. **Hold to compare** temporarily hides the polygons without
changing your class filters. Set fill opacity to zero for outlines alone. Click or tap a polygon
to see its cover type, tag and source. Press Escape or use the close button to dismiss the label.
**Download GeoJSON** exports the selected layer in WGS 84 longitude and latitude.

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
3. Decisions persist in local browser storage for this version of the layer. Drafts are temporary.
   Export before changing browsers, rebuilding the layer or clearing storage. The top download
   includes the full layer. **Download queue as GeoJSON** includes only the current queue.
   Class queues retain their original members after corrections. Saved features include
   `original_tag`, the current `tag`, `review_status` and `review_note`. Flags keep `review` true.
   The browser leaves the source files and polygon geometry unchanged.

### Imagery and coverage

The default [South Tyrol 2023 orthophoto](https://www.dati.gov.it/node/view-dataset/dataset?id=efd9ce5b-f265-4fc1-8f0b-fbb036cf772a)
comes from the province's 20 cm aerial survey. The local 7960 × 7731 image is reprojected and cropped
at roughly 1 m per ground pixel under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
At close zoom, 17 local detail images from the same survey provide roughly 20 cm per pixel
around 33 hand-traced `cover=stone` candidates. This initial sample covers the visible footprints
of possible boulders. Small or shaded objects and boulders embedded in scree can be
ambiguous. The close-ups are stored together in `stone-details.webp` in the order of
`detailCentres` in `map.js`, with five 800 × 800 images per row.
The alternate image is the EOxCloudless 2025 Sentinel-2 mosaic at roughly 10 m, under
[CC BY-NC-SA 4.0](https://cloudless.eox.at/license-non-commercial).

Both images span `[1283179.7703740646, 5836615.465848792, 1294311.7194533919, 5847427.445904016]`
in EPSG:3857 (west, south, east, north at the outer pixel edges). The view and polygon export are clipped
to [the provincial boundary](https://geonetwork1.civis.bz.it/geonetwork/srv/api/records/p_bz%3AAdministrativeUnits).

To refresh the OpenStreetMap reference, run `python3 scripts/build_latemar.py extract.osm.pbf`
with GDAL Python bindings installed. Use an OSM XML or PBF extract that includes the Latemar
bounds and full multipolygon member ways. The polygons are a comparison reference for the imagery
and can overlap or leave areas unmapped.

The refined layer combines visual interpretation with image and terrain measurements. The editable
[`cover-mask.png`](latemar/cover-mask.png) is an indexed land-cover grid aligned to the aerial image
at about 1.93 m per cell. Its outlines use brightness, texture, near-infrared vegetation contrast,
canopy height, slope and visual guides across the shadowed cliffs. No model was trained. Additional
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
