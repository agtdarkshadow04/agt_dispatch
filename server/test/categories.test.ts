import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { MemberRole } from '../../src/lib/api';
import { CSRF, createMember, createTestServer, memberCookie, seedArticle, setupAdmin } from './helpers';
import type { TestServer } from './helpers';

// Category management (#7, docs/PLAN.md §5.3): Chief Editors only; rename, reorder, add, retire.

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });
async function server() {
  const created = await createTestServer();
  servers.push(created);
  return created;
}

async function chief(test: TestServer, role: MemberRole = 'Chief Editor') {
  const username = role.replace(' ', '').toLowerCase();
  await createMember(test, { username, displayName: role, role });
  return { cookie: await memberCookie(test, username), ...CSRF };
}

type Headers = Record<string, string>;
const managed = async (test: TestServer, headers: Headers) =>
  (await test.app.inject({ method: 'GET', url: '/api/member/categories', headers })).json().items as
    { id: string; name: string; position: number; active: boolean; version: number; articles: number }[];

describe('categories', () => {
  it('starts with the four seeded categories, in order, for everyone', async () => {
    const test = await server();
    const response = await test.app.inject({ method: 'GET', url: '/api/categories' });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().items.map((category: { name: string }) => category.name),
      ['Announcements', 'Events', 'Community News', 'Game News']);
  });

  it('lets only Chief Editors manage them (403 for every other role, 401 for visitors and the Admin)', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    const [first] = (await test.app.inject({ method: 'GET', url: '/api/categories' })).json().items;
    const calls = (headers: Headers) => [
      test.app.inject({ method: 'GET', url: '/api/member/categories', headers }),
      test.app.inject({ method: 'POST', url: '/api/member/categories', headers, payload: { name: 'Lore' } }),
      test.app.inject({ method: 'PUT', url: `/api/member/categories/${first.id}`, headers, payload: { name: 'X', active: true, version: 1 } }),
      test.app.inject({ method: 'PUT', url: '/api/member/categories/order', headers, payload: { ids: [] } }),
    ];
    for (const role of ['Reader', 'Reporter', 'Editor'] as const) {
      for (const response of await Promise.all(calls(await chief(test, role)))) {
        assert.equal(response.statusCode, 403, role);
        assert.equal(response.json().error, 'forbidden');
      }
    }
    for (const response of await Promise.all(calls({ ...CSRF }))) assert.equal(response.statusCode, 401);
    for (const response of await Promise.all(calls({ cookie: admin, ...CSRF }))) assert.equal(response.statusCode, 401);
    assert.equal((await managed(test, await chief(test))).length, 4, 'nothing changed');
  });

  it('needs the CSRF header on writes', async () => {
    const test = await server();
    const { cookie } = await chief(test);
    const response = await test.app.inject({ method: 'POST', url: '/api/member/categories', headers: { cookie }, payload: { name: 'Lore' } });
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().error, 'csrf');
  });

  it('adds a category at the end, refusing empty, long and duplicate names', async () => {
    const test = await server();
    const headers = await chief(test);
    const created = await test.app.inject({ method: 'POST', url: '/api/member/categories', headers, payload: { name: '  Lore  ' } });
    assert.equal(created.statusCode, 201, created.body);
    assert.equal(created.json().category.name, 'Lore');
    assert.equal(created.json().category.position, 5);
    assert.equal(created.json().category.active, true);
    for (const [name, code] of [['', 'required'], ['x'.repeat(41), 'too_long'], ['game news', 'duplicate'], ['A\u0007B', 'invalid_format']]) {
      const response = await test.app.inject({ method: 'POST', url: '/api/member/categories', headers, payload: { name } });
      assert.equal(response.statusCode, 400, name);
      assert.equal(response.json().error, 'validation_failed');
      assert.equal(response.json().fields[0].field, 'name');
      assert.equal(response.json().fields[0].code, code);
    }
  });

  it('renames and retires at the current version, with 409 on a stale one; retired ones leave the public list', async () => {
    const test = await server();
    const headers = await chief(test);
    const [first] = await managed(test, headers);
    seedArticle(test, { categoryId: first.id });
    const renamed = await test.app.inject({
      method: 'PUT', url: `/api/member/categories/${first.id}`, headers, payload: { name: 'News', active: false, version: first.version },
    });
    assert.equal(renamed.statusCode, 200, renamed.body);
    assert.equal(renamed.json().category.name, 'News');
    assert.equal(renamed.json().category.active, false);
    assert.equal(renamed.json().category.articles, 1);
    const stale = await test.app.inject({
      method: 'PUT', url: `/api/member/categories/${first.id}`, headers, payload: { name: 'Again', active: true, version: first.version },
    });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().error, 'conflict');
    const publicList = (await test.app.inject({ method: 'GET', url: '/api/categories' })).json().items;
    assert.ok(!publicList.some((category: { id: string }) => category.id === first.id));
    // Its articles keep it.
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/articles/front-page' })).json().articles[0].category.name, 'News');
    const missing = await test.app.inject({
      method: 'PUT', url: '/api/member/categories/5f0c3a1e-2b4d-4c6e-8f10-123456789abc', headers, payload: { name: 'X', active: true, version: 1 },
    });
    assert.equal(missing.statusCode, 404);
    const own = await test.app.inject({
      method: 'PUT', url: `/api/member/categories/${first.id}`, headers, payload: { name: 'NEWS', active: false, version: first.version + 1 },
    });
    assert.equal(own.statusCode, 200, 'a category may change the case of its own name');
  });

  it('reorders when given every category once, and refuses anything else with 409', async () => {
    const test = await server();
    const headers = await chief(test);
    const ids = (await managed(test, headers)).map((category) => category.id);
    const reversed = [...ids].reverse();
    const response = await test.app.inject({ method: 'PUT', url: '/api/member/categories/order', headers, payload: { ids: reversed } });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json().items.map((category: { id: string }) => category.id), reversed);
    assert.deepEqual(response.json().items.map((category: { position: number }) => category.position), [1, 2, 3, 4]);
    for (const wrong of [ids.slice(1), [...ids, ids[0]], [ids[0], ids[0], ids[1], ids[2]]]) {
      const refused = await test.app.inject({ method: 'PUT', url: '/api/member/categories/order', headers, payload: { ids: wrong } });
      assert.equal(refused.statusCode, 409);
    }
  });

  it('audits every change with the category\'s name and changed fields', async () => {
    const test = await server();
    const headers = await chief(test);
    const [first] = await managed(test, headers);
    await test.app.inject({ method: 'PUT', url: `/api/member/categories/${first.id}`, headers, payload: { name: 'News', active: true, version: first.version } });
    const entry = test.context.logs.listAudit({}, 200).items.find((candidate) => candidate.action === 'replaceCategory');
    assert.ok(entry);
    assert.equal(entry.targetType, 'category');
    assert.equal(entry.targetId, first.id);
    assert.deepEqual(entry.details, { name: 'News', changed: ['name'] });
    assert.equal(entry.actor, 'chiefeditor');
  });
});
