"""Offline checks for the Latemar hand traces and their OSM comparison."""
import json
from pathlib import Path
import sys
import unittest

ASSETS = Path(__file__).resolve().parents[1] / "latemar"
if not all((ASSETS / name).is_file() for name in
           ("adjacent.js", "adjacent-traces.txt", "traced.js", "footprint.geojson")):
    raise unittest.SkipTest("Local Latemar survey files are not installed")

import shapely as geo
from shapely.geometry import LineString, Point, Polygon, shape

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from extend_latemar import BBOX, CLASS, DX, DY, MX, MY, SITE, traces
from build_latemar_diff import read_layer


def point(x, y):
    return Point(BBOX[0] + DX * x, BBOX[3] - DY * y)


class AdjacentCover(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        raw = (SITE / "adjacent.js").read_text().split(" = ", 1)[1]
        cls.data = json.JSONDecoder().raw_decode(raw)[0]
        cls.boundary = shape(json.loads((SITE / "footprint.geojson").read_text()))

    def test_only_changed_broad_cover(self):
        for cover, refs, _ in self.data["diff"]:
            self.assertIn(cover, CLASS.values())
            for _, tag in refs:
                self.assertNotEqual(CLASS[tag.split("+")[0]], cover)

    def test_no_overlaps_and_all_sides(self):
        west, south, east, north = self.boundary.bounds
        for parts in self.data.values():
            polygons = [Polygon(r[0], r[1:]) for _, _, r in parts]
            self.assertTrue(geo.is_valid(polygons).all())
            self.assertTrue(geo.coverage_is_valid(polygons))
            extension = geo.union_all(polygons)
            self.assertLess(extension.intersection(self.boundary).area * MX * MY, .1)
            left, bottom, right, top = extension.bounds
            self.assertTrue(left < west and bottom < south and right > east and top > north)

    def test_geometry_has_hand_drawn_source(self):
        for cover in set(CLASS.values()):
            source = geo.union_all([p for tag, p, _ in traces() if tag == cover])
            for layer in ("local", "diff"):
                compiled = geo.union_all([Polygon(r[0], r[1:]) for tag, _, r in self.data[layer] if tag == cover])
                self.assertLess(compiled.difference(source).area * MX * MY, 1)
                source = compiled

    def test_western_grassland_notes(self):
        cover = [(f["properties"]["tag"].removeprefix("cover="), shape(f["geometry"]))
                 for f in read_layer("traced.js")]
        cover.extend((tag, Polygon(r[0], r[1:])) for tag, _, r in self.data["local"])
        tree = geo.STRtree([p for _, p in cover])
        for lat, lon in [
            (46.40238, 11.51997), (46.40272, 11.51930), (46.40328, 11.52742),
            (46.41221, 11.52569), (46.38727, 11.52783), (46.38831, 11.52815),
            (46.38594, 11.52769), (46.38508, 11.52795), (46.38412, 11.52865),
            (46.38150, 11.53159), (46.37994, 11.53202), (46.37514, 11.52658),
            (46.37219, 11.52604),
        ]:
            with self.subTest(lat=lat, lon=lon):
                hits = tree.query(Point(lon, lat), predicate="within")
                self.assertEqual([cover[i][0] for i in hits], ["grassland"])

    def test_interior_cover(self):
        # Previously blank sites in the western bowl, basin and south pasture.
        for x, y, expected in [
            (814, 1041, "scrub"), (814, 1113, "scree"), (886, 1141, "bare-rock"),
            (899, 1277, "grassland"), (1081, 1006, "forest"), (1250, 920, "grassland"),
            (1134.7, 1145, "shingle"),
        ]:
            with self.subTest(x=x, y=y):
                for layer in ("local", "diff"):
                    hits = [(cover, refs) for cover, refs, r in self.data[layer]
                            if Polygon(r[0], r[1:]).contains(point(x, y))]
                    self.assertEqual([cover for cover, _ in hits], [expected])
                    if layer == "diff":
                        self.assertEqual(hits[0][1], [])

    def test_rock_shelf_has_no_internal_comparison_line(self):
        # Opposite sides of the former rock edge on the open shelf.
        cross = LineString([point(1175, 762), point(1178, 762)])
        matches = [(tag, lines) for tag, lines, r in self.data["local"] if Polygon(r[0], r[1:]).contains(cross)]
        self.assertEqual([tag for tag, _ in matches], ["grassland"])
        self.assertFalse(any(cross.intersects(LineString(line)) for line in matches[0][1]))
        changes = [refs for _, refs, r in self.data["diff"] if Polygon(r[0], r[1:]).intersects(cross)]
        self.assertIn([], changes)
        self.assertIn([["relation/10098467", "natural=bare_rock"]], changes)

    def test_eastern_tree_line_gap(self):
        # Interior of the previously uncovered wedge at 46.39357, 11.60104.
        gap = Polygon([point(x, y) for x, y in [
            (1103, 645), (1116, 659), (1125, 655), (1126, 662),
            (1111, 668), (1112, 672), (1105, 673), (1102, 659),
        ]])
        local = []
        for _, _, rings in self.data["local"]:
            for ring in rings:
                self.assertEqual(ring[0], ring[-1])
            local.append(Polygon(rings[0], rings[1:]))
        self.assertTrue(geo.union_all(local).covers(gap))
