#!/usr/bin/env python3
"""
Simple MBTiles vector tile server + static file server.
"""
import http.server
import sqlite3
import os
import gzip
from urllib.parse import urlparse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MBTILES_PATH = os.path.join(BASE_DIR, 'output', 'sudtirol.mbtiles')
# Prefer the full Sudtirol contours; fall back to the Rosengarten-only set
# (built for fast iteration) when the full file hasn't been generated yet.
_FULL_CONTOURS = os.path.join(BASE_DIR, 'output', 'contours.mbtiles')
_ROSENGARTEN_CONTOURS = os.path.join(BASE_DIR, 'output', 'contours_rosengarten.mbtiles')
CONTOURS_PATH = _FULL_CONTOURS if os.path.exists(_FULL_CONTOURS) else _ROSENGARTEN_CONTOURS
STYLE_PATH = os.path.join(BASE_DIR, 'style', 'swisstopo.json')
PORT = 8080

# Map URL prefix -> mbtiles path. Add new vector sources here.
TILE_SOURCES = {
    'sudtirol': MBTILES_PATH,
    'contours': CONTOURS_PATH,
    'stone': os.path.join(BASE_DIR, 'output', 'stone.mbtiles'),
}

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def do_GET(self):
        path = urlparse(self.path).path

        # Vector tiles: /data/<source>/{z}/{x}/{y}.pbf
        if path.startswith('/data/') and path.endswith('.pbf'):
            try:
                rest = path[len('/data/'):]
                source, z_s, x_s, y_s = rest.split('/')
                z, x = int(z_s), int(x_s)
                y = int(y_s.replace('.pbf', ''))
                self._serve_tile(source, z, x, y)
                return
            except (ValueError, IndexError):
                pass

        # Style shortcut
        if path in ('/swisstopo.json', '/style/swisstopo.json'):
            self._serve_file(STYLE_PATH, 'application/json')
            return

        # Redirect root to viewer
        if path == '/' or path == '':
            path = '/viewer/index.html'

        # Modify path for super handler
        self.path = path
        super().do_GET()

    def _serve_tile(self, source, z, x, y):
        mbtiles_path = TILE_SOURCES.get(source)
        if not mbtiles_path or not os.path.exists(mbtiles_path):
            self.send_error(404, f'Unknown tile source: {source}')
            return
        conn = sqlite3.connect(mbtiles_path)
        y_tms = (1 << z) - 1 - y
        cur = conn.execute(
            'SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?',
            (z, x, y_tms)
        )
        row = cur.fetchone()
        conn.close()

        if row:
            data = row[0]
            # Planetiler stores tiles gzip-compressed in MBTiles.
            # We decompress so we serve raw PBF (MapLibre handles it directly).
            # No Content-Encoding header needed.
            try:
                data = gzip.decompress(data)
            except Exception:
                pass
            self.send_response(200)
            self.send_header('Content-Type', 'application/vnd.mapbox-vector-tile')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Cache-Control', 'public, max-age=86400')
            self.end_headers()
            self.wfile.write(data)
        else:
            self.send_error(404, 'Tile not found')

    def _serve_file(self, filepath, content_type):
        try:
            with open(filepath, 'rb') as f:
                data = f.read()
            self.send_response(200)
            self.send_header('Content-Type', content_type)
            self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            self.wfile.write(data)
        except FileNotFoundError:
            self.send_error(404, 'File not found')

    def log_message(self, fmt, *args):
        if '/data/' not in self.path:
            super().log_message(fmt, *args)

if __name__ == '__main__':
    print(f'OpenBergMap Server')
    print(f'  Viewer:  http://localhost:{PORT}')
    print(f'  Style:   http://localhost:{PORT}/swisstopo.json')
    for name, p in TILE_SOURCES.items():
        present = '' if os.path.exists(p) else '  (missing)'
        print(f'  Tiles:   http://localhost:{PORT}/data/{name}/{{z}}/{{x}}/{{y}}.pbf{present}')
    print(f'Press Ctrl+C to stop.')
    http.server.HTTPServer(('0.0.0.0', PORT), Handler).serve_forever()
