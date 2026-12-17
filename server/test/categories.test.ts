import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { MemberRole } from '../../src/lib/api';
import { asOperationOwner } from '../dataWrite';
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

// Civilizations added by hand (#11, docs/PLAN.md §2, §5.3): Chief Editors only; offered at once, `manual`.
describe('civilizations added by hand', () => {
  const add = (test: TestServer, headers: Headers, name: string) =>
    test.app.inject({ method: 'POST', url: '/api/member/civilizations', headers, payload: { name } });

  it('lets only Chief Editors add one (403 for every other role, 401 for visitors and the Admin, CSRF needed)', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    for (const role of ['Reader', 'Reporter', 'Editor'] as const) {
      const response = await add(test, await chief(test, role), 'Lone Wanderers');
      assert.equal(response.statusCode, 403, role);
      assert.equal(response.json().error, 'forbidden');
    }
    assert.equal((await add(test, { ...CSRF }, 'Lone Wanderers')).statusCode, 401);
    assert.equal((await add(test, { cookie: admin, ...CSRF }, 'Lone Wanderers')).statusCode, 401);
    const { cookie } = await chief(test);
    const noCsrf = await add(test, { cookie }, 'Lone Wanderers');
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(noCsrf.json().error, 'csrf');
    assert.deepEqual({ ...test.context.db.prepare("SELECT count(*) AS n FROM civilizations WHERE source = 'manual'").get() as object }, { n: 0 });
  });

  it('adds it offered and manual, refusing empty, long, control-character and taken names', async () => {
    const test = await server();
    const headers = await chief(test);
    const created = await add(test, headers, '  Lone Wanderers  ');
    assert.equal(created.statusCode, 201, created.body);
    const { civilization } = created.json();
    assert.equal(civilization.name, 'Lone Wanderers');

    // Offered in the article form at once, and marked as added by hand for the Admin.
    const offered = (await test.app.inject({ method: 'GET', url: '/api/member/civilizations', headers })).json().items as { id: string; name: string }[];
    assert.ok(offered.some((item) => item.id === civilization.id && item.name === 'Lone Wanderers'));
    const row = test.context.db.prepare('SELECT source, selected, listed, is_new FROM civilizations WHERE id = ?').get(civilization.id) as object;
    assert.deepEqual({ ...row }, { source: 'manual', selected: 1, listed: 1, is_new: 0 });

    // A name any civilization has, ignoring case and Unicode form, is taken: `duplicate` when it is offered, and
    // `not_offered` when the list has it but the Admin has not selected it.
    asOperationOwner(() => test.context.db.exec(`UPDATE civilizations SET selected = 0 WHERE name = 'Portal Insurance'`));
    for (const [name, code] of [
      ['', 'required'], ['   ', 'required'], ['x'.repeat(101), 'too_long'], ['A\u0007B', 'invalid_format'],
      ['lone wanderers', 'duplicate'], ['ALLIANCE OF GALACTIC TRAVELLERS', 'duplicate'], ['portal insurance', 'not_offered'],
    ]) {
      const response = await add(test, headers, name);
      assert.equal(response.statusCode, 400, name);
      assert.equal(response.json().error, 'validation_failed');
      assert.deepEqual([response.json().fields[0].field, response.json().fields[0].code], ['name', code], name);
    }
    assert.equal((await add(test, headers, 'Cafe\u0301 Crew')).statusCode, 201);
    assert.equal((await add(test, headers, 'caf\u00e9 crew')).json().fields[0].code, 'duplicate', 'NFC');
    assert.equal((await add(test, headers, 'x'.repeat(100))).statusCode, 201, '100 characters fit');

    // An entry added by hand that the Admin cleared is not added again: the Chief Editor is told to ask for it.
    asOperationOwner(() => test.context.db.prepare('UPDATE civilizations SET selected = 0 WHERE id = ?').run(civilization.id));
    assert.equal((await add(test, headers, 'LONE WANDERERS')).json().fields[0].code, 'not_offered');

    // Undeclared properties are refused.
    const extra = await test.app.inject({ method: 'POST', url: '/api/member/civilizations', headers, payload: { name: 'Other', selected: false } });
    assert.equal(extra.statusCode, 400);
  });

  it('is audited with its name', async () => {
    const test = await server();
    const created = (await add(test, await chief(test), 'Lone Wanderers')).json().civilization;
    const entry = test.context.logs.listAudit({}, 200).items.find((candidate) => candidate.action === 'createCivilization');
    assert.ok(entry);
    assert.equal(entry.targetType, 'civilization');
    assert.equal(entry.targetId, created.id);
    assert.deepEqual(entry.details, { name: 'Lone Wanderers' });
    assert.equal(entry.actor, 'chiefeditor');
  });
  // Deleting one (#11): a mistyped entry added by hand that no article names. Directory entries are never deleted.
  const list = (test: TestServer, headers: Headers) => test.app.inject({ method: 'GET', url: '/api/member/civilizations/manual', headers });
  const remove = (test: TestServer, headers: Headers, id: string, admin = false) =>
    test.app.inject({ method: 'DELETE', url: `/api/${admin ? 'admin' : 'member'}/civilizations/${id}`, headers });
  const seedId = (test: TestServer, name: string) =>
    (test.context.db.prepare('SELECT id FROM civilizations WHERE name = ?').get(name) as { id: string }).id;

  it('lets only Chief Editors list and delete them on the member routes, and only the Admin on the admin route', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    const headers = await chief(test);
    const { id } = (await add(test, headers, 'Lone Wanderers')).json().civilization;
    for (const role of ['Reader', 'Reporter', 'Editor'] as const) {
      const other = await chief(test, role);
      assert.equal((await list(test, other)).statusCode, 403, role);
      const refused = await remove(test, other, id);
      assert.equal(refused.statusCode, 403, role);
      assert.equal(refused.json().error, 'forbidden');
    }
    assert.equal((await list(test, {})).statusCode, 401);
    assert.equal((await remove(test, { ...CSRF }, id)).statusCode, 401);
    assert.equal((await remove(test, { cookie: admin, ...CSRF }, id)).statusCode, 401, 'the Admin cookie on a member route');
    assert.equal((await remove(test, headers, id, true)).statusCode, 401, 'a member cookie on the admin route');
    const noCsrf = await remove(test, { cookie: headers.cookie }, id);
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(noCsrf.json().error, 'csrf');
    assert.equal((await remove(test, { cookie: admin }, id, true)).json().error, 'csrf');
    assert.ok(test.context.db.prepare('SELECT 1 FROM civilizations WHERE id = ?').get(id), 'still there');
  });

  it('deletes one no article names, and keeps directory entries and ones an article names', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    const headers = await chief(test);
    const wanderers = (await add(test, headers, 'Lone Wanderes')).json().civilization.id as string;
    const drifters = (await add(test, headers, 'Drifters')).json().civilization.id as string;
    const nomads = (await add(test, headers, 'Nomads')).json().civilization.id as string;
    // An article of any status names it: a published one, or a draft only its author sees.
    seedArticle(test, { civilizationId: drifters });
    seedArticle(test, { civilizationId: nomads, status: 'draft' });
    asOperationOwner(() => test.context.db.prepare('UPDATE civilizations SET selected = 0 WHERE id = ?').run(nomads));

    const listed = await list(test, headers);
    assert.equal(listed.statusCode, 200);
    assert.deepEqual(listed.json().items, [
      { id: drifters, name: 'Drifters', selected: true, inUse: true },
      { id: wanderers, name: 'Lone Wanderes', selected: true, inUse: false },
      { id: nomads, name: 'Nomads', selected: false, inUse: true },
    ]);
    const adminItems = (await test.app.inject({ method: 'GET', url: '/api/admin/civilizations', headers: { cookie: admin } })).json().items as
      { id: string; source: string; inUse: boolean }[];
    assert.deepEqual(adminItems.filter((item) => item.source === 'manual').map((item) => [item.id, item.inUse]),
      [[drifters, true], [wanderers, false], [nomads, true]]);
    assert.equal(adminItems.find((item) => item.id === seedId(test, 'Portal Insurance'))?.inUse, false);

    // Refused: in use (member and Admin alike), a directory entry, an unknown or malformed ID.
    for (const [id, status, error] of [
      [drifters, 409, 'civilization_in_use'], [nomads, 409, 'civilization_in_use'],
      [seedId(test, 'Portal Insurance'), 409, 'civilization_from_directory'],
      ['00000000-0000-4000-8000-000000000000', 404, 'not_found'], ['not-a-uuid', 404, 'not_found'],
    ] as const) {
      for (const asAdmin of [false, true]) {
        const response = await remove(test, asAdmin ? { cookie: admin, ...CSRF } : headers, id, asAdmin);
        assert.equal(response.statusCode, status, `${id} ${asAdmin}`);
        assert.equal(response.json().error, error, `${id} ${asAdmin}`);
      }
    }
    assert.equal((test.context.db.prepare('SELECT count(*) AS n FROM civilizations').get() as { n: number }).n, 44 + 3);

    // Deleted: gone from both lists and the article form, and the name is free again.
    const deleted = await remove(test, headers, wanderers);
    assert.equal(deleted.statusCode, 204, deleted.body);
    assert.equal(deleted.body, '');
    assert.deepEqual((await list(test, headers)).json().items.map((item: { id: string }) => item.id), [drifters, nomads]);
    const offered = (await test.app.inject({ method: 'GET', url: '/api/member/civilizations', headers })).json().items as { id: string }[];
    assert.ok(!offered.some((item) => item.id === wanderers));
    assert.equal((await remove(test, headers, wanderers)).statusCode, 404, 'only once');
    const retyped = await add(test, headers, 'Lone Wanderes');
    assert.equal(retyped.statusCode, 201);

    // The Admin deletes one too.
    assert.equal((await remove(test, { cookie: admin, ...CSRF }, retyped.json().civilization.id, true)).statusCode, 204);
    assert.deepEqual((await list(test, headers)).json().items.map((item: { id: string }) => item.id), [drifters, nomads]);
  });

  it('audits a deletion with its name, refused or not', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    const headers = await chief(test);
    const id = (await add(test, headers, 'Lone Wanderes')).json().civilization.id as string;
    const used = (await add(test, headers, 'Drifters')).json().civilization.id as string;
    seedArticle(test, { civilizationId: used });
    await remove(test, headers, used);
    await remove(test, { cookie: admin, ...CSRF }, id, true);
    const entries = test.context.logs.listAudit({}, 200).items;
    const refused = entries.find((candidate) => candidate.action === 'deleteCivilization');
    assert.ok(refused);
    assert.deepEqual([refused.targetType, refused.targetId, refused.details, refused.actor], ['civilization', used, { name: 'Drifters', error: 'civilization_in_use' }, 'chiefeditor']);
    const byAdmin = entries.find((candidate) => candidate.action === 'deleteAdminCivilization');
    assert.ok(byAdmin);
    assert.deepEqual([byAdmin.targetType, byAdmin.targetId, byAdmin.details], ['civilization', id, { name: 'Lone Wanderes' }]);
  });
});
