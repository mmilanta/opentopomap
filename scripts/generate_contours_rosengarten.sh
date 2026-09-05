#!/bin/bash
set -euo pipefail

# Generate contour tiles for Rosengartengruppe only (~6x10 km, fast iteration).
# Rosengarten bbox: 46.44N 11.52E to 46.53N 11.68E
#
# Same pipeline as generate_contours.sh but cropped to a small area.
# Uses Sonny's LiDAR DTM of Italy (20m) instead of Copernicus:
# for Sudtirol its source is the province's own 2.5m LiDAR, so contours
# are far more accurate (especially in forests and steep terrain).
#
# Usage:
#   ./scripts/generate_contours_rosengarten.sh          # full pipeline
#   CROP_ONLY=1 ./scripts/generate_contours_rosengarten.sh  # just crop DEM, exit

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR/.."
DEM_DIR="$PROJECT_DIR/data/dem"
SONNY_DEM="$DEM_DIR/sonny/sonny_italy_20m.tif"
OUTPUT="$PROJECT_DIR/output/contours_rosengarten.mbtiles"
# Fresh tmp dir: old intermediates were built from the Copernicus DEM.
TMP_DIR="$PROJECT_DIR/data/tmp/contours_rosengarten_sonny"

export PATH="/home/linuxbrew/.linuxbrew/bin:$PATH"
PYBIN="/home/linuxbrew/.linuxbrew/bin/python3"

# Rosengartengruppe bounding box (lon1,lat1 lon2,lat2)
LON1=11.52
LAT1=46.40
LON2=11.68
LAT2=46.53

mkdir -p "$PROJECT_DIR/output" "$TMP_DIR"

# We need Sonny's Italy DTM (single file, EPSG:32632).
if [ ! -f "$SONNY_DEM" ]; then
    echo "ERROR: missing $SONNY_DEM"
    echo "Run: ./scripts/download_dem.sh first"
    exit 1
fi

CROPPED="$TMP_DIR/rosengarten.tif"
SMOOTHED="$TMP_DIR/dem_smoothed.tif"
CONTOURS_GPKG="$TMP_DIR/contours.gpkg"
CONTOURS_GEOJSONSEQ="$TMP_DIR/contours.geojsonl"
SUB_100M="$TMP_DIR/contours_100m.geojsonl"
SUB_50M="$TMP_DIR/contours_50m.geojsonl"
MB_9_10="$TMP_DIR/contours_z9-10.mbtiles"
MB_11_12="$TMP_DIR/contours_z11-12.mbtiles"
MB_13_14="$TMP_DIR/contours_z13-14.mbtiles"

# 1. Crop Sonny's DTM to Rosengarten bbox (reprojects UTM 32N -> EPSG:4326).
if [ ! -f "$CROPPED" ]; then
    echo "[1/7] Cropping Sonny LiDAR DTM to Rosengarten bbox (${LON1},${LAT1} ${LON2},${LAT2})..."
    gdalwarp -te $LON1 $LAT1 $LON2 $LAT2 -t_srs EPSG:4326 \
        -r cubic -of GTiff -co TILED=YES -co COMPRESS=LZW \
        -dstnodata -9999 \
        "$SONNY_DEM" "$CROPPED"
else
    echo "[1/7] Cropped DEM already exists, skipping."
fi

if [ "${CROP_ONLY:-0}" = "1" ]; then
    echo "CROP_ONLY=1, exiting. Cropped DEM: $CROPPED"
    exit 0
fi

# 2. Bicubic resample DEM 3x finer (~20m -> ~6.7m) for better contour detail.
if [ ! -f "$SMOOTHED" ]; then
    echo "[2/7] Bicubic resampling DEM (3x finer, ~20m -> ~6.7m)..."
    "$PYBIN" "$SCRIPT_DIR/smooth_dem.py" "$CROPPED" "$SMOOTHED" 3
else
    echo "[2/7] Resampled DEM already exists, skipping."
fi

# 3. Generate 10m contour lines.
if [ ! -f "$CONTOURS_GPKG" ]; then
    echo "[3/7] Generating 10m contour lines with gdal_contour..."
    gdal_contour -a ele -i 10 -snodata -9999 -f GPKG "$SMOOTHED" "$CONTOURS_GPKG"
else
    echo "[3/7] Contours GPKG already exists, skipping."
fi

# 4. Convert to newline-delimited GeoJSON (streaming, O(1) memory).
#    The converter reads via WKB because GDAL's Python ExportToJson()
#    leaks ~450 MB/s (swap death on the full Sudtirol set). It writes
#    atomically; a leftover file from an older crashed run is verified.
if [ ! -f "$CONTOURS_GEOJSONSEQ" ]; then
    echo "[4/7] Converting to GeoJSONSeq (streaming)..."
    "$PYBIN" "$SCRIPT_DIR/gpkg_to_geojsonseq.py" "$CONTOURS_GPKG" "$CONTOURS_GEOJSONSEQ"
elif ! "$PYBIN" "$SCRIPT_DIR/check_geojsonl_complete.py" "$CONTOURS_GEOJSONSEQ" "$CONTOURS_GPKG"; then
    echo "[4/7] Incomplete GeoJSONSeq from a crashed run, re-generating..."
    rm -f "$CONTOURS_GEOJSONSEQ"
    "$PYBIN" "$SCRIPT_DIR/gpkg_to_geojsonseq.py" "$CONTOURS_GPKG" "$CONTOURS_GEOJSONSEQ"
else
    echo "[4/7] GeoJSONSeq already exists, skipping."
fi

# 5. Split into 100m / 50m subsets.
#    Regenerate if the GeoJSONSeq is newer than the subsets.
if [ ! -f "$SUB_100M" ] || [ ! -f "$SUB_50M" ] \
   || [ "$CONTOURS_GEOJSONSEQ" -nt "$SUB_100M" ] \
   || [ "$CONTOURS_GEOJSONSEQ" -nt "$SUB_50M" ]; then
    echo "[5/7] Splitting contours into 100m / 50m subsets..."
    rm -f "$SUB_100M" "$SUB_50M"
    "$PYBIN" "$SCRIPT_DIR/split_contours.py" "$CONTOURS_GEOJSONSEQ" "$SUB_100M" "$SUB_50M"
else
    echo "[5/7] Split subsets already exist, skipping."
fi

# 6. Tile each subset at its zoom range.
#    --no-line-simplification: preserve full DEM vertex detail at all zoom levels.
#    Without this, tippecanoe aggressively simplifies lines, making contours look
#    overly smooth/rounded instead of following actual terrain.

# z9-10: 100m contours
if [ ! -f "$MB_9_10" ]; then
    echo "[6a/7] Tiling z9-10 (100m contours)..."
    tippecanoe -o "$MB_9_10" --layer=contour \
        --minimum-zoom=9 --maximum-zoom=10 \
        --no-line-simplification \
        --force "$SUB_100M"
else
    echo "[6a/7] z9-10 tiles already exist, skipping."
fi

# z11-12: 50m contours
if [ ! -f "$MB_11_12" ]; then
    echo "[6b/7] Tiling z11-12 (50m contours)..."
    tippecanoe -o "$MB_11_12" --layer=contour \
        --minimum-zoom=11 --maximum-zoom=12 \
        --no-line-simplification \
        --force "$SUB_50M"
else
    echo "[6b/7] z11-12 tiles already exist, skipping."
fi

# z13-14: ALL 10m contours (full detail).
if [ ! -f "$MB_13_14" ]; then
    echo "[6c/7] Tiling z13-14 (10m contours, full detail)..."
    tippecanoe -o "$MB_13_14" --layer=contour \
        --minimum-zoom=13 --maximum-zoom=14 \
        --no-line-simplification \
        --force "$CONTOURS_GEOJSONSEQ"
else
    echo "[6c/7] z13-14 tiles already exist, skipping."
fi

# 7. Merge the three zoom-range mbtiles into one.
echo "[7/7] Merging zoom ranges with tile-join..."
rm -f "$OUTPUT"
tile-join --force --no-tile-size-limit \
    -o "$OUTPUT" \
    "$MB_9_10" "$MB_11_12" "$MB_13_14"

echo ""
echo "Done! Output: $OUTPUT"
echo "Size: $(du -h "$OUTPUT" | cut -f1)"
echo ""
echo "To use this in the map, update server.py to serve this file,"
echo "or symlink: ln -sf contours_rosengarten.mbtiles output/contours.mbtiles"
