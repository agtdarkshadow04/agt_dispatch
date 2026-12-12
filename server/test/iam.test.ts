import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { ConfigError, parseConfigText, resolveConfig } from '../config';
import { IamClient, parseExpiresIn } from '../iam';
import { logStartup } from '../startup';
import { MEMBER_SESSION_COOKIE } from '../session';
import { CSRF, cookieFrom, createTestServer, setupAdmin } from './helpers';
import type { TestServer } from './helpers';

// AGT sign-in (#6, spec §9.5: IAM-1..IAM-11) against a fake AGT IAM on a loopback port. Never a real AGT IAM.

const API_KEY = 'fake-iam-api-key-0123';
/** Quotes, commas, `+` and `\` are allowed and sent unchanged (IAM-6). */
const PASSWORD = ' q"uo,te+s\\ok ';
const TOKEN = 'iam-token-never-stored';

interface Traveller { id: string; name: string; permission: string; isAuthorized?: boolean; expiresIn?: string | number; securityLevel?: unknown }

let travellers: Traveller[] = [];
let calls: { body: Record<string, unknown>; headers: http.IncomingHttpHeaders; url: string }[] = [];
/** A canned answer for the next calls, instead of the travellers. */
let canned: ((response: http.ServerResponse) => void) | null = null;
/** While set, IAM holds its answer until the promise resolves. */
let hold: Promise<void> | null = null;

const iam = http.createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', async () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, string>;
    calls.push({ body, headers: request.headers, url: request.url ?? '' });
    if (hold) await hold;
    if (canned) { canned(response); return; }
    const traveller = travellers.find((candidate) => candidate.name.toLowerCase() === body.identifier.toLowerCase());
    response.setHeader('content-type', 'application/json');
    if (!traveller || body.password !== PASSWORD) {
      response.writeHead(401).end(JSON.stringify({
        authenticated: false, error: traveller ? 'ERR_INVALID_CREDENTIALS' : 'ERR_IDENTITY_NOT_FOUND',
        message: 'Invalid password or security token for Traveller record.', travellerFound: traveller?.name,
      }));
      return;
    }
    response.writeHead(200).end(JSON.stringify({
      authenticated: true,
      verified: true,
      token: TOKEN,
      traveller: { travellerName: ` ${traveller.name} `, agtTravellerId: traveller.id, agtStatus: 'Active', securityLevel: traveller.securityLevel ?? '4', friendCode: 'XXXX-XXXX-XXXXX' },
      applicationAuthorization: { requestedAppId: body.appId, permissionAssigned: traveller.permission, isAuthorized: traveller.isAuthorized ?? true, accessNotes: 'x' },
      metadata: { issuer: 'AGT-IAM', expiresIn: traveller.expiresIn ?? '86400s (24h)', expiresin: '86400s (24h)', timestamp: new Date().toISOString() },
      censusSession: { censusToken: 'census-token-never-stored' },
    }));
  });
});

let iamUrl = '';
before(async () => {
  await new Promise<void>((resolve) => iam.listen(0, '127.0.0.1', resolve));
  iamUrl = `http://127.0.0.1:${(iam.address() as AddressInfo).port}`;
});
after(async () => {
  iam.closeAllConnections();
  await new Promise((resolve) => iam.close(resolve));
});
beforeEach(() => {
  travellers = [
    { id: 'AGT-1001', name: 'Atlas Walker', permission: 'READ' },
    { id: 'AGT-1002', name: 'Nova Editor', permission: 'SUBADMIN1' },
    { id: 'AGT-1003', name: 'No Access', permission: 'noaccess' },
    { id: 'AGT-1004', name: 'Not Authorized', permission: 'WRITE', isAuthorized: false },
    { id: 'AGT-1005', name: 'Short Session', permission: 'READ', expiresIn: '90m' },
  ];
  calls = [];
  canned = null;
  hold = null;
});

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });

const iamConfig = (extra = '') => `iam:\n  enabled: true\n  baseUrl: ${iamUrl}\n  appId: app07\n  timeoutSeconds: 1\n  roleMap:\n    WRITE: Reporter\n    SUBADMIN1: Editor\n    SUBADMIN2: Editor\n    ADMIN: Chief Editor\n${extra}`;

async function server(options: { config?: string; apiKey?: string | null } = {}) {
  const created = await createTestServer({ config: options.config ?? iamConfig(), iamApiKey: options.apiKey === undefined ? API_KEY : options.apiKey });
  servers.push(created);
  return created;
}

const signIn = (test: TestServer, travellerName: string, password = PASSWORD) =>
  test.app.inject({ method: 'POST', url: '/api/member/iam/login', headers: CSRF, payload: { travellerName, password } });
const session = (test: TestServer, cookie: string) => test.app.inject({ method: 'GET', url: '/api/member/session', headers: { cookie } });
const logDump = (test: TestServer) => JSON.stringify([
  test.context.logs.db.prepare('SELECT * FROM audit_log').all(), test.context.logs.db.prepare('SELECT * FROM server_log').all(),
]);
const serverErrors = (test: TestServer) => (test.context.logs.db.prepare("SELECT message FROM server_log WHERE level = 'error'").all() as { message: string }[]).map((row) => row.message);

describe('AGT sign-in through the app (IAM-6, IAM-7)', () => {
  it('sends exactly the IAM-3 request, creates the member at the first sign-in, and stores only what IAM-7 lists', async () => {
    const test = await server();
    const response = await signIn(test, 'Atlas Walker');
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { id: response.json().id, username: 'Atlas Walker', displayName: 'Atlas Walker', role: 'Reader', securityLevel: 4, authSource: 'agt_iam' });
    assert.match(String(response.headers['set-cookie']), new RegExp(`^${MEMBER_SESSION_COOKIE}=`));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/v1/auth/verify');
    assert.deepEqual(calls[0].body, { identifier: 'Atlas Walker', password: PASSWORD, appId: 'app07' });
    assert.equal(calls[0].headers['x-api-key'], API_KEY);
    assert.equal(calls[0].headers.authorization, undefined);
    assert.equal(calls[0].headers['content-type'], 'application/json');
    assert.equal(calls[0].headers.accept, 'application/json');
    const row = test.context.db.prepare('SELECT * FROM members').get() as Record<string, unknown>;
    assert.deepEqual(
      {
        auth: row.auth_source, username: row.username, hash: row.password_hash, id: row.iam_traveller_id, name: row.iam_traveller_name,
        tier: row.iam_permission, level: row.security_level,
      },
      { auth: 'agt_iam', username: null, hash: null, id: 'AGT-1001', name: 'Atlas Walker', tier: 'READ', level: 4 },
    );
    assert.equal((await session(test, cookieFrom(response))).json().username, 'Atlas Walker');
    const stored = JSON.stringify(test.context.db.prepare('SELECT * FROM members').all());
    for (const secret of [TOKEN, 'census-token-never-stored', PASSWORD, 'XXXX-XXXX-XXXXX']) assert.equal(stored.includes(secret), false);
  });

  it('maps tiers through iam.roleMap, Reader by default, and refreshes the role at every sign-in', async () => {
    const test = await server();
    assert.equal((await signIn(test, 'Nova Editor')).json().role, 'Editor');
    const first = await signIn(test, 'Atlas Walker');
    assert.equal(first.json().role, 'Reader', 'READ is not in the map: iam.defaultRole');
    const keep = cookieFrom(first);
    // The same name signs in again; IAM now sends a mapped tier: the role changes and the other sessions end.
    travellers[0].permission = 'ADMIN';
    travellers[0].name = 'Atlas Renamed';
    const second = await signIn(test, 'atlas renamed');
    assert.equal(second.json().role, 'Chief Editor');
    assert.equal(second.json().username, 'Atlas Renamed');
    assert.equal(second.json().id, first.json().id, 'found again by traveller ID');
    assert.equal((await session(test, keep)).statusCode, 401, 'a changed role ends the other sessions');
    assert.equal((test.context.db.prepare("SELECT count(*) AS n FROM members WHERE auth_source = 'agt_iam'").get() as { n: number }).n, 2);
    assert.equal((test.context.db.prepare('SELECT count(*) AS n FROM admin').get() as { n: number }).n, 0, 'ADMIN never makes the installation Admin');
  });

  it('uses iam.defaultRole for unmapped tiers', async () => {
    const test = await server({ config: iamConfig('  defaultRole: Editor\n') });
    assert.equal((await signIn(test, 'Atlas Walker')).json().role, 'Editor');
  });

  it('sets the security level from AGT IAM at every sign-in; a changed level ends the other sessions (MEM-2, IAM-7)', async () => {
    const test = await server();
    travellers[0].securityLevel = 2;
    const first = await signIn(test, 'Atlas Walker');
    assert.equal(first.json().securityLevel, 2, 'an integer is accepted too');
    const keep = cookieFrom(first);
    const same = await signIn(test, 'Atlas Walker');
    assert.equal((await session(test, keep)).statusCode, 200, 'the same role and level keep the other sessions');
    travellers[0].securityLevel = '5';
    const raised = await signIn(test, 'Atlas Walker');
    assert.equal(raised.json().securityLevel, 5);
    assert.equal((await session(test, keep)).statusCode, 401);
    assert.equal((await session(test, cookieFrom(same))).statusCode, 401);
    assert.equal((await session(test, cookieFrom(raised))).statusCode, 200);
  });

  it('ends the session no later than AGT IAM\'s expiresIn', async () => {
    const test = await server();
    const response = await signIn(test, 'Short Session');
    const expires = Date.parse(/Expires=([^;]+)/.exec(String(response.headers['set-cookie']))![1]);
    assert.ok(Math.abs(expires - (Date.now() + 90 * 60_000)) < 5_000, 'about 90 minutes, not the 12-hour default');
  });

  it('gives a remembered AGT session rememberMeDays from the sign-in, never renewed (MEM-11, IAM-7)', async () => {
    const test = await server({ config: iamConfig('session:\n  rememberMe: true\n') });
    const response = await test.app.inject({
      method: 'POST', url: '/api/member/iam/login', headers: CSRF, payload: { travellerName: 'Short Session', password: PASSWORD, rememberMe: true },
    });
    assert.equal(response.statusCode, 200, response.body);
    const cookie = cookieFrom(response);
    const hash = createHash('sha256').update(cookie.split('=')[1]).digest('hex');
    const expiry = () => Date.parse((test.context.db.prepare('SELECT expires_at FROM member_sessions WHERE token_hash = ?').get(hash) as { expires_at: string }).expires_at);
    assert.ok(Math.abs(expiry() - (Date.now() + 30 * 86_400_000)) < 10_000, 'outlives expiresIn: 30 days');
    const later = new Date(Date.now() + 20 * 86_400_000).toISOString();
    test.context.db.prepare('UPDATE member_sessions SET expires_at = ? WHERE token_hash = ?').run(later, hash);
    const used = await session(test, cookie);
    assert.equal(used.statusCode, 200);
    assert.equal(used.headers['set-cookie'], undefined, 'never renewed');
    assert.equal(expiry(), Date.parse(later));
    const audit = test.context.logs.listAudit({}, 50).items.find((entry) => entry.action === 'memberIamLogin' && entry.outcome === 'success')!;
    assert.deepEqual(audit.details, { method: 'AGT sign-in', rememberMe: true });
  });

  it('deletes remembered AGT sessions when Remember me is turned off, keeping ordinary ones (MEM-11)', async () => {
    const test = await server({ config: iamConfig() });
    const admin = await setupAdmin(test);
    const put = (value: boolean) => test.app.inject({
      method: 'PUT', url: '/api/admin/settings', headers: { ...CSRF, cookie: admin }, payload: { values: { 'session.rememberMe': value } },
    });
    assert.equal((await put(true)).statusCode, 200);
    const remembered = cookieFrom(await test.app.inject({
      method: 'POST', url: '/api/member/iam/login', headers: CSRF, payload: { travellerName: 'Atlas Walker', password: PASSWORD, rememberMe: true },
    }));
    const ordinary = cookieFrom(await signIn(test, 'Atlas Walker'));
    assert.equal((await put(false)).statusCode, 200);
    assert.equal((await session(test, remembered)).statusCode, 401);
    assert.equal((await session(test, ordinary)).statusCode, 200);
  });

  it('refuses a deactivated AGT member and changes nothing', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    const id = (await signIn(test, 'Atlas Walker')).json().id as string;
    await test.app.inject({ method: 'PUT', url: `/api/admin/members/${id}`, headers: { ...CSRF, cookie: admin }, payload: { displayName: 'Atlas Walker', role: 'Reader', securityLevel: 4, isActive: false } });
    travellers[0].permission = 'SUBADMIN1';
    const refused = await signIn(test, 'Atlas Walker');
    assert.equal(refused.statusCode, 401);
    assert.equal(refused.json().error, 'invalid_credentials');
    assert.equal((test.context.db.prepare('SELECT role FROM members WHERE id = ?').get(id) as { role: string }).role, 'Reader');
  });

  it('checks the input with the shared rule: 1–42 code points, no control characters, never trimmed', async () => {
    const test = await server();
    for (const [name, password] of [['a'.repeat(43), PASSWORD], ['Atlas\nWalker', PASSWORD], ['', PASSWORD], ['Atlas Walker', 'x'.repeat(43)]]) {
      const response = await signIn(test, name, password);
      assert.equal(response.statusCode, 400, JSON.stringify(name));
      assert.equal(response.json().error, 'validation_failed');
    }
    assert.equal(calls.length, 0, 'IAM is never asked');
  });

  it('answers 403 iam_disabled while off and 503 iam_unavailable while on but not configured (IAM-1, IAM-6)', async () => {
    const off = await server({ config: `iam:\n  baseUrl: ${iamUrl}\n  appId: app07\n` });
    const disabled = await signIn(off, 'Atlas Walker');
    assert.equal(disabled.statusCode, 403);
    assert.equal(disabled.json().error, 'iam_disabled');
    assert.deepEqual((await off.app.inject({ method: 'GET', url: '/api/settings/public' })).json().iam, { signIn: false });

    const noKey = await server({ apiKey: null });
    const unavailable = await signIn(noKey, 'Atlas Walker');
    assert.equal(unavailable.statusCode, 503);
    assert.equal(unavailable.json().error, 'iam_unavailable');
    const admin = await setupAdmin(noKey);
    assert.deepEqual((await noKey.app.inject({ method: 'GET', url: '/api/admin/iam', headers: { cookie: admin } })).json(),
      { enabled: true, available: false, missing: ['apiKey'] });
    assert.equal(calls.length, 0);

    const on = await server();
    assert.deepEqual((await on.app.inject({ method: 'GET', url: '/api/settings/public' })).json().iam, { signIn: true, url: iamUrl }, 'IAM-10');
  });

  it('switching iam.enabled off ends every AGT member\'s session, and refuses them while unavailable (IAM-8)', async () => {
    const test = await server({ config: `iam:\n  baseUrl: ${iamUrl}\n  appId: app07\n  timeoutSeconds: 1\n` });
    const admin = await setupAdmin(test);
    const settings = (value: boolean) => test.app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { ...CSRF, cookie: admin }, payload: { values: { 'iam.enabled': value } } });
    assert.equal((await settings(true)).statusCode, 200);
    const cookie = cookieFrom(await signIn(test, 'Atlas Walker'));
    assert.equal((await session(test, cookie)).statusCode, 200);
    assert.equal((await settings(false)).statusCode, 200);
    assert.equal((test.context.db.prepare('SELECT count(*) AS n FROM member_sessions').get() as { n: number }).n, 0);
    assert.equal((test.context.db.prepare('SELECT count(*) AS n FROM members').get() as { n: number }).n, 1, 'the account stays');
    // A session that survived (here: created while on, then the key disappears) is refused while unavailable.
    await settings(true);
    const again = cookieFrom(await signIn(test, 'Atlas Walker'));
    test.context.iamApiKey = null;
    assert.equal((await session(test, again)).statusCode, 401);
  });

  it('asks IAM outside the write lock: a backup completes while IAM holds its answer (IAM-6, BAK-8)', async () => {
    const test = await server();
    const admin = await setupAdmin(test);
    let release: () => void = () => {};
    hold = new Promise((resolve) => { release = resolve; });
    const pending = signIn(test, 'Atlas Walker');
    while (calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    const backup = await test.app.inject({ method: 'GET', url: '/api/admin/backup', headers: { cookie: admin } });
    assert.equal(backup.statusCode, 200);
    release();
    assert.equal((await pending).statusCode, 200);
  });

  it('audits "AGT sign-in" only, and never logs the password, the token, the API key or IAM\'s message (IAM-9, LOG-14)', async () => {
    const test = await server();
    await signIn(test, 'Atlas Walker');
    await signIn(test, 'Atlas Walker', 'wrong-password');
    await signIn(test, 'Nobody Here');
    const success = test.context.logs.listAudit({}, 50).items.find((entry) => entry.action === 'memberIamLogin' && entry.outcome === 'success')!;
    assert.deepEqual(success.details, { method: 'AGT sign-in' });
    assert.equal(success.actorType, 'member');
    const dump = logDump(test);
    for (const secret of [PASSWORD, 'wrong-password', TOKEN, API_KEY, 'census-token-never-stored', 'Invalid password or security token', 'travellerFound']) {
      assert.equal(dump.includes(secret), false, `${secret} is not logged`);
    }
  });
});

describe('AGT IAM\'s answers (IAM-4, IAM-5)', () => {
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => (response: http.ServerResponse) => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const ok = (overrides: Record<string, unknown> = {}) => ({
    authenticated: true, verified: true, token: TOKEN,
    traveller: { travellerName: 'Atlas Walker', agtTravellerId: 'AGT-1001', securityLevel: '0' },
    applicationAuthorization: { requestedAppId: 'app07', permissionAssigned: 'READ', isAuthorized: true },
    metadata: { expiresIn: '24h' },
    ...overrides,
  });

  const cases: [string, (response: http.ServerResponse) => void, number, string][] = [
    ['401 ERR_IDENTITY_NOT_FOUND', answer(401, { error: 'ERR_IDENTITY_NOT_FOUND' }), 401, 'invalid_credentials'],
    ['401 ERR_INVALID_CREDENTIALS', answer(401, { error: 'ERR_INVALID_CREDENTIALS' }), 401, 'invalid_credentials'],
    ['401 without a code', answer(401, {}), 401, 'invalid_credentials'],
    ['200 authenticated false', answer(200, ok({ authenticated: false })), 401, 'invalid_credentials'],
    ['200 verified false', answer(200, ok({ verified: false })), 401, 'invalid_credentials'],
    ['200 not authorized', answer(200, ok({ applicationAuthorization: { permissionAssigned: 'READ', isAuthorized: false } })), 403, 'app_access_denied'],
    ['200 NOACCESS', answer(200, ok({ applicationAuthorization: { permissionAssigned: ' NoAccess ', isAuthorized: true } })), 403, 'app_access_denied'],
    ['200 empty tier', answer(200, ok({ applicationAuthorization: { permissionAssigned: '  ', isAuthorized: true } })), 403, 'app_access_denied'],
    ['400 MISSING_CREDENTIALS', answer(400, { error: 'MISSING_CREDENTIALS' }), 400, 'validation_failed'],
    ['400 other', answer(400, { error: 'SOMETHING' }), 400, 'validation_failed'],
    ['400 MISSING_APP_ID', answer(400, { error: 'MISSING_APP_ID' }), 503, 'iam_unavailable'],
    ['401 UNAUTHORIZED_APP', answer(401, { error: 'UNAUTHORIZED_APP' }), 503, 'iam_unavailable'],
    ['401 INACTIVE_APP', answer(401, { error: 'INACTIVE_APP' }), 503, 'iam_unavailable'],
    ['401 INVALID_API_KEY', answer(401, { error: 'INVALID_API_KEY' }), 503, 'iam_unavailable'],
    ['403 FORBIDDEN_SCOPE', answer(403, { error: 'FORBIDDEN_SCOPE' }), 503, 'iam_unavailable'],
    ['500', answer(500, { error: 'INTERNAL' }), 502, 'iam_bad_gateway'],
    ['200 not JSON', answer(200, '<html>'), 502, 'iam_bad_gateway'],
    ['200 over 64 KiB', answer(200, JSON.stringify(ok({ padding: 'x'.repeat(70 * 1024) }))), 502, 'iam_bad_gateway'],
    ['200 without a traveller ID', answer(200, ok({ traveller: { travellerName: 'Atlas Walker', securityLevel: '0' } })), 502, 'iam_bad_gateway'],
    ['200 with an empty name', answer(200, ok({ traveller: { travellerName: '   ', agtTravellerId: 'AGT-1001', securityLevel: '0' } })), 502, 'iam_bad_gateway'],
    ['200 without a security level', answer(200, ok({ traveller: { travellerName: 'Atlas Walker', agtTravellerId: 'AGT-1001' } })), 502, 'iam_bad_gateway'],
    ['200 with security level "6"', answer(200, ok({ traveller: { travellerName: 'Atlas Walker', agtTravellerId: 'AGT-1001', securityLevel: '6' } })), 502, 'iam_bad_gateway'],
    ['200 with security level 2.5', answer(200, ok({ traveller: { travellerName: 'Atlas Walker', agtTravellerId: 'AGT-1001', securityLevel: 2.5 } })), 502, 'iam_bad_gateway'],
    ['200 with security level " 3"', answer(200, ok({ traveller: { travellerName: 'Atlas Walker', agtTravellerId: 'AGT-1001', securityLevel: ' 3' } })), 502, 'iam_bad_gateway'],
    ['200 for another App ID', answer(200, ok({ applicationAuthorization: { requestedAppId: 'app99', permissionAssigned: 'READ', isAuthorized: true } })), 502, 'iam_bad_gateway'],
    ['a redirect', answer(302, '', { location: 'https://example.org/' }), 502, 'iam_bad_gateway'],
  ];

  for (const [label, respond, status, code] of cases) {
    it(`maps ${label} to ${status} ${code}`, async () => {
      const test = await server();
      canned = respond;
      const response = await signIn(test, 'Atlas Walker');
      assert.equal(response.statusCode, status, response.body);
      assert.equal(response.json().error, code);
      assert.equal((test.context.db.prepare('SELECT count(*) AS n FROM members').get() as { n: number }).n, 0);
      if (status >= 502 || status === 503) assert.ok(serverErrors(test).length > 0, 'a server-log error');
    });
  }

  it('maps 400 INVALID_IDENTIFIER_FORMAT to the email_not_allowed field error', async () => {
    const test = await server();
    canned = answer(400, { error: 'INVALID_IDENTIFIER_FORMAT', message: 'Email addresses are not accepted.' });
    const response = await signIn(test, 'someone@example.org');
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.json().fields.map((field: { field: string; code: string }) => [field.field, field.code]), [['travellerName', 'email_not_allowed']]);
  });

  it('maps 429 to rate_limited with IAM\'s Retry-After, or 60 seconds', async () => {
    const test = await server();
    canned = answer(429, { error: 'RATE_LIMIT_EXCEEDED' }, { 'retry-after': '120' });
    const limited = await signIn(test, 'Atlas Walker');
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.headers['retry-after'], '120');
    canned = answer(429, { error: 'RATE_LIMIT_EXCEEDED' }, { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' });
    assert.equal((await signIn(test, 'Atlas Walker')).headers['retry-after'], '60');
  });

  it('maps no answer within iam.timeoutSeconds to 504 iam_timeout', async () => {
    const test = await server();
    hold = new Promise((resolve) => setTimeout(resolve, 1500));
    const response = await signIn(test, 'Atlas Walker');
    assert.equal(response.statusCode, 504);
    assert.equal(response.json().error, 'iam_timeout');
    assert.ok(serverErrors(test).some((message) => message.includes('did not answer')));
  });

  it('never retries', async () => {
    const test = await server();
    canned = answer(500, {});
    await signIn(test, 'Atlas Walker');
    assert.equal(calls.length, 1);
  });
});

describe('the IAM client and its configuration (IAM-1, IAM-2, IAM-4)', () => {
  it('reads expiresIn as its leading number and unit', () => {
    assert.equal(parseExpiresIn('86400s (24h)'), 86_400);
    assert.equal(parseExpiresIn('24h'), 86_400);
    assert.equal(parseExpiresIn('90m'), 5400);
    assert.equal(parseExpiresIn('2d'), 172_800);
    assert.equal(parseExpiresIn('3600'), 3600);
    assert.equal(parseExpiresIn(600), 600);
    for (const value of ['soon', '', -5, 'h24', '24 hours', null]) assert.equal(parseExpiresIn(value), undefined, String(value));
  });

  it('accepts only https:// base URLs, or http:// to a loopback host, without credentials, query or fragment', () => {
    const resolve = (baseUrl: string) => resolveConfig(parseConfigText(`iam:\n  baseUrl: "${baseUrl}"\n`), null, 'config.yaml', '/tmp');
    for (const good of ['https://iam.example.org', 'https://iam.example.org/base/', 'http://127.0.0.1:4182', 'http://localhost:1', 'http://[::1]:8080']) {
      assert.equal(resolve(good).iam.baseUrl, good);
    }
    for (const bad of ['http://iam.example.org', 'https://user:pw@iam.example.org', 'https://iam.example.org/?a=1', 'https://iam.example.org/#x', 'ftp://iam.example.org', 'not a url']) {
      assert.throws(() => resolve(bad), ConfigError, bad);
    }
  });

  it('refuses unknown roles in roleMap and defaultRole', () => {
    assert.throws(() => parseConfigText('iam:\n  defaultRole: Admin\n'), ConfigError);
    assert.throws(() => parseConfigText('iam:\n  roleMap:\n    ADMIN: Admin\n'), ConfigError);
  });

  it('logs only the status and IAM\'s code of a refusal', async () => {
    const errors: string[] = [];
    const config = resolveConfig(parseConfigText(iamConfig()), null, 'config.yaml', '/tmp');
    const client = new IamClient({ config, iamApiKey: API_KEY }, { error: (message) => errors.push(message), warn: (message) => errors.push(message) });
    canned = (response) => response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'INVALID_API_KEY', message: 'secret detail', travellerFound: 'Atlas Walker' }));
    await assert.rejects(client.verify('Atlas Walker', PASSWORD));
    assert.equal(errors.length, 1);
    assert.match(errors[0], /401 INVALID_API_KEY/);
    assert.equal(errors[0].includes('secret detail') || errors[0].includes('Atlas'), false);
  });
});

describe('the startup warning (IAM-1)', () => {
  it('names what is missing while AGT sign-in is on, never a value', async () => {
    const test = await server({ config: 'iam:\n  enabled: true\n  appId: app07\n', apiKey: null });
    const warnings: { data: Record<string, unknown>; message: string }[] = [];
    const log = { info: () => {}, warn: (data: Record<string, unknown>, message: string) => warnings.push({ data, message }) };
    logStartup(log as never, test.context, { migrations: [], logMigrations: [], address: 'http://127.0.0.1:8084' });
    const warning = warnings.find((entry) => entry.message.startsWith('AGT sign-in'))!;
    assert.equal(warning.message, 'AGT sign-in is on but not available: set iam.baseUrl, AGT_DISPATCH_IAM_API_KEY.');
    assert.equal(warning.data.source, 'config');
  });
});
