import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { after, describe, it } from 'node:test';
import { ADMIN_ERROR_CODES, ERROR_CODES, FIELD_CODES } from '../../src/lib/errors';
import { ADMIN, CSRF, SETUP_PASSWORD, createTestServer, multipart, setupAdmin } from './helpers';
import type { TestServer } from './helpers';

// Error codes, field codes and params (AGT web app spec API-6, I18N-6, TEST-4).

const servers: TestServer[] = [];
after(async () => { for (const server of servers) await server.close(); });
async function server(options?: Parameters<typeof createTestServer>[0]) {
  const created = await createTestServer(options);
  servers.push(created);
  return created;
}

const ALL_ERROR_CODES: readonly string[] = [...ERROR_CODES, ...ADMIN_ERROR_CODES];
const ALL_FIELD_CODES: readonly string[] = FIELD_CODES;

type Response = Awaited<ReturnType<TestServer['app']['inject']>>;

/** A `400 validation_failed` whose every field error has a known code and an English message. */
function assertValidationFailed(response: Response, expected: { field: string; code: string; params?: Record<string, unknown> }[]) {
  assert.equal(response.statusCode, 400, response.body);
  const body = response.json() as { error: string; message: string; fields: { field: string; code: string; message: string; params?: unknown }[] };
  assert.equal(body.error, 'validation_failed');
  assert.ok(body.fields.length > 0, 'has field errors');
  for (const field of body.fields) {
    assert.ok(ALL_FIELD_CODES.includes(field.code), `${field.field}: unknown field code ${field.code}`);
    assert.equal(typeof field.message, 'string');
    assert.ok(field.message.length > 0);
  }
  for (const want of expected) {
    const found = body.fields.find((field) => field.field === want.field && field.code === want.code);
    assert.ok(found, `expected ${want.field}: ${want.code} in ${JSON.stringify(body.fields)}`);
    if (want.params) assert.deepEqual(found.params, want.params);
  }
}

describe('error codes (API-6)', () => {
  it('every 400 validation_failed has a code on each field', async () => {
    const test = await server();
    const setup = (payload: Record<string, unknown>) =>
      test.app.inject({ method: 'POST', url: '/api/setup', headers: CSRF, payload: { setupPassword: SETUP_PASSWORD, ...ADMIN, ...payload } });
    assertValidationFailed(await setup({ username: '  ' }), [{ field: 'username', code: 'required' }]);
    assertValidationFailed(await setup({ password: 'short' }), [{ field: 'password', code: 'too_short', params: { min: 12 } }]);
    assertValidationFailed(await setup({ password: SETUP_PASSWORD }), [{ field: 'password', code: 'same_as_setup_password' }]);
    // Request schemas give field codes too (AUTH-3: a 65-character username).
    assertValidationFailed(await setup({ username: 'a'.repeat(65) }), [{ field: 'username', code: 'too_long', params: { max: 64 } }]);

    const cookie = await setupAdmin(test);
    const headers = { cookie, ...CSRF };
    const post = (url: string, payload: unknown) => test.app.inject({ method: 'POST', url, headers, payload: payload as never });
    assertValidationFailed(await post('/api/admin/password', { currentPassword: ADMIN.password, newPassword: 'short' }), [
      { field: 'newPassword', code: 'too_short', params: { min: 12 } },
    ]);
    const settings = await test.app.inject({ method: 'PUT', url: '/api/admin/settings', headers, payload: {} });
    assertValidationFailed(settings, [{ field: 'values', code: 'required' }]);
  });

  it('sends params for rate_limited, file_too_large, field_too_large and defined_in_config', async () => {
    const limited = await server({ config: 'rateLimits:\n  setup:\n    max: 1\nsite:\n  title: Configured\n' });
    const attempt = () => limited.app.inject({ method: 'POST', url: '/api/setup', headers: CSRF, payload: { setupPassword: 'x', ...ADMIN } });
    await attempt();
    const rate = await attempt();
    assert.equal(rate.statusCode, 429);
    assert.equal(rate.json().error, 'rate_limited');
    assert.equal(typeof rate.json().params.retryAfterSeconds, 'number');
    assert.ok(rate.json().params.retryAfterSeconds > 0);
    assert.equal(rate.headers['retry-after'], String(rate.json().params.retryAfterSeconds));

    const test = await server({ config: 'site:\n  title: Configured\n' });
    const headers = { cookie: await setupAdmin(test), ...CSRF };
    const locked = await test.app.inject({ method: 'PUT', url: '/api/admin/settings', headers, payload: { values: { 'site.title': 'Other' } } });
    assert.equal(locked.statusCode, 409);
    assert.deepEqual([locked.json().error, locked.json().params], ['defined_in_config', { key: 'site.title' }]);

    await test.app.inject({ method: 'PUT', url: '/api/admin/settings', headers, payload: { values: { 'backup.maxZipBytes': 1024 } } });
    const upload = (fields: Record<string, string>, data: Buffer) => {
      const body = multipart(fields, [{ name: 'backup', fileName: 'backup.zip', contentType: 'application/zip', data }]);
      return test.app.inject({ method: 'POST', url: '/api/admin/restore', payload: body.payload, headers: { ...headers, ...body.headers } });
    };
    const big = await upload({}, Buffer.alloc(2048, 1));
    assert.equal(big.statusCode, 413);
    assert.deepEqual([big.json().error, big.json().params], ['file_too_large', { maxBytes: 1024 }]);

    const tooLong = await upload({ action: 'x'.repeat(1024 * 1024 + 10) }, Buffer.alloc(10, 1));
    assert.equal(tooLong.statusCode, 413);
    assert.deepEqual([tooLong.json().error, tooLong.json().params], ['field_too_large', { maxBytes: 1024 * 1024 }]);
  });

  it('lists every error and field code in docs/API.md', () => {
    const guide = readFileSync('docs/API.md', 'utf8');
    for (const code of [...ALL_ERROR_CODES, ...ALL_FIELD_CODES]) assert.ok(guide.includes(`\`${code}\``), `${code} is in docs/API.md`);
  });

  it('every error code the server sends is a documented code', () => {
    const sent = new Set<string>();
    for (const file of readdirSync('server').filter((name) => name.endsWith('.ts'))) {
      const source = readFileSync(`server/${file}`, 'utf8');
      for (const match of source.matchAll(/HttpError\(\d{3}, '([a-z_]+)'/g)) sent.add(match[1]);
      for (const match of source.matchAll(/error: '([a-z_]+)'/g)) sent.add(match[1]);
    }
    assert.ok(sent.size > 10);
    for (const code of sent) assert.ok(ALL_ERROR_CODES.includes(code), `${code} is not in ERROR_CODES or ADMIN_ERROR_CODES`);
  });

  it('lists every error and field code in the OpenAPI schema descriptions', async () => {
    const test = await server();
    const document = (await test.app.inject({ method: 'GET', url: '/api/openapi.json' })).json();
    const schemas = JSON.stringify(document);
    for (const code of [...ALL_ERROR_CODES, ...ALL_FIELD_CODES]) assert.ok(schemas.includes(`\`${code}\``), code);
  });
});
