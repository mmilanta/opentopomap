#!/bin/bash
set -euo pipefail

# Download OSM data for Sudtirol from Geofabrik
# Sudtirol is in the 'nord-est' extract (Trentino-Alto Adige + Veneto + Friuli)
# We download the full region then clip to Sudtirol bounds

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DATA_DIR="$SCRIPT_DIR/../data/osm"
mkdir -p "$DATA_DIR"

# Sudtirol bounding box
BBOX="10.4,46.2,12.5,47.2"

FULL_URL="https://download.geofabrik.de/europe/italy/nord-est-latest.osm.pbf"
FULL_OUTPUT="$DATA_DIR/nord-est.osm.pbf"
OUTPUT="$DATA_DIR/sudtirol.osm.pbf"

if [ -f "$OUTPUT" ]; then
    echo "Sudtirol OSM data already exists: $OUTPUT"
    echo "Size: $(du -h "$OUTPUT" | cut -f1)"
    echo "To re-download, delete the file first."
    exit 0
fi

# Download full nord-est extract if not already downloaded
if [ ! -f "$FULL_OUTPUT" ]; then
    echo "Downloading Nord-Est OSM data from Geofabrik..."
    echo "(includes Trentino-Alto Adige, Veneto, Friuli-Venezia Giulia)"
    wget -q --show-progress -O "$FULL_OUTPUT" "$FULL_URL"
    echo ""
    echo "Downloaded: $FULL_OUTPUT"
    echo "Size: $(du -h "$FULL_OUTPUT" | cut -f1)"
else
    echo "Nord-Est data already exists: $FULL_OUTPUT ($(du -h "$FULL_OUTPUT" | cut -f1))"
fi

# Clip to Sudtirol bounding box
echo ""
echo "Clipping to Sudtirol bounds: $BBOX"
osmium extract -b "$BBOX" "$FULL_OUTPUT" -o "$OUTPUT" --overwrite

echo ""
echo "Sudtirol extract: $OUTPUT"
echo "Size: $(du -h "$OUTPUT" | cut -f1)"

# Verify
echo ""
echo "Verifying with osmium..."
osmium fileinfo "$OUTPUT" 2>&1 | head -10
