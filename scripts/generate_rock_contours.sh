#!/bin/bash
set -euo pipefail

# Clip the 10m contour lines to bare_rock areas and merge them into
# contours.mbtiles as a separate 'rock_contour' layer. These lines follow
# the terrain inside rock faces (swisstopo-style rock hatching).
#
# Pipeline:
#   osmium tags-filter/export   extract natural=bare_rock / natural=rock
#                               polygons from the OSM extract
#   gdalwarp -cutline           crop the LiDAR DTM to the rock polygons
#                               (nodata outside -> no contours there)
#   gdal_contour                trace 10m contour lines inside the rocks
#   ogr2ogr + tippecanoe        tile them as layer 'rock_contour'
#   tile-join                   merge into output/contours.mbtiles
#
# Requires: osmium, gdal, tippecanoe, tile-join

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR/.."
OSM_PATH="$PROJECT_DIR/data/osm/sudtirol.osm.pbf"
DEM_PATH="$PROJECT_DIR/data/dem/sonny/sonny_italy_20m.tif"
TMP_DIR="$PROJECT_DIR/data/tmp/rock_contours"
CONTOURS="$PROJECT_DIR/output/contours.mbtiles"

if [ ! -f "$OSM_PATH" ] || [ ! -f "$DEM_PATH" ]; then
    echo "ERROR: missing $OSM_PATH or $DEM_PATH"
    echo "Run ./scripts/download_osm.sh and ./scripts/download_dem.sh first."
    exit 1
fi
mkdir -p "$TMP_DIR"

# 1. Extract bare_rock / rock polygons from OSM
if [ ! -f "$TMP_DIR/rock.geojson" ]; then
    echo "[1/5] Extracting rock polygons from OSM..."
    osmium tags-filter "$OSM_PATH" w/natural=bare_rock,w/natural=rock \
        -o "$TMP_DIR/rock_osm.pbf" --overwrite
    osmium export "$TMP_DIR/rock_osm.pbf" -f geojson \
        --geometry-types=polygon -o "$TMP_DIR/rock.geojson" --overwrite
else
    echo "[1/5] Rock polygons already extracted, skipping."
fi

# 2. Crop the DTM to the rock polygons (reproject UTM32N -> EPSG:4326)
if [ ! -f "$TMP_DIR/dem_rock.tif" ]; then
    echo "[2/5] Cropping LiDAR DTM to rock areas..."
    gdalwarp -cutline "$TMP_DIR/rock.geojson" -crop_to_cutline \
        -t_srs EPSG:4326 -r cubic -dstnodata -9999 \
        -of GTiff -co TILED=YES -co COMPRESS=LZW \
        "$DEM_PATH" "$TMP_DIR/dem_rock.tif"
else
    echo "[2/5] Rock DEM already exists, skipping."
fi

# 3. Trace 10m contour lines (only where the DEM is valid = inside rocks)
if [ ! -f "$TMP_DIR/rock_contours.gpkg" ]; then
    echo "[3/5] Tracing 10m contours inside rock areas..."
    gdal_contour -a ele -i 10 -snodata -9999 -f GPKG \
        "$TMP_DIR/dem_rock.tif" "$TMP_DIR/rock_contours.gpkg"
else
    echo "[3/5] Rock contours already exist, skipping."
fi

# 4. Stream to GeoJSONSeq and tile as layer 'rock_contour' (z10-14)
if [ ! -f "$TMP_DIR/rock_contours.mbtiles" ]; then
    echo "[4/5] Tiling rock contours..."
    ogr2ogr -f GeoJSONSeq "$TMP_DIR/rock_contours.geojsonl" "$TMP_DIR/rock_contours.gpkg"
    tippecanoe -o "$TMP_DIR/rock_contours.mbtiles" --layer=rock_contour \
        --minimum-zoom=10 --maximum-zoom=14 \
        --no-line-simplification \
        --force "$TMP_DIR/rock_contours.geojsonl"
else
    echo "[4/5] Rock contour tiles already exist, skipping."
fi

# 5. Merge into the main contours file
echo "[5/5] Merging into $CONTOURS ..."
tile-join --force --no-tile-size-limit \
    -o "$TMP_DIR/merged.mbtiles" \
    "$CONTOURS" "$TMP_DIR/rock_contours.mbtiles"
mv "$TMP_DIR/merged.mbtiles" "$CONTOURS"

echo ""
echo "Done! contours.mbtiles now contains layers: contour + rock_contour"
echo "Size: $(du -h "$CONTOURS" | cut -f1)"
