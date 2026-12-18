import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { embedCode, embedHeight, embedLocale, embedOptions, embedQuery, embedSites, embedUrl } from './embed';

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

describe('the embed code builder (#36)', () => {
  const defaults = embedOptions('');
  const category = '6f1c0e8a-3b5d-4c2e-9a7f-1b2c3d4e5f60';

  it('writes only the options that differ from the defaults, and embedOptions() reads them back', () => {
    assert.equal(embedQuery(defaults), 'count=5');
    const all = { count: 12, category, images: true, theme: 'transparent' as const, lang: 'fr' as const };
    assert.equal(embedQuery(all), `count=12&category=${category}&images=1&theme=transparent&lang=fr`);
    assert.deepEqual(embedOptions(`?${embedQuery(all)}`), all);
    assert.deepEqual(embedOptions(`?${embedQuery(defaults)}`), defaults);
  });

  it('builds the address on site.publicUrl, or the page\'s origin without it', () => {
    assert.equal(embedUrl(defaults, 'https://dispatch.example.org/', 'http://127.0.0.1:8084'), 'https://dispatch.example.org/embed?count=5');
    assert.equal(embedUrl({ ...defaults, images: true }, null, 'http://127.0.0.1:8084'), 'http://127.0.0.1:8084/embed?count=5&images=1');
  });

  it('suits the height to the count and thumbnails, and escapes the attributes', () => {
    assert.equal(embedHeight({ count: 5, images: false }), 640);
    assert.equal(embedHeight({ count: 5, images: true }), 690);
    assert.ok(embedHeight({ count: 20, images: true }) > embedHeight({ count: 20, images: false }));
    assert.equal(embedCode('https://d.example/embed?count=5&images=1', 'Les "titres" <AGT>', 640),
      '<iframe src="https://d.example/embed?count=5&amp;images=1" title="Les &quot;titres&quot; &lt;AGT&gt;" width="100%" height="640"></iframe>');
  });

  it('says where the code works', () => {
    assert.equal(embedSites(['*']), 'any');
    assert.deepEqual(embedSites([]), []);
    assert.deepEqual(embedSites(['https://nms-agt.com', 'https://*.nms-agt.com']), [{ host: 'nms-agt.com', kind: 'siteAndSubdomains' }]);
    assert.deepEqual(embedSites(['https://*.example.org', 'https://example.net:8443', 'http://127.0.0.1:4185']), [
      { host: 'example.org', kind: 'subdomains' },
      { host: 'example.net:8443', kind: 'site' },
      { host: 'http://127.0.0.1:4185', kind: 'site' },
    ]);
  });
});
