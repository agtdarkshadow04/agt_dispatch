import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { CONTENT_SECURITY_POLICY } from '../app';
import { ConfigError, DEFAULT_EMBED_ORIGINS, checkEmbedOrigins, parseConfigText, resolveConfig } from '../config';
import { asOperationOwner } from '../dataWrite';
import { insertCategory, listCategories } from '../repository';
import { createMember, createTestServer, memberCookie, seedArticle } from './helpers';
import type { TestServer } from './helpers';

// The embed (#12, plan §8, spec §10.11): EMB-1 (one page at /embed, public reads only), EMB-2 (only its document is
// framable, by the configured origins) and EMB-3's tests.

const staticDir = mkdtempSync(path.join(tmpdir(), 'dispatch-embed-static-'));
for (const name of ['index.html', 'admin.html', 'embed.html']) writeFileSync(path.join(staticDir, name), `<!doctype html><title>${name}</title>`);
mkdirSync(path.join(staticDir, 'assets'));
writeFileSync(path.join(staticDir, 'assets', 'x.js'), 'export {};');

const servers: TestServer[] = [];
after(async () => {
  for (const server of servers) await server.close();
  rmSync(staticDir, { recursive: true, force: true });
});
async function server(config?: string) {
  const created = await createTestServer({ config, staticDir });
  servers.push(created);
  return created;
}

const DENIED = "frame-ancestors 'none'";
const frameAncestors = (policy: unknown) => String(policy).split(';').map((part) => part.trim()).find((part) => part.startsWith('frame-ancestors'));

/** Every other response keeps SEC-1 and SEC-2. */
async function assertNotFramable(test: TestServer, method: 'GET' | 'HEAD', url: string) {
  const response = await test.app.inject({ method, url });
  assert.equal(response.headers['content-security-policy'], CONTENT_SECURITY_POLICY, `${method} ${url}`);
  assert.equal(response.headers['x-frame-options'], 'DENY', `${method} ${url}`);
  return response;
}

describe('the embed code dialog\'s allowed sites (#36)', () => {
  it('lists embed.allowedOrigins in the public settings: the default, none, any and its own', async () => {
    const origins = async (config?: string) => (await (await server(config)).app.inject({ method: 'GET', url: '/api/settings/public' })).json().embedOrigins;
    assert.deepEqual(await origins(), DEFAULT_EMBED_ORIGINS);
    assert.deepEqual(await origins('embed:\n  allowedOrigins: []\n'), []);
    assert.deepEqual(await origins("embed:\n  allowedOrigins: ['*']\n"), ['*']);
    assert.deepEqual(await origins('embed:\n  allowedOrigins:\n    - https://news.example.org\n'), ['https://news.example.org']);
  });
});

describe('framing headers (EMB-2)', () => {
  const OTHER_URLS = ['/', '/admin', '/assets/x.js', '/api/embed/headlines', '/api/health', '/api/settings/public', '/nothing', '/embedded'];

  it('lets the default AGT origins frame /embed, on GET and HEAD, with a query string', async () => {
    const test = await server();
    for (const method of ['GET', 'HEAD'] as const) {
      for (const url of ['/embed', '/embed?count=3&images=1&theme=transparent']) {
        const response = await test.app.inject({ method, url });
        assert.equal(response.statusCode, 200, `${method} ${url}`);
        assert.equal(frameAncestors(response.headers['content-security-policy']), 'frame-ancestors https://nms-agt.com https://*.nms-agt.com');
        assert.equal(response.headers['x-frame-options'], undefined);
        assert.equal(response.headers['content-security-policy'], CONTENT_SECURITY_POLICY.replace(DENIED, 'frame-ancestors https://nms-agt.com https://*.nms-agt.com'),
          'nothing else in the policy changes');
        assert.equal(response.headers['x-content-type-options'], 'nosniff');
      }
    }
    for (const url of OTHER_URLS) await assertNotFramable(test, 'GET', url);
    await assertNotFramable(test, 'HEAD', '/');
  });

  it('frames /embed nowhere with an empty list', async () => {
    const test = await server('embed:\n  allowedOrigins: []\n');
    const response = await assertNotFramable(test, 'GET', '/embed');
    assert.equal(response.statusCode, 200);
    assert.equal(frameAncestors(response.headers['content-security-policy']), DENIED);
    await assertNotFramable(test, 'HEAD', '/embed');
  });

  it('lets any origin frame /embed with *, and nothing else', async () => {
    const test = await server("embed:\n  allowedOrigins: ['*']\n");
    const response = await test.app.inject({ method: 'GET', url: '/embed' });
    assert.equal(frameAncestors(response.headers['content-security-policy']), 'frame-ancestors *');
    assert.equal(response.headers['x-frame-options'], undefined);
    for (const url of OTHER_URLS) await assertNotFramable(test, 'GET', url);
  });

  it('lists its own origins', async () => {
    const test = await server('embed:\n  allowedOrigins:\n    - https://news.example.org\n    - https://*.example.net:8443\n');
    const response = await test.app.inject({ method: 'GET', url: '/embed' });
    assert.equal(frameAncestors(response.headers['content-security-policy']), 'frame-ancestors https://news.example.org https://*.example.net:8443');
  });

  it('never serves the page under another name (EMB-1)', async () => {
    const test = await server("embed:\n  allowedOrigins: ['*']\n");
    for (const url of ['/embed.html', '/embed/', '/embed.html?count=2', '/embed/?count=2']) {
      const response = await assertNotFramable(test, 'GET', url);
      assert.equal(response.statusCode, 404, url);
    }
    assert.equal((await test.app.inject({ method: 'POST', url: '/embed' })).statusCode, 404);
  });
});

describe('embed.allowedOrigins (EMB-2)', () => {
  const resolve = (text: string) => resolveConfig(parseConfigText(text), text, '/tmp/config.yaml', '/tmp');

  it('defaults to the AGT sites', () => {
    assert.deepEqual(resolve('').embed.allowedOrigins, DEFAULT_EMBED_ORIGINS);
    assert.deepEqual(DEFAULT_EMBED_ORIGINS, ['https://nms-agt.com', 'https://*.nms-agt.com']);
  });

  it('accepts origins, wildcard hosts, ports and loopback http', () => {
    const valid = ['https://a.example.org', 'https://*.example.org', 'https://a.example.org:8443', 'http://localhost:4100', 'http://127.0.0.1:4100', 'http://[::1]:4100'];
    assert.deepEqual(checkEmbedOrigins(valid), valid);
    assert.deepEqual(checkEmbedOrigins([]), []);
    assert.deepEqual(checkEmbedOrigins(['*']), ['*']);
  });

  it('refuses startup on an invalid entry', () => {
    const invalid = [
      ['*', 'https://a.org'], ['https://a.org/'], ['https://a.org/path'], ['ftp://a.org'], ['http://a.org'],
      ['http://*.localhost'], ['https://A.org'], ['https://a.org:443'], ['https://*.'], ['https://a.*.org'],
      ['https://user:pass@a.org'], [''], ['https://a.org?x=1'], ['https://*'], ['a.org'], ['https://a.org:99999'],
      ["'self'"], ['https://a.org https://b.org'], ['https://a.org;'],
      ['https://example.org.'], ['https://.example.org'], ['https://a..b'], ['https://-a.org'], ['https://a-.org'],
      ['https://*.com'], ['https://*.example.org.'], [`https://${'a'.repeat(64)}.org`],
    ];
    for (const origins of invalid) {
      assert.throws(() => checkEmbedOrigins(origins), ConfigError, JSON.stringify(origins));
    }
    assert.throws(() => resolve('embed:\n  allowedOrigins:\n    - http://example.org\n'), (error: Error) =>
      error instanceof ConfigError && /embed\.allowedOrigins/.test(error.message));
    assert.throws(() => parseConfigText('embed:\n  origins: []\n'), ConfigError);
  });
});

describe('GET /api/embed/headlines (EMB-1)', () => {
  const get = (test: TestServer, query = '', cookie?: string) =>
    test.app.inject({ method: 'GET', url: `/api/embed/headlines${query}`, headers: cookie ? { cookie } : {} });

  it('lists the newest level-0 articles, five by default, and nothing else', async () => {
    const test = await server();
    for (let day = 1; day <= 9; day++) {
      seedArticle(test, { title: `Day ${day}`, releaseDate: `2026-01-0${day}`, summary: `Summary ${day}` });
    }
    seedArticle(test, { title: 'Secret', securityLevel: 1, releaseDate: '2026-02-01' });
    seedArticle(test, { title: 'Draft', status: 'draft', releaseDate: '2026-02-01' });
    seedArticle(test, { title: 'Scheduled', status: 'scheduled', releaseDate: '2099-02-01' });
    const response = await get(test);
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.deepEqual(body.items.map((item: { title: string }) => item.title), ['Day 9', 'Day 8', 'Day 7', 'Day 6', 'Day 5']);
    assert.equal(body.category, null);
    assert.deepEqual(Object.keys(body.items[0]).sort(), ['category', 'cover', 'id', 'releaseDate', 'summary', 'title']);
    assert.equal(body.items[0].summary, 'Summary 9');
    assert.equal(body.items[0].cover, null);
    assert.equal((await get(test, '?count=1')).json().items.length, 1);
    assert.equal((await get(test, '?count=20')).json().items.length, 9);
  });

  it('shows a member the same as a visitor: it never reads the cookie', async () => {
    const test = await server();
    seedArticle(test, { title: 'Public' });
    seedArticle(test, { title: 'Level 5', securityLevel: 5 });
    await createMember(test, { username: 'chief', displayName: 'Chief', role: 'Chief Editor', securityLevel: 5 });
    const cookie = await memberCookie(test, 'chief');
    const asMember = await get(test, '', cookie);
    assert.equal(asMember.statusCode, 200);
    assert.deepEqual(asMember.json(), (await get(test)).json());
    assert.deepEqual(asMember.json().items.map((item: { title: string }) => item.title), ['Public']);
    assert.equal(asMember.headers['set-cookie'], undefined, 'a remembered session is never renewed here');
  });

  it('filters by category, and lists every category for an unknown one', async () => {
    const test = await server();
    const [first] = listCategories(test.context.db);
    const other = { id: asOperationOwner(() => insertCategory(test.context.db, 'Embed test category')) };
    seedArticle(test, { title: 'In first', categoryId: first.id });
    seedArticle(test, { title: 'In other', categoryId: other.id });
    const filtered = (await get(test, `?category=${other.id.toUpperCase()}`)).json();
    assert.deepEqual(filtered.items.map((item: { title: string }) => item.title), ['In other']);
    assert.deepEqual(filtered.category, { id: other.id, name: 'Embed test category' });
    const unknown = (await get(test, '?category=6f1c0e8a-3b5d-4c2e-9a7f-1b2c3d4e5f60')).json();
    assert.equal(unknown.items.length, 2);
    assert.equal(unknown.category, null);
    assert.equal((await get(test, '?category=')).json().items.length, 2);
  });

  it('refuses invalid parameters', async () => {
    const test = await server();
    for (const query of ['?count=0', '?count=21', '?count=x', '?count=1.5', '?lang=fr', '?level=5']) {
      const response = await get(test, query);
      assert.equal(response.statusCode, 400, query);
      assert.equal(response.json().error, 'invalid_request', query);
    }
    const category = await get(test, '?category=nope');
    assert.equal(category.statusCode, 400);
    assert.equal(category.json().error, 'validation_failed');
    assert.equal(category.json().fields[0].field, 'category');
  });
});
