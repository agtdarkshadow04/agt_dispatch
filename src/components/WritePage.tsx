import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { MemberSession } from '../lib/api';
import { roleAtLeast } from '../lib/api';
import { getCategories } from '../lib/articleApi';
import type { Category, ManagedArticle, RevisionContent } from '../lib/articles';
import { utcToday } from '../lib/articles';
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
import { EyeIcon, EyeOffIcon, GuideIcon } from './Icons';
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
  const showErrors = (errors: FieldError[]) =>
    setFields(Object.fromEntries(errors.map((error) => [error.field, fieldErrorText(error, labels[error.field] ?? error.field, t)])));
  const fail = (error: unknown) => {
    if (error instanceof ApiError && error.fields?.length) showErrors(error.fields);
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
        fail(error);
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
    if (!result.ok) { showErrors(result.errors); return false; }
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
      fail(error);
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
        <fieldset disabled={!editable || busy}>
          <TextField label={t.fieldTitle} value={form.title} maxLength={ARTICLE_LIMITS.title.max} required error={fields.title}
            onChange={(event) => change({ title: event.target.value })} />
          <FormField label={t.fieldSummary} error={fields.summary}
            help={formatTranslation(t.summaryHelp, { count: [...form.summary].length, max: ARTICLE_LIMITS.summary.max })}>
            {(control) => (
              <textarea {...control} rows={3} value={form.summary} maxLength={ARTICLE_LIMITS.summary.max}
                onChange={(event) => change({ summary: event.target.value })} />
            )}
          </FormField>

          <section className="write-body" aria-labelledby="write-body-title">
            <h2 id="write-body-title">{t.fieldBody}</h2>
            {/* The AGT Knowledge Base's editor bar (#48): the mode switch, then the insertions, the guide and the preview. */}
            <div className="editor-toolbar">
              <div className="segmented-control" role="group" aria-label={t.editorMode}>
                <button type="button" className={mode === 'plain' ? 'active' : undefined} aria-pressed={mode === 'plain'}
                  onClick={() => setMode('plain')}>{t.editorPlain}</button>
                <button type="button" className={mode === 'visual' ? 'active' : undefined} aria-pressed={mode === 'visual'}
                  onClick={() => setMode('visual')}>{t.editorVisual}</button>
              </div>
              <div className="editor-toolbar-actions">
                <button type="button" className="button button-secondary" onClick={() => setImageDialog('body')}>{t.insertImage}</button>
                <button type="button" className="button button-secondary" onClick={() => setButtonDialog(true)}>{t.insertButton}</button>
                <a className="button button-secondary button-icon" href={MARKDOWN_GUIDE_URL} target="_blank" rel="noopener noreferrer"
                  title={t.editorGuide} aria-label={t.editorGuide}><GuideIcon /></a>
                <button type="button" className="button button-secondary button-icon" aria-pressed={showPreview}
                  title={showPreview ? t.hidePreview : t.showPreview} aria-label={showPreview ? t.hidePreview : t.showPreview}
                  onClick={() => setShowPreview((shown) => !shown)}>
                  {showPreview ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
            </div>
            <div className={showPreview ? 'editor-workspace with-preview' : 'editor-workspace'}>
              <div className="write-input editor-input-panel">
                {mode === 'plain' ? (
                  <textarea ref={bodyRef} className="markdown-textarea" aria-labelledby="write-body-title" aria-describedby="write-body-help"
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

          {!proposing && (
            <fieldset className="write-cover">
              <legend>{t.coverImage}</legend>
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
            </fieldset>
          )}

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

          <div className="form-actions">
            {proposing && article?.actions.includes('withdrawRevision') && (
              <button className="button danger" type="button" onClick={() => void withdrawOwnRevision()}>{t.withdrawRevision}</button>
            )}
            {canSubmit && (
              <button className="button button-secondary" type="button" onClick={() => void save(false)}>{isDraft ? t.saveDraft : t.saveChanges}</button>
            )}
            {editable && (
              <button className="button button-primary" type="submit">
                {proposing ? (article?.revision ? t.updateRevision : t.submitRevision) : canSubmit ? (resubmit ? t.resubmit : t.submitForReview) : t.saveChanges}
              </button>
            )}
          </div>
        </fieldset>
      </form>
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
