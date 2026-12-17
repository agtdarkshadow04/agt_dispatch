import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { discordReason } from './discordApi';

describe('discordReason', () => {
  it('keeps the HTTP status and names every other code', () => {
    assert.deepEqual(discordReason('http_404'), { key: 'http', status: '404' });
    for (const code of ['timeout', 'network', 'rate_limited', 'restored', 'unavailable'] as const) assert.deepEqual(discordReason(code), { key: code });
    assert.deepEqual(discordReason('http_abc'), { key: 'other' });
    assert.deepEqual(discordReason(''), { key: 'other' });
  });
});
