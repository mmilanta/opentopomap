#!/usr/bin/env bash
# Download all OSM elements (with geometry) for the southern Rosengarten / Catinaccio
# (Rotwand - Roda di Vael, Karerpass, Koelner Huette, Malga Vael) from Overpass.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data
BBOX="${BBOX:-46.395,11.575,46.450,11.670}"   # south,west,north,east
OUT="${OUT:-data/rosengarten_south.osm.json}"
Q="data=[out:json][timeout:120];(nwr(${BBOX}););out geom;"
wait=5
for i in 1 2 3 4 5 6; do
  if curl -sf --max-time 180 -A "osm-map-dev/0.1" https://overpass-api.de/api/interpreter \
       --data-urlencode "$Q" -o "$OUT.tmp" && head -c 1 "$OUT.tmp" | grep -q '{'; then
    mv "$OUT.tmp" "$OUT"; echo "saved $OUT"; exit 0
  fi
  echo "overpass busy (attempt $i), retrying in ${wait}s" >&2
  sleep "$wait"; wait=$((wait * 2))
done
echo "giving up" >&2; exit 1
