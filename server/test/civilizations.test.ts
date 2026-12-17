import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { nameKey } from '../../src/lib/validation';
import { runScheduledSync, syncDue } from '../civilizations';
import { ConfigError, parseConfigText, resolveConfig } from '../config';
import { asOperationOwner } from '../dataWrite';
import { listCivilizations } from '../repository';
import { CSRF, createMember, createTestServer, memberCookie, setupAdmin } from './helpers';
import type { TestServer } from './helpers';

// The civilization list's sync (#11, docs/PLAN.md §5.3, spec §10.10 FET-1..FET-7) against a fake directory on a
// loopback port, never the real one.

const FIXTURE = readFileSync('tests/fixtures/civilizations/civilizations.csv');

interface Seen { headers: http.IncomingHttpHeaders; method: string; url: string }
let seen: Seen[] = [];
/** What the fake directory answers; the fixture as the real one serves it by default. */
let answer: (response: http.ServerResponse) => void = () => {};
/** Set to hold the answer until the test releases it. */
let hold: Promise<void> | null = null;

const serve = (body: Buffer | string, headers: Record<string, string> = { 'content-type': 'text/plain; charset=utf-8' }, status = 200) =>
  (response: http.ServerResponse) => response.writeHead(status, headers).end(body);

const directory = http.createServer((request, response) => {
  seen.push({ headers: request.headers, method: request.method ?? '', url: request.url ?? '' });
  void (async () => {
    if (hold) await hold;
    answer(response);
  })();
});

let base = '';
before(async () => {
  await new Promise<void>((resolve) => directory.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(directory.address() as AddressInfo).port}`;
});
after(async () => {
  directory.closeAllConnections();
  await new Promise((resolve) => directory.close(resolve));
});
beforeEach(() => {
  seen = [];
  hold = null;
  answer = serve(FIXTURE);
});

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });

async function world(extra = '') {
  const test = await createTestServer({ config: `civilizations:\n  sourceUrl: ${base}/civilizations.csv?format=csv\n${extra}` });
  servers.push(test);
  const admin = await setupAdmin(test);
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, headers: Record<string, string> = { ...CSRF, cookie: admin }) =>
    test.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  const sync = () => call('POST', '/api/admin/civilizations/sync');
  const list = async () => (await call('GET', '/api/admin/civilizations')).json() as {
    items: { id: string; name: string; source: string; selected: boolean; listed: boolean; isNew: boolean; lastSeenAt: string | null }[];
    fetch: { available: boolean; sourceUrl: string | null; syncIntervalHours: number; running: boolean; lastAttemptAt: string | null; lastSuccessAt: string | null; added: number; marked: number; lastError: string };
  };
  const rows = () => test.context.db.prepare('SELECT * FROM civilizations ORDER BY name_key').all();
  const serverLog = () => test.context.logs.db.prepare("SELECT level, message, details FROM server_log WHERE source = 'fetch'").all() as { level: string; message: string; details: string }[];
  const audit = () => JSON.stringify(test.context.logs.db.prepare('SELECT * FROM audit_log').all());
  return { test, admin, call, sync, list, rows, serverLog, audit };
}

const fixtureNames = () => FIXTURE.toString('utf8').split('\n').slice(1).map((line) => line.slice(1, -1).replaceAll('""', '"'));

describe('civilizations.* in config.yaml (FET-1)', () => {
  const resolve = (text: string) => resolveConfig(parseConfigText(text), text, '/tmp/config.yaml', '/tmp');

  it('defaults to the AGT directory, turns off with an empty value and checks the address', () => {
    assert.equal(resolve('').civilizations.sourceUrl, 'https://civ.nms-agt.com/civilizations.csv');
    assert.deepEqual(resolve('').civilizations, { sourceUrl: 'https://civ.nms-agt.com/civilizations.csv', timeoutSeconds: 10, maxBytes: 1_048_576 });
    assert.equal(resolve("civilizations:\n  sourceUrl: ''\n").civilizations.sourceUrl, null);
    assert.equal(resolve('civilizations:\n  sourceUrl: http://127.0.0.1:9/list.csv\n').civilizations.sourceUrl, 'http://127.0.0.1:9/list.csv');
    assert.equal(resolve('civilizations:\n  sourceUrl: https://example.org/list.csv?tab=2\n').civilizations.sourceUrl, 'https://example.org/list.csv?tab=2', 'a query is allowed');
    for (const bad of ['http://example.org/list.csv', 'ftp://example.org/list.csv', 'https://user:pw@example.org/list.csv', 'https://example.org/list.csv#top', 'not a url']) {
      assert.throws(() => resolve(`civilizations:\n  sourceUrl: '${bad}'\n`), ConfigError, bad);
    }
    for (const bad of ['timeoutSeconds: 0', 'timeoutSeconds: 31', 'maxBytes: 1023', 'maxBytes: 10485761', 'syncIntervalHours: 169', 'syncIntervalHours: -1', 'other: 1']) {
      assert.throws(() => parseConfigText(`civilizations:\n  ${bad}\n`), ConfigError, bad);
    }
  });
});

describe('the sync (FET-4)', () => {
  it('adds the directory\'s new entries unselected and new, marks departed ones, and never changes what is offered', async () => {
    const { test, sync, list, call } = await world();
    const before = listCivilizations(test.context.db, true).map((civilization) => civilization.id);
    assert.equal(before.length, 44, 'the seeded selection');
    const response = await sync();
    assert.equal(response.statusCode, 200, response.body);
    const result = response.json();
    const names = fixtureNames();
    const seedKeys = new Set(listCivilizations(test.context.db).filter((civilization) => before.includes(civilization.id)).map((civilization) => nameKey(civilization.name)));
    const added = names.filter((name) => !seedKeys.has(nameKey(name))).length;
    const inSeed = names.filter((name) => seedKeys.has(nameKey(name))).length;
    assert.deepEqual(result, { ok: true, error: null, entries: names.length, added, marked: 44 - inSeed });
    assert.ok(added > 0 && inSeed > 0 && inSeed < 44);

    // What the article form offers is unchanged: the same 44 selected entries, listed or not.
    assert.deepEqual(listCivilizations(test.context.db, true).map((civilization) => civilization.id), before);
    const offered = (await call('GET', '/api/member/civilizations', undefined, { cookie: await reporter(test) })).json() as { items: { id: string }[] };
    assert.deepEqual(offered.items.map((item) => item.id).sort(), [...before].sort());

    const { items, fetch } = await list();
    const iosa = items.find((item) => item.name === 'Intergalactic systems of anarchy, IOSA')!;
    assert.deepEqual([iosa.source, iosa.selected, iosa.listed, iosa.isNew], ['sync', false, true, true]);
    assert.ok(iosa.lastSeenAt);
    const kept = items.find((item) => item.name === 'AAAM Expeditionary')!;
    assert.deepEqual([kept.source, kept.selected, kept.listed, kept.isNew], ['seed', true, true, false]);
    const gone = items.filter((item) => item.source === 'seed' && !item.listed);
    assert.equal(gone.length, 44 - inSeed);
    assert.ok(gone.every((item) => item.selected && !item.isNew), 'a departed entry stays offered while selected');
    assert.equal(items.find((item) => item.name === 'Ph@nt0I¥I Š¥nDî¢ÅT€')?.isNew, true, 'names are stored as written');
    assert.equal(fetch.lastError, '');
    assert.equal(fetch.lastAttemptAt, fetch.lastSuccessAt);
    assert.deepEqual([fetch.available, fetch.added, fetch.marked, fetch.running, fetch.syncIntervalHours], [true, added, 44 - inSeed, false, 0]);

    // A second sync adds and marks nothing; an entry back in the directory is listed again.
    assert.deepEqual((await sync()).json(), { ok: true, error: null, entries: names.length, added: 0, marked: 0 });
    answer = serve(`${FIXTURE.toString('utf8')}\n"${gone[0].name}"`);
    assert.deepEqual((await sync()).json(), { ok: true, error: null, entries: names.length + 1, added: 0, marked: 0 });
    assert.equal((await list()).items.find((item) => item.id === gone[0].id)?.listed, true);
  });

  it('never deletes an entry, never touches one added by hand, and articles keep theirs', async () => {
    const { test, sync, rows } = await world();
    const at = new Date().toISOString();
    asOperationOwner(() => test.context.db.prepare(`INSERT INTO civilizations (id, name, name_key, source, selected, listed, is_new, last_seen_at, created_at, updated_at)
      VALUES (?, ?, ?, 'manual', 1, 1, 0, NULL, ?, ?), (?, ?, ?, 'manual', 0, 1, 0, NULL, ?, ?)`)
      .run(crypto.randomUUID(), 'Hand Made', 'hand made', at, at, crypto.randomUUID(), '5TH', '5th', at, at));
    const before = rows() as { id: string; source: string }[];
    assert.equal((await sync()).json().ok, true);
    const after = rows() as { id: string; name: string; source: string; listed: number; updated_at: string; last_seen_at: string | null }[];
    for (const row of before) assert.ok(after.some((other) => other.id === row.id), 'nothing deleted');
    const manual = after.filter((row) => row.source === 'manual');
    assert.deepEqual(manual.map((row) => [row.name, row.listed, row.updated_at, row.last_seen_at]), [['5TH', 1, at, null], ['Hand Made', 1, at, null]]);
    assert.equal(after.filter((row) => row.name.toLowerCase() === '5th').length, 1, 'a directory name a member added by hand is not added again');
  });

  it('sends one plain GET: no cookies, credentials or key, and only an accept header', async () => {
    const { sync } = await world();
    await sync();
    assert.equal(seen.length, 1);
    assert.equal(seen[0].method, 'GET');
    assert.equal(seen[0].url, '/civilizations.csv?format=csv');
    assert.equal(seen[0].headers.accept, 'text/csv, text/plain');
    for (const header of ['cookie', 'authorization', 'x-api-key', 'x-agt-request']) assert.equal(seen[0].headers[header], undefined, header);
  });
});

describe('a failed sync changes no entry and records its reason (FET-2, FET-3, FET-6)', () => {
  const cases: [string, () => void, string, string?][] = [
    ['a status other than 200', () => { answer = serve('nope', { 'content-type': 'text/plain' }, 503); }, 'http_503'],
    ['a 204', () => { answer = (response) => response.writeHead(204).end(); }, 'http_204'],
    ['a redirect', () => { answer = serve('', { location: '/elsewhere.csv' }, 302); }, 'network'],
    ['another media type', () => { answer = serve('<html></html>', { 'content-type': 'text/html' }); }, 'media_type'],
    ['no media type', () => { answer = (response) => { response.removeHeader('content-type'); response.writeHead(200).end(FIXTURE); }; }, 'media_type'],
    ['invalid UTF-8', () => { answer = serve(Buffer.from([0x43, 0x69, 0x76, 0xff, 0xfe])); }, 'invalid_text'],
    ['a NUL byte', () => { answer = serve('Civilization Name\nAl\u0000pha'); }, 'invalid_text'],
    ['no name column', () => { answer = serve('"Name"\n"Alpha"'); }, 'invalid_entries'],
    ['a name too long', () => { answer = serve(`Civilization Name\n${'x'.repeat(101)}`); }, 'invalid_entries'],
    ['an answer over maxBytes', () => { answer = serve(Buffer.alloc(2048, 'a'), { 'content-type': 'text/csv' }); }, 'too_large', 'civilizations:\n  maxBytes: 1024\n'],
    ['a streamed answer over maxBytes', () => {
      answer = (response) => { response.writeHead(200, { 'content-type': 'text/csv' }); response.write(Buffer.alloc(800, 'a')); response.end(Buffer.alloc(800, 'b')); };
    }, 'too_large', 'civilizations:\n  maxBytes: 1024\n'],
  ];
  for (const [label, arrange, reason, config] of cases) {
    it(`${label}: ${reason}`, async () => {
      const w = await world(config?.replace('civilizations:\n', '') ?? '');
      assert.equal((await w.sync()).json().ok, true);
      const before = w.rows();
      const success = (await w.list()).fetch.lastSuccessAt;
      arrange();
      const response = await w.sync();
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), { ok: false, error: reason, entries: 0, added: 0, marked: 0 });
      assert.deepEqual(w.rows(), before, 'no entry changed');
      const { fetch } = await w.list();
      assert.equal(fetch.lastError, reason);
      assert.equal(fetch.lastSuccessAt, success);
      assert.notEqual(fetch.lastAttemptAt, success);
      const warning = w.serverLog().find((entry) => entry.level === 'warn');
      assert.ok(warning?.message.includes(reason));
      assert.match(w.audit(), new RegExp(reason));
    });
  }

  it('a redirect is never followed', async () => {
    const { sync } = await world();
    answer = (response) => response.writeHead(301, { location: `${base}/other.csv` }).end();
    assert.equal((await sync()).json().error, 'network', 'redirect: error makes it a failed request');
    assert.deepEqual(seen.map((request) => request.url), ['/civilizations.csv?format=csv']);
  });

  it('times out after civilizations.timeoutSeconds', async () => {
    const { sync, rows } = await world('  timeoutSeconds: 1\n');
    const before = rows();
    hold = new Promise((resolve) => setTimeout(resolve, 1500));
    const start = Date.now();
    assert.equal((await sync()).json().error, 'timeout');
    assert.ok(Date.now() - start < 1400, String(Date.now() - start));
    assert.deepEqual(rows(), before);
  });

  it('a refused connection: network', async () => {
    const { test, sync } = await world();
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    test.context.config.civilizations.sourceUrl = `http://127.0.0.1:${port}/civilizations.csv`;
    assert.equal((await sync()).json().error, 'network');
  });

  it('never logs or audits the answer\'s body', async () => {
    const { sync, serverLog, audit } = await world();
    await sync();
    answer = serve('Civilization Name\nSecret Body Civ\n<script>', { 'content-type': 'text/html' });
    await sync();
    answer = serve(`Civilization Name\nSecret Body Civ\n${'y'.repeat(200)}`);
    await sync();
    const text = JSON.stringify(serverLog()) + audit();
    for (const name of ['Secret Body Civ', 'Fülkwinn', 'yyyyyyyy']) assert.equal(text.includes(name), false, name);
    assert.equal(serverLog().filter((entry) => entry.level === 'info').length, 1);
    assert.equal(serverLog().filter((entry) => entry.level === 'warn').length, 2);
  });
});

describe('the sync route and the job (FET-5)', () => {
  it('fetches outside the write lock, one sync at a time', async () => {
    const { test, call, sync, list } = await world();
    let release!: () => void;
    hold = new Promise((resolve) => { release = resolve; });
    const first = sync();
    while (seen.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    // While the directory has not answered, the sync holds no data write: a backup runs to the end, and other writes go through.
    test.context.operation.writeWaitMs = 200;
    test.context.operation.drainMs = 500;
    const backup = await call('GET', '/api/admin/backup');
    assert.equal(backup.statusCode, 200, backup.body);
    const settings = await call('PUT', '/api/admin/settings', { values: { 'site.title': 'During a sync' } });
    assert.equal(settings.statusCode, 200, settings.body);
    assert.equal((await list()).fetch.running, true);
    const second = await sync();
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().error, 'fetch_running');
    release();
    assert.equal((await first).json().ok, true);
    assert.equal((await list()).fetch.running, false);
    hold = null;
    assert.equal((await sync()).statusCode, 200, 'the next sync may run');
  });

  it('a client that leaves during the fetch does not free the sync while it still runs', async () => {
    const { test, admin, sync, list } = await world();
    await test.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = test.app.server.address() as AddressInfo;
    let release!: () => void;
    hold = new Promise((resolve) => { release = resolve; });
    const request = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/admin/civilizations/sync', headers: { ...CSRF, cookie: admin } });
    request.on('error', () => {});
    request.end();
    while (seen.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    request.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal((await list()).fetch.running, true, 'still running after the client left');
    const second = await sync();
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().error, 'fetch_running');
    assert.equal(seen.length, 1, 'no second fetch alongside the first');
    release();
    while ((await list()).fetch.running) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok((await list()).fetch.lastSuccessAt, 'the first sync was applied');
    hold = null;
    assert.equal((await sync()).statusCode, 200, 'the next sync may run');
  });

  it('a failure before the fetch still lets the next sync run', async () => {
    const { test, sync } = await world();
    test.context.operation.state = 'restore';
    assert.equal((await sync()).statusCode, 503);
    test.context.operation.state = 'idle';
    assert.equal((await sync()).statusCode, 200);
    assert.equal(seen.length, 1, 'nothing was fetched during the restore');
  });

  it('is off with an empty sourceUrl: 409 fetch_unavailable, the list says so, the job does nothing', async () => {
    const test = await createTestServer({ config: "civilizations:\n  sourceUrl: ''\n  syncIntervalHours: 1\n" });
    servers.push(test);
    const admin = await setupAdmin(test);
    const response = await test.app.inject({ method: 'POST', url: '/api/admin/civilizations/sync', headers: { ...CSRF, cookie: admin } });
    assert.equal(response.statusCode, 409);
    assert.equal(response.json().error, 'fetch_unavailable');
    const { fetch } = (await test.app.inject({ method: 'GET', url: '/api/admin/civilizations', headers: { cookie: admin } })).json();
    assert.deepEqual([fetch.available, fetch.sourceUrl, fetch.lastAttemptAt], [false, null, null]);
    assert.equal(syncDue(test.context), false);
    assert.equal(await runScheduledSync(test.context, { running: false }, test.app.log), undefined);
    assert.equal(seen.length, 0);
  });

  it('needs the Admin and the CSRF header', async () => {
    const { test, admin } = await world();
    await createMember(test, { username: 'chief', displayName: 'Chief', role: 'Chief Editor', securityLevel: 5 });
    const chief = await memberCookie(test, 'chief');
    for (const [method, url] of [['POST', '/api/admin/civilizations/sync'], ['POST', '/api/admin/civilizations/seen'], ['GET', '/api/admin/civilizations']] as const) {
      assert.equal((await test.app.inject({ method, url, headers: { ...CSRF, cookie: chief } })).statusCode, 401, `${url} with a member cookie`);
    }
    assert.equal((await test.app.inject({ method: 'POST', url: '/api/admin/civilizations/sync', headers: { cookie: admin } })).statusCode, 403);
    assert.equal(seen.length, 0);
  });

  it('the job is off by default, runs once the interval has passed, and never during a restore', async () => {
    const { test, call, list } = await world();
    assert.equal(syncDue(test.context), false, 'syncIntervalHours defaults to 0');
    assert.equal(await runScheduledSync(test.context, { running: false }, test.app.log), undefined);
    assert.equal((await call('PUT', '/api/admin/settings', { values: { 'civilizations.syncIntervalHours': 6 } })).statusCode, 200);
    assert.equal(syncDue(test.context), true, 'never synced');

    test.context.operation.state = 'restore';
    assert.equal(await runScheduledSync(test.context, { running: false }, test.app.log), undefined);
    assert.equal(seen.length, 0, 'nothing fetched during a restore');
    test.context.operation.state = 'idle';

    assert.equal(await runScheduledSync(test.context, { running: true }, test.app.log), undefined, 'one at a time');
    const result = await runScheduledSync(test.context, { running: false }, test.app.log);
    assert.equal(result?.ok, true);
    assert.equal(seen.length, 1);
    assert.equal(syncDue(test.context), false, 'not again before the interval');
    assert.equal(syncDue(test.context, Date.now() + 6 * 3_600_000 + 1000), true);
    assert.ok((await list()).fetch.lastSuccessAt);

    // A write refused during a long backup records nothing, but the job does not fetch again before the interval.
    asOperationOwner(() => test.context.db.prepare("UPDATE list_fetches SET last_attempt_at = '2000-01-01T00:00:00.000Z'").run());
    const state = { running: false };
    test.context.operation.writeWaitMs = 50;
    test.context.operation.state = 'backup';
    await assert.rejects(runScheduledSync(test.context, state, test.app.log), (error: { code?: string }) => error.code === 'maintenance');
    assert.equal(seen.length, 2);
    assert.equal(state.running, false);
    assert.equal(syncDue(test.context, Date.now(), state), false, 'the refused attempt counts for the interval');
    assert.equal(await runScheduledSync(test.context, state, test.app.log), undefined);
    assert.equal(seen.length, 2, 'not fetched again at the next check');
    assert.equal(syncDue(test.context, Date.now() + 6 * 3_600_000 + 1000, state), true);
    test.context.operation.state = 'idle';

    // A failed scheduled sync is recorded too.
    answer = serve('oops', { 'content-type': 'text/plain' }, 500);
    asOperationOwner(() => test.context.db.prepare("UPDATE list_fetches SET last_attempt_at = '2000-01-01T00:00:00.000Z'").run());
    assert.equal((await runScheduledSync(test.context, { running: false }, test.app.log))?.error, 'http_500');
    assert.equal((await list()).fetch.lastError, 'http_500');
  });
});

describe('the Admin\'s selection', () => {
  it('selects and clears entries, which clears their New mark; Mark all seen clears the rest', async () => {
    const { test, call, sync, list, audit } = await world();
    await sync();
    const fresh = (await list()).items.filter((item) => item.isNew);
    assert.ok(fresh.length >= 3);
    const [a, b] = fresh;
    const selected = await call('POST', '/api/admin/civilizations/selection', { ids: [a.id, b.id, crypto.randomUUID()], selected: true });
    assert.deepEqual(selected.json(), { changed: 2 });
    let items = (await list()).items;
    assert.deepEqual([a, b].map((civ) => items.find((item) => item.id === civ.id)).map((item) => [item?.selected, item?.isNew]), [[true, false], [true, false]]);
    const offered = (await call('GET', '/api/member/civilizations', undefined, { cookie: await reporter(test) })).json() as { items: { id: string }[] };
    assert.ok(offered.items.some((item) => item.id === a.id));

    assert.deepEqual((await call('POST', '/api/admin/civilizations/selection', { ids: [a.id], selected: false })).json(), { changed: 1 });
    items = (await list()).items;
    assert.deepEqual([items.find((item) => item.id === a.id)?.selected, items.find((item) => item.id === a.id)?.isNew], [false, false]);

    const seenAll = await call('POST', '/api/admin/civilizations/seen');
    assert.deepEqual(seenAll.json(), { changed: fresh.length - 2 });
    assert.equal((await list()).items.some((item) => item.isNew), false);
    assert.match(audit(), /civilizations/);
    assert.equal(audit().includes(a.name), false, 'audited by count, not by name');
  });

  it('refuses bodies that are not a list of IDs', async () => {
    const { call } = await world();
    for (const payload of [{ ids: [], selected: true }, { ids: ['nope'], selected: true }, { ids: [crypto.randomUUID()] }, { ids: [crypto.randomUUID()], selected: true, extra: 1 }]) {
      assert.equal((await call('POST', '/api/admin/civilizations/selection', payload)).statusCode, 400, JSON.stringify(payload));
    }
  });
});

let reporterCount = 0;
async function reporter(test: TestServer): Promise<string> {
  reporterCount += 1;
  const username = `reporter${reporterCount}`;
  await createMember(test, { username, displayName: `Reporter ${reporterCount}`, role: 'Reporter', securityLevel: 1 });
  return memberCookie(test, username);
}
