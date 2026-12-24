import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BULK_ACTIONS, activeFilterCount, allowedFilters, bulkTargets, canExport, countOutcomes, emptyFilters, hasListFilters, headerCheckbox,
  isModeration, keepSelected, legacyPageFilters, moderationFilters, statusesFor, statusesOf, statusText, staysListed,
  toggleModeration,
} from './articleList';
import type { ManagedArticle } from './articles';
import { ariaSort, defaultOrder, isDefaultSort, nextSort } from './articleSort';
import { searchHref, viewFromSearch, viewHref } from './pages';

const article = (id: string, extra: Partial<ManagedArticle> = {}) =>
  ({ id, status: 'draft', deletedAt: null, author: { id: 'me', name: 'Me' }, actions: [], revision: null, deletionRequest: null, ...extra }) as unknown as ManagedArticle;

describe('the article list\'s filters (#55, plan §15.3)', () => {
  it('offers each role its statuses', () => {
    assert.deepEqual(statusesFor(null), []);
    assert.deepEqual(statusesFor('Reader'), []);
    assert.deepEqual(statusesFor('Reporter'), ['draft', 'submitted', 'changes_requested', 'rejected', 'scheduled', 'published', 'unpublished']);
    assert.deepEqual(statusesFor('Editor').slice(-1), ['proposed']);
    assert.deepEqual(statusesFor('Chief Editor').slice(-3), ['proposed', 'deletion_requested', 'deleted']);
  });

  it('reads statuses in the filter\'s order, each once, known ones only', () => {
    assert.deepEqual(statusesOf('deleted, draft,nonsense,draft'), ['draft', 'deleted']);
    assert.equal(statusText(['deleted', 'submitted']), 'submitted,deleted');
    assert.deepEqual(statusesOf(''), []);
  });

  it('drops what the reader\'s role does not get', () => {
    const asked = { ...emptyFilters(), status: 'draft,proposed,deleted', author: 'me', q: 'x' };
    assert.deepEqual(allowedFilters(asked, 'Editor'), { ...asked, status: 'draft,proposed' });
    assert.deepEqual(allowedFilters(asked, 'Reader'), { ...asked, status: '', author: '' });
    assert.deepEqual(allowedFilters(asked, null), { ...asked, status: '', author: '' });
  });

  it('counts the active filters for the badge; words have their own field', () => {
    assert.equal(activeFilterCount(emptyFilters()), 0);
    assert.equal(activeFilterCount({ ...emptyFilters(), q: 'words', from: '2026-01-01', status: 'draft,submitted', author: 'me' }), 4);
    assert.equal(hasListFilters({ ...emptyFilters(), q: 'words' }), true);
  });

  it('sends Moderation to what waits for the member', () => {
    assert.equal(moderationFilters('Editor').status, 'submitted,proposed');
    assert.equal(moderationFilters('Chief Editor').status, 'submitted,proposed,deletion_requested');
  });

  it('turns the toolbar\'s Moderation on and off again (#60)', () => {
    const editor = moderationFilters('Editor');
    assert.equal(isModeration(emptyFilters(), 'Editor'), false);
    assert.equal(isModeration(editor, 'Editor'), true);
    // Any order of the same statuses, narrowed by words, is still Moderation; another status set or Author: Me is not.
    assert.equal(isModeration({ ...editor, status: 'proposed,submitted', q: 'calypso' }, 'Editor'), true);
    assert.equal(isModeration({ ...editor, status: 'submitted' }, 'Editor'), false);
    assert.equal(isModeration({ ...editor, author: 'me' }, 'Editor'), false);
    // A Chief Editor's Moderation includes deletion requests.
    assert.equal(isModeration(editor, 'Chief Editor'), false);
    assert.equal(isModeration(moderationFilters('Chief Editor'), 'Chief Editor'), true);
    assert.deepEqual(toggleModeration({ ...emptyFilters(), q: 'old', category: 'c' }, 'Editor'), editor);
    assert.deepEqual(toggleModeration({ ...editor, q: 'calypso' }, 'Editor'), { ...emptyFilters(), q: 'calypso' });
  });

  it('keeps the former list pages\' links (FE-4)', () => {
    assert.deepEqual(viewFromSearch('?page=my-articles'), { kind: 'search', filters: { ...emptyFilters(), author: 'me' } });
    assert.deepEqual(viewFromSearch('?page=deleted'), { kind: 'search', filters: { ...emptyFilters(), status: 'deleted' } });
    assert.deepEqual(viewFromSearch('?page=review'), { kind: 'search', filters: { ...emptyFilters(), status: 'submitted,proposed' } });
    assert.deepEqual(viewFromSearch('?page=deletions'), { kind: 'search', filters: { ...emptyFilters(), status: 'deletion_requested' } });
    assert.deepEqual(legacyPageFilters('all-articles'), emptyFilters());
    assert.equal(legacyPageFilters('images'), null);
    assert.equal(searchHref(emptyFilters()), '/');
    const filtered = { ...emptyFilters(), status: 'draft,submitted', author: 'me', q: 'eissentam' };
    assert.equal(searchHref(filtered), '?page=search&q=eissentam&status=draft%2Csubmitted&author=me');
    assert.deepEqual(viewFromSearch(viewHref({ kind: 'search', filters: filtered })), { kind: 'search', filters: filtered });
  });

  it('keeps a changed article listed only while it matches the Status filter', () => {
    const filters = (status: string) => ({ ...emptyFilters(), status });
    assert.equal(staysListed(article('a', { status: 'submitted' }), filters('')), true);
    assert.equal(staysListed(article('a', { status: 'published' }), filters('submitted')), false);
    assert.equal(staysListed(article('a', { status: 'published', revision: { status: 'submitted' } as ManagedArticle['revision'] }), filters('submitted,proposed')), true);
    assert.equal(staysListed(article('a', { deletedAt: '2026-01-01T00:00:00.000Z' }), filters('')), false);
    assert.equal(staysListed(article('a', { deletedAt: '2026-01-01T00:00:00.000Z' }), filters('deleted')), true);
    assert.equal(staysListed(article('a', { status: 'published', deletionRequest: { status: 'open' } as ManagedArticle['deletionRequest'] }), filters('deletion_requested')), true);
    const returned = { status: 'changes_requested' } as ManagedArticle['revision'];
    assert.equal(staysListed(article('a', { status: 'published', revision: returned }), filters('changes_requested')), true,
      'a published article whose proposed edit was sent back, as the server lists it');
    assert.equal(staysListed(article('a', { status: 'published', revision: returned, deletionRequest: { status: 'open' } as ManagedArticle['deletionRequest'] }),
      filters('changes_requested')), true, 'still there once its deletion is requested');
    assert.equal(staysListed(article('a', { status: 'changes_requested' }), filters('changes_requested')), true);
    assert.equal(staysListed(article('a', { status: 'published', revision: { status: 'submitted' } as ManagedArticle['revision'] }), filters('changes_requested')), false);
    assert.equal(staysListed(article('a', { status: 'unpublished', revision: returned }), filters('changes_requested')), false);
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
