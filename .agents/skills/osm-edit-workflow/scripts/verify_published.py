#!/usr/bin/env python3
"""Compare a local OSC with a downloaded OSM changeset. No network requests."""
import argparse
import json
from collections import Counter
from decimal import Decimal
from xml.etree import ElementTree as ET
from check_osc import identity, refs, require, KINDS


def load(path, changeset=None):
    root = ET.parse(path).getroot()
    require(root.tag == "osmChange", f"expected osmChange in {path}")
    objects = {}
    for section in root:
        require(section.tag in ("create", "modify", "delete"), "unknown action")
        for obj in section:
            k = identity(obj)
            require(k not in objects, f"repeated {k}, compare individual transactions manually")
            if changeset is not None:
                require(obj.get("changeset") == str(changeset) and k[1] > 0, f"wrong changeset for {k}")
                require(obj.get("visible") == ("false" if section.tag == "delete" else "true"),
                        f"unexpected visibility for {k}")
            else:
                require((k[1] < 0) == (section.tag == "create"), f"wrong local ID {k}")
            objects[k] = section.tag, obj
    require(objects, "empty change file")
    return objects


def signature(obj, mapping):
    tags = tuple(sorted((t.attrib["k"], t.attrib["v"]) for t in obj.findall("tag")))
    if obj.tag == "node":
        return tags, Decimal(obj.attrib["lat"]), Decimal(obj.attrib["lon"])
    members = []
    for r, child in zip(refs(obj), (c for c in obj if c.tag in ("nd", "member"))):
        require(r[1] > 0 or r in mapping, f"unresolved {r}, supply the matching diffResult")
        members.append((r[0], mapping.get(r, r[1]), child.get("role", "")))
    return tags, tuple(members)


def compare(args):
    require(args.changeset > 0, "expected a positive changeset ID")
    local = load(args.proposal)
    remote = load(args.download, args.changeset)
    mapping = {}
    if args.result:
        root = ET.parse(args.result).getroot()
        require(root.tag == "diffResult", "expected diffResult")
        for obj in root:
            k = obj.tag, int(obj.attrib["old_id"])
            if k[1] < 0:
                require(k in local and k not in mapping, f"unexpected diffResult key {k}")
                mapping[k] = int(obj.attrib["new_id"])
    else:
        for kind in KINDS:
            available = {}
            for k, (op, obj) in remote.items():
                if k[0] == kind and op == "create":
                    sig = signature(obj, {})
                    require(sig not in available, f"ambiguous {kind} creations, supply diffResult")
                    available[sig] = k[1]
            for k, (op, obj) in local.items():
                if k[0] == kind and op == "create":
                    sig = signature(obj, mapping)
                    require(sig in available, f"no unique match for {k}")
                    mapping[k] = available.pop(sig)
    matched = set()
    for k, (action, obj) in local.items():
        target = k[0], mapping.get(k, k[1])
        require(target in remote and target not in matched, f"missing or duplicate {target}")
        actual, published = remote[target]
        require(action == actual, f"wrong action for {target}")
        require(int(obj.get("version", "0")) + 1 == int(published.attrib["version"]),
                f"wrong version for {target}")
        if action != "delete":
            require(signature(obj, mapping) == signature(published, {}), f"changed payload for {target}")
        matched.add(target)
    require(matched == remote.keys(), "unexpected additional published objects")
    return dict(changeset=args.changeset, matched=len(matched),
                actions=Counter(op for op, _ in local.values()),
                created_ids={f"{t}/{i}": n for (t, i), n in sorted(mapping.items())})


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("proposal")
    cli.add_argument("download")
    cli.add_argument("--changeset", required=True, type=int)
    cli.add_argument("--result", help="original diffResult XML for ambiguous creations")
    try:
        print(json.dumps(compare(cli.parse_args()), indent=2))
    except (ValueError, KeyError, ET.ParseError, OSError, ArithmeticError) as error:
        cli.error(str(error))
