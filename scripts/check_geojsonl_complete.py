#!/usr/bin/env python3
"""
Check that a GeoJSONSeq file is complete w.r.t. its source GeoPackage.

Used by the contour pipelines to detect files left behind by crashed runs.
A killed converter can leave a file that ends with a *valid* JSON line (the
OOM killer struck between features), which a naive last-line check would
accept. We therefore also verify the file actually contains every feature
of the source GPKG:

  1. the last line parses as a valid GeoJSON feature,
  2. its "ID" property (gdal_contour assigns contiguous 0..N-1 IDs) equals
     the GPKG feature count - 1, or, if no ID property exists, the line
     count equals the GPKG feature count,
  3. the GeoJSONSeq is not older than the GPKG (a re-generated GPKG must
     always be re-converted).

Exit code 0 = complete, 1 = missing/truncated/stale.
"""
import json
import os
import sqlite3
import sys

# A single contour feature line can be large; read a generous tail window.
WINDOW = 8 * 1024 * 1024


def last_feature(path):
    with open(path, "rb") as f:
        f.seek(0, 2)
        size = f.tell()
        if size == 0:
            return None
        f.seek(max(0, size - WINDOW))
        tail = f.read().decode("utf-8", "replace")
    line = [ln for ln in tail.splitlines() if ln.strip()][-1]
    return json.loads(line)


def gpkg_feature_count(gpkg_path):
    conn = sqlite3.connect(f"file:{gpkg_path}?mode=ro", uri=True)
    try:
        row = conn.execute(
            "SELECT table_name FROM gpkg_contents WHERE data_type='features' "
            "ORDER BY last_change DESC LIMIT 1"
        ).fetchone()
        if row is None:
            return None
        table = row[0]
        return conn.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0]
    finally:
        conn.close()


def count_lines(path):
    n = 0
    with open(path, "rb") as f:
        for _ in f:
            n += 1
    return n


def main(geojsonl, gpkg):
    # 3. stale: a GeoPackage regenerated after the GeoJSONSeq means the
    #    conversion must be redone.
    if os.path.getmtime(geojsonl) < os.path.getmtime(gpkg):
        return 1

    feat = last_feature(geojsonl)
    if feat is None:
        return 1

    expected = gpkg_feature_count(gpkg)
    if expected is None:
        return 1

    # 1+2. last feature must be the final one of the source layer.
    ele_id = feat.get("properties", {}).get("ID")
    if isinstance(ele_id, int):
        return 0 if ele_id == expected - 1 else 1
    return 0 if count_lines(geojsonl) == expected else 1


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: check_geojsonl_complete.py <file.geojsonl> <source.gpkg>")
    sys.exit(main(sys.argv[1], sys.argv[2]))
