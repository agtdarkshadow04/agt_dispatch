import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseUploadUrl, uploadIdsIn, uploadPath } from './uploads';

const A = '0b6f3c1e-8a2d-4c7e-9f10-2a3b4c5d6e7f';
const B = '9d1e2f3a-4b5c-4d6e-8f70-81a2b3c4d5e6';

describe('upload paths (#9)', () => {
  it('builds and parses exactly this app\'s paths', () => {
    assert.equal(uploadPath(A, 'jpg'), `/uploads/${A}.jpg`);
    assert.deepEqual(parseUploadUrl(`/uploads/${A}.webp`), { id: A, extension: 'webp' });
    for (const url of [`/uploads/${A}.svg`, `/uploads/${A}.png?x`, `https://example.com/uploads/${A}.png`, `/uploads/${A.toUpperCase()}.png`, `/uploads/x/${A}.png`]) {
      assert.equal(parseUploadUrl(url), null, url);
    }
  });

  it('finds every upload a text names, once each, in order (UPL-2)', () => {
    const text = `![a](/uploads/${B}.png) and [link](/uploads/${A}.gif) ![again](/uploads/${B}.png)`
      + ` https://other.example/uploads/${A}.png /uploads/${A}.pngx /uploads/${A}.svg`;
    assert.deepEqual(uploadIdsIn(text), [B, A]);
    assert.deepEqual(uploadIdsIn(`/uploads/${A}.pngx`), []);
    assert.deepEqual(uploadIdsIn('no images'), []);
  });
});
