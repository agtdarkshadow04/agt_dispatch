import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BUTTON_TEXT_MAX, buttonInputErrors, buttonMarkdown, buttonStyleOf, insertInline, isButtonRow } from './buttons';
import type { HastNode } from './buttons';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../components/Markdown';

const LABELS = { image: 'Image', footnotes: 'Notes', footnoteBack: 'Back to reference' };

const link = (title?: string): HastNode => ({ type: 'element', tagName: 'a', properties: title === undefined ? {} : { title }, children: [] });
const text = (value: string): HastNode => ({ type: 'text', value });

describe('inline buttons (#34)', () => {
  it('reads the style from a link title, and nothing else', () => {
    assert.equal(buttonStyleOf('button:primary'), 'primary');
    assert.equal(buttonStyleOf('button:secondary'), 'secondary');
    assert.equal(buttonStyleOf('button:subtle'), 'subtle');
    for (const title of ['button:danger', 'Button:primary', 'button:', 'button: primary', 'primary', '', undefined, null, 3]) {
      assert.equal(buttonStyleOf(title), null, String(title));
    }
  });

  it('finds paragraphs of buttons only', () => {
    assert.equal(isButtonRow({ type: 'element', children: [link('button:primary')] }), true);
    assert.equal(isButtonRow({ type: 'element', children: [link('button:primary'), text(' \n '), link('button:subtle')] }), true);
    assert.equal(isButtonRow({ type: 'element', children: [link('button:primary'), text(' or ')] }), false);
    assert.equal(isButtonRow({ type: 'element', children: [link('button:primary'), link()] }), false);
    assert.equal(isButtonRow({ type: 'element', children: [link('button:danger')] }), false);
    assert.equal(isButtonRow({ type: 'element', children: [{ type: 'element', tagName: 'strong', children: [link('button:primary')] }] }), false);
    assert.equal(isButtonRow({ type: 'element', children: [text(' ')] }), false);
    assert.equal(isButtonRow(undefined), false);
  });

  it('checks the dialog\'s fields with the URL rule links follow', () => {
    assert.deepEqual(buttonInputErrors({ text: 'Join', url: 'https://example.org/' }), {});
    assert.deepEqual(buttonInputErrors({ text: '  ', url: '' }), { text: 'required', url: 'required' });
    assert.deepEqual(buttonInputErrors({ text: 'x'.repeat(BUTTON_TEXT_MAX + 1), url: 'https://example.org/' }), { text: 'too_long' });
    assert.deepEqual(buttonInputErrors({ text: 'x'.repeat(BUTTON_TEXT_MAX), url: 'https://example.org/' }), {});
    for (const url of ['javascript:alert(1)', '/admin', 'example.org', 'ftp://example.org/', 'https://user:pw@example.org/']) {
      assert.deepEqual(buttonInputErrors({ text: 'Go', url }), { url: 'invalid_format' }, url);
    }
  });

  it('writes the Markdown of a button', () => {
    assert.equal(buttonMarkdown('Join the expedition', 'https://example.org/signup', 'primary'),
      '[Join the expedition](https://example.org/signup "button:primary")');
    assert.equal(buttonMarkdown('  Read\n[the] \\ rules ', 'https://example.org', 'subtle'),
      '[Read \\[the\\] \\\\ rules](https://example.org/ "button:subtle")');
    assert.equal(buttonMarkdown('Wiki', 'https://example.org/Page_(disambiguation)', 'secondary'),
      '[Wiki](<https://example.org/Page_(disambiguation)> "button:secondary")');
    assert.throws(() => buttonMarkdown('Run', 'javascript:alert(1)', 'primary'));
  });

  it('inserts inline text in place of the selection', () => {
    assert.deepEqual(insertInline('Hello world', 6, 11, 'X'), { text: 'Hello X', caret: 7 });
    assert.deepEqual(insertInline('', 0, 0, 'X'), { text: 'X', caret: 1 });
  });

  it('keeps a button a link after a `!` or an escaping backslash', () => {
    const button = buttonMarkdown('Join', 'https://example.org/join', 'primary');
    // After "!", the link would become image syntax: a space goes before it.
    assert.deepEqual(insertInline('Join us!', 8, 8, button), { text: `Join us! ${button}`, caret: 9 + button.length });
    // After an odd number of backslashes, its "[" would be escaped; after an even number, it is not.
    assert.equal(insertInline('a\\', 2, 2, button).text, `a\\ ${button}`);
    assert.equal(insertInline('a\\\\\\', 4, 4, button).text, `a\\\\\\ ${button}`);
    assert.equal(insertInline('a\\\\', 3, 3, button).text, `a\\\\${button}`);
    // The space goes only before the button, never into the selection's place after it.
    assert.deepEqual(insertInline('Go! now', 3, 3, button), { text: `Go! ${button} now`, caret: 4 + button.length });
  });

  it('renders a button inserted after "!" or "\\" as a button, not an image or literal text', () => {
    const button = buttonMarkdown('Join', 'https://example.org/join', 'primary');
    for (const before of ['Join us!', 'Path a\\']) {
      const html = renderToStaticMarkup(createElement(Markdown, { children: insertInline(before, before.length, before.length, button).text, labels: LABELS }));
      assert.match(html, /<a href="https:\/\/example\.org\/join" class="markdown-button button button-primary"/, before);
      assert.doesNotMatch(html, /<img|\[Join\]/, before);
    }
  });
});
