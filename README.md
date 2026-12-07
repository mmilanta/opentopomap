# OpenbergMap

A beautiful topographic map built from OpenStreetMap data. Study area for now: the southern
tip of the Rosengarten / Catinaccio (Rotwand / Roda di Vaèl, Karerpass, Kölner Hütte, Malga Vael).

## Data

```sh
scripts/fetch_osm.sh                  # Overpass download -> data/rosengarten_south.osm.json (gitignored)
python3 scripts/extract_surfaces.py   # tags found + sample outlines -> debug/surfaces.js
```

## Surface texture debugger

Open `debug/index.html` in a browser (no server needed). Draw a polygon on the left; on the right
every surface / edge tag found in the extract is painted with its style. Tags with no style yet
show up in pink. Styles live in `debug/styles.js`.
