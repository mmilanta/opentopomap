#!/usr/bin/env python3
"""Serve the Latemar map locally, list open point notes, or resolve a note."""
import argparse
import json
import re
from datetime import datetime, timezone
from fcntl import LOCK_EX, flock
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NOTES = ROOT / "data" / "latemar-notes.json"


def read_notes():
    return json.loads(NOTES.read_text()) if NOTES.exists() else []


def save_note(change):
    # The CLI and browser can both make changes. Lock across read/modify/replace.
    NOTES.parent.mkdir(exist_ok=True)
    with NOTES.with_suffix(".lock").open("a") as lock:
        flock(lock, LOCK_EX)
        notes = read_notes()
        current = next((n for n in notes if n["id"] == change["id"]), None)
        if current and current["version"] != change["version"]:
            raise ValueError("Note changed elsewhere. Reopen it before saving.")
        if not current:
            if change["version"] != 0:
                raise ValueError("Unknown note.")
            current = {"id": change["id"], "x": change["x"], "y": change["y"], "version": 0}
            notes.append(current)
        current.update(text=change["text"].strip(), resolved=change["resolved"],
                       version=current["version"] + 1, updated=datetime.now(timezone.utc).isoformat())
        temp = NOTES.with_suffix(".tmp")
        temp.write_text(json.dumps(notes, indent=2, ensure_ascii=False) + "\n")
        temp.replace(NOTES)
        return notes


def valid(note):
    return (isinstance(note, dict)
            and re.fullmatch(r"[a-zA-Z0-9-]{8,64}", str(note.get("id", "")))
            and isinstance(note["id"], str)
            and type(note.get("version")) is int and note["version"] >= 0
            and isinstance(note.get("text"), str) and 0 < len(note["text"].strip()) <= 1000
            and isinstance(note.get("resolved"), bool)
            and all(type(note.get(k)) in (int, float) and 0 <= note[k] <= limit
                    for k, limit in (("x", 7960), ("y", 7731))))


class MapHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def reply(self, body, status=200):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/api/notes":
            if self.headers.get("Host") != self.server.address:
                return self.send_error(403)
            self.reply(read_notes())
        else:
            super().do_GET()

    def do_POST(self):
        if self.path != "/api/notes":
            return self.send_error(404)
        if (self.headers.get("Host") != self.server.address
                or self.headers.get("Origin") != "http://" + self.server.address
                or self.headers.get_content_type() != "application/json"):
            return self.send_error(403)
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 16384:
                raise ValueError
            change = json.loads(self.rfile.read(size))
            if not valid(change):
                raise ValueError
        except ValueError:
            return self.reply({"error": "Invalid point note."}, 400)
        try:
            self.reply(save_note(change))
        except ValueError as error:
            self.reply({"error": str(error)}, 409)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["serve", "list", "resolve"], nargs="?", default="serve")
    parser.add_argument("id", nargs="?")
    parser.add_argument("--port", type=int, default=8767)
    args = parser.parse_args()
    if args.action == "serve":
        handler = partial(MapHandler, directory=str(ROOT / "latemar"))
        with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
            server.address = f"127.0.0.1:{server.server_port}"
            print(f"http://{server.address}/", flush=True)
            server.serve_forever()
    elif args.action == "list":
        print(json.dumps([n for n in read_notes() if not n["resolved"]], indent=2, ensure_ascii=False))
    else:
        note = next((n for n in read_notes() if n["id"] == args.id), None)
        if not note:
            parser.error("Supply the ID of an existing note.")
        save_note({**note, "resolved": True})
        print("Resolved", args.id)


if __name__ == "__main__":
    main()
