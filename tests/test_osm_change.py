import json
import sys
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import map_store
import osm_change


class NativeChanges(unittest.TestCase):
    def setUp(self):
        self.data = dict(format=map_store.FORMAT, notes=[], reviews={}, edits=[])
        self.edit = dict(id='relation/9', op='modify', version=3, before='natural=scrub',
                         after='natural=grassland', at=[46, 11], shape='abc')
        self.obj = dict(type='relation', id=9, version=3,
                        tags=dict(type='multipolygon', natural='scrub', name='A & B'),
                        members=[dict(type='way', role='outer', ref=4), dict(type='way', role='inner', ref=5)])

    def test_snapshot_reload_undo(self):
        map_store.apply(self.data, dict(native=True, sources={'relation/9': self.obj}, edits=[self.edit]))
        saved = json.loads(map_store.encode(self.data))
        obj = ET.fromstring(osm_change.serialize(saved)).find('./modify/relation')
        self.assertEqual(obj.attrib, {'id': '9', 'version': '3'})
        self.assertEqual([m.attrib['role'] for m in obj.findall('member')], ['outer', 'inner'])
        self.assertEqual({t.get('k'):t.get('v') for t in obj.findall('tag')},
                         dict(type='multipolygon', natural='grassland', name='A & B'))
        map_store.apply(saved, dict(discard=['relation/9']))
        self.assertFalse(osm_change.changes(saved))

    def test_stale_version(self):
        with self.assertRaises(ValueError):
            map_store.apply(self.data, dict(native=True, sources={'relation/9': dict(self.obj, version=4)},
                                            edits=[self.edit]))

    def test_native_override(self):
        self.obj.update(id=-9, version=0)
        self.data['osm'] = dict(changes=[self.obj], context=[])
        map_store.apply(self.data, dict(native=True, edits=[dict(self.edit,id='relation/-9',version=0)]))
        self.assertEqual(len(osm_change.changes(self.data)), 1)
        self.assertEqual(osm_change.changes(self.data)[0]['tags']['natural'], 'grassland')
        map_store.apply(self.data, dict(discard=['relation/-9']))
        self.assertEqual(osm_change.changes(self.data)[0]['tags']['natural'], 'scrub')

    def test_drawn_ids_survive_save(self):
        ring = [[11,46], [11.1,46.1], [11,46.1], [11,46]]
        edit = dict(op='add', id='local/'+'a'*36, at=[46, 11], after='landuse=forest',
                    geometry=dict(type='Polygon', coordinates=[ring]))
        map_store.apply(self.data, dict(native=True, edits=[edit]))
        way = osm_change.changes(self.data)[-1]
        self.assertEqual(way['nodes'][0], way['nodes'][-1])
        map_store.apply(self.data, dict(native=True, edits=[dict(edit,after='natural=scrub')]))
        self.assertEqual(osm_change.changes(self.data)[-1]['nodes'], way['nodes'])
