import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BULK_ACTIONS, bulkTargets, canExport, countOutcomes, headerCheckbox, keepSelected, restoredScope, scopeHref, scopeOfView, scopeView, scopesFor,
} from './articleList';
import type { ManagedArticle } from './articles';
import { ariaSort, defaultOrder, isDefaultSort, nextSort } from './articleSort';
import { emptySearch } from './articleSearch';
import { viewFromSearch, viewHref } from './pages';

const article = (id: string, extra: Partial<ManagedArticle> = {}) =>
  ({ id, status: 'draft', deletedAt: null, author: { id: 'me', name: 'Me' }, actions: [], ...extra }) as unknown as ManagedArticle;

describe('the article list\'s scopes (#55, plan §15.3)', () => {
  it('offers each role its scopes, Published first', () => {
    assert.deepEqual(scopesFor(null), ['published']);
    assert.deepEqual(scopesFor('Reader'), ['published']);
    assert.deepEqual(scopesFor('Reporter'), ['published', 'mine']);
    assert.deepEqual(scopesFor('Editor'), ['published', 'mine', 'all']);
    assert.deepEqual(scopesFor('Chief Editor'), ['published', 'mine', 'all', 'deleted']);
  });

  it('keeps the former pages\' links as the scopes\' addresses (FE-4)', () => {
    for (const scope of ['published', 'mine', 'all', 'deleted'] as const) {
      assert.equal(scopeOfView(viewFromSearch(scopeHref(scope).replace(/^\//, ''))), scope);
      assert.equal(viewHref(scopeView(scope)), scopeHref(scope));
    }
    assert.equal(scopeHref('mine'), '?page=my-articles');
    assert.equal(scopeOfView({ kind: 'search', filters: emptySearch() }), 'published');
    assert.equal(scopeOfView({ kind: 'page', page: 'images' }), null);
    assert.equal(scopeOfView({ kind: 'article', id: 'x' }), null);
  });

  it('falls back to Published for a remembered scope the reader may no longer use', () => {
    assert.equal(restoredScope('deleted', 'Chief Editor'), 'deleted');
    assert.equal(restoredScope('deleted', 'Editor'), 'published');
    assert.equal(restoredScope('mine', null), 'published');
  });
});

describe('the article list\'s selection (#55)', () => {
  it('counts which selected articles each bulk action applies to', () => {
    const targets = bulkTargets([
      article('a', { actions: ['submit', 'delete'] }), article('b', { actions: ['delete', 'unpublish'] }), article('c', { actions: ['edit'] }),
    ]);
    assert.deepEqual(Object.keys(targets), [...BULK_ACTIONS]);
    assert.deepEqual(targets.submit.map((item) => item.id), ['a']);
    assert.deepEqual(targets.delete.map((item) => item.id), ['a', 'b']);
    assert.deepEqual(targets.restore, []);
  });

  it('exports one\'s own articles and published ones, never deleted ones', () => {
    assert.equal(canExport(article('a'), 'me'), true);
    assert.equal(canExport(article('a', { author: { id: 'other', name: 'O' } }), 'me'), false);
    assert.equal(canExport(article('a', { author: { id: 'other', name: 'O' }, status: 'published' }), 'me'), true);
    assert.equal(canExport(article('a', { deletedAt: '2026-01-01T00:00:00.000Z' }), 'me'), false);
  });

  it('counts the outcomes, keeps the selection to rows still listed, and states the header checkbox', () => {
    assert.deepEqual(countOutcomes(['done', 'done', 'conflict', 'failed', 'done']), { done: 3, conflict: 1, failed: 1 });
    assert.deepEqual([...keepSelected(new Set(['a', 'b', 'x']), ['a', 'b', 'c'])], ['a', 'b']);
    assert.deepEqual(headerCheckbox(new Set(), ['a', 'b']), { checked: false, indeterminate: false });
    assert.deepEqual(headerCheckbox(new Set(['a']), ['a', 'b']), { checked: false, indeterminate: true });
    assert.deepEqual(headerCheckbox(new Set(['a', 'b']), ['a', 'b']), { checked: true, indeterminate: false });
    assert.deepEqual(headerCheckbox(new Set(), []), { checked: false, indeterminate: false });
  });
});

describe('sorting (#55)', () => {
  it('starts each column at its default direction and turns the sorted one round', () => {
    assert.equal(defaultOrder('date'), 'desc');
    assert.equal(defaultOrder('title'), 'asc');
    assert.deepEqual(nextSort({ sort: 'date', order: 'desc' }, 'date'), { sort: 'date', order: 'asc' });
    assert.deepEqual(nextSort({ sort: 'date', order: 'asc' }, 'title'), { sort: 'title', order: 'asc' });
    assert.deepEqual(nextSort({ sort: 'title', order: 'asc' }, 'title'), { sort: 'title', order: 'desc' });
    assert.equal(isDefaultSort({ sort: 'date', order: 'desc' }), true);
    assert.equal(isDefaultSort({ sort: 'date', order: 'asc' }), false);
  });

  it('puts aria-sort on the sorted column only', () => {
    assert.equal(ariaSort({ sort: 'title', order: 'asc' }, 'title'), 'ascending');
    assert.equal(ariaSort({ sort: 'title', order: 'desc' }, 'title'), 'descending');
    assert.equal(ariaSort({ sort: 'title', order: 'desc' }, 'date'), undefined);
  });
});
