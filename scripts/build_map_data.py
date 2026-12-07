#!/usr/bin/env python3
"""Turn the Overpass extract into map/data.js for the map viewer.

Areas (closed ways and multipolygon relations, holes included), lines and labelled points
are projected to local metres (x east, y south), clipped to the study bbox and stored as
flat integer arrays in decimetres.

Usage: python3 scripts/build_map_data.py [data/rosengarten_south.osm.json]
"""
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "data" / "rosengarten_south.osm.json"
OUT = ROOT / "map" / "data.js"

SOUTH, WEST, NORTH, EAST = 46.395, 11.575, 46.450, 11.670
LAT0, LON0 = (SOUTH + NORTH) / 2, (WEST + EAST) / 2
KX = math.cos(math.radians(LAT0)) * 111320
KY = 110540


def proj(lat, lon):
    return (lon - LON0) * KX, -(lat - LAT0) * KY


X0, Y1 = proj(SOUTH, WEST)
X1, Y0 = proj(NORTH, EAST)
CLIP = (X0, Y0, X1, Y1)

# ---------- classification (keys must match MapStyles in debug/styles.js) ----------
AREA_KEYS = ["natural", "landuse", "landcover", "leisure", "water", "wetland"]
NOT_AREAS = {"mountain_range", "valley", "ridge", "peak", "saddle", "tree_row", "cliff", "earth_bank", "tree"}
# paint order: lower first
AREA_RANK = {
    "landuse=residential": 0, "landuse=commercial": 0, "landuse=garages": 0, "landuse=winter_sports": 9,
    "leisure=nature_reserve": 9, "landuse=grass": 1, "landuse=meadow": 1, "natural=grassland": 1,
    "natural=fell": 1, "leisure=golf_course": 1, "leisure=park": 2, "leisure=garden": 2,
    "leisure=playground": 2, "leisure=pitch": 3, "landuse=cemetery": 2, "landuse=greenhouse_horticulture": 2,
    "natural=scrub": 3, "natural=wetland": 4, "wetland=wet_meadow": 4,
    "natural=scree": 5, "natural=shingle": 5, "natural=bare_rock": 5, "natural=stone": 6,
    "landuse=forest": 4, "natural=wood": 4, "natural=water": 7, "water=lake": 7, "water=reservoir": 7,
    "water=pond": 7, "amenity=parking": 8, "aeroway=helipad": 8, "building=*": 10,
}
LINE_KEYS = ["highway", "waterway", "aerialway", "railway", "power"]


def area_tag(t):
    if t.get("building") and t["building"] != "no":
        return "building=*"
    for k in AREA_KEYS:
        v = t.get(k)
        if v and v not in NOT_AREAS:
            base = f"{k}={v}"
            if k == "water" and t.get("natural") == "water":
                base = "natural=water"
            lt = {"needleleaf": "needleleaved", "broadleaf": "broadleaved"}.get(t.get("leaf_type"), t.get("leaf_type"))
            if lt and base in ("landuse=forest", "natural=wood"):
                return f"{base}+leaf_type={lt}"
            return base
    for k, v in (("amenity", "parking"), ("aeroway", "helipad")):
        if t.get(k) == v:
            return f"{k}={v}"
    return None


def line_tag(t):
    if t.get("natural") in ("cliff", "earth_bank"):
        return f"natural={t['natural']}"
    for k in LINE_KEYS:
        if k in t:
            return f"{k}={t[k]}"
    return None


# ---------- geometry ----------
def clip_ring(ring, box):
    """Sutherland-Hodgman clip of a closed ring against an axis-aligned box."""
    x0, y0, x1, y1 = box
    edges = [(lambda p: p[0] >= x0, lambda a, b: (x0, a[1] + (b[1] - a[1]) * (x0 - a[0]) / (b[0] - a[0]))),
             (lambda p: p[0] <= x1, lambda a, b: (x1, a[1] + (b[1] - a[1]) * (x1 - a[0]) / (b[0] - a[0]))),
             (lambda p: p[1] >= y0, lambda a, b: (a[0] + (b[0] - a[0]) * (y0 - a[1]) / (b[1] - a[1]), y0)),
             (lambda p: p[1] <= y1, lambda a, b: (a[0] + (b[0] - a[0]) * (y1 - a[1]) / (b[1] - a[1]), y1))]
    out = ring
    for inside, cut in edges:
        src, out = out, []
        for i, cur in enumerate(src):
            prev = src[i - 1]
            if inside(cur):
                if not inside(prev):
                    out.append(cut(prev, cur))
                out.append(cur)
            elif inside(prev):
                out.append(cut(prev, cur))
        if not out:
            return []
    return out


def clip_line(pts, box):
    """Split a polyline into the runs that fall inside the box (segment-level, good enough at this scale)."""
    x0, y0, x1, y1 = box
    inside = lambda p: x0 <= p[0] <= x1 and y0 <= p[1] <= y1
    runs, cur = [], []
    for p in pts:
        if inside(p):
            cur.append(p)
        else:
            if len(cur) >= 2:
                runs.append(cur + [p])
            cur = []
    if len(cur) >= 2:
        runs.append(cur)
    return runs


def stitch(parts):
    """Join way segments of a multipolygon into closed rings."""
    key = lambda p: (round(p[0], 3), round(p[1], 3))
    parts = [list(p) for p in parts if len(p) >= 2]
    rings = []
    while parts:
        ring = parts.pop()
        while key(ring[0]) != key(ring[-1]):
            for i, p in enumerate(parts):
                if key(p[0]) == key(ring[-1]):
                    ring += p[1:]
                elif key(p[-1]) == key(ring[-1]):
                    ring += p[::-1][1:]
                else:
                    continue
                parts.pop(i)
                break
            else:
                break  # cannot close: drop it
        if key(ring[0]) == key(ring[-1]) and len(ring) >= 4:
            rings.append(ring[:-1])
    return rings


def ring_area(r):
    return sum(r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1] for i in range(len(r))) / 2


def enc(pts):
    out = []
    for x, y in pts:
        out += [round(x * 10), round(y * 10)]
    return out


def main():
    els = json.load(open(SRC))["elements"]
    areas, lines, points = [], [], []

    def geom_pts(g):
        return [proj(p["lat"], p["lon"]) for p in g if p]

    for e in els:
        t = e.get("tags", {})
        if not t:
            continue
        if e["type"] == "node":
            name = t.get("name")
            kind = None
            if t.get("natural") == "peak":
                kind = "peak"
            elif t.get("natural") == "saddle":
                kind = "saddle"
            elif t.get("tourism") == "alpine_hut":
                kind = "hut"
            elif t.get("place") in ("village", "hamlet", "isolated_dwelling", "locality"):
                kind = t["place"]
            if kind and name:
                x, y = proj(e["lat"], e["lon"])
                if X0 <= x <= X1 and Y0 <= y <= Y1:
                    points.append({"k": kind, "n": name, "e": t.get("ele"), "x": round(x * 10), "y": round(y * 10)})
            continue

        geom = e.get("geometry")
        if e["type"] == "way" and geom:
            pts = geom_pts(geom)
            closed = e["nodes"][0] == e["nodes"][-1]
            at = area_tag(t) if closed and t.get("area") != "no" else None
            if at:
                r = clip_ring(pts[:-1], CLIP)
                if len(r) >= 3:
                    areas.append({"t": at, "r": [enc(r)], "a": abs(ring_area(r))})
                if t.get("tourism") == "alpine_hut" and t.get("name"):
                    cx = sum(p[0] for p in pts) / len(pts); cy = sum(p[1] for p in pts) / len(pts)
                    points.append({"k": "hut", "n": t["name"], "e": t.get("ele"), "x": round(cx * 10), "y": round(cy * 10)})
            lt = line_tag(t)
            if lt and not (at and lt.startswith("highway")):
                for run in clip_line(pts, CLIP):
                    lines.append({"t": lt, "p": enc(run), "n": t.get("name"), "ref": t.get("ref")})
        elif e["type"] == "relation" and t.get("type") == "multipolygon":
            at = area_tag(t)
            if not at:
                continue
            outer = stitch([geom_pts(m["geometry"]) for m in e["members"] if m.get("geometry") and m.get("role") != "inner"])
            inner = stitch([geom_pts(m["geometry"]) for m in e["members"] if m.get("geometry") and m.get("role") == "inner"])
            rings = [clip_ring(r, CLIP) for r in outer + inner]
            rings = [r for r in rings if len(r) >= 3]
            if rings:
                a = sum(abs(ring_area(clip_ring(r, CLIP) or [(0, 0)])) for r in outer) - sum(abs(ring_area(r)) for r in inner)
                areas.append({"t": at, "r": [enc(r) for r in rings], "a": a})

    areas.sort(key=lambda a: (AREA_RANK.get(a["t"], 5), -a["a"]))
    for a in areas:
        del a["a"]
    for l in lines:
        for k in ("n", "ref"):
            if l[k] is None:
                del l[k]
    for p in points:
        if p["e"] is None:
            del p["e"]

    data = {"bounds": [round(X0 * 10), round(Y0 * 10), round(X1 * 10), round(Y1 * 10)],
            "origin": [LAT0, LON0], "areas": areas, "lines": lines, "points": points}
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text("// Generated by scripts/build_map_data.py from " + SRC.name + ". Units: decimetres.\n"
                   "window.MAP_DATA = " + json.dumps(data, separators=(",", ":"), ensure_ascii=False) + ";\n")
    print(f"{len(areas)} areas, {len(lines)} lines, {len(points)} points -> "
          f"{OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KiB)")


if __name__ == "__main__":
    main()
