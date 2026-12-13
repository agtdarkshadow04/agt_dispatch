/**
 * MDXEditor's `translation` prop (I18N-3), ported from the AGT Knowledge Base: every toolbar and dialog string passes
 * through here with its key, English default and `{{name}}` interpolations. The strings are the `mdx.<key>` entries of
 * the reader's string table; a key the table lacks keeps MDXEditor's English default.
 */
export type EditorMessages = Readonly<Record<string, string>>;

export function editorTranslation(messages: EditorMessages = {}) {
  return (key: string, defaultValue: string, interpolations: Record<string, unknown> = {}) => {
    const template = messages[`mdx.${key}`] ?? defaultValue;
    return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) => (name in interpolations ? String(interpolations[name]) : match));
  };
}
