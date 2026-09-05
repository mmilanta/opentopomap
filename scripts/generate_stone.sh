#!/bin/bash
set -euo pipefail

# Extract natural=stone features (isolated rocks / boulders, e.g. Hexenstein)
# from OSM and tile them as a 'stone' overlay layer.
#
# Why this is needed: the OSM download already contains natural=stone, but
# planetiler's OpenMapTiles schema drops it entirely (it is not emitted into
# the landcover / poi / mountain_peak layers), so those rocks never show up
# on the map. This script adds them back as a small separate overlay.
#
# Pipeline:
#   osmium tags-filter    keep natural=stone nodes/ways/relations from the
#                         Sudtirol extract
#   osmium export         -> GeoJSONSeq (nodes -> points, ways -> polygons)
#   tippecanoe            tile as layer 'stone' (z10-14)
#
# Requires: osmium, tippecanoe
#
# The script skips any step whose output already exists, so you can re-run
# it cheaply after fixing a later step. Delete an intermediate file to
# force that step to re-run.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR/.."
OSM_PATH="$PROJECT_DIR/data/osm/sudtirol.osm.pbf"
TMP_DIR="$PROJECT_DIR/data/tmp/stone"
OUTPUT="$PROJECT_DIR/output/stone.mbtiles"

export PATH="/home/linuxbrew/.linuxbrew/bin:$PATH"

if [ ! -f "$OSM_PATH" ]; then
    echo "ERROR: missing $OSM_PATH"
    echo "Run ./scripts/download_osm.sh first."
    exit 1
fi
mkdir -p "$PROJECT_DIR/output" "$TMP_DIR"

# 1. Extract natural=stone (nodes -> points, ways/relations -> polygons)
if [ ! -f "$TMP_DIR/stone.geojsonl" ]; then
    echo "[1/2] Extracting natural=stone from OSM..."
    osmium tags-filter "$OSM_PATH" n/natural=stone,w/natural=stone,r/natural=stone \
        -o "$TMP_DIR/stone_osm.pbf" --overwrite
    osmium export "$TMP_DIR/stone_osm.pbf" -f geojsonseq \
        -o "$TMP_DIR/stone.geojsonl" --overwrite
else
    echo "[1/2] Stone GeoJSONSeq already exists, skipping."
fi

# 2. Tile as layer 'stone' (z10-14)
if [ ! -f "$OUTPUT" ]; then
    echo "[2/2] Tiling stone..."
    tippecanoe -o "$OUTPUT" --layer=stone \
        --minimum-zoom=10 --maximum-zoom=14 \
        --force "$TMP_DIR/stone.geojsonl"
else
    echo "[2/2] Stone tiles already exist, skipping."
fi

echo ""
echo "Done! Output: $OUTPUT"
echo "Size: $(du -h "$OUTPUT" | cut -f1)"
