import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { importBases, isMarkdownName, planImport, readImportBytes } from './articleImport';
import type { ImportContext } from './articleImport';
import { articleToMarkdown } from './articleMarkdown';

const ID = '0b6f3c1e-8a2d-4c7e-9f10-2a3b4c5d6e7f';
const COVER = '1c7f4d2f-9b3e-4d8f-8a21-3b4c5d6e7f80';
const CATEGORY = { id: '2d8f5e3a-0c4f-4e9a-9b32-4c5d6e7f8091', name: 'Exploration' };
const NEWS = { id: '3e9a6f4b-1d5a-4fab-8c43-5d6e7f809102', name: 'News' };
const CIV = { id: '4fab7a5c-2e6b-4abc-9d54-6e7f80910213', name: 'Galactic Hub' };

const context = (overrides: Partial<ImportContext> = {}): ImportContext => ({
  categories: [NEWS, CATEGORY], civilizations: [CIV], fallbackCategory: NEWS, maxLevel: 2,
  bases: importBases('https://news.example/', 'http://127.0.0.1:8084'), today: '2026-12-18', ...overrides,
});

const codes = (notes: { code: string }[]) => notes.map((note) => note.code);

describe('the Markdown import (#33)', () => {
  it('turns an exported article back into the fields it was made from, as a draft of the importer', () => {
    const text = articleToMarkdown({
      id: ID, title: 'Hub opens: "all welcome"', summary: 'Open to all.', body: `![Map](/uploads/${ID}.png)\n\n[Rules](https://x.example/r)\n`,
      releaseDate: '2026-12-01', location: 'Euclid', category: { name: 'Exploration' }, civilization: { name: 'Galactic Hub' }, level: 1,
      cover: { url: `/uploads/${COVER}.webp`, alt: 'The hub' }, author: { name: 'Someone Else' }, publishedAt: '2026-12-01T10:00:00.000Z',
    }, 'https://news.example');
    const plan = planImport('2026-12-01-hub-opens.md', text, context());
    assert.deepEqual(plan.fields, {
      title: 'Hub opens: "all welcome"', summary: 'Open to all.', body: `![Map](/uploads/${ID}.png)\n\n[Rules](https://x.example/r)\n`,
      releaseDate: '2026-12-01', location: 'Euclid', categoryId: CATEGORY.id, civilizationId: CIV.id, suggestedLevel: 1,
      coverUploadId: COVER, coverUrl: '', coverAlt: 'The hub',
    });
    assert.deepEqual(plan.problems, []);
    // The author and the publication date are the export's only: not imported, with a notice.
    assert.deepEqual(plan.notices, [{ code: 'ignoredKeys', params: { keys: 'author, published' } }]);
  });

  it('matches names ignoring case, and lists every change it makes', () => {
    const text = [
      '---', 'title: Survey', 'category: exploration', 'civilization: galactic hub', 'releaseDate: 2026-12-02', 'level: 4', 'mood: sunny', '---', '', 'Body.',
    ].join('\n');
    const plan = planImport('a.md', text, context());
    assert.equal(plan.fields?.categoryId, CATEGORY.id);
    assert.equal(plan.fields?.civilizationId, CIV.id);
    // Level 4 is above the importer's level 2.
    assert.equal(plan.fields?.suggestedLevel, 2);
    assert.deepEqual(codes(plan.notices), ['ignoredKeys', 'levelCapped']);
    assert.deepEqual(plan.notices[1].params, { level: 4, max: 2 });

    const unknown = planImport('b.md', '---\ncategory: Gossip\ncivilization: Nowhere\nlevel: 9\n---\nBody', context());
    assert.equal(unknown.fields?.categoryId, NEWS.id);
    assert.equal(unknown.fields?.civilizationId, null);
    assert.equal(unknown.fields?.suggestedLevel, 0);
    assert.equal(unknown.fields?.releaseDate, '2026-12-18');
    assert.deepEqual(codes(unknown.notices), ['categoryUnknown', 'civilizationUnknown', 'dateMissing']);
    assert.deepEqual(unknown.notices[0].params, { name: 'Gossip', fallback: 'News' });
    assert.deepEqual(unknown.problems, [{ code: 'invalidValue', params: { key: 'level' } }]);

    // A level below 0 is left out the same way, not refused with the whole file.
    const negative = planImport('c.md', '---\ntitle: Below\nlevel: -1\n---\nBody', context());
    assert.equal(negative.fields?.suggestedLevel, 0);
    assert.deepEqual(negative.problems, [{ code: 'invalidValue', params: { key: 'level' } }]);
  });

  it('imports a file without a header, or with an unreadable one, as a draft of its text', () => {
    const plain = planImport('notes.md', '# Notes\n\nJust text.', context());
    assert.equal(plain.fields?.title, '');
    assert.equal(plain.fields?.body, '# Notes\n\nJust text.');
    assert.deepEqual(codes(plain.notices), ['noHeader', 'categoryMissing', 'dateMissing']);
    const broken = planImport('broken.md', '---\ntitle: [unclosed\n---\nText', context());
    assert.equal(broken.fields?.body, 'Text');
    assert.deepEqual(codes(broken.problems), ['invalidHeader']);
    const typed = planImport('typed.md', '---\ntitle:\n  - a\n  - b\nlevel: high\n---\nText', context());
    assert.deepEqual(typed.problems, [{ code: 'invalidValue', params: { key: 'title' } }, { code: 'invalidValue', params: { key: 'level' } }]);
  });

  it('keeps https covers, turns this site\'s images back into uploads and drops any other cover', () => {
    const cover = (value: string) => planImport('c.md', `---\ncover: ${value}\ncoverAlt: Alt\n---\nBody`, context());
    assert.deepEqual([cover('https://images.example/a.png').fields?.coverUrl, cover('https://images.example/a.png').fields?.coverUploadId], ['https://images.example/a.png', null]);
    assert.equal(cover(`http://127.0.0.1:8084/uploads/${COVER}.gif`).fields?.coverUploadId, COVER);
    for (const value of ['http://images.example/a.png', 'javascript:alert(1)', `/uploads/${COVER}.gif`]) {
      const plan = cover(value);
      assert.deepEqual([plan.fields?.coverUrl, plan.fields?.coverUploadId, plan.fields?.coverAlt], ['', null, ''], value);
      assert.deepEqual(codes(plan.problems), ['coverDropped'], value);
    }
    // Links to another site's uploads stay as they are.
    const other = planImport('o.md', `![x](https://other.example/uploads/${ID}.png)`, context());
    assert.equal(other.fields?.body, `![x](https://other.example/uploads/${ID}.png)`);
  });

  it('refuses a file the draft rules refuse, with the field errors, and files that are not Markdown text', () => {
    const long = planImport('long.md', `---\ntitle: ${'x'.repeat(151)}\n---\nBody`, context());
    assert.equal(long.fields, null);
    assert.deepEqual(long.fieldErrors.map((error) => `${error.field}:${error.code}`), ['title:too_long']);
    assert.ok(isMarkdownName('A.MD') && isMarkdownName('b.markdown') && !isMarkdownName('c.txt') && !isMarkdownName('md'));
    assert.deepEqual(readImportBytes(new TextEncoder().encode('Héllo')), { text: 'Héllo' });
    assert.deepEqual(readImportBytes(new Uint8Array([0x48, 0x00])), { problem: { code: 'notText' } });
    assert.deepEqual(readImportBytes(new Uint8Array([0xff, 0xfe, 0x41])), { problem: { code: 'notText' } });
    assert.deepEqual(readImportBytes(new Uint8Array(1024 * 1024 + 1)), { problem: { code: 'tooLarge', params: { max: '1 MiB' } } });
    assert.deepEqual(importBases(null, 'http://localhost:8084/'), ['http://localhost:8084']);
    assert.deepEqual(importBases('http://localhost:8084', 'http://localhost:8084'), ['http://localhost:8084']);
  });
});
