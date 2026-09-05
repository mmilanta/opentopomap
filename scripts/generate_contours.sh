#!/bin/bash
set -euo pipefail

# Generate high-quality contour line vector tiles from Sonny's LiDAR DTM.
#
# Pipeline:
#   gdalwarp               crop Sonny's Italy 20m DTM (EPSG:32632) to the
#                          Sudtirol bbox and reproject to EPSG:4326
#   smooth_dem.py          bicubic-resample the DEM to smooth grid artifacts
#   gdal_contour -i 10     trace 10m contour lines with an `ele` attribute
#   gpkg_to_geojsonseq.py  stream-convert to GeoJSONSeq (O(1) memory)
#   split_contours.py      split into 100m / 50m / all subsets
#   tippecanoe (x3)        tile each subset at its zoom range
#   tile-join              merge into one mbtiles
#
# Zoom-density strategy (for best quality AND bounded tile sizes):
#   z9-10:  100m contours  (mountain shape, tiny tiles)
#   z11-12: 50m contours
#   z13-14: ALL 10m contours (full detail when zoomed in; overzoomes to z16)
#
# IMPORTANT: this script skips any step whose output already exists, so you
# can re-run it cheaply after fixing a later step. Delete an intermediate
# file to force that step to re-run.
#
# Requires: brew install gdal tippecanoe scipy

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR/.."
DEM_DIR="$PROJECT_DIR/data/dem"
SONNY_DEM="$DEM_DIR/sonny/sonny_italy_20m.tif"
OUTPUT="$PROJECT_DIR/output/contours.mbtiles"
# Fresh tmp dir: intermediates from the old Copernicus pipeline (data/tmp/contours)
# were built from a different DEM and must not be reused.
TMP_DIR="$PROJECT_DIR/data/tmp/contours_sonny"

export PATH="/home/linuxbrew/.linuxbrew/bin:$PATH"
PYBIN="/home/linuxbrew/.linuxbrew/bin/python3"

mkdir -p "$PROJECT_DIR/output" "$TMP_DIR"

if [ ! -f "$SONNY_DEM" ]; then
    echo "ERROR: missing Sonny DTM at $SONNY_DEM"
    echo "Run ./scripts/download_dem.sh first."
    exit 1
fi

CROPPED="$TMP_DIR/sudtirol.tif"
SMOOTHED="$TMP_DIR/dem_smoothed.tif"
CONTOURS_GPKG="$TMP_DIR/contours.gpkg"
CONTOURS_GEOJSONSEQ="$TMP_DIR/contours.geojsonl"
SUB_100M="$TMP_DIR/contours_100m.geojsonl"
SUB_50M="$TMP_DIR/contours_50m.geojsonl"
MB_9_10="$TMP_DIR/contours_z9-10.mbtiles"
MB_11_12="$TMP_DIR/contours_z11-12.mbtiles"
MB_13_14="$TMP_DIR/contours_z13-14.mbtiles"

# 1. Crop Sonny's DTM (UTM 32N, all of Italy) to the Sudtirol bbox and
#    reproject to EPSG:4326 (the rest of the pipeline expects lat/lon).
if [ ! -f "$CROPPED" ]; then
    echo "[1/7] Cropping Sonny LiDAR DTM to Sudtirol bbox..."
    gdalwarp -te 10.4 46.2 12.5 47.2 -t_srs EPSG:4326 \
        -r cubic -of GTiff -co TILED=YES -co COMPRESS=LZW \
        -dstnodata -9999 "$SONNY_DEM" "$CROPPED"
else
    echo "[1/7] Cropped DEM already exists, skipping."
fi

# 2. Bicubic-resample the DEM to smooth pixel-staircase artifacts in the
#    contour lines (20m input -> ~6.7m output with the default 3x factor).
if [ ! -f "$SMOOTHED" ]; then
    echo "[2/7] Resampling DEM (bicubic, 3x)..."
    "$PYBIN" "$SCRIPT_DIR/smooth_dem.py" "$CROPPED" "$SMOOTHED"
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
#    NOTE: `ogr2ogr -f GeoJSONSeq` buffers the entire output in RAM and is
#    unusable for large contour inputs. The converter reads via WKB because
#    GDAL's Python ExportToJson() leaks ~450 MB/s (swap death on the full
#    Sudtirol set). It writes atomically, so a crash leaves no partial file.
#    Still, a file from an older crashed run may exist: verify completeness.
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

# 5. Split into 100m and 50m subsets (the full 10m file is reused as-is).
#    Regenerate if the GeoJSONSeq is newer than the subsets (stale subsets
#    from a previously regenerated GeoJSONSeq must not be reused).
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
#    Memory-safe flags: NO --detect-shared-borders, NO --read-parallel
#    (those two caused >30GB RAM blowups on a 3GB input).
#    --simplification-at-maximum-zoom=0: only removes collinear/duplicate
#    vertices; preserves full DEM detail for accurate contours
#
# z9-10:  100m contours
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
