import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { articleHref, pageFromSearch, pageHref, viewFromSearch, viewHref } from './pages';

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
});
