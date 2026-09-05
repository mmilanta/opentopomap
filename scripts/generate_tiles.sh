#!/bin/bash
set -euo pipefail

# Generate vector tiles from OSM + DEM using Planetiler
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR/.."
PLANETILER="$SCRIPT_DIR/planetiler.jar"
OSM_PATH="$PROJECT_DIR/data/osm/sudtirol.osm.pbf"
DEM_DIR="$PROJECT_DIR/data/dem"
OUTPUT="$PROJECT_DIR/output/sudtirol.mbtiles"

mkdir -p "$PROJECT_DIR/output" "$PROJECT_DIR/data/tmp"

if [ ! -f "$OSM_PATH" ]; then
    echo "ERROR: OSM data not found at $OSM_PATH"
    echo "Run ./scripts/download_osm.sh first."
    exit 1
fi

# Download required data sources (water polygons, natural earth, lake centerlines)
echo "Downloading required data sources..."
java -Xmx4g -jar "$PLANETILER" \
    --download \
    --only-download \
    --osm-path="$OSM_PATH" \
    2>&1 | tail -5

echo ""
echo "Generating vector tiles with Planetiler..."
echo "  OSM: $OSM_PATH"
echo "  DEM: $DEM_DIR"
echo "  Output: $OUTPUT"
echo "  Max zoom: 14"

java -Xmx24g -jar "$PLANETILER" \
    --osm-path="$OSM_PATH" \
    --mbtiles="$OUTPUT" \
    --maxzoom=14 \
    --render-maxzoom=14 \
    --tmpdir="$PROJECT_DIR/data/tmp" \
    --force \
    2>&1 | tee "$PROJECT_DIR/output/generation.log"

echo ""
echo "Done! Output: $OUTPUT"
echo "Size: $(du -h "$OUTPUT" | cut -f1)"
