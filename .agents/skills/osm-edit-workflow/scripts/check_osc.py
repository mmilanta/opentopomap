#!/usr/bin/env python3
"""Offline structural audit of local OSC proposals with unique IDs across parts."""
import argparse
import hashlib
import json
from collections import Counter, defaultdict
from decimal import Decimal
from pathlib import Path
from xml.etree import ElementTree as ET

KINDS = ("node", "way", "relation")


def require(ok, why):
    if not ok:
        raise ValueError(why)


def identity(obj):
    k = obj.tag, int(obj.attrib["id"])
    require(k[0] in KINDS and k[1], f"invalid object {k}")
    return k


def refs(obj):
    for child in obj:
        if child.tag == "nd" and obj.tag == "way":
            yield "node", int(child.attrib["ref"])
        elif child.tag == "member" and obj.tag == "relation":
            yield child.attrib["type"], int(child.attrib["ref"])
        elif child.tag != "tag":
            raise ValueError(f"unexpected {child.tag} in {identity(obj)}")


class StoneReview:
    """Track closed stone ways used directly as vegetation outers in the supplied graph."""

    def __init__(self):
        self.stones = set()
        self.outers = {}

    def update(self, obj, deleted=False):
        if obj.tag not in ("way", "relation"):
            return
        oid = int(obj.attrib["id"])
        tags = {} if deleted else {t.get("k"): t.get("v") for t in obj.findall("tag")}
        if obj.tag == "way":
            self.stones.discard(oid)
            if tags.get("natural") == "stone":
                nodes = obj.findall("nd")
                if len(nodes) >= 4 and nodes[0].get("ref") == nodes[-1].get("ref"):
                    self.stones.add(oid)
            return

        self.outers.pop(oid, None)
        if tags.get("type") != "multipolygon":
            return
        if tags.get("landuse") == "forest":
            cover = "landuse=forest"
        elif tags.get("natural") in ("wood", "scrub"):
            cover = "natural=" + tags["natural"]
        else:
            return
        self.outers[oid] = (cover, {int(m.attrib["ref"]) for m in obj.findall("member")
                                   if m.get("type") == "way" and m.get("role") == "outer"})

    def candidates(self):
        return {(way, relation, cover) for relation, (cover, members) in self.outers.items()
                for way in members & self.stones}

    def changes_since(self, before):
        after = self.candidates()
        findings = []
        for match in sorted(before | after):
            way, relation, cover = match
            status = "retained"
            if match not in before:
                status = "added"
            elif match not in after:
                status = "removed"
            findings.append(dict(way=way, relation=relation, cover=cover, status=status))
        return findings


def snapshot(path, review):
    versions, users = {}, defaultdict(set)
    root = ET.parse(path).getroot()
    require(root.tag == "osm", "supply pre-edit OSM XML for --base")
    for obj in root:
        if obj.tag not in KINDS or obj.get("visible") == "false":
            continue
        k = identity(obj)
        require(k[1] > 0 and k not in versions and "action" not in obj.attrib,
                f"expected unique, published objects in base at {k}")
        versions[k] = int(obj.attrib["version"])
        review.update(obj)
        for r in refs(obj):
            users[r].add(k)
    return versions, users


def record(action, conditional, obj, max_nodes):
    k = identity(obj)
    version = int(obj.get("version", "0"))
    require((k[1] < 0 and version == 0) if action == "create"
            else (k[1] > 0 and version > 0), f"{action} ID/version {k}")
    children = list(refs(obj))
    tags = obj.findall("tag")
    require(len({t.attrib["k"] for t in tags}) == len(tags) and
            all(t.get("k") and t.get("v") is not None for t in tags), f"bad tags {k}")
    if action != "delete":
        if k[0] == "node":
            for axis, bound in (("lat", 90), ("lon", 180)):
                x = Decimal(obj.attrib[axis])
                require(x.is_finite() and abs(x) <= bound and x*10**7 == int(x*10**7),
                        f"coordinate bounds or precision {k}")
        elif k[0] == "way":
            require(2 <= len(children) <= max_nodes and
                    all(x != y for x, y in zip(children, children[1:])), f"way nodes {k}")
        else:
            require(children, f"empty relation {k}")
    return (action, conditional, ET.canonicalize(ET.tostring(obj), strip_text=True)), children


def audit(paths, args, limit):
    seen, removed, outgoing = {}, set(), {}
    review = StoneReview()
    versions, users = snapshot(args.base, review) if args.base else ({}, defaultdict(set))
    files = []
    for path in paths:
        raw = path.read_bytes()
        root = ET.fromstring(raw)
        require(root.tag == "osmChange" and root.get("version") == "0.6",
                f"expected osmChange 0.6 in {path}")
        local, counts, deleting = set(), Counter(), set()
        before = review.candidates()
        multipolygon_sizes = []
        for section in root:
            action = section.tag
            guard = "if-unused" in section.attrib
            require(action in ("create", "modify", "delete") and
                    (not guard or action == "delete"), f"bad section in {path}")
            for obj in section:
                k = identity(obj)
                require(k not in seen, f"repeated object {k} in {path}")
                sig, children = record(action, guard, obj, args.max_way_nodes)
                if args.base:
                    review.update(obj, deleted=action == "delete")
                if args.base and k[1] > 0:
                    require(versions.get(k) == int(obj.attrib["version"]),
                            f"missing or stale base object {k}")
                if action == "delete":
                    deleting.add(k)
                    if k[0] == "node" and not guard:
                        require(args.allow_required_node_delete, f"unconditional node delete {k}")
                else:
                    if k[0] == "relation" and any(
                        t.get("k") == "type" and t.get("v") == "multipolygon"
                        for t in obj.findall("tag")
                    ):
                        size = len(children)
                        multipolygon_sizes.append(size)
                        maximum = args.max_multipolygon_members
                        require(maximum is None or size <= maximum,
                                f"multipolygon relation/{k[1]} has {size} members "
                                f"(maximum {maximum}) in {path}")
                    for r in children:
                        require(r[0] in KINDS and r[1] and r not in removed and r not in deleting,
                                f"invalid/deleted reference {r} from {k}")
                        if r[1] < 0:
                            require(r in local, f"unresolved or out-of-order placeholder {r} in {k}")
                        elif args.base:
                            require(r in versions, f"missing base reference {r} in {k}")
                        users[r].add(k)
                    outgoing[k] = set(children)
                seen[k] = sig
                local.add(k)
                counts[action + "_" + k[0]] += 1
        require(local and (not limit or len(local) <= limit), f"empty or oversized {path} ({len(local)})")
        removed.update(deleting)
        for k in deleting:
            for parent in users[k] - removed:
                require(parent in outgoing and k not in outgoing[parent],
                        f"planned deletion {k} still referenced by {parent} after {path}")
        files.append(dict(file=str(path), count=len(local), actions=counts,
                          stone_outer_review=review.changes_since(before) if args.base else None,
                          multipolygons=len(multipolygon_sizes),
                          largest_multipolygon_members=max(multipolygon_sizes, default=0),
                          sha256=hashlib.sha256(raw).hexdigest()))
    return seen, files


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("files", nargs="+", type=Path, help="one proposal or ordered parts")
    cli.add_argument("--base", type=Path, help="complete pre-edit OSM XML with parents")
    cli.add_argument("--combined", type=Path, help="compare original OSC with ordered parts")
    cli.add_argument("--limit", type=int, help="maximum operations per part")
    cli.add_argument("--max-way-nodes", type=int, default=2000)
    cli.add_argument("--max-multipolygon-members", type=int,
                     help="reject created or modified multipolygons above this member count")
    cli.add_argument("--allow-required-node-delete", action="store_true",
                     help="permit explicitly reviewed unconditional node deletions")
    args = cli.parse_args()
    if args.max_multipolygon_members is not None and args.max_multipolygon_members < 1:
        cli.error("--max-multipolygon-members must be positive")
    try:
        actual, files = audit(args.files, args, args.limit)
        if args.combined:
            expected, _ = audit([args.combined], args, None)
            require(actual.keys() == expected.keys(), "combined and parts cover different object IDs")
            for k in actual:
                require(actual[k] == expected[k], f"action, deletion guard or payload changed for {k}")
        print(json.dumps(dict(objects=len(actual), files=files, compared=bool(args.combined),
                              base_checked=bool(args.base), live_checked=False, geometry_checked=False), indent=2))
    except (ValueError, KeyError, ET.ParseError, OSError, ArithmeticError) as error:
        cli.error(str(error))


if __name__ == "__main__":
    main()
