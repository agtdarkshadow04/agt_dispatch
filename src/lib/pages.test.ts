import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { articleHref, pageFromSearch, pageHref, viewFromSearch, viewHref, writeHref } from './pages';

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
    for (const page of ['my-articles', 'review', 'deletions', 'deleted', 'images'] as const) {
      assert.deepEqual(viewFromSearch(pageHref(page)), { kind: 'page', page });
    }
    assert.deepEqual(viewFromSearch('?page=write'), { kind: 'write', id: null });
    assert.deepEqual(viewFromSearch(`?page=write&id=${id}`), { kind: 'write', id });
    assert.equal(writeHref(null), '?page=write');
    assert.equal(viewHref({ kind: 'write', id }), `?page=write&id=${id}`);
  });
});
