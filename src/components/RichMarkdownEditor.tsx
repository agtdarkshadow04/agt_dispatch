import '@mdxeditor/editor/style.css';
import { useEffect, useMemo, useRef } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import {
  BlockTypeSelect,
  BoldItalicUnderlineToggles,
  CreateLink,
  headingsPlugin,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  ListsToggle,
  markdownShortcutPlugin,
  MDXEditor,
  quotePlugin,
  thematicBreakPlugin,
  toolbarPlugin,
  UndoRedo,
} from '@mdxeditor/editor';
import type { MDXEditorMethods } from '@mdxeditor/editor';
import { editorTranslation } from '../lib/editorTranslation';
import type { EditorMessages } from '../lib/editorTranslation';
import { pastedMarkdown } from '../lib/markdownPaste';

/**
 * The visual Markdown editor (plan §5.1), ported from the AGT Knowledge Base: `@mdxeditor/editor`, the STACK-3, UI-9 and
 * A11Y-2 deviation in AGENTS.md. Used only inside the article form, lazily loaded. It writes Markdown only: no
 * underline (it would store HTML), no images until uploads exist (step 7).
 */
interface RichMarkdownEditorProps {
  value: string;
  /** The author's edits only: never MDXEditor's normalization of the text it was given. */
  onChange(value: string): void;
  /** The `mdx.*` strings of the reader's language (I18N-3). */
  messages: EditorMessages;
  /** The id of the visible heading that names the editor. */
  labelledBy: string;
  /** MDXEditor could not show the text (a construct it has no plugin for): the form goes back to plain Markdown. */
  onUnsupported(): void;
  /** Set to a function that puts Markdown at the editor's caret (Insert button, #34), and back to null on unmount. */
  insertRef?: MutableRefObject<((markdown: string) => void) | null>;
}

/**
 * MDXEditor's toolbar select keeps focus from returning to its trigger when it closes, so Escape would leave focus on
 * `<body>`. Put it back on the trigger (A11Y-2). Radix closes the select from a document listener, so this one runs on
 * document too.
 */
function useSelectFocusReturn(shell: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    let trigger: HTMLElement | null = null;
    function remember(event: Event) {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('.mdxeditor-toolbar [role="combobox"]') : null;
      if (target && shell.current?.contains(target)) trigger = target;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !trigger || !(event.target instanceof Element) || !event.target.closest('.mdxeditor-select-content')) return;
      const opener = trigger;
      requestAnimationFrame(() => {
        if ((document.activeElement === document.body || document.activeElement === null) && opener.isConnected) opener.focus();
      });
    }
    document.addEventListener('pointerdown', remember, true);
    document.addEventListener('keydown', remember, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', remember, true);
      document.removeEventListener('keydown', remember, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [shell]);
}

/**
 * Plain text pasted into the text is inserted as Markdown, so a pasted link or code span becomes one instead of
 * literal text with backslashes. Text copied with formatting (HTML) keeps MDXEditor's own paste. The listener runs in
 * the capture phase, before the editor's own.
 */
function useMarkdownPaste(shell: RefObject<HTMLDivElement | null>, editor: RefObject<MDXEditorMethods | null>) {
  useEffect(() => {
    const element = shell.current;
    if (!element) return undefined;
    function onPaste(event: ClipboardEvent) {
      const data = event.clipboardData;
      if (!data || !(event.target instanceof Node)) return;
      const target = event.target instanceof Element ? event.target : event.target.parentElement;
      // Only in the article text: fields in the editor's popovers (a link's address) paste as usual.
      if (!target?.closest('.rich-editor-content') || data.types.includes('text/html') || data.files.length > 0) return;
      const markdown = pastedMarkdown(data.getData('text/plain'));
      if (markdown === null || !editor.current) return;
      event.preventDefault();
      event.stopPropagation();
      editor.current.insertMarkdown(markdown);
    }
    element.addEventListener('paste', onPaste, true);
    return () => element.removeEventListener('paste', onPaste, true);
  }, [editor, shell]);
}

export function RichMarkdownEditor({ value, onChange, messages, labelledBy, onUnsupported, insertRef }: RichMarkdownEditorProps) {
  const shell = useRef<HTMLDivElement>(null);
  const editor = useRef<MDXEditorMethods>(null);
  useEffect(() => {
    if (!insertRef) return undefined;
    // Focusing first brings back the caret the author left; the Markdown goes there.
    insertRef.current = (markdown) => editor.current?.focus(() => editor.current?.insertMarkdown(markdown));
    return () => { insertRef.current = null; };
  }, [insertRef]);
  useSelectFocusReturn(shell);
  useMarkdownPaste(shell, editor);
  const translation = useMemo(() => editorTranslation(messages), [messages]);
  // The editable area is named by the form's heading (A11Y-5); MDXEditor gives it no name of its own.
  useEffect(() => {
    shell.current?.querySelector('[contenteditable="true"]')?.setAttribute('aria-labelledby', labelledBy);
  });
  return (
    <div className="rich-editor-shell" ref={shell}>
      <MDXEditor
        ref={editor}
        className="dark-theme"
        translation={translation}
        markdown={value}
        // MDXEditor calls onChange with `initialMarkdownNormalize` when it only rewrites the text it was given
        // (bullet symbols, spacing, escapes): opening a text in Visual mode must not change or autosave it.
        onChange={(markdown, initialMarkdownNormalize) => { if (!initialMarkdownNormalize) onChange(markdown); }}
        onError={onUnsupported}
        contentEditableClassName="rich-editor-content"
        plugins={[
          headingsPlugin({ allowedHeadingLevels: [2, 3, 4] }),
          listsPlugin(),
          quotePlugin(),
          thematicBreakPlugin(),
          linkPlugin(),
          linkDialogPlugin(),
          // Markdown typed in the visual editor (a link, `code`, **bold**, ## heading, - list) becomes what it stands
          // for instead of literal text, which would be saved with backslashes. After the plugins it uses.
          markdownShortcutPlugin(),
          toolbarPlugin({
            toolbarContents: () => (
              <>
                <UndoRedo />
                <BlockTypeSelect />
                <BoldItalicUnderlineToggles options={['Bold', 'Italic']} />
                <ListsToggle options={['bullet', 'number']} />
                <CreateLink />
              </>
            ),
          }),
        ]}
      />
    </div>
  );
}
