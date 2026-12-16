"""Convert the historic review dataset to area replacements in the world patch."""
import argparse
import hashlib
import json
import re
from collections import defaultdict

from map_store import FILE, FORMAT, ROOT, change_note, encode, update

SITE = ROOT / 'latemar'
TAGS = {'landuse=forest': 'forest', 'natural=wood': 'forest', 'natural=scrub': 'scrub',
        'natural=grassland': 'grassland', 'landuse=meadow': 'grassland', 'landuse=grass': 'grassland',
        'natural=bare_rock': 'bare-rock', 'natural=scree': 'scree', 'natural=water': 'water',
        'natural=stone': 'stone', 'natural=shingle': 'shingle'}


def layer(name):
    text = (SITE / (name + '.js')).read_text().split(' = ', 1)[1]
    return json.JSONDecoder().raw_decode(text)[0]


def paint(key, cover, refs, rings):
    return {'op': 'paint', 'id': key, 'after': 'cover=' + cover, 'before': refs,
            'geometry': {'type': 'Polygon', 'coordinates': rings}}


def survey(decisions, selected=None):
    traces = layer('traced')['features']
    osm = layer('covers')['features']
    diff = layer('comparison')
    coords = []
    for feature in traces + osm:
        geom = feature['geometry']
        polygons = geom['coordinates']
        for polygon in [polygons] if geom['type'] == 'Polygon' else polygons:
            for ring in polygon:
                coords.extend(ring)
    coords.extend(diff['extra'])
    counts = defaultdict(int)
    for index, sources, rings in diff['parts']:
        feature = traces[index]
        key = feature['id']
        if selected is not None and key not in selected:
            continue
        counts[key] += 1
        tag = decisions.get(key, {}).get('tag', feature['properties']['tag'])[6:]
        refs = [[osm[j]['id'], osm[j]['properties']['tag']] for j in sources]
        if refs and all(TAGS.get(t.split('+')[0]) == tag for _, t in refs):
            continue
        edit = paint(f'review/{key}/{counts[key]}', tag, refs,
                     [[coords[i] for i in ring] for ring in rings])
        edit['trace'] = key
        yield edit


def replace_records(data, belongs, replacements):
    # Recompiling from a tag-only snapshot should retain the original source
    # version on unchanged references. Don't assume a new version from live OSM.
    versions = {}
    keep = []
    for edit in data['edits']:
        if not belongs(edit):
            keep.append(edit)
        elif edit['op'] == 'paint':
            for ref in edit['before']:
                if len(ref) == 3:
                    versions[tuple(ref[:2])] = ref[2]
    for edit in replacements:
        for ref in edit['before']:
            if len(ref) == 2 and tuple(ref) in versions:
                ref.append(versions[tuple(ref)])
        keep.append(edit)
    data['edits'] = keep


def update_reviews(data, choices, migrate):
    reviews = data['reviews']
    if migrate:
        choices = {**choices, **reviews}
    changed = set(reviews) | set(choices)
    changed = {k for k in changed if reviews.get(k) != choices.get(k)}
    if not changed:
        return
    valid = {f['id'] for f in layer('traced')['features']}
    for key, choice in choices.items():
        if (key not in valid or choice['status'] not in ('approved', 'flagged', 'corrected')
                or not re.fullmatch('cover=(forest|scrub|grassland|bare-rock|scree|water|stone|bare-ground|mixed-alpine)', choice['tag'])
                or not isinstance(choice['note'], str)):
            raise ValueError('Invalid review')
    replace_records(data, lambda e: e.get('trace') in changed, survey(choices, changed))
    data['reviews'] = choices


def outlines(parts):
    for cover, refs, rings in parts:
        digest = hashlib.sha256(json.dumps(rings).encode()).hexdigest()[:20]
        yield paint('outline/' + digest, cover, refs, rings)


def import_outlines(data, parts):
    replace_records(data, lambda e: e['id'].startswith('outline/'), outlines(parts))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--outlines', action='store_true', help='Replace just the compiled outline records')
    args = parser.parse_args()
    if args.outlines:
        update(lambda data: import_outlines(data, layer('adjacent')['diff']))
    else:
        data = {'format': FORMAT, 'edits': list(survey({})), 'notes': [], 'reviews': {}}
        import_outlines(data, layer('adjacent')['diff'])
        old = FILE.with_name('latemar-notes.json')
        if old.exists():
            for note in json.loads(old.read_text()):
                change_note(data, note, migrate=True)
        FILE.parent.mkdir(exist_ok=True)
        with FILE.open('xb') as file:
            file.write(encode(data))
