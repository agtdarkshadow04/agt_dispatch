import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BUTTON_TEXT_MAX, buttonInputErrors, buttonMarkdown, buttonOf, buttonRowAlignment, buttonStyleOf, insertInline, isButtonRow } from './buttons';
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

describe('button alignment (#47)', () => {
  const html = (markdown: string) => renderToStaticMarkup(createElement(Markdown, { children: markdown, labels: LABELS }));

  it('reads an optional alignment after the style; anything else is an ordinary link', () => {
    assert.deepEqual(buttonOf('button:primary'), { style: 'primary', align: 'center' });
    assert.deepEqual(buttonOf('button:secondary:left'), { style: 'secondary', align: 'left' });
    assert.deepEqual(buttonOf('button:subtle:center'), { style: 'subtle', align: 'center' });
    assert.deepEqual(buttonOf('button:primary:right'), { style: 'primary', align: 'right' });
    for (const title of ['button:primary:middle', 'button:primary:Left', 'button:primary:', 'button:primary:left:', 'button:primary:left:right', 'button:left']) {
      assert.equal(buttonOf(title), null, title);
      assert.equal(buttonStyleOf(title), null, title);
    }
  });

  it('aligns a row of buttons as its first button says', () => {
    assert.equal(buttonRowAlignment({ type: 'element', children: [link('button:primary')] }), 'center');
    assert.equal(buttonRowAlignment({ type: 'element', children: [link('button:primary:left'), text(' '), link('button:subtle:right')] }), 'left');
    assert.equal(buttonRowAlignment({ type: 'element', children: [link('button:primary'), text(' '), link('button:subtle:right')] }), 'center');
    assert.equal(buttonRowAlignment({ type: 'element', children: [link('button:primary:right'), link('button:primary:middle')] }), null);
    assert.equal(buttonRowAlignment({ type: 'element', children: [link('button:primary:right'), text(' or ')] }), null);
    assert.equal(isButtonRow({ type: 'element', children: [link('button:primary:right')] }), true);
  });

  it('writes the alignment into the title unless the button is centred', () => {
    assert.equal(buttonMarkdown('Join', 'https://example.org/join', 'primary', 'left'), '[Join](https://example.org/join "button:primary:left")');
    assert.equal(buttonMarkdown('Join', 'https://example.org/join', 'subtle', 'right'), '[Join](https://example.org/join "button:subtle:right")');
    assert.equal(buttonMarkdown('Join', 'https://example.org/join', 'primary', 'center'), '[Join](https://example.org/join "button:primary")');
  });

  it('renders a row\'s alignment, and ignores it for buttons inside text', () => {
    assert.match(html('[A](https://example.org/a "button:primary:left") [B](https://example.org/b "button:subtle:right")'),
      /<p class="markdown-button-row markdown-button-row-left"><a href="https:\/\/example\.org\/a" class="markdown-button button button-primary"/);
    assert.match(html('[A](https://example.org/a "button:secondary:right")'), /<p class="markdown-button-row markdown-button-row-right">/);
    assert.match(html('[A](https://example.org/a "button:primary:center")'), /<p class="markdown-button-row">/);
    const inline = html('Sign up: [A](https://example.org/a "button:primary:right") today.');
    assert.match(inline, /<p>Sign up: <a href="https:\/\/example\.org\/a" class="markdown-button button button-primary"/);
    const unknown = html('[A](https://example.org/a "button:primary:middle")');
    assert.match(unknown, /<p><a href="https:\/\/example\.org\/a" target="_blank"/, 'an unknown alignment is an ordinary link');
  });
});
