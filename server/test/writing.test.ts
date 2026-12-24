import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { MemberRole, SecurityLevel } from '../../src/lib/api';
import { daysBefore, utcToday } from '../../src/lib/articles';
import { ArticleService } from '../articleWorkflow';
import { asOperationOwner } from '../dataWrite';
import { getArticleRecord, listCategories, listCivilizations } from '../repository';
import { CSRF, createMember, createTestServer, memberCookie, seedArticle, setupAdmin } from './helpers';
import type { TestServer } from './helpers';

// Writing and review (#8, docs/PLAN.md §3, §4): drafts, the review queue, approval and scheduling, the state machine
// at a version, moderation within the actor's level, editing in place, proposed edits, pinning, deletion with its
// requests and the Deleted list, the Admin's Articles tab, and the jobs.

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });
async function server() {
  const created = await createTestServer();
  servers.push(created);
  return created;
}

const today = utcToday();
const tomorrow = daysBefore(today, -1);
const yesterday = daysBefore(today, 1);

interface Article { id: string; status: string; version: number; actions: string[]; securityLevel: number | null; pinned: boolean; announce: boolean; lastEditedAt: string | null; deletedAt: string | null; title: string; body: string; events: { action: string; note: string; details: Record<string, unknown> }[]; revision: { version: number; status: string; content: { title: string } } | null; deletionRequest: { status: string } | null }

interface Fixture {
  test: TestServer;
  category: string;
  cookies: Record<string, string>;
  admin: string;
}

/** A server with a Reporter, an Editor and a Chief Editor at the given levels, and a Reader, all signed in. */
async function fixture(levels: { reporter?: number; editor?: number; chief?: number } = {}): Promise<Fixture> {
  const test = await server();
  const admin = await setupAdmin(test);
  const people: [string, MemberRole, number][] = [
    ['reporter', 'Reporter', levels.reporter ?? 1], ['editor', 'Editor', levels.editor ?? 1],
    ['chief', 'Chief Editor', levels.chief ?? 5], ['reader', 'Reader', 5], ['other', 'Reporter', 5],
  ];
  const cookies: Record<string, string> = {};
  for (const [username, role, level] of people) {
    await createMember(test, { username, displayName: `${role} ${username}`, role, securityLevel: level as SecurityLevel });
    cookies[username] = await memberCookie(test, username);
  }
  return { test, category: listCategories(test.context.db)[0].id, cookies, admin };
}

const call = (f: Fixture, who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  f.test.app.inject({
    method, url: who === 'admin' ? url.replace('/api/member/', '/api/admin/') : url,
    headers: { ...CSRF, cookie: who === 'admin' ? f.admin : f.cookies[who] }, ...(payload === undefined ? {} : { payload: payload as object }),
  });

async function ok(response: Awaited<ReturnType<typeof call>>, status = 200): Promise<Article> {
  assert.equal(response.statusCode, status, response.body);
  return response.statusCode === 204 ? (undefined as unknown as Article) : (response.json().article ?? response.json());
}

const draftBody = (f: Fixture, extra: Record<string, unknown> = {}) => ({
  title: 'Crash landing on Eissentam', body: 'The **whole** story.', releaseDate: today, categoryId: f.category, ...extra,
});

async function draft(f: Fixture, who = 'reporter', extra: Record<string, unknown> = {}): Promise<Article> {
  return ok(await call(f, who, 'POST', '/api/member/articles', draftBody(f, extra)), 201);
}

async function submitted(f: Fixture, who = 'reporter', extra: Record<string, unknown> = {}): Promise<Article> {
  const article = await draft(f, who, extra);
  return ok(await call(f, who, 'POST', `/api/member/articles/${article.id}/submit`, { version: article.version }));
}

const approval = (f: Fixture, article: Article, extra: Record<string, unknown> = {}) => ({
  version: article.version, securityLevel: 0, releaseDate: today, categoryId: f.category, civilizationId: null, announce: false, ...extra,
});

async function published(f: Fixture, extra: Record<string, unknown> = {}): Promise<Article> {
  const article = await submitted(f);
  return ok(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/approve`, approval(f, article, extra)));
}

const readable = async (f: Fixture, id: string) => (await f.test.app.inject({ method: 'GET', url: `/api/articles/${id}` })).statusCode === 200;
const fieldCodes = (response: Awaited<ReturnType<typeof call>>) =>
  (response.json().fields ?? []).map((field: { field: string; code: string }) => `${field.field}:${field.code}`);

describe('drafts (plan §4)', () => {
  it('are created by Reporters, seen and autosaved only by their author, and discarded for good', async () => {
    const f = await fixture();
    const article = await draft(f);
    assert.equal(article.status, 'draft');
    assert.deepEqual(article.actions, ['edit', 'submit', 'discard']);
    for (const who of ['editor', 'chief', 'other', 'reader', 'admin']) {
      assert.equal((await call(f, who, 'GET', `/api/member/articles/${article.id}`)).statusCode, 404, `${who} does not see the draft`);
    }
    assert.equal(await readable(f, article.id), false);
    const saved = await ok(await call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}`, { ...draftBody(f), title: '', body: '', version: article.version }));
    assert.equal(saved.title, '', 'a draft may be incomplete');
    assert.equal(saved.events.filter((event) => event.action === 'edited').length, 0, 'the author\'s own edits are not history');
    const mine = (await call(f, 'reporter', 'GET', '/api/member/articles')).json();
    assert.deepEqual(mine.items.map((item: Article) => item.id), [article.id]);
    assert.equal((await call(f, 'reporter', 'DELETE', `/api/member/articles/${article.id}?version=${article.version}`)).statusCode, 409, 'a stale version');
    await ok(await call(f, 'reporter', 'DELETE', `/api/member/articles/${article.id}?version=${saved.version}`), 204);
    assert.equal(getArticleRecord(f.test.context.db, article.id), null);
  });

  it('are refused to Readers, and never above the writer\'s own level', async () => {
    const f = await fixture({ reporter: 1 });
    assert.equal((await call(f, 'reader', 'POST', '/api/member/articles', draftBody(f))).statusCode, 403);
    const response = await call(f, 'reporter', 'POST', '/api/member/articles', draftBody(f, { suggestedLevel: 2 }));
    assert.equal(response.statusCode, 400);
    assert.deepEqual(fieldCodes(response), ['suggestedLevel:not_allowed']);
    assert.deepEqual(fieldCodes(await call(f, 'reporter', 'POST', '/api/member/articles', draftBody(f, { categoryId: undefined }))), ['categoryId:required']);
  });

  it('list the selected civilizations for the form, to writers only', async () => {
    const f = await fixture();
    const selected = listCivilizations(f.test.context.db, true).map(({ id, name }) => ({ id, name }));
    assert.ok(selected.length > 0);
    assert.deepEqual((await ok(await call(f, 'reporter', 'GET', '/api/member/civilizations')) as unknown as { items: unknown[] }).items, selected);
    assert.equal((await call(f, 'reader', 'GET', '/api/member/civilizations')).statusCode, 403);
    assert.equal((await f.test.app.inject({ method: 'GET', url: '/api/member/civilizations' })).statusCode, 401);
  });

  it('list every civilization with its selection for the Admin only', async () => {
    const f = await fixture();
    const all = listCivilizations(f.test.context.db);
    const civilization = all[0];
    asOperationOwner(() => f.test.context.db.prepare('UPDATE civilizations SET selected = 0 WHERE id = ?').run(civilization.id));
    const response = await call(f, 'admin', 'GET', '/api/admin/civilizations');
    assert.equal(response.statusCode, 200);
    const items = (response.json() as { items: { id: string; name: string; selected: boolean }[] }).items;
    assert.equal(items.length, all.length);
    assert.deepEqual(items.find((item) => item.id === civilization.id), {
      id: civilization.id, name: civilization.name, selected: false, source: 'seed', listed: true, isNew: false, lastSeenAt: null, inUse: false,
    });
    assert.equal((await call(f, 'chief', 'GET', '/api/admin/civilizations')).statusCode, 401, 'a member cookie is never the Admin\'s');
  });

  it('only offer active categories and selected civilizations', async () => {
    const f = await fixture();
    const retired = listCategories(f.test.context.db)[1];
    asOperationOwner(() => f.test.context.db.prepare('UPDATE categories SET active = 0 WHERE id = ?').run(retired.id));
    const civilization = listCivilizations(f.test.context.db)[0];
    asOperationOwner(() => f.test.context.db.prepare('UPDATE civilizations SET selected = 0 WHERE id = ?').run(civilization.id));
    const response = await call(f, 'reporter', 'POST', '/api/member/articles', draftBody(f, { categoryId: retired.id, civilizationId: civilization.id }));
    assert.deepEqual(fieldCodes(response), ['categoryId:not_allowed', 'civilizationId:not_allowed']);
  });
});

describe('submission and review (plan §4)', () => {
  it('refuses a Reporter\'s past release date, but lets an Editor approve with one', async () => {
    const f = await fixture();
    const article = await draft(f, 'reporter', { releaseDate: yesterday });
    const refused = await call(f, 'reporter', 'POST', `/api/member/articles/${article.id}/submit`, { version: article.version });
    assert.deepEqual(fieldCodes(refused), ['releaseDate:not_allowed']);
    const fixed = await ok(await call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}`, { ...draftBody(f), version: article.version }));
    const sent = await ok(await call(f, 'reporter', 'POST', `/api/member/articles/${article.id}/submit`, { version: fixed.version }));
    assert.equal(sent.status, 'submitted');
    const approved = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/approve`, approval(f, sent, { releaseDate: yesterday })));
    assert.equal(approved.status, 'published');
    assert.equal(await readable(f, article.id), true);
  });

  it('keeps the queue oldest first, within the Editor\'s level, with the header counts', async () => {
    const f = await fixture({ reporter: 5, editor: 1 });
    const first = await submitted(f, 'reporter', { title: 'First' });
    const restricted = await submitted(f, 'reporter', { title: 'Restricted', suggestedLevel: 3 });
    const second = await submitted(f, 'reporter', { title: 'Second', suggestedLevel: 1 });
    const queue = (await call(f, 'editor', 'GET', '/api/member/articles?scope=queue')).json();
    assert.deepEqual(queue.items.map((item: Article) => item.title), ['First', 'Second']);
    assert.equal((await call(f, 'editor', 'GET', `/api/member/articles/${restricted.id}`)).statusCode, 404, 'above the Editor\'s level');
    assert.equal((await call(f, 'editor', 'POST', `/api/member/articles/${restricted.id}/approve`, approval(f, restricted))).statusCode, 404);
    assert.deepEqual((await call(f, 'editor', 'GET', '/api/member/articles/counts')).json(), { changesRequested: 0, review: 2, deletionRequests: null });
    assert.deepEqual((await call(f, 'chief', 'GET', '/api/member/articles/counts')).json(), { changesRequested: 0, review: 3, deletionRequests: 0 });
    assert.deepEqual((await call(f, 'reporter', 'GET', '/api/member/articles/counts')).json(), { changesRequested: 0, review: null, deletionRequests: null });
    assert.equal((await call(f, 'reporter', 'GET', '/api/member/articles?scope=queue')).statusCode, 403);
    const page = (await call(f, 'chief', 'GET', '/api/member/articles?scope=queue&limit=2')).json();
    const rest = (await call(f, 'chief', 'GET', `/api/member/articles?scope=queue&cursor=${page.nextCursor}`)).json();
    assert.deepEqual([...page.items, ...rest.items].map((item: Article) => item.id), [first.id, restricted.id, second.id]);
    assert.equal(rest.nextCursor, null);
  });

  it('sets the final level no higher than the approver\'s, and Announce on Discord at level 0 only', async () => {
    const f = await fixture({ editor: 1 });
    const article = await submitted(f);
    assert.deepEqual(fieldCodes(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/approve`, approval(f, article, { securityLevel: 2 }))), ['securityLevel:not_allowed']);
    assert.deepEqual(fieldCodes(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/approve`, approval(f, article, { securityLevel: 1, announce: true }))), ['announce:not_allowed']);
    const approved = await ok(await call(f, 'admin', 'POST', `/api/member/articles/${article.id}/approve`, approval(f, article, { securityLevel: 5 })));
    assert.equal(approved.securityLevel, 5, 'the Admin sets any level');
    assert.equal((await call(f, 'editor', 'GET', `/api/member/articles/${article.id}`)).statusCode, 404, 'now above the Editor');
    assert.equal((await call(f, 'reporter', 'GET', `/api/member/articles/${article.id}`)).statusCode, 404, 'and above its author');
    const mine = (await call(f, 'reporter', 'GET', '/api/member/articles?scope=mine')).json();
    assert.equal(mine.items.some((item: { id: string }) => item.id === article.id), false, 'not in the author\'s list either (plan §3)');
  });

  it('refuses a level outside 0–5 with 400, never 500', async () => {
    const f = await fixture({ editor: 5 });
    const article = await submitted(f);
    for (const securityLevel of [-1, 6]) {
      const response = await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/approve`, approval(f, article, { securityLevel }));
      assert.equal(response.statusCode, 400, response.body);
    }
    const live = await published(f);
    const response = await call(f, 'editor', 'PUT', `/api/member/articles/${live.id}`, { ...draftBody(f), version: live.version, securityLevel: -1 });
    assert.equal(response.statusCode, 400, response.body);
  });

  it('schedules a future release date, which the job publishes on its day; publish now and unschedule', async () => {
    const f = await fixture();
    const article = await published(f, { releaseDate: tomorrow, announce: true });
    assert.equal(article.status, 'scheduled');
    assert.equal(article.announce, true);
    assert.equal(await readable(f, article.id), false);
    assert.equal((await call(f, 'reporter', 'GET', `/api/member/articles/${article.id}`)).json().actions.includes('edit'), false, 'the author no longer edits it');
    const service = new ArticleService(f.test.context);
    assert.equal(asOperationOwner(() => service.publishDue(today)), 0);
    assert.equal(asOperationOwner(() => service.publishDue(tomorrow)), 1);
    const live = await ok(await call(f, 'editor', 'GET', `/api/member/articles/${article.id}`));
    assert.equal(live.status, 'published');
    assert.equal(live.events.at(-1)?.action, 'published');

    const later = await published(f, { releaseDate: tomorrow });
    const back = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${later.id}/unschedule`, { version: later.version }));
    assert.equal(back.status, 'submitted');

    const again = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${later.id}/approve`, approval(f, back, { releaseDate: tomorrow })));
    const now = await ok(await call(f, 'admin', 'POST', `/api/member/articles/${later.id}/publish-now`, { version: again.version }));
    assert.equal(now.status, 'published');
    assert.equal(await readable(f, later.id), true);
  });

  it('clears the final level and Announce on Discord when unscheduling, so the author can fix it again', async () => {
    const f = await fixture({ editor: 3 });
    const high = await published(f, { releaseDate: tomorrow, securityLevel: 3 });
    assert.equal(high.status, 'scheduled');
    assert.equal((await call(f, 'reporter', 'GET', `/api/member/articles/${high.id}`)).statusCode, 404, 'above its level-1 author');
    const unscheduled = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${high.id}/unschedule`, { version: high.version }));
    assert.equal(unscheduled.securityLevel, null, 'unscheduling clears the final level');
    const sentBack = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${high.id}/request-changes`, { version: unscheduled.version, note: 'More detail.' }));
    assert.equal(sentBack.status, 'changes_requested');
    const own = await ok(await call(f, 'reporter', 'GET', `/api/member/articles/${high.id}`));
    assert.ok(own.actions.includes('edit'), 'its author can fix it again');

    const flagged = await published(f, { releaseDate: tomorrow, announce: true });
    const cleared = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${flagged.id}/unschedule`, { version: flagged.version }));
    assert.equal(cleared.announce, false, 'and Announce on Discord');
    const withdrawn = await ok(await call(f, 'reporter', 'POST', `/api/member/articles/${flagged.id}/withdraw`, { version: cleared.version }));
    assert.equal(withdrawn.announce, false, 'so a draft never carries the flag');
  });

  it('sends articles back with a note, takes them back and redrafts rejected ones, always at a version', async () => {
    const f = await fixture();
    const article = await submitted(f);
    assert.deepEqual(fieldCodes(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/request-changes`, { version: article.version })), ['note:required']);
    const back = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/request-changes`, { version: article.version, note: 'Add a source.' }));
    assert.equal(back.status, 'changes_requested');
    const stale = await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/reject`, { version: article.version });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().error, 'conflict');
    const seen = await ok(await call(f, 'reporter', 'GET', `/api/member/articles/${article.id}`));
    assert.equal(seen.events.at(-1)?.note, 'Add a source.');
    assert.equal((await call(f, 'reporter', 'GET', '/api/member/articles/counts')).json().changesRequested, 1);
    const again = await ok(await call(f, 'reporter', 'POST', `/api/member/articles/${article.id}/submit`, { version: seen.version }));
    assert.equal(again.events.at(-1)?.action, 'resubmitted');
    const rejected = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/reject`, { version: again.version }));
    assert.deepEqual(rejected.actions, [], 'an Editor does nothing more with a rejected article');
    assert.deepEqual((await ok(await call(f, 'chief', 'GET', `/api/member/articles/${article.id}`))).actions, ['edit', 'delete']);
    const mine = await ok(await call(f, 'reporter', 'GET', `/api/member/articles/${article.id}`));
    assert.deepEqual(mine.actions, ['redraft', 'discard']);
    const redrafted = await ok(await call(f, 'reporter', 'POST', `/api/member/articles/${article.id}/redraft`, { version: mine.version }));
    assert.equal(redrafted.status, 'draft');
    const sent = await ok(await call(f, 'reporter', 'POST', `/api/member/articles/${article.id}/submit`, { version: redrafted.version }));
    const withdrawn = await ok(await call(f, 'reporter', 'POST', `/api/member/articles/${article.id}/withdraw`, { version: sent.version }));
    assert.equal(withdrawn.status, 'draft');
    assert.equal((await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/approve`, approval(f, withdrawn))).statusCode, 404, 'a draft again');
  });

  it('lets Editors approve their own drafts directly', async () => {
    const f = await fixture();
    const article = await draft(f, 'editor');
    assert.ok(article.actions.includes('approve'));
    const approved = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/approve`, approval(f, article)));
    assert.equal(approved.status, 'published');
  });
});

describe('editing, pinning and proposed edits (plan §4)', () => {
  it('lets Editors edit published articles in place; a higher level clears the flag and unpins', async () => {
    const f = await fixture();
    const article = await published(f, { announce: true });
    const pinned = await ok(await call(f, 'chief', 'POST', `/api/member/articles/${article.id}/pin`, { version: article.version }));
    assert.equal(pinned.pinned, true);
    assert.equal((await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/pin`, { version: pinned.version })).statusCode, 403, 'Chief Editors pin');
    const edited = await ok(await call(f, 'editor', 'PUT', `/api/member/articles/${article.id}`, {
      ...draftBody(f), title: 'Corrected title', securityLevel: 1, version: pinned.version,
    }));
    assert.equal(edited.title, 'Corrected title');
    assert.ok(edited.lastEditedAt, 'shown as Updated');
    assert.deepEqual([edited.securityLevel, edited.pinned, edited.announce], [1, false, false]);
    assert.deepEqual(edited.events.slice(-3).map((event) => event.action), ['edited', 'announce_cleared', 'unpinned']);
    assert.deepEqual(edited.events.at(-3)?.details, { changed: ['title', 'securityLevel', 'announce'], level: { from: 0, to: 1 } });
    assert.deepEqual(fieldCodes(await call(f, 'editor', 'PUT', `/api/member/articles/${article.id}`, { ...draftBody(f), securityLevel: 2, version: edited.version })), ['securityLevel:not_allowed']);
    assert.deepEqual(fieldCodes(await call(f, 'editor', 'PUT', `/api/member/articles/${article.id}`, { ...draftBody(f), releaseDate: tomorrow, version: edited.version })), ['releaseDate:not_allowed']);
    assert.equal((await call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}`, { ...draftBody(f), version: edited.version })).statusCode, 403, 'the author proposes edits instead');
  });

  it('pins one article at a time; unpublishing unpins it', async () => {
    const f = await fixture();
    const one = await published(f);
    const two = await published(f);
    await ok(await call(f, 'chief', 'POST', `/api/member/articles/${one.id}/pin`, { version: one.version }));
    const second = await ok(await call(f, 'admin', 'POST', `/api/member/articles/${two.id}/pin`, { version: two.version }));
    assert.equal(second.pinned, true);
    const first = await ok(await call(f, 'chief', 'GET', `/api/member/articles/${one.id}`));
    assert.equal(first.pinned, false);
    assert.equal(first.events.at(-1)?.action, 'unpinned');
    const down = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${two.id}/unpublish`, { version: second.version, note: 'Outdated' }));
    assert.deepEqual([down.status, down.pinned], ['unpublished', false]);
    assert.equal(await readable(f, two.id), false);
    const up = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${two.id}/republish`, { version: down.version }));
    assert.equal(up.status, 'published');
  });

  it('keeps a Reporter\'s proposed edit beside the live text until an Editor decides it', async () => {
    const f = await fixture();
    const article = await published(f);
    const mine = await ok(await call(f, 'reporter', 'GET', `/api/member/articles/${article.id}`));
    assert.ok(mine.actions.includes('propose'));
    const proposed = await ok(await call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}/revision`, {
      version: mine.version, title: 'Better title', body: 'New body',
    }));
    assert.equal(proposed.revision?.content.title, 'Better title');
    assert.equal(proposed.title, 'Crash landing on Eissentam', 'the published text stays live');
    assert.equal((await call(f, 'editor', 'GET', '/api/member/articles/counts')).json().review, 1);
    const blocked = await call(f, 'editor', 'PUT', `/api/member/articles/${article.id}`, { ...draftBody(f), version: proposed.version });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().error, 'revision_open');
    assert.deepEqual(fieldCodes(await call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}/revision`, { version: proposed.version, releaseDate: today })), ['releaseDate:not_allowed']);
    const back = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/revision/request-changes`, { revisionVersion: proposed.revision!.version, note: 'Shorter' }));
    assert.equal(back.revision?.status, 'changes_requested');
    assert.equal((await call(f, 'reporter', 'GET', '/api/member/articles/counts')).json().changesRequested, 1);
    assert.equal((await call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}/revision`, { version: back.version, title: 'Best title', body: 'New body' })).statusCode, 409, 'the open revision\'s version is needed');
    const resent = await ok(await call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}/revision`, {
      version: back.version, revisionVersion: back.revision!.version, title: 'Best title', body: 'New body',
    }));
    const accepted = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/revision/accept`, { revisionVersion: resent.revision!.version }));
    assert.deepEqual([accepted.title, accepted.body, accepted.revision], ['Best title', 'New body', null]);
    assert.ok(accepted.lastEditedAt);
    assert.equal((await f.test.app.inject({ method: 'GET', url: `/api/articles/${article.id}` })).json().title, 'Best title');
    const another = await ok(await call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}/revision`, { version: accepted.version, title: 'Oops', body: 'x' }));
    const taken = await ok(await call(f, 'reporter', 'POST', `/api/member/articles/${article.id}/revision/withdraw`, { revisionVersion: another.revision!.version }));
    assert.equal(taken.revision, null);
    assert.equal((await call(f, 'admin', 'POST', `/api/member/articles/${article.id}/revision/accept`, { revisionVersion: 1 })).statusCode, 404, 'the Admin decides no proposed edits');
  });
});

describe('deletion (plan §4)', () => {
  it('lets authors request it and Chief Editors decide; deleted articles vanish, restore within 30 days, then go', async () => {
    const f = await fixture();
    const article = await published(f);
    assert.equal((await call(f, 'reporter', 'DELETE', `/api/member/articles/${article.id}?version=${article.version}`)).statusCode, 403, 'approved: no longer the author\'s to delete');
    const current = await ok(await call(f, 'reporter', 'GET', `/api/member/articles/${article.id}`));
    const requested = await ok(await call(f, 'reporter', 'POST', `/api/member/articles/${article.id}/request-deletion`, { version: current.version, reason: 'Wrong system' }));
    assert.equal(requested.deletionRequest?.status, 'open');
    assert.equal(requested.actions.includes('requestDeletion'), false, 'one open request');
    assert.equal((await call(f, 'chief', 'GET', '/api/member/articles/counts')).json().deletionRequests, 1);
    assert.equal((await call(f, 'editor', 'GET', '/api/member/articles?scope=deletions')).statusCode, 403);
    const declined = await ok(await call(f, 'chief', 'POST', `/api/member/articles/${article.id}/decline-deletion`, { version: requested.version, note: 'Still useful' }));
    assert.equal(declined.deletionRequest?.status, 'declined');
    const again = await ok(await call(f, 'reporter', 'POST', `/api/member/articles/${article.id}/request-deletion`, { version: declined.version }));
    const deleted = await ok(await call(f, 'chief', 'POST', `/api/member/articles/${article.id}/accept-deletion`, { version: again.version }));
    assert.ok(deleted.deletedAt);
    assert.deepEqual(deleted.actions, ['restore']);
    assert.equal(await readable(f, article.id), false);
    for (const who of ['reporter', 'editor']) assert.equal((await call(f, who, 'GET', `/api/member/articles/${article.id}`)).statusCode, 404, `${who} no longer sees it`);
    const list = (await call(f, 'chief', 'GET', '/api/member/articles?scope=deleted')).json();
    assert.deepEqual(list.items.map((item: Article) => item.id), [article.id]);
    const restored = await ok(await call(f, 'chief', 'POST', `/api/member/articles/${article.id}/restore`, { version: deleted.version }));
    assert.equal(restored.deletedAt, null);
    assert.equal(await readable(f, article.id), true);

    const gone = await ok(await call(f, 'admin', 'POST', `/api/member/articles/${article.id}/delete`, { version: restored.version }));
    const service = new ArticleService(f.test.context);
    assert.equal(asOperationOwner(() => service.purgeDeleted(new Date(Date.parse(gone.deletedAt!) + 29 * 86_400_000))), 0);
    assert.equal(asOperationOwner(() => service.purgeDeleted(new Date(Date.parse(gone.deletedAt!) + 31 * 86_400_000))), 1);
    assert.equal(getArticleRecord(f.test.context.db, article.id), null);
  });

  it('keeps Chief Editors to their own level', async () => {
    const f = await fixture({ chief: 1 });
    const high = seedArticle(f.test, { securityLevel: 3 });
    assert.equal((await call(f, 'chief', 'POST', `/api/member/articles/${high}/delete`, { version: 1 })).statusCode, 404);
    await ok(await call(f, 'admin', 'POST', `/api/member/articles/${high}/delete`, { version: 1 }));
    assert.equal((await call(f, 'chief', 'GET', '/api/member/articles?scope=deleted')).json().items.length, 0);
  });
});

describe('the Admin\'s Articles tab (plan §3)', () => {
  it('lists every article but drafts, at every level, with counts, and never edits content', async () => {
    const f = await fixture();
    await draft(f);
    const sent = await submitted(f, 'reporter', { title: 'Sent', suggestedLevel: 1 });
    seedArticle(f.test, { title: 'Secret', securityLevel: 5 });
    const list = (await call(f, 'admin', 'GET', '/api/admin/articles')).json();
    assert.deepEqual(list.items.map((item: Article) => item.title).sort(), ['Secret', 'Sent']);
    assert.deepEqual(list.counts, { review: 1, deletionRequests: 0, statuses: { published: 1, submitted: 1 } });
    const queue = (await call(f, 'admin', 'GET', '/api/admin/articles?filter=queue')).json();
    assert.deepEqual(queue.items.map((item: Article) => item.id), [sent.id]);
    assert.equal((await call(f, 'admin', 'GET', '/api/admin/articles?filter=draft')).statusCode, 400);
    const admin = await ok(await call(f, 'admin', 'GET', `/api/admin/articles/${sent.id}`));
    assert.deepEqual(admin.actions, ['approve', 'requestChanges', 'reject', 'delete']);
    assert.equal((await f.test.app.inject({ method: 'PUT', url: `/api/admin/articles/${sent.id}`, headers: { ...CSRF, cookie: f.admin }, payload: { version: 2 } })).statusCode, 404);
    const unauthorised = await f.test.app.inject({ method: 'GET', url: '/api/admin/articles', headers: { cookie: f.cookies.chief } });
    assert.equal(unauthorised.statusCode, 401, 'the member cookie is not the Admin\'s');
  });
});

describe('audit (LOG-14)', () => {
  it('records articles by ID, status and changed field names, never their text or notes', async () => {
    const f = await fixture();
    const article = await submitted(f);
    await ok(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/request-changes`, { version: article.version, note: 'A private note' }));
    const entries = f.test.context.logs.listAudit({}, 200).items;
    const text = JSON.stringify(entries);
    assert.ok(entries.some((entry) => entry.targetType === 'article' && entry.targetId === article.id));
    for (const secret of ['Crash landing', 'whole', 'A private note']) assert.ok(!text.includes(secret), `${secret} is not audited`);
  });
});

describe('All articles (#42)', () => {
  it('lists every article but deleted ones and other members\' drafts, within the level, with the counts per status', async () => {
    const f = await fixture({ reporter: 5, editor: 1, chief: 5 });
    const reporterDraft = await draft(f, 'reporter', { title: 'Reporter draft' });
    const chiefDraft = await draft(f, 'chief', { title: 'Chief draft' });
    const approved = async (title: string) => {
      const article = await submitted(f, 'reporter', { title });
      return ok(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/approve`, approval(f, article)));
    };
    const live = await approved('Live');
    const sent = await submitted(f, 'reporter', { title: 'Rejected', suggestedLevel: 1 });
    const rejected = await ok(await call(f, 'editor', 'POST', `/api/member/articles/${sent.id}/reject`, { version: sent.version }));
    const high = await submitted(f, 'reporter', { title: 'High', suggestedLevel: 3 });
    const doomed = await approved('Deleted');
    await ok(await call(f, 'chief', 'POST', `/api/member/articles/${doomed.id}/delete`, { version: doomed.version }));

    const titles = (page: { items: Article[] }) => page.items.map((item) => item.title).sort();
    const chief = (await call(f, 'chief', 'GET', '/api/member/articles?scope=all')).json();
    assert.deepEqual(titles(chief), ['Chief draft', 'High', 'Live', 'Rejected'], 'the Chief Editor\'s own draft, never the Reporter\'s');
    assert.deepEqual(chief.statuses, { draft: 1, submitted: 1, published: 1, rejected: 1 });
    assert.equal(chief.items[0].title, 'High', 'last changed first');
    const editor = (await call(f, 'editor', 'GET', '/api/member/articles?scope=all')).json();
    assert.deepEqual(titles(editor), ['Live', 'Rejected'], 'nothing above the Editor\'s level');
    assert.deepEqual(editor.statuses, { published: 1, rejected: 1 });
    assert.equal(chief.items.some((item: Article) => item.id === reporterDraft.id), false);
    assert.equal(editor.items.some((item: Article) => item.id === chiefDraft.id || item.id === high.id), false);

    const actions = (page: { items: Article[] }, id: string) => page.items.find((item) => item.id === id)?.actions ?? [];
    assert.ok(actions(chief, live.id).includes('edit'), 'Chief Editors edit others\' published articles');
    assert.ok(actions(chief, rejected.id).includes('edit'), 'and their rejected ones');
    assert.ok(actions(editor, live.id).includes('edit'), 'Editors edit published articles');
    assert.equal(actions(editor, rejected.id).includes('edit'), false, 'but not rejected ones');

    const filtered = (await call(f, 'chief', 'GET', '/api/member/articles?scope=all&status=rejected')).json();
    assert.deepEqual(titles(filtered), ['Rejected']);
    assert.deepEqual(filtered.statuses, chief.statuses, 'the counts ignore the filter');
    const drafts = (await call(f, 'editor', 'GET', '/api/member/articles?scope=all&status=draft')).json();
    assert.deepEqual(drafts.items, [], 'other members\' drafts stay out of the filter too');

    const page = (await call(f, 'chief', 'GET', '/api/member/articles?scope=all&limit=3')).json();
    const rest = (await call(f, 'chief', 'GET', `/api/member/articles?scope=all&limit=3&cursor=${page.nextCursor}`)).json();
    assert.deepEqual([...page.items, ...rest.items].map((item: Article) => item.id), chief.items.map((item: Article) => item.id));
  });

  it('is for Editors and Chief Editors only, and takes a status with no other scope', async () => {
    const f = await fixture();
    for (const who of ['reporter', 'reader']) {
      assert.equal((await call(f, who, 'GET', '/api/member/articles?scope=all')).statusCode, 403, who);
    }
    assert.equal((await f.test.app.inject({ method: 'GET', url: '/api/member/articles?scope=all' })).statusCode, 401);
    assert.equal((await call(f, 'editor', 'GET', '/api/member/articles?scope=queue&status=published')).statusCode, 400);
    assert.equal((await call(f, 'editor', 'GET', '/api/member/articles?scope=all&status=deleted')).statusCode, 400);
    const mine = (await call(f, 'reporter', 'GET', '/api/member/articles')).json();
    assert.equal('statuses' in mine, false, 'only All articles answers the counts');
  });
  it('sorts each scope by title, date, category or author, pages with the sort in its cursors and stays within the scope (#55)', async () => {
    const f = await fixture({ reporter: 5 });
    for (const [title, releaseDate] of [['delta', '2026-01-04'], ['Alpha', '2026-01-02'], ['charlie', '2026-01-01'], ['Bravo', '2026-01-03']]) {
      await draft(f, 'reporter', { title, releaseDate });
    }
    await draft(f, 'other', { title: 'Aardvark' });
    const list = async (query: string) => (await call(f, 'reporter', 'GET', `/api/member/articles?${query}`)).json();
    const titles = (page: { items: Article[] }) => page.items.map((item) => item.title);
    assert.deepEqual(titles(await list('sort=title')), ['Alpha', 'Bravo', 'charlie', 'delta']);
    assert.deepEqual(titles(await list('sort=title&order=desc')), ['delta', 'charlie', 'Bravo', 'Alpha']);
    assert.deepEqual(titles(await list('sort=date')), ['delta', 'Bravo', 'Alpha', 'charlie']);
    assert.deepEqual(titles(await list('sort=date&order=asc')), ['charlie', 'Alpha', 'Bravo', 'delta']);
    const first = await list('sort=title&order=desc&limit=3');
    assert.deepEqual(titles(first), ['delta', 'charlie', 'Bravo']);
    assert.deepEqual(titles(await list(`sort=title&order=desc&limit=3&cursor=${first.nextCursor}`)), ['Alpha']);
    for (const query of [`sort=title&cursor=${first.nextCursor}`, `cursor=${first.nextCursor}`, 'order=asc', 'sort=views']) {
      assert.equal((await call(f, 'reporter', 'GET', `/api/member/articles?${query}`)).statusCode, 400, query);
    }
    const unsorted = await list('limit=3');
    assert.equal((await call(f, 'reporter', 'GET', `/api/member/articles?sort=date&cursor=${unsorted.nextCursor}`)).statusCode, 400);
    const chief = (await call(f, 'chief', 'GET', '/api/member/articles?scope=all&sort=author')).json();
    assert.deepEqual(chief.items, [], 'other members\' drafts stay out of a sorted list');
  });
});

describe('the article list (#55, plan §15.3)', () => {
  /** Articles in every state: the Reporter's own, another Reporter's, high ones, a proposed edit, a deletion request, a deleted one. */
  async function world() {
    const f = await fixture({ reporter: 1, editor: 1, chief: 5 });
    const own = await draft(f, 'reporter', { title: 'Own draft' });
    const othersDraft = await draft(f, 'other', { title: 'Other draft' });
    const sent = await submitted(f, 'other', { title: 'Other submitted' });
    const publish = async (title: string) => {
      const article = await submitted(f, 'reporter', { title });
      return ok(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/approve`, approval(f, article)));
    };
    const live = await publish('Live news');
    const proposed = await ok(await call(f, 'reporter', 'PUT', `/api/member/articles/${live.id}/revision`, { version: live.version, title: 'Better', body: 'New' }));
    const asked = await publish('Asked to go');
    await ok(await call(f, 'reporter', 'POST', `/api/member/articles/${asked.id}/request-deletion`, { version: asked.version, reason: 'Wrong' }));
    const doomed = await publish('Gone news');
    await ok(await call(f, 'chief', 'POST', `/api/member/articles/${doomed.id}/delete`, { version: doomed.version }));
    const high = await submitted(f, 'other', { title: 'High submitted', suggestedLevel: 3 });
    void [own, othersDraft, sent, proposed, high];
    seedArticle(f.test, { title: 'Pinned news', pinned: true });
    return { f, own, othersDraft, sent, live, proposed, asked, doomed, high };
  }
  const list = async (f: Fixture, who: string, query = '') => {
    const response = await call(f, who, 'GET', `/api/member/articles?scope=list${query}`);
    assert.equal(response.statusCode, 200, response.body);
    return response.json() as { items: Article[]; nextCursor: string | null; total: number };
  };
  const titles = (page: { items: Article[] }) => page.items.map((item) => item.title).sort();

  it('lists what each role may see, pinned first, with the total', async () => {
    const { f } = await world();
    const reporter = await list(f, 'reporter');
    assert.deepEqual(titles(reporter), ['Asked to go', 'Live news', 'Own draft', 'Pinned news'],
      'their own articles and the published ones they can read; never others\' drafts or submissions, nor deleted ones');
    assert.equal(reporter.total, reporter.items.length);
    assert.equal(reporter.items[0].title, 'Pinned news', 'the pinned article first');
    const editor = await list(f, 'editor');
    assert.deepEqual(titles(editor), ['Asked to go', 'Live news', 'Other submitted', 'Pinned news'], 'within the level, never others\' drafts');
    const chief = await list(f, 'chief');
    assert.deepEqual(titles(chief), ['Asked to go', 'High submitted', 'Live news', 'Other submitted', 'Pinned news'], 'deleted articles only when asked for');
    const reader = await list(f, 'reader');
    assert.deepEqual(titles(reader), ['Asked to go', 'Live news', 'Pinned news']);
  });

  it('gives a Reporter another member\'s published article without its history, notes or actions', async () => {
    const { f, live, asked } = await world();
    const reporter = await list(f, 'other');
    const item = reporter.items.find((article) => article.id === live.id)!;
    assert.deepEqual([item.events, item.revision, item.deletionRequest, item.actions], [[], null, null, []]);
    const own = (await list(f, 'reporter')).items.find((article) => article.id === asked.id)!;
    assert.equal(own.deletionRequest?.status, 'open', 'their own article keeps its deletion request');
    assert.ok(own.events.length > 0);
  });

  it('filters by statuses, the author and the search filters', async () => {
    const { f, own, sent } = await world();
    assert.deepEqual(titles(await list(f, 'reporter', '&author=me')), ['Asked to go', 'Live news', 'Own draft']);
    assert.deepEqual(titles(await list(f, 'reporter', '&statuses=draft')), ['Own draft']);
    assert.deepEqual(titles(await list(f, 'editor', '&statuses=submitted,proposed')), ['Live news', 'Other submitted'], 'the review queue');
    assert.deepEqual(titles(await list(f, 'chief', '&statuses=deletion_requested')), ['Asked to go']);
    assert.deepEqual(titles(await list(f, 'chief', '&statuses=deleted')), ['Gone news']);
    assert.deepEqual(titles(await list(f, 'chief', '&statuses=deleted,submitted')), ['Gone news', 'High submitted', 'Other submitted']);
    assert.deepEqual(titles(await list(f, 'reporter', '&q=own')), ['Own draft'], 'words find drafts too');
    assert.deepEqual(titles(await list(f, 'editor', '&q=own')), [], 'but never another member\'s draft');
    assert.deepEqual((await list(f, 'reporter', '&q=%2B%2B')).items, [], 'text without a word finds nothing');
    assert.deepEqual(titles(await list(f, 'editor', `&author=me&statuses=submitted`)), []);
    assert.equal((await list(f, 'reporter', `&category=${f.category}&from=${today}&to=${today}`)).items.some((item) => item.id === own.id), true);
    assert.equal((await list(f, 'editor', `&statuses=submitted&q=other`)).items[0].id, sent.id);
  });

  it('counts a published article whose proposed edit was sent back as Changes requested, as the header count does', async () => {
    const { f, proposed } = await world();
    assert.deepEqual(titles(await list(f, 'reporter', '&author=me&statuses=changes_requested')), []);
    await ok(await call(f, 'editor', 'POST', `/api/member/articles/${proposed.id}/revision/request-changes`,
      { revisionVersion: proposed.revision!.version, note: 'Shorter' }));
    const sentBack = await list(f, 'reporter', '&author=me&statuses=changes_requested');
    assert.deepEqual(titles(sentBack), ['Live news']);
    assert.equal(sentBack.items[0].revision?.status, 'changes_requested');
    assert.deepEqual(titles(await list(f, 'editor', '&statuses=proposed')), [], 'no longer waiting for review');
  });

  it('refuses statuses the role does not get, unknown ones and filters with other scopes', async () => {
    const { f } = await world();
    assert.equal((await call(f, 'reporter', 'GET', '/api/member/articles?scope=list&statuses=proposed')).statusCode, 403);
    for (const status of ['deletion_requested', 'deleted']) {
      assert.equal((await call(f, 'editor', 'GET', `/api/member/articles?scope=list&statuses=${status}`)).statusCode, 403, status);
    }
    for (const query of ['scope=list&statuses=draft,nonsense', 'scope=list&statuses=', 'scope=list&status=draft', 'scope=mine&statuses=draft',
      'scope=all&author=me', 'scope=mine&q=x', 'scope=list&from=yesterday', 'scope=list&author=you']) {
      assert.equal((await call(f, 'chief', 'GET', `/api/member/articles?${query}`)).statusCode, 400, query);
    }
    assert.equal((await f.test.app.inject({ method: 'GET', url: '/api/member/articles?scope=list' })).statusCode, 401);
  });

  it('sorts and pages with the sort in its cursors, the pinned article staying first', async () => {
    const { f } = await world();
    const sorted = await list(f, 'chief', '&sort=title');
    assert.deepEqual(sorted.items.map((item) => item.title), ['Pinned news', 'Asked to go', 'High submitted', 'Live news', 'Other submitted']);
    const first = await list(f, 'chief', '&sort=title&order=desc&limit=2');
    const second = await list(f, 'chief', `&sort=title&order=desc&limit=2&cursor=${first.nextCursor}`);
    const third = await list(f, 'chief', `&sort=title&order=desc&limit=2&cursor=${second.nextCursor}`);
    assert.deepEqual([...first.items, ...second.items, ...third.items].map((item) => item.title),
      ['Pinned news', 'Other submitted', 'Live news', 'High submitted', 'Asked to go']);
    assert.equal(third.nextCursor, null);
    assert.equal(first.total, 5);
    assert.equal((await call(f, 'chief', 'GET', `/api/member/articles?scope=list&sort=date&cursor=${first.nextCursor}`)).statusCode, 400);
  });

  it('pages by title when the titles are 150 characters of a non-Latin script (#55)', async () => {
    const f = await fixture({ reporter: 1, editor: 1, chief: 5 });
    for (const mark of ['ア', 'イ', 'ウ']) seedArticle(f.test, { title: `${mark}${'語'.repeat(147)}😀` });
    const first = await list(f, 'chief', '&sort=title&limit=1');
    assert.ok(first.nextCursor && first.nextCursor.length > 512, `a long cursor (${first.nextCursor?.length})`);
    const second = await list(f, 'chief', `&sort=title&limit=1&cursor=${first.nextCursor}`);
    const third = await list(f, 'chief', `&sort=title&limit=1&cursor=${second.nextCursor}`);
    assert.deepEqual([first, second, third].map((page) => page.items[0].title[0]), ['ア', 'イ', 'ウ']);
    for (const path of [`/api/articles/search?sort=title&limit=1`]) {
      const page = (await f.test.app.inject({ method: 'GET', url: path })).json() as { nextCursor: string };
      const next = await f.test.app.inject({ method: 'GET', url: `${path}&cursor=${page.nextCursor}` });
      assert.equal(next.statusCode, 200, next.body);
    }
  });
});
