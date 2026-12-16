"""A checkout without a survey must support the full local editor."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import latemar_notes
import map_store


class LocalEditor(unittest.TestCase):
    def test_first_start_and_restart(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'data' / 'edits.json'
            with patch.object(map_store, 'FILE', path), patch.object(latemar_notes, 'FILE', path):
                latemar_notes.ensure_default()
                data, revision = map_store.read(path)
                self.assertEqual(data, dict(format="openberg-map/v1", edits=[], notes=[], reviews={}))
                self.assertEqual(list(map_store.map_files()), ['edits.json'])
                note = dict(id='test-note', at=[1, 2], text='Verify', resolved=False)
                map_store.update(lambda d: map_store.change_note(d, note), revision, path=path)
                latemar_notes.ensure_default()
                self.assertEqual(map_store.read(path)[0]['notes'][0]['text'], 'Verify')

    def test_optional_survey_and_cache(self):
        with tempfile.TemporaryDirectory() as root, patch.object(latemar_notes, "ROOT", Path(root)):
            site = Path(root) / 'latemar'
            self.assertEqual(latemar_notes.local_assets(), dict(survey=False, terrain=False))
            (site / 'cache').mkdir(parents=True)
            (site / 'cache' / 'landforms.json').touch()
            for name in ('orthophoto.webp', 'traced.js', 'covers.js', 'comparison.js'):
                (site / name).touch()
            self.assertEqual(latemar_notes.local_assets(), dict(survey=False, terrain=True))
            (site / 'feedback.js').touch()
            self.assertTrue(latemar_notes.local_assets()['survey'])
