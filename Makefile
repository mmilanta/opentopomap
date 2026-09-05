.PHONY: all download osm dem tiles contours serve clean

all: download tiles

# Download all data (OSM + DEM)
download: osm dem

# Download OSM data for Sudtirol
osm:
	./scripts/download_osm.sh

# Download Sonny's LiDAR DTM of Italy (20m) for Sudtirol
# (LiDAR-based, far more accurate than the satellite Copernicus DEM)
dem:
	./scripts/download_dem.sh

# Generate vector tiles
tiles:
	./scripts/generate_tiles.sh

# Generate contour line vector tiles from Sonny's LiDAR DTM (requires: brew install gdal tippecanoe)
contours:
	./scripts/generate_contours.sh

# Clip contour lines to bare_rock areas and merge as a 'rock_contour' layer
# (swisstopo-style rock hatching that follows the terrain)
rock-contours:
	./scripts/generate_rock_contours.sh

# Extract natural=stone (isolated rocks/boulders) from OSM into a 'stone' overlay
# layer (planetiler's OpenMapTiles schema drops natural=stone entirely)
stone:
	./scripts/generate_stone.sh

# Generate Rosengarten-only contour tiles (fast iteration, ~10s)
contours-rosengarten:
	./scripts/generate_contours_rosengarten.sh

# Serve tiles locally and open viewer
serve:
	python3 server.py

# Clean generated files
clean:
	rm -rf output/*
	rm -rf data/tmp/*

# Full clean including downloaded data
distclean: clean
	rm -rf data/osm/* data/dem/* data/tmp/*
