import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { changedFields, lineDiff } from './diff';

describe('proposed edits (#8)', () => {
  it('diffs lines in order: kept, removed and added', () => {
    assert.deepEqual(lineDiff('one\ntwo\nthree', 'one\n2\nthree\nfour'), [
      { kind: 'same', text: 'one' }, { kind: 'removed', text: 'two' }, { kind: 'added', text: '2' },
      { kind: 'same', text: 'three' }, { kind: 'added', text: 'four' },
    ]);
    assert.deepEqual(lineDiff('same', 'same'), [{ kind: 'same', text: 'same' }]);
  });

  it('lists the changed fields in the form\'s order', () => {
    const published = { title: 'A', summary: '', body: 'Text', location: 'Eissentam' };
    assert.deepEqual(changedFields(published, { ...published, location: 'Euclid', title: 'B' }), ['title', 'location']);
    assert.deepEqual(changedFields(published, published), []);
  });
});
