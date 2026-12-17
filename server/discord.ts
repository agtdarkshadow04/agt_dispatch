/**
 * Discord (#11, docs/PLAN.md §7, spec §10.9 DSC-1..DSC-7), ported from the HTF Operations Log. Two webhooks, both off
 * by default: `announce` posts a level-0 article an Editor chose to announce when it first goes live, and `staff`
 * tells Editors that something waits for them, without its title, text or author (DSC-3). A message is queued in the
 * `discord_outbox` row of the event's own transaction and sent later by the sender job, outside any data write, through
 * `DiscordClient`. The webhook URLs are secrets: never logged, stored, backed up or returned.
 */
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { agtDate } from '../src/lib/articles';
import type { Article } from '../src/lib/articles';
import type { DiscordWebhookStatus } from '../src/lib/api';
import type { AppContext } from './context';
import { setting } from './context';
import type { Db } from './db';
import { setAudit } from './audit';
import { HttpError } from './http';
import { SECURITY, errorResponses } from './openapi';
import * as repo from './repository';
import { DiscordStatusSchema, DiscordTestBodySchema, DiscordTestResultSchema } from './schemas';
import type { ArticleRecord, DiscordEvent, DiscordWebhook } from './repository';

export const DISCORD_WEBHOOKS = ['announce', 'staff'] as const satisfies readonly DiscordWebhook[];

/** The secret of each webhook (DSC-1). */
export const DISCORD_WEBHOOK_VARIABLES: Record<DiscordWebhook, string> = {
  announce: 'AGT_DISPATCH_DISCORD_ANNOUNCE_WEBHOOK_URL',
  staff: 'AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL',
};

/** The dashboard switch of each webhook (DSC-1). */
const SWITCHES = { announce: 'discord.announce.enabled', staff: 'discord.staff.enabled' } as const;

/** The most of Discord's answer that is read (DSC-2). */
export const DISCORD_MAX_RESPONSE_BYTES = 64 * 1024;
/** Sends of one message in all, the first included (DSC-4). */
export const DISCORD_MAX_ATTEMPTS = 5;
/** How often the sender looks for due messages: at least once a minute (DSC-4). */
export const DISCORD_SEND_INTERVAL_MS = 30_000;
/** Messages sent per webhook and run, so a backlog never floods a channel at once. */
const BATCH = 5;

export const DISCORD_SENDER_JOB = { name: 'discordSender', writesData: false } as const;

const WEBHOOK_PATH = /^\/api\/webhooks\/\d{1,30}\/[A-Za-z0-9_-]{1,200}$/;
const DISCORD_HOSTS = new Set(['discord.com', 'discordapp.com']);

/** True for `localhost`, `127.0.0.0/8` and `::1`. */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * The webhook URL the app accepts (DSC-1): `https://discord.com/api/webhooks/<id>/<token>` or the same on
 * `discordapp.com`, with no credentials, port, query or fragment; `http://` only to a loopback host, for the tests.
 */
export function checkDiscordWebhookUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const discord = url.protocol === 'https:' && DISCORD_HOSTS.has(url.hostname.toLowerCase()) && url.port === '';
  const loopback = url.protocol === 'http:' && isLoopbackHost(url.hostname);
  return (discord || loopback) && !url.username && !url.password && !url.search && !url.hash
    && !value.includes('?') && !value.includes('#') && WEBHOOK_PATH.test(url.pathname);
}

/**
 * The webhook URLs from the environment (`server/index.ts`). An empty value means "not set"; any other value that is
 * not a webhook URL refuses startup with one line naming the variable, never its value (SRV-8).
 */
export function readDiscordWebhooks(env: Record<string, string | undefined>): Record<DiscordWebhook, string | null> {
  const read = (webhook: DiscordWebhook): string | null => {
    const value = env[DISCORD_WEBHOOK_VARIABLES[webhook]]?.trim() || null;
    if (value !== null && !checkDiscordWebhookUrl(value)) {
      throw new Error(`${DISCORD_WEBHOOK_VARIABLES[webhook]} is not a Discord webhook URL (https://discord.com/api/webhooks/<id>/<token>).`);
    }
    return value;
  };
  return { announce: read('announce'), staff: read('staff') };
}

/** A webhook is available while its switch is on and its URL and `site.publicUrl` are set (DSC-1). */
export function discordStatus(context: AppContext, webhook: DiscordWebhook): DiscordWebhookStatus {
  const missing: DiscordWebhookStatus['missing'] = [];
  if (!context.discordWebhooks[webhook]) missing.push('webhookUrl');
  if (!context.config.publicUrl) missing.push('publicUrl');
  const enabled = setting(context, SWITCHES[webhook]);
  return { name: webhook, enabled, available: enabled && missing.length === 0, missing };
}

/** Where the operator sets a missing item. */
export const discordMissingName = (webhook: DiscordWebhook, missing: DiscordWebhookStatus['missing'][number]): string =>
  (missing === 'webhookUrl' ? DISCORD_WEBHOOK_VARIABLES[webhook] : 'site.publicUrl');

// ------------------------------------------------------------------ messages (DSC-3)

const cut = (text: string, max: number) => {
  const characters = [...text];
  return characters.length <= max ? text : `${characters.slice(0, max - 1).join('')}…`;
};

/**
 * Discord Markdown made literal: a backslash before every character it could read as formatting, and before the dot
 * of a leading `1.` (an ordered list), so text members typed never adds bold, links, headings, mentions or lists.
 */
export const escapeDiscordMarkdown = (text: string): string => text
  .replace(/[\\*_~`|>[\]()#<:@-]/g, (character) => `\\${character}`)
  .replace(/^(\s*\d+)\./gm, '$1\\.');

/** A link target Discord Markdown reads whole: parentheses percent-encoded. */
const markdownLinkTarget = (url: string): string => url.replace(/\(/g, '%28').replace(/\)/g, '%29');

/** Escaped text cut to at most `max` characters, never inside an escape sequence; a cut text ends with `…`. */
export const cutEscaped = (escaped: string, max: number): string => {
  const units = escaped.match(/\\[\s\S]|[\s\S]/gu) ?? [];
  if (units.reduce((length, unit) => length + [...unit].length, 0) <= max) return escaped;
  let length = 0;
  let text = '';
  for (const unit of units) {
    const size = [...unit].length;
    if (length + size > max - 1) break;
    text += unit;
    length += size;
  }
  return `${text}…`;
};

/** The link under an announcement. Messages are in English, like the article content they quote. */
export const READ_ARTICLE = 'Read the article';

/** An absolute image URL on `site.publicUrl` for an upload, an `https:` URL as it is, or null for anything else. */
export function absoluteImageUrl(url: string, publicUrl: string): string | null {
  if (/^\/uploads\/[A-Za-z0-9-]+\.[a-z]+$/.test(url)) return `${publicUrl}${url}`;
  return /^https:\/\//i.test(url) ? url : null;
}

/** An article's page on `site.publicUrl`. */
const articleLink = (publicUrl: string, id: string) => `${publicUrl}/?article=${encodeURIComponent(id)}`;

/**
 * The announcement of a level-0 article (plan §7): one embed with its title, summary, cover image, AGT and Earth date
 * and a link, and no mentions, ever (`allowed_mentions`). Only fields a visitor reads (DSC-3).
 */
export function announcementPayload(article: Article, publicUrl: string, siteTitle: string): Record<string, unknown> {
  const url = articleLink(publicUrl, article.id);
  const link = `\n\n[${READ_ARTICLE}](${markdownLinkTarget(url)})`;
  const image = article.cover ? absoluteImageUrl(article.cover.url, publicUrl) : null;
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: cutEscaped(escapeDiscordMarkdown(article.title), 256),
      url,
      // Discord refuses a description over 4096 characters: the summary gives way, the link stays whole.
      description: `${cutEscaped(escapeDiscordMarkdown(article.summary), Math.max(1, 4096 - [...link].length))}${link}`,
      fields: [
        { name: 'Earth date', value: article.releaseDate, inline: true },
        { name: 'AGT date', value: agtDate(article.releaseDate), inline: true },
        { name: 'Category', value: cutEscaped(escapeDiscordMarkdown(article.category.name), 1024), inline: true },
      ],
      ...(image ? { image: { url: image } } : {}),
      footer: { text: cut(siteTitle, 2048) },
    }],
  };
}

const STAFF_EVENTS: Record<Exclude<DiscordEvent, 'published'>, { text: string; page: string }> = {
  submitted: { text: 'A level-{level} article in {category} is waiting for review.', page: 'review' },
  revision: { text: 'A proposed edit of a level-{level} article in {category} is waiting for review.', page: 'review' },
  deletion_request: { text: 'A deletion request for a level-{level} article in {category} is waiting.', page: 'deletions' },
};

/**
 * A staff notification (plan §7): what kind of item, its level and category, and a link to the queue; never the
 * title, summary, body or author, which visitors may not read before approval (DSC-3).
 */
export function staffPayload(record: Pick<ArticleRecord, 'securityLevel' | 'suggestedLevel' | 'category'>, event: Exclude<DiscordEvent, 'published'>, publicUrl: string, siteTitle: string): Record<string, unknown> {
  const { text, page } = STAFF_EVENTS[event];
  const level = record.securityLevel ?? record.suggestedLevel;
  const sentence = text.replace('{level}', String(level)).replace('{category}', cutEscaped(escapeDiscordMarkdown(record.category.name), 100));
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: cut(siteTitle, 256),
      description: `${sentence}\n\n[Open the queue](${markdownLinkTarget(`${publicUrl}/?page=${page}`)})`,
    }],
  };
}

/** The test message of the Discord tab (DSC-5). */
export function testPayload(webhook: DiscordWebhook, publicUrl: string, siteTitle: string): Record<string, unknown> {
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: cut(`${siteTitle}: test message`, 256),
      url: publicUrl,
      description: webhook === 'announce' ? 'Discord announcements of new articles work.' : 'Discord notifications to Editors work.',
    }],
  };
}

// ------------------------------------------------------------------ the client (DSC-2)

/** What a send did: `ok`, or a reason code (never a response body or the URL), with Discord's wait on `429`. */
export type SendResult = { ok: true } | { ok: false; reason: string; retryAfterSeconds?: number };

class TooLarge extends Error {}

async function readText(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > DISCORD_MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new TooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Discord's wait on `429`, in seconds (1–3600): `retry_after` in the body, else `Retry-After`, else 60 (DSC-4). */
function retryAfter(text: string, header: string | null): number {
  let seconds = Number.NaN;
  try {
    const body = JSON.parse(text) as { retry_after?: unknown };
    if (typeof body.retry_after === 'number') seconds = body.retry_after;
  } catch { /* not JSON */ }
  if (!Number.isFinite(seconds) && header && /^\d+(\.\d+)?$/.test(header.trim())) seconds = Number(header.trim());
  if (!Number.isFinite(seconds)) seconds = 60;
  return Math.min(3600, Math.max(1, Math.ceil(seconds)));
}

const isTimeout = (error: unknown) => error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

/** Posts to one webhook (DSC-2): no redirects, a timeout, a 64 KiB answer limit, no retries (the sender retries). */
export class DiscordClient {
  constructor(
    private readonly webhookUrl: string,
    private readonly timeoutSeconds: number,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(payload: Record<string, unknown>): Promise<SendResult> {
    if (!checkDiscordWebhookUrl(this.webhookUrl)) return { ok: false, reason: 'network' };
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(this.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(this.timeoutSeconds * 1000),
      });
      text = await readText(response);
    } catch (error) {
      if (isTimeout(error)) return { ok: false, reason: 'timeout' };
      // A redirect, a refused connection or an answer over the limit (TooLarge): none of them is Discord's message.
      return { ok: false, reason: 'network' };
    }
    if (response.status >= 200 && response.status < 300) return { ok: true };
    if (response.status === 429) return { ok: false, reason: 'rate_limited', retryAfterSeconds: retryAfter(text, response.headers.get('retry-after')) };
    return { ok: false, reason: `http_${response.status}` };
  }
}

/** Seconds before the next send after `attempts` failed ones: 1, 2, 4, 8 minutes … at most an hour (DSC-4). */
export const backoffSeconds = (attempts: number): number => Math.min(3600, 60 * 2 ** Math.max(0, attempts - 1));

// ------------------------------------------------------------------ the outbox (DSC-4)

/**
 * Queues the announcement of an article that has just gone live for the first time, in that write's transaction:
 * only while the webhook is available, only at level 0 with **Announce on Discord** ticked, and only once per article.
 */
export function queueAnnouncement(context: AppContext, db: Db, article: Pick<ArticleRecord, 'id' | 'announce' | 'securityLevel'>): boolean {
  if (!article.announce || article.securityLevel !== 0 || !discordStatus(context, 'announce').available) return false;
  return repo.insertOutbox(db, { webhook: 'announce', event: 'published', articleId: article.id });
}

/** Queues a staff notification in the event's transaction, while the staff webhook is available. */
export function queueStaffMessage(context: AppContext, db: Db, articleId: string, event: Exclude<DiscordEvent, 'published'>): boolean {
  if (!discordStatus(context, 'staff').available) return false;
  return repo.insertOutbox(db, { webhook: 'staff', event, articleId });
}

export interface SenderLog {
  warn(details: Record<string, unknown>, message: string): void;
}

/**
 * The message of an outbox row as it may be sent now, or null when it may no longer be (the check before sending,
 * DSC-4): an announcement's article must still be published, not deleted, at level 0 and marked to announce; a staff
 * message's item must still be waiting: the article still submitted, the proposed edit still submitted, the deletion
 * request still open.
 */
export function messageFor(db: Db, row: repo.OutboxRow, publicUrl: string, siteTitle: string): Record<string, unknown> | null {
  const record = repo.getArticleRecord(db, row.articleId);
  if (!record || record.deletedAt !== null) return null;
  switch (row.event) {
    case 'published': {
      const article = record.announce ? repo.readableArticle(db, row.articleId, 0) : null;
      return article ? announcementPayload(article, publicUrl, siteTitle) : null;
    }
    case 'submitted':
      if (record.status !== 'submitted') return null;
      break;
    case 'revision':
      if (repo.getOpenRevision(db, row.articleId)?.status !== 'submitted') return null;
      break;
    case 'deletion_request':
      if (repo.latestDeletionRequest(db, row.articleId)?.status !== 'open') return null;
      break;
  }
  return staffPayload(record, row.event, publicUrl, siteTitle);
}

export type DiscordClients = Partial<Record<DiscordWebhook, DiscordClient>>;

const secondsFromNow = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

/**
 * Records a send's result once Discord has answered. A backup longer than the write wait makes `withDataWrite()`
 * give up; the result is then recorded once the backup is over rather than dropped, so an accepted message is
 * never sent again.
 */
async function recordResult(lock: AppContext['operation'], write: () => void): Promise<void> {
  for (;;) {
    try {
      await lock.withDataWrite(write);
      return;
    } catch (error) {
      // A restore that has begun gives up every pending message itself.
      if (lock.maintenance) return;
      // The write wait ran out during a backup (the backup may have ended since): try again.
      if (!(error instanceof HttpError && error.code === 'maintenance')) throw error;
    }
  }
}

/**
 * Sends the due messages of every available webhook, a few at a time. Discord is called outside any data write; each
 * result is recorded in its own short one (BAK-8). Returns how many were sent.
 */
export async function sendDueMessages(context: AppContext, log: SenderLog, clients: DiscordClients = {}, at = new Date()): Promise<number> {
  const publicUrl = context.config.publicUrl;
  const lock = context.operation;
  let sent = 0;
  for (const webhook of DISCORD_WEBHOOKS) {
    const url = context.discordWebhooks[webhook];
    if (!discordStatus(context, webhook).available || !url || !publicUrl) {
      // Turned off, or without its URL or site.publicUrl: what was waiting is given up, so turning it on again
      // weeks later never posts old news.
      if (repo.hasPendingOutbox(context.db, webhook)) {
        await lock.withDataWrite(() => repo.failWebhookOutbox(context.db, webhook, 'unavailable'));
      }
      continue;
    }
    const client = clients[webhook] ?? new DiscordClient(url, context.config.discord.timeoutSeconds);
    for (const row of repo.dueOutbox(context.db, webhook, at.toISOString(), BATCH)) {
      // A backup or restore has begun: the run ends here, so a restore waits for at most the one send in flight.
      if (lock.state !== 'idle') return sent;
      const payload = messageFor(context.db, row, publicUrl, setting(context, 'site.title'));
      if (!payload) {
        await lock.withDataWrite(() => repo.deleteOutbox(context.db, row.id));
        continue;
      }
      const attempts = row.attempts + 1;
      // Claimed first, in its own short write: if the result below were lost, the message waits out its backoff
      // instead of being posted again by the next run (DSC-4).
      await lock.withDataWrite(() => repo.claimOutbox(context.db, row.id, secondsFromNow(backoffSeconds(attempts))));
      const result = await client.send(payload);
      await recordResult(lock, () => {
        if (result.ok) {
          repo.recordOutboxAttempt(context.db, row.id, { status: 'sent', error: '' });
          return;
        }
        if (attempts >= DISCORD_MAX_ATTEMPTS) {
          repo.recordOutboxAttempt(context.db, row.id, { status: 'failed', error: result.reason });
          log.warn({ source: 'discord', webhook, event: row.event, articleId: row.articleId, error: result.reason, attempts },
            `A Discord message (${webhook}, ${row.event}) failed ${attempts} times (${result.reason}) and was given up.`);
          return;
        }
        repo.recordOutboxAttempt(context.db, row.id, {
          status: 'pending', error: result.reason,
          ...(result.retryAfterSeconds === undefined ? {} : { nextAttemptAt: secondsFromNow(result.retryAfterSeconds) }),
        });
      });
      if (result.ok) sent += 1;
      // Discord asks the app to wait: the rest of this webhook's messages wait for a later run.
      if (!result.ok && result.reason === 'rate_limited') break;
    }
  }
  return sent;
}

/** Sends the Discord tab's test message at once (DSC-5); the caller checks that the webhook is available. */
export function sendTestMessage(context: AppContext, webhook: DiscordWebhook, client?: DiscordClient): Promise<SendResult> {
  const sender = client ?? new DiscordClient(context.discordWebhooks[webhook]!, context.config.discord.timeoutSeconds);
  return sender.send(testPayload(webhook, context.config.publicUrl!, setting(context, 'site.title')));
}

/** Runs the sender every `DISCORD_SEND_INTERVAL_MS` while the app runs; a run is skipped during a restore (BAK-8). */
export function scheduleDiscordSender(app: FastifyInstance, context: AppContext): void {
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  const logger: FastifyBaseLogger = app.log;
  const run = () => {
    if (running) return;
    running = true;
    void context.operation.runJob(DISCORD_SENDER_JOB, () => sendDueMessages(context, logger))
      .catch((error: unknown) => logger.error({ source: 'discord', err: error }, 'The Discord sender failed.'))
      .finally(() => { running = false; });
  };
  app.addHook('onReady', async () => {
    timer = setInterval(run, DISCORD_SEND_INTERVAL_MS);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer);
  });
}

/** How many failed messages the Discord tab lists. */
export const FAILED_SHOWN = 20;

/** `GET /api/admin/discord` and `POST /api/admin/discord/test` (DSC-5), and the sender job. */
export function registerDiscordRoutes(fastify: FastifyInstance, context: AppContext): void {
  const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
  scheduleDiscordSender(fastify, context);

  app.get('/api/admin/discord', {
    config: { writesData: false },
    schema: {
      operationId: 'getDiscordStatus', tags: ['discord'],
      summary: 'Returns each Discord webhook\'s status and message counts, and the latest messages given up (DSC-5).',
      security: SECURITY.adminRead,
      response: { 200: DiscordStatusSchema, ...errorResponses },
    },
  }, async () => {
    const counts = repo.outboxCounts(context.db);
    return {
      webhooks: DISCORD_WEBHOOKS.map((webhook) => ({ ...discordStatus(context, webhook), counts: counts[webhook] })),
      failed: repo.failedOutbox(context.db, FAILED_SHOWN).map((row) => ({
        id: row.id, webhook: row.webhook, event: row.event, articleId: row.articleId, articleTitle: row.articleTitle,
        attempts: row.attempts,
        error: row.lastError, updatedAt: row.updatedAt,
      })),
    };
  });

  const limit = context.config.rateLimits.adminUploads;
  app.post('/api/admin/discord/test', {
    config: { writesData: false, rateLimit: { max: limit.max, timeWindow: limit.windowMinutes * 60_000 } },
    schema: {
      operationId: 'sendDiscordTest', tags: ['discord'],
      summary: 'Sends a test message to one Discord webhook now; 409 discord_unavailable while it is not available (DSC-5).',
      security: SECURITY.adminWrite,
      body: DiscordTestBodySchema,
      response: { 200: DiscordTestResultSchema, ...errorResponses },
    },
  }, async (request) => {
    const { webhook } = request.body;
    setAudit(request, { targetType: 'discord', targetId: webhook });
    if (!discordStatus(context, webhook).available) {
      throw new HttpError(409, 'discord_unavailable', `Discord (${webhook}) is not available: turn it on and set its webhook URL and site.publicUrl.`);
    }
    const result = await sendTestMessage(context, webhook);
    setAudit(request, { details: { sent: result.ok, ...(result.ok ? {} : { error: result.reason }) } });
    return { sent: result.ok, error: result.ok ? null : result.reason };
  });
}
