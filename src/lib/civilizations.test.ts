import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { DIRECTORY_MAX_ENTRIES, readCivilizationDirectory } from './civilizations';

// The AGT civilization directory's CSV (#11, plan §5.3, FET-3). The fixture is a cut of the directory as it served it
// in 2026-12: a quoted `Civilization Name` header, every cell quoted, LF rows, no final line break.
const FIXTURE = readFileSync('tests/fixtures/civilizations/civilizations.csv', 'utf8');

describe('readCivilizationDirectory', () => {
  it('reads the directory as it serves it, names kept as written', () => {
    const entries = readCivilizationDirectory(FIXTURE);
    assert.ok(entries);
    assert.equal(entries.length, 22);
    assert.deepEqual(entries[0], { name: '5th', key: '5th' });
    const names = entries.map((entry) => entry.name);
    for (const name of ['Intergalactic systems of anarchy, IOSA', 'Ph@nt0I¥I Š¥nDî¢ÅT€', 'Hotbrown’s Travelling General Store', 'AAAM Expeditionary']) {
      assert.ok(names.includes(name), name);
    }
    assert.equal(entries.find((entry) => entry.name === 'Vinterflåten')?.key, 'vinterflåten');
  });

  it('finds the name column by its header and ignores the others, CRLF and a final line break', () => {
    assert.deepEqual(readCivilizationDirectory('Region,Civilization Name\r\nEuclid,Alpha\r\nHilbert,"Beta, Inc."\r\n'),
      [{ name: 'Alpha', key: 'alpha' }, { name: 'Beta, Inc.', key: 'beta, inc.' }]);
  });

  it('skips empty rows, trims names and keeps a name listed twice once', () => {
    assert.deepEqual(readCivilizationDirectory('Civilization Name\n Alpha \n\n""\nALPHA\nBeta'),
      [{ name: 'Alpha', key: 'alpha' }, { name: 'Beta', key: 'beta' }]);
  });

  it('refuses a text that is not the directory: no header, bad CSV, a bad name, too many entries', () => {
    assert.equal(readCivilizationDirectory(''), null);
    assert.equal(readCivilizationDirectory('Name\nAlpha'), null);
    assert.equal(readCivilizationDirectory('<!doctype html><html></html>'), null);
    assert.equal(readCivilizationDirectory('Civilization Name\n"Alpha'), null);
    assert.equal(readCivilizationDirectory(`Civilization Name\n${'x'.repeat(101)}`), null);
    assert.equal(readCivilizationDirectory('Civilization Name,Region\n,Euclid'), null, 'a row with other cells but no name');
    assert.equal(readCivilizationDirectory('Civilization Name\n"Al\u0007pha"'), null);
    const many = Array.from({ length: DIRECTORY_MAX_ENTRIES + 1 }, (_, index) => `Civ ${index}`).join('\n');
    assert.equal(readCivilizationDirectory(`Civilization Name\n${many}`), null);
    assert.equal(readCivilizationDirectory(`Civilization Name\n${many.split('\n').slice(1).join('\n')}`)?.length, DIRECTORY_MAX_ENTRIES);
  });
});
