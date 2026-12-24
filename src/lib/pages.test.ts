import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyFilters as emptySearch } from './articleList';
import {
  articleHref, authorHref, dialogOfView, pageFromSearch, pageHref, searchHref, viewFromSearch, viewHref, writeHref,
} from './pages';

describe('pages (FE-4)', () => {
  it('reads and writes ?page=login and ?page=categories', () => {
    assert.equal(pageHref('login'), '?page=login');
    assert.equal(pageFromSearch('?page=login'), 'login');
    assert.equal(pageFromSearch('?page=categories'), 'categories');
    assert.equal(pageFromSearch('?page=other'), null);
    assert.equal(pageFromSearch(''), null);
  });

  it('reads and writes ?article=<id>', () => {
    const id = '5f0c3a1e-2b4d-4c6e-8f10-123456789abc';
    assert.equal(articleHref(id), `?article=${id}`);
    assert.deepEqual(viewFromSearch(`?article=${id}`), { kind: 'article', id });
    assert.deepEqual(viewFromSearch('?page=categories'), { kind: 'page', page: 'categories' });
    assert.deepEqual(viewFromSearch('?page=nope'), { kind: 'home' });
    assert.equal(viewHref({ kind: 'home' }), '/');
    assert.equal(viewHref({ kind: 'article', id }), `?article=${id}`);
  });

  it('reads and writes the writing pages (#8) and My images (#9)', () => {
    const id = '5f0c3a1e-2b4d-4c6e-8f10-123456789abc';
    for (const page of ['images'] as const) {
      assert.deepEqual(viewFromSearch(pageHref(page)), { kind: 'page', page });
    }
    assert.deepEqual(viewFromSearch('?page=write'), { kind: 'write', id: null });
    assert.deepEqual(viewFromSearch(`?page=write&id=${id}`), { kind: 'write', id });
    assert.equal(writeHref(null), '?page=write');
    assert.equal(viewHref({ kind: 'write', id }), `?page=write&id=${id}`);
  });

  it('reads and writes search with its filters, statistics and author pages (#10)', () => {
    const id = '5f0c3a1e-2b4d-4c6e-8f10-123456789abc';
    assert.equal(searchHref(emptySearch()), '/');
    const filters = { ...emptySearch(), q: 'first contact & more', from: '3000-01-01', category: id };
    const href = searchHref(filters);
    assert.equal(href, `?page=search&q=first+contact+%26+more&from=3000-01-01&category=${id}`);
    assert.deepEqual(viewFromSearch(href), { kind: 'search', filters });
    assert.equal(viewHref({ kind: 'search', filters }), href);
    assert.deepEqual(viewFromSearch('?page=search&q=+x+'), { kind: 'search', filters: { ...emptySearch(), q: ' x ' } });
    assert.deepEqual(viewFromSearch('?page=stats'), { kind: 'page', page: 'stats' });
    assert.equal(authorHref(id), `?author=${id}`);
    assert.deepEqual(viewFromSearch(`?author=${id}`), { kind: 'author', id });
    assert.equal(viewHref({ kind: 'author', id }), `?author=${id}`);
  });

  it('opens the header dialogs from the former pages\' links (#55)', () => {
    assert.deepEqual(dialogOfView(viewFromSearch('?page=categories')), { kind: 'categories' });
    assert.deepEqual(dialogOfView(viewFromSearch('?page=stats')), { kind: 'stats' });
    for (const search of ['', '?page=my-articles', '?page=review', '?page=write', '?page=search&q=x', '?article=x']) {
      assert.equal(dialogOfView(viewFromSearch(search)), null, search);
    }
  });

  it('turns the former list pages into filters of the article list (#55, plan §15.3)', () => {
    const filters = emptySearch();
    assert.deepEqual(viewFromSearch('?page=my-articles'), { kind: 'search', filters: { ...filters, author: 'me' } });
    assert.deepEqual(viewFromSearch('?page=all-articles'), { kind: 'search', filters });
    assert.deepEqual(viewFromSearch('?page=deleted'), { kind: 'search', filters: { ...filters, status: 'deleted' } });
    assert.deepEqual(viewFromSearch('?page=review'), { kind: 'search', filters: { ...filters, status: 'submitted,proposed' } });
    assert.deepEqual(viewFromSearch('?page=deletions'), { kind: 'search', filters: { ...filters, status: 'deletion_requested' } });
    const href = searchHref({ status: 'draft,submitted', author: 'me' });
    assert.equal(href, '?page=search&status=draft%2Csubmitted&author=me');
    assert.deepEqual(viewFromSearch(href), { kind: 'search', filters: { ...filters, status: 'draft,submitted', author: 'me' } });
  });
});
