import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatBytes, imageFileProblem, imageMarkdown, insertBlock, parseUploadUrl, uploadIdsIn, uploadPath } from './uploads';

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

describe('inserting images (#9)', () => {
  it('checks a chosen file\'s declared type and size before it is sent', () => {
    assert.equal(imageFileProblem({ type: 'image/png', size: 10 }, 100), null);
    assert.equal(imageFileProblem({ type: 'image/svg+xml', size: 10 }, 100), 'type');
    assert.equal(imageFileProblem({ type: 'image/png', size: 0 }, 100), 'type');
    assert.equal(imageFileProblem({ type: 'image/jpeg', size: 101 }, 100), 'size');
  });

  it('writes an image\'s Markdown with its alt text escaped, on one line', () => {
    assert.equal(imageMarkdown(' A [map]\\ of\nEuclid ', `/uploads/${A}.png`), `![A \\[map\\]\\\\ of Euclid](/uploads/${A}.png)`);
  });

  it('inserts a block as its own paragraph and puts the caret after it', () => {
    assert.deepEqual(insertBlock('', 0, 0, 'X'), { text: 'X', caret: 1 });
    assert.deepEqual(insertBlock('ab', 1, 1, 'X'), { text: 'a\n\nX\n\nb', caret: 4 });
    assert.deepEqual(insertBlock('a\n\nb', 3, 3, 'X'), { text: 'a\n\nX\n\nb', caret: 4 });
    assert.deepEqual(insertBlock('a selected b', 2, 10, 'X'), { text: 'a \n\nX\n\n b', caret: 5 });
  });

  it('formats sizes in the reader\'s language', () => {
    assert.equal(formatBytes(512, 'en'), '512 byte');
    assert.equal(formatBytes(1_500, 'en'), '1.5 kB');
    assert.equal(formatBytes(2_340_000, 'de'), '2,3 MB');
  });
});
