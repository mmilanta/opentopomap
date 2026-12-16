#!/usr/bin/env python3
"""Build a seamless polygon layer from the Latemar cover mask and vector edits."""
import json
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
from PIL import Image
import shapely as geo
from shapely.geometry import Polygon, mapping, shape

SITE = Path(__file__).resolve().parents[1] / "latemar"
COVERS = (None, "forest", "scrub", "grassland", "bare-rock", "scree",
          "water", "mixed-alpine", "bare-ground", "stone")
RADIUS = 6378137
XML = ElementTree.parse(SITE / "orthophoto.webp.aux.xml")
X, DX, _, Y, _, DY = map(float, XML.findtext("GeoTransform").split(","))


def pixels(points):
    lon, lat = np.radians(points).T
    return np.column_stack(((lon * RADIUS - X) / DX,
                            (RADIUS * np.arcsinh(np.tan(lat)) - Y) / DY))


def lonlat(points):
    x, y = points.T
    return np.degrees(np.column_stack(((X + x * DX) / RADIUS,
                                       np.arctan(np.sinh((Y + y * DY) / RADIUS)))))


def polygon_parts(items):
    parts = geo.get_parts(items)
    return parts[geo.get_type_id(parts) == 3]


def natural_areas():
    # Trace shared cell edges once. Padding closes contours along the image frame.
    mask = np.pad(np.asarray(Image.open(SITE / "cover-mask.png")), 1)
    if mask.shape != (3868, 3982) or mask.max() >= len(COVERS):
        raise ValueError("Unexpected cover mask size or palette index")
    y, x = np.nonzero(mask[1:] != mask[:-1])
    horizontal = np.column_stack((x - 1, y, x, y))
    y, x = np.nonzero(mask[:, 1:] != mask[:, :-1])
    vertical = np.column_stack((x, y - 1, x, y))
    segments = np.vstack((horizontal, vertical)).reshape(-1, 2, 2)
    # Soften grid steps by averaging along each edge, leaving junctions
    # and the image frame fixed. Both sides share exactly the same vertices.
    vertices, inverse, degree = np.unique(segments.reshape(-1, 2), axis=0,
                                          return_inverse=True, return_counts=True)
    neighbours = segments[:, ::-1].reshape(-1, 2)
    sums = np.zeros_like(vertices)
    np.add.at(sums, inverse, neighbours)
    move = (degree == 2) & (vertices > 0).all(axis=1) & (vertices < [3980, 3866]).all(axis=1)
    smooth = vertices.astype(float)
    smooth[move] += (sums[move] - 2 * vertices[move]) * .32
    lines = geo.linestrings(smooth[inverse].reshape(-1, 2, 2))
    polygons = geo.get_parts(geo.polygonize(lines))
    x, y = geo.get_coordinates(geo.point_on_surface(polygons)).astype(int).T
    codes = mask[y + 1, x + 1]
    # Simplifying the coverage together preserves every shared boundary.
    faces = geo.coverage_simplify(polygons[codes > 0], tolerance=1.45, simplify_boundary=False)
    for code, face in zip(codes[codes > 0], geo.transform(faces, lambda p: p * [2, 7731 / 3866])):
        yield (COVERS[code], code in (2, 7)), face


def corrections():
    for n, line in enumerate((SITE / "traces.txt").read_text().splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        tag, points = line.split(" | ")
        cover = tag.removesuffix("?")
        patch = Polygon([tuple(map(float, pair.split(","))) for pair in points.split()])
        if cover not in COVERS or not patch.is_valid:
            raise ValueError(f"Invalid patch on line {n}: {tag}, {geo.is_valid_reason(patch)}")
        yield (cover, tag.endswith("?")), patch


def overlay():
    keys, shapes = zip(*natural_areas(), *corrections())
    # Node all intersections on the same subpixel grid. Resolve overlaps in
    # drawing order, then remove internal boundaries between equal classes.
    shapes = geo.set_precision(shapes, .01)
    lines = geo.union_all(geo.boundary(shapes), grid_size=.01)
    faces = geo.get_parts(geo.polygonize(geo.get_parts(lines)))
    indices, matches = geo.STRtree(shapes).query(geo.point_on_surface(faces), predicate="within")
    owners = np.full(len(faces), -1)
    np.maximum.at(owners, indices, matches)
    groups = {}
    for owner, face in zip(owners, faces):
        if owner >= 0:
            groups.setdefault(keys[owner], []).append(face)
    for key, group in groups.items():
        for part in polygon_parts(geo.coverage_union_all(group)):
            yield key, part


def clean_slivers(keys, polygons):
    # After clipping, absorb tiny fragments along manual edits and the provincial
    # border into the neighbour with the longest shared edge.
    area = geo.area(geo.transform(polygons, pixels))
    tree = geo.STRtree(polygons)
    parent = np.arange(len(polygons))
    stones = np.array([cover == "stone" for cover, _ in keys])
    for i in np.argsort(-area):
        if area[i] >= 18 or stones[i]:
            continue
        near = tree.query(polygons[i])
        # Keep the traced footprint intact even if it shares the longest edge.
        near = near[(area[near] > area[i]) & ~stones[near]]
        if not len(near):
            continue
        lengths = geo.length(geo.shared_paths(geo.get_exterior_ring(polygons[i]),
                                             geo.get_exterior_ring(polygons[near])))
        if lengths.max() > 0:
            parent[i] = parent[near[lengths.argmax()]]
    merged = {}
    for index, face in zip(parent, polygons):
        merged.setdefault(keys[index], []).append(face)
    for key, group in merged.items():
        for face in polygon_parts(geo.coverage_union_all(group)):
            yield key, face


def main():
    boundary = shape(json.loads((SITE / "footprint.geojson").read_text()))
    keys, parts = zip(*overlay())
    geographic = geo.transform(parts, lambda p: lonlat(p).round(8))
    # Clip last so the perimeter retains the original survey coordinates.
    clipped, indices = geo.get_parts(geo.intersection(geographic, boundary), return_index=True)
    keep = geo.get_type_id(clipped) == 3
    clipped_keys = [keys[i] for i in indices[keep]]
    features, polygons = [], []
    for (cover, review), polygon in clean_slivers(clipped_keys, clipped[keep]):
        polygons.append(polygon)
        features.append({
            "type": "Feature", "id": f"trace-{len(features) + 1}",
            "properties": {"tag": "cover=" + cover, "review": bool(review)},
            "geometry": mapping(geo.orient_polygons(polygon)),
        })

    union = geo.union_all(polygons)
    error = geo.symmetric_difference(boundary, union).area
    overlap = abs(sum(p.area for p in polygons) - union.area)
    if not all(geo.is_valid(polygons)) or not geo.coverage_is_valid(polygons) or max(error, overlap) > 1e-12:
        raise RuntimeError(f"Invalid coverage: difference={error}, overlap={overlap} sq degrees")
    data = {"type": "FeatureCollection", "features": features}
    (SITE / "traced.js").write_text(
        "// Generated by scripts/trace_latemar.py. South Tyrol CC BY 4.0, © OpenStreetMap contributors (ODbL).\n"
        "window.LATEMAR_TRACED = " + json.dumps(data, separators=(",", ":")) + ";\n"
    )
    print(f"{len(features)} polygons. Difference {error:.3g}, overlap {overlap:.3g} sq degrees.")


if __name__ == "__main__":
    main()
    if (SITE / "covers.js").exists():
        from build_latemar_diff import build_comparison
        build_comparison()
