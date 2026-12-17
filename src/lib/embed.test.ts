import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { embedLocale, embedOptions } from './embed';

// The embed's query options (#12, plan §8, EMB-1): an invalid value falls back to its default.

describe('embedOptions (EMB-1)', () => {
  it('reads every option and falls back to its default on an invalid value', () => {
    assert.deepEqual(embedOptions(''), { count: 5, category: null, images: false, theme: 'dark', lang: null });
    assert.deepEqual(embedOptions('?count=12&category=6F1C0E8A-3B5D-4C2E-9A7F-1B2C3D4E5F60&images=1&theme=transparent&lang=fr'),
      { count: 12, category: '6f1c0e8a-3b5d-4c2e-9a7f-1b2c3d4e5f60', images: true, theme: 'transparent', lang: 'fr' });
    for (const count of ['0', '21', 'x', '1.5', '-1', '005', '']) assert.equal(embedOptions(`?count=${count}`).count, 5, count);
    assert.equal(embedOptions('?count=20').count, 20);
    assert.equal(embedOptions('?category=nope').category, null);
    assert.equal(embedOptions('?images=true').images, false);
    assert.equal(embedOptions('?images=0').images, false);
    assert.equal(embedOptions('?theme=light').theme, 'dark');
    assert.equal(embedOptions('?lang=xx').lang, null);
  });
});

describe('embedLocale (plan §8)', () => {
  it('takes lang first, then the browser\'s first supported language, then English', () => {
    assert.equal(embedLocale('ja', ['fr-FR']), 'ja');
    assert.equal(embedLocale(null, ['nl-NL', 'pt-BR', 'fr']), 'pt');
    assert.equal(embedLocale(null, ['zh-Hans-CN']), 'zh');
    assert.equal(embedLocale(null, ['DE']), 'de');
    assert.equal(embedLocale(null, ['nl', 'sv']), 'en');
    assert.equal(embedLocale(null, []), 'en');
  });
});
