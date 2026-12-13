// Standard MBTiles 1.3 SQLite tile archive using Node 26 built-in node:sqlite.
// Uses standard TMS y-flip (y_tms = 2^z - 1 - y_xyz) so the archive opens directly in
// QGIS, OsmAnd, MapLibre, TileServer, and our local tile server.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export class MBTilesStore {
  constructor(filePath) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.filePath = filePath;
    this.db = new DatabaseSync(filePath);
    this.db.exec(`
      PRAGMA busy_timeout = 10000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS tiles (
        zoom_level INTEGER NOT NULL,
        tile_column INTEGER NOT NULL,
        tile_row INTEGER NOT NULL,
        tile_data BLOB NOT NULL,
        PRIMARY KEY (zoom_level, tile_column, tile_row)
      );
    `);
    this._get = this.db.prepare(
      "SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?"
    );
    this._put = this.db.prepare(
      "INSERT OR REPLACE INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)"
    );
    this._putMeta = this.db.prepare(
      "INSERT OR REPLACE INTO metadata (name, value) VALUES (?, ?)"
    );
    this._getMeta = this.db.prepare("SELECT name, value FROM metadata");
  }

  static toTmsY(z, y) {
    return (1 << z) - 1 - y;
  }

  getTile(z, x, y) {
    const row = this._get.get(z, x, MBTilesStore.toTmsY(z, y));
    return row ? Buffer.from(row.tile_data) : null;
  }

  putTile(z, x, y, pngBuf) {
    this._put.run(z, x, MBTilesStore.toTmsY(z, y), pngBuf);
  }

  putTilesBatch(z, tiles) {
    this.db.exec("BEGIN");
    try {
      for (const t of tiles) {
        this._put.run(z, t.x, MBTilesStore.toTmsY(z, t.y), t.buf);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  setMetadata(obj) {
    this.db.exec("BEGIN");
    try {
      for (const [k, v] of Object.entries(obj)) {
        this._putMeta.run(k, String(v));
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  getMetadata() {
    const out = {};
    for (const row of this._getMeta.all()) out[row.name] = row.value;
    return out;
  }

  tileCount() {
    return this.db.prepare("SELECT COUNT(*) AS c FROM tiles").get().c;
  }

  close() {
    this.db.close();
  }
}
