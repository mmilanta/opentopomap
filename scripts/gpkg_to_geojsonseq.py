#!/usr/bin/env python3
"""
Stream-convert an OGR-readable source (e.g. a GeoPackage of contours) to
newline-delimited GeoJSON (GeoJSONSeq), one feature per line, with O(1)
memory usage.

`ogr2ogr -f GeoJSONSeq` buffers the entire output in RAM and is unusable
for large contour inputs. This script reads features one at a time and
writes them immediately, so memory stays flat regardless of input size.

CRITICAL: do NOT use Geometry.ExportToJson() here. GDAL's Python binding
for ExportToJson() leaks a C buffer on every call (measured ~450 MB/s on
the full Sudtirol contour set, running the machine into swap and killing
the process). Instead we convert geometries to GeoJSON ourselves from
ExportToWkb(), which has been verified to be leak-free.

Two quality/size optimizations applied per-feature during streaming:

1. NO per-feature simplification: the full vertex detail from the 20m
   LiDAR DTM is preserved. Tippecanoe handles simplification at the tile
   level only.

2. NaN/Infinity sanitization: non-finite coordinates (edge-case DEM tile
   boundaries) are replaced with 0.0 so the output is always valid JSON.
"""
import gc
import json
import math
import os
import struct
import sys
from osgeo import ogr

ogr.UseExceptions()


# --- WKB -> GeoJSON ---------------------------------------------------------
#
# Handles the geometry types gdal_contour can emit (LineString,
# MultiLineString) plus the other standard OGC WKB types for robustness,
# including Z/M variants (extra dimensions are dropped).

def _read_coords(buf, off, endian, ndim):
    """Read a WKB coordinate sequence (count + ndim doubles each)."""
    n = struct.unpack_from(endian + "I", buf, off)[0]
    off += 4
    vals = struct.unpack_from(endian + "d" * (ndim * n), buf, off)
    off += 8 * ndim * n
    coords = []
    for i in range(n):
        x = vals[ndim * i]
        y = vals[ndim * i + 1]
        coords.append([x if math.isfinite(x) else 0.0,
                       y if math.isfinite(y) else 0.0])
    return coords, off


def _parse_wkb(buf, off=0):
    """Parse one WKB geometry (with its own byte-order byte) at `off`.

    Returns (GeoJSON geometry dict, offset after the geometry).
    """
    endian = "<" if buf[off] == 1 else ">"
    raw_type = struct.unpack_from(endian + "I", buf, off + 1)[0]
    off += 5
    dims = raw_type // 1000  # 0=2D, 1=Z, 2=M, 3=ZM
    t = raw_type % 1000
    ndim = 2 + (1 if dims in (1, 3) else 0) + (1 if dims >= 2 else 0)

    if t == 1:  # Point
        vals = struct.unpack_from(endian + "d" * ndim, buf, off)
        off += 8 * ndim
        return {"type": "Point",
                "coordinates": [vals[0] if math.isfinite(vals[0]) else 0.0,
                                vals[1] if math.isfinite(vals[1]) else 0.0]}, off

    if t == 2:  # LineString
        coords, off = _read_coords(buf, off, endian, ndim)
        return {"type": "LineString", "coordinates": coords}, off

    if t == 3:  # Polygon
        nrings = struct.unpack_from(endian + "I", buf, off)[0]
        off += 4
        rings = []
        for _ in range(nrings):
            ring, off = _read_coords(buf, off, endian, ndim)
            rings.append(ring)
        return {"type": "Polygon", "coordinates": rings}, off

    if t == 4:  # MultiPoint
        n = struct.unpack_from(endian + "I", buf, off)[0]
        off += 4
        pts = []
        for _ in range(n):
            sub, off = _parse_wkb(buf, off)
            pts.append(sub["coordinates"])
        return {"type": "MultiPoint", "coordinates": pts}, off

    if t == 5:  # MultiLineString
        n = struct.unpack_from(endian + "I", buf, off)[0]
        off += 4
        lines = []
        for _ in range(n):
            sub, off = _parse_wkb(buf, off)
            lines.append(sub["coordinates"])
        return {"type": "MultiLineString", "coordinates": lines}, off

    if t == 6:  # MultiPolygon
        n = struct.unpack_from(endian + "I", buf, off)[0]
        off += 4
        polys = []
        for _ in range(n):
            sub, off = _parse_wkb(buf, off)
            polys.append(sub["coordinates"])
        return {"type": "MultiPolygon", "coordinates": polys}, off

    if t == 7:  # GeometryCollection
        n = struct.unpack_from(endian + "I", buf, off)[0]
        off += 4
        geoms = []
        for _ in range(n):
            sub, off = _parse_wkb(buf, off)
            geoms.append(sub)
        return {"type": "GeometryCollection", "geometries": geoms}, off

    raise ValueError(f"unsupported WKB geometry type {raw_type}")


def stream(in_path, out_path, layer_name=None):
    ds = ogr.Open(in_path)
    if ds is None:
        sys.exit(f"cannot open {in_path}")
    layer = ds.GetLayerByName(layer_name) if layer_name else ds.GetLayerByIndex(0)
    if layer is None:
        sys.exit("no layer found")

    defn = layer.GetLayerDefn()
    field_names = [defn.GetFieldDefn(i).GetName() for i in range(defn.GetFieldCount())]

    n = 0
    skipped = 0
    # Write to a temp file and rename only on success: a crash mid-conversion
    # leaves no partial output behind that later steps could mistake for a
    # complete file (the bash pipelines skip steps whose output already exists).
    tmp_path = out_path + ".partial"
    try:
        with open(tmp_path, "w") as f:
            layer.ResetReading()
            while True:
                feat = layer.GetNextFeature()
                if feat is None:
                    break
                geom = feat.GetGeometryRef()
                if geom is None:
                    feat = None
                    skipped += 1
                    continue

                # No per-feature simplification — preserve full vertex detail
                # from the LiDAR DTM. Tippecanoe will simplify at the tile
                # level only, where it matters for rendering.
                props = {}
                for name in field_names:
                    if feat.IsFieldSet(name) and not feat.IsFieldNull(name):
                        props[name] = feat.GetField(name)

                # Convert via WKB (ExportToJson leaks in GDAL's Python binding).
                gjson, _ = _parse_wkb(geom.ExportToWkb())
                geom_str = json.dumps(gjson, separators=(",", ":"), allow_nan=False)
                props_str = json.dumps(props, separators=(",", ":"), allow_nan=False)

                f.write('{"type":"Feature","geometry":')
                f.write(geom_str)
                f.write(',"properties":')
                f.write(props_str)
                f.write("}\n")
                n += 1

                # Explicit cleanup to keep memory flat across 380k+ features.
                feat = None
                geom = None

                if n % 50000 == 0:
                    f.flush()
                    gc.collect()
                    print(f"  ...{n} features written")
            f.flush()
        os.replace(tmp_path, out_path)
    except BaseException:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise
    if skipped:
        print(f"warning: skipped {skipped} features (null geometry)")
    print(f"wrote {n} features -> {out_path}")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit("usage: gpkg_to_geojsonseq.py <input> <output.geojsonl> [layer]")
    layer = sys.argv[3] if len(sys.argv) > 3 else None
    stream(sys.argv[1], sys.argv[2], layer)
