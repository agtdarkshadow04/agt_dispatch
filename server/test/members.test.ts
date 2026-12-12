import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { asOperationOwner } from '../dataWrite';
import { upsertIamMember } from '../repository';
import { MEMBER_SESSION_COOKIE, SESSION_COOKIE } from '../session';
import {
  ADMIN, CSRF, MEMBER_PASSWORD, cookieFrom, createMember, createTestServer, memberCookie, multipart, setupAdmin,
} from './helpers';
import type { TestServer } from './helpers';
import type { MemberRole } from '../../src/lib/api';

// Member accounts (#6, spec §9.4: MEM-1..MEM-11, AUTH-4; display names, docs/PLAN.md §3).

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });
async function server(config?: string) {
  const created = await createTestServer({ config });
  servers.push(created);
  return created;
}

const sessionOf = (test: TestServer, cookie: string) => test.app.inject({ method: 'GET', url: '/api/member/session', headers: { cookie } });
const login = (test: TestServer, username: string, password: string, headers: Record<string, string> = CSRF) =>
  test.app.inject({ method: 'POST', url: '/api/member/login', headers, payload: { username, password } });
const sessionCount = (test: TestServer) => (test.context.db.prepare('SELECT count(*) AS n FROM member_sessions').get() as { n: number }).n;

/** An AGT member stored as their first sign-in would (IAM-7). */
function seedIamMember(test: TestServer, role: MemberRole = 'Reporter') {
  return asOperationOwner(() => upsertIamMember(test.context.db, '5f0c3a1e-2b4d-4c6e-8f10-123456789abc',
    { travellerId: '00000000-A0B0-0000', travellerName: 'ExampleTraveller', permission: 'WRITE', role, securityLevel: 2 }, false));
}

describe('member sign-in (MEM-3, MEM-4, MEM-6)', () => {
  it('signs a local member in with a trimmed, lowercased username and sets the member cookie', async () => {
    const test = await server();
    await createMember(test, { username: 'editor.one', displayName: 'IGravemind', role: 'Editor', securityLevel: 3 });
    const response = await login(test, '  Editor.ONE ', MEMBER_PASSWORD);
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(Object.keys(response.json()).sort(), ['authSource', 'displayName', 'id', 'role', 'securityLevel', 'username']);
    assert.equal(response.json().username, 'editor.one');
    assert.equal(response.json().displayName, 'IGravemind');
    assert.equal(response.json().role, 'Editor');
    assert.equal(response.json().securityLevel, 3);
    const cookie = String(response.headers['set-cookie']);
    assert.match(cookie, new RegExp(`^${MEMBER_SESSION_COOKIE}=[A-Za-z0-9_-]{43};`));
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    // Only the token's hash is stored.
    const token = cookieFrom(response).split('=')[1];
    assert.equal(test.context.db.prepare('SELECT 1 FROM member_sessions WHERE token_hash = ?').get(token), undefined);
    assert.equal((await sessionOf(test, cookieFrom(response))).json().username, 'editor.one');
  });

  it('answers a wrong password, an unknown username, a deactivated member and an AGT member alike', async () => {
    const test = await server();
    const cookie = await setupAdmin(test);
    const member = await createMember(test);
    seedIamMember(test);
    const attempts = [
      ['reporter1', 'wrong password 1234'],
      ['nobody', MEMBER_PASSWORD],
      ['ExampleTraveller', MEMBER_PASSWORD],
    ] as const;
    for (const [username, password] of attempts) {
      const response = await login(test, username, password);
      assert.equal(response.statusCode, 401, username);
      assert.equal(response.json().error, 'invalid_credentials');
    }
    await test.app.inject({ method: 'PUT', url: `/api/admin/members/${member.id}`, headers: { ...CSRF, cookie }, payload: { displayName: 'Reporter One', role: 'Reporter', securityLevel: 0, isActive: false } });
    const inactive = await login(test, 'reporter1', MEMBER_PASSWORD);
    assert.equal(inactive.statusCode, 401);
    assert.equal(inactive.json().error, 'invalid_credentials');
  });

  it('needs the CSRF header and has its own rate limit (SEC-5, SEC-7)', async () => {
    const test = await server('rateLimits:\n  login:\n    max: 2\n');
    await createMember(test);
    assert.equal((await login(test, 'reporter1', MEMBER_PASSWORD, {})).json().error, 'csrf');
    // The Admin's sign-in counter is separate: two admin attempts leave the member's untouched.
    for (let i = 0; i < 2; i += 1) {
      await test.app.inject({ method: 'POST', url: '/api/admin/login', headers: CSRF, payload: { username: 'x', password: 'y' } });
    }
    assert.equal((await login(test, 'reporter1', 'wrong password 1234')).statusCode, 401);
    assert.equal((await login(test, 'reporter1', MEMBER_PASSWORD)).statusCode, 200);
    const limited = await login(test, 'reporter1', MEMBER_PASSWORD);
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().error, 'rate_limited');
  });

  it('signs out with 204, ending the session', async () => {
    const test = await server();
    await createMember(test);
    const cookie = await memberCookie(test);
    const other = await memberCookie(test);
    const response = await test.app.inject({ method: 'POST', url: '/api/member/logout', headers: { ...CSRF, cookie } });
    assert.equal(response.statusCode, 204);
    assert.match(String(response.headers['set-cookie']), new RegExp(`^${MEMBER_SESSION_COOKIE}=;`));
    assert.equal((await sessionOf(test, cookie)).statusCode, 401);
    assert.equal((await sessionOf(test, other)).statusCode, 200, 'only the current session ends');
    assert.equal(sessionCount(test), 1);
  });

  it('signs out on all devices with allDevices, ending only that member\'s sessions (MEM-11)', async () => {
    const test = await server();
    await createMember(test);
    await createMember(test, { username: 'someone.else', displayName: 'Someone Else' });
    const first = await memberCookie(test);
    const second = await memberCookie(test);
    const stranger = await memberCookie(test, 'someone.else');
    const noCsrf = await test.app.inject({ method: 'POST', url: '/api/member/logout', headers: { cookie: first }, payload: { allDevices: true } });
    assert.equal(noCsrf.json().error, 'csrf');
    const response = await test.app.inject({ method: 'POST', url: '/api/member/logout', headers: { ...CSRF, cookie: first }, payload: { allDevices: true } });
    assert.equal(response.statusCode, 204);
    assert.match(String(response.headers['set-cookie']), new RegExp(`^${MEMBER_SESSION_COOKIE}=;`));
    assert.equal((await sessionOf(test, first)).statusCode, 401);
    assert.equal((await sessionOf(test, second)).statusCode, 401);
    assert.equal((await sessionOf(test, stranger)).statusCode, 200, 'another member stays signed in');
    const entry = test.context.logs.listAudit({}, 50).items.find((item) => item.action === 'memberLogout')!;
    assert.deepEqual(entry.details, { allDevices: true });
  });
});

describe('separation of the Admin and members (MEM-5)', () => {
  it('accepts only the member cookie on member routes and only the Admin cookie on admin routes', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    await createMember(test);
    const member = await memberCookie(test);
    assert.equal((await sessionOf(test, admin)).statusCode, 401, 'the Admin cookie is no member session');
    const asMember = await test.app.inject({ method: 'GET', url: '/api/admin/members', headers: { cookie: member } });
    assert.equal(asMember.statusCode, 401, 'a member cookie is no Admin session');
    // A request with both cookies is judged by the route's mode alone.
    const both = `${admin}; ${member}`;
    assert.equal((await sessionOf(test, both)).json().username, 'reporter1');
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/admin/members', headers: { cookie: both } })).statusCode, 200);
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/admin/session', headers: { cookie: member.replace(MEMBER_SESSION_COOKIE, SESSION_COOKIE) } })).statusCode, 401);
  });

  it('rejects every member route without a member session, and every member write without the CSRF header', async () => {
    const test = await server();
    await createMember(test);
    const cookie = await memberCookie(test);
    const routes = test.app.apiRoutes.filter((route) => route.url.startsWith('/api/member/') && !route.url.endsWith('/login'));
    assert.ok(routes.length >= 3);
    for (const route of routes) {
      const method = route.method as 'GET' | 'POST';
      const anonymous = await test.app.inject({ method, url: route.url, headers: CSRF });
      assert.equal(anonymous.statusCode, 401, `${route.method} ${route.url}`);
      assert.equal(anonymous.json().error, 'unauthorized');
      if (method !== 'GET') {
        const noCsrf = await test.app.inject({ method, url: route.url, headers: { cookie } });
        assert.equal(noCsrf.json().error, 'csrf', `${route.method} ${route.url} without CSRF`);
      }
    }
  });

  it('accepts no bearer token', async () => {
    const test = await server();
    await createMember(test);
    const token = (await memberCookie(test)).split('=')[1];
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/member/session', headers: { authorization: `Bearer ${token}` } })).statusCode, 401);
  });
});

describe('the member\'s password (MEM-6, AUTH-4)', () => {
  it('changes it with the current one, ending the other sessions and keeping the current one', async () => {
    const test = await server();
    await createMember(test);
    const first = await memberCookie(test);
    const second = await memberCookie(test);
    const change = (cookie: string, currentPassword: string, password: string) =>
      test.app.inject({ method: 'POST', url: '/api/member/password', headers: { ...CSRF, cookie }, payload: { currentPassword, password } });
    assert.equal((await change(first, 'not the password', 'a new password 5678')).json().error, 'invalid_credentials');
    const short = await change(first, MEMBER_PASSWORD, 'short');
    assert.equal(short.statusCode, 400);
    assert.equal(short.json().fields[0].code, 'too_short');
    const changed = await change(first, MEMBER_PASSWORD, 'a new password 5678');
    assert.equal(changed.statusCode, 200);
    assert.equal(changed.json().username, 'reporter1');
    assert.equal((await sessionOf(test, first)).statusCode, 200, 'the current session stays');
    assert.equal((await sessionOf(test, second)).statusCode, 401, 'the other sessions end');
    assert.equal((await login(test, 'reporter1', 'a new password 5678')).statusCode, 200);
  });
});

describe('the Members tab (MEM-7)', () => {
  it('creates local members, refusing bad and duplicate usernames and names, and weak passwords', async () => {
    const test = await server();
    const cookie = await setupAdmin(test);
    const create = (payload: Record<string, unknown>) =>
      test.app.inject({ method: 'POST', url: '/api/admin/members', headers: { ...CSRF, cookie }, payload });
    const created = await create({ username: ' New.Member ', displayName: ' AGTDarkShadow04 ', role: 'Chief Editor', securityLevel: 4, password: MEMBER_PASSWORD });
    assert.equal(created.statusCode, 201, created.body);
    assert.deepEqual(created.json().notices, []);
    assert.deepEqual(
      Object.keys(created.json().member).sort(),
      ['agtTravellerId', 'authSource', 'createdAt', 'displayName', 'iamPermission', 'id', 'isActive', 'role', 'securityLevel', 'updatedAt', 'username'],
    );
    assert.equal(created.json().member.username, 'new.member');
    assert.equal(created.json().member.displayName, 'AGTDarkShadow04');
    assert.equal(created.json().member.securityLevel, 4);
    const levelZero = await create({ username: 'level.zero', displayName: 'Level Zero', role: 'Reader', password: MEMBER_PASSWORD });
    assert.equal(levelZero.json().member.securityLevel, 0, 'a local member\'s level defaults to 0 (MEM-2)');
    seedIamMember(test);
    for (const [payload, field, code] of [
      [{ username: 'new.member' }, 'username', 'duplicate'],
      [{ username: 'ab' }, 'username', 'too_short'],
      [{ username: 'has space' }, 'username', 'invalid_format'],
      [{ password: 'short' }, 'password', 'too_short'],
      [{ displayName: '  ' }, 'displayName', 'required'],
      [{ displayName: 'x'.repeat(43) }, 'displayName', 'too_long'],
      [{ displayName: 'Bell\u0007' }, 'displayName', 'invalid_format'],
      // Unique ignoring case, in NFC, among every member's name, AGT Traveller Names included (plan §3).
      [{ displayName: 'agtdarkshadow04' }, 'displayName', 'duplicate'],
      [{ displayName: ' EXAMPLETRAVELLER ' }, 'displayName', 'duplicate'],
    ] as const) {
      const response = await create({ username: 'other', displayName: 'Other', role: 'Reader', password: MEMBER_PASSWORD, ...payload });
      assert.equal(response.statusCode, 400, JSON.stringify(payload));
      assert.deepEqual(response.json().fields.map((error: { field: string; code: string }) => [error.field, error.code]), [[field, code]]);
    }
    const role = await create({ username: 'other', displayName: 'Other', role: 'Admin', password: MEMBER_PASSWORD });
    assert.equal(role.statusCode, 400, 'only the app\'s roles');
    const level = await create({ username: 'other', displayName: 'Other', role: 'Reader', securityLevel: 6, password: MEMBER_PASSWORD });
    assert.equal(level.statusCode, 400, 'levels 0–5 only');
  });

  it('lists members newest first, a page at a time, and searches usernames and names (API-8)', async () => {
    const test = await server();
    const cookie = await setupAdmin(test);
    for (let i = 1; i <= 5; i += 1) await createMember(test, { username: `member${i}`, displayName: i === 3 ? 'IGravemind' : `Name ${i}` });
    const list = (query: string) => test.app.inject({ method: 'GET', url: `/api/admin/members${query}`, headers: { cookie } });
    const first = (await list('?limit=2')).json();
    assert.deepEqual(first.items.map((member: { username: string }) => member.username), ['member5', 'member4']);
    const second = (await list(`?limit=2&cursor=${first.nextCursor}`)).json();
    assert.deepEqual(second.items.map((member: { username: string }) => member.username), ['member3', 'member2']);
    const last = (await list(`?limit=2&cursor=${second.nextCursor}`)).json();
    assert.deepEqual(last.items.map((member: { username: string }) => member.username), ['member1']);
    assert.equal(last.nextCursor, null);
    assert.deepEqual((await list('?q=gravemind')).json().items.map((member: { username: string }) => member.username), ['member3']);
    assert.equal((await list('?cursor=nonsense')).statusCode, 400);
  });

  it('ends a member\'s sessions when their role, level, activation or password changes, or they are deleted (AUTH-4)', async () => {
    const test = await server();
    const cookie = await setupAdmin(test);
    const member = await createMember(test);
    const replace = (payload: Record<string, unknown>) => test.app.inject({
      method: 'PUT', url: `/api/admin/members/${member.id}`, headers: { ...CSRF, cookie },
      payload: { displayName: 'Reporter One', role: 'Reporter', securityLevel: 0, isActive: true, ...payload },
    });

    let session = await memberCookie(test);
    const renamed = await replace({ displayName: 'Reporter Renamed' });
    assert.deepEqual(renamed.json().member.displayName, 'Reporter Renamed');
    assert.equal((await sessionOf(test, session)).statusCode, 200, 'a new name keeps the session');
    assert.equal((await sessionOf(test, session)).json().displayName, 'Reporter Renamed');
    assert.equal((await replace({ displayName: 'REPORTER RENAMED' })).statusCode, 200, 'a member may change the case of their own name');

    assert.equal((await replace({ role: 'Editor' })).json().member.role, 'Editor');
    assert.equal((await sessionOf(test, session)).statusCode, 401, 'a role change ends the sessions');

    session = await memberCookie(test);
    assert.equal((await replace({ role: 'Editor', securityLevel: 2 })).json().member.securityLevel, 2);
    assert.equal((await sessionOf(test, session)).statusCode, 401, 'a level change ends the sessions (MEM-2)');

    session = await memberCookie(test);
    assert.equal((await replace({ role: 'Editor', securityLevel: 2, isActive: false })).statusCode, 200);
    assert.equal((await sessionOf(test, session)).statusCode, 401, 'deactivation ends the sessions');
    await replace({ role: 'Editor', securityLevel: 2, isActive: true });

    session = await memberCookie(test);
    const password = await test.app.inject({ method: 'POST', url: `/api/admin/members/${member.id}/password`, headers: { ...CSRF, cookie }, payload: { password: 'admin set 12345678' } });
    assert.equal(password.statusCode, 200);
    assert.equal((await sessionOf(test, session)).statusCode, 401, 'a new password ends the sessions');
    assert.equal((await test.app.inject({ method: 'POST', url: `/api/admin/members/${member.id}/password`, headers: { ...CSRF, cookie }, payload: { password: 'short' } })).statusCode, 400);

    session = await memberCookie(test, 'reporter1', 'admin set 12345678');
    const deleted = await test.app.inject({ method: 'DELETE', url: `/api/admin/members/${member.id}`, headers: { ...CSRF, cookie } });
    assert.equal(deleted.statusCode, 204);
    assert.equal((await sessionOf(test, session)).statusCode, 401);
    assert.equal(sessionCount(test), 0);
    assert.equal((await test.app.inject({ method: 'DELETE', url: `/api/admin/members/${member.id}`, headers: { ...CSRF, cookie } })).statusCode, 404);
  });

  it('lets the Admin only activate, deactivate or delete an AGT member (IAM-8)', async () => {
    const test = await server();
    const cookie = await setupAdmin(test);
    const member = seedIamMember(test);
    const replace = (payload: Record<string, unknown>) => test.app.inject({
      method: 'PUT', url: `/api/admin/members/${member.id}`, headers: { ...CSRF, cookie },
      payload: { displayName: 'ExampleTraveller', role: 'Reporter', securityLevel: 2, isActive: true, ...payload },
    });
    for (const payload of [{ displayName: 'Renamed' }, { role: 'Editor' }, { securityLevel: 3 }]) {
      const response = await replace(payload);
      assert.equal(response.statusCode, 409);
      assert.equal(response.json().error, 'managed_by_iam');
    }
    const listed = (await test.app.inject({ method: 'GET', url: '/api/admin/members', headers: { cookie } })).json().items[0];
    assert.equal(listed.authSource, 'agt_iam');
    assert.equal(listed.username, 'ExampleTraveller');
    assert.equal(listed.agtTravellerId, '00000000-A0B0-0000');
    assert.equal(listed.iamPermission, 'WRITE');
    assert.equal(listed.securityLevel, 2);
    assert.equal((await replace({ isActive: false })).json().member.isActive, false);
    const password = await test.app.inject({ method: 'POST', url: `/api/admin/members/${member.id}/password`, headers: { ...CSRF, cookie }, payload: { password: MEMBER_PASSWORD } });
    assert.equal(password.json().error, 'managed_by_iam');
    assert.equal((await test.app.inject({ method: 'DELETE', url: `/api/admin/members/${member.id}`, headers: { ...CSRF, cookie } })).statusCode, 204);
  });
});

describe('the Admin\'s Sign out (MEM-11)', () => {
  it('ends every session of a member without deactivating them, AGT members too', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    const member = await createMember(test);
    await createMember(test, { username: 'someone.else', displayName: 'Someone Else' });
    const first = await memberCookie(test);
    const second = await memberCookie(test);
    const stranger = await memberCookie(test, 'someone.else');
    const logout = (id: string, cookie: string, headers: Record<string, string> = CSRF) =>
      test.app.inject({ method: 'POST', url: `/api/admin/members/${id}/logout`, headers: { ...headers, cookie } });
    assert.equal((await logout(member.id, first)).statusCode, 401, 'a member session cannot call it');
    assert.equal((await logout(member.id, admin, {})).json().error, 'csrf');
    assert.equal((await logout(member.id, admin)).statusCode, 204);
    assert.equal((await sessionOf(test, first)).statusCode, 401);
    assert.equal((await sessionOf(test, second)).statusCode, 401);
    assert.equal((await sessionOf(test, stranger)).statusCode, 200);
    assert.equal((await login(test, 'reporter1', MEMBER_PASSWORD)).statusCode, 200, 'still active');
    const iam = seedIamMember(test);
    assert.equal((await logout(iam.id, admin)).statusCode, 204);
    assert.equal((await logout('5f0c3a1e-2b4d-4c6e-8f10-000000000000', admin)).statusCode, 404);
  });
});

describe('members in backups and logs (MEM-9, MEM-10)', () => {
  it('backs members up without their sessions, and a restore signs every member out', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    await createMember(test);
    const session = await memberCookie(test);
    const download = await test.app.inject({ method: 'GET', url: '/api/admin/backup', headers: { cookie: admin } });
    assert.equal(download.statusCode, 200);
    const form = multipart({ action: 'restore' }, [{ name: 'backup', fileName: 'backup.zip', contentType: 'application/zip', data: download.rawPayload }]);
    const restored = await test.app.inject({ method: 'POST', url: '/api/admin/restore', payload: form.payload, headers: { ...form.headers, ...CSRF, cookie: admin } });
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal(restored.json().counts.members, 1);
    assert.equal((await sessionOf(test, session)).statusCode, 401);
    assert.equal(sessionCount(test), 0);
    assert.equal((await login(test, 'reporter1', MEMBER_PASSWORD)).statusCode, 200, 'members and their passwords are restored');
  });

  it('audits member requests as the member, member 401s, and never a password', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    await createMember(test);
    const cookie = await memberCookie(test);
    await test.app.inject({ method: 'POST', url: '/api/member/password', headers: { ...CSRF, cookie }, payload: { currentPassword: 'wrong one 12345', password: 'another password 1' } });
    await test.app.inject({ method: 'GET', url: '/api/member/session' });
    await login(test, 'reporter1', 'a wrong password!');
    const entries = test.context.logs.listAudit({}, 200).items;
    const signIn = entries.find((entry) => entry.action === 'memberLogin' && entry.outcome === 'success')!;
    assert.equal(signIn.actorType, 'member');
    assert.equal(signIn.actor, 'reporter1');
    const failedChange = entries.find((entry) => entry.action === 'changeMemberPassword')!;
    assert.equal(failedChange.actorType, 'member');
    assert.equal(failedChange.outcome, 'denied');
    assert.ok(entries.some((entry) => entry.action === 'getMemberSession' && entry.statusCode === 401), 'member 401s are audited');
    const dump = JSON.stringify([
      test.context.logs.db.prepare('SELECT * FROM audit_log').all(), test.context.logs.db.prepare('SELECT * FROM server_log').all(),
    ]);
    for (const secret of [MEMBER_PASSWORD, 'wrong one 12345', 'another password 1', 'a wrong password!', ADMIN.password, cookie.split('=')[1], admin.split('=')[1]]) {
      assert.equal(dump.includes(secret), false, 'no secrets in the logs');
    }
  });
});
