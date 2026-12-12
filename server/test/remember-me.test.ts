import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { buildApp } from '../app';
import { parseConfigText, resolveConfig } from '../config';
import { rememberedSessionRenews } from '../members';
import { tokenHash } from '../session';
import { CSRF, MEMBER_PASSWORD, cookieFrom, createMember, createTestServer, memberCookie, setupAdmin } from './helpers';
import type { TestServer } from './helpers';

// Remember me (#6, spec MEM-11) for local members; AGT members' remembered sessions are in iam.test.ts.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });
async function server(config = 'session:\n  rememberMe: true\n') {
  const created = await createTestServer({ config });
  servers.push(created);
  return created;
}

const login = (test: TestServer, rememberMe?: boolean) => test.app.inject({
  method: 'POST', url: '/api/member/login', headers: CSRF,
  payload: { username: 'reporter1', password: MEMBER_PASSWORD, ...(rememberMe === undefined ? {} : { rememberMe }) },
});
const sessionOf = (test: TestServer, cookie: string) => test.app.inject({ method: 'GET', url: '/api/member/session', headers: { cookie } });
const row = (test: TestServer, cookie: string) => test.context.db.prepare('SELECT remembered, expires_at FROM member_sessions WHERE token_hash = ?')
  .get(tokenHash(cookie.split('=')[1])) as { remembered: number; expires_at: string } | undefined;
const expiresIn = (test: TestServer, cookie: string) => Date.parse(row(test, cookie)!.expires_at) - Date.now();
const setExpiry = (test: TestServer, cookie: string, fromNow: number) => test.context.db.prepare('UPDATE member_sessions SET expires_at = ? WHERE token_hash = ?')
  .run(new Date(Date.now() + fromNow).toISOString(), tokenHash(cookie.split('=')[1]));
const maxAge = (response: { headers: Record<string, unknown> }) => Number(/Max-Age=(\d+)/.exec(String(response.headers['set-cookie']))?.[1]);
const near = (actual: number, expected: number, slack = 10_000) => assert.ok(Math.abs(actual - expected) < slack, `${actual} ≈ ${expected}`);

describe('Remember me at sign-in (MEM-11)', () => {
  it('gives an ordinary session while the setting is off, even with rememberMe: true', async () => {
    const test = await server('');
    await createMember(test);
    const response = await login(test, true);
    assert.equal(response.statusCode, 200);
    const cookie = cookieFrom(response);
    assert.equal(row(test, cookie)!.remembered, 0);
    near(expiresIn(test, cookie), 12 * HOUR);
    near(maxAge(response) * 1000, 12 * HOUR);
    assert.deepEqual((await test.app.inject({ method: 'GET', url: '/api/settings/public' })).json().rememberMe, { enabled: false, days: 30 });
  });

  it('gives a remembered session the long expiry and the matching cookie while it is on', async () => {
    const test = await server('session:\n  rememberMe: true\n  rememberMeDays: 14\n');
    await createMember(test);
    assert.deepEqual((await test.app.inject({ method: 'GET', url: '/api/settings/public' })).json().rememberMe, { enabled: true, days: 14 });
    const remembered = await login(test, true);
    const cookie = cookieFrom(remembered);
    assert.equal(row(test, cookie)!.remembered, 1);
    near(expiresIn(test, cookie), 14 * DAY);
    near(maxAge(remembered) * 1000, 14 * DAY);
    const ordinary = cookieFrom(await login(test, false));
    assert.equal(row(test, ordinary)!.remembered, 0);
    near(expiresIn(test, ordinary), 12 * HOUR);
    const audit = test.context.logs.listAudit({}, 50).items.filter((entry) => entry.action === 'memberLogin');
    assert.ok(audit.some((entry) => entry.details.rememberMe === true), 'the audit entry says Remember me was chosen');
    assert.equal(JSON.stringify(audit).includes(row(test, cookie)!.expires_at), false, 'never the expiry');
  });

  it('never ends a remembered session earlier than an ordinary one', async () => {
    const test = await server('session:\n  ttlHours: 72\n  rememberMe: true\n  rememberMeDays: 1\n');
    await createMember(test);
    near(expiresIn(test, cookieFrom(await login(test, true))), 72 * HOUR);
  });
});

describe('renewing a remembered session (MEM-11)', () => {
  it('renews once less than rememberMeDays − 1 day remains, keeping the token', () => {
    const now = Date.now();
    assert.equal(rememberedSessionRenews(new Date(now + 29.5 * DAY), 30, now), false);
    assert.equal(rememberedSessionRenews(new Date(now + 28.5 * DAY), 30, now), true);
    assert.equal(rememberedSessionRenews(new Date(now + 13 * HOUR), 1, now), false, 'r is half a day at rememberMeDays: 1');
    assert.equal(rememberedSessionRenews(new Date(now + 11 * HOUR), 1, now), true);
  });

  it('renews a local member\'s session by use, with a new Max-Age, and only when due', async () => {
    const test = await server();
    await createMember(test);
    const cookie = await memberCookie(test, 'reporter1', MEMBER_PASSWORD, true);
    setExpiry(test, cookie, 29.5 * DAY);
    const early = await sessionOf(test, cookie);
    assert.equal(early.statusCode, 200);
    assert.equal(early.headers['set-cookie'], undefined, 'no renewal while more than rememberMeDays − r remains');
    near(expiresIn(test, cookie), 29.5 * DAY);
    setExpiry(test, cookie, 20 * DAY);
    const due = await sessionOf(test, cookie);
    assert.equal(cookieFrom(due), cookie, 'the token stays the same');
    near(maxAge(due) * 1000, 30 * DAY);
    near(expiresIn(test, cookie), 30 * DAY);
  });

  it('renews at rememberMeDays: 1 too', async () => {
    const test = await server('session:\n  rememberMe: true\n  rememberMeDays: 1\n  ttlHours: 1\n');
    await createMember(test);
    const cookie = await memberCookie(test, 'reporter1', MEMBER_PASSWORD, true);
    setExpiry(test, cookie, 13 * HOUR);
    assert.equal((await sessionOf(test, cookie)).headers['set-cookie'], undefined);
    setExpiry(test, cookie, 11 * HOUR);
    near(maxAge(await sessionOf(test, cookie)) * 1000, DAY);
  });

  it('never renews an ordinary session', async () => {
    const test = await server();
    await createMember(test);
    const cookie = await memberCookie(test);
    setExpiry(test, cookie, HOUR);
    assert.equal((await sessionOf(test, cookie)).headers['set-cookie'], undefined);
    near(expiresIn(test, cookie), HOUR);
  });
});

describe('turning Remember me down (MEM-11)', () => {
  async function remembered(config = '') {
    const test = await server(config);
    const admin = await setupAdmin(test);
    await createMember(test);
    const put = (values: Record<string, unknown>) =>
      test.app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { ...CSRF, cookie: admin }, payload: { values } });
    assert.equal((await put({ 'session.rememberMe': true })).statusCode, 200);
    return { test, put, cookie: await memberCookie(test, 'reporter1', MEMBER_PASSWORD, true) };
  }

  it('caps local sessions to session.ttlHours when saved false', async () => {
    const { test, put, cookie } = await remembered();
    assert.equal((await put({ 'session.rememberMe': false })).statusCode, 200);
    assert.equal(row(test, cookie)!.remembered, 0);
    near(expiresIn(test, cookie), 12 * HOUR);
    assert.equal((await sessionOf(test, cookie)).statusCode, 200, 'the member stays signed in');
  });

  it('caps them when reset with null too', async () => {
    const { test, put, cookie } = await remembered();
    assert.equal((await put({ 'session.rememberMe': null })).statusCode, 200);
    assert.equal(row(test, cookie)!.remembered, 0);
    near(expiresIn(test, cookie), 12 * HOUR);
  });

  it('caps every remembered session when the days are lowered, and leaves them when raised', async () => {
    const { test, put, cookie } = await remembered();
    assert.equal((await put({ 'session.rememberMeDays': 5 })).statusCode, 200);
    near(expiresIn(test, cookie), 5 * DAY);
    assert.equal((await put({ 'session.rememberMeDays': 60 })).statusCode, 200);
    near(expiresIn(test, cookie), 5 * DAY);
  });

  it('applies config.yaml at startup', async () => {
    const { test, cookie } = await remembered();
    const text = 'session:\n  rememberMe: false\n';
    test.context.config = resolveConfig(parseConfigText(text), text, test.context.config.filePath, test.dir);
    const restarted = await buildApp(test.context);
    await restarted.close();
    assert.equal(row(test, cookie)!.remembered, 0);
    near(expiresIn(test, cookie), 12 * HOUR);
  });

  it('refuses to change a key config.yaml sets (CFG-8)', async () => {
    const test = await server('session:\n  rememberMe: true\n');
    const admin = await setupAdmin(test);
    const response = await test.app.inject({
      method: 'PUT', url: '/api/admin/settings', headers: { ...CSRF, cookie: admin }, payload: { values: { 'session.rememberMe': false } },
    });
    assert.equal(response.statusCode, 409);
    assert.equal(response.json().error, 'defined_in_config');
  });

  it('ends remembered sessions on every change that ends access (MEM-7, AUTH-4)', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    const member = await createMember(test);
    const replace = (payload: Record<string, unknown>) => test.app.inject({
      method: 'PUT', url: `/api/admin/members/${member.id}`, headers: { ...CSRF, cookie: admin },
      payload: { displayName: 'Reporter One', role: 'Reporter', securityLevel: 0, isActive: true, ...payload },
    });
    const changes: [string, () => Promise<unknown>][] = [
      ['role', () => replace({ role: 'Editor' })],
      ['level', () => replace({ role: 'Editor', securityLevel: 1 })],
      ['deactivation', async () => { await replace({ role: 'Editor', securityLevel: 1, isActive: false }); await replace({ role: 'Editor', securityLevel: 1 }); }],
      ['password', () => test.app.inject({ method: 'POST', url: `/api/admin/members/${member.id}/password`, headers: { ...CSRF, cookie: admin }, payload: { password: MEMBER_PASSWORD } })],
      ['Sign out', () => test.app.inject({ method: 'POST', url: `/api/admin/members/${member.id}/logout`, headers: { ...CSRF, cookie: admin } })],
      ['deletion', () => test.app.inject({ method: 'DELETE', url: `/api/admin/members/${member.id}`, headers: { ...CSRF, cookie: admin } })],
    ];
    for (const [label, change] of changes) {
      const cookie = await memberCookie(test, 'reporter1', MEMBER_PASSWORD, true);
      await change();
      assert.equal((await sessionOf(test, cookie)).statusCode, 401, label);
    }
  });

  it('keeps the current session remembered through the member\'s own password change', async () => {
    const test = await server();
    await createMember(test);
    const cookie = await memberCookie(test, 'reporter1', MEMBER_PASSWORD, true);
    const changed = await test.app.inject({
      method: 'POST', url: '/api/member/password', headers: { ...CSRF, cookie }, payload: { currentPassword: MEMBER_PASSWORD, password: 'a new password 5678' },
    });
    assert.equal(changed.statusCode, 200);
    assert.equal(row(test, cookie)!.remembered, 1);
    near(expiresIn(test, cookie), 30 * DAY);
  });
});
