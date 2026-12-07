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

## Surface texture debugger

Open `debug/index.html` in a browser (no server needed). Draw a polygon on the left; on the right
every surface / edge tag found in the extract is painted with its style. Tags with no style yet
show up in pink. Styles live in `lib/styles.js`.

## Rock tuner

`debug/rocks.html`: sliders and colours for the `natural=stone` boulder style, with live previews.
Tuned values are saved in the browser (localStorage) and used by the map and the debugger; copy the
generated code into `lib/styles.js` to make them permanent.
