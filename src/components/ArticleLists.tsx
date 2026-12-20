import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MemberSession } from '../lib/api';
import { getCategories } from '../lib/articleApi';
import type { ArticleStatus, Category, ManagedArticle } from '../lib/articles';
import { DELETED_DAYS, MAX_NOTE_LENGTH } from '../lib/articleRules';
import { formatReleaseDate, formatTimestamp } from '../lib/articles';
import { ApiError, apiDownload } from '../lib/client';
import { downloadArticleMarkdown, downloadBlob } from '../lib/download';
import { roleAtLeast } from '../lib/api';
import type { FieldError } from '../lib/errors';
import { errorText, fieldErrorText } from '../lib/errors';
import { writeHref } from '../lib/pages';
import type { Approval, ArticleSource, ArticleTransition, ListScope, RevisionAction } from '../lib/writingApi';
import { listArticles, memberSource } from '../lib/writingApi';
import type { Translations } from '../translations';
import { formatTranslation } from '../translations';
import { ArticleHistory, latestNote } from './ArticleHistory';
import { ConfirmDialog } from './ConfirmDialog';
import { FormField } from './FormField';
import { ImportDialog } from './ImportDialog';
import { NavLink } from './NavLink';
import { RevisionDiff } from './RevisionDiff';
import { TextField } from './TextField';

interface ListProps {
  scope: ListScope;
  member: MemberSession;
  translations: Translations;
  locale: string;
  offsetMinutes: number;
  /** Opens the write page: a new article (null) or an existing one. */
  onEdit: (id: string | null) => void;
  /** Something changed that the header counts count. */
  onChanged: () => void;
  /** A status message from the page that sent the member here, e.g. after a submission. */
  initialMessage?: string;
  /** `site.publicUrl`, for the absolute image links of Markdown downloads (#33). */
  publicUrl: string | null;
  /** In a tab of the Moderation dialog (#55): the tab names the list, so no `h1`, no focus move, and `h3` cards. */
  embedded?: boolean;
}

/** Every action a list offers: a status change, a decision on a proposed edit, approval or discarding a draft. */
type ListAction = ArticleTransition | `revision-${RevisionAction}` | 'approve' | 'discard';

/** The rule names of `allowedArticleActions()` (src/lib/articleRules.ts) and what each does in a list. */
const ACTION_OF: Record<string, ListAction> = {
  submit: 'submit', withdraw: 'withdraw', redraft: 'redraft', discard: 'discard', approve: 'approve', requestChanges: 'request-changes',
  reject: 'reject', publishNow: 'publish-now', unschedule: 'unschedule', unpublish: 'unpublish', republish: 'republish', pin: 'pin',
  unpin: 'unpin', delete: 'delete', restore: 'restore', requestDeletion: 'request-deletion', acceptDeletion: 'accept-deletion',
  declineDeletion: 'decline-deletion', acceptRevision: 'revision-accept', requestRevisionChanges: 'revision-request-changes',
  rejectRevision: 'revision-reject', withdrawRevision: 'revision-withdraw',
};

/** Actions that ask first, with a note (`required`: the note must be written) or a reason. */
const ASKS: Partial<Record<ListAction, { note: 'required' | 'optional' | 'none'; danger: boolean }>> = {
  discard: { note: 'none', danger: true },
  'request-changes': { note: 'required', danger: false },
  reject: { note: 'optional', danger: true },
  unpublish: { note: 'optional', danger: true },
  delete: { note: 'optional', danger: true },
  'request-deletion': { note: 'optional', danger: false },
  'accept-deletion': { note: 'optional', danger: true },
  'decline-deletion': { note: 'optional', danger: false },
  'revision-request-changes': { note: 'required', danger: false },
  'revision-reject': { note: 'optional', danger: true },
};

const PRIMARY: ListAction[] = ['submit', 'approve', 'publish-now', 'republish', 'restore', 'revision-accept'];

/** The statuses All articles filters by (#42), in the order of the workflow. */
const ALL_STATUSES: ArticleStatus[] = ['draft', 'submitted', 'changes_requested', 'rejected', 'scheduled', 'published', 'unpublished'];

/** Whether an article still belongs in one of the member pages' lists after a change (All articles: in its filter). */
function stays(scope: ListScope, article: ManagedArticle, status: ArticleStatus | '' = ''): boolean {
  if (scope === 'all') return article.deletedAt === null && (!status || article.status === status);
  if (scope === 'queue') return article.deletedAt === null && (article.status === 'submitted' || article.revision?.status === 'submitted');
  if (scope === 'deletions') return article.deletedAt === null && article.deletionRequest?.status === 'open';
  if (scope === 'deleted') return article.deletedAt !== null;
  return article.deletedAt === null;
}

/**
 * The writing pages' lists (#8, plan §4, §6): `?page=my-articles` (the member's own), `?page=review` (the Editors'
 * queue, oldest first), `?page=deletions` and `?page=deleted` (Chief Editors), and `?page=all-articles` (#42,
 * Editors and Chief Editors: every article within their level but deleted ones and other members' drafts, last changed
 * first, with a status filter and its counts).
 */
function ArticleList({ scope, member, translations: t, onEdit, embedded = false, ...rest }: ListProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const importRef = useRef<HTMLButtonElement>(null);
  const [importing, setImporting] = useState(false);
  // After an import, the list loads again with the new drafts, and says how many there are.
  const [reload, setReload] = useState(0);
  const [importMessage, setImportMessage] = useState('');
  // All articles' filter and its counts (#42); every page of the list brings the counts, and after an action, which
  // reloads no page, one short request refreshes them.
  const [status, setStatus] = useState<ArticleStatus | ''>('');
  const [statuses, setStatuses] = useState<Record<string, number> | null>(null);
  const source = useMemo(() => memberSource(scope, status || null), [scope, status]);
  const refreshStatuses = useCallback(async () => {
    try {
      setStatuses((await listArticles('all', null, undefined, null, 1)).statuses ?? null);
    } catch {
      // The list shows its own errors; the counts keep their last values.
    }
  }, []);
  useEffect(() => {
    if (!embedded) headingRef.current?.focus();
  }, [scope, embedded]);
  const headings: Record<ListScope, { title: string; intro: string; empty: string }> = {
    mine: { title: t.myArticles, intro: t.myArticlesIntro, empty: t.noMyArticles },
    queue: { title: t.reviewQueue, intro: t.reviewIntro, empty: t.queueEmpty },
    deletions: { title: t.deletionRequests, intro: t.deletionRequestsIntro, empty: t.noDeletionRequests },
    deleted: { title: t.deletedArticles, intro: formatTranslation(t.deletedIntro, { days: DELETED_DAYS }), empty: t.noDeletedArticles },
    all: { title: t.allArticles, intro: t.allArticlesIntro, empty: status ? t.noArticlesWithStatus : t.noAllArticles },
  };
  const option = (label: string, count: number | undefined) => (statuses ? formatTranslation(t.countedLink, { label, count: count ?? 0 }) : label);
  const total = statuses ? Object.values(statuses).reduce((sum, count) => sum + count, 0) : 0;
  const heading = headings[scope];
  return (
    <section className="article-lists" aria-labelledby={embedded ? undefined : 'article-list-title'}>
      {!embedded && <h1 id="article-list-title" ref={headingRef} tabIndex={-1}>{heading.title}</h1>}
      <p>{heading.intro}</p>
      {scope === 'mine' && (
        <>
          <p><NavLink className="button button-primary" href={writeHref(null)} onNavigate={() => onEdit(null)}>{t.writeArticle}</NavLink></p>
          <ExportArticles path="/api/member/articles/export" fallbackName="dispatch-articles.zip" translations={t}
            help={roleAtLeast(member.role, 'Editor') ? t.exportArticlesHelpEditor : t.exportArticlesHelp} />
          <p>
            <button ref={importRef} type="button" className="button button-secondary" onClick={() => setImporting(true)}>{t.importArticles}</button>
          </p>
          {importing && (
            <ImportDialog translations={t} locale={rest.locale} maxLevel={member.securityLevel} publicUrl={rest.publicUrl}
              onClose={(imported) => {
                setImporting(false);
                importRef.current?.focus();
                if (imported > 0) {
                  setImportMessage(formatTranslation(t.importedDrafts, { count: imported }));
                  setReload((current) => current + 1);
                  rest.onChanged();
                }
              }} />
          )}
        </>
      )}
      {scope === 'all' && (
        <div className="list-toolbar">
          <FormField label={t.statusFilter}>
            {(field) => (
              <select {...field} value={status} onChange={(event) => setStatus(event.target.value as ArticleStatus | '')}>
                <option value="">{option(t.allStatuses, total)}</option>
                {ALL_STATUSES.map((value) => (
                  <option key={value} value={value}>{option(t[`status.${value}`], statuses?.[value])}</option>
                ))}
              </select>
            )}
          </FormField>
        </div>
      )}
      <ManagedArticles key={`${reload}:${status}`} view={scope} source={source} stays={(article) => stays(scope, article, status)}
        maxLevel={member.securityLevel} translations={t} onEdit={onEdit} empty={heading.empty} cardHeadingLevel={embedded ? 3 : 2} {...rest}
        onChanged={() => {
          rest.onChanged();
          if (scope === 'all') void refreshStatuses();
        }}
        onLoaded={scope === 'all' ? (page) => setStatuses(page.statuses ?? null) : undefined}
        initialMessage={importMessage || rest.initialMessage} />
    </section>
  );
}

/**
 * **Export as Markdown (ZIP)** (#33): the bulk export, fetched rather than followed as a link, so the request carries
 * the app's client header (LOG-13) and an error shows in the reader's language. Shared with the Admin's Articles tab.
 */
export function ExportArticles({ path, fallbackName, help, translations: t }: {
  path: string;
  fallbackName: string;
  help: string;
  translations: Translations;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const helpId = useId();
  const download = async () => {
    setBusy(true);
    setStatus(t.exportingArticles);
    setProblem('');
    try {
      const { blob, fileName } = await apiDownload(path, fallbackName);
      downloadBlob(blob, fileName);
      setStatus(t.articlesExported);
    } catch (error) {
      setStatus('');
      setProblem(errorText(error, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="article-export">
      <p>
        <button type="button" className="button button-secondary" disabled={busy} aria-describedby={helpId} onClick={() => void download()}>
          {t.exportArticles}
        </button>
      </p>
      <p className="field-help" id={helpId}>{help}</p>
      <div role="status">{status && <p className="field-help">{status}</p>}</div>
      {problem && <p className="error-note" role="alert">{problem}</p>}
    </div>
  );
}

export interface ManagedArticlesProps {
  /** Which list this is: decides what each card shows (notes, dates, a proposed edit open or closed). */
  view: ListScope | 'admin';
  source: ArticleSource;
  /** Whether an article still belongs in the list after a change. */
  stays: (article: ManagedArticle) => boolean;
  /** The highest final level approval offers: the member's own level, or 5 for the Admin (plan §3). */
  maxLevel: number;
  translations: Translations;
  locale: string;
  offsetMinutes: number;
  /** Opens the write page; without it, no Edit links (the Admin never edits content). */
  onEdit?: (id: string | null) => void;
  /** Something changed that the counts count. */
  onChanged: () => void;
  /** Each loaded page, for counts that come with it (the Admin's tab). */
  onLoaded?: (page: Awaited<ReturnType<ArticleSource['list']>>) => void;
  /** A status message from the page that sent the member here, e.g. after a submission. */
  initialMessage?: string;
  empty: string;
  /** The cards' heading level: 2 under a page's `h1`, 3 under the Admin tab's `h2`. */
  cardHeadingLevel?: 2 | 3;
  /** `site.publicUrl`, for the absolute image links of **Download as Markdown** (#33). */
  publicUrl: string | null;
}

/**
 * A list of articles with their status, notes, history, proposed edit and the actions the server allows (`actions`);
 * the destructive actions and those with a note ask first, and approval asks for its fields. Shared by the member
 * pages and the Admin's Articles tab (plan §3, §6), which differ only in their `source`.
 */
export function ManagedArticles({
  view, source, stays: belongs, maxLevel, translations: t, locale, offsetMinutes, onEdit, onChanged, onLoaded, initialMessage = '', empty,
  cardHeadingLevel = 2, publicUrl,
}: ManagedArticlesProps) {
  const [articles, setArticles] = useState<ManagedArticle[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState(initialMessage);
  const [problem, setProblem] = useState('');
  const [pending, setPending] = useState<{ article: ManagedArticle; action: ListAction } | null>(null);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState('');
  const [approving, setApproving] = useState<ManagedArticle | null>(null);

  // Read at call time, so a language change neither refetches the list nor leaves a later error in the old language.
  const latest = useRef({ t, onLoaded });
  latest.current = { t, onLoaded };
  const load = useCallback(async (cursor: string | null) => {
    try {
      const page = await source.list(cursor);
      setArticles((current) => (cursor ? [...current, ...page.items] : page.items));
      setNextCursor(page.nextCursor);
      latest.current.onLoaded?.(page);
    } catch (error) {
      setProblem(errorText(error, latest.current.t));
    } finally {
      setLoading(false);
    }
  }, [source]);

  useEffect(() => {
    setLoading(true);
    setArticles([]);
    setNextCursor(null);
    void load(null);
  }, [load]);

  const replace = (updated: ManagedArticle) => {
    setArticles((current) => (belongs(updated)
      ? current.map((item) => (item.id === updated.id ? updated : item))
      : current.filter((item) => item.id !== updated.id)));
  };

  const done: Record<ListAction, string> = {
    submit: t.articleSubmitted, withdraw: t.articleWithdrawn, redraft: t.articleRedrafted, discard: t.articleDiscarded,
    approve: t.articleApproved, 'request-changes': t.changesRequestedDone, reject: t.articleRejected, 'publish-now': t.articlePublished,
    unschedule: t.articleUnscheduled, unpublish: t.articleUnpublished, republish: t.articlePublished, pin: t.articlePinned,
    unpin: t.articleUnpinned, delete: t.articleDeleted, restore: t.articleRestored, 'request-deletion': t.deletionRequested,
    'accept-deletion': t.articleDeleted, 'decline-deletion': t.deletionDeclined, 'revision-accept': t.revisionAccepted,
    'revision-request-changes': t.revisionReturned, 'revision-reject': t.revisionRejected, 'revision-withdraw': t.revisionWithdrawn,
  };

  const run = async (article: ManagedArticle, action: ListAction, text?: string) => {
    setProblem('');
    setMessage('');
    try {
      if (action === 'discard') {
        await source.discard(article);
        setArticles((current) => current.filter((item) => item.id !== article.id));
      } else if (action.startsWith('revision-')) {
        replace((await source.decideRevision(article, action.slice('revision-'.length) as RevisionAction, text)).article);
      } else {
        replace((await source.transition(article, action as ArticleTransition, text)).article);
      }
      setPending(null);
      setMessage(done[action]);
      onChanged();
    } catch (error) {
      const field = error instanceof ApiError ? error.fields?.find((candidate) => candidate.field === 'note' || candidate.field === 'reason') : undefined;
      if (field) {
        setNoteError(fieldErrorText(field, t.reviewNote, t));
        return;
      }
      setPending(null);
      setProblem(errorText(error, t));
    }
  };

  const ask = (article: ManagedArticle, action: ListAction) => {
    setNote('');
    setNoteError('');
    if (action === 'approve') setApproving(article);
    else if (ASKS[action]) setPending({ article, action });
    else void run(article, action);
  };

  const confirmPending = () => {
    if (!pending) return;
    if (ASKS[pending.action]?.note === 'required' && !note.trim()) {
      setNoteError(fieldErrorText({ code: 'required', message: '' }, t.reviewNote, t));
      return;
    }
    void run(pending.article, pending.action, note);
  };

  const label = (action: ListAction, article: ManagedArticle): string => ({
    submit: article.status === 'draft' ? t.submitForReview : t.resubmit, withdraw: t.withdraw, redraft: t.redraft, discard: t.discard,
    approve: t.approve, 'request-changes': t.requestChanges, reject: t.reject, 'publish-now': t.publishNow, unschedule: t.unschedule,
    unpublish: t.unpublish, republish: t.republish, pin: t.pin, unpin: t.unpin, delete: t.deleteArticle, restore: t.restoreArticle,
    'request-deletion': t.requestDeletion, 'accept-deletion': t.acceptDeletion, 'decline-deletion': t.declineDeletion,
    'revision-accept': t.acceptRevision, 'revision-request-changes': t.requestChanges, 'revision-reject': t.rejectRevision,
    'revision-withdraw': t.withdrawRevision,
  } satisfies Record<ListAction, string>)[action];

  const confirmText = (action: ListAction, title: string) => formatTranslation(({
    discard: t.confirmDiscard, 'request-changes': t.confirmRequestChanges, reject: t.confirmReject, unpublish: t.confirmUnpublish,
    delete: t.confirmDelete, 'request-deletion': t.confirmRequestDeletion, 'accept-deletion': t.confirmDelete,
    'decline-deletion': t.confirmDeclineDeletion, 'revision-request-changes': t.confirmRevisionChanges, 'revision-reject': t.confirmRevisionReject,
  } as Partial<Record<ListAction, string>>)[action] ?? '', { title, days: DELETED_DAYS });

  const status = (article: ManagedArticle) => (article.deletedAt ? t.statusDeleted : t[`status.${article.status}` as keyof Translations]);
  const level = (article: ManagedArticle) => (article.securityLevel === null
    ? formatTranslation(t.suggestedLevelValue, { level: article.suggestedLevel })
    : formatTranslation(t.levelValue, { level: article.securityLevel }));

  const Heading = cardHeadingLevel === 3 ? 'h3' : 'h2';
  return (
    <div className="managed-articles">
      <div role="status">{message && <p className="success-note">{message}</p>}</div>
      {problem && <p className="error-note" role="alert">{problem}</p>}
      {loading ? <p className="loading-note">{t.loadingArticles}</p> : articles.length === 0 ? (
        <p className="empty-note">{empty}</p>
      ) : (
        <ul className="managed-list">
          {articles.map((article) => {
            const headingId = `managed-${article.id}`;
            const authorNote = view === 'mine' ? latestNote(article.events, article.revision !== null) : null;
            const actions = article.actions.filter((action) => action in ACTION_OF).map((action) => ACTION_OF[action]);
            return (
              <li key={article.id}>
                <article className="managed-article" aria-labelledby={headingId}>
                  <p className="article-badges">
                    <span className={`status-pill status-${article.deletedAt ? 'deleted' : article.status}`}>{status(article)}</span>
                    {article.revision && (
                      <span className="status-pill status-revision">
                        {article.revision.status === 'submitted' ? t.revisionWaiting : t.revisionChangesRequested}
                      </span>
                    )}
                    {article.deletionRequest?.status === 'open' && <span className="status-pill status-deletion">{t.deletionRequestOpen}</span>}
                    {article.pinned && <span className="status-pill">{t.pinnedLabel}</span>}
                    <span className="article-badge">{level(article)}</span>
                  </p>
                  <Heading id={headingId}>{article.title || t.untitled}</Heading>
                  <p className="managed-meta">
                    <time dateTime={article.releaseDate}>{formatReleaseDate(article.releaseDate, locale)}</time>
                    {' · '}{article.category.name}
                    {' · '}{formatTranslation(t.byline, { name: article.author.name })}
                  </p>
                  <p className="field-help">
                    {article.deletedAt
                      ? formatTranslation(t.deletedOn, { date: formatTimestamp(article.deletedAt, locale, offsetMinutes) })
                      : (view === 'queue' || view === 'admin') && article.submittedAt && article.status === 'submitted'
                        ? formatTranslation(t.submittedOn, { date: formatTimestamp(article.submittedAt, locale, offsetMinutes) })
                        : formatTranslation(t.lastChanged, { date: formatTimestamp(article.updatedAt, locale, offsetMinutes) })}
                  </p>
                  {authorNote && (
                    <p className="review-note"><strong>{formatTranslation(t.noteFrom, { name: authorNote.actorName })}</strong> {authorNote.note}</p>
                  )}
                  {article.deletionRequest && view !== 'queue' && view !== 'deleted' && (
                    <p className="review-note">
                      <strong>{formatTranslation(article.deletionRequest.status === 'open' ? t.deletionRequestBy : t.deletionRequestDecided, {
                        name: article.deletionRequest.requestedByName, decision: article.deletionRequest.status === 'accepted' ? t.deletionAccepted : t.deletionDeclinedLabel,
                      })}</strong>
                      {article.deletionRequest.reason && <> {article.deletionRequest.reason}</>}
                    </p>
                  )}
                  {(view === 'queue' || view === 'admin') && article.status === 'submitted' && article.summary && <p>{article.summary}</p>}
                  {view === 'admin' && article.revision?.status === 'submitted' && !article.deletedAt && <p className="field-help">{t.revisionEditorDecides}</p>}
                  {article.revision && view !== 'deleted' && (
                    <details open={view === 'queue'}>
                      <summary>{formatTranslation(t.revisionBy, { name: article.revision.authorName })}</summary>
                      <RevisionDiff article={article} proposed={article.revision.content} translations={t} headingLevel={cardHeadingLevel + 1 as 3 | 4} />
                    </details>
                  )}
                  <details>
                    <summary>{t.history}</summary>
                    <ArticleHistory events={article.events} translations={t} locale={locale} offsetMinutes={offsetMinutes} headingLevel={cardHeadingLevel + 1 as 3 | 4} />
                  </details>
                  <div className="form-actions">
                    {onEdit && (article.actions.includes('edit') || article.actions.includes('propose')) && (
                      <NavLink className="button button-secondary" href={writeHref(article.id)} onNavigate={() => onEdit(article.id)}>
                        {article.actions.includes('edit') ? t.edit : article.revision ? t.editRevision : t.proposeEdit}
                        <span className="sr-only">: {article.title || t.untitled}</span>
                      </NavLink>
                    )}
                    {actions.map((action) => (
                      <button key={action} type="button"
                        className={PRIMARY.includes(action) ? 'button button-primary' : ASKS[action]?.danger ? 'button danger' : 'button button-secondary'}
                        onClick={() => ask(article, action)}>
                        {label(action, article)}<span className="sr-only">: {article.title || t.untitled}</span>
                      </button>
                    ))}
                    <button type="button" className="button button-secondary"
                      onClick={() => void downloadArticleMarkdown({ ...article, level: article.securityLevel ?? article.suggestedLevel }, publicUrl)}>
                      {t.downloadMarkdown}<span className="sr-only">: {article.title || t.untitled}</span>
                    </button>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      )}
      {nextCursor && (
        <p><button className="button button-secondary" type="button" onClick={() => void load(nextCursor)}>{t.loadMore}</button></p>
      )}
      {pending && (
        <ConfirmDialog title={label(pending.action, pending.article)} text={confirmText(pending.action, pending.article.title || t.untitled)}
          confirmLabel={label(pending.action, pending.article)} cancelLabel={t.cancel} tone={ASKS[pending.action]?.danger ? 'danger' : 'primary'}
          onConfirm={confirmPending} onCancel={() => setPending(null)}>
          {ASKS[pending.action]?.note !== 'none' && (
            <FormField label={pending.action === 'request-deletion' ? t.deletionReason
              : ASKS[pending.action]?.note === 'required' ? t.reviewNote : t.reviewNoteOptional} error={noteError}>
              {(control) => (
                <textarea {...control} rows={4} value={note} maxLength={MAX_NOTE_LENGTH} onChange={(event) => setNote(event.target.value)} />
              )}
            </FormField>
          )}
        </ConfirmDialog>
      )}
      {approving && (
        <ApproveDialog article={approving} maxLevel={maxLevel} source={source} translations={t}
          onCancel={() => setApproving(null)}
          onApproved={(updated) => {
            setApproving(null);
            replace(updated);
            setMessage(updated.status === 'scheduled' ? t.articleScheduled : t.articleApproved);
            onChanged();
          }} />
      )}
    </div>
  );
}

/**
 * Approval (plan §4): the Editor sets the final level (at most their own), the release date (a later one schedules the
 * article), the category, the civilization and **Announce on Discord** (level 0 only).
 */
function ApproveDialog({ article, maxLevel, source, translations: t, onCancel, onApproved }: {
  article: ManagedArticle;
  maxLevel: number;
  source: ArticleSource;
  translations: Translations;
  onCancel: () => void;
  onApproved: (article: ManagedArticle) => void;
}) {
  const [approval, setApproval] = useState<Approval>({
    securityLevel: Math.min(article.suggestedLevel, maxLevel), releaseDate: article.releaseDate,
    categoryId: article.category.id, civilizationId: article.civilization?.id ?? null, announce: false,
  });
  const [categories, setCategories] = useState<Category[]>([]);
  const [civilizations, setCivilizations] = useState<{ id: string; name: string }[]>([]);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const labels: Record<string, string> = {
    securityLevel: t.columnLevel, releaseDate: t.fieldReleaseDate, categoryId: t.columnCategory, civilizationId: t.fieldCivilization,
    announce: t.fieldAnnounce, title: t.fieldTitle, body: t.fieldBody, summary: t.fieldSummary, location: t.columnLocation,
  };

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([getCategories(controller.signal), source.civilizations(controller.signal)]).then(([active, selected]) => {
      setCategories(active.some((category) => category.id === article.category.id) ? active : [...active, { ...article.category, position: 0, active: false }]);
      setCivilizations(article.civilization && !selected.some((entry) => entry.id === article.civilization!.id) ? [...selected, article.civilization] : selected);
    }).catch((error: unknown) => { if (!controller.signal.aborted) setProblem(errorText(error, t)); });
    return () => controller.abort();
  }, [article]);

  async function approve() {
    setProblem('');
    setFields({});
    try {
      onApproved((await source.approve(article, approval)).article);
    } catch (error) {
      if (error instanceof ApiError && error.fields?.length) {
        setFields(Object.fromEntries(error.fields.map((field: FieldError) => [field.field, fieldErrorText(field, labels[field.field] ?? field.field, t)])));
      } else {
        setProblem(errorText(error, t));
      }
    }
  }

  const change = (next: Partial<Approval>) => setApproval((current) => ({ ...current, ...next }));
  return (
    <ConfirmDialog title={t.approve} text={formatTranslation(t.approveText, { title: article.title || t.untitled })} confirmLabel={t.approve}
      cancelLabel={t.cancel} tone="primary" onConfirm={() => void approve()} onCancel={onCancel}>
      {problem && <p className="error-note" role="alert">{problem}</p>}
      <FormField label={t.columnLevel} error={fields.securityLevel} help={formatTranslation(t.suggestedLevelValue, { level: article.suggestedLevel })}>
        {(control) => (
          <select {...control} value={approval.securityLevel}
            onChange={(event) => {
              const level = Number(event.target.value);
              change({ securityLevel: level, announce: level > 0 ? false : approval.announce });
            }}>
            {Array.from({ length: maxLevel + 1 }, (_, level) => (
              <option key={level} value={level}>{`${level} · ${t[`securityLevel.${level}` as keyof Translations]}`}</option>
            ))}
          </select>
        )}
      </FormField>
      <TextField label={t.fieldReleaseDate} type="date" value={approval.releaseDate} error={fields.releaseDate} help={t.approveDateHelp}
        onChange={(event) => change({ releaseDate: event.target.value })} />
      <FormField label={t.columnCategory} error={fields.categoryId}>
        {(control) => (
          <select {...control} value={approval.categoryId} onChange={(event) => change({ categoryId: event.target.value })}>
            {categories.map((category) => <option key={category.id} value={category.id} disabled={!category.active}>{category.name}</option>)}
          </select>
        )}
      </FormField>
      <FormField label={t.fieldCivilization} error={fields.civilizationId}>
        {(control) => (
          <select {...control} value={approval.civilizationId ?? ''} onChange={(event) => change({ civilizationId: event.target.value || null })}>
            <option value="">{t.noCivilization}</option>
            {civilizations.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
        )}
      </FormField>
      <div className="text-field">
        <label className="checkbox-field">
          <input type="checkbox" checked={approval.announce} disabled={approval.securityLevel > 0}
            onChange={(event) => change({ announce: event.target.checked })} />
          {t.fieldAnnounce}
        </label>
        <small className="field-help">{t.announceHelp}</small>
        {fields.announce && <small className="field-error">{fields.announce}</small>}
      </div>
      {Object.entries(fields).filter(([field]) => !['securityLevel', 'releaseDate', 'categoryId', 'civilizationId', 'announce'].includes(field))
        .map(([field, text]) => <p key={field} className="error-note" role="alert">{text}</p>)}
    </ConfirmDialog>
  );
}

export const MyArticlesPage = (props: Omit<ListProps, 'scope'>) => <ArticleList scope="mine" {...props} />;
export const ReviewPage = (props: Omit<ListProps, 'scope'>) => <ArticleList scope="queue" {...props} />;
export const DeletionRequestsPage = (props: Omit<ListProps, 'scope'>) => <ArticleList scope="deletions" {...props} />;
export const DeletedArticlesPage = (props: Omit<ListProps, 'scope'>) => <ArticleList scope="deleted" {...props} />;
export const AllArticlesPage = (props: Omit<ListProps, 'scope'>) => <ArticleList scope="all" {...props} />;
