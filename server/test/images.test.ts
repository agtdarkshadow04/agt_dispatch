import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { MemberRole, SecurityLevel } from '../../src/lib/api';
import { utcToday } from '../../src/lib/articles';
import { asOperationOwner } from '../dataWrite';
import { UNUSED_UPLOAD_MS, detectImage, expireUploads, uploadFile } from '../images';
import { getArticleRecord, getUpload, listCategories } from '../repository';
import { openSafeZip } from '../zip';
import { CSRF, PNG, createMember, createTestServer, makeZip, memberCookie, multipart, setupAdmin } from './helpers';
import type { TestServer } from './helpers';

// Images (#9, docs/PLAN.md §5.2, spec §7.4, SEC-9): uploads checked by their bytes, the image route's readers, the
// uses an article and its open proposed edit make (UPL-2), and the references a writer may add.

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });

const today = utcToday();

/** Smallest headers detection reads, padded: a GIF, a WebP (VP8X), a JPEG (APP0, then SOF0). */
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([2, 0, 3, 0]), Buffer.alloc(20)]);
const WEBP = (() => {
  const data = Buffer.alloc(40);
  data.write('RIFF', 0, 'latin1');
  data.writeUInt32LE(32, 4);
  data.write('WEBPVP8X', 8, 'latin1');
  data.writeUIntLE(4 - 1, 24, 3);
  data.writeUIntLE(5 - 1, 27, 3);
  return data;
})();
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0', 'latin1'), Buffer.alloc(9),
  Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x07, 0x00, 0x06]), Buffer.alloc(20),
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');

interface Fixture {
  test: TestServer;
  category: string;
  cookies: Record<string, string>;
  admin: string;
}

async function fixture(config = ''): Promise<Fixture> {
  const test = await createTestServer({ config });
  servers.push(test);
  const admin = await setupAdmin(test);
  const people: [string, MemberRole, number][] = [
    ['reporter', 'Reporter', 0], ['other', 'Reporter', 5], ['editor', 'Editor', 5], ['low', 'Editor', 0],
    ['chief', 'Chief Editor', 5], ['reader', 'Reader', 5], ['reader0', 'Reader', 0],
  ];
  const cookies: Record<string, string> = {};
  for (const [username, role, level] of people) {
    await createMember(test, { username, displayName: `${role} ${username}`, role, securityLevel: level as SecurityLevel });
    cookies[username] = await memberCookie(test, username);
  }
  return { test, category: listCategories(test.context.db)[0].id, cookies, admin };
}

type Response = Awaited<ReturnType<TestServer['app']['inject']>>;

const call = (f: Fixture, who: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  f.test.app.inject({
    method, url, headers: { ...CSRF, ...(who ? { cookie: who === 'admin' ? f.admin : f.cookies[who] } : {}) },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

function json<T = Record<string, unknown>>(response: Response, status = 200): T {
  assert.equal(response.statusCode, status, response.body);
  return response.json() as T;
}

interface Upload { id: string; url: string; mimeType: string; sizeBytes: number; width: number; height: number }
interface Article { id: string; version: number; status: string; coverUploadId: string | null; cover: { url: string; alt: string } | null; revision: { version: number } | null }

const sendUpload = (f: Fixture, who: string, data: Buffer, fileName = 'map.png', contentType = 'image/png') => {
  const form = multipart({}, [{ name: 'file', fileName, contentType, data }]);
  return f.test.app.inject({
    method: 'POST', url: '/api/member/uploads', payload: form.payload,
    headers: { ...form.headers, ...CSRF, ...(who ? { cookie: f.cookies[who] } : {}) },
  });
};

const upload = async (f: Fixture, who = 'reporter') => json<Upload>(await sendUpload(f, who, PNG), 201);

const image = (f: Fixture, who: string, url: string) => f.test.app.inject({ method: 'GET', url, headers: who ? { cookie: who === 'admin' ? f.admin : f.cookies[who] } : {} });

const draftBody = (f: Fixture, extra: Record<string, unknown> = {}) => ({
  title: 'Crash landing on Eissentam', body: 'The story.', releaseDate: today, categoryId: f.category, ...extra,
});

async function draft(f: Fixture, who: string, extra: Record<string, unknown> = {}): Promise<Article> {
  return json<{ article: Article }>(await call(f, who, 'POST', '/api/member/articles', draftBody(f, extra)), 201).article;
}

async function act(f: Fixture, who: string, article: Article, action: string, extra: Record<string, unknown> = {}): Promise<Article> {
  return json<{ article: Article }>(await call(f, who, 'POST', `/api/member/articles/${article.id}/${action}`, { version: article.version, ...extra })).article;
}

/** A Reporter's article, submitted and approved by an Editor at `level`. */
async function published(f: Fixture, extra: Record<string, unknown> = {}, level = 0): Promise<Article> {
  const submitted = await act(f, 'reporter', await draft(f, 'reporter', extra), 'submit');
  return act(f, 'editor', submitted, 'approve', { securityLevel: level, releaseDate: today, categoryId: f.category, civilizationId: null, announce: false });
}

const unusedSince = (f: Fixture, id: string) => getUpload(f.test.context.db, id)!.unusedSince;

describe('detectImage (SEC-9)', () => {
  it('reads PNG, GIF, WebP and JPEG by their bytes, and nothing else', () => {
    assert.deepEqual(detectImage(PNG), { mimeType: 'image/png', extension: 'png', width: 1, height: 1 });
    assert.deepEqual(detectImage(GIF), { mimeType: 'image/gif', extension: 'gif', width: 2, height: 3 });
    assert.deepEqual(detectImage(WEBP), { mimeType: 'image/webp', extension: 'webp', width: 4, height: 5 });
    assert.deepEqual(detectImage(JPEG), { mimeType: 'image/jpeg', extension: 'jpg', width: 6, height: 7 });
    for (const data of [SVG, Buffer.from('%PDF-1.7'), Buffer.from('<html></html>'), Buffer.alloc(0), PNG.subarray(0, 20)]) {
      assert.equal(detectImage(data), null);
    }
  });
});

describe('POST /api/member/uploads (SEC-9, UPL-1)', () => {
  it('stores a Reporter\'s image under a server name, unused until an article uses it, and audits it without its bytes', async () => {
    const f = await fixture();
    const stored = await upload(f);
    assert.match(stored.url, new RegExp(`^/uploads/${stored.id}\\.png$`));
    assert.deepEqual({ ...stored, id: '', url: '' }, { id: '', url: '', mimeType: 'image/png', sizeBytes: PNG.length, width: 1, height: 1 });
    const row = getUpload(f.test.context.db, stored.id)!;
    assert.equal(row.uploaderType, 'member');
    assert.equal(row.unusedSince, row.createdAt);
    assert.equal(row.sha256.length, 64);
    assert.ok(existsSync(uploadFile(f.test.context, row)));
    for (const [data, name, type] of [[GIF, 'a.gif', 'image/gif'], [WEBP, 'a.webp', 'image/webp'], [JPEG, 'a.jpeg', 'image/jpeg']] as const) {
      assert.equal((await sendUpload(f, 'reporter', data, name, type)).statusCode, 201, name);
    }
    const entry = f.test.context.logs.listAudit({}, 200).items.find((item) => item.targetId === stored.id);
    assert.ok(entry);
    assert.deepEqual(entry.details, { mimeType: 'image/png', sizeBytes: PNG.length, useCount: 0 });
  });

  it('refuses SVG, other files, and a declared type or name the bytes do not match (415 image_rejected)', async () => {
    const f = await fixture();
    for (const [data, name, type] of [
      [SVG, 'a.svg', 'image/svg+xml'], [SVG, 'a.png', 'image/png'], [Buffer.from('%PDF-1.7'), 'a.pdf', 'application/pdf'],
      [PNG, 'a.png', 'image/gif'], [PNG, 'a.gif', 'image/png'], [Buffer.alloc(0), 'a.png', 'image/png'],
    ] as const) {
      const response = await sendUpload(f, 'reporter', data, name, type);
      assert.equal(response.statusCode, 415, name);
      assert.equal(response.json().error, 'image_rejected');
    }
    assert.equal((await sendUpload(f, 'reporter', PNG, 'photo', 'application/octet-stream')).statusCode, 201);
  });

  it('takes Reporters and above only, with the CSRF header, within uploads.maxImageBytes', async () => {
    const f = await fixture('uploads:\n  maxImageBytes: 1024\n');
    assert.equal((await sendUpload(f, 'reader', PNG)).statusCode, 403);
    assert.equal((await sendUpload(f, '', PNG)).statusCode, 401);
    const form = multipart({}, [{ name: 'file', fileName: 'a.png', contentType: 'image/png', data: PNG }]);
    const noCsrf = await f.test.app.inject({ method: 'POST', url: '/api/member/uploads', payload: form.payload, headers: { ...form.headers, cookie: f.cookies.reporter } });
    assert.equal(noCsrf.statusCode, 403);
    const big = await sendUpload(f, 'reporter', Buffer.concat([PNG, Buffer.alloc(2048)]));
    assert.equal(big.statusCode, 413);
    assert.equal(big.json().error, 'file_too_large');
    assert.equal((await sendUpload(f, 'editor', PNG)).statusCode, 201);
  });
});

describe('GET /uploads/{name} (SEC-9)', () => {
  it('shows an unused upload to its uploader only; everyone else, the Admin cookie included, gets 404', async () => {
    const f = await fixture();
    const stored = await upload(f);
    const own = await image(f, 'reporter', stored.url);
    assert.equal(own.statusCode, 200);
    assert.equal(own.headers['content-type'], 'image/png');
    assert.equal(own.headers['content-disposition'], `inline; filename="${stored.id}.png"`);
    assert.equal(own.headers['x-content-type-options'], 'nosniff');
    assert.equal(own.headers['cache-control'], 'private, no-store');
    assert.deepEqual(own.rawPayload, PNG);
    for (const who of ['', 'other', 'editor', 'chief', 'admin']) assert.equal((await image(f, who, stored.url)).statusCode, 404, who || 'visitor');
    for (const url of [`/uploads/${stored.id}.gif`, `/uploads/${stored.id.toUpperCase()}.png`, '/uploads/nope.png', `/uploads/${crypto.randomUUID()}.png`]) {
      assert.equal((await image(f, 'reporter', url)).statusCode, 404, url);
    }
  });

  it('follows the article that uses it: its author on a draft, Editors once submitted, readers at its level once published', async () => {
    const f = await fixture();
    const stored = await upload(f);
    const article = await draft(f, 'reporter', { body: `![Map](${stored.url})` });
    assert.equal(unusedSince(f, stored.id), null);
    assert.equal((await image(f, 'editor', stored.url)).statusCode, 404, 'a draft is its author\'s only');
    const submitted = await act(f, 'reporter', article, 'submit');
    assert.equal((await image(f, 'editor', stored.url)).statusCode, 200);
    assert.equal((await image(f, '', stored.url)).statusCode, 404);
    const approved = await act(f, 'editor', submitted, 'approve', { securityLevel: 2, releaseDate: today, categoryId: f.category, civilizationId: null, announce: false });
    assert.equal(approved.status, 'published');
    assert.equal((await image(f, 'reader', stored.url)).statusCode, 200, 'a level-5 reader');
    assert.equal((await image(f, 'reader', stored.url)).headers['cache-control'], 'private, no-store');
    assert.equal((await image(f, 'low', stored.url)).statusCode, 404, 'above an Editor\'s level');
    for (const who of ['', 'reader0']) assert.equal((await image(f, who, stored.url)).statusCode, 404, who || 'visitor');
    assert.equal((await image(f, 'reporter', stored.url)).statusCode, 200, 'its uploader, though the article is above their level');
    const deleted = await act(f, 'chief', approved, 'delete');
    assert.equal((await image(f, 'reader', stored.url)).statusCode, 404, 'deleted: Chief Editors only');
    assert.equal((await image(f, 'chief', stored.url)).statusCode, 200);
    await act(f, 'chief', deleted, 'restore');
    const level0 = await published(f, { body: `Again: ![Map](${stored.url})` });
    assert.equal(level0.status, 'published');
    const visitor = await image(f, '', stored.url);
    assert.equal(visitor.statusCode, 200);
    assert.equal(visitor.headers['cache-control'], 'public, max-age=300');
  });
});

describe('uses (UPL-2) and references (SEC-9)', () => {
  it('records the body\'s images and the cover in the write, and marks an upload unused when nothing uses it', async () => {
    const f = await fixture();
    const [a, b] = [await upload(f), await upload(f)];
    const article = await draft(f, 'reporter', { body: `![A](${a.url})`, coverUploadId: b.id, coverAlt: 'A ship' });
    assert.equal(article.coverUploadId, b.id);
    assert.deepEqual(article.cover, { url: b.url, alt: 'A ship' });
    assert.equal(unusedSince(f, a.id), null);
    assert.equal(unusedSince(f, b.id), null);
    const edited = json<{ article: Article }>(await call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}`,
      { ...draftBody(f, { body: 'No image now.', coverUploadId: b.id, coverAlt: 'A ship' }), version: article.version })).article;
    assert.ok(unusedSince(f, a.id));
    assert.equal(unusedSince(f, b.id), null);
    const response = await f.test.app.inject({ method: 'DELETE', url: `/api/member/articles/${edited.id}?version=${edited.version}`, headers: { ...CSRF, cookie: f.cookies.reporter } });
    assert.equal(response.statusCode, 204, response.body);
    assert.ok(unusedSince(f, b.id), 'a discarded draft uses nothing');
  });

  it('refuses another member\'s upload, an unknown one, and lets an Editor keep a Reporter\'s image in an edit', async () => {
    const f = await fixture();
    const others = await upload(f, 'other');
    const own = await upload(f);
    const fields = (response: Response) => json<{ fields: { field: string; code: string }[] }>(response, 400).fields.map((item) => `${item.field}:${item.code}`);
    assert.deepEqual(fields(await call(f, 'reporter', 'POST', '/api/member/articles', draftBody(f, { body: `![x](${others.url})` }))), ['body:not_allowed']);
    assert.deepEqual(fields(await call(f, 'reporter', 'POST', '/api/member/articles', draftBody(f, { coverUploadId: others.id, coverAlt: 'x' }))), ['coverUploadId:not_allowed']);
    assert.deepEqual(fields(await call(f, 'reporter', 'POST', '/api/member/articles', draftBody(f, { body: `![x](/uploads/${crypto.randomUUID()}.png)` }))), ['body:not_allowed']);
    assert.equal(unusedSince(f, others.id) !== null, true, 'a refused write records nothing');

    const article = await published(f, { body: `![Own](${own.url})`, coverUploadId: own.id, coverAlt: 'Own' });
    const editorUpload = await upload(f, 'editor');
    const edit = (extra: Record<string, unknown>) => call(f, 'editor', 'PUT', `/api/member/articles/${article.id}`,
      { ...draftBody(f, { coverUploadId: own.id, coverAlt: 'Own', ...extra }), version: article.version });
    assert.deepEqual(fields(await edit({ body: `![Own](${own.url}) ![x](${others.url})` })), ['body:not_allowed']);
    const kept = json<{ article: Article }>(await edit({ body: `![Own](${own.url}) ![Editor's](${editorUpload.url})` })).article;
    assert.equal(kept.coverUploadId, own.id);
    assert.equal(unusedSince(f, editorUpload.id), null);

    const publicArticle = json<{ cover: { url: string; alt: string } | null }>(await call(f, '', 'GET', `/api/articles/${article.id}`));
    assert.deepEqual(publicArticle.cover, { url: own.url, alt: 'Own' });
  });

  it('finds an upload however its address is written: entities, escapes, dot segments, percent-encoding, any host', async () => {
    const f = await fixture();
    const others = await upload(f, 'other');
    const own = await upload(f);
    const fields = (response: Response) => json<{ fields: { field: string; code: string }[] }>(response, 400).fields.map((item) => `${item.field}:${item.code}`);
    const name = others.url.slice('/uploads/'.length);
    const disguised = [
      `[x](/upload&#115;/${name})`,
      `[x](/uploads\\/${name})`,
      `![x](/uploads/./${name})`,
      `![x](/uploads/x/../${name})`,
      `![x](/upload%73/${name})`,
      `![x](/uploads%2f${name})`,
      `![x](/uploads/%2e/${name})`,
      `![x](https://dispatch.example/uploads/./${name})`,
      `![x](//dispatch.example/uploads/${name.toUpperCase()})`,
      `![x][ref]\n\n[ref]: /uploads/./${name}`,
      `<https://dispatch.example/uploads/./${name}>`,
    ];
    for (const body of disguised) {
      assert.deepEqual(fields(await call(f, 'reporter', 'POST', '/api/member/articles', draftBody(f, { body }))), ['body:not_allowed'], body);
    }
    assert.deepEqual(fields(await call(f, 'reporter', 'POST', '/api/member/articles',
      draftBody(f, { coverUrl: `https://dispatch.example/uploads/./${name}`, coverAlt: 'x' }))), ['coverUrl:not_allowed']);
    assert.notEqual(unusedSince(f, others.id), null, 'a refused write records nothing');

    // The writer's own upload, written the same ways, is allowed and recorded as a use.
    const ownName = own.url.slice('/uploads/'.length);
    await draft(f, 'reporter', { body: `[x](/upload&#115;/${ownName})` });
    assert.equal(unusedSince(f, own.id), null);
    const coverOnly = await upload(f);
    await draft(f, 'reporter', { coverUrl: `https://dispatch.example/uploads/./${coverOnly.url.slice('/uploads/'.length)}`, coverAlt: 'x' });
    assert.equal(unusedSince(f, coverOnly.id), null);
  });

  it('counts an open proposed edit\'s images until it is decided, and only its own uploader\'s', async () => {
    const f = await fixture();
    const own = await upload(f);
    const others = await upload(f, 'other');
    const article = await published(f, { body: 'Text.' });
    const propose = (body: string, revisionVersion?: number) => call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}/revision`,
      { version: article.version, ...(revisionVersion ? { revisionVersion } : {}), title: 'Crash landing on Eissentam', summary: '', body, location: '' });
    assert.equal((await propose(`![x](${others.url})`)).statusCode, 400);
    const proposed = json<{ article: Article }>(await propose(`Text. ![New](${own.url})`)).article;
    assert.equal(unusedSince(f, own.id), null);
    assert.equal((await image(f, '', own.url)).statusCode, 404, 'not public before it is accepted');
    assert.equal((await image(f, 'editor', own.url)).statusCode, 200, 'Editors review it');
    assert.equal((await image(f, 'reader', own.url)).statusCode, 404, 'readers see only the published text');
    const accepted = json<{ article: Article }>(await call(f, 'editor', 'POST', `/api/member/articles/${article.id}/revision/accept`,
      { revisionVersion: proposed.revision!.version })).article;
    assert.equal(accepted.revision, null);
    assert.equal(unusedSince(f, own.id), null, 'the article uses it now');
    assert.equal((await image(f, '', own.url)).statusCode, 200);

    const second = await upload(f);
    const again = json<{ article: Article }>(await call(f, 'reporter', 'PUT', `/api/member/articles/${article.id}/revision`,
      { version: accepted.version, title: 'Crash landing on Eissentam', summary: '', body: `![Second](${second.url})`, location: '' })).article;
    assert.equal(unusedSince(f, second.id), null);
    await call(f, 'reporter', 'POST', `/api/member/articles/${article.id}/revision/withdraw`, { revisionVersion: again.revision!.version });
    assert.ok(unusedSince(f, second.id), 'a withdrawn proposed edit uses nothing');
  });
});

const setUnusedSince = (f: Fixture, id: string, when: string) =>
  f.test.context.db.prepare('UPDATE uploads SET unused_since = ? WHERE id = ?').run(when, id);

describe('expiry (UPL-3)', () => {
  it('deletes exactly the uploads unused for more than 24 hours, then their files, and stray files that old', async () => {
    const f = await fixture();
    const [old, recent, used] = [await upload(f), await upload(f), await upload(f)];
    await draft(f, 'reporter', { body: `![x](${used.url})` });
    const now = Date.now();
    setUnusedSince(f, old.id, new Date(now - UNUSED_UPLOAD_MS - 1000).toISOString());
    setUnusedSince(f, recent.id, new Date(now - UNUSED_UPLOAD_MS + 60_000).toISOString());
    const dir = f.test.context.config.uploadsDir;
    const stray = path.join(dir, `${crypto.randomUUID()}.png`);
    const fresh = path.join(dir, `${crypto.randomUUID()}.gif`);
    const other = path.join(dir, 'notes.txt');
    for (const file of [stray, fresh, other]) writeFileSync(file, PNG);
    const longAgo = new Date(now - UNUSED_UPLOAD_MS - 1000);
    utimesSync(stray, longAgo, longAgo);
    utimesSync(other, longAgo, longAgo);
    const oldFile = uploadFile(f.test.context, getUpload(f.test.context.db, old.id)!);
    const result = asOperationOwner(() => expireUploads(f.test.context, now));
    assert.deepEqual(result, { deleted: 1, bytes: PNG.length, strayFiles: 1 });
    assert.equal(getUpload(f.test.context.db, old.id), null);
    assert.equal(existsSync(oldFile), false);
    assert.ok(getUpload(f.test.context.db, recent.id));
    assert.ok(getUpload(f.test.context.db, used.id));
    assert.deepEqual([existsSync(stray), existsSync(fresh), existsSync(other)], [false, true, true]);
  });

  it('is a data write: it refuses to run outside the lock', async () => {
    const f = await fixture();
    assert.throws(() => expireUploads(f.test.context), /withDataWrite/);
  });
});

interface AdminImage { id: string; url: string; sha256: string; uploader: { type: string; id?: string; username?: string }; useCount: number; uses: { targetType: string; title: string; status: string; url: string | null }[]; unusedSince: string | null }

describe('the Images tab (UPL-4)', () => {
  it('lists every upload newest first with its uploader and uses, pages, filters and sums them, and sends the file', async () => {
    const f = await fixture();
    const [a, b, c] = [await upload(f), await upload(f, 'other'), await upload(f)];
    const article = await published(f, { body: `![A](${a.url})`, coverUploadId: a.id, coverAlt: 'A' });
    const page = json<{ items: AdminImage[]; nextCursor: string | null }>(await call(f, 'admin', 'GET', '/api/admin/images?limit=2'));
    assert.deepEqual(page.items.map((item) => item.id), [c.id, b.id]);
    const rest = json<{ items: AdminImage[]; nextCursor: string | null }>(await call(f, 'admin', 'GET', `/api/admin/images?limit=2&cursor=${page.nextCursor}`));
    assert.deepEqual(rest.items.map((item) => item.id), [a.id]);
    assert.equal(rest.nextCursor, null);
    const first = rest.items[0];
    assert.deepEqual(first.uploader, { type: 'member', id: getUpload(f.test.context.db, a.id)!.uploadedBy!, username: 'reporter' });
    assert.equal(first.useCount, 1);
    assert.deepEqual(first.uses, [{ targetType: 'article', targetId: article.id, title: 'Crash landing on Eissentam', status: 'published', url: `?article=${article.id}` }]);
    assert.equal(first.unusedSince, null);
    const unused = json<{ items: AdminImage[] }>(await call(f, 'admin', 'GET', '/api/admin/images?unused=true'));
    assert.deepEqual(unused.items.map((item) => item.id), [c.id, b.id]);
    const others = json<{ items: AdminImage[] }>(await call(f, 'admin', 'GET', `/api/admin/images?uploader=${getUpload(f.test.context.db, b.id)!.uploadedBy}`));
    assert.deepEqual(others.items.map((item) => item.id), [b.id]);
    assert.equal((await call(f, 'admin', 'GET', '/api/admin/images?cursor=nope')).statusCode, 400);
    assert.deepEqual(json(await call(f, 'admin', 'GET', '/api/admin/images/summary')),
      { count: 3, totalBytes: 3 * PNG.length, unusedCount: 2, unusedBytes: 2 * PNG.length });
    const file = await call(f, 'admin', 'GET', `/api/admin/images/${b.id}/file`);
    assert.equal(file.statusCode, 200);
    assert.equal(file.headers['content-type'], 'image/png');
    assert.equal(file.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(file.rawPayload, PNG);
    assert.equal((await call(f, 'admin', 'GET', `/api/admin/images/${crypto.randomUUID()}/file`)).statusCode, 404);
    for (const url of ['/api/admin/images', '/api/admin/images/summary', `/api/admin/images/${b.id}/file`]) {
      assert.equal((await call(f, 'reporter', 'GET', url)).statusCode, 401, `${url}: the member cookie is not the Admin's`);
    }
  });

  it('deletes an upload whatever uses it, emptying the cover in the same write, and cleans up only unused ones', async () => {
    const f = await fixture();
    const [cover, unused, recent] = [await upload(f), await upload(f), await upload(f)];
    const article = await published(f, { body: `![Cover again](${cover.url})`, coverUploadId: cover.id, coverAlt: 'A cover' });
    const file = uploadFile(f.test.context, getUpload(f.test.context.db, cover.id)!);
    assert.equal((await f.test.app.inject({ method: 'DELETE', url: `/api/admin/images/${cover.id}`, headers: { cookie: f.admin } })).statusCode, 403, 'CSRF');
    assert.equal((await call(f, 'admin', 'DELETE', `/api/admin/images/${cover.id}`)).statusCode, 204);
    assert.equal(existsSync(file), false);
    assert.equal(getUpload(f.test.context.db, cover.id), null);
    const record = getArticleRecord(f.test.context.db, article.id)!;
    assert.equal(record.coverUploadId, null);
    assert.equal(record.cover, null);
    assert.equal(record.version, article.version + 1);
    assert.ok(record.body.includes(cover.url), 'the text keeps its link (SEC-12)');
    assert.equal((await call(f, 'admin', 'DELETE', `/api/admin/images/${cover.id}`)).statusCode, 404);
    const history = json<{ events: { action: string }[] }>(await call(f, 'editor', 'GET', `/api/member/articles/${article.id}`)).events;
    assert.ok(history.some((event) => event.action === 'cover_removed'));

    setUnusedSince(f, unused.id, new Date(Date.now() - 1000).toISOString());
    assert.deepEqual(json(await call(f, 'admin', 'POST', '/api/admin/images/cleanup', {})), { deleted: 2, bytes: 2 * PNG.length });
    assert.equal(getUpload(f.test.context.db, recent.id), null, 'however recently uploaded');
    const entries = f.test.context.logs.listAudit({}, 200).items.filter((entry) => entry.targetType === 'upload');
    assert.ok(entries.some((entry) => entry.targetId === cover.id && (entry.details as { useCount?: number }).useCount === 1));
    assert.ok(entries.some((entry) => (entry.details as { deleted?: number }).deleted === 2));
  });
});

interface MemberImage { id: string; inUse: boolean; uses: { targetType: string; status: string; url: string | null }[] }

describe('My images (UPL-5)', () => {
  it('lists only the member\'s own uploads, with only the uses they may read', async () => {
    const f = await fixture();
    const own = await upload(f, 'other');
    await upload(f);
    // An Editor adds their own image to a Reporter's published article: a use in content the Editor did not create.
    const shared = await upload(f, 'editor');
    const article = await published(f, { body: 'Text.' }, 0);
    json(await call(f, 'editor', 'PUT', `/api/member/articles/${article.id}`, { ...draftBody(f, { body: `![x](${shared.url})` }), version: article.version }));
    const ownArticle = await draft(f, 'other', { body: `![Own](${own.url})` });
    const mine = json<{ items: MemberImage[] }>(await call(f, 'other', 'GET', '/api/member/images'));
    assert.deepEqual(mine.items.map((item) => item.id), [own.id]);
    assert.deepEqual(mine.items[0].uses.map((use) => [use.targetType, use.status, use.url]), [['article', 'draft', `?page=write&id=${ownArticle.id}`]]);
    const editors = json<{ items: MemberImage[] }>(await call(f, 'editor', 'GET', '/api/member/images'));
    assert.deepEqual(editors.items[0].uses.map((use) => use.url), [`?article=${article.id}`]);
    assert.deepEqual(json<{ items: MemberImage[] }>(await call(f, 'other', 'GET', '/api/member/images?unused=true')).items, []);
  });

  it('deletes an upload used only in content the member created, refuses others (409), and hides anyone else\'s (404)', async () => {
    const f = await fixture();
    const own = await upload(f);
    const inOthers = await upload(f);
    const others = await upload(f, 'other');
    await published(f, { body: `![Own](${own.url})`, coverUploadId: own.id, coverAlt: 'Own' });
    // The API lets writers add only their own uploads, so another member's content uses one only through data from
    // elsewhere (an older backup, a deleted author's article); recorded directly here.
    const editorArticle = await draft(f, 'chief', { body: 'Chief text.' });
    f.test.context.db.prepare('INSERT INTO upload_uses (upload_id, target_type, target_id, article_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(inOthers.id, 'article', editorArticle.id, editorArticle.id, new Date().toISOString(), new Date().toISOString());
    const conflict = await call(f, 'reporter', 'DELETE', `/api/member/images/${inOthers.id}`);
    assert.equal(conflict.statusCode, 409);
    assert.equal(conflict.json().error, 'image_in_use');
    for (const id of [others.id, crypto.randomUUID(), 'nope']) assert.equal((await call(f, 'reporter', 'DELETE', `/api/member/images/${id}`)).statusCode, 404, id);
    assert.equal((await call(f, 'reporter', 'DELETE', `/api/member/images/${own.id}`)).statusCode, 204);
    assert.equal(getUpload(f.test.context.db, own.id), null);
    assert.ok(getUpload(f.test.context.db, others.id));
  });

  it('answers 403 member_images_closed while uploads.membersManage is off; uploading still works', async () => {
    const f = await fixture('uploads:\n  membersManage: false\n');
    const own = await upload(f);
    for (const [method, url] of [['GET', '/api/member/images'], ['DELETE', `/api/member/images/${own.id}`]] as const) {
      const response = await call(f, 'reporter', method, url);
      assert.equal(response.statusCode, 403, url);
      assert.equal(response.json().error, 'member_images_closed');
    }
    const settings = json<{ uploads: { membersManage: boolean } }>(await call(f, '', 'GET', '/api/settings/public'));
    assert.equal(settings.uploads.membersManage, false);
    const locked = await call(f, 'admin', 'PUT', '/api/admin/settings', { values: { 'uploads.membersManage': true } });
    assert.equal(locked.statusCode, 409, locked.body);
  });
});

async function zipFiles(dir: string, data: Buffer): Promise<Map<string, Buffer>> {
  const file = path.join(dir, `${Math.random()}.zip`);
  writeFileSync(file, data);
  const zip = await openSafeZip(file, { maxEntries: 1000, maxUncompressedBytes: 1e9 });
  const out = new Map<string, Buffer>();
  for (const entry of zip.entries) if (!entry.isDirectory) out.set(entry.name, await zip.read(entry));
  zip.close();
  return out;
}

describe('backups (UPL-7, BAK-3)', () => {
  it('carry the stored uploads only, bring a deleted one back, and refuse an archive missing a stored file', async () => {
    const f = await fixture();
    const kept = await upload(f);
    await published(f, { body: `![Kept](${kept.url})` });
    writeFileSync(path.join(f.test.context.config.uploadsDir, `${crypto.randomUUID()}.png`), PNG);
    const backup = await call(f, 'admin', 'GET', '/api/admin/backup');
    assert.equal(backup.statusCode, 200);
    const files = await zipFiles(f.test.dir, backup.rawPayload);
    assert.deepEqual([...files.keys()].filter((name) => name.startsWith('uploads/')), [`uploads/${kept.id}.png`]);

    assert.equal((await call(f, 'admin', 'DELETE', `/api/admin/images/${kept.id}`)).statusCode, 204);
    const restore = (zip: Buffer) => {
      const body = multipart({ action: 'restore' }, [{ name: 'backup', fileName: 'backup.zip', contentType: 'application/zip', data: zip }]);
      return f.test.app.inject({ method: 'POST', url: '/api/admin/restore', payload: body.payload, headers: { ...CSRF, cookie: f.admin, ...body.headers } });
    };
    const restored = await restore(backup.rawPayload);
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal(getUpload(f.test.context.db, kept.id)!.unusedSince, null);
    assert.equal((await image(f, '', kept.url)).statusCode, 200);

    const without = new Map(files);
    without.delete(`uploads/${kept.id}.png`);
    const entries = [...without].filter(([name]) => name !== 'manifest.json');
    const manifest = JSON.parse(files.get('manifest.json')!.toString());
    manifest.files = entries.map(([name, data]) => ({ path: name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }));
    const zip = await makeZip(f.test.dir, 'missing.zip', [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }, ...entries.map(([name, data]) => ({ name, data }))]);
    const relogin = await f.test.app.inject({ method: 'POST', url: '/api/admin/login', headers: CSRF, payload: { username: 'admin', password: 'correct horse battery staple' } });
    f.admin = String(relogin.headers['set-cookie']).split(';')[0];
    const refused = await restore(zip);
    assert.equal(refused.statusCode, 422, refused.body);
    assert.match(refused.json().message, /missing from the backup/);
  });

  it('leave out an image whose file is missing, with its uses and cover, so the archive stays restorable', async () => {
    const f = await fixture();
    const lost = await upload(f);
    const kept = await upload(f);
    const article = await published(f, { body: `![Lost](${lost.url}) ![Kept](${kept.url})`, coverUploadId: lost.id, coverAlt: 'Lost' });
    rmSync(path.join(f.test.context.config.uploadsDir, lost.url.slice('/uploads/'.length)));

    const backup = await call(f, 'admin', 'GET', '/api/admin/backup');
    assert.equal(backup.statusCode, 200, backup.body);
    const files = await zipFiles(f.test.dir, backup.rawPayload);
    assert.deepEqual([...files.keys()].filter((name) => name.startsWith('uploads/')), [`uploads/${kept.id}.png`]);
    const warning = f.test.context.logs.listServer({ source: 'backup', level: 'warn' }, 10).items;
    assert.equal(warning.length, 1);
    assert.match(warning[0].message, new RegExp(`1 image\\(s\\) have no stored file.*${lost.id}`));
    assert.notEqual(getUpload(f.test.context.db, lost.id), null, 'the live database keeps the row');

    const body = multipart({ action: 'restore' }, [{ name: 'backup', fileName: 'backup.zip', contentType: 'application/zip', data: backup.rawPayload }]);
    const restored = await f.test.app.inject({ method: 'POST', url: '/api/admin/restore', payload: body.payload, headers: { ...CSRF, cookie: f.admin, ...body.headers } });
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal(getUpload(f.test.context.db, lost.id), null);
    assert.equal(getUpload(f.test.context.db, kept.id)!.unusedSince, null);
    assert.equal(getArticleRecord(f.test.context.db, article.id)!.coverUploadId, null);
  });
});
