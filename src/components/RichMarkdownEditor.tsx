import '@mdxeditor/editor/style.css';
import { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  BlockTypeSelect,
  BoldItalicUnderlineToggles,
  closeImageDialog$,
  CreateLink,
  headingsPlugin,
  imageDialogState$,
  imagePlugin,
  importVisitors$,
  InsertImage,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  ListsToggle,
  markdownShortcutPlugin,
  MDXEditor,
  quotePlugin,
  realmPlugin,
  thematicBreakPlugin,
  saveImage$,
  toolbarPlugin,
  UndoRedo,
  useCellValue,
  usePublisher,
} from '@mdxeditor/editor';
import type { MdastImportVisitor, MDXEditorMethods } from '@mdxeditor/editor';
import { editorTranslation } from '../lib/editorTranslation';
import type { EditorMessages } from '../lib/editorTranslation';
import { pastedMarkdown } from '../lib/markdownPaste';
import type { Translations } from '../translations';
import { ImageDialog } from './ImageDialog';

/**
 * The visual Markdown editor (plan §5.1), ported from the AGT Knowledge Base: `@mdxeditor/editor`, the STACK-3, UI-9 and
 * A11Y-2 deviation in AGENTS.md. Used only inside the article form, lazily loaded. It writes Markdown only: no
 * underline (it would store HTML), no image resizing (the same), no tables. Images go through Dispatch's own
 * `ImageDialog` (#48): an upload with its required description (A11Y-3), shown while editing.
 */

/** What the visual editor's image dialog needs from the write page (#48). */
export interface RichImageSettings {
  translations: Translations;
  locale: string;
  /** `uploads.maxImageBytes`, for the check before sending (FE-6). */
  maxBytes: number;
  /** After an image went into the text, for the page's status message. */
  onInserted(): void;
}

const RichImageContext = createContext<RichImageSettings | null>(null);

/**
 * The visual editor's Insert image (#48), in place of MDXEditor's own dialog, as in the AGT Knowledge Base: Dispatch's
 * `ImageDialog` uploads a new image at the caret, or edits the description of one already in the text. It renders into
 * `document.body`, so its form is never nested in the article form.
 */
/**
 * `imagePlugin()` also imports raw HTML `<img>` and JSX `<img />` as images: the HTML one by parsing the tag with
 * `innerHTML` in the live page. Stored text is never treated as HTML (SEC-11, SEC-12), so this plugin, placed after
 * `imagePlugin()`, removes both importers in its `init`, before the text is first imported (MDXEditor's core imports it
 * in `postInit`). Such a text then stays unsupported, and the write page falls back to plain Markdown as before (#48).
 */
const HTML_IMAGE: Readonly<Record<string, unknown>> = { type: 'html', value: '<img src="">' };
const JSX_IMAGES: readonly Readonly<Record<string, unknown>>[] = [
  { type: 'mdxJsxFlowElement', name: 'img', attributes: [] },
  { type: 'mdxJsxTextElement', name: 'img', attributes: [] },
];
function importsTagImages(visitor: MdastImportVisitor<never>): boolean {
  const { testNode } = visitor;
  if (typeof testNode !== 'function') return false;
  return [HTML_IMAGE, ...JSX_IMAGES].some((node) => testNode(node as never, {} as never));
}
const noTagImagesPlugin = realmPlugin({
  init(realm) {
    realm.pub(importVisitors$, realm.getValue(importVisitors$).filter((visitor) => !importsTagImages(visitor as MdastImportVisitor<never>)));
  },
});

function RichImageDialog() {
  const settings = useContext(RichImageContext);
  const state = useCellValue(imageDialogState$);
  const saveImage = usePublisher(saveImage$);
  const closeDialog = usePublisher(closeImageDialog$);
  if (state.type === 'inactive' || !settings) return null;
  const t = settings.translations;
  const editing = state.type === 'editing' ? state.initialValues : null;
  return createPortal(
    <ImageDialog key={state.type === 'editing' ? state.nodeKey : 'new'} translations={t} locale={settings.locale} maxBytes={settings.maxBytes}
      title={editing ? t['mdx.imageEditor.editImage'] : t.insertImage} confirmLabel={editing ? t['mdx.dialogControls.save'] : t.insertImage} initialAlt={editing?.altText ?? ''}
      onDone={(upload, alt) => { saveImage({ src: upload.url, altText: alt, title: '' }); settings.onInserted(); }}
      onAltOnly={editing ? (alt) => saveImage({ src: editing.src ?? '', altText: alt, title: editing.title ?? '' }) : undefined}
      onCancel={() => closeDialog()} />,
    document.body,
  );
}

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
  /** The image dialog's strings and limit (#48). */
  images: RichImageSettings;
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
 * Lexical gives each item of a check list the checkbox role, which leaves its `<ul>` a list without list items (axe
 * `list`, WCAG 1.3.1). A check list is marked as a group of checkboxes instead, and loses the mark again when it becomes
 * another kind of list. Lexical's own observer ignores attribute changes, so it keeps the mark (#48).
 */
function useCheckListGroups(shell: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const element = shell.current;
    if (!element) return undefined;
    function mark() {
      for (const list of element!.querySelectorAll<HTMLElement>('.rich-editor-content ul, .rich-editor-content ol')) {
        const checks = [...list.children].some((item) => item.getAttribute('role') === 'checkbox');
        if (checks && list.getAttribute('role') !== 'group') list.setAttribute('role', 'group');
        else if (!checks && list.getAttribute('role') === 'group') list.removeAttribute('role');
      }
    }
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ['role'] });
    return () => observer.disconnect();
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

export function RichMarkdownEditor({ value, onChange, messages, labelledBy, onUnsupported, insertRef, images }: RichMarkdownEditorProps) {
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
  useCheckListGroups(shell);
  // The block menu says Heading 1–3, like the AGT Knowledge Base, for the levels stored as ##–#### (#48).
  const translation = useMemo(() => editorTranslation(messages, { headingOffset: 1 }), [messages]);
  // The editable area is named by the form's heading (A11Y-5); MDXEditor gives it no name of its own.
  useEffect(() => {
    shell.current?.querySelector('[contenteditable="true"]')?.setAttribute('aria-labelledby', labelledBy);
  });
  return (
    <div className="rich-editor-shell" ref={shell}>
      <RichImageContext.Provider value={images}>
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
          // The article's title is the page's only heading 1, so the text's headings are 2–4 (#48: labelled 1–3).
          headingsPlugin({ allowedHeadingLevels: [2, 3, 4] }),
          listsPlugin(),
          // #48: uploads only through Dispatch's ImageDialog, which requires a description; no resizing, which would
          // store the image as HTML.
          imagePlugin({ ImageDialog: RichImageDialog, disableImageResize: true }),
          noTagImagesPlugin(),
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
                <ListsToggle options={['bullet', 'number', 'check']} />
                <CreateLink />
                <InsertImage />
              </>
            ),
          }),
        ]}
      />
      </RichImageContext.Provider>
    </div>
  );
}
