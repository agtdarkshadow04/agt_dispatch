import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../components/Markdown';

// The one Markdown renderer (SEC-11, SEC-12, SEC-13), ported with its tests from the AGT Event Calendar.

const LABELS = { image: 'Image', footnotes: 'Notes', footnoteBack: 'Retour à la référence' };

const render = (markdown: string) => renderToStaticMarkup(createElement(Markdown, { children: markdown, labels: LABELS }));

/** Asserts that the markup contains no live elements that could run or load scripts. */
function assertInert(markup: string) {
  const html = markup.replace(/^<div class="markdown-body">/, '').replace(/<\/div>$/, '');
  for (const tag of ['script', 'iframe', 'object', 'embed', 'style', 'svg', 'form', 'div', 'b']) {
    assert.equal(new RegExp(`<${tag}[\\s>]`, 'i').test(html), false, `no <${tag}> element in ${html}`);
  }
  assert.equal(/<[^>]+\son[a-z]+=/i.test(html), false, 'no event-handler attributes');
  assert.equal(/(href|src)="(javascript|data|vbscript):/i.test(html), false, 'no script URLs');
}

describe('Markdown rendering', () => {
  it('shows raw HTML payloads as inert text', () => {
    const html = render([
      '<script>alert("xss")</script>',
      '',
      'Inline <img src=x onerror="alert(1)"> and <b>bold</b> tags.',
      '',
      '<iframe src="https://evil.example"></iframe>',
      '<object data="x.swf"></object><embed src="x.swf">',
      '<svg onload="alert(1)"></svg>',
      '<div onclick="alert(1)">MDX-like <Component prop={1} /></div>',
    ].join('\n'));
    assertInert(html);
    assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
    assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
    assert.match(html, /&lt;Component prop=\{1\} \/&gt;/);
  });

  it('keeps only absolute http(s) links, opening them with noopener noreferrer', () => {
    const html = render('[click](javascript:alert(1)) [data](data:text/html,hi) [relative](/admin) ![x](javascript:alert(1)) [ok](https://example.com)');
    assertInert(html);
    assert.match(html, /<span>click<\/span>/);
    assert.match(html, /<span>relative<\/span>/);
    assert.match(html, /<a href="https:\/\/example\.com\/" target="_blank" rel="noopener noreferrer">ok<\/a>/);
  });

  it('renders external images lazily without a referrer', () => {
    const html = render('![Route map](https://images.example.com/map.png) ![](http://images.example.com/a.gif)');
    assert.match(html, /<img class="markdown-image" src="https:\/\/images\.example\.com\/map\.png" alt="Route map" loading="lazy" decoding="async" referrerPolicy="no-referrer"\/?>/i);
    assert.match(html, /src="http:\/\/images\.example\.com\/a\.gif" alt="Image"/);
  });

  it('keeps this app\'s exact upload paths (#9), and no other relative URL', () => {
    const id = '0b6f3c1e-8a2d-4c7e-9f10-2a3b4c5d6e7f';
    const html = render(`![Map](/uploads/${id}.png) [file](/uploads/${id}.webp) ![x](/uploads/${id}.svg) ![y](/uploads/../admin.png) ![z](/uploads/${id}.png?x=1)`);
    assertInert(html);
    assert.match(html, new RegExp(`<img class="markdown-image" src="/uploads/${id}\\.png" alt="Map" loading="lazy"`));
    assert.match(html, new RegExp(`<a href="/uploads/${id}\\.webp" target="_blank" rel="noopener noreferrer">file</a>`));
    assert.doesNotMatch(html, /\.svg"|\.\.\/admin|\?x=1/);
  });

  it('keeps GFM footnotes working as same-page links, and no other fragment-like URL', () => {
    const html = render('A claim.[^1]\n\n[^1]: The source.\n\n[bad](#a"b) [script](#javascript:alert(1))');
    assertInert(html);
    assert.match(html, /<a href="#user-content-fn-1" id="user-content-fnref-1"[^>]*>1<\/a>/);
    assert.match(html, /<a href="#user-content-fnref-1"[^>]*>↩<\/a>/);
    assert.doesNotMatch(html, /target="_blank"[^>]*>1</);
    assert.match(html, /<span>bad<\/span>/);
    assert.match(html, /<span>script<\/span>/);
  });

  it('keeps footnotes whose labels have dots or non-ASCII characters, with the reader\'s labels', () => {
    const html = render('One.[^v1.2] Two.[^café]\n\n[^v1.2]: First.\n[^café]: Second.');
    assertInert(html);
    assert.match(html, /<a href="#user-content-fn-v1\.2"[^>]*>1<\/a>/);
    assert.match(html, /<a href="#user-content-fn-caf%C3%A9"[^>]*>2<\/a>/);
    assert.doesNotMatch(html, /<span>[12]<\/span>/);
    assert.match(html, />Notes<\/h2>/);
    assert.match(html, /aria-label="Retour à la référence"/);
    assert.doesNotMatch(html, /Back to reference/);
  });

  it('renders GFM tables, strikethrough and code with HTML as text', () => {
    const html = render('| A | B |\n| - | - |\n| 1 | 2 |\n\n~~old~~ `<b>code</b>`');
    assert.match(html, /<table>/);
    assert.match(html, /<del>old<\/del>/);
    assert.match(html, /<code>&lt;b&gt;code&lt;\/b&gt;<\/code>/);
  });
});
