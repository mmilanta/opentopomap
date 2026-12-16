#!/usr/bin/env python3
"""Make a disposable cache of unmodified OSM terrain features from an XML extract."""
import argparse
import json
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree

CACHE = Path(__file__).resolve().parents[1] / "latemar" / "cache" / "landforms.json"


def features(path):
    nodes = {}
    for _, el in ElementTree.iterparse(path):
        if el.tag not in ("node", "way", "relation"):
            continue
        if el.tag == "node":
            nodes[el.get("id")] = [float(el.get("lon")), float(el.get("lat"))]
        tags = {tag.get("k"): tag.get("v") for tag in el.findall("tag")}
        kind = tags.get("natural")
        if el.tag == "node" and kind in ("peak", "saddle"):
            coords = nodes[el.get("id")]
        elif el.tag == "way" and kind in ("cliff", "ridge", "arete") and tags.get("area") != "yes":
            coords = [nodes.get(nd.get("ref")) for nd in el.findall("nd")]
            if len(coords) < 2 or None in coords:
                el.clear()
                continue
        else:
            el.clear()
            continue
        yield {"id": el.tag + "/" + el.get("id"), "version": int(el.get("version")),
               "kind": kind, "coordinates": coords, "name": tags.get("name"), "ele": tags.get("ele")}
        el.clear()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extract", type=Path)
    args = parser.parse_args()
    items = list(features(args.extract))
    print(Counter(f["kind"] for f in items))
    CACHE.parent.mkdir(exist_ok=True)
    CACHE.write_text(json.dumps(items, ensure_ascii=False, separators=(",", ":")) + "\n")
