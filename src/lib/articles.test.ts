import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agtDate, articleSummary, daysBefore, formatMonth, formatTimestamp, isIsoDate, monthRange, markdownToText, utcToday } from './articles';
import { categoryNameError, validateArticleInput } from './validation';

const UUID = '5f0c3a1e-2b4d-4c6e-8f10-123456789abc';
const complete = { title: 'A title', body: 'Body', releaseDate: '2026-07-12', categoryId: UUID };

describe('dates (plan §5.1)', () => {
  it('writes the AGT date as the Earth year + 1716, then the day and the month', () => {
    assert.equal(agtDate('2026-07-12'), '3742.12.07');
    assert.equal(agtDate('2025-01-02'), '3741.02.01');
    assert.equal(agtDate('not a date'), '');
  });

  it('checks real calendar dates and counts UTC days', () => {
    assert.ok(isIsoDate('2024-02-29'));
    assert.ok(!isIsoDate('2026-02-29'));
    assert.ok(!isIsoDate('2026-1-01'));
    assert.equal(daysBefore('2026-03-01', 1), '2026-02-28');
    assert.equal(daysBefore('2026-01-01', 0), '2026-01-01');
    assert.equal(utcToday(new Date('2026-05-04T23:59:59Z')), '2026-05-04');
  });
});

describe('release months (#10)', () => {
  it('names a month in the reader\'s language and gives its first and last day', () => {
    assert.equal(formatMonth('3001-03', 'en'), 'March 3001');
    assert.equal(formatMonth('3001-03', 'fr'), 'mars 3001');
    assert.equal(formatMonth('nope', 'en'), 'nope');
    assert.deepEqual(monthRange('3001-03'), { from: '3001-03-01', to: '3001-03-31' });
    assert.deepEqual(monthRange('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
    assert.deepEqual(monthRange('2023-02'), { from: '2023-02-01', to: '2023-02-28' });
    assert.deepEqual(monthRange('2026-12'), { from: '2026-12-01', to: '2026-12-31' });
  });
});

describe('timestamps (I18N-5)', () => {
  it('writes a timestamp at the reader\'s offset in their language', () => {
    assert.equal(formatTimestamp('2026-07-12T23:30:00.000Z', 'en-GB', 60), '13 Jul 2026, 00:30');
    assert.equal(formatTimestamp('not a time', 'en', 0), 'not a time');
  });
});

describe('summaries (plan §5.1)', () => {
  it('keeps the article\'s own summary', () => {
    assert.equal(articleSummary('  Own summary ', 'Body'), 'Own summary');
  });

  it('falls back to the body without Markdown, cut at a word boundary', () => {
    assert.equal(markdownToText('# Title\n\n> A *quote* with ![image](a.png) and [a link](https://x.y)\n\n- item'), 'Title A quote with and a link item');
    assert.equal(markdownToText('<b>raw</b> | cell |'), 'raw cell');
    const long = Array.from({ length: 100 }, (_, index) => `word${index}`).join(' ');
    const summary = articleSummary('', long, 50);
    assert.ok([...summary].length <= 50);
    assert.ok(summary.endsWith('…'));
    assert.ok(long.startsWith(summary.slice(0, -1)));
    assert.equal(articleSummary('', 'Short **body**.'), 'Short body.');
  });
});

describe('validateArticleInput (plan §5.1)', () => {
  it('accepts a complete article, trimming everything but the body', () => {
    const result = validateArticleInput({ ...complete, title: '  A title ', body: '  Body\n', location: ' Euclid ', categoryId: UUID.toUpperCase() });
    assert.ok(result.ok);
    assert.deepEqual(result.value, {
      title: 'A title', summary: '', body: '  Body\n', releaseDate: '2026-07-12', location: 'Euclid', categoryId: UUID,
      civilizationId: null, suggestedLevel: 0, coverUploadId: null, coverUrl: '', coverAlt: '',
    });
  });

  it('takes a cover image as an upload or an https: URL, with its alt text once submitted (#9, A11Y-3)', () => {
    const codes = (raw: Record<string, unknown>, draft = false) => {
      const result = validateArticleInput({ ...complete, ...raw }, { draft });
      return result.ok ? [] : result.errors.map((error) => `${error.field}:${error.code}`);
    };
    const upload = validateArticleInput({ ...complete, coverUploadId: UUID.toUpperCase(), coverAlt: ' A map ' });
    assert.ok(upload.ok);
    assert.equal(upload.value.coverUploadId, UUID);
    assert.equal(upload.value.coverAlt, 'A map');
    const url = validateArticleInput({ ...complete, coverUrl: 'https://images.example.com/a.png', coverAlt: 'A map' });
    assert.ok(url.ok);
    assert.equal(url.value.coverUrl, 'https://images.example.com/a.png');
    // Alt text without a cover is dropped; a draft may leave it out for now.
    const altOnly = validateArticleInput({ ...complete, coverAlt: 'Nothing' });
    assert.ok(altOnly.ok);
    assert.equal(altOnly.value.coverAlt, '');
    assert.deepEqual(codes({ coverUploadId: UUID, coverAlt: 'x' }, true), []);
    assert.deepEqual(codes({ coverUploadId: UUID }, true), []);
    assert.deepEqual(codes({ coverUploadId: UUID }), ['coverAlt:required']);
    assert.deepEqual(codes({ coverUploadId: 'nope', coverAlt: 'x' }), ['coverUploadId:invalid_format']);
    assert.deepEqual(codes({ coverUrl: 'http://images.example.com/a.png', coverAlt: 'x' }), ['coverUrl:invalid_format']);
    assert.deepEqual(codes({ coverUrl: 'javascript:alert(1)', coverAlt: 'x' }), ['coverUrl:invalid_format']);
    assert.deepEqual(codes({ coverUrl: '/uploads/a.png', coverAlt: 'x' }), ['coverUrl:invalid_format']);
    assert.deepEqual(codes({ coverUrl: `https://a.example/${'x'.repeat(2000)}`, coverAlt: 'x' }), ['coverUrl:too_long']);
    // 520 characters as typed, 3020 once percent-encoded: the limit is on the address as stored.
    assert.deepEqual(codes({ coverUrl: `https://example.com/${'é'.repeat(500)}`, coverAlt: 'x' }), ['coverUrl:too_long']);
    const encoded = validateArticleInput({ ...complete, coverUrl: `https://example.com/${'é'.repeat(300)}`, coverAlt: 'x' });
    assert.ok(encoded.ok && encoded.value.coverUrl.length <= 2000);
    assert.deepEqual(codes({ coverUploadId: UUID, coverUrl: 'https://a.example/a.png', coverAlt: 'x' }), ['coverUrl:not_allowed']);
    assert.deepEqual(codes({ coverUrl: 'https://a.example/a.png', coverAlt: 'x'.repeat(301) }), ['coverAlt:too_long']);
    assert.deepEqual(codes({ coverUrl: 'https://a.example/a.png', coverAlt: 'two\nlines' }), ['coverAlt:invalid_format']);
  });

  it('requires the title, body, date and category; a draft only the date and category', () => {
    const result = validateArticleInput({});
    assert.ok(!result.ok);
    assert.deepEqual(result.errors.map((error) => [error.field, error.code]),
      [['title', 'required'], ['body', 'required'], ['releaseDate', 'required'], ['categoryId', 'required']]);
    const draft = validateArticleInput({}, { draft: true });
    assert.ok(!draft.ok);
    assert.deepEqual(draft.errors.map((error) => [error.field, error.code]), [['releaseDate', 'required'], ['categoryId', 'required']]);
    assert.ok(validateArticleInput({ releaseDate: complete.releaseDate, categoryId: complete.categoryId }, { draft: true }).ok);
  });

  it('refuses unknown fields, long or multi-line text, wrong dates, IDs and levels', () => {
    const codes = (raw: Record<string, unknown>) => {
      const result = validateArticleInput({ ...complete, ...raw });
      return result.ok ? [] : result.errors.map((error) => `${error.field}:${error.code}`);
    };
    assert.deepEqual(codes({ status: 'published' }), ['status:not_allowed']);
    assert.deepEqual(codes({ title: 'x'.repeat(151) }), ['title:too_long']);
    assert.deepEqual(codes({ title: 'two\nlines' }), ['title:invalid_format']);
    assert.deepEqual(codes({ summary: 'x'.repeat(301) }), ['summary:too_long']);
    assert.deepEqual(codes({ location: 'a\nb' }), ['location:invalid_format']);
    assert.deepEqual(codes({ releaseDate: '2026-02-30' }), ['releaseDate:invalid_format']);
    assert.deepEqual(codes({ categoryId: 'nope' }), ['categoryId:invalid_format']);
    assert.deepEqual(codes({ civilizationId: 'nope' }), ['civilizationId:invalid_format']);
    assert.deepEqual(codes({ suggestedLevel: 6 }), ['suggestedLevel:out_of_range']);
    assert.deepEqual(codes({ suggestedLevel: 1.5 }), ['suggestedLevel:out_of_range']);
    assert.deepEqual(codes({ body: 'Lines\n\tand tabs' }), []);
  });
});

describe('categoryNameError (plan §5.3)', () => {
  it('needs 1–40 characters without control characters', () => {
    assert.equal(categoryNameError(' Lore '), null);
    assert.equal(categoryNameError('  ')?.code, 'required');
    assert.equal(categoryNameError('x'.repeat(41))?.code, 'too_long');
    assert.equal(categoryNameError('ü'.repeat(40)), null, 'counts code points');
    assert.equal(categoryNameError('a\nb')?.code, 'invalid_format');
  });
});
