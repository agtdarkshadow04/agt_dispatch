import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { MemberRole, SecurityLevel } from '../../src/lib/api';
import { parseArticleMarkdown } from '../../src/lib/articleMarkdown';
import { utcToday } from '../../src/lib/articles';
import { listCategories } from '../repository';
import { openSafeZip } from '../zip';
import { createMember, createTestServer, memberCookie, seedArticle, setupAdmin } from './helpers';
import type { TestServer } from './helpers';

// The bulk Markdown export (#33): who gets which articles at every role and level, drafts and deleted articles, the
// files' content with absolute upload links, the routes' sessions, and the audit entry with the count only.

const servers: TestServer[] = [];
const dirs: string[] = [];
after(async () => {
  for (const server of servers) await server.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const UPLOAD = '0b6f3c1e-8a2d-4c7e-9f10-2a3b4c5d6e7f';

async function unzip(body: Buffer): Promise<Map<string, string>> {
  const dir = mkdtempSync(path.join(tmpdir(), 'dispatch-export-test-'));
  dirs.push(dir);
  const file = path.join(dir, 'export.zip');
  writeFileSync(file, body);
  const zip = await openSafeZip(file, { maxEntries: 1000, maxUncompressedBytes: 10_000_000 });
  const files = new Map<string, string>();
  for (const entry of zip.entries) files.set(entry.name, (await zip.read(entry)).toString('utf8'));
  zip.close();
  return files;
}

interface Fixture {
  test: TestServer;
  ids: Record<string, string>;
  cookies: Record<string, string>;
  admin: string;
}

/** Members at their levels, and articles in every status and level, by title. */
async function fixture(config = 'site:\n  publicUrl: https://news.example\n'): Promise<Fixture> {
  const test = await createTestServer({ config });
  servers.push(test);
  const admin = await setupAdmin(test);
  const people: [string, MemberRole, number][] = [
    ['reporter', 'Reporter', 1], ['editor', 'Editor', 1], ['chief', 'Chief Editor', 5], ['reader', 'Reader', 5],
  ];
  const cookies: Record<string, string> = {};
  const members: Record<string, string> = {};
  for (const [username, role, level] of people) {
    members[username] = (await createMember(test, { username, displayName: `${role} ${username}`, role, securityLevel: level as SecurityLevel })).id;
    cookies[username] = await memberCookie(test, username);
  }
  const mine = { authorId: members.reporter, authorName: 'Reporter reporter' };
  const theirs = { authorId: members.chief, authorName: 'Chief Editor chief' };
  const ids: Record<string, string> = {
    'own draft': seedArticle(test, { ...mine, title: 'own draft', status: 'draft', suggestedLevel: 1 }),
    'own submitted': seedArticle(test, { ...mine, title: 'own submitted', status: 'submitted', suggestedLevel: 0 }),
    'own above level': seedArticle(test, { ...mine, title: 'own above level', status: 'draft', suggestedLevel: 3 }),
    'own deleted': seedArticle(test, { ...mine, title: 'own deleted', status: 'draft', suggestedLevel: 0, deletedAt: new Date().toISOString() }),
    'own published': seedArticle(test, {
      ...mine, title: 'own published', summary: 'A summary.', location: 'Euclid', securityLevel: 1, suggestedLevel: 1,
      body: `![Map](/uploads/${UPLOAD}.png) and \`/uploads/${UPLOAD}.png\``, coverUrl: 'https://images.example/cover.png', coverAlt: 'The cover',
    }),
    'published 0': seedArticle(test, { ...theirs, title: 'published 0' }),
    'published 1': seedArticle(test, { ...theirs, title: 'published 1', securityLevel: 1, suggestedLevel: 1 }),
    'published 4': seedArticle(test, { ...theirs, title: 'published 4', securityLevel: 4, suggestedLevel: 4 }),
    'their draft': seedArticle(test, { ...theirs, title: 'their draft', status: 'draft' }),
    'their submitted': seedArticle(test, { ...theirs, title: 'their submitted', status: 'submitted' }),
    'their unpublished': seedArticle(test, { ...theirs, title: 'their unpublished', status: 'unpublished' }),
    'their deleted': seedArticle(test, { ...theirs, title: 'their deleted', deletedAt: new Date().toISOString() }),
  };
  return { test, ids, cookies, admin };
}

async function exportAs(f: Fixture, who: string, headers: Record<string, string> = {}) {
  const url = who === 'admin' ? '/api/admin/articles/export' : '/api/member/articles/export';
  const response = await f.test.app.inject({ method: 'GET', url, headers: { cookie: who === 'admin' ? f.admin : f.cookies[who], ...headers } });
  assert.equal(response.statusCode, 200, response.body);
  return { response, files: await unzip(response.rawPayload) };
}

const titles = (files: Map<string, string>) =>
  [...files.values()].map((text) => parseArticleMarkdown(text).fields.title as string).sort();

describe('the Markdown export (#33)', () => {
  it('gives each exporter exactly the articles their role and level allow, never drafts of others or deleted ones', async () => {
    const f = await fixture();
    assert.deepEqual(titles((await exportAs(f, 'reporter')).files), ['own draft', 'own published', 'own submitted']);
    // An Editor at level 1: no own articles, every published article at level 0 or 1.
    assert.deepEqual(titles((await exportAs(f, 'editor')).files), ['own published', 'published 0', 'published 1']);
    // A Chief Editor at level 5: their own (drafts included) and every published article.
    assert.deepEqual(titles((await exportAs(f, 'chief')).files),
      ['own published', 'published 0', 'published 1', 'published 4', 'their draft', 'their submitted', 'their unpublished']);
    // A Reader has no articles of their own and gets no published ones.
    assert.deepEqual(titles((await exportAs(f, 'reader')).files), []);
    // The Admin: every article but drafts and deleted ones, at every level.
    assert.deepEqual(titles((await exportAs(f, 'admin')).files),
      ['own published', 'own submitted', 'published 0', 'published 1', 'published 4', 'their submitted', 'their unpublished']);
  });

  it('writes each file in the agreed format, with upload links absolute on site.publicUrl', async () => {
    const f = await fixture();
    const { response, files } = await exportAs(f, 'reporter');
    assert.equal(response.headers['content-type'], 'application/zip');
    assert.equal(response.headers['content-disposition'], `attachment; filename="dispatch-articles-${utcToday()}.zip"`);
    const name = `${utcToday()}-own-published.md`;
    const parsed = parseArticleMarkdown(files.get(name)!);
    assert.deepEqual(parsed.fields, {
      title: 'own published', summary: 'A summary.', releaseDate: utcToday(), location: 'Euclid',
      category: listCategories(f.test.context.db)[0].name, level: 1, cover: 'https://images.example/cover.png', coverAlt: 'The cover',
    });
    assert.deepEqual(parsed.ignoredKeys, ['author', 'published']);
    assert.equal(parsed.body, `![Map](https://news.example/uploads/${UPLOAD}.png) and \`/uploads/${UPLOAD}.png\``);
    // An unapproved article carries its suggested level.
    assert.equal(parseArticleMarkdown(files.get(`${utcToday()}-own-draft.md`)!).fields.level, 1);
  });

  it('writes upload links on the address the request came to without site.publicUrl, and unique file names', async () => {
    const f = await fixture('');
    seedArticle(f.test, { authorId: null, title: 'own published', securityLevel: 0, body: `[file](/uploads/${UPLOAD}.webp)` });
    const { files } = await exportAs(f, 'chief', { host: 'dispatch.local:8084' });
    const names = [...files.keys()].filter((name) => name.includes('own-published'));
    assert.deepEqual(names.sort(), [`${utcToday()}-own-published-2.md`, `${utcToday()}-own-published.md`]);
    assert.ok([...files.values()].some((text) => text.includes(`[file](http://dispatch.local:8084/uploads/${UPLOAD}.webp)`)));
  });

  it('keeps each session to its own route', async () => {
    const f = await fixture();
    const get = (url: string, cookie?: string) => f.test.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
    assert.equal((await get('/api/member/articles/export')).statusCode, 401);
    assert.equal((await get('/api/admin/articles/export')).statusCode, 401);
    assert.equal((await get('/api/member/articles/export', f.admin)).statusCode, 401);
    assert.equal((await get('/api/admin/articles/export', f.cookies.chief)).statusCode, 401);
  });

  it('is audited as a download with the count only, never titles or text', async () => {
    const f = await fixture();
    await exportAs(f, 'editor');
    await exportAs(f, 'admin');
    const entries = f.test.context.logs.listAudit({}, 200).items;
    const member = entries.find((entry) => entry.action === 'exportMyArticles')!;
    assert.equal(member.outcome, 'success');
    assert.equal(member.targetType, 'articles');
    assert.deepEqual(member.details, { count: 3 });
    const admin = entries.find((entry) => entry.action === 'exportAdminArticles')!;
    assert.deepEqual(admin.details, { count: 7 });
    assert.doesNotMatch(JSON.stringify(entries), /published 0|own published/);
  });
});

describe('exporting the article list\'s selection (#55)', () => {
  const get = (f: Fixture, who: string, url: string) => f.test.app.inject({ method: 'GET', url, headers: { cookie: f.cookies[who] } });
  const pick = (f: Fixture, names: string[]) => names.map((name) => f.ids[name]).join(',');

  it('exports only the selected articles the member may export: their own and the published ones they can read', async () => {
    const f = await fixture();
    const all = Object.keys(f.ids);
    const zipOf = async (who: string, names: string[]) => {
      const response = await get(f, who, `/api/member/articles/export?ids=${pick(f, names)}`);
      assert.equal(response.statusCode, 200, response.body);
      return titles(await unzip(response.rawPayload));
    };
    assert.deepEqual(await zipOf('reporter', all), ['own draft', 'own published', 'own submitted', 'published 0', 'published 1']);
    assert.deepEqual(await zipOf('reader', all), ['own published', 'published 0', 'published 1', 'published 4'],
      'a Reader exports the published articles they can read, as Download as Markdown does');
    assert.deepEqual(await zipOf('editor', ['their draft', 'their submitted', 'published 4', 'published 0']), ['published 0']);
    assert.deepEqual(await zipOf('chief', ['their draft', 'own deleted', 'their deleted', 'published 4']), ['published 4', 'their draft']);
  });

  it('downloads one article as .md with the same rules, audited as a download', async () => {
    const f = await fixture();
    const one = await get(f, 'reporter', `/api/member/articles/${f.ids['own draft']}/export`);
    assert.equal(one.statusCode, 200);
    assert.equal(one.headers['content-type'], 'text/markdown; charset=utf-8');
    assert.equal(one.headers['content-disposition'], `attachment; filename="${utcToday()}-own-draft.md"`);
    assert.equal(parseArticleMarkdown(one.body).fields.title, 'own draft');
    assert.equal(parseArticleMarkdown((await get(f, 'reader', `/api/member/articles/${f.ids['published 0']}/export`)).body).fields.title, 'published 0');
    for (const [who, name] of [['reporter', 'published 4'], ['reporter', 'own deleted'], ['reporter', 'own above level'], ['editor', 'their draft'], ['chief', 'their deleted']]) {
      assert.equal((await get(f, who, `/api/member/articles/${f.ids[name]}/export`)).statusCode, 404, `${who}: ${name}`);
    }
    assert.equal((await get(f, 'reporter', '/api/member/articles/nonsense/export')).statusCode, 404);
    assert.equal((await f.test.app.inject({ method: 'GET', url: `/api/member/articles/${f.ids['published 0']}/export` })).statusCode, 401);
    assert.equal((await f.test.app.inject({ method: 'GET', url: `/api/member/articles/${f.ids['published 0']}/export`, headers: { cookie: f.admin } })).statusCode, 401);
    const entry = f.test.context.logs.listAudit({}, 200).items.find((item) => item.action === 'exportArticle' && item.targetId === f.ids['own draft'])!;
    assert.equal(entry.targetType, 'article');
    assert.equal(entry.outcome, 'success');
    assert.doesNotMatch(JSON.stringify(f.test.context.logs.listAudit({}, 200).items), /own draft|published 0/);
  });

  it('refuses a malformed or too long list of IDs, never exporting part of it', async () => {
    const f = await fixture();
    const max = 25 * 4;
    const many = Array.from({ length: max + 1 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    for (const ids of [`${f.ids['own draft']},x`, many.join(','), '', `${f.ids['own draft']},,`]) {
      assert.equal((await get(f, 'reporter', `/api/member/articles/export?ids=${ids}`)).statusCode, 400, ids.slice(0, 40));
    }
    const exact = await get(f, 'reporter', `/api/member/articles/export?ids=${many.slice(0, max).join(',')}`);
    assert.equal(exact.statusCode, 200);
  });
});

describe('the Markdown import\'s duplicate check (#33)', () => {
  const similar = async (f: Fixture, cookie: string | undefined, title: string, releaseDate = utcToday()) => {
    const response = await f.test.app.inject({
      method: 'GET', url: `/api/member/articles/similar?${new URLSearchParams({ title, releaseDate })}`, headers: cookie ? { cookie } : {},
    });
    return { status: response.statusCode, titles: response.statusCode === 200 ? (response.json() as { items: { title: string }[] }).items.map((item) => item.title) : [] };
  };

  it('finds only articles the importer can see, by title ignoring case and spaces and by release date', async () => {
    const f = await fixture();
    const reporter = f.cookies.reporter;
    assert.deepEqual(await similar(f, reporter, 'own draft'), { status: 200, titles: ['own draft'] });
    assert.deepEqual(await similar(f, reporter, '  OWN Draft '), { status: 200, titles: ['own draft'] });
    // Another member's published article they can read, but not one above their level, a draft or a deleted article.
    assert.deepEqual(await similar(f, reporter, 'published 1'), { status: 200, titles: ['published 1'] });
    for (const title of ['published 4', 'their draft', 'their submitted', 'their deleted', 'own deleted', 'own above level']) {
      assert.deepEqual(await similar(f, reporter, title), { status: 200, titles: [] }, title);
    }
    assert.deepEqual(await similar(f, reporter, 'own draft', '2001-01-01'), { status: 200, titles: [] });
    // A Chief Editor at level 5 sees the published article at level 4.
    assert.deepEqual(await similar(f, f.cookies.chief, 'published 4'), { status: 200, titles: ['published 4'] });
  });

  it('is for writers with a member session only, and checks its query', async () => {
    const f = await fixture();
    assert.equal((await similar(f, f.cookies.reader, 'published 0')).status, 403);
    assert.equal((await similar(f, f.admin, 'published 0')).status, 401);
    assert.equal((await similar(f, undefined, 'published 0')).status, 401);
    assert.equal((await similar(f, f.cookies.reporter, 'own draft', '17 December')).status, 400);
    assert.equal((await similar(f, f.cookies.reporter, 'x'.repeat(151))).status, 400);
  });
});
