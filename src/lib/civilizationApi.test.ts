import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fetchReason, filterCivilizations, idsToChange } from './civilizationApi';
import type { AdminCivilization } from './civilizationApi';

const civ = (name: string, over: Partial<AdminCivilization> = {}): AdminCivilization =>
  ({ id: name, name, source: 'sync', selected: false, listed: true, isNew: false, lastSeenAt: null, inUse: false, ...over });

const items = [
  civ('Alliance of Galactic Travellers', { source: 'seed', selected: true }),
  civ('Fülkwinn Empire', { isNew: true }),
  civ('Old Guard', { source: 'seed', selected: true, listed: false }),
  civ('Intergalactic systems of anarchy, IOSA'),
];
const names = (list: AdminCivilization[]) => list.map((item) => item.name);

describe('filterCivilizations', () => {
  it('matches part of a name, ignoring case and spaces at either end, keeping the list order', () => {
    assert.deepEqual(names(filterCivilizations(items, '', 'all')), names(items));
    assert.deepEqual(names(filterCivilizations(items, '  GALACTIC ', 'all')), ['Alliance of Galactic Travellers', 'Intergalactic systems of anarchy, IOSA']);
    assert.deepEqual(names(filterCivilizations(items, 'FÜLK', 'all')), ['Fülkwinn Empire']);
    assert.deepEqual(names(filterCivilizations(items, 'y, i', 'all')), ['Intergalactic systems of anarchy, IOSA']);
    assert.deepEqual(filterCivilizations(items, 'nothing', 'all'), []);
  });

  it('shows the selected, the unselected, the new or the no longer listed entries', () => {
    assert.deepEqual(names(filterCivilizations(items, '', 'selected')), ['Alliance of Galactic Travellers', 'Old Guard']);
    assert.deepEqual(names(filterCivilizations(items, '', 'unselected')), ['Fülkwinn Empire', 'Intergalactic systems of anarchy, IOSA']);
    assert.deepEqual(names(filterCivilizations(items, '', 'new')), ['Fülkwinn Empire']);
    assert.deepEqual(names(filterCivilizations(items, '', 'unlisted')), ['Old Guard']);
    assert.deepEqual(names(filterCivilizations(items, 'guard', 'unselected')), []);
  });
});

describe('idsToChange', () => {
  it('names only the entries not already in the wanted state', () => {
    assert.deepEqual(idsToChange(items, true), ['Fülkwinn Empire', 'Intergalactic systems of anarchy, IOSA']);
    assert.deepEqual(idsToChange(items, false), ['Alliance of Galactic Travellers', 'Old Guard']);
    assert.deepEqual(idsToChange([], true), []);
  });
});

describe('fetchReason', () => {
  it('keeps the HTTP status and names every FET-6 code', () => {
    assert.deepEqual(fetchReason('http_503'), { key: 'http', status: '503' });
    for (const code of ['timeout', 'network', 'too_large', 'media_type', 'invalid_text', 'invalid_entries'] as const) assert.deepEqual(fetchReason(code), { key: code });
    assert.deepEqual(fetchReason('http_5'), { key: 'other' });
    assert.deepEqual(fetchReason('restored'), { key: 'other' });
  });
});
