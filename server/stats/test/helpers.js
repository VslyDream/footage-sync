// Test helpers: a valid snapshot and a small stand-in for the D1 binding built on node:sqlite.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export const NOW = Date.parse("2026-12-09T12:00:00Z");
export const ID = "3f2b8c1e-5a6d-4e7f-9a0b-1c2d3e4f5a6b";

export function sample(over = {}) {
  return {
    schema: 1,
    installId: ID,
    day: "2026-12-09",
    plugin: "0.3.0",
    premiere: "25.6.2",
    os: "win",
    settings: { links: 3, timeline: true, auto: false },
    counters: {
      syncManual: 4, syncAuto: 1, filesVideo: 10, filesAudio: 2, filesOther: 1, timelineClips: 5,
      markersAdded: 3, fragmentedSeen: 1, fragmentedImportOriginal: 1, fragmentedSkipped: 0, scanTimeouts: 0,
      errors: { "media-error": 2 }, warnings: { fragmented: 1 },
    },
    timing: { scanCount: 5, scanMsTotal: 2500, syncCount: 5, syncMsTotal: 10000 },
    ...over,
  };
}

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.db, this.sql, args); }
  async first() { return this.db.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args) }; }
  async run() { this.db.prepare(this.sql).run(...this.args); return { success: true }; }
}

export function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  return {
    raw: db,
    prepare: (sql) => new Stmt(db, sql),
    async batch(stmts) {
      db.exec("BEGIN");
      try { for (const s of stmts) await s.run(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  };
}
