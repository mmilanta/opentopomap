"""OSM primitives are saved at edit time. Export only serializes those records."""
from xml.etree import ElementTree as ET


def key(obj):
    return f"{obj['type']}/{obj['id']}"


def xml_element(item):
    kind = item['type']
    elem = ET.Element(kind, id=str(item['id']), version=str(item['version']))
    if kind == 'node':
        for axis in ('lon', 'lat'):
            elem.set(axis, format(item[axis], '.7f'))
    if kind == 'way':
        for n in item['nodes']:
            ET.SubElement(elem, 'nd', ref=str(n))
    if kind == 'relation':
        for m in item['members']:
            ET.SubElement(elem, 'member', type=m['type'], ref=str(m['ref']), role=m['role'])
    for k, v in item.get('tags', {}).items():
        ET.SubElement(elem, 'tag', k=k, v=v)
    return elem


def changes(data):
    graph = data.get('osm', {})
    records = {key(o): o for o in graph.get('changes', [])}
    for edit in data['edits']:
        for item in edit.get('objects', []):
            records[key(item)] = item
    return list(records.values())


def serialize(data, review=False):
    records = changes(data)
    if not records:
        raise ValueError('No OSM objects to export')
    root = ET.Element('osm' if review else 'osmChange', version='0.6', generator='OpenbergMap')
    if review:
        root.set('upload', 'false')
        changed = set(map(key, records))
        records.extend(o for o in data['osm']['context'] if key(o) not in changed)
    for action in (('review',) if review else ('create', 'modify')):
        selected = [o for o in records if review or (o['id'] < 0) == (action == 'create')]
        if not selected:
            continue
        container = root if review else ET.SubElement(root, action)
        for item in sorted(selected, key=lambda o: (('node', 'way', 'relation').index(o['type']), o['id'])):
            elem = xml_element(item)
            if review and item['id'] > 0 and key(item) in changed:
                elem.set('action', 'modify')
            container.append(elem)
    ET.indent(root)
    return ET.tostring(root, encoding='utf-8', xml_declaration=True)


def stage(data, edit, source=None):
    """Create OSM primitives before the transaction commits. No spatial work on export."""
    compiled = {key(o): o for o in data.get('osm', {}).get('changes', [])}
    existing = next((e for e in data['edits'] if e['id'] == edit['id']), {})
    edit.pop('objects', None)
    if edit['op'] == 'add':
        ring = edit['geometry']['coordinates'][0]
        points = [tuple(round(z, 7) for z in pt) for pt in ring[:-1]]
        if len(points) > 1999 or len(set(points)) != len(points) or len(points) < 3:
            raise ValueError('Invalid OSM ring')
        tags = dict([edit['after'].split('=')])
        if existing.get('objects') and existing['geometry'] == edit['geometry']:
            edit['objects'] = [*existing['objects'][:-1], dict(existing['objects'][-1], tags=tags)]
            return
        used = changes(data)
        n = min([0] + [o['id'] for o in used]) - 1
        nodes = [dict(type='node', id=n-i, version=0, lon=x, lat=y) for i, (x, y) in enumerate(points)]
        way = dict(type='way', id=n-len(nodes), version=0, tags=tags,
                   nodes=[o['id'] for o in nodes] + [n])
        edit['objects'] = [*nodes, way]
        return
    original = compiled.get(edit['id'], source)
    if not original or key(original) != edit['id'] or original['version'] != edit['version']:
        raise ValueError('Missing source primitive')
    tags = dict(original['tags'])
    if not all(isinstance(k, str) and isinstance(v, str) for k, v in tags.items()):
        raise ValueError('Invalid tag')
    name, value = edit['before'].split('=')
    if tags.pop(name, None) != value:
        raise ValueError('Wrong original cover')
    # The editor's removal tool masks local cover only.
    if not edit['after']:
        return
    k, v = edit['after'].split('=')
    if k in tags and tags[k] != v:
        raise ValueError('Conflicting existing tag')
    if v not in ('wood', 'forest'):
        for dependent in ('leaf_type', 'leaf_cycle'):
            tags.pop(dependent, None)
    if value in ('water', 'wetland'):
        tags.pop(value, None)
    tags[k] = v
    obj = dict(type=original['type'], id=original['id'], version=original['version'], tags=tags)
    if obj['type'] == 'way':
        ns = original['nodes']
        if not (4 <= len(ns) <= 2000 and ns[0] == ns[-1] and all(type(n) is int and n for n in ns)):
            raise ValueError('Not a closed way')
        obj['nodes'] = ns
    elif obj['type'] == 'relation' and tags.get('type') == 'multipolygon':
        ms = original['members']
        if not ms or not all(m['type'] in ('node', 'way', 'relation') and type(m['ref']) is int
                             and m['ref'] and isinstance(m['role'], str) for m in ms):
            raise ValueError('Invalid relation members')
        obj['members'] = ms
    else:
        raise ValueError('Invalid OSM object')
    if edit['id'] not in compiled:
        refs = obj.get('nodes') or [m['ref'] for m in obj['members']]
        if obj['id'] <= 0 or any(n < 0 for n in refs):
            raise ValueError('Invalid OSM reference')
    edit['objects'] = [obj]
