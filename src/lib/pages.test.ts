import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pageFromSearch, pageHref } from './pages';

describe('pages (FE-4)', () => {
  it('reads and writes ?page=login', () => {
    assert.equal(pageHref('login'), '?page=login');
    assert.equal(pageFromSearch('?page=login'), 'login');
    assert.equal(pageFromSearch('?page=other'), null);
    assert.equal(pageFromSearch(''), null);
  });
});
