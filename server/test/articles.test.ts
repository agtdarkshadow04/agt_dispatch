import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { daysBefore, utcToday } from '../../src/lib/articles';
import type { MemberRole, SecurityLevel } from '../../src/lib/api';
import { MEMBER_ROLES } from '../../src/lib/api';
import { decodeArticleCursor, encodeArticleCursor, frontPageSince } from '../articleRoutes';
import { asOperationOwner } from '../dataWrite';
import { deleteMember, frontPageArticles, listCivilizations, olderArticles } from '../repository';
import type { ArticlePosition } from '../repository';
import { createMember, createTestServer, memberCookie } from './helpers';
import type { TestServer } from './helpers';
import { seedArticle } from './helpers';

// Reading articles (#7, docs/PLAN.md §3, §6): visibility by security level for visitors and every role, the front
// page, older articles with cursors (API-8), and one article.

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });
async function server(config?: string) {
  const created = await createTestServer({ config });
  servers.push(created);
  return created;
}

const today = utcToday();
const get = (test: TestServer, url: string, cookie?: string) =>
  test.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
const LEVELS = [0, 1, 2, 3, 4, 5] as SecurityLevel[];

/** One published article per level, released today, titled by level. */
function seedLevels(test: TestServer) {
  return LEVELS.map((level) => seedArticle(test, { title: `Level ${level}`, securityLevel: level }));
}

describe('visibility (plan §3)', () => {
  it('shows visitors level 0 only, everywhere', async () => {
    const test = await server();
    const ids = seedLevels(test);
    seedArticle(test, { title: 'Old level 3', securityLevel: 3, releaseDate: '2020-01-01' });
    const front = (await get(test, '/api/articles/front-page')).json();
    assert.deepEqual(front.articles.map((article: { title: string }) => article.title), ['Level 0']);
    assert.equal(front.olderCursor, null, 'an older article above the visitor\'s level is not hinted at');
    assert.equal((await get(test, `/api/articles/${ids[0]}`)).statusCode, 200);
    for (const id of ids.slice(1)) {
      const response = await get(test, `/api/articles/${id}`);
      assert.equal(response.statusCode, 404);
      assert.equal(response.json().error, 'not_found');
    }
  });

  for (const role of MEMBER_ROLES) {
    it(`lets a ${role} read at their own level and never above, whatever the role`, async () => {
      const test = await server();
      const ids = seedLevels(test);
      for (const level of LEVELS) {
        const username = `member${level}`;
        await createMember(test, { username, displayName: `Member ${role} ${level}`, role: role as MemberRole, securityLevel: level });
        const cookie = await memberCookie(test, username);
        const front = (await get(test, '/api/articles/front-page', cookie)).json();
        const titles = front.articles.map((article: { title: string }) => article.title).sort();
        assert.deepEqual(titles, LEVELS.filter((candidate) => candidate <= level).map((candidate) => `Level ${candidate}`));
        for (const [index, id] of ids.entries()) {
          const status = (await get(test, `/api/articles/${id}`, cookie)).statusCode;
          assert.equal(status, index <= level ? 200 : 404, `${role} at ${level} reading level ${index}`);
        }
      }
    });
  }

  it('hides every article that is not published, and deleted ones, from every reader', async () => {
    const test = await server();
    await createMember(test, { username: 'chief', displayName: 'Chief', role: 'Chief Editor', securityLevel: 5 });
    const cookie = await memberCookie(test, 'chief');
    const hidden = [
      ...(['draft', 'submitted', 'changes_requested', 'rejected'] as const).map((status) => seedArticle(test, { status, title: status })),
      ...(['scheduled', 'unpublished'] as const).map((status) => seedArticle(test, { status, title: status, securityLevel: 0 })),
      seedArticle(test, { title: 'deleted', deletedAt: new Date().toISOString() }),
    ];
    const front = (await get(test, '/api/articles/front-page', cookie)).json();
    assert.deepEqual(front.articles, []);
    for (const id of hidden) assert.equal((await get(test, `/api/articles/${id}`, cookie)).statusCode, 404);
  });

  it('reads as a visitor with a wrong or ended member cookie, and never renews it', async () => {
    const test = await server();
    const [, level1] = seedLevels(test);
    await createMember(test, { username: 'reader', displayName: 'Reader', role: 'Reader', securityLevel: 1 });
    const cookie = await memberCookie(test, 'reader');
    assert.equal((await get(test, `/api/articles/${level1}`, cookie)).statusCode, 200);
    const renewed = await get(test, '/api/articles/front-page', cookie);
    assert.equal(renewed.headers['set-cookie'], undefined);
    assert.equal((await get(test, `/api/articles/${level1}`, 'agt_dispatch_member_session=nonsense')).statusCode, 404);
    const member = test.context.db.prepare("SELECT id FROM members WHERE username = 'reader'").get() as { id: string };
    asOperationOwner(() => deleteMember(test.context.db, member.id));
    const ended = await get(test, `/api/articles/${level1}`, cookie);
    assert.equal(ended.statusCode, 404, 'a deleted member reads as a visitor');
  });

  it('answers 404 for an ID that is not a UUID', async () => {
    const test = await server();
    const response = await get(test, '/api/articles/not-an-id');
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().error, 'not_found');
  });
});

describe('the front page (plan §6)', () => {
  it('covers news.frontPageDays days, today included, newest first, with the pinned article on top', async () => {
    const test = await server('news:\n  frontPageDays: 7\n');
    assert.equal(frontPageSince(7, today), daysBefore(today, 6));
    const first = seedArticle(test, { title: 'First day', releaseDate: daysBefore(today, 6) });
    seedArticle(test, { title: 'Too old', releaseDate: daysBefore(today, 7) });
    const newest = seedArticle(test, { title: 'Today', releaseDate: today });
    const pinned = seedArticle(test, { title: 'Pinned', releaseDate: '2021-05-01', pinned: true });
    const front = (await get(test, '/api/articles/front-page')).json();
    assert.equal(front.since, daysBefore(today, 6));
    assert.equal(front.pinned.id, pinned);
    assert.equal(front.pinned.pinned, true);
    assert.deepEqual(front.articles.map((article: { id: string }) => article.id), [newest, first]);
    assert.ok(front.olderCursor);
    const older = (await get(test, `/api/articles/older?cursor=${front.olderCursor}`)).json();
    assert.deepEqual(older.items.map((article: { title: string }) => article.title), ['Too old']);
  });

  it('returns the public fields, the byline with the civilization, and the summary fallback', async () => {
    const test = await server();
    const civilization = listCivilizations(test.context.db)[0];
    const id = seedArticle(test, {
      title: 'Fallback', body: '# Heading\n\nSome **bold** words and a [link](https://example.com).', location: 'Euclid',
      civilizationId: civilization.id,
    });
    const [article] = (await get(test, '/api/articles/front-page')).json().articles;
    assert.deepEqual(Object.keys(article).sort(), [
      'author', 'category', 'civilization', 'id', 'lastEditedAt', 'location', 'pinned', 'releaseDate', 'securityLevel',
      'summary', 'title',
    ]);
    assert.equal(article.id, id);
    assert.equal(article.summary, 'Heading Some bold words and a link.');
    assert.deepEqual(article.civilization, { id: civilization.id, name: civilization.name });
    assert.deepEqual(article.author, { id: null, name: 'Reporter One' });
    assert.equal(article.category.name, 'Announcements');
    const full = (await get(test, `/api/articles/${id}`)).json();
    assert.equal(full.body, '# Heading\n\nSome **bold** words and a [link](https://example.com).');
    assert.ok(full.publishedAt);
  });
});

describe('older articles (API-8)', () => {
  it('pages news.pageSize articles at a time, newest first, without gaps or repeats', async () => {
    const test = await server('news:\n  pageSize: 10\n');
    const since = frontPageSince(60, today);
    const ids = new Set<string>();
    for (let index = 0; index < 23; index += 1) {
      // Pairs of articles on the same day check the ID tie-breaker.
      ids.add(seedArticle(test, { title: `Old ${index}`, releaseDate: daysBefore(since, 1 + Math.floor(index / 2)) }));
    }
    seedArticle(test, { title: 'Recent', releaseDate: today });
    seedArticle(test, { title: 'Pinned, not repeated', releaseDate: daysBefore(since, 3), pinned: true });
    const seen: { id: string; releaseDate: string }[] = [];
    const front = (await get(test, '/api/articles/front-page')).json();
    let url = `/api/articles/older?cursor=${front.olderCursor}`;
    for (let page = 0; page < 5; page += 1) {
      const body = (await get(test, url)).json();
      seen.push(...body.items);
      assert.ok(body.items.length <= 10);
      if (!body.nextCursor) break;
      url = `/api/articles/older?cursor=${body.nextCursor}`;
    }
    assert.equal(seen.length, 23);
    assert.deepEqual(new Set(seen.map((item) => item.id)), ids);
    const sorted = [...seen].sort((a, b) => b.releaseDate.localeCompare(a.releaseDate) || b.id.localeCompare(a.id));
    assert.deepEqual(seen, sorted);
    const limited = (await get(test, `/api/articles/older?cursor=${front.olderCursor}&limit=5`)).json();
    assert.equal(limited.items.length, 5);
  });

  it('continues after the front page when its window holds more than it shows, so no article is lost', async () => {
    const test = await server();
    const since = frontPageSince(60, today);
    const ids = new Set<string>();
    for (let index = 0; index < 7; index += 1) ids.add(seedArticle(test, { title: `Window ${index}`, releaseDate: daysBefore(today, index % 3) }));
    for (let index = 0; index < 2; index += 1) ids.add(seedArticle(test, { title: `Before ${index}`, releaseDate: daysBefore(since, 1) }));
    // A front page that can show only 4 rows hands Older articles the rest of the window, then what came before.
    const front = frontPageArticles(test.context.db, 0, since, 4);
    assert.equal(front.articles.length, 4);
    assert.ok(front.older && front.older.id === front.articles[3].id);
    const seen = front.articles.map((article) => article.id);
    let after: ArticlePosition | null = front.older;
    while (after) {
      const page = olderArticles(test.context.db, { level: 0, after, limit: 2 });
      seen.push(...page.items.map((article) => article.id));
      after = page.next;
    }
    assert.equal(seen.length, 9, 'nothing repeated');
    assert.deepEqual(new Set(seen), ids, 'nothing lost');
    const sinceStart = frontPageArticles(test.context.db, 0, since);
    assert.deepEqual(sinceStart.older, { releaseDate: since, id: '' }, 'an uncut front page continues at the start of its first day');
  });

  it('refuses a missing or wrong cursor with 400', async () => {
    const test = await server();
    assert.equal((await get(test, '/api/articles/older')).statusCode, 400);
    for (const cursor of ['abc', Buffer.from('["2026-01-01","x"]').toString('base64url'), Buffer.from('["2026-02-30",""]').toString('base64url')]) {
      const response = await get(test, `/api/articles/older?cursor=${cursor}`);
      assert.equal(response.statusCode, 400, cursor);
      assert.equal(response.json().error, 'invalid_request', cursor);
    }
  });

  it('round-trips its cursor', () => {
    for (const position of [{ releaseDate: '2026-01-02', id: '5f0c3a1e-2b4d-4c6e-8f10-123456789abc' }, { releaseDate: '2026-01-02', id: '' }]) {
      assert.deepEqual(decodeArticleCursor(encodeArticleCursor(position)), position);
    }
  });

  it('needs the CSRF header for any write under /api/articles (SEC-5)', async () => {
    const test = await server();
    const response = await test.app.inject({ method: 'POST', url: '/api/articles/front-page', payload: {} });
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().error, 'csrf');
  });
});
