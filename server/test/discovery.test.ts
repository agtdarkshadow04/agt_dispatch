import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, describe, it } from 'node:test';
import type { SecurityLevel } from '../../src/lib/api';
import { authMode } from '../authentication';
import { asOperationOwner } from '../dataWrite';
import { STATS_TOP } from '../discoveryRoutes';
import { ATOM_ENTRIES, xmlText } from '../atomFeed';
import { deleteMember, listCategories, listCivilizations, updateArticle } from '../repository';
import { createMember, createTestServer, memberCookie, seedArticle } from './helpers';
import type { TestServer } from './helpers';

// Discovery (#10, docs/PLAN.md §6): search, author pages, statistics and the Atom feed. Every result and every count
// covers only what the reader may read: published, not deleted, at or below their security level (visitors 0).

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });
async function server(config?: string) {
  const created = await createTestServer({ config });
  servers.push(created);
  return created;
}

const get = (test: TestServer, url: string, cookie?: string) => test.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
const titles = (body: { items: { title: string }[] }) => body.items.map((item) => item.title);
const search = async (test: TestServer, query: string, cookie?: string) => (await get(test, `/api/articles/search?${query}`, cookie)).json();

/** A signed-in Reader at `level`. */
async function reader(test: TestServer, level: SecurityLevel) {
  const username = `reader${level}`;
  await createMember(test, { username, displayName: `Reader ${level}`, role: 'Reader', securityLevel: level });
  return memberCookie(test, username);
}

describe('search (plan §6)', () => {
  it('matches every word as the start of a word in the title, summary, body or location', async () => {
    const test = await server();
    seedArticle(test, { title: 'Euclid hub opens', releaseDate: '2026-01-03' });
    seedArticle(test, { title: 'Second', summary: 'A trip to the Euclid core', releaseDate: '2026-01-02' });
    seedArticle(test, { title: 'Third', body: 'Notes from the **hubworld** of Euclid.', releaseDate: '2026-01-01' });
    seedArticle(test, { title: 'Fourth', location: 'Euclid, Hyades', releaseDate: '2025-12-31' });
    seedArticle(test, { title: 'Unrelated', body: 'Nothing to see.', releaseDate: '2026-01-04' });
    assert.deepEqual(titles(await search(test, 'q=eucl')), ['Euclid hub opens', 'Second', 'Third', 'Fourth']);
    assert.deepEqual(titles(await search(test, 'q=euclid%20hub')), ['Euclid hub opens', 'Third']);
    assert.deepEqual(titles(await search(test, 'q=HYADES')), ['Fourth']);
    assert.equal((await search(test, 'q=euclid')).total, 4);
  });

  it('never passes FTS5 syntax through, and finds nothing for text without a word', async () => {
    const test = await server();
    seedArticle(test, { title: 'Euclid NOT here' });
    for (const q of ['title:euclid', 'euclid OR x', '"euclid', 'euclid)', 'NEAR(euclid here)', 'euclid*']) {
      const response = await get(test, `/api/articles/search?q=${encodeURIComponent(q)}`);
      assert.equal(response.statusCode, 200, q);
    }
    assert.deepEqual(titles(await search(test, 'q=euclid%20NOT%20here')), ['Euclid NOT here']);
    const empty = await search(test, `q=${encodeURIComponent('-- () *')}`);
    assert.deepEqual(empty, { items: [], nextCursor: null, total: 0 });
  });

  it('finds only what the reader may read: published, not deleted, at or below their level', async () => {
    const test = await server();
    for (const level of [0, 1, 2, 3, 4, 5] as SecurityLevel[]) seedArticle(test, { title: `Euclid level ${level}`, securityLevel: level, releaseDate: `2026-01-0${level + 1}` });
    seedArticle(test, { title: 'Euclid draft', status: 'draft' });
    seedArticle(test, { title: 'Euclid submitted', status: 'submitted' });
    seedArticle(test, { title: 'Euclid scheduled', status: 'scheduled', releaseDate: '2999-01-01' });
    seedArticle(test, { title: 'Euclid unpublished', status: 'unpublished' });
    seedArticle(test, { title: 'Euclid deleted', deletedAt: new Date().toISOString() });
    assert.deepEqual(titles(await search(test, 'q=euclid')), ['Euclid level 0']);
    const cookie = await reader(test, 3);
    const found = await search(test, 'q=euclid', cookie);
    assert.deepEqual(titles(found), ['Euclid level 3', 'Euclid level 2', 'Euclid level 1', 'Euclid level 0']);
    assert.equal(found.total, 4);
  });

  it('filters by release dates, category and civilization, combined, and lists everything without filters', async () => {
    const test = await server();
    const [first, second] = listCategories(test.context.db, true);
    const civilization = listCivilizations(test.context.db, true)[0];
    seedArticle(test, { title: 'January news', releaseDate: '2026-01-15', categoryId: first.id });
    seedArticle(test, { title: 'February news', releaseDate: '2026-02-01', categoryId: second.id, civilizationId: civilization.id });
    seedArticle(test, { title: 'March news', releaseDate: '2026-03-31', categoryId: first.id, civilizationId: civilization.id });
    assert.deepEqual(titles(await search(test, '')), ['March news', 'February news', 'January news']);
    assert.deepEqual(titles(await search(test, 'from=2026-02-01&to=2026-03-31')), ['March news', 'February news']);
    assert.deepEqual(titles(await search(test, 'to=2026-02-01')), ['February news', 'January news']);
    assert.deepEqual(titles(await search(test, `category=${first.id}`)), ['March news', 'January news']);
    assert.deepEqual(titles(await search(test, `civilization=${civilization.id.toUpperCase()}`)), ['March news', 'February news']);
    assert.deepEqual(titles(await search(test, `q=news&category=${first.id}&civilization=${civilization.id}&from=2026-03-01`)), ['March news']);
  });

  it('pages the pinned article first, then newest first, with cursors and the total on every page (#55)', async () => {
    const test = await server();
    for (let day = 1; day <= 5; day += 1) seedArticle(test, { title: `Day ${day}`, releaseDate: `2026-01-0${day}`, pinned: day === 3 });
    const first = await search(test, 'limit=2');
    assert.deepEqual(titles(first), ['Day 3', 'Day 5']);
    assert.equal(first.total, 5);
    const second = await search(test, `limit=2&cursor=${first.nextCursor}`);
    assert.deepEqual(titles(second), ['Day 4', 'Day 2']);
    assert.equal(second.total, 5);
    const third = await search(test, `limit=2&cursor=${second.nextCursor}`);
    assert.deepEqual(titles(third), ['Day 1']);
    assert.equal(third.nextCursor, null);
  });

  it('refuses bad filters with field errors and bad cursors', async () => {
    const test = await server();
    const response = await get(test, '/api/articles/search?from=2026-02-30&to=x&category=news');
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error, 'validation_failed');
    assert.deepEqual(response.json().fields.map((field: { field: string; code: string }) => `${field.field}:${field.code}`),
      ['from:invalid_format', 'to:invalid_format', 'category:invalid_format']);
    const order = (await get(test, '/api/articles/search?from=2026-03-02&to=2026-03-01')).json();
    assert.deepEqual(order.fields.map((field: { field: string; code: string }) => `${field.field}:${field.code}`), ['to:out_of_range']);
    assert.equal((await get(test, `/api/articles/search?q=${'x'.repeat(201)}`)).json().fields[0].code, 'too_long');
    assert.equal((await get(test, '/api/articles/search?cursor=nonsense')).json().error, 'invalid_request');
    assert.equal((await get(test, '/api/articles/search?sort=views')).statusCode, 400);
    assert.equal((await get(test, '/api/articles/search?order=asc')).json().error, 'invalid_request');
  });

  it('sorts by title, category and author through the allowlist, each way, ignoring case, the pinned article first (#55)', async () => {
    const test = await server();
    const [first, second] = listCategories(test.context.db, true);
    seedArticle(test, { title: 'beta', authorName: 'Zed', categoryId: second.id, releaseDate: '2026-01-01' });
    seedArticle(test, { title: 'Alpha', authorName: 'amy', categoryId: first.id, releaseDate: '2026-01-02' });
    seedArticle(test, { title: 'Gamma', authorName: 'Bo', categoryId: first.id, releaseDate: '2026-01-03' });
    seedArticle(test, { title: 'Pinned', authorName: 'Yan', categoryId: second.id, releaseDate: '2025-01-01', pinned: true });
    assert.deepEqual(titles(await search(test, 'sort=title')), ['Pinned', 'Alpha', 'beta', 'Gamma']);
    assert.deepEqual(titles(await search(test, 'sort=title&order=desc')), ['Pinned', 'Gamma', 'beta', 'Alpha']);
    assert.deepEqual(titles(await search(test, 'sort=author')), ['Pinned', 'Alpha', 'Gamma', 'beta']);
    assert.deepEqual(titles(await search(test, 'sort=date&order=asc')), ['Pinned', 'beta', 'Alpha', 'Gamma']);
    assert.deepEqual(titles(await search(test, 'sort=date')), ['Pinned', 'Gamma', 'Alpha', 'beta']);
    const categoryOf: Record<string, string> = { Alpha: first.name, Gamma: first.name, beta: second.name, Pinned: second.name };
    for (const order of ['asc', 'desc']) {
      const byCategory = titles(await search(test, `sort=category&order=${order}`));
      assert.equal(byCategory[0], 'Pinned');
      const names = byCategory.slice(1).map((title) => categoryOf[title].toLowerCase());
      const sorted = [...names].sort();
      assert.deepEqual(names, order === 'asc' ? sorted : sorted.reverse(), order);
    }
  });

  it('pages a sort with cursors that carry it, and refuses a cursor of another sort (#55)', async () => {
    const test = await server();
    for (const title of ['e', 'B', 'd', 'A', 'c']) seedArticle(test, { title });
    const pages: string[] = [];
    let cursor = '';
    for (let page = 0; page < 3; page += 1) {
      const body = await search(test, `sort=title&order=desc&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      pages.push(...titles(body));
      cursor = body.nextCursor;
    }
    assert.deepEqual(pages, ['e', 'd', 'c', 'B', 'A']);
    assert.equal(cursor, null);
    const first = await search(test, 'sort=title&limit=2');
    assert.equal((await get(test, `/api/articles/search?sort=title&order=desc&cursor=${first.nextCursor}`)).json().error, 'invalid_request');
    assert.equal((await get(test, `/api/articles/search?cursor=${first.nextCursor}`)).json().error, 'invalid_request');
    assert.equal((await get(test, `/api/articles/search?sort=title&cursor=${first.nextCursor}`)).statusCode, 200);
  });
});

describe('author pages (plan §3, §6)', () => {
  it('lists the member\'s articles the reader may read under their current name', async () => {
    const test = await server();
    const member = await createMember(test, { username: 'writer', displayName: 'Writer One', securityLevel: 5 });
    seedArticle(test, { title: 'Public piece', authorId: member.id, authorName: 'Writer One', releaseDate: '2026-01-02' });
    seedArticle(test, { title: 'Secret piece', authorId: member.id, authorName: 'Writer One', securityLevel: 2, releaseDate: '2026-01-03' });
    seedArticle(test, { title: 'Draft piece', authorId: member.id, authorName: 'Writer One', status: 'draft' });
    seedArticle(test, { title: 'Someone else', releaseDate: '2026-01-04' });
    test.context.db.prepare("UPDATE members SET display_name = 'Writer Renamed' WHERE id = ?").run(member.id);
    const page = (await get(test, `/api/authors/${member.id.toUpperCase()}`)).json();
    assert.deepEqual(page.author, { id: member.id, name: 'Writer Renamed', articleCount: 1 });
    assert.deepEqual(titles(page), ['Public piece']);
    assert.equal(page.items[0].author.name, 'Writer One', 'bylines keep the name they were written under');
    const cookie = await reader(test, 2);
    const signedIn = (await get(test, `/api/authors/${member.id}?limit=1`, cookie)).json();
    assert.equal(signedIn.author.articleCount, 2);
    assert.deepEqual(titles(signedIn), ['Secret piece']);
    assert.deepEqual(titles((await get(test, `/api/authors/${member.id}?limit=1&cursor=${signedIn.nextCursor}`, cookie)).json()), ['Public piece']);
  });

  it('answers 404 for unknown and deleted members, and for members the reader may read nothing of', async () => {
    const test = await server();
    const hidden = await createMember(test, { username: 'hidden', displayName: 'Hidden Writer', securityLevel: 5 });
    seedArticle(test, { title: 'Above the visitor', authorId: hidden.id, authorName: 'Hidden Writer', securityLevel: 1 });
    const silent = await createMember(test, { username: 'silent', displayName: 'Silent Reader', role: 'Reader' });
    const gone = await createMember(test, { username: 'gone', displayName: 'Gone Writer' });
    seedArticle(test, { title: 'Left behind', authorId: gone.id, authorName: 'Gone Writer' });
    asOperationOwner(() => deleteMember(test.context.db, gone.id));
    for (const id of [hidden.id, silent.id, gone.id, crypto.randomUUID(), 'not-an-id']) {
      const response = await get(test, `/api/authors/${id}`);
      assert.equal(response.statusCode, 404, id);
      assert.equal(response.json().error, 'not_found');
      assert.ok(!response.body.includes('Hidden Writer'));
    }
    assert.equal((await get(test, `/api/authors/${hidden.id}`, await reader(test, 1))).statusCode, 200);
  });

  it('is a viewer route: the member cookie is read, never required', () => {
    assert.equal(authMode('/api/authors/:id'), 'viewer');
    assert.equal(authMode('/api/articles/search'), 'viewer');
    assert.equal(authMode('/api/articles/stats'), 'viewer');
    assert.equal(authMode('/api/articles.atom'), 'none');
  });
});

describe('statistics (plan §6)', () => {
  it('counts only the articles the reader may read, per month, category, civilization and author', async () => {
    const test = await server();
    const [first, second] = listCategories(test.context.db, true);
    const [civilization] = listCivilizations(test.context.db, true);
    const writer = await createMember(test, { username: 'writer', displayName: 'Writer One' });
    const gone = await createMember(test, { username: 'gone', displayName: 'Gone Writer' });
    seedArticle(test, { authorId: writer.id, authorName: 'Writer One', releaseDate: '2026-01-05', categoryId: first.id, civilizationId: civilization.id });
    seedArticle(test, { authorId: writer.id, authorName: 'Writer One', releaseDate: '2026-01-20', categoryId: second.id });
    seedArticle(test, { authorId: gone.id, authorName: 'Gone Writer', releaseDate: '2026-02-01', categoryId: first.id });
    seedArticle(test, { authorId: writer.id, authorName: 'Writer One', releaseDate: '2026-03-01', categoryId: first.id, securityLevel: 4, civilizationId: civilization.id });
    seedArticle(test, { authorId: writer.id, authorName: 'Writer One', releaseDate: '2026-04-01', status: 'draft' });
    asOperationOwner(() => deleteMember(test.context.db, gone.id));

    const stats = (await get(test, '/api/articles/stats')).json();
    assert.equal(stats.total, 3);
    assert.equal(stats.withoutCivilization, 2);
    assert.deepEqual(stats.months, [{ month: '2026-02', count: 1 }, { month: '2026-01', count: 2 }]);
    assert.deepEqual(stats.categories, [{ id: first.id, name: first.name, count: 2 }, { id: second.id, name: second.name, count: 1 }]);
    assert.deepEqual(stats.civilizations, { rows: [{ id: civilization.id, name: civilization.name, count: 1 }], distinct: 1 });
    assert.deepEqual(stats.authors, { rows: [{ id: writer.id, name: 'Writer One', count: 2 }, { id: null, name: 'Gone Writer', count: 1 }], distinct: 2 });

    const higher = (await get(test, '/api/articles/stats', await reader(test, 4))).json();
    assert.equal(higher.total, 4);
    assert.deepEqual(higher.months[0], { month: '2026-03', count: 1 });
    assert.equal(higher.civilizations.rows[0].count, 2);
  });

  it(`lists at most ${STATS_TOP} authors, most articles first, and says how many there are`, async () => {
    const test = await server();
    for (let index = 0; index < STATS_TOP + 2; index += 1) seedArticle(test, { authorName: `Author ${String(index).padStart(2, '0')}` });
    seedArticle(test, { authorName: 'Author 51' });
    const stats = (await get(test, '/api/articles/stats')).json();
    assert.equal(stats.authors.rows.length, STATS_TOP);
    assert.equal(stats.authors.distinct, STATS_TOP + 2);
    assert.deepEqual(stats.authors.rows[0], { id: null, name: 'Author 51', count: 2 });
  });
});

describe('search choices (plan §6)', () => {
  it('offers every category and civilization with a readable article, all of them, at the reader\'s level', async () => {
    const test = await server();
    const [first, second] = listCategories(test.context.db, true);
    // More civilizations than the statistics list (STATS_TOP), which the 44 seeded ones are not.
    const now = new Date().toISOString();
    const add = test.context.db.prepare(`INSERT INTO civilizations (id, name, name_key, source, created_at, updated_at)
      VALUES (?, ?, ?, 'manual', ?, ?)`);
    for (let index = 0; index < 10; index += 1) add.run(randomUUID(), `Zz Extra ${index}`, `zz extra ${index}`, now, now);
    const civilizations = listCivilizations(test.context.db, false);
    assert.ok(civilizations.length > STATS_TOP + 1, 'enough civilizations');
    for (const civilization of civilizations.slice(0, STATS_TOP + 1)) seedArticle(test, { categoryId: first.id, civilizationId: civilization.id });
    const hidden = civilizations[STATS_TOP + 1];
    seedArticle(test, { categoryId: second.id, civilizationId: hidden.id, securityLevel: 3 });
    seedArticle(test, { categoryId: second.id, civilizationId: hidden.id, status: 'draft' });

    const choices = (await get(test, '/api/articles/search-choices')).json();
    assert.deepEqual(choices.categories, [{ id: first.id, name: first.name }]);
    assert.equal(choices.civilizations.length, STATS_TOP + 1);
    assert.ok(!choices.civilizations.some((row: { id: string }) => row.id === hidden.id));
    const names = choices.civilizations.map((row: { name: string }) => row.name);
    assert.deepEqual(names, [...names].sort((a: string, b: string) => a.toLowerCase().localeCompare(b.toLowerCase())));

    const higher = (await get(test, '/api/articles/search-choices', await reader(test, 3))).json();
    assert.deepEqual(higher.categories.map((row: { id: string }) => row.id), [first.id, second.id]);
    assert.ok(higher.civilizations.some((row: { id: string }) => row.id === hidden.id));
  });
});

describe('Atom feed (plan §6, RFC 4287)', () => {
  it('answers 404 without site.publicUrl', async () => {
    const test = await server();
    seedArticle(test);
    const response = await get(test, '/api/articles.atom');
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().error, 'not_found');
  });

  it('carries the latest level-0 articles only, newest first, with absolute links and escaped text', async () => {
    const test = await server('site:\n  publicUrl: https://dispatch.example.org/news/\n');
    const [civilization] = listCivilizations(test.context.db, true);
    seedArticle(test, { title: 'Older <news>', releaseDate: '2026-01-01', body: 'Tom & Jerry\u0000 "quoted"' });
    const latest = seedArticle(test, { title: 'Latest', summary: 'In short', releaseDate: '2026-02-01', authorName: 'Writer & Co', civilizationId: civilization.id });
    seedArticle(test, { title: 'Restricted', securityLevel: 1, releaseDate: '2026-03-01' });
    seedArticle(test, { title: 'Draft', status: 'draft', releaseDate: '2026-03-01' });
    const cookie = await reader(test, 5);
    const response = await get(test, '/api/articles.atom', cookie);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'application/atom+xml; charset=utf-8');
    const xml = response.body;
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom"'));
    assert.ok(xml.includes('<link rel="self" type="application/atom+xml" href="https://dispatch.example.org/news/api/articles.atom"/>'));
    assert.ok(xml.includes(`<link rel="alternate" type="text/html" href="https://dispatch.example.org/news/?article=${latest}"/>`));
    assert.ok(xml.includes(`<id>urn:uuid:${latest}</id>`));
    assert.ok(xml.includes('<author><name>Writer &amp; Co</name></author>'));
    assert.ok(xml.includes(`<category term="${xmlText(civilization.name)}"/>`));
    assert.ok(xml.includes('<summary type="text">In short</summary>'));
    assert.ok(xml.includes('<title type="text">Older &lt;news&gt;</title>'));
    assert.ok(xml.includes('<content type="text">Tom &amp; Jerry &quot;quoted&quot;</content>'));
    assert.ok(!xml.includes('Restricted') && !xml.includes('Draft'), 'a member\'s cookie never adds articles above level 0');
    assert.ok(xml.indexOf('Latest') < xml.indexOf('Older'));
  });

  it(`carries at most ${ATOM_ENTRIES} entries, and the last edit as an entry's update`, async () => {
    const test = await server('site:\n  publicUrl: https://dispatch.example.org\n');
    Array.from({ length: ATOM_ENTRIES }, (_, index) => seedArticle(test, { title: `Entry ${index}`, publishedAt: '2026-01-01T00:00:00.000Z' }));
    // Published last, so it is always among the entries (ties are broken by the random ID).
    const edited = seedArticle(test, { title: 'Edited entry', publishedAt: '2026-01-02T00:00:00.000Z' });
    const record = test.context.db.prepare('SELECT version FROM articles WHERE id = ?').get(edited) as { version: number };
    asOperationOwner(() => updateArticle(test.context.db, edited, record.version, { lastEditedAt: '2026-05-01T10:00:00.000Z' }));
    const xml = (await get(test, '/api/articles.atom')).body;
    assert.equal(xml.split('<entry>').length - 1, ATOM_ENTRIES);
    assert.ok(xml.includes('<updated>2026-05-01T10:00:00.000Z</updated>'));
  });

  it('orders by publication, so an article approved with a past release date still enters a full feed', async () => {
    const test = await server('site:\n  publicUrl: https://dispatch.example.org\n');
    for (let index = 0; index < ATOM_ENTRIES; index += 1) {
      seedArticle(test, { title: `Recent ${index}`, releaseDate: '2026-06-01', publishedAt: '2026-06-01T00:00:00.000Z' });
    }
    const backdated = seedArticle(test, { title: 'Backdated', releaseDate: '2025-01-01', publishedAt: '2026-06-02T00:00:00.000Z' });
    const xml = (await get(test, '/api/articles.atom')).body;
    assert.equal(xml.split('<entry>').length - 1, ATOM_ENTRIES);
    const position = xml.indexOf(`<id>urn:uuid:${backdated}</id>`);
    assert.ok(position >= 0, 'the backdated article is in the feed');
    assert.ok(position < xml.indexOf('Recent'), 'the newest publication comes first');
  });
});
