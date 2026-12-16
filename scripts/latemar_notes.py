#!/usr/bin/env python3
"""Serve the world map, list open notes, or resolve a note in the shared patch."""
import argparse
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from map_store import (FILE, ROOT, Conflict, apply, change_note, create_map, load_map,
                       map_file, map_files, read, revision, survey_notes, update)


def ensure_default():
    # create_map opens exclusively, including when multiple servers start together.
    if not FILE.exists():
        try:
            create_map(FILE.name)
        except Conflict:
            if not FILE.is_file():
                raise


def local_assets():
    site = ROOT / 'latemar'
    survey = ('orthophoto.webp', 'covers.js', 'traced.js', 'comparison.js', 'feedback.js')
    return {'survey': all((site / name).is_file() for name in survey),
            'terrain': (site / 'cache' / 'landforms.json').is_file()}


class MapHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def reply(self, body, status=200, token=None):
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        if token:
            self.send_header('ETag', '"' + token + '"')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def selected_file(self):
        params = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
        names = params.get('file', [FILE.name])
        if len(names) != 1:
            raise ValueError('Specify one map file')
        return map_file(names[0])

    def do_GET(self):
        route = urlsplit(self.path).path
        if not route.startswith('/api/'):
            return super().do_GET()
        if self.headers.get('Host') != self.server.address:
            return self.send_error(403)
        if route == '/api/local-assets':
            return self.reply(local_assets())
        if route == '/api/files':
            return self.reply(list(map_files()))
        if route not in ('/api/notes', '/api/edits', '/api/reviews', '/api/changes.osc'):
            return self.send_error(404)
        try:
            data, raw = load_map(self.selected_file())
            token = revision(raw)
        except FileNotFoundError:
            return self.reply({'error': 'Map file not found.'}, 404)
        except (ValueError, OSError):
            return self.reply({'error': 'Cannot open this map file.'}, 400)
        if route == '/api/changes.osc':
            from osm_change import serialize
            if self.headers.get('If-Match') != '"' + token + '"':
                return self.reply({'error': 'File changed. Reload before exporting.'}, 409)
            try:
                payload = serialize(data)
            except ValueError as error:
                return self.reply({'error': str(error)}, 400)
            self.send_response(200)
            self.send_header('Content-Type', 'application/xml')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            return self.wfile.write(payload)
        if route == '/api/edits':
            return self.reply(raw, token=token)
        if route == '/api/notes':
            return self.reply(survey_notes(data['notes']))
        self.reply(data['reviews'], token=token)

    def do_POST(self):
        route = urlsplit(self.path).path
        if route not in ('/api/notes', '/api/edits', '/api/reviews', '/api/files'):
            return self.send_error(404)
        if (self.headers.get('Host') != self.server.address
                or self.headers.get('Origin') != 'http://' + self.server.address
                or self.headers.get_content_type() != 'application/json'):
            return self.send_error(403)
        try:
            size = int(self.headers.get('Content-Length', 0))
            if not 0 < size <= 8 * 1024 * 1024:
                raise ValueError
            request = json.loads(self.rfile.read(size))
            if not isinstance(request, dict):
                raise ValueError
            if route == '/api/files':
                try:
                    create_map(request['name'])
                except Conflict:
                    raise
                except ValueError:
                    return self.reply({'error': 'Use letters, digits, spaces, dots, underscores or hyphens in the filename.'}, 400)
                return self.reply({'name': request['name']}, 201)
            path = self.selected_file()
            if route == '/api/notes':
                def save(data):
                    change_note(data, request)
                    return survey_notes(data['notes'])
                result, token = update(save, path=path)
            else:
                expected = self.headers.get('If-Match', '').strip('"')
                if route == '/api/reviews':
                    request = {'reviews': request}
                result, token = update(lambda data: apply(data, request), expected, path=path)
            self.reply(result, token=token)
        except Conflict as error:
            self.reply({'error': str(error)}, 409)
        except (KeyError, ValueError, TypeError, AttributeError, IndexError, OverflowError):
            self.reply({'error': 'Invalid map change. Check the record and reload.'}, 400)
        except OSError:
            self.reply({'error': 'Could not write the selected map file.'}, 500)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['serve', 'list', 'resolve'], nargs='?', default='serve')
    parser.add_argument('id', nargs='?')
    parser.add_argument('--file', default=FILE.name, help='Map filename in data/ for list or resolve')
    parser.add_argument('--port', type=int, default=8767)
    parser.add_argument('--edit', action='append', help='ID of an edit addressing this note')
    args = parser.parse_args()
    if args.action == 'serve':
        ensure_default()
        handler = partial(MapHandler, directory=str(ROOT / 'latemar'))
        with ThreadingHTTPServer(('127.0.0.1', args.port), handler) as server:
            server.address = f'127.0.0.1:{server.server_port}'
            print(f'http://{server.address}/', flush=True)
            server.serve_forever()
    elif args.action == 'list':
        print(json.dumps([n for n in read(map_file(args.file))[0]['notes'] if not n['resolved']], indent=2, ensure_ascii=False))
    else:
        def resolve(data):
            note = next((n for n in data['notes'] if n['id'] == args.id), None)
            if not note:
                parser.error('Supply an existing note ID.')
            if args.edit:
                note['resolved_by'] = args.edit
            change_note(data, dict(note, resolved=True))
        update(resolve, path=map_file(args.file))
        print('Resolved', args.id)


if __name__ == '__main__':
    main()
