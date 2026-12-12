import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import Database from 'better-sqlite3';
import { EXPECTED_TABLES, MIGRATIONS, SCHEMA_VERSION, missingTables, openDatabase, runMigrations, schemaVersion } from '../db';

const dir = mkdtempSync(path.join(tmpdir(), 'dispatch-db-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

describe('database migrations', () => {
  it('numbers migrations consecutively from 1', () => {
    assert.deepEqual(MIGRATIONS.map((migration) => migration.version), MIGRATIONS.map((_, index) => index + 1));
    assert.equal(SCHEMA_VERSION, MIGRATIONS.length);
  });

  it('creates the full schema on an empty database', () => {
    const db = openDatabase(path.join(dir, 'empty.sqlite'));
    try {
      assert.equal(schemaVersion(db), SCHEMA_VERSION);
      assert.deepEqual(missingTables(db), []);
      assert.ok(EXPECTED_TABLES.length > 0);
    } finally {
      db.close();
    }
  });

  it('upgrades a database from every released schema version, keeping its data', () => {
    for (let from = 1; from < SCHEMA_VERSION; from += 1) {
      const file = path.join(dir, `from-${from}.sqlite`);
      const db = new Database(file);
      try {
        for (const migration of MIGRATIONS.filter((candidate) => candidate.version <= from)) db.exec(migration.sql);
        db.pragma(`user_version = ${from}`);
        db.prepare(`INSERT INTO settings (key, value, created_at, updated_at)
          VALUES ('site.title', '"Kept"', '2024-02-02T00:00:00.000Z', '2024-02-02T00:00:00.000Z')`).run();
        assert.equal(runMigrations(db), SCHEMA_VERSION);
        assert.deepEqual(missingTables(db), []);
        assert.deepEqual(db.prepare('SELECT value FROM settings').get(), { value: '"Kept"' });
      } finally {
        db.close();
      }
    }
  });

  it('uses STRICT tables with record timestamps (DATA-8)', () => {
    const db = openDatabase(path.join(dir, 'strict.sqlite'));
    try {
      for (const table of EXPECTED_TABLES) {
        // An FTS5 table is virtual: SQLite cannot make it STRICT, and it holds only copies of articles' text.
        if (table === 'articles_fts') continue;
        const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql;
        assert.match(sql, /\) STRICT$/, `${table} is STRICT`);
        const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);
        assert.ok(columns.includes('created_at'), `${table} has created_at`);
        // Session rows are created and deleted, never updated; article_events is an append-only history (DATA-8).
        if (!['sessions', 'member_sessions', 'article_events'].includes(table)) assert.ok(columns.includes('updated_at'), `${table} has updated_at`);
      }
    } finally {
      db.close();
    }
  });

  it('refuses a database newer than the application supports', () => {
    const db = new Database(path.join(dir, 'newer.sqlite'));
    try {
      db.pragma(`user_version = ${SCHEMA_VERSION + 1}`);
      assert.throws(() => runMigrations(db), /newer than this application supports/);
    } finally {
      db.close();
    }
  });
});
