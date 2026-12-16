"""Shared local land cover patch. The editor and CLI use the same atomic writer."""
import hashlib
import json
import math
import re
from datetime import datetime, timezone
from fcntl import LOCK_EX, flock
from pathlib import Path
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parents[1]
FILE = ROOT / 'data' / 'edits.json'
FORMAT = 'openberg-map/v1'


class Conflict(ValueError):
    pass


def revision(raw):
    return hashlib.sha256(raw).hexdigest()


def map_file(name):
    """Only address JSON files directly in data/, never arbitrary filesystem paths."""
    if not isinstance(name, str) or not re.fullmatch(r'[\w-][\w. -]{0,119}\.json', name):
        raise ValueError('Invalid map filename')
    path = FILE.with_name(name)
    if path.is_symlink():
        raise ValueError('Map files cannot be symbolic links')
    return path


def load_map(path):
    if path.is_symlink() or not path.is_file():
        raise FileNotFoundError(path)
    raw = path.read_bytes()
    data = json.loads(raw)
    if not (isinstance(data, dict) and data.get('format') == FORMAT
            and isinstance(data.get('edits'), list) and isinstance(data.get('notes'), list)
            and isinstance(data.get('reviews'), dict)):
        raise ValueError('Unsupported map format')
    return data, raw


def read(path=FILE):
    data, raw = load_map(path)
    return data, revision(raw)


def map_files():
    for path in sorted(FILE.parent.glob('*.json')):
        try:
            map_file(path.name)
            if not path.is_file():
                continue
            # Skip large unrelated OSM extracts without decoding them.
            with path.open('rb') as stream:
                if FORMAT.encode() not in stream.read(4096):
                    continue
            load_map(path)
        except (ValueError, OSError):
            continue
        yield path.name


def create_map(name):
    path = map_file(name)
    path.parent.mkdir(exist_ok=True)
    try:
        with path.open('xb') as stream:
            stream.write(encode(dict(format=FORMAT, edits=[], notes=[], reviews={})))
    except FileExistsError:
        raise Conflict('A file with that name already exists.')


def encode(data):
    # One record per line so a note or polygon edit has a small Git diff.
    def dump(x):
        return json.dumps(x, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
    lines = ['{', '  "format": ' + dump(FORMAT) + ',']
    for key in ('edits', 'notes'):
        lines.append('  "' + key + '": [')
        lines.append(',\n'.join('    ' + dump(item) for item in data[key]))
        lines.append('  ],')
    if 'osm' in data:
        lines.append('  "osm": {')
        for key in ('changes', 'context'):
            lines.append('    "' + key + '": [')
            lines.append(',\n'.join('      ' + dump(item) for item in data['osm'][key]))
            lines.append('    ]' + (',' if key == 'changes' else ''))
        lines.append('  },')
    lines.extend(['  "reviews": ' + dump(data['reviews']), '}', ''])
    return '\n'.join(lines).encode()


def update(action, expected=None, *, path=FILE):
    lockfile = path.with_suffix('.lock')
    if lockfile.is_symlink():
        raise ValueError('Invalid lock')
    with lockfile.open('a') as lock:
        flock(lock, LOCK_EX)
        data, before = read(path)
        if expected is not None and expected != before:
            raise Conflict('The patch changed. Reload before saving.')
        result = action(data)
        raw = encode(data)
        if revision(path.read_bytes()) != before:
            raise Conflict('File changed during save. Reload before saving.')
        with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            stream.write(raw)
        Path(stream.name).replace(path)
        return result, revision(raw)


def point(at, lat_first=True):
    if not isinstance(at, list) or len(at) != 2 or not all(type(x) in (int, float) for x in at):
        return False
    lat, lon = at if lat_first else reversed(at)
    return abs(lat) <= 85.05113 and abs(lon) <= 180


def survey_point(note):
    # Legacy review canvas in EPSG:3857. File locations are [latitude, longitude].
    x, y = note['x'], note['y']
    if not (0 <= x <= 7960 and 0 <= y <= 7731):
        raise ValueError('Outside survey')
    lng = 11.527 + .10 * x / 7960
    northing = 5847427.445904016 - 10811.98005522415 * y / 7731
    return [round(math.degrees(math.atan(math.sinh(northing / 6378137))), 9), round(lng, 9)]


def survey_notes(notes):
    result = []
    for note in notes:
        lat, lon = note['at']
        x = (lon - 11.527) * 79600
        y = (5847427.445904016 - 6378137 * math.asinh(math.tan(math.radians(lat)))) * 7731 / 10811.98005522415
        if 0 <= round(x, 2) <= 7960 and 0 <= round(y, 2) <= 7731:
            result.append(dict(note, x=round(x, 2), y=round(y, 2)))
    return result


def change_note(data, note, *, migrate=False):
    key = note['id']
    at = note['at'] if 'at' in note else survey_point(note)
    text = note['text'].strip()
    if not (re.fullmatch(r'[A-Za-z0-9-]{8,64}', key) and point(at) and 0 < len(text) <= 1000
            and type(note['resolved']) is bool and type(note.get('version', 0)) is int):
        raise ValueError('Invalid map note')
    notes = data['notes']
    current = next((n for n in notes if n['id'] == key), None)
    if migrate and current:
        return current
    version = current['version'] if current else 0
    if not migrate and version != note.get('version', 0):
        raise Conflict('Note changed. Reload before saving.')
    if current is None:
        current = {'id': key, 'at': at}
        notes.append(current)
    current.update(text=text, resolved=note['resolved'],
                   version=max(1, note.get('version', 1)) if migrate else version + 1,
                   updated=datetime.now(timezone.utc).isoformat())
    if not current['resolved']:
        current.pop('resolved_by', None)
    elif 'resolved_by' in note and isinstance(note['resolved_by'], list):
        ids = {e['id'] for e in data['edits']}
        current['resolved_by'] = [i for i in note['resolved_by'] if i in ids]
    return current


def valid_edit(edit, native=False):
    key, op, after = edit['id'], edit['op'], edit['after']
    def tag(s):
        return isinstance(s, str) and re.fullmatch(r'(natural|landuse)=[a-z_]+', s)
    if not point(edit['at']):
        return False
    if op == 'add':
        geom = edit['geometry']
        rings = geom['coordinates']
        return (re.fullmatch(r'local/[a-f0-9-]{36}', key) and tag(after)
                and geom['type'] == 'Polygon' and len(rings) == 1 and len(rings[0]) >= 4
                and rings[0][0] == rings[0][-1] and all(point(p, False) for p in rings[0]))
    return (re.fullmatch(r'(way|relation)/-?[1-9]\d*', key)
            and type(edit['version']) is int and ((native and edit['version'] == 0) if '/-' in key else edit['version'] > 0)
            and re.fullmatch('[0-9a-f]{1,8}', edit['shape']) and tag(edit['before'])
            and edit['before'] != after and 'geometry' not in edit
            and ((op == 'remove' and after is None) or (op == 'modify' and tag(after))))


def apply(data, request):
    migrate = request.get('migrate') is True
    records = {e['id']: e for e in data['edits']}
    for key in request.get('discard', []):
        if migrate or records[key]['op'] in ('paint', 'terrain'):
            raise ValueError('Invalid discard')
        del records[key]
    from osm_change import stage
    staged = {}
    for edit in request.get('edits', []):
        edit.pop('objects', None)
        native = not migrate and request.get('native') is True
        if records.get(edit['id'], {}).get('op') in ('paint', 'terrain') or not valid_edit(edit, native):
            raise ValueError('Invalid cover change')
        if native:
            data['edits'] = list(records.values())
            stage(data, edit, request.get('sources', {}).get(edit['id']))
            staged[edit['id']] = len(edit.get('objects', []))
        if not migrate or edit['id'] not in records:
            records[edit['id']] = edit
    data['edits'] = list(records.values())
    notes = [change_note(data, note, migrate=migrate) for note in request.get('notes', [])]
    if 'reviews' in request and 'osm' in data:
        raise ValueError('Survey review belongs to the legacy file')
    if 'reviews' in request:
        from survey_patch import update_reviews
        update_reviews(data, request['reviews'], migrate)
    return {'notes': notes, 'staged': staged}
