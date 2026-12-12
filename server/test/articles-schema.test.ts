import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, describe, it } from 'node:test';
import { nameKey } from '../../src/lib/validation';
import { asOperationOwner } from '../dataWrite';
import { createMember, createTestServer, seedArticle } from './helpers';
import type { TestServer } from './helpers';

// The articles migration (#7, docs/PLAN.md §4, §5.3): the seeded categories and civilizations, and the constraints
// that keep invisible articles out of reach.

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });
async function server() {
  const created = await createTestServer();
  servers.push(created);
  return created;
}

describe('the articles migration', () => {
  it('seeds the 44 civilizations of docs/civilizations-seed.csv, selected, with their name keys', async () => {
    const test = await server();
    // One quoted column per line (RFC 4180, no commas or quotes inside the names).
    const [header, ...names] = readFileSync('docs/civilizations-seed.csv', 'utf8').split(/\r?\n/).filter(Boolean)
      .map((line) => { assert.match(line, /^"[^",]+"$/); return line.slice(1, -1); });
    assert.equal(header, 'Civilization Name');
    assert.equal(names.length, 44);
    const stored = test.context.db.prepare('SELECT * FROM civilizations ORDER BY name').all() as
      { id: string; name: string; name_key: string; source: string; selected: number; listed: number; is_new: number }[];
    assert.deepEqual(stored.map((row) => row.name).sort(), [...names].sort());
    for (const row of stored) {
      assert.equal(row.name_key, nameKey(row.name), row.name);
      assert.match(row.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.deepEqual([row.source, row.selected, row.listed, row.is_new], ['seed', 1, 1, 0], row.name);
    }
  });

  it('seeds the four categories in order', async () => {
    const test = await server();
    const rows = test.context.db.prepare('SELECT name, name_key, position, active FROM categories ORDER BY position').all();
    assert.deepEqual(rows.map((row) => ({ ...(row as object) })), [
      { name: 'Announcements', name_key: 'announcements', position: 1, active: 1 },
      { name: 'Events', name_key: 'events', position: 2, active: 1 },
      { name: 'Community News', name_key: 'community news', position: 3, active: 1 },
      { name: 'Game News', name_key: 'game news', position: 4, active: 1 },
    ]);
  });

  it('refuses a published article without a level, a pinned article above level 0, and two pinned articles', async () => {
    const test = await server();
    assert.throws(() => seedArticle(test, { securityLevel: null }), /CHECK constraint/);
    assert.throws(() => seedArticle(test, { pinned: true, securityLevel: 2 }), /CHECK constraint/);
    assert.throws(() => seedArticle(test, { status: 'draft', pinned: true }), /CHECK constraint/);
    seedArticle(test, { pinned: true });
    assert.throws(() => seedArticle(test, { pinned: true }), /UNIQUE constraint/);
  });

  it('keeps an article, with its byline, when its author is deleted', async () => {
    const test = await server();
    const db = test.context.db;
    const { id } = await createMember(test, { username: 'author', displayName: 'The Author' });
    const article = seedArticle(test, { authorId: id, authorName: 'The Author' });
    asOperationOwner(() => db.prepare('DELETE FROM members WHERE id = ?').run(id));
    const row = db.prepare('SELECT author_id, author_name FROM articles WHERE id = ?').get(article);
    assert.deepEqual({ ...(row as object) }, { author_id: null, author_name: 'The Author' });
  });
});
