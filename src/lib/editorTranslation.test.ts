import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { editorTranslation } from './editorTranslation';
import { LOCALES, TRANSLATIONS } from '../translations';

describe('the visual editor\'s strings (I18N-3)', () => {
  it('uses the mdx.* strings, interpolated, and MDXEditor\'s default for any other key', () => {
    const translate = editorTranslation({ 'mdx.toolbar.undo': 'Annuler {{shortcut}}' });
    assert.equal(translate('toolbar.undo', 'Undo {{shortcut}}', { shortcut: '(Ctrl+Z)' }), 'Annuler (Ctrl+Z)');
    assert.equal(translate('toolbar.redo', 'Redo {{shortcut}}', { shortcut: '(Ctrl+Y)' }), 'Redo (Ctrl+Y)');
  });

  it('has every toolbar string in every locale, with the same placeholders', () => {
    const keys = Object.keys(TRANSLATIONS.en).filter((key) => key.startsWith('mdx.'));
    assert.ok(keys.length > 20);
    const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
    for (const { value } of LOCALES) {
      for (const key of keys) {
        const table = TRANSLATIONS[value] as Record<string, string>;
        assert.deepEqual(placeholders(table[key]), placeholders((TRANSLATIONS.en as Record<string, string>)[key]), `${value} ${key}`);
      }
    }
  });
});
