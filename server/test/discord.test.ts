import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { MemberRole, SecurityLevel } from '../../src/lib/api';
import type { Article as PublicArticle } from '../../src/lib/articles';
import { daysBefore, utcToday } from '../../src/lib/articles';
import { ArticleService } from '../articleWorkflow';
import { ConfigError, parseConfigText } from '../config';
import { asOperationOwner, maintenanceError } from '../dataWrite';
import {
  DISCORD_MAX_ATTEMPTS, DiscordClient, announcementPayload, backoffSeconds, checkDiscordWebhookUrl, readDiscordWebhooks,
  sendDueMessages, staffPayload,
} from '../discord';
import { listCategories } from '../repository';
import { logStartup } from '../startup';
import { CSRF, createMember, createTestServer, memberCookie, multipart, setupAdmin } from './helpers';
import type { TestServer } from './helpers';

// Discord (#11, docs/PLAN.md §7, spec §10.9 DSC-1..DSC-7) against a fake Discord on a loopback port, never the real one.

const ANNOUNCE_PATH = '/api/webhooks/123456789012345678/announce-token_ABC';
const STAFF_PATH = '/api/webhooks/223456789012345678/staff-token_XYZ';

interface Call { body: Record<string, unknown>; headers: http.IncomingHttpHeaders; url: string }
let calls: Call[] = [];
/** A canned answer for the next calls, instead of `204 No Content`. */
let canned: ((response: http.ServerResponse) => void) | null = null;

const discord = http.createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    calls.push({ body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>, headers: request.headers, url: request.url ?? '' });
    if (canned) { canned(response); return; }
    response.writeHead(204).end();
  });
});

let base = '';
before(async () => {
  await new Promise<void>((resolve) => discord.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(discord.address() as AddressInfo).port}`;
});
after(async () => {
  discord.closeAllConnections();
  await new Promise((resolve) => discord.close(resolve));
});
beforeEach(() => {
  calls = [];
  canned = null;
});

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });

const PUBLIC_URL = 'site:\n  publicUrl: https://news.example.org\n';
const ON = `${PUBLIC_URL}discord:\n  announce:\n    enabled: true\n  staff:\n    enabled: true\n`;
const today = utcToday();
const tomorrow = daysBefore(today, -1);

interface Article { id: string; status: string; version: number; revision: { version: number } | null }

/** A server with Discord on (unless `config` says otherwise), the Admin, a Reporter and an Editor, signed in. */
async function world(options: { config?: string; urls?: boolean } = {}) {
  const test = await createTestServer({
    config: options.config ?? ON,
    discordWebhooks: options.urls === false ? {} : { announce: base + ANNOUNCE_PATH, staff: base + STAFF_PATH },
  });
  servers.push(test);
  const admin = await setupAdmin(test);
  const cookies: Record<string, string> = { admin };
  for (const [username, role] of [['reporter', 'Reporter'], ['editor', 'Editor']] as [string, MemberRole][]) {
    await createMember(test, { username, displayName: `${role} ${username}`, role, securityLevel: 1 as SecurityLevel });
    cookies[username] = await memberCookie(test, username);
  }
  const category = listCategories(test.context.db)[0].id;
  const call = async (who: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => test.app.inject({
    method, url: who === 'admin' ? url.replace('/api/member/', '/api/admin/') : url,
    headers: { ...CSRF, cookie: cookies[who] }, ...(payload ? { payload } : {}),
  });
  const ok = async (response: Awaited<ReturnType<typeof call>>, status = 200): Promise<Article> => {
    assert.equal(response.statusCode, status, response.body);
    return response.json().article ?? response.json();
  };
  const submitted = async (title = 'Crash landing on Eissentam'): Promise<Article> => {
    const draft = await ok(await call('reporter', 'POST', '/api/member/articles', { title, body: 'The **whole** story.', summary: 'A short summary.', releaseDate: today, categoryId: category }), 201);
    return ok(await call('reporter', 'POST', `/api/member/articles/${draft.id}/submit`, { version: draft.version }));
  };
  const approve = async (article: Article, extra: Record<string, unknown> = {}): Promise<Article> =>
    ok(await call('editor', 'POST', `/api/member/articles/${article.id}/approve`, {
      version: article.version, securityLevel: 0, releaseDate: today, categoryId: category, civilizationId: null, announce: true, ...extra,
    }));
  return { test, call, ok, submitted, approve };
}

interface OutboxEntry { webhook: string; event: string; article_id: string; status: string; attempts: number; last_error: string; next_attempt_at: string }
const outbox = (test: TestServer) =>
  test.context.db.prepare('SELECT * FROM discord_outbox ORDER BY created_at, rowid').all() as OutboxEntry[];
const events = (test: TestServer) => outbox(test).map((row) => `${row.webhook}:${row.event}`);
const silent = { warn: () => {} };
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const auditDump = (test: TestServer) => JSON.stringify(test.context.logs.db.prepare('SELECT * FROM audit_log').all());

describe('the webhook URLs (DSC-1)', () => {
  it('accepts Discord webhooks over https, and http to a loopback host for tests', () => {
    for (const url of [
      'https://discord.com/api/webhooks/123/abc_DEF-9',
      'https://discordapp.com/api/webhooks/123/abc',
      'http://127.0.0.1:4183/api/webhooks/1/x',
      'http://localhost/api/webhooks/1/x',
    ]) assert.equal(checkDiscordWebhookUrl(url), true, url);
  });

  it('refuses other hosts, schemes, ports, credentials, queries, fragments and paths', () => {
    for (const url of [
      'not a url',
      'http://discord.com/api/webhooks/123/abc',
      'https://discord.com:8443/api/webhooks/123/abc',
      'https://evil.example/api/webhooks/123/abc',
      'https://discord.com.evil.example/api/webhooks/123/abc',
      'https://user:pass@discord.com/api/webhooks/123/abc',
      'https://discord.com/api/webhooks/123/abc?wait=true',
      'https://discord.com/api/webhooks/123/abc?',
      'https://discord.com/api/webhooks/123/abc#x',
      'https://discord.com/api/webhooks/123/abc/slack',
      'https://discord.com/api/webhooks/abc/abc',
      'http://10.0.0.1/api/webhooks/1/x',
    ]) assert.equal(checkDiscordWebhookUrl(url), false, url);
  });

  it('reads both variables, empty meaning unset, and refuses a bad value naming the variable, never the value', () => {
    assert.deepEqual(readDiscordWebhooks({}), { announce: null, staff: null });
    assert.deepEqual(readDiscordWebhooks({ AGT_DISPATCH_DISCORD_ANNOUNCE_WEBHOOK_URL: ' ', AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/x' }),
      { announce: null, staff: 'https://discord.com/api/webhooks/1/x' });
    assert.throws(() => readDiscordWebhooks({ AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL: 'https://evil.example/secret-token' }), (error: Error) => {
      assert.match(error.message, /^AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL is not a Discord webhook URL/);
      assert.equal(error.message.includes('secret-token'), false);
      return true;
    });
  });

  it('limits discord.timeoutSeconds to 1–30 and refuses unknown keys', () => {
    assert.doesNotThrow(() => parseConfigText('discord:\n  timeoutSeconds: 30\n'));
    assert.throws(() => parseConfigText('discord:\n  timeoutSeconds: 0\n'), ConfigError);
    assert.throws(() => parseConfigText('discord:\n  timeoutSeconds: 31\n'), ConfigError);
    assert.throws(() => parseConfigText('discord:\n  webhookUrl: https://discord.com/api/webhooks/1/x\n'), ConfigError);
  });
});

describe('the status (DSC-1, DSC-5)', () => {
  it('is off by default and names what is missing', async () => {
    const { call } = await world({ config: '', urls: false });
    const status = (await call('admin', 'GET', '/api/admin/discord')).json();
    assert.deepEqual(status.webhooks, [
      { name: 'announce', enabled: false, available: false, missing: ['webhookUrl', 'publicUrl'], counts: { pending: 0, sent: 0, failed: 0 } },
      { name: 'staff', enabled: false, available: false, missing: ['webhookUrl', 'publicUrl'], counts: { pending: 0, sent: 0, failed: 0 } },
    ]);
    assert.deepEqual(status.failed, []);
  });

  it('needs the Admin, and never shows the webhook URLs', async () => {
    const { test, call } = await world();
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/admin/discord' })).statusCode, 401);
    assert.equal((await call('editor', 'GET', '/api/admin/discord')).statusCode, 401);
    const response = await call('admin', 'GET', '/api/admin/discord');
    assert.deepEqual(response.json().webhooks.map((webhook: { available: boolean }) => webhook.available), [true, true]);
    assert.equal(response.body.includes('token'), false);
    assert.equal((await call('admin', 'GET', '/api/admin/settings')).body.includes('token'), false);
  });

  it('warns at startup for each webhook that is on but not available, never with a value', async () => {
    const { test } = await world({ config: 'discord:\n  staff:\n    enabled: true\n', urls: false });
    const warnings: { data: Record<string, unknown>; message: string }[] = [];
    const log = { info: () => {}, warn: (data: Record<string, unknown>, message: string) => warnings.push({ data, message }) };
    logStartup(log as never, test.context, { migrations: [], logMigrations: [], address: 'http://127.0.0.1:8084' });
    const discordWarnings = warnings.filter((entry) => entry.message.startsWith('Discord'));
    assert.deepEqual(discordWarnings.map((entry) => entry.message),
      ['Discord (staff) is on but not available: set AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL, site.publicUrl.']);
    assert.equal(discordWarnings[0].data.source, 'config');
  });
});

describe('queueing (plan §7, DSC-4)', () => {
  it('queues one announcement when a level-0 article with Announce on Discord goes live, never again', async () => {
    const { test, call, ok, submitted, approve } = await world();
    const article = await approve(await submitted());
    assert.equal(article.status, 'published');
    assert.deepEqual(events(test), ['staff:submitted', 'announce:published']);
    const down = await ok(await call('editor', 'POST', `/api/member/articles/${article.id}/unpublish`, { version: article.version }));
    await ok(await call('editor', 'POST', `/api/member/articles/${article.id}/republish`, { version: down.version }));
    assert.deepEqual(events(test), ['staff:submitted', 'announce:published'], 'republishing never announces again');
  });

  it('announces nothing without the tick, above level 0, or while the webhook is not available', async () => {
    const { test, submitted, approve } = await world();
    await approve(await submitted(), { announce: false });
    await approve(await submitted(), { announce: false, securityLevel: 1 });
    assert.deepEqual(events(test), ['staff:submitted', 'staff:submitted']);

    const off = await world({ config: PUBLIC_URL });
    await off.approve(await off.submitted());
    assert.deepEqual(events(off.test), []);
    const noUrl = await world({ urls: false });
    await noUrl.approve(await noUrl.submitted());
    assert.deepEqual(events(noUrl.test), []);
  });

  it('announces a scheduled article when the job publishes it, or when an Editor publishes it now', async () => {
    const { test, call, ok, submitted, approve } = await world();
    const scheduled = await approve(await submitted(), { releaseDate: tomorrow });
    assert.equal(scheduled.status, 'scheduled');
    assert.deepEqual(events(test), ['staff:submitted']);
    assert.equal(asOperationOwner(() => new ArticleService(test.context).publishDue(tomorrow)), 1);
    assert.deepEqual(events(test), ['staff:submitted', 'announce:published']);

    const other = await approve(await submitted('Another landing'), { releaseDate: tomorrow });
    await ok(await call('editor', 'POST', `/api/member/articles/${other.id}/publish-now`, { version: other.version }));
    assert.deepEqual(outbox(test).filter((row) => row.webhook === 'announce').map((row) => row.article_id), [scheduled.id, other.id]);
  });

  it('tells Editors of submissions, new or resent proposed edits and deletion requests, not of every save', async () => {
    const { test, call, ok, submitted, approve } = await world();
    const sent = await submitted();
    const back = await ok(await call('editor', 'POST', `/api/member/articles/${sent.id}/request-changes`, { version: sent.version, note: 'More detail.' }));
    await ok(await call('reporter', 'POST', `/api/member/articles/${back.id}/submit`, { version: back.version }));
    assert.deepEqual(events(test), ['staff:submitted', 'staff:submitted'], 'a resubmission waits for review again');

    const live = await approve(await submitted('Live article'), { announce: false });
    outboxReset(test);
    const proposed = await ok(await call('reporter', 'PUT', `/api/member/articles/${live.id}/revision`, { version: live.version, title: 'Better title', body: 'New body' }));
    const saved = await ok(await call('reporter', 'PUT', `/api/member/articles/${live.id}/revision`, {
      version: proposed.version, revisionVersion: proposed.revision!.version, title: 'Better title again', body: 'New body',
    }));
    assert.deepEqual(events(test), ['staff:revision'], 'saving a proposed edit still waiting sends nothing');
    const returned = await ok(await call('editor', 'POST', `/api/member/articles/${live.id}/revision/request-changes`, { revisionVersion: saved.revision!.version, note: 'Shorter' }));
    const resent = await ok(await call('reporter', 'PUT', `/api/member/articles/${live.id}/revision`, {
      version: returned.version, revisionVersion: returned.revision!.version, title: 'Best title', body: 'New body',
    }));
    assert.deepEqual(events(test), ['staff:revision', 'staff:revision']);
    const accepted = await ok(await call('editor', 'POST', `/api/member/articles/${live.id}/revision/accept`, { revisionVersion: resent.revision!.version }));
    await ok(await call('reporter', 'POST', `/api/member/articles/${live.id}/request-deletion`, { version: accepted.version, reason: 'Wrong system' }));
    assert.deepEqual(events(test), ['staff:revision', 'staff:revision', 'staff:deletion_request']);
  });
});

function outboxReset(test: TestServer) {
  asOperationOwner(() => test.context.db.prepare('DELETE FROM discord_outbox').run());
}

describe('the messages (DSC-3)', () => {
  const article: PublicArticle = {
    id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', title: 'Crash **landing** @everyone', summary: '# Big [Click](https://evil.example) <@123> :smile:',
    releaseDate: '2026-06-20', location: 'Euclid', category: { id: 'c', name: 'Events' }, civilization: null, author: { id: null, name: 'R' },
    securityLevel: 0, pinned: false, lastEditedAt: null, body: 'The secret body.', publishedAt: '2026-06-20T00:00:00.000Z',
    cover: { url: '/uploads/5f1c2a54-7a3f-4f55-9d4b-1c2f3a4b5c6d.png', alt: 'A ship' },
  };

  it('announces in one embed of public fields with the text kept literal and no mentions', () => {
    const payload = announcementPayload(article, 'https://news.example.org', 'AGT Dispatch') as {
      allowed_mentions: unknown; embeds: { title: string; url: string; description: string; image: { url: string }; fields: { name: string; value: string }[]; footer: { text: string } }[];
    };
    assert.deepEqual(payload.allowed_mentions, { parse: [] });
    const [embed] = payload.embeds;
    assert.equal(embed.title, 'Crash \\*\\*landing\\*\\* \\@everyone');
    assert.equal(embed.url, `https://news.example.org/?article=${article.id}`);
    assert.equal(embed.description,
      `\\# Big \\[Click\\]\\(https\\://evil.example\\) \\<\\@123\\> \\:smile\\:\n\n[Read the article](https://news.example.org/?article=${article.id})`);
    assert.equal(embed.image.url, 'https://news.example.org/uploads/5f1c2a54-7a3f-4f55-9d4b-1c2f3a4b5c6d.png');
    assert.deepEqual(embed.fields.map((field) => field.name), ['Earth date', 'AGT date', 'Category']);
    assert.equal(embed.fields[0].value, '2026-06-20');
    assert.equal(embed.footer.text, 'AGT Dispatch');
    assert.equal(JSON.stringify(payload).includes('secret body'), false, 'never the body');
  });

  it('cuts long text to Discord\'s limits, keeping the whole link, and drops a cover that is neither an upload nor https', () => {
    const payload = announcementPayload({ ...article, title: 'T'.repeat(300), summary: '*'.repeat(5000), cover: { url: 'http://insecure.example/x.png', alt: 'x' } },
      'https://news.example.org', 'S'.repeat(3000)) as { embeds: { title: string; description: string; image?: unknown; footer: { text: string } }[] };
    const [embed] = payload.embeds;
    assert.equal([...embed.title].length, 256);
    assert.ok([...embed.description].length <= 4096);
    assert.match(embed.description, /^(\\\*)+…\n\n\[Read the article\]\(https:\/\/news\.example\.org\/\?article=7c9e6679-7425-40de-944b-e07fc1f90ae7\)$/);
    assert.equal(embed.image, undefined);
    assert.equal([...embed.footer.text].length, 2048);
  });

  it('tells staff only the kind, level, category and a link to the queue', () => {
    const record = { securityLevel: null, suggestedLevel: 3, category: { id: 'c', name: 'Events' } };
    const text = (event: 'submitted' | 'revision' | 'deletion_request') =>
      (staffPayload(record, event, 'https://news.example.org', 'AGT Dispatch') as { embeds: { description: string }[] }).embeds[0].description;
    assert.equal(text('submitted'), 'A level-3 article in Events is waiting for review.\n\n[Open the queue](https://news.example.org/?page=review)');
    assert.equal(text('revision'), 'A proposed edit of a level-3 article in Events is waiting for review.\n\n[Open the queue](https://news.example.org/?page=review)');
    assert.equal(text('deletion_request'), 'A deletion request for a level-3 article in Events is waiting.\n\n[Open the queue](https://news.example.org/?page=deletions)');
    assert.deepEqual((staffPayload(record, 'submitted', 'https://x.example', 'S') as { allowed_mentions: unknown }).allowed_mentions, { parse: [] });
  });
});

describe('the sender (DSC-2, DSC-4)', () => {
  it('sends each due message to its webhook once, staff without the title', async () => {
    const { test, submitted, approve } = await world();
    const waiting = await submitted();
    assert.equal(await sendDueMessages(test.context, silent), 1, 'the submission, while it waits');
    const article = await approve(waiting);
    assert.equal(await sendDueMessages(test.context, silent), 1, 'the announcement');
    assert.deepEqual(calls.map((call) => call.url).sort(), [ANNOUNCE_PATH, STAFF_PATH].sort());
    const staff = calls.find((call) => call.url === STAFF_PATH)!;
    assert.equal(JSON.stringify(staff.body).includes('Crash landing'), false);
    const announce = calls.find((call) => call.url === ANNOUNCE_PATH)!;
    assert.equal((announce.body as { embeds: { title: string }[] }).embeds[0].title, 'Crash landing on Eissentam');
    assert.equal(announce.headers['content-type'], 'application/json');
    assert.deepEqual(outbox(test).map((row) => row.status), ['sent', 'sent']);
    assert.equal(await sendDueMessages(test.context, silent, {}, later(600)), 0);
    assert.equal(calls.length, 2);
    assert.ok(article.id);
  });

  it('drops a message that may no longer be sent, without sending it', async () => {
    const { test, call, ok, submitted, approve } = await world();
    const article = await approve(await submitted());
    await ok(await call('editor', 'POST', `/api/member/articles/${article.id}/unpublish`, { version: article.version }));
    const current = await ok(await call('editor', 'GET', `/api/member/articles/${article.id}`));
    await ok(await call('admin', 'POST', `/api/member/articles/${article.id}/delete`, { version: current.version }));
    assert.equal(await sendDueMessages(test.context, silent), 0);
    assert.equal(calls.length, 0);
    assert.deepEqual(outbox(test), [], 'an unpublished announcement and a deleted article\'s staff message are dropped');
  });

  it('claims a message before sending and records an accepted send after a backup longer than the write wait, never sending it twice', async () => {
    const { test, submitted } = await world();
    await submitted();
    const lock = test.context.operation;
    lock.writeWaitMs = 50;
    let claimed: OutboxEntry | undefined;
    canned = (response) => {
      // While Discord answers: the row is already claimed, and a backup starts that outlasts the write wait.
      [claimed] = outbox(test);
      lock.state = 'backup';
      response.writeHead(204).end();
      setTimeout(() => { lock.state = 'idle'; }, 300);
    };
    const start = Date.now();
    assert.equal(await sendDueMessages(test.context, silent), 1);
    assert.equal(claimed!.attempts, 1);
    assert.ok(Date.parse(claimed!.next_attempt_at) - start >= 59_000, 'claimed until after the backoff');
    assert.ok(Date.now() - start >= 300, 'the result waited for the backup');
    assert.deepEqual(outbox(test).map((row) => [row.status, row.attempts]), [['sent', 1]]);
    canned = null;
    assert.equal(await sendDueMessages(test.context, silent, {}, later(24 * 60)), 0);
    assert.equal(calls.length, 1, 'posted once');
  });

  it('gives up a webhook\'s waiting messages once it is turned off, so turning it on again posts no old news', async () => {
    const { test, call, submitted } = await world({ config: PUBLIC_URL });
    assert.equal((await call('admin', 'PUT', '/api/admin/settings', { values: { 'discord.staff.enabled': true } })).statusCode, 200);
    await submitted();
    assert.equal((await call('admin', 'PUT', '/api/admin/settings', { values: { 'discord.staff.enabled': false } })).statusCode, 200);
    assert.equal(await sendDueMessages(test.context, silent), 0);
    assert.deepEqual(outbox(test).map((row) => [row.status, row.last_error]), [['failed', 'unavailable']]);
    assert.equal((await call('admin', 'PUT', '/api/admin/settings', { values: { 'discord.staff.enabled': true } })).statusCode, 200);
    assert.equal(await sendDueMessages(test.context, silent), 0);
    assert.equal(calls.length, 0);
  });

  it('gives up waiting messages when site.publicUrl is removed, so setting it again posts no old news', async () => {
    const { test, submitted } = await world();
    await submitted();
    test.context.config.publicUrl = null;
    assert.equal(await sendDueMessages(test.context, silent), 0);
    assert.deepEqual(outbox(test).map((row) => [row.status, row.last_error]), [['failed', 'unavailable']]);
    test.context.config.publicUrl = 'https://news.example.org';
    assert.equal(await sendDueMessages(test.context, silent), 0);
    assert.equal(calls.length, 0);
  });

  it('drops a staff message whose item no longer waits: withdrawn, decided or declined', async () => {
    const { test, call, ok, submitted, approve } = await world();
    canned = (response) => response.writeHead(500).end();
    const withdrawn = await submitted('Withdrawn');
    const live = await approve(await submitted('Live'), { announce: false });
    const proposed = await ok(await call('reporter', 'PUT', `/api/member/articles/${live.id}/revision`, { version: live.version, title: 'Better title', body: 'New body' }));
    await sendDueMessages(test.context, silent);
    // The approved article's submission was dropped unsent: it no longer waited.
    assert.equal(calls.length, 2, 'a submission and a proposed edit, both refused');
    calls = [];
    canned = null;
    // Meanwhile: the Reporter withdraws one submission, an Editor approves the other and accepts the proposed edit.
    await ok(await call('reporter', 'POST', `/api/member/articles/${withdrawn.id}/withdraw`, { version: withdrawn.version }));
    const accepted = await ok(await call('editor', 'POST', `/api/member/articles/${live.id}/revision/accept`, { revisionVersion: proposed.revision!.version }));
    // A deletion request, declined before its message goes out.
    const requested = await ok(await call('reporter', 'POST', `/api/member/articles/${live.id}/request-deletion`, { version: accepted.version, reason: 'Wrong system' }));
    await ok(await call('admin', 'POST', `/api/member/articles/${live.id}/decline-deletion`, { version: requested.version }));
    assert.equal(await sendDueMessages(test.context, silent, {}, later(24 * 60)), 0);
    assert.equal(calls.length, 0);
    assert.deepEqual(outbox(test), [], 'every staff message is dropped, unsent');
  });

  it('records the result when the write wait runs out just as the backup ends, never sending it twice', async () => {
    const { test, submitted } = await world();
    await submitted();
    const lock = test.context.operation;
    const real = lock.withDataWrite.bind(lock);
    let writes = 0;
    lock.withDataWrite = (async <T>(fn: () => T | Promise<T>): Promise<T> => {
      writes += 1;
      // The claim goes through; the result's first write times out as the backup ends: the lock already reads idle.
      if (writes === 2) throw maintenanceError();
      return real(fn);
    }) as typeof lock.withDataWrite;
    assert.equal(await sendDueMessages(test.context, silent), 1);
    assert.equal(writes, 3, 'the result was written on the second try');
    assert.deepEqual(outbox(test).map((row) => [row.status, row.attempts]), [['sent', 1]]);
    assert.equal(await sendDueMessages(test.context, silent, {}, later(24 * 60)), 0);
    assert.equal(calls.length, 1, 'posted once');
  });

  it('ends a run once a backup or restore begins, and leaves the result to a restore that has begun', async () => {
    const { test, submitted } = await world();
    await submitted('First');
    await submitted('Second');
    const lock = test.context.operation;
    canned = (response) => {
      lock.state = 'restore';
      response.writeHead(204).end();
    };
    assert.equal(await sendDueMessages(test.context, silent), 1, 'Discord took the first');
    lock.state = 'idle';
    assert.equal(calls.length, 1, 'the second message waits for a later run');
    assert.deepEqual(outbox(test).map((row) => [row.status, row.attempts]), [['pending', 1], ['pending', 0]]);
  });

  it('retries with backoff, then gives up after the 5th send with a warning that never holds the URL or answer', async () => {
    const { test, submitted } = await world();
    await submitted();
    canned = (response) => response.writeHead(500, { 'content-type': 'application/json' }).end('{"message":"secret detail"}');
    const warnings: { data: Record<string, unknown>; message: string }[] = [];
    const log = { warn: (data: Record<string, unknown>, message: string) => warnings.push({ data, message }) };
    const start = Date.now();
    await sendDueMessages(test.context, log);
    let [row] = outbox(test);
    assert.deepEqual([row.status, row.attempts, row.last_error], ['pending', 1, 'http_500']);
    const wait = Date.parse(row.next_attempt_at) - start;
    assert.ok(wait >= 59_000 && wait <= 62_000, String(wait));
    await sendDueMessages(test.context, log);
    assert.equal(calls.length, 1, 'not due yet');
    for (let attempt = 2; attempt <= DISCORD_MAX_ATTEMPTS; attempt += 1) await sendDueMessages(test.context, log, {}, later(24 * 60));
    [row] = outbox(test);
    assert.deepEqual([row.status, row.attempts], ['failed', DISCORD_MAX_ATTEMPTS]);
    assert.equal(calls.length, DISCORD_MAX_ATTEMPTS);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].data.source, 'discord');
    const text = JSON.stringify(warnings);
    assert.equal(text.includes('token') || text.includes('secret detail') || text.includes('127.0.0.1'), false);
    assert.deepEqual([1, 2, 3, 4, 10].map(backoffSeconds), [60, 120, 240, 480, 3600]);
    await sendDueMessages(test.context, log, {}, later(24 * 60));
    assert.equal(calls.length, DISCORD_MAX_ATTEMPTS, 'nothing more is tried');
    const status = (await test.app.inject({ method: 'GET', url: '/api/admin/discord', headers: { cookie: await setupCookie(test) } })).json();
    assert.deepEqual(status.failed.map((entry: { webhook: string; event: string; articleTitle: string; error: string; attempts: number }) =>
      [entry.webhook, entry.event, entry.articleTitle, entry.error, entry.attempts]),
      [['staff', 'submitted', 'Crash landing on Eissentam', 'http_500', DISCORD_MAX_ATTEMPTS]]);
    assert.deepEqual(status.webhooks[1].counts, { pending: 0, sent: 0, failed: 1 });
  });

  it('honours retry_after on 429, else Retry-After, and stops the webhook\'s run', async () => {
    const { test, submitted } = await world();
    await submitted();
    await submitted('Second');
    canned = (response) => response.writeHead(429, { 'content-type': 'application/json' }).end('{"message":"You are being rate limited.","retry_after":42.5}');
    const start = Date.now();
    await sendDueMessages(test.context, silent);
    assert.equal(calls.length, 1);
    const rows = outbox(test);
    assert.equal(rows[0].last_error, 'rate_limited');
    const wait = Date.parse(rows[0].next_attempt_at) - start;
    assert.ok(wait >= 42_000 && wait <= 45_000, String(wait));
    assert.equal(rows[1].attempts, 0);

    canned = (response) => response.writeHead(429, { 'retry-after': '7' }).end('not json');
    assert.deepEqual(await new DiscordClient(base + STAFF_PATH, 5).send({}), { ok: false, reason: 'rate_limited', retryAfterSeconds: 7 });
    canned = (response) => response.writeHead(429).end();
    assert.deepEqual(await new DiscordClient(base + STAFF_PATH, 5).send({}), { ok: false, reason: 'rate_limited', retryAfterSeconds: 60 });
  });

  it('maps timeouts, redirects, large answers and unreachable hosts to reason codes, following no redirect', async () => {
    const client = (timeout = 5, url = base + ANNOUNCE_PATH) => new DiscordClient(url, timeout);
    canned = (response) => { setTimeout(() => response.writeHead(204).end(), 1500); };
    assert.deepEqual(await client(1).send({}), { ok: false, reason: 'timeout' });
    canned = (response) => response.writeHead(302, { location: `${base}/elsewhere` }).end();
    calls = [];
    assert.deepEqual(await client().send({}), { ok: false, reason: 'network' });
    assert.equal(calls.length, 1, 'the redirect is not followed');
    canned = (response) => response.writeHead(200, { 'content-type': 'application/json' }).end('x'.repeat(70 * 1024));
    assert.deepEqual(await client().send({}), { ok: false, reason: 'network' });
    assert.deepEqual(await client(5, 'http://127.0.0.1:1/api/webhooks/1/x').send({}), { ok: false, reason: 'network' });
    canned = (response) => response.writeHead(404).end();
    assert.deepEqual(await client().send({}), { ok: false, reason: 'http_404' });
    canned = null;
    assert.deepEqual(await client().send({}), { ok: true });
  });
});

async function setupCookie(test: TestServer): Promise<string> {
  const response = await test.app.inject({ method: 'POST', url: '/api/admin/login', headers: CSRF, payload: { username: 'admin', password: 'correct horse battery staple' } });
  return String(response.headers['set-cookie']).split(';')[0];
}

describe('the test message (DSC-5, DSC-6)', () => {
  it('needs the Admin, the CSRF header and an available webhook', async () => {
    const { test, call } = await world({ config: `${PUBLIC_URL}discord:\n  staff:\n    enabled: true\n` });
    assert.equal((await test.app.inject({ method: 'POST', url: '/api/admin/discord/test', headers: CSRF, payload: { webhook: 'staff' } })).statusCode, 401);
    const cookie = await setupCookie(test);
    assert.equal((await test.app.inject({ method: 'POST', url: '/api/admin/discord/test', headers: { cookie }, payload: { webhook: 'staff' } })).statusCode, 403);
    assert.equal((await call('admin', 'POST', '/api/admin/discord/test', { webhook: 'other' })).statusCode, 400);
    const off = await call('admin', 'POST', '/api/admin/discord/test', { webhook: 'announce' });
    assert.equal(off.statusCode, 409);
    assert.equal(off.json().error, 'discord_unavailable');
    assert.equal(calls.length, 0);
  });

  it('sends one message now and reports the result, audited without the URL', async () => {
    const { test, call } = await world();
    const sent = await call('admin', 'POST', '/api/admin/discord/test', { webhook: 'announce' });
    assert.equal(sent.statusCode, 200, sent.body);
    assert.deepEqual(sent.json(), { sent: true, error: null });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, ANNOUNCE_PATH);
    assert.deepEqual((calls[0].body as { allowed_mentions: unknown }).allowed_mentions, { parse: [] });
    canned = (response) => response.writeHead(404).end();
    assert.deepEqual((await call('admin', 'POST', '/api/admin/discord/test', { webhook: 'staff' })).json(), { sent: false, error: 'http_404' });
    const audit = auditDump(test);
    assert.match(audit, /discord\/test/);
    assert.match(audit, /http_404/);
    assert.equal(audit.includes('token') || audit.includes('127.0.0.1:'), false);
    assert.deepEqual(outbox(test), [], 'test messages are not queued');
  });
});

describe('a restore (DSC-4)', () => {
  it('marks pending messages failed with restored, so a backup never sends old news', async () => {
    const { test, call, submitted } = await world();
    await submitted();
    const backup = await call('admin', 'GET', '/api/admin/backup');
    assert.equal(backup.statusCode, 200);
    const form = multipart({ action: 'restore' }, [{ name: 'backup', fileName: 'backup.zip', contentType: 'application/zip', data: backup.rawPayload }]);
    const cookie = await setupCookie(test);
    const restored = await test.app.inject({ method: 'POST', url: '/api/admin/restore', payload: form.payload, headers: { ...form.headers, ...CSRF, cookie } });
    assert.equal(restored.statusCode, 200, restored.body);
    assert.deepEqual(outbox(test).map((row) => [row.status, row.last_error]), [['failed', 'restored']]);
    assert.equal(await sendDueMessages(test.context, silent), 0);
    assert.equal(calls.length, 0);
  });
});
