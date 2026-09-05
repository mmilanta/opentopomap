#!/bin/bash
set -euo pipefail

# Serve vector tiles from MBTiles and open viewer
# Serves the viewer HTML, style, and MBTiles from the same port

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR/.."
MBTILES="$PROJECT_DIR/output/sudtirol.mbtiles"
STYLE="$PROJECT_DIR/style/swisstopo.json"
VIEWER="$PROJECT_DIR/viewer/index.html"

if [ ! -f "$MBTILES" ]; then
    echo "ERROR: MBTiles not found at $MBTILES"
    echo "Run ./scripts/generate_tiles.sh first."
    exit 1
fi

# Create a combined serving directory
SERVE_DIR="$PROJECT_DIR/output/serve"
mkdir -p "$SERVE_DIR"

# Copy files
cp "$MBTILES" "$SERVE_DIR/sudtirol.mbtiles"
cp "$STYLE" "$SERVE_DIR/swisstopo.json"
cp "$VIEWER" "$SERVE_DIR/index.html"

cd "$SERVE_DIR"

echo "Starting tile server..."
echo "Viewer: http://localhost:8080"
echo "Style:  http://localhost:8080/swisstopo.json"
echo "Press Ctrl+C to stop."

# Use tileserver-gl-light with mbtiles in the same directory
npx --yes tileserver-gl-light \
    --port 8080 \
    --mbtiles "$SERVE_DIR" \
    --public_url "http://localhost:8080"
