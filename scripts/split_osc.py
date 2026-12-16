#!/usr/bin/env python3
"""Offline split of a reviewed Latemar change file, with one final join.

No HTTP client or credentials. Run with --help for the two local steps.
"""
import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree as ET


def identity(obj):
    return obj.tag, int(obj.attrib['id'])


def references(obj):
    for child in obj:
        if child.tag in ('nd', 'member'):
            yield child, (child.get('type', 'node'), int(child.attrib['ref']))


def load(path):
    root = ET.parse(path).getroot()
    if root.tag != 'osmChange' or any(a.tag not in ('create', 'modify') for a in root):
        raise ValueError('Expected create/modify OsmChange')
    result = {}
    for action in root:
        for e in action:
            k = identity(e)
            if k in result or (k[1] < 0) != (action.tag == 'create') or not k[1]:
                raise ValueError('Invalid object ' + str(k))
            result[k] = e
    return result


def write(path, objects):
    root = ET.Element('osmChange', version='0.6', generator='OpenbergMap')
    for action in ('create', 'modify'):
        group = [o for k, o in objects.items() if (k[1] < 0) == (action == 'create')]
        if group:
            group.sort(key=lambda o: (('node', 'way', 'relation').index(o.tag), int(o.get('id'))))
            ET.SubElement(root, action).extend(group)
    ET.indent(root)
    ET.ElementTree(root).write(path, encoding='utf-8', xml_declaration=True)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def cells(nodes, depth=0):
    if len(nodes) <= 8000:
        return [nodes]
    axis = ('lon', 'lat')[depth % 2]
    nodes.sort(key=lambda e: (float(e.attrib[axis]), int(e.attrib['id'])))
    mid = len(nodes)//2
    return cells(nodes[:mid], depth+1) + cells(nodes[mid:], depth+1)


def plan(db):
    """Keep a new feature with its dependencies unless they span previous files.
    All modifications to existing cover remain together in the final transaction.
    """
    cells_by_id = {identity(n): i for i, group in enumerate(cells(
        [e for (kind, n), e in db.items() if n < 0 and kind == 'node'])) for n in group}
    placed, sizes = {}, Counter()

    def closure(k):
        result = {k}
        for _, child in references(db[k]):
            if child[1] >= 0:
                if child in db:
                    return set()
            elif child[0] == 'node':
                result.add(child)
            elif child[0] == 'way':
                deps = closure(child)
                if not deps:
                    return set()
                result.update(deps)
            else:
                raise ValueError('Nested relation')
        return result

    def place(group):
        existing = {placed[k] for k in group if k in placed}
        if len(existing) > 1:
            return
        votes = Counter(cells_by_id[k] for k in group if k in cells_by_id)
        if not existing and not votes:
            return
        slot = next(iter(existing)) if existing else min(votes, key=lambda j: (-votes[j], j))
        extra = group.difference(placed)
        if sizes[slot] + len(extra) <= 9800:
            sizes[slot] += len(extra)
            placed.update(dict.fromkeys(extra, slot))

    roots = [(k, closure(k)) for k, o in db.items() if k[1] < 0 and o.find('tag') is not None]
    for _, group in sorted(roots, key=lambda x: (-len(x[1]), x[0])):
        place(group)
    # Where one relation exceeds the entire API limit, pre-stage just the
    # longest boundary ways needed to fit the join. Never split a way.
    support = [(k, closure(k)) for k in db if k[0] == 'way' and k[1] < 0 and k not in placed]
    for _, group in sorted(support, key=lambda x: (-len(x[1].difference(placed)), x[0])):
        if len(db) - len(placed) <= 9500:
            break
        place(group)
    slots = {slot: {} for slot in sorted(sizes)}
    join = {}
    for k, obj in db.items():
        (slots[placed[k]] if k in placed else join)[k] = obj
    if len(join) > 10000:
        raise ValueError('Final join exceeds API limit')
    return list(slots.values()), join


def dependencies(group):
    return {c for e in group.values() for _, c in references(e) if c[1] < 0 and c not in group}


def split(source, seed, dest):
    db, terrain = load(source), load(seed)
    for k, o in terrain.items():
        if ET.canonicalize(ET.tostring(db.pop(k)), strip_text=True) != ET.canonicalize(ET.tostring(o), strip_text=True):
            raise ValueError('Seed mismatch')
    groups, final = plan(db)
    parts = [('01-terrain.osc', terrain)]
    parts += [(f'{i:02d}-cover.osc', g) for i, g in enumerate(groups, 2)]
    pending = f'pending/{len(parts)+1:02d}-join.osc'
    if any(dependencies(group) or len(group) > 10000 for _, group in parts):
        raise ValueError('Unexpected cross-file reference')
    needed = dependencies(final)
    if not needed.issubset(db):
        raise ValueError('Unknown dependency')
    dest.mkdir(parents=True, exist_ok=True)
    (dest/'pending').mkdir(exist_ok=True)
    (dest/'results').mkdir(exist_ok=True)
    manifest = dict(source_sha256=digest(source), files=[], pending=pending)
    for name, group in [*parts, (pending, final)]:
        path = dest/name
        write(path, group)
        ns = [o for o in group.values() if o.tag == 'node']
        bounds = [f(o.get(axis) for o in ns) for f in (min, max) for axis in ('lon','lat')] if ns else []
        manifest['files'].append(dict(file=name, count=len(group), sha256=digest(path),
                                      needed=len(needed.intersection(group)), bounds=bounds))
    (dest/'manifest.json').write_text(json.dumps(manifest, indent=2)+'\n')
    print(len(parts)+1, 'files,', len(final), 'objects in final join,', len(needed), 'references to resolve')


def resolve(folder, output):
    info = json.loads((folder/'manifest.json').read_bytes())
    mapping, assigned = {}, set()
    for part in info['files']:
        path = folder/part['file']
        if digest(path) != part['sha256']:
            raise ValueError('Part changed since split: ' + str(path))
        if not part['needed']:
            continue
        expected = {k for k in load(path) if k[1] < 0}
        result = folder/'results'/(path.stem + '.xml')
        if not result.is_file():
            raise ValueError('Missing diffResult: ' + str(result))
        root = ET.parse(result).getroot()
        if root.tag != 'diffResult':
            raise ValueError('Expected OSM diffResult')
        for item in root:
            k = item.tag, int(item.attrib['old_id'])
            new = item.tag, int(item.attrib['new_id'])
            if k not in expected or new[1] <= 0 or new in assigned:
                raise ValueError('Unexpected or duplicate object in ' + str(result))
            expected.remove(k)
            assigned.add(new)
            mapping[k] = new[1]
        if expected:
            raise ValueError('Incomplete diffResult: ' + str(result))
    final = load(folder/info['pending'])
    if not dependencies(final).issubset(mapping):
        raise ValueError('Unresolved dependencies')
    for obj in final.values():
        for el, k in references(obj):
            if k in mapping:
                el.set('ref', str(mapping[k]))
    if dependencies(final):
        raise ValueError('Dangling references')
    if output.exists():
        raise FileExistsError(output)
    write(output, final)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest='action', required=True)
    for action, names in [('split', ['source', 'seed', 'folder']), ('resolve', ['folder', 'output'])]:
        sub = commands.add_parser(action)
        for name in names:
            sub.add_argument(name, type=Path)
    args = cli.parse_args()
    if args.action == 'split':
        split(args.source, args.seed, args.folder)
    else:
        resolve(args.folder, args.output)
