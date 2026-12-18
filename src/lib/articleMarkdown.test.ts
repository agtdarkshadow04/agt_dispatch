import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  absoluteUploadLinks, articleFileName, articleToMarkdown, exportBase, localUploadLinks, localUploadPath, parseArticleMarkdown,
  uniqueFileNames,
} from './articleMarkdown';
import type { ExportableArticle } from './articleMarkdown';

const ID = '0b6f3c1e-8a2d-4c7e-9f10-2a3b4c5d6e7f';
const OTHER = '1c7f4d2f-9b3e-4d8f-8a21-3b4c5d6e7f80';
const BASE = 'https://dispatch.example';

const article = (overrides: Partial<ExportableArticle> = {}): ExportableArticle => ({
  id: ID,
  title: 'Euclid hub opens: “all welcome”',
  summary: 'The new hub is open to every traveller.',
  body: `## Opening\n\n![The hub](/uploads/${ID}.png)\n\nSee [the map](/uploads/${OTHER}.webp "Map") and \`/uploads/${ID}.png\`.\n`,
  releaseDate: '2026-12-17',
  location: 'Euclid, Hub 3',
  category: { name: 'Exploration' },
  civilization: { name: 'Galactic Hub' },
  level: 2,
  cover: { url: `/uploads/${OTHER}.webp`, alt: 'The hub at dawn' },
  author: { name: 'Reporter One' },
  publishedAt: '2026-12-17T08:00:00.000Z',
  ...overrides,
});

describe('articles as Markdown files (#33)', () => {
  it('writes the header in Dispatch\'s field names, then the body with absolute upload links', () => {
    const text = articleToMarkdown(article(), BASE);
    assert.equal(text, [
      '---',
      'title: "Euclid hub opens: “all welcome”"',
      'summary: The new hub is open to every traveller.',
      'releaseDate: 2026-12-17',
      'location: Euclid, Hub 3',
      'category: Exploration',
      'civilization: Galactic Hub',
      'level: 2',
      `cover: ${BASE}/uploads/${OTHER}.webp`,
      'coverAlt: The hub at dawn',
      'author: Reporter One',
      'published: 2026-12-17T08:00:00.000Z',
      '---',
      '',
      `## Opening\n\n![The hub](${BASE}/uploads/${ID}.png)\n\nSee [the map](${BASE}/uploads/${OTHER}.webp "Map") and \`/uploads/${ID}.png\`.\n`,
    ].join('\n'));
  });

  it('leaves out empty optional keys and a summary that is only the start of the body', () => {
    const body = 'Just a short text.';
    const text = articleToMarkdown(article({ summary: 'Just a short text.', body, location: '', civilization: null, cover: null, publishedAt: null }), BASE);
    assert.doesNotMatch(text, /^(summary|location|civilization|cover|coverAlt|published):/m);
    assert.match(text, /^level: 2$/m);
  });

  it('round-trips every key, and the body byte for byte apart from the upload links', () => {
    const source = article({ body: 'Line one\n\n---\n\nA rule above, `code`, *emphasis*, <b>raw</b>\n\n\n' });
    const parsed = parseArticleMarkdown(articleToMarkdown(source, BASE));
    assert.equal(parsed.headerProblem, null);
    assert.equal(parsed.body, source.body);
    assert.deepEqual(parsed.fields, {
      title: source.title, summary: source.summary, releaseDate: '2026-12-17', location: source.location, category: 'Exploration',
      civilization: 'Galactic Hub', level: 2, cover: `${BASE}/uploads/${OTHER}.webp`, coverAlt: 'The hub at dawn',
    });
    assert.deepEqual(parsed.ignoredKeys, ['author', 'published']);
    // Titles YAML would read as something else stay text.
    for (const title of ['2026', 'true', 'null: no', '- item', '#hashtag', '"quoted"', 'multi\\nline?']) {
      assert.equal(parseArticleMarkdown(articleToMarkdown(article({ title }), BASE)).fields.title, title, title);
    }
  });

  it('reads files from other tools: CRLF, a BOM, no header, unknown keys, wrong types and bad YAML', () => {
    const crlf = parseArticleMarkdown('\uFEFF---\r\ntitle: Hello\r\nlevel: "3"\r\ntags: [a, b]\r\n---\r\n\r\nBody\r\nline');
    assert.deepEqual(crlf.fields, { title: 'Hello', level: 3 });
    assert.equal(crlf.body, 'Body\nline');
    assert.deepEqual(crlf.ignoredKeys, ['tags']);

    const plain = parseArticleMarkdown('# Just text\n');
    assert.equal(plain.headerProblem, 'no_header');
    assert.equal(plain.body, '# Just text\n');
    assert.equal(parseArticleMarkdown('---\ntitle: x\nno closing fence').headerProblem, 'no_header');

    const wrong = parseArticleMarkdown('---\ntitle: [a]\nlevel: high\nsummary: 12\nlocation:\n---\nBody');
    assert.deepEqual(wrong.fields, { summary: '12' });
    assert.deepEqual(wrong.invalidKeys, ['title', 'level']);
    assert.equal(wrong.body, 'Body');

    for (const header of ['title: [unclosed', 'title: a\ntitle: b', '- a list']) {
      const bad = parseArticleMarkdown(`---\n${header}\n---\nBody`);
      assert.equal(bad.headerProblem, 'invalid_header', header);
      assert.equal(bad.body, 'Body');
    }
    assert.deepEqual(parseArticleMarkdown('---\n---\nBody'), { fields: {}, body: 'Body', ignoredKeys: [], invalidKeys: [], headerProblem: null });
  });

  it('rewrites only this app\'s upload paths in link, image and definition destinations', () => {
    const body = [
      `![a](/uploads/${ID}.png) [b](</uploads/${ID}.png> "t") [ref][r]`,
      '',
      `[r]: /uploads/${OTHER}.gif`,
      '',
      `\`![c](/uploads/${ID}.png)\` and text /uploads/${ID}.png`,
      '',
      '```',
      `![d](/uploads/${ID}.png)`,
      '```',
      `[e](https://elsewhere.example/uploads/${ID}.png) [f](/uploads/${ID}.svg) [g](/uploads/../x.png)`,
    ].join('\n');
    const out = absoluteUploadLinks(body, BASE);
    assert.equal(out, body
      .replace(`![a](/uploads/${ID}.png)`, `![a](${BASE}/uploads/${ID}.png)`)
      .replace(`[b](</uploads/${ID}.png>`, `[b](<${BASE}/uploads/${ID}.png>`)
      .replace(`[r]: /uploads/${OTHER}.gif`, `[r]: ${BASE}/uploads/${OTHER}.gif`));
    // And back: only links on this site's base.
    assert.equal(localUploadLinks(out, BASE), body);
    assert.equal(localUploadLinks(out, 'https://other.example'), out);
  });

  it('rewrites a linked image and its link, the common "click to enlarge" form, once each', () => {
    const body = `[![Map](/uploads/${ID}.png)](/uploads/${ID}.png) and [![Map](/uploads/${ID}.png)](/uploads/${OTHER}.png "t")`;
    const out = absoluteUploadLinks(body, BASE);
    assert.equal(out, `[![Map](${BASE}/uploads/${ID}.png)](${BASE}/uploads/${ID}.png) and [![Map](${BASE}/uploads/${ID}.png)](${BASE}/uploads/${OTHER}.png "t")`);
    assert.equal(localUploadLinks(out, BASE), body);
  });

  it('maps an absolute upload link on this site back to its path, and nothing else', () => {
    assert.equal(localUploadPath(`${BASE}/uploads/${ID}.png`, `${BASE}/`), `/uploads/${ID}.png`);
    assert.equal(localUploadPath(`${BASE}/uploads/${ID}.svg`, BASE), null);
    assert.equal(localUploadPath(`${BASE}/uploads/${ID}.png?x=1`, BASE), null);
    assert.equal(localUploadPath(`https://dispatch.example.evil/uploads/${ID}.png`, BASE), null);
    assert.equal(localUploadPath(`/uploads/${ID}.png`, BASE), null);
    assert.equal(exportBase(null, 'http://127.0.0.1:8084'), 'http://127.0.0.1:8084');
    assert.equal(exportBase('https://news.example/', 'http://x'), 'https://news.example');
  });

  it('names files after the release date and the title, unique within a ZIP', () => {
    assert.equal(articleFileName(article()), '2026-12-17-euclid-hub-opens-all-welcome.md');
    assert.equal(articleFileName(article({ title: 'Café crème à Euclid' })), '2026-12-17-cafe-creme-a-euclid.md');
    assert.equal(articleFileName(article({ title: 'ยูคลิด' })), `2026-12-17-article-${ID.slice(0, 8)}.md`);
    assert.equal(articleFileName(article({ title: 'x'.repeat(100) })).length, '2026-12-17-'.length + 60 + 3);
    assert.equal(articleFileName(article({ releaseDate: '' })), 'undated-euclid-hub-opens-all-welcome.md');
    assert.deepEqual(uniqueFileNames(['a.md', 'b.md', 'A.md', 'a.md', 'a-2.md']), ['a.md', 'b.md', 'A-2.md', 'a-3.md', 'a-2-2.md']);
  });
});
