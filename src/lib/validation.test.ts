import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isUuidV4, safeHttpUrl } from './validation';

describe('isUuidV4', () => {
  it('accepts only RFC 9562 version 4 UUIDs (DATA-6)', () => {
    assert.equal(isUuidV4('3f2b8c1e-9d4a-4f6b-8a2c-1e5d7f9b0a3c'), true);
    assert.equal(isUuidV4('3F2B8C1E-9D4A-4F6B-8A2C-1E5D7F9B0A3C'), true, 'case-insensitive');
    assert.equal(isUuidV4('3f2b8c1e-9d4a-1f6b-8a2c-1e5d7f9b0a3c'), false, 'version 1');
    assert.equal(isUuidV4('3f2b8c1e-9d4a-4f6b-ca2c-1e5d7f9b0a3c'), false, 'variant 110x');
    assert.equal(isUuidV4('abcd'), false);
  });
});

describe('safeHttpUrl', () => {
  it('keeps absolute http and https URLs only (SEC-13)', () => {
    assert.equal(safeHttpUrl(' https://history.nms-agt.com '), 'https://history.nms-agt.com/');
    assert.equal(safeHttpUrl('http://example.com/a?b=c'), 'http://example.com/a?b=c');
    assert.equal(safeHttpUrl('javascript:alert(1)'), null);
    assert.equal(safeHttpUrl('ftp://example.com'), null);
    assert.equal(safeHttpUrl('/relative'), null);
    assert.equal(safeHttpUrl('https://user:pass@example.com'), null, 'no credentials');
    assert.equal(safeHttpUrl(''), null);
  });
});
