import { safeHttpUrl } from './validation';

/**
 * Inline buttons (#34): an ordinary Markdown link whose title names its style, `[Text](https://… "button:primary")`.
 * No HTML and no new syntax: the renderer (`src/components/Markdown.tsx`) styles such a link as a button, and every
 * other renderer shows a normal link. It stays an `<a>` under the same rules as every link (SEC-13).
 */

export const BUTTON_STYLES = ['primary', 'secondary', 'subtle'] as const;
export type ButtonStyle = (typeof BUTTON_STYLES)[number];

/** The longest button text the Insert button dialog accepts. */
export const BUTTON_TEXT_MAX = 80;

const TITLE_PREFIX = 'button:';

/** The style a link's title names, or null for any other title (an unknown style included): an ordinary link. */
export function buttonStyleOf(title: unknown): ButtonStyle | null {
  if (typeof title !== 'string' || !title.startsWith(TITLE_PREFIX)) return null;
  const style = title.slice(TITLE_PREFIX.length);
  return (BUTTON_STYLES as readonly string[]).includes(style) ? style as ButtonStyle : null;
}

/** A node of the HTML tree `react-markdown` hands to its components (hast), as far as this file reads it. */
export interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** A paragraph that holds only buttons (and white space between them): it shows them as a centred row. */
export function isButtonRow(paragraph: HastNode | undefined): boolean {
  const children = paragraph?.children ?? [];
  let buttons = 0;
  for (const child of children) {
    if (child.type === 'text' && !(child.value ?? '').trim()) continue;
    if (child.type === 'element' && child.tagName === 'a' && buttonStyleOf(child.properties?.title) !== null) {
      buttons += 1;
      continue;
    }
    return false;
  }
  return buttons > 0;
}

export interface ButtonInput {
  text: string;
  url: string;
}

/** The field problems of the Insert button dialog (FE-6): `required`, `too_long` or `invalid_format`. */
export function buttonInputErrors(input: ButtonInput): { text?: 'required' | 'too_long'; url?: 'required' | 'invalid_format' } {
  const errors: { text?: 'required' | 'too_long'; url?: 'required' | 'invalid_format' } = {};
  const text = input.text.replace(/\s+/g, ' ').trim();
  if (!text) errors.text = 'required';
  else if ([...text].length > BUTTON_TEXT_MAX) errors.text = 'too_long';
  if (!input.url.trim()) errors.url = 'required';
  else if (!safeHttpUrl(input.url)) errors.url = 'invalid_format';
  return errors;
}

/**
 * The Markdown of a button: the text on one line with `\`, `[` and `]` escaped, the address as `safeHttpUrl()` gives
 * it (absolute http(s) only; call `buttonInputErrors()` first), in angle brackets when it holds parentheses.
 */
export function buttonMarkdown(text: string, url: string, style: ButtonStyle): string {
  const label = text.replace(/\s+/g, ' ').trim().replace(/[\\[\]]/g, (character) => `\\${character}`);
  const href = safeHttpUrl(url);
  if (href === null) throw new Error('buttonMarkdown() needs an absolute http(s) address');
  const destination = /[()]/.test(href) ? `<${href}>` : href;
  return `[${label}](${destination} "${TITLE_PREFIX}${style}")`;
}

/**
 * Puts a button's Markdown into a text in place of its selection. Returns the new text and the caret, right after it.
 * A space goes before it when the text before ends with `!` (which would make the link an image, `![…](…)`) or with
 * an odd number of backslashes (which would escape its `[`), so it stays a link.
 */
export function insertInline(text: string, start: number, end: number, inline: string): { text: string; caret: number } {
  const before = text.slice(0, start);
  const backslashes = /\\*$/.exec(before)?.[0].length ?? 0;
  const lead = before.endsWith('!') || backslashes % 2 === 1 ? ' ' : '';
  const inserted = `${lead}${inline}`;
  return { text: `${before}${inserted}${text.slice(end)}`, caret: before.length + inserted.length };
}
