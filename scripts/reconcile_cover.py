#!/usr/bin/env python3
"""Compile legacy polygon edits against complete OSM objects. Requires Shapely >= 2.1."""
import argparse
import json
from collections import Counter, defaultdict
from itertools import pairwise
from pathlib import Path
from xml.etree import ElementTree as ET

import shapely as geo
from shapely.geometry import MultiLineString, Polygon, shape

from map_store import encode

TAGS = {f'cover={name}': 'natural=' + name.replace('-', '_')
        for name in ('grassland', 'scrub', 'scree', 'bare-rock', 'shingle', 'water')}
TAGS['cover=forest'] = 'landuse=forest'
COVERS = set(TAGS.values()) | {'natural=wood', 'natural=heath', 'natural=fell', 'natural=wetland',
          'natural=stone', 'natural=sand', 'natural=glacier', 'landuse=meadow', 'landuse=grass',
          'landuse=orchard', 'landuse=farmland', 'landuse=vineyard', 'landuse=quarry'}
SCALE = 10**7


def key(element):
    return f"{element['type']}/{element['id']}"


def parse(el):
    data = dict(type=el.tag, id=int(el.get('id')), version=int(el.get('version')))
    tags = {t.get('k'): t.get('v') for t in el.findall('tag')}
    if tags:
        data['tags'] = tags
    if el.tag == 'node':
        data.update(lon=float(el.get('lon')), lat=float(el.get('lat')))
    elif el.tag == 'way':
        data['nodes'] = [int(n.get('ref')) for n in el.findall('nd')]
    else:
        data['members'] = [dict(type=m.get('type'), ref=int(m.get('ref')), role=m.get('role')) for m in el.findall('member')]
    return data


def read_xml(path):
    objects = {}
    for _, el in ET.iterparse(path):
        if el.tag in ('node', 'way', 'relation'):
            item = parse(el)
            objects[key(item)] = item
            el.clear()
    return objects


def xy(node):
    return round(node['lon'] * SCALE), round(node['lat'] * SCALE)


def ways(record):
    if record['type'] == 'way':
        return [record['id']]
    if not all(m['type'] == 'way' and m['role'] in ('outer', 'inner') for m in record['members']):
        raise ValueError('Unsupported members in ' + key(record))
    return [m['ref'] for m in record['members']]


def geometry(db, record):
    paths = [[xy(db[f'node/{n}']) for n in db[f'way/{w}']['nodes']] for w in ways(record)]
    if record['type'] == 'way':
        if paths[0][0] != paths[0][-1]:
            raise ValueError('Open polygon ' + key(record))
        return Polygon(paths[0])
    return geo.build_area(MultiLineString(paths))


def cover(record):
    tags = record.get('tags', {})
    return next((k + '=' + v for k, v in tags.items() if k + '=' + v in COVERS), None)


def scaled(p):
    return geo.set_precision(geo.transform(p, lambda a: a * SCALE), 1)


def partition(db, edits, included):
    """Node all survey and reference rings once, in the API's integer coordinate grid."""
    originals, manual, patches, deferred = {}, {}, {}, {}
    for e in edits:
        if e['id'] in included:
            continue
        if e['op'] == 'modify':
            refs = [(e['id'], e['before'], e['version'])]
            manual[e['id']] = e['after']
        elif e['op'] == 'paint':
            refs = e['before']
            if e['after'] not in TAGS:
                deferred[e['id']] = 'Confirm boulder' if e['after'] == 'cover=stone' else 'Ambiguous survey class'
                continue
            p = scaled(shape(e['geometry']))
            if p.is_empty:
                deferred[e['id']] = 'Below OSM precision'
                continue
            patches[e['id']] = p
        else:
            raise ValueError('Unsupported legacy record ' + e['id'])
        for ref, tag, version in refs:
            obj = db[ref]
            if obj['version'] != version or any(obj['tags'].get(k) != v for k, v in
                    (pair.split('=') for pair in tag.split('+'))):
                raise ValueError('Changed OSM object ' + ref)
            if ref not in originals:
                p = geometry(db, obj)
                if p.is_empty or not p.is_valid:
                    raise ValueError('Invalid source geometry ' + ref)
                originals[ref] = p
    # Include other complete nearby areas as masks, even where before was empty.
    # The survey crop didn't necessarily include every tagged inner ring.
    footprint = geo.box(*geo.total_bounds(list(patches.values())))
    other = {}
    for k, obj in db.items():
        if obj['type'] == 'node' or k in originals or not cover(obj):
            continue
        if obj['type'] == 'way' and obj['nodes'][0] != obj['nodes'][-1]:
            continue
        if obj['type'] == 'relation' and obj['tags'].get('type') != 'multipolygon':
            continue
        try:
            p = geometry(db, obj)
        except (ValueError, KeyError):
            continue
        if p.is_valid and footprint.intersects(p):
            other[k] = p
    blocked = {k for k in originals if {'water', 'wetland', 'leisure', 'name'} & db[k]['tags'].keys()
               or cover(db[k]) in ('natural=water', 'natural=wetland')}
    masks = {**other, **{k: originals[k] for k in blocked}}
    parts = list(originals.values()) + list(patches.values()) + list(other.values())
    network = geo.union_all(geo.boundary(parts), grid_size=1)
    faces = geo.get_parts(geo.polygonize(geo.get_parts(network)))
    pts = geo.STRtree(geo.point_on_surface(faces))

    def memberships(layer):
        keys = list(layer)
        hits = defaultdict(list)
        for j, i in zip(*pts.query(list(layer.values()), predicate='contains')):
            hits[i].append(keys[j])
        return hits

    owners, changes, protect = map(memberships, (originals, patches, masks))
    by_id = {e['id']: e for e in edits}
    groups, who, applied = defaultdict(list), defaultdict(set), Counter()
    # Each changed reference keeps its external boundary, including every
    # unchanged outer and hole beyond the survey. Only the interiors are split.
    for i, face in enumerate(faces):
        old = sorted(owners[i])
        selected = None
        for patch in changes[i]:
            refs = {r[0] for r in by_id[patch]['before']}
            if set(old) != refs:
                deferred[patch] = 'Reference boundary mismatch'
            elif protect[i]:
                deferred[patch] = 'Protected or additional OSM cover'
            elif set(old) & manual.keys():
                deferred[patch] = 'Superseded by explicit edit'
            elif selected:
                deferred[patch] = 'Overlap with earlier survey'
            else:
                selected = patch
        if selected:
            # Only one owner for a changed face even if several sources overlapped.
            tag = TAGS[by_id[selected]['after']]
            group = (tuple(old), tag)
            groups[group].append(face)
            who[group].add(selected)
            applied[selected] += face.area
        else:
            if old and not blocked.intersection(old):
                k = min(old, key=lambda ref: (ref not in manual, originals[ref].area))
                groups[tuple(old), manual.get(k, cover(db[k]))].append(face)
    for k in patches:
        if not applied[k]:
            deferred.setdefault(k, 'Below OSM precision')
        elif k in deferred:
            if patches[k].area - applied[k] < 0.0001 * SCALE**2 / 8.55e9:
                del deferred[k]
            else:
                deferred[k] = 'Partial · ' + deferred[k]
    active = set(manual)
    for owners, tag in who:
        active.update(owners)
    result = []
    for (owners, tag), pieces in groups.items():
        if owners and not set(owners) & active:
            continue
        merged = geo.coverage_union_all(pieces)
        if not merged.is_valid:
            raise ValueError(str((owners, tag, geo.is_valid_reason(merged))))
        for component in geo.get_parts(merged):
            result.append((owners, tag, component))
    print('Active OSM areas', len(active), 'Output components', len(result), 'Exceptions', Counter(deferred.values()), flush=True)
    return active, result, deferred, originals


def edge(a, b):
    return (a, b) if a < b else (b, a)


def compact(components):
    # Merge interpolation slivers into a mapped neighbour with the longest
    # common edge. Never cross an original OSM ownership boundary.
    from math import dist
    owner = {}
    adjacent = defaultdict(Counter)
    for i, (ks, tag, p) in enumerate(components):
        for ring in geo.get_rings(p):
            for a, b in pairwise(ring.coords):
                j = owner.setdefault((ks, edge(a, b)), i)
                if i != j:
                    adjacent[i][j] += dist(a, b)
                    adjacent[j][i] += dist(a, b)
    mapped = [t for _, t, _ in components]
    for i in sorted(range(len(components)), key=lambda j: components[j][2].area, reverse=True):
        ks, tag, p = components[i]
        if p.area * .0000855 >= 5:
            continue
        candidates = [(length, j) for j, length in adjacent[i].items() if components[j][2].area > p.area]
        if candidates:
            mapped[i] = mapped[max(candidates)[1]]
    merged = defaultdict(list)
    for (ks, tag, p), new in zip(components, mapped):
        merged[ks, new].append(p)
    return [(ks, tag, p) for (ks, tag), parts in merged.items()
            for p in geo.get_parts(geo.coverage_union_all(parts))]


def paths(labels, points):
    """Split a cyclic ring into runs of equal labels."""
    starts = [i for i, label in enumerate(labels) if labels[i - 1] != label]
    if not starts:
        yield labels[0], points
        return
    for i, j in pairwise(starts + [starts[0]]):
        yield labels[i], points[i:j+1] if i < j else points[i:] + points[1:j+1]


def canonical(ns):
    if ns[0] != ns[-1]:
        return min(tuple(ns), tuple(reversed(ns)))
    i = ns.index(min(ns))
    loop = ns[i:] + ns[1:i+1]
    return min(tuple(loop), tuple(reversed(loop)))


class Graph:
    def __init__(self, db, active, parts, start):
        self.db = db
        self.parts = parts
        self.active = active
        self.next_id = start
        self.out = {}
        self.by_path = {}
        self.rings = {}
        self.edges = defaultdict(set)
        self.coords = {}
        self.segments = {}
        self.used_ways = sorted({w for k in active for w in ways(db[k])})
        self.external = {m['ref'] for k, obj in db.items() if obj['type'] == 'relation' and k not in active
                         for m in obj['members'] if m['type'] == 'way'}
        for w in self.used_ways:
            for n in db[f'way/{w}']['nodes']:
                pos = xy(db[f'node/{n}'])
                if self.coords.setdefault(pos, n) != n:
                    raise ValueError('Duplicate OSM node at ' + str(pos))
        for i, (_, _, p) in enumerate(parts):
            for j, ring in enumerate(geo.get_rings(p)):
                ns = [self.node(pt) for pt in ring.coords]
                self.rings[i, j] = ns
                for u, v in pairwise(ns):
                    self.edges[edge(u, v)].add((i, j))
        self.positions = {v: k for k, v in self.coords.items()}

    def fresh(self):
        n = self.next_id
        self.next_id -= 1
        return n

    def put(self, kind, i, tags, **attrs):
        k = f'{kind}/{i}'
        item = dict(type=kind, id=i, version=self.db[k]['version'] if i > 0 else 0, **attrs)
        if tags:
            item['tags'] = tags
        if item != self.db.get(k):
            self.out[k] = item
        else:
            self.out.pop(k, None)
        return item

    def node(self, pt):
        if pt not in self.coords:
            n = self.coords[pt] = self.fresh()
            self.put('node', n, {}, lon=pt[0]/SCALE, lat=pt[1]/SCALE)
        return self.coords[pt]

    def remember(self, w, ns, tags):
        self.put('way', w, tags, nodes=ns)
        self.by_path[canonical(ns)] = w

    def reuse(self):
        # Project new junctions back onto their source edges. Snap-rounding
        # can offset an intersection by up to half a unit on each axis.
        segments = {edge(u, v) for w in self.used_ways
                    for u, v in pairwise(self.db[f'way/{w}']['nodes']) if edge(u, v) not in self.edges}
        coords = list(self.coords)
        index = geo.STRtree(geo.points(coords))
        expanded = {}
        for u, v in sorted(segments):
            line = geo.LineString([self.positions[u], self.positions[v]])
            hits = index.query(line, predicate='dwithin', distance=.72)
            mids = sorted((line.project(index.geometries[i]), self.coords[coords[i]]) for i in hits
                          if self.coords[coords[i]] not in (u, v))
            expanded[u, v] = [u, *(n for _, n in mids), v]
        candidates = []
        for w in self.used_ways:
            k = f'way/{w}'
            obj = self.db[k]
            seq = obj['nodes']
            ns = [seq[0]]
            for u, v in pairwise(seq):
                segment = expanded.get(edge(u, v))
                ns.extend((segment if u < v else segment[::-1])[1:] if segment else [v])
            labels = [tuple(sorted(self.edges.get(edge(u, v), ()))) for u, v in pairwise(ns)]
            fixed = w in self.external or (obj.get('tags') and k not in self.active)
            tags = obj.get('tags', {}) if k not in self.active else {}
            if fixed:
                self.remember(w, ns, tags)
                if not labels[0] or len(set(labels)) > 1:
                    continue
            if ns[0] == ns[-1]:
                runs = list(paths(labels, ns))
            else:
                starts = [0] + [i for i in range(1, len(labels)) if labels[i-1] != labels[i]] + [len(labels)]
                runs = [(labels[i], ns[i:j+1]) for i, j in pairwise(starts)]
            candidates.append((not fixed, len(runs), w, tags, runs))
        for flexible, _, w, tags, runs in sorted(candidates):
            for labels, run in sorted(runs, key=lambda x: -len(x[1])):
                if not labels or len(run) > 2000 or any(edge(u, v) in self.segments for u, v in pairwise(run)):
                    continue
                self.remember(w, run, tags)
                for u, v in pairwise(run):
                    self.segments[edge(u, v)] = w
                break
            else:
                if flexible:
                    raise ValueError(f'Cannot preserve way/{w}')

    def ring(self, ns):
        exact = self.by_path.get(canonical(ns))
        if exact:
            return [exact]
        labels = [self.segments.get(edge(u, v)) for u, v in pairwise(ns)]
        result = []
        for w, run in paths(labels, ns):
            if w:
                orig = self.out.get(f'way/{w}', self.db.get(f'way/{w}'))
                if canonical(run) != canonical(orig['nodes']):
                    raise ValueError(f'Partial member {w}')
                result.append(w)
            else:
                for i in range(0, len(run)-1, 1999):
                    chunk = run[i:i+2000]
                    existing = self.by_path.get(canonical(chunk))
                    if not existing:
                        existing = self.fresh()
                        self.remember(existing, chunk, {})
                    result.append(existing)
        return result

    def assemble(self):
        self.reuse()
        members = defaultdict(list)
        for (i, j), ns in self.rings.items():
            for w in self.ring(ns):
                members[i].append(dict(type='way', ref=w, role='inner' if j else 'outer'))
        # Preserve an existing relation on the remaining cover. Keep its
        # disconnected islands in one relation unless they now carry other tags.
        parents = {}
        assigned = set()
        for k in sorted(self.active, reverse=True):
            options = [i for i, (ks, t, p) in enumerate(self.parts) if k in ks and i not in assigned]
            if not options:
                raise ValueError('Lost original area ' + k)
            best = max(options, key=lambda i: (self.parts[i][1] == cover(self.db[k]), self.parts[i][2].area))
            group = [best]
            if k.startswith('relation'):
                # An island may touch the lip of another shell's hole at one
                # vertex. Keep it separate so ring assemblers cannot attach
                # the much larger hole to that small island.
                holes = {pt for hole in self.parts[best][2].interiors for pt in hole.coords}
                group.extend(i for i in options if i != best and self.parts[i][0] == (k,)
                             and self.parts[i][1] == self.parts[best][1]
                             and holes.isdisjoint(self.parts[i][2].exterior.coords))
            assigned.update(group)
            parents[best] = (k, group)
        self.features = {}
        for i, (_, tag, p) in enumerate(self.parts):
            if i in assigned and i not in parents:
                continue
            k, group = parents.get(i, (None, [i]))
            src = self.db.get(k, {})
            tags = dict(src.get('tags', {}))
            if k:
                tags.pop(cover(src).split('=')[0])
                tags.pop('type', None)
                if tag != cover(src):
                    for name in ('leaf_type', 'leaf_cycle', 'source'):
                        tags.pop(name, None)
            name, value = tag.split('=')
            tags[name] = value
            refs = [m for j in group for m in members[j]]
            w = refs[0]['ref']
            current = self.out.get(f'way/{w}', self.db.get(f'way/{w}'))
            if len(refs) == 1 and src.get('type') != 'relation' and not current.get('tags'):
                obj = self.put('way', w, tags, nodes=current['nodes'])
            else:
                rid = src['id'] if src.get('type') == 'relation' else self.fresh()
                obj = self.put('relation', rid, dict(tags, type='multipolygon'), members=refs)
            self.features[key(obj)] = group


def validate(db, graph):
    # Rebuild from serialized references, including every new hole, then
    # compare the result to the target coverage independently of ring order.
    refs = set()
    polygons = []
    for k, indices in graph.features.items():
        obj = db[k]
        refs.update(ways(obj))
        p = geometry(db, obj)
        expected = geo.coverage_union_all([graph.parts[j][2] for j in indices])
        if not p.is_valid or not p.equals(expected) or cover(obj) != graph.parts[indices[0]][1]:
            raise ValueError('Reconstruction failed for ' + k)
        if obj['type'] == 'relation':
            for w in ways(obj):
                line = geo.LineString([xy(db[f'node/{n}']) for n in db[f'way/{w}']['nodes']])
                if not p.boundary.covers(line):
                    raise ValueError(f'Unused boundary {k}: {w}')
        polygons.extend(geo.get_parts(p))
    if not geo.coverage_is_valid(polygons):
        raise ValueError('Invalid final coverage')
    paths = set()
    for w in refs:
        ns = db[f'way/{w}']['nodes']
        if not 2 <= len(ns) <= 2000 or canonical(ns) in paths:
            raise ValueError(f'Duplicate or invalid way/{w}')
        paths.add(canonical(ns))
    for obj in graph.out.values():
        if obj['type'] == 'way':
            if obj['id'] not in refs | graph.external and not obj.get('tags'):
                raise ValueError('Orphan ' + key(obj))
            if not geo.LineString([xy(db[f'node/{n}']) for n in obj['nodes']]).is_simple:
                raise ValueError('Self intersection ' + key(obj))
    used = {n for w in refs | set(graph.used_ways) for n in db[f'way/{w}']['nodes']}
    if set(graph.coords.values()) - used:
        raise ValueError('Orphan vertex')


def context(db, out):
    needed = {}
    for o in out.values():
        if o['type'] == 'relation':
            for w in ways(o):
                if f'way/{w}' not in out:
                    needed[f'way/{w}'] = db[f'way/{w}']
    for o in [*out.values(), *needed.values()]:
        for n in o.get('nodes', []):
            if f'node/{n}' not in out:
                needed[f'node/{n}'] = db[f'node/{n}']
    return list(needed.values())


def main():
    from osm_change import serialize
    from map_store import revision
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('extract', type=Path, help='Complete, versioned OSM XML')
    parser.add_argument('--source', type=Path, default=Path('data/edits.json'))
    parser.add_argument('--seed', type=Path, help='Earlier checked terrain/stone OSC with matching -manifest.json')
    parser.add_argument('--out', type=Path, default=Path('data/latemar-reconciled'))
    args = parser.parse_args()
    raw = args.source.read_bytes()
    data = json.loads(raw)
    if 'osm' in data or args.source.resolve() == args.out.with_suffix('.json').resolve():
        raise ValueError('Supply a legacy input and a separate output')
    db = read_xml(args.extract)
    seed, included = {}, {}
    if args.seed:
        info = json.loads(args.seed.with_name(args.seed.stem + '-manifest.json').read_bytes())
        if revision(raw) != info['source_sha256'] or revision(args.seed.read_bytes()) != info['osc_sha256']:
            raise ValueError('Seed or input changed. Recheck the terrain and stone selection.')
        seed = read_xml(args.seed)
        included = info['included']
        for k, obj in seed.items():
            if obj['id'] > 0 and obj['version'] != db[k]['version']:
                raise ValueError('Stale seed ' + k)
    active, parts, deferred, originals = partition(db, data['edits'], included)
    parts = compact(parts)
    scraps = [p for ks, _, p in parts if not ks and p.area * .0000855 < 5]
    if scraps:
        parts = [(ks, tag, p) for ks, tag, p in parts if ks or p.area * .0000855 >= 5]
        tiny = geo.STRtree(scraps)
        for edit in data['edits']:
            if edit['op'] == 'paint' and not edit['before'] and edit['id'] not in deferred:
                p = scaled(shape(edit['geometry']))
                if any(p.intersection(scraps[i]).area > 0 for i in tiny.query(p)):
                    deferred[edit['id']] = 'Isolated survey sliver'
    # Checked by hand at the western survey join. A one-unit offset leaves
    # a hairline wedge where two boundaries meet the old crop.
    def snap(coords):
        coords[(coords == (115271301, 463570432)).all(axis=1)] = (115271300, 463570431)
        return coords
    if args.seed and revision(raw) == 'c459acc9c50c43381981c8aa809be9bbf35f2fed57ffdac64e8d44f33e108acb':
        parts = [(ks, t, geo.set_precision(geo.transform(p, snap), 1)
                  if p.distance(geo.Point(115271301, 463570432)) == 0 else p) for ks, t, p in parts]
    if not geo.coverage_is_valid([p for _, _, p in parts]):
        raise ValueError('Overlapping output or inconsistent nodes')
    graph = Graph(db, active, parts, min([0] + [o['id'] for o in seed.values()]) - 1)
    graph.assemble()
    if seed.keys() & graph.out.keys():
        raise ValueError('Seed collision')
    out = {**seed, **graph.out}
    native = dict(data, edits=[e for e in data['edits'] if e['op'] == 'terrain'],
                  osm={'changes': list(out.values()), 'context': context(db, out)})
    from io import BytesIO
    osc = serialize(native)
    applied = read_xml(BytesIO(osc))
    if applied != out:
        raise ValueError('OSM serialization changed records')
    validate({**db, **applied}, graph)
    for suffix, content in [('.json', encode(native)), ('.osc', osc), ('.osm', serialize(native, True))]:
        args.out.with_suffix(suffix).write_bytes(content)
    features = [dict(type='Feature', properties=dict(id=e['id'], after=e['after'], reason=deferred[e['id']]),
                     geometry=e['geometry']) for e in data['edits'] if e['id'] in deferred]
    args.out.with_name(args.out.name + '-review.geojson').write_text(json.dumps(
        dict(type='FeatureCollection', features=features), separators=(',', ':')))
    print('Verified', len(graph.features), 'land-cover objects', len(parts), 'parts')
    print(Counter((x['type'], 'create' if x['id'] < 0 else 'modify') for x in out.values()))


if __name__ == '__main__':
    main()
