import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { MemberSession } from '../lib/api';
import { roleAtLeast } from '../lib/api';
import { getCategories } from '../lib/articleApi';
import type { Category, ManagedArticle, RevisionContent } from '../lib/articles';
import { formatReleaseDate, utcToday } from '../lib/articles';
import { ApiError } from '../lib/client';
import type { FieldError } from '../lib/errors';
import { errorText, fieldErrorText } from '../lib/errors';
import { ARTICLE_LIMITS, validateArticleInput } from '../lib/validation';
import type { ArticleFields } from '../lib/writingApi';
import { createArticle, decideRevision, getCivilizations, getManagedArticle, proposeRevision, transitionArticle, updateArticle } from '../lib/writingApi';
import type { Translations } from '../translations';
import { formatTranslation } from '../translations';
import { insertInline } from '../lib/buttons';
import { imageMarkdown, insertBlock } from '../lib/uploads';
import { ButtonDialog } from './ButtonDialog';
import { ArticleHistory, latestNote } from './ArticleHistory';
import { FormField } from './FormField';
import { EditorPanelDialog } from './EditorPanelDialog';
import { ButtonShapeIcon, CoverImageIcon, EyeIcon, EyeOffIcon, GuideIcon, ImagePlusIcon, SaveIcon, SendIcon, SlidersIcon } from './Icons';
import { ImageDialog } from './ImageDialog';
import { Markdown, SafeImage } from './Markdown';
import type { RichImageSettings } from './RichMarkdownEditor';
import { TextField } from './TextField';

/** The Markdown guide the editor bar links to (#48), as the AGT Knowledge Base's does. */
const MARKDOWN_GUIDE_URL = 'https://www.markdownguide.org/basic-syntax/';

const RichMarkdownEditor = lazy(() => import('./RichMarkdownEditor').then((module) => ({ default: module.RichMarkdownEditor })));

/** The form's state: the writer's fields, and an Editor's final level and Announce on Discord for an approved article. */
interface FormState {
  title: string;
  summary: string;
  body: string;
  releaseDate: string;
  location: string;
  categoryId: string;
  civilizationId: string;
  suggestedLevel: number;
  /** The cover image (#9), kept as stored until the form offers to change it. */
  coverUploadId: string;
  coverUrl: string;
  coverAlt: string;
  securityLevel: number;
  announce: boolean;
}

const APPROVED = ['scheduled', 'published', 'unpublished'];
/** The fields each of the editor bar's dialogs holds, to mark its icon and open it on an error. */
const COVER_FIELDS = ['coverUploadId', 'coverUrl', 'coverAlt'];
const DETAIL_FIELDS = ['releaseDate', 'location', 'categoryId', 'civilizationId', 'suggestedLevel', 'securityLevel', 'announce'];
const PAGE_FIELDS = ['title', 'summary', 'body'];
const AUTOSAVE_MS = 2500;

function formOf(article: ManagedArticle | null, content?: RevisionContent): FormState {
  if (!article) {
    return {
      title: '', summary: '', body: '', releaseDate: utcToday(), location: '', categoryId: '', civilizationId: '', suggestedLevel: 0,
      coverUploadId: '', coverUrl: '', coverAlt: '', securityLevel: 0, announce: false,
    };
  }
  return {
    title: content?.title ?? article.title, summary: content?.summary ?? article.summary, body: content?.body ?? article.body,
    releaseDate: article.releaseDate, location: content?.location ?? article.location, categoryId: article.category.id,
    civilizationId: article.civilization?.id ?? '', suggestedLevel: article.suggestedLevel,
    coverUploadId: article.coverUploadId ?? '', coverUrl: article.coverUrl, coverAlt: article.coverAlt,
    securityLevel: article.securityLevel ?? article.suggestedLevel, announce: article.announce,
  };
}

const fieldsOf = (form: FormState): ArticleFields => ({
  title: form.title, summary: form.summary, body: form.body, releaseDate: form.releaseDate, location: form.location,
  categoryId: form.categoryId, civilizationId: form.civilizationId || null, suggestedLevel: form.suggestedLevel,
  coverUploadId: form.coverUploadId || null, coverUrl: form.coverUrl, coverAlt: form.coverAlt,
});

const contentOf = (form: FormState): RevisionContent => ({ title: form.title, summary: form.summary, body: form.body, location: form.location });

interface WritePageProps {
  /** The article being edited, or null for a new one. */
  id: string | null;
  member: MemberSession;
  translations: Translations;
  locale: string;
  offsetMinutes: number;
  /** The new article's ID after its first save, for the address bar. */
  onCreated: (id: string) => void;
  /** After a submission or a proposed edit: back to My articles with a status message. */
  onDone: (message: string) => void;
  /** Something changed that the header counts count. */
  onChanged: () => void;
  /** `uploads.maxImageBytes`, for the image check before sending (FE-6). */
  maxImageBytes: number;
}

/**
 * `?page=write` (#8, plan §4, §5.1, §6): the article form with the plain or visual Markdown editor and a preview. A
 * draft is saved on the server as its author types; an article under review is saved with **Save changes**. Editors
 * edit approved articles in place, with the final level and Announce on Discord; a Reporter proposes an edit of their
 * published article, which waits for an Editor while the published text stays live.
 */
export function WritePage({ id, member, translations: t, locale, offsetMinutes, onCreated, onDone, onChanged, maxImageBytes }: WritePageProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [article, setArticle] = useState<ManagedArticle | null>(null);
  const [form, setForm] = useState<FormState>(() => formOf(null));
  const [categories, setCategories] = useState<Category[]>([]);
  const [civilizations, setCivilizations] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<'plain' | 'visual'>('plain');
  const [showPreview, setShowPreview] = useState(false);
  /** The Insert image dialog, for the text or for the cover (#9). */
  const [imageDialog, setImageDialog] = useState<'body' | 'cover' | null>(null);
  const [buttonDialog, setButtonDialog] = useState(false);
  /** The editor bar's Cover image or Article details dialog. */
  const [panel, setPanel] = useState<'cover' | 'details' | null>(null);
  /** The path of the cover upload, to show it: the stored cover's, or a new upload's. */
  const [coverPreview, setCoverPreview] = useState('');
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const caretAfterInsert = useRef<number | null>(null);
  // Visual mode: the visual editor's insertion at its caret, a button or image waiting for the dialog to close (#34,
  // #48), and the status to announce once the editor reports the change.
  const visualInsert = useRef<((markdown: string) => void) | null>(null);
  const pendingVisualInsert = useRef<string | null>(null);
  const announceVisualInsert = useRef<string | null>(null);
  // Saves run one after another, each sending the form as it is when it starts (refs, not the render's values), so
  // text typed during a save is never lost: `changes` counts edits, and the form stays dirty until a save sent them all.
  const formRef = useRef(form);
  const articleRef = useRef<ManagedArticle | null>(null);
  const changes = useRef(0);
  const savedChanges = useRef(0);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());

  const labels: Record<string, string> = {
    title: t.fieldTitle, summary: t.fieldSummary, body: t.fieldBody, releaseDate: t.fieldReleaseDate, location: t.columnLocation,
    categoryId: t.columnCategory, civilizationId: t.fieldCivilization, suggestedLevel: t.fieldSuggestedLevel,
    securityLevel: t.columnLevel, announce: t.fieldAnnounce, coverUploadId: t.coverImage, coverUrl: t.coverUrl, coverAlt: t.imageAlt,
  };
  /**
   * Shows field errors. After the writer's own Save or Submit (`reveal`), a dialog that holds the only fields in error
   * opens, so they are never hidden; an autosave only marks its icon.
   */
  const showErrors = (errors: FieldError[], reveal = false) => {
    setFields(Object.fromEntries(errors.map((error) => [error.field, fieldErrorText(error, labels[error.field] ?? error.field, t)])));
    if (!reveal || errors.some((error) => PAGE_FIELDS.includes(error.field))) return;
    if (errors.some((error) => DETAIL_FIELDS.includes(error.field))) setPanel('details');
    else if (errors.some((error) => COVER_FIELDS.includes(error.field))) setPanel('cover');
  };
  const fail = (error: unknown, reveal = false) => {
    if (error instanceof ApiError && error.fields?.length) showErrors(error.fields, reveal);
    else setFormError(errorText(error, t));
  };

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      id ? getManagedArticle(id, controller.signal) : Promise.resolve(null),
      getCategories(controller.signal),
      getCivilizations(controller.signal),
    ]).then(([loaded, active, selected]) => {
      setArticle(loaded);
      articleRef.current = loaded;
      // A Reporter's open proposed edit is what they keep editing (plan §4); otherwise the article as it is.
      const proposing = loaded && loaded.actions.includes('propose') && !loaded.actions.includes('edit');
      const next = formOf(loaded, proposing && loaded.revision ? loaded.revision.content : undefined);
      if (!loaded && active[0]) next.categoryId = active[0].id;
      setForm(next);
      formRef.current = next;
      if (loaded?.coverUploadId && loaded.cover) setCoverPreview(loaded.cover.url);
      // A retired category or an unselected civilization stays offered on the article that has it.
      setCategories(loaded && !active.some((category) => category.id === loaded.category.id)
        ? [...active, { ...loaded.category, position: active.length + 1, active: false }] : active);
      setCivilizations(loaded?.civilization && !selected.some((entry) => entry.id === loaded.civilization!.id)
        ? [...selected, loaded.civilization] : selected);
      setLoading(false);
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setLoadError(error instanceof ApiError && error.status === 404 ? t.articleUnavailable : errorText(error, t));
      setLoading(false);
    });
    return () => controller.abort();
    // Only the first load: later saves keep the form as typed.
  }, []);

  useEffect(() => {
    if (!loading) headingRef.current?.focus();
  }, [loading]);

  const approved = article !== null && APPROVED.includes(article.status);
  const canEdit = article === null || article.actions.includes('edit');
  /** A Reporter's proposed edit of their published article (plan §4). */
  const proposing = article !== null && !canEdit && article.actions.includes('propose');
  const editable = canEdit || proposing;
  const isDraft = article === null || article.status === 'draft';
  const canSubmit = article === null || article.actions.includes('submit');
  const editorApproved = approved && canEdit;
  const maxLevel = member.securityLevel;
  const levels = Array.from({ length: maxLevel + 1 }, (_, level) => level);

  /**
   * Saves the form: creates the draft at its first save, then replaces it at its version. Queued behind a save in
   * flight; returns the saved article, or null after a failure (shown).
   */
  const latest = useRef({ fail, onCreated, t });
  latest.current = { fail, onCreated, t };
  const save = useCallback((quiet: boolean): Promise<ManagedArticle | null> => {
    const run = async (): Promise<ManagedArticle | null> => {
      const { fail, onCreated, t } = latest.current;
      const current = articleRef.current;
      const sent = formRef.current;
      const count = changes.current;
      const draft = current === null || current.status === 'draft';
      const finalLevel = current !== null && APPROVED.includes(current.status) && current.actions.includes('edit');
      setFormError('');
      try {
        const result = current === null
          ? await createArticle(fieldsOf(sent))
          : await updateArticle(current, { ...fieldsOf(sent), ...(finalLevel ? { securityLevel: sent.securityLevel, announce: sent.announce } : {}) });
        articleRef.current = result.article;
        setArticle(result.article);
        savedChanges.current = count;
        setDirty(changes.current !== count);
        setFields({});
        if (current === null) onCreated(result.article.id);
        if (!quiet) setMessage(draft ? t.draftSaved : t.changesSaved);
        return result.article;
      } catch (error) {
        fail(error, !quiet);
        return null;
      }
    };
    const next = saveQueue.current.then(run);
    saveQueue.current = next;
    return next;
  }, []);

  /** The saved article with every change so far: waits for a save in flight, then saves what is left. */
  const saveAll = async (): Promise<ManagedArticle | null> => {
    await saveQueue.current;
    return articleRef.current === null || changes.current !== savedChanges.current ? save(true) : articleRef.current;
  };

  // Drafts are saved on the server a moment after the author stops typing.
  useEffect(() => {
    if (!dirty || !isDraft || !canEdit) return undefined;
    const timer = setTimeout(() => void save(true).then((saved) => { if (saved) setMessage(t.draftSaved); }), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [dirty, form, isDraft, canEdit, save, t.draftSaved]);

  const change = (next: Partial<FormState>) => {
    formRef.current = { ...formRef.current, ...next };
    changes.current += 1;
    setForm(formRef.current);
    setDirty(true);
    setMessage('');
  };

  /** FE-6: the server's rules first; it stays the authority. */
  const checked = (): boolean => {
    const result = validateArticleInput(fieldsOf(formRef.current));
    if (!result.ok) { showErrors(result.errors, true); return false; }
    return true;
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage('');
    setFormError('');
    if (!checked()) return;
    setBusy(true);
    try {
      if (proposing && article) {
        await proposeRevision(article, contentOf(formRef.current));
        onChanged();
        onDone(t.revisionSubmitted);
      } else if (canSubmit) {
        const saved = await saveAll();
        if (!saved) return;
        await transitionArticle(saved, 'submit');
        onChanged();
        onDone(t.articleSubmitted);
      } else {
        await save(false);
      }
    } catch (error) {
      fail(error, true);
    } finally {
      setBusy(false);
    }
  }

  async function withdrawOwnRevision() {
    if (!article) return;
    setMessage('');
    setFormError('');
    setBusy(true);
    try {
      await decideRevision(article, 'withdraw');
      onChanged();
      onDone(t.revisionWithdrawn);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  /** Puts an uploaded image into the text at the caret, in plain mode or in the visual editor, which shows it (#48). */
  function insertImage(url: string, alt: string) {
    if (mode === 'visual' && visualInsert.current) {
      pendingVisualInsert.current = imageMarkdown(alt, url);
      announceVisualInsert.current = t.imageInserted;
      return;
    }
    const textarea = bodyRef.current;
    const body = formRef.current.body;
    const result = insertBlock(body, textarea ? textarea.selectionStart : body.length, textarea ? textarea.selectionEnd : body.length, imageMarkdown(alt, url));
    caretAfterInsert.current = result.caret;
    change({ body: result.text });
    setMessage(t.imageInserted);
  }

  /**
   * Puts a button (#34) into the text: at the caret in plain mode, and at the visual editor's caret in visual mode,
   * which shows links. Either way an ordinary Markdown link with its style in the title.
   */
  function insertButton(markdown: string) {
    if (mode === 'visual' && visualInsert.current) {
      // The editor reports the change afterwards, which clears the status: the effect below announces it then.
      pendingVisualInsert.current = markdown;
      announceVisualInsert.current = t.buttonInserted;
      return;
    }
    const textarea = bodyRef.current;
    const body = formRef.current.body;
    const result = insertInline(body, textarea ? textarea.selectionStart : body.length, textarea ? textarea.selectionEnd : body.length, markdown);
    caretAfterInsert.current = result.caret;
    change({ body: result.text });
    setMessage(t.buttonInserted);
  }

  // After an insertion, the caret goes right after the image or button in the text (the dialog has returned focus to
  // its opener).
  useEffect(() => {
    if (imageDialog !== null || buttonDialog) return;
    const markdown = pendingVisualInsert.current;
    if (markdown !== null) {
      pendingVisualInsert.current = null;
      visualInsert.current?.(markdown);
      return;
    }
    // The next change of the text after the insertion is the visual editor reporting it.
    if (announceVisualInsert.current !== null) {
      setMessage(announceVisualInsert.current);
      announceVisualInsert.current = null;
      return;
    }
    const caret = caretAfterInsert.current;
    if (caret === null || !bodyRef.current) return;
    caretAfterInsert.current = null;
    bodyRef.current.focus();
    bodyRef.current.setSelectionRange(caret, caret);
  }, [form.body, imageDialog, buttonDialog, mode]);

  const editorMessages = useMemo(() => t as Record<string, string>, [t]);
  // The visual editor's own Insert image (#48): the status is announced once the editor reports the new text.
  const richImages = useMemo<RichImageSettings>(() => ({
    translations: t, locale, maxBytes: maxImageBytes, onInserted: () => { announceVisualInsert.current = t.imageInserted; },
  }), [t, locale, maxImageBytes]);

  if (loading) return <p className="loading-note" role="status">{t.loadingArticle}</p>;
  if (loadError) {
    return (
      <section className="state-panel" aria-labelledby="write-title">
        <h1 id="write-title" ref={headingRef} tabIndex={-1}>{t.articleUnavailableHeading}</h1>
        <p role="alert">{loadError}</p>
      </section>
    );
  }

  const note = article ? latestNote(article.events, proposing) : null;
  const bodyLength = [...form.body].length;
  const resubmit = article !== null && (article.status === 'changes_requested' || article.status === 'rejected');
  const heading = proposing ? t.proposeEditHeading : article ? t.editArticleHeading : t.writeHeading;
  const levelLabel = (level: number) => `${level} · ${t[`securityLevel.${level}` as keyof Translations]}`;
  /** A read-only article, or a save in flight: its editing controls are disabled, the dialogs still open to be read. */
  const locked = !editable || busy;
  const saveLabel = isDraft ? t.saveDraft : t.saveChanges;
  const submitLabel = proposing ? (article?.revision ? t.updateRevision : t.submitRevision) : canSubmit ? (resubmit ? t.resubmit : t.submitForReview) : t.saveChanges;
  /** What the closed dialogs hold, under the text: the category, the release date, the level and whether a cover is set. */
  const summary = [
    proposing ? '' : categories.find((category) => category.id === form.categoryId)?.name ?? '',
    form.releaseDate ? formatReleaseDate(form.releaseDate, locale) : '',
    proposing ? '' : levelLabel(editorApproved ? form.securityLevel : form.suggestedLevel),
    !proposing && (form.coverUploadId || form.coverUrl) ? t.coverSet : '',
  ].filter(Boolean);
  /** An editor bar icon that opens a dialog, marked while a field in it has an error. */
  const panelButton = (name: 'cover' | 'details', label: string, icon: ReactNode, names: string[]) => {
    const invalid = names.some((field) => fields[field]);
    const accessible = invalid ? formatTranslation(t.editorNeedsAttention, { name: label }) : label;
    return (
      <button type="button" className={`button button-secondary button-icon${invalid ? ' has-error' : ''}`} title={accessible}
        aria-label={accessible} aria-haspopup="dialog" onClick={() => setPanel(name)}>{icon}</button>
    );
  };

  return (
    <section className="write-page" aria-labelledby="write-title">
      <p className="eyebrow">{article ? t[`status.${article.status}` as keyof Translations] : t.statusNew}</p>
      <h1 id="write-title" ref={headingRef} tabIndex={-1}>{heading}</h1>
      {!editable && <p className="admin-notice">{t.readOnlyArticle}</p>}
      {proposing && <p className="admin-notice">{t.proposeEditNotice}</p>}
      {editorApproved && article?.status === 'published' && <p className="admin-notice">{t.editInPlaceNotice}</p>}
      {note && <p className="review-note"><strong>{formatTranslation(t.noteFrom, { name: note.actorName })}</strong> {note.note}</p>}
      <div role="status" className="write-status">{message && <p className="success-note">{message}</p>}</div>
      {formError && <p className="error-note" role="alert">{formError}</p>}
      <form className="write-form" noValidate onSubmit={(event) => void submit(event)} aria-labelledby="write-title">
        {/* Not a disabled fieldset: that would disable the Cover image and Article details icons too, and a read-only
            article's details are read there. Each editing control is disabled by itself. */}
        <fieldset>
          <TextField label={t.fieldTitle} disabled={locked} value={form.title} maxLength={ARTICLE_LIMITS.title.max} required error={fields.title}
            onChange={(event) => change({ title: event.target.value })} />
          <FormField label={t.fieldSummary} error={fields.summary}
            help={formatTranslation(t.summaryHelp, { count: [...form.summary].length, max: ARTICLE_LIMITS.summary.max })}>
            {(control) => (
              <textarea {...control} disabled={locked} rows={3} value={form.summary} maxLength={ARTICLE_LIMITS.summary.max}
                onChange={(event) => change({ summary: event.target.value })} />
            )}
          </FormField>

          <section className="write-body" aria-labelledby="write-body-title">
            <h2 id="write-body-title">{t.fieldBody}</h2>
            {/* The editor bar, as the AGT Knowledge Base's (#48): the mode switch, then icons for the insertions, the Cover image
                and Article details dialogs, the guide, the preview, Save and Submit, each named by its tooltip and label. */}
            <div className="editor-toolbar">
              <div className="segmented-control" role="group" aria-label={t.editorMode}>
                <button type="button" className={mode === 'plain' ? 'active' : undefined} aria-pressed={mode === 'plain'} disabled={locked}
                  onClick={() => setMode('plain')}>{t.editorPlain}</button>
                <button type="button" className={mode === 'visual' ? 'active' : undefined} aria-pressed={mode === 'visual'} disabled={locked}
                  onClick={() => setMode('visual')}>{t.editorVisual}</button>
              </div>
              <div className="editor-toolbar-actions">
                <button type="button" className="button button-secondary button-icon" title={t.insertImage} aria-label={t.insertImage} disabled={locked}
                  onClick={() => setImageDialog('body')}><ImagePlusIcon /></button>
                <button type="button" className="button button-secondary button-icon" title={t.insertButton} aria-label={t.insertButton} disabled={locked}
                  onClick={() => setButtonDialog(true)}><ButtonShapeIcon /></button>
                {!proposing && panelButton('cover', t.coverImage, <CoverImageIcon />, COVER_FIELDS)}
                {panelButton('details', t.articleDetails, <SlidersIcon />, DETAIL_FIELDS)}
                <a className="button button-secondary button-icon" href={MARKDOWN_GUIDE_URL} target="_blank" rel="noopener noreferrer"
                  title={t.editorGuide} aria-label={t.editorGuide}><GuideIcon /></a>
                <button type="button" className="button button-secondary button-icon" aria-pressed={showPreview}
                  title={showPreview ? t.hidePreview : t.showPreview} aria-label={showPreview ? t.hidePreview : t.showPreview}
                  onClick={() => setShowPreview((shown) => !shown)}>
                  {showPreview ? <EyeOffIcon /> : <EyeIcon />}
                </button>
                {canSubmit && (
                  <button className="button button-secondary button-icon" type="button" title={saveLabel} aria-label={saveLabel} disabled={locked}
                    onClick={() => void save(false)}><SaveIcon /></button>
                )}
                {editable && (
                  <button className={`button button-icon ${canSubmit || proposing ? 'button-primary' : 'button-secondary'}`} type="submit"
                    title={submitLabel} aria-label={submitLabel} disabled={locked}>
                    {canSubmit || proposing ? <SendIcon /> : <SaveIcon />}
                  </button>
                )}
              </div>
            </div>
            <div className={showPreview ? 'editor-workspace with-preview' : 'editor-workspace'}>
              <div className="write-input editor-input-panel">
                {mode === 'plain' ? (
                  <textarea ref={bodyRef} disabled={locked} className="markdown-textarea" aria-labelledby="write-body-title" aria-describedby="write-body-help"
                    aria-invalid={fields.body ? true : undefined} value={form.body} required
                    onChange={(event) => change({ body: event.target.value })} />
                ) : (
                  <Suspense fallback={<p className="loading-note" role="status">{t.loadingVisualEditor}</p>}>
                    <RichMarkdownEditor value={form.body} messages={editorMessages} labelledBy="write-body-title" insertRef={visualInsert}
                      images={richImages}
                      onChange={(body) => { if (body !== form.body) change({ body }); }}
                      onUnsupported={() => { setMode('plain'); setMessage(t.visualEditorUnsupported); }} />
                  </Suspense>
                )}
                <small id="write-body-help" className="field-help">
                  {formatTranslation(t.bodyHelp, { count: bodyLength, max: ARTICLE_LIMITS.body.max })}
                </small>
                {fields.body && <small className="field-error">{fields.body}</small>}
              </div>
              {showPreview && (
                <aside className="write-preview preview-panel" aria-labelledby="write-preview-title">
                  <h2 id="write-preview-title">{t.preview}</h2>
                  <h3 className="write-preview-title">{form.title.trim() || t.untitled}</h3>
                  <Markdown labels={{ image: t.markdownImage, footnotes: t.markdownFootnotes, footnoteBack: t.markdownFootnoteBack }}>
                    {form.body}
                  </Markdown>
                </aside>
              )}
            </div>
          </section>

          {summary.length > 0 && <p className="write-details-summary">{summary.join(' · ')}</p>}
          {proposing && article?.actions.includes('withdrawRevision') && (
            <div className="form-actions">
              <button className="button danger" type="button" disabled={busy} onClick={() => void withdrawOwnRevision()}>{t.withdrawRevision}</button>
            </div>
          )}
        </fieldset>
      </form>
      {panel === 'cover' && (
        <EditorPanelDialog id="cover-dialog" title={t.coverImage} doneLabel={t.editorDone} disabled={locked}
          onClose={() => setPanel(null)}>
          <div className="write-cover">
            <p className="field-help">{t.coverHelp}</p>
            {(form.coverUploadId ? coverPreview : form.coverUrl) && (
              <div className="write-cover-preview">
                <SafeImage key={form.coverUploadId ? coverPreview : form.coverUrl} className="cover-image"
                  src={form.coverUploadId ? coverPreview : form.coverUrl} alt={form.coverAlt} fallbackAlt={t.coverImage} />
              </div>
            )}
            {fields.coverUploadId && <p className="field-error">{fields.coverUploadId}</p>}
            <div className="form-actions write-cover-actions">
              <button type="button" className="button button-secondary" onClick={() => setImageDialog('cover')}>
                {form.coverUploadId ? t.replaceCover : t.uploadCover}
              </button>
              {(form.coverUploadId || form.coverUrl) && (
                <button type="button" className="button button-secondary"
                  onClick={() => { change({ coverUploadId: '', coverUrl: '', coverAlt: '' }); setCoverPreview(''); }}>
                  {t.removeCover}
                </button>
              )}
            </div>
            {!form.coverUploadId && (
              <TextField label={t.coverUrl} type="url" inputMode="url" value={form.coverUrl} maxLength={ARTICLE_LIMITS.coverUrl.max}
                error={fields.coverUrl} help={t.coverUrlHelp} onChange={(event) => change({ coverUrl: event.target.value })} />
            )}
            {(form.coverUploadId || form.coverUrl) && (
              <TextField label={t.imageAlt} value={form.coverAlt} maxLength={ARTICLE_LIMITS.coverAlt.max} required
                error={fields.coverAlt} help={t.imageAltHelp} onChange={(event) => change({ coverAlt: event.target.value })} />
            )}
          </div>
        </EditorPanelDialog>
      )}
      {panel === 'details' && (
        <EditorPanelDialog id="details-dialog" title={t.articleDetails} doneLabel={t.editorDone} disabled={locked}
          onClose={() => setPanel(null)}>
          <div className="write-row">
            <TextField label={t.fieldReleaseDate} type="date" value={form.releaseDate} required error={fields.releaseDate}
              readOnly={proposing} help={t.releaseDateHelp} onChange={(event) => change({ releaseDate: event.target.value })} />
            <TextField label={t.columnLocation} value={form.location} maxLength={ARTICLE_LIMITS.location.max} error={fields.location}
              onChange={(event) => change({ location: event.target.value })} />
          </div>
          {!proposing && (
            <div className="write-row">
              <FormField label={t.columnCategory} error={fields.categoryId}>
                {(control) => (
                  <select {...control} value={form.categoryId} required onChange={(event) => change({ categoryId: event.target.value })}>
                    {categories.map((category) => (
                      <option key={category.id} value={category.id} disabled={!category.active}>{category.name}</option>
                    ))}
                  </select>
                )}
              </FormField>
              <FormField label={t.fieldCivilization} error={fields.civilizationId} help={t.civilizationHelp}>
                {(control) => (
                  <select {...control} value={form.civilizationId} onChange={(event) => change({ civilizationId: event.target.value })}>
                    <option value="">{t.noCivilization}</option>
                    {civilizations.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                  </select>
                )}
              </FormField>
            </div>
          )}
          {!proposing && !approved && (
            <FormField label={t.fieldSuggestedLevel} error={fields.suggestedLevel} help={t.suggestedLevelHelp}>
              {(control) => (
                <select {...control} value={form.suggestedLevel} onChange={(event) => change({ suggestedLevel: Number(event.target.value) })}>
                  {levels.map((level) => <option key={level} value={level}>{levelLabel(level)}</option>)}
                  {form.suggestedLevel > maxLevel && <option value={form.suggestedLevel}>{levelLabel(form.suggestedLevel)}</option>}
                </select>
              )}
            </FormField>
          )}
          {editorApproved && (
            <div className="write-row">
              <FormField label={t.columnLevel} error={fields.securityLevel} help={t.finalLevelHelp}>
                {(control) => (
                  <select {...control} value={form.securityLevel}
                    onChange={(event) => {
                      const level = Number(event.target.value);
                      change({ securityLevel: level, announce: level > 0 ? false : form.announce });
                    }}>
                    {levels.map((level) => <option key={level} value={level}>{levelLabel(level)}</option>)}
                  </select>
                )}
              </FormField>
              <div className="text-field">
                <label className="checkbox-field">
                  <input type="checkbox" checked={form.announce} disabled={form.securityLevel > 0}
                    onChange={(event) => change({ announce: event.target.checked })} />
                  {t.fieldAnnounce}
                </label>
                <small className="field-help">{t.announceHelp}</small>
                {fields.announce && <small className="field-error">{fields.announce}</small>}
              </div>
            </div>
          )}
        </EditorPanelDialog>
      )}
      {imageDialog && (
        <ImageDialog translations={t} locale={locale} maxBytes={maxImageBytes}
          title={imageDialog === 'body' ? t.insertImage : t.uploadCover}
          confirmLabel={imageDialog === 'body' ? t.insertImage : t.uploadCover}
          initialAlt={imageDialog === 'cover' ? form.coverAlt : ''}
          onCancel={() => setImageDialog(null)}
          onDone={(upload, alt) => {
            if (imageDialog === 'body') insertImage(upload.url, alt);
            else {
              change({ coverUploadId: upload.id, coverUrl: '', coverAlt: alt });
              setCoverPreview(upload.url);
              setMessage(t.coverUploaded);
            }
            setImageDialog(null);
          }} />
      )}
      {buttonDialog && (
        <ButtonDialog translations={t} onCancel={() => setButtonDialog(false)}
          onDone={(markdown) => { insertButton(markdown); setButtonDialog(false); }} />
      )}
      {article && <ArticleHistory events={article.events} translations={t} locale={locale} offsetMinutes={offsetMinutes} />}
    </section>
  );
}

/** Whether a member may write: Reporters and above (plan §3). */
export const canWrite = (member: MemberSession | null | undefined): boolean => member != null && roleAtLeast(member.role, 'Reporter');
