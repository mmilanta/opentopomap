#!/usr/bin/env python3
"""Compile hand-drawn Latemar traces and compare them with an OSM extract."""
import argparse
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import shapely as geo
from shapely.geometry import Polygon, box, mapping, shape

from build_latemar_diff import SITE, overlay

# Grid used to read coordinates on the two provincial orthophotos, x east, y south.
BBOX = (11.50, 46.333, 11.64, 46.435)
DX = (BBOX[2] - BBOX[0]) / 1538
DY = (BBOX[3] - BBOX[1]) / 1620
MX, MY = 76900, 111150
CLASS = {"landuse=forest": "forest", "natural=wood": "forest", "natural=scrub": "scrub",
         "landuse=grass": "grassland", "natural=grassland": "grassland", "landuse=meadow": "grassland",
         "natural=bare_rock": "bare-rock", "natural=scree": "scree", "natural=shingle": "shingle",
         "natural=stone": "stone"}
PRECISION = 1e-9


def traces():
    for number, line in enumerate((SITE / "adjacent-traces.txt").read_text().splitlines(), 1):
        if not line or line.startswith("#"):
            continue
        label, *points = line.split()
        cover = label.removeprefix("+")
        xy = np.array([p.split(",") for p in points], dtype=float)
        polygon = Polygon([BBOX[0], BBOX[3]] + xy * [DX, -DY])
        if cover not in CLASS.values() or not polygon.is_valid or not box(*BBOX).covers(polygon):
            raise ValueError(f"Check trace on line {number}: {geo.is_valid_reason(polygon)}")
        yield cover, geo.set_precision(polygon, PRECISION), label.startswith("+")


def rings(polygon):
    return [np.round(r.coords, 9).tolist() for r in geo.get_rings(polygon)]


def build_patch(osm):
    boundary = shape(json.loads((SITE / "footprint.geojson").read_text()))
    names, patches, infill = zip(*traces())
    # Node all hand-drawn edges at once so each intersection has one vertex.
    # Number zero belongs to the original survey, followed by trace priority.
    areas = geo.set_precision([boundary, *patches], PRECISION)
    lines = geo.union_all(geo.boundary(areas), grid_size=PRECISION)
    pieces = geo.get_parts(geo.polygonize(geo.get_parts(lines)))
    tree = geo.STRtree(areas)
    owners = [min(tree.query(point, predicate="within"), default=0)
              for point in geo.point_on_surface(pieces)]
    local = [part for owner, part in zip(owners, pieces) if owner]
    indices = [owner - 1 for owner in owners if owner]

    # Differences retain the exact OSM splits. In Local, dissolve the hand-drawn
    # areas across those splits, including matching portions of the same stand.
    reference = [shape(f["geometry"]) for f in osm]
    by_cover = defaultdict(list)
    differences = defaultdict(list)
    data = {"local": [], "diff": []}
    for i, refs, face in overlay(local, reference):
        index = indices[i]
        cover = names[index]
        sources = tuple((osm[j]["id"], osm[j]["properties"]["tag"]) for j in refs)
        classes = [CLASS.get(tag.split("+")[0]) for _, tag in sources]
        if None in classes:  # Preserve water, buildings and other unrelated tags.
            continue
        # Infill only extends across blanks and matching cover. Keeping the
        # matching faces in Local avoids outlining the old edge inside a stand.
        if infill[index] and any(existing != cover for existing in classes):
            continue
        by_cover[cover].append(face)
        if cover not in classes:
            differences[cover, sources].append(face)

    changed = defaultdict(list)
    for (cover, sources), faces in differences.items():
        for face in geo.get_parts(geo.coverage_union_all(faces)):
            # Drop tiny remnants from near-coincident lines in the two sources.
            if face.area * MX * MY >= 5:
                changed[cover].append(face)
                data["diff"].append([cover, sources, rings(face)])

    for cover, faces in by_cover.items():
        if not changed[cover]:
            continue
        edits = geo.coverage_union_all(changed[cover])
        for polygon in geo.get_parts(geo.coverage_union_all(faces)):
            if not polygon.relate_pattern(edits, "T********"):
                continue
            # Only stroke the changed outer edges. A trace can start well inside
            # an existing forest or terminate on the survey crop.
            lines = polygon.boundary.intersection(edits).difference(boundary.boundary)
            outline = [np.round(line.coords, 9).tolist() for line in geo.get_parts(geo.line_merge(lines))]
            data["local"].append([cover, outline, rings(polygon)])
    for parts in data.values():
        polygons = [Polygon(r[0], r[1:]) for _, _, r in parts]
        if not geo.is_valid(polygons).all() or not geo.coverage_is_valid(polygons):
            raise ValueError("Invalid coverage in compiled layer")
    return data


def main():
    from build_latemar import build, gdal, ogr
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("osm", type=Path)
    args = parser.parse_args()
    gdal.UseExceptions()
    ogr.UseExceptions()
    osm = build(args.osm, mapping(box(*BBOX)))[0]["features"]
    data = build_patch(osm)
    (SITE / "adjacent.js").write_text(
        "// Hand traces compiled by scripts/extend_latemar.py. See sources.html for attribution.\n"
        "window.LATEMAR_ADJACENT = " + json.dumps(data, separators=(",", ":")) + ";\n")
    for layer, parts in data.items():
        area = sum(Polygon(r[0], r[1:]).area for _, _, r in parts)
        print(f"{layer}: {len(parts)} polygons covering {area * MX * MY / 1e6:.3f} km²")


if __name__ == "__main__":
    main()
