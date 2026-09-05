#!/bin/bash
set -euo pipefail

# Download Sonny's LiDAR-based Digital Terrain Model of Italy (20m) for Sudtirol.
#
# Why Sonny instead of Copernicus:
#   * Copernicus DEM GLO-30 is a satellite-based DSM (30m, includes vegetation
#     and buildings), which makes contour lines noticeably wrong in wooded
#     areas, steep rocky terrain and narrow valleys.
#   * Sonny's DTM is compiled from national/regional airborne LiDAR scans
#     (ALS). For Sudtirol the source is the province's own 2.5m LiDAR DTM,
#     resampled to a 20m grid. This gives much more accurate terrain.
#
# File:  "DTM Italy 20m v2b by Sonny.tif"
#   * single GeoTIFF covering all of Italy, ~1.6 GB
#   * CRS: EPSG:32632 (UTM zone 32N), 20m grid, 0.1m vertical resolution
#   * Float32, nodata -32767
#
# License: CC BY 4.0 (free for any use, incl. commercial).
#   Attribution: Sonny, https://sonny.4lima.de
#
# Requires: gdown  (pip3 install --break-system-packages gdown)

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEM_DIR="$SCRIPT_DIR/../data/dem"
SONNY_DIR="$DEM_DIR/sonny"
CANONICAL_NAME="sonny_italy_20m.tif"

# Stable bit.ly link to the Google Drive folder "DTM Italy 20m" (currently v2b)
SONNY_URL="https://bit.ly/dtm-italy-20m-v3"

mkdir -p "$SONNY_DIR"

if [ -f "$SONNY_DIR/$CANONICAL_NAME" ]; then
    echo "Sonny DTM already downloaded:"
    echo "  $SONNY_DIR/$CANONICAL_NAME ($(du -h "$SONNY_DIR/$CANONICAL_NAME" | cut -f1))"
    echo "To re-download, delete the file first."
    exit 0
fi

# gdown is required to fetch from Google Drive
if ! python3 -c "import gdown" 2>/dev/null; then
    echo "ERROR: gdown is not installed. Install it with:"
    echo "  pip3 install --break-system-packages gdown"
    exit 1
fi

echo "Downloading Sonny's LiDAR DTM of Italy (20m, ~1.6 GB)..."
echo "  from: $SONNY_URL"
echo "  into: $SONNY_DIR"
python3 -m gdown --folder "$SONNY_URL" -O "$SONNY_DIR" --remaining-ok

# Rename the downloaded TIFF to a stable name for the pipeline
# (file name includes the version, e.g. "DTM Italy 20m v2b by Sonny.tif")
TIF="$(find "$SONNY_DIR" -maxdepth 1 -name '*.tif' | head -1)"
if [ -z "$TIF" ] || [ ! -f "$TIF" ]; then
    echo "ERROR: no .tif found in $SONNY_DIR after download."
    exit 1
fi
if [ "$TIF" != "$SONNY_DIR/$CANONICAL_NAME" ]; then
    mv "$TIF" "$SONNY_DIR/$CANONICAL_NAME"
fi

echo ""
echo "Sonny DTM ready:"
ls -lh "$SONNY_DIR"
echo ""
echo "Attribution: LiDAR DTM of Italy (20m) by Sonny (https://sonny.4lima.de),"
echo "CC BY 4.0. See $SONNY_DIR/_Readme.txt for sources and license."
