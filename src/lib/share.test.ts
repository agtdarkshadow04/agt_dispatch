import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SHARE_TARGETS, articleUrl, shareUrl } from './share';

const id = '5f0c3a1e-2b4d-4c6e-8f10-123456789abc';

describe('share links (#10)', () => {
  it('builds the article address on site.publicUrl, or on the page origin without it', () => {
    assert.equal(articleUrl(id, 'https://news.example.org', 'http://localhost:8084'), `https://news.example.org/?article=${id}`);
    assert.equal(articleUrl(id, 'https://example.org/dispatch/', 'http://x'), `https://example.org/dispatch/?article=${id}`);
    assert.equal(articleUrl(id, null, 'http://localhost:8084'), `http://localhost:8084/?article=${id}`);
  });

  it('fills in the title and address, encoded, on each https share form', () => {
    const url = `https://news.example.org/?article=${id}`;
    const title = 'Peace & trade: "Gek" talks #1';
    for (const target of SHARE_TARGETS) {
      const link = new URL(shareUrl(target, title, url));
      assert.equal(link.protocol, 'https:');
      const values = [...link.searchParams.values()].join(' ');
      assert.ok(values.includes(url), target);
      if (target !== 'facebook') assert.ok(values.includes(title), target);
    }
    assert.equal(new URL(shareUrl('x', title, url)).hostname, 'x.com');
    assert.equal(new URL(shareUrl('reddit', title, url)).searchParams.get('title'), title);
    assert.equal(new URL(shareUrl('facebook', title, url)).searchParams.get('u'), url);
    assert.equal(new URL(shareUrl('bluesky', title, url)).searchParams.get('text'), `${title} ${url}`);
  });
});
