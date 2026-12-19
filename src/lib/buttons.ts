import { safeHttpUrl } from './validation';

/**
 * Inline buttons (#34): an ordinary Markdown link whose title names its style, `[Text](https://… "button:primary")`,
 * and optionally its alignment (#47), `"button:primary:left"`, `:center` or `:right`. No HTML and no new syntax: the
 * renderer (`src/components/Markdown.tsx`) styles such a link as a button, and every other renderer shows a normal
 * link. It stays an `<a>` under the same rules as every link (SEC-13).
 */

export const BUTTON_STYLES = ['primary', 'secondary', 'subtle'] as const;
export type ButtonStyle = (typeof BUTTON_STYLES)[number];

/** Where a paragraph of buttons only shows its row (#47); without a suffix, a button is centred. */
export const BUTTON_ALIGNMENTS = ['center', 'left', 'right'] as const;
export type ButtonAlignment = (typeof BUTTON_ALIGNMENTS)[number];

/** The longest button text the Insert button dialog accepts. */
export const BUTTON_TEXT_MAX = 80;

const TITLE_PREFIX = 'button:';

/**
 * The style and alignment a link's title names: `button:<style>` (centred) or `button:<style>:<alignment>`. Any other
 * title, an unknown style or alignment included, is null: an ordinary link.
 */
export function buttonOf(title: unknown): { style: ButtonStyle; align: ButtonAlignment } | null {
  if (typeof title !== 'string' || !title.startsWith(TITLE_PREFIX)) return null;
  const [style, align = 'center', ...extra] = title.slice(TITLE_PREFIX.length).split(':');
  if (extra.length > 0 || !(BUTTON_STYLES as readonly string[]).includes(style)) return null;
  if (!(BUTTON_ALIGNMENTS as readonly string[]).includes(align)) return null;
  return { style: style as ButtonStyle, align: align as ButtonAlignment };
}

/** The style a link's title names, or null for any other title (an unknown style or alignment included). */
export function buttonStyleOf(title: unknown): ButtonStyle | null {
  return buttonOf(title)?.style ?? null;
}

/** A node of the HTML tree `react-markdown` hands to its components (hast), as far as this file reads it. */
export interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/**
 * The alignment of a paragraph that holds only buttons (and white space between them): its first button's (#47), so
 * the whole row follows it. Null for any other paragraph; buttons inline in text ignore their alignment.
 */
export function buttonRowAlignment(paragraph: HastNode | undefined): ButtonAlignment | null {
  const children = paragraph?.children ?? [];
  let first: ButtonAlignment | null = null;
  for (const child of children) {
    if (child.type === 'text' && !(child.value ?? '').trim()) continue;
    const button = child.type === 'element' && child.tagName === 'a' ? buttonOf(child.properties?.title) : null;
    if (button === null) return null;
    first ??= button.align;
  }
  return first;
}

/** A paragraph that holds only buttons (and white space between them): it shows them as a row. */
export function isButtonRow(paragraph: HastNode | undefined): boolean {
  return buttonRowAlignment(paragraph) !== null;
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
 * it (absolute http(s) only; call `buttonInputErrors()` first), in angle brackets when it holds parentheses. A centred
 * button's title has no alignment, as before #47.
 */
export function buttonMarkdown(text: string, url: string, style: ButtonStyle, align: ButtonAlignment = 'center'): string {
  const label = text.replace(/\s+/g, ' ').trim().replace(/[\\[\]]/g, (character) => `\\${character}`);
  const href = safeHttpUrl(url);
  if (href === null) throw new Error('buttonMarkdown() needs an absolute http(s) address');
  const destination = /[()]/.test(href) ? `<${href}>` : href;
  return `[${label}](${destination} "${TITLE_PREFIX}${style}${align === 'center' ? '' : `:${align}`}")`;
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
