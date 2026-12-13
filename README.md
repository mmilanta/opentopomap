# OpenbergMap

A beautiful topographic map built from OpenStreetMap data. Study area for now: the southern
tip of the Rosengarten / Catinaccio (Rotwand / Roda di Vaèl, Karerpass, Kölner Hütte, Malga Vael).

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
