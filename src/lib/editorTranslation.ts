/**
 * MDXEditor's `translation` prop (I18N-3), ported from the AGT Knowledge Base: every toolbar and dialog string passes
 * through here with its key, English default and `{{name}}` interpolations. The strings are the `mdx.<key>` entries of
 * the reader's string table; a key the table lacks keeps MDXEditor's English default.
 */
export type EditorMessages = Readonly<Record<string, string>>;

/** The block menu's heading names (#48): Dispatch stores levels 2–4 and names them Heading 1–3, offset by one. */
const HEADING_KEY = 'toolbar.blockTypes.heading';

export function editorTranslation(messages: EditorMessages = {}, options: { headingOffset?: number } = {}) {
  return (key: string, defaultValue: string, interpolations: Record<string, unknown> = {}) => {
    const template = messages[`mdx.${key}`] ?? defaultValue;
    if (key === HEADING_KEY && options.headingOffset && typeof interpolations.level === 'number') {
      interpolations = { ...interpolations, level: interpolations.level - options.headingOffset };
    }
    return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => (name in interpolations ? String(interpolations[name]) : match));
  };
}
