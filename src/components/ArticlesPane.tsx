import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { MemberSession } from '../lib/api';
import { roleAtLeast } from '../lib/api';
import { BULK_ACTIONS, bulkTargets, canExport, countOutcomes, keepSelected, scopeHref, scopesFor } from '../lib/articleList';
import type { BulkAction, BulkOutcome, ListScopeName } from '../lib/articleList';
import { searchArticles } from '../lib/articleApi';
import type { ArticleCounts, ArticleStatus, ManagedArticle, ManagedArticlePage } from '../lib/articles';
import { formatReleaseDate } from '../lib/articles';
import { DELETED_DAYS, MAX_NOTE_LENGTH } from '../lib/articleRules';
import { hasSearchFilters, searchFilterErrors } from '../lib/articleSearch';
import type { SearchFilters } from '../lib/articleSearch';
import { DEFAULT_SORT, defaultOrder, isDefaultSort, nextSort } from '../lib/articleSort';
import type { ArticleSort, ListSort } from '../lib/articleSort';
import { ApiError } from '../lib/client';
import { downloadBlob } from '../lib/download';
import { errorText, fieldErrorText } from '../lib/errors';
import { articleHref, writeHref } from '../lib/pages';
import type { ArticleTransition, RevisionAction } from '../lib/writingApi';
import { exportArticles, memberSource } from '../lib/writingApi';
import type { Translations } from '../translations';
import { formatTranslation } from '../translations';
import {
  ACTION_OF, ALL_STATUSES, ASKS, ApproveDialog, ArticleBadges, ArticleDetails, PRIMARY, actionTexts, stays,
} from './ArticleLists';
import type { ListAction } from './ArticleLists';
import { ConfirmDialog } from './ConfirmDialog';
import { ArticleTable, FrontPage, SelectAllBox, SortHeader } from './FrontPage';
import type { ArticleListProps, ColumnSort, RowSelection } from './FrontPage';
import { FormField } from './FormField';
import { ImportDialog } from './ImportDialog';
import { NavLink } from './NavLink';
import { SearchForm } from './SearchForm';
import { usePagedArticles } from './usePagedArticles';

interface ArticlesPaneProps extends ArticleListProps {
  scope: ListScopeName;
  /** The search of the address bar (Published only). */
  filters: SearchFilters;
  member: MemberSession | null;
  /** Changes whenever the reader's level may have changed: the lists load again. */
  readerKey: string;
  counts: ArticleCounts | null;
  offsetMinutes: number;
  publicUrl: string | null;
  /** Whether the search panel starts open (remembered, plan §15.3); a search in the address opens it anyway. */
  searchOpen: boolean;
  onSearchOpen: (open: boolean) => void;
  onScope: (scope: ListScopeName) => void;
  onSearch: (filters: SearchFilters) => void;
  onEdit: (id: string | null) => void;
  onChanged: () => void;
  /** A status message from the page that sent the member here, e.g. after a submission. */
  initialMessage?: string;
}

/**
 * The article list (#55, docs/PLAN.md §15.3): one pane for the front page, search, My articles, All articles and
 * Deleted. A toolbar holds the scope switch, the Search button (Published), Import (writers) and the actions for the
 * selected articles; members select rows with checkboxes; the Date, Article, Category and Author headers sort.
 */
export function ArticlesPane(props: ArticlesPaneProps) {
  const { scope, filters, member, readerKey, counts, translations: t, searchOpen, onSearchOpen, onScope, onSearch } = props;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const importRef = useRef<HTMLButtonElement>(null);
  const [importing, setImporting] = useState(false);
  const [reload, setReload] = useState(0);
  const [importMessage, setImportMessage] = useState('');
  const searching = hasSearchFilters(filters);
  const [panelOpen, setPanelOpen] = useState(searchOpen || searching);
  const writer = member !== null && roleAtLeast(member.role, 'Reporter');
  const scopes = scopesFor(member?.role ?? null);

  useEffect(() => { if (searching) setPanelOpen(true); }, [searching]);
  // The list loads again after an import, which renders the toolbar anew: focus returns to Import afterwards (A11Y-2).
  useEffect(() => { if (reload > 0) importRef.current?.focus(); }, [reload]);

  // A new scope moves focus to its heading (A11Y-3); the page's first list keeps it where it is.
  const firstScope = useRef(true);
  useEffect(() => {
    if (firstScope.current) {
      firstScope.current = false;
      if (scope === 'published' && !searching) return;
    }
    headingRef.current?.focus();
  }, [scope]);

  const headings: Record<ListScopeName, { title: string; intro: string }> = {
    published: { title: t.pageHeading, intro: t.pageIntro },
    mine: { title: t.myArticles, intro: t.myArticlesIntro },
    all: { title: t.allArticles, intro: t.allArticlesIntro },
    deleted: { title: t.deletedArticles, intro: formatTranslation(t.deletedIntro, { days: DELETED_DAYS }) },
  };
  const scopeLabel = (name: ListScopeName) => {
    if (name === 'published') return t.scopePublished;
    if (name === 'mine') return counts?.changesRequested ? formatTranslation(t.countedLink, { label: t.myArticles, count: counts.changesRequested }) : t.myArticles;
    return name === 'all' ? t.allArticles : t.deletedArticles;
  };

  const togglePanel = () => {
    setPanelOpen(!panelOpen);
    onSearchOpen(!panelOpen);
  };

  const toolbar = (
    <>
      {scopes.length > 1 && (
        <div className="scope-switch" role="group" aria-label={t.listScopes}>
          {scopes.map((name) => (
            <NavLink key={name} href={scopeHref(name)} onNavigate={() => onScope(name)} className="scope-link"
              aria-current={name === scope ? 'page' : undefined}>{scopeLabel(name)}</NavLink>
          ))}
        </div>
      )}
      {scope === 'published' && (
        <button type="button" className="button button-secondary" aria-expanded={panelOpen} aria-controls="article-search-panel" onClick={togglePanel}>
          {t.searchHeading}
        </button>
      )}
      {writer && (
        <button ref={importRef} type="button" className="button button-secondary" onClick={() => setImporting(true)}>{t.importArticles}</button>
      )}
    </>
  );

  const { title, intro } = headings[scope];
  return (
    <section className="article-pane" aria-labelledby="list-heading">
      <section className="intro">
        <h1 id="list-heading" ref={headingRef} tabIndex={-1}>{title}</h1>
        <p>{intro}</p>
      </section>
      {scope === 'published' && panelOpen && (
        <div id="article-search-panel" className="search-panel">
          <SearchForm id="article-search" translations={t} filters={filters} readerKey={readerKey} onSearch={onSearch} />
        </div>
      )}
      {scope === 'published' ? (
        <PublishedList key={readerKey} {...props} toolbar={toolbar} />
      ) : member && (
        <ManagedTable key={`${scope}:${reload}`} {...props} scope={scope} member={member} toolbar={toolbar}
          initialMessage={importMessage || props.initialMessage} />
      )}
      {importing && member && (
        <ImportDialog translations={t} locale={props.locale} maxLevel={member.securityLevel} publicUrl={props.publicUrl}
          onClose={(imported) => {
            setImporting(false);
            importRef.current?.focus();
            if (imported > 0) {
              setImportMessage(formatTranslation(t.importedDrafts, { count: imported }));
              setReload((current) => current + 1);
              props.onChanged();
            }
          }} />
      )}
    </section>
  );
}

/** The selection's toolbar part: how many are selected, then the actions. */
function SelectionBar({ count, translations: t, children }: { count: number; translations: Translations; children?: ReactNode }) {
  return (
    <div className="selection-actions">
      <span role="status" className="selection-count">{count > 0 ? formatTranslation(t.selectedCount, { count }) : ''}</span>
      {count > 0 && children}
    </div>
  );
}

/** Downloads the selected articles: one as `.md`, several as a ZIP (#55); reports in the list's live region. */
function useExport(t: Translations) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const run = async (ids: string[]) => {
    setBusy(true);
    setStatus(t.exportingArticles);
    setProblem('');
    try {
      const { blob, fileName } = await exportArticles(ids);
      downloadBlob(blob, fileName);
      setStatus(t.articlesExported);
    } catch (error) {
      setStatus('');
      setProblem(errorText(error, t));
    } finally {
      setBusy(false);
    }
  };
  return { busy, status, problem, run };
}

function useSelection() {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selection: RowSelection = useMemo(() => ({
    selected,
    toggle: (id) => setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    }),
    toggleAll: (ids) => setSelected((current) => {
      const next = new Set(current);
      const all = ids.every((id) => next.has(id));
      for (const id of ids) if (all) next.delete(id); else next.add(id);
      return next;
    }),
  }), [selected]);
  return { selected, setSelected, selection };
}

/**
 * Published (plan §15.3): with the default sort and no search, the front page (pinned article, latest news, Older
 * articles); with a search or another sort, every published article the reader may read through the search route, the
 * pinned one first. Members select rows to export them.
 */
function PublishedList({ filters, member, readerKey, toolbar, ...list }: ArticlesPaneProps & { toolbar: ReactNode }) {
  const { translations: t } = list;
  const [sort, setSort] = useState<ListSort>(DEFAULT_SORT);
  const { selected, setSelected, selection } = useSelection();
  const exporter = useExport(t);
  const searching = hasSearchFilters(filters) || !isDefaultSort(sort);
  const filterErrors = searchFilterErrors(filters);
  const key = `${JSON.stringify(filters)}|${sort.sort}:${sort.order}`;
  useEffect(() => { setSelected(new Set()); }, [key]);
  const { state, loadingMore, moreError, loadMore } = usePagedArticles(
    searching ? key : 'front',
    searching && filterErrors.length === 0 ? (cursor, signal) => searchArticles(filters, cursor, signal, isDefaultSort(sort) ? null : sort) : null,
  );
  const columnSort: ColumnSort = { current: sort, onSort: (column) => setSort(nextSort(sort, column)) };
  const rowSelection = member ? selection : undefined;

  return (
    <>
      <div className="list-toolbar">
        {toolbar}
        {member && (
          <SelectionBar count={selected.size} translations={t}>
            <button type="button" className="button button-primary" disabled={exporter.busy} onClick={() => void exporter.run([...selected])}>
              {formatTranslation(t.countedLink, { label: t.exportSelected, count: selected.size })}
            </button>
          </SelectionBar>
        )}
      </div>
      <div role="status">{exporter.status && <p className="field-help">{exporter.status}</p>}</div>
      {exporter.problem && <p className="error-note" role="alert">{exporter.problem}</p>}
      {!searching ? (
        <FrontPage readerKey={readerKey} {...list} selection={rowSelection} sort={columnSort} />
      ) : (
        <section className="article-section" aria-labelledby="results-heading">
          <h2 id="results-heading">{hasSearchFilters(filters) ? t.searchResults : t.allPublished}</h2>
          <div role="status">
            {filterErrors.length === 0 && state.kind === 'loading' && <p className="loading-note">{t.loadingArticles}</p>}
            {state.kind === 'ready' && (
              <p className={state.first.total === 0 ? 'empty-note' : 'result-count'}>
                {state.first.total === 0 ? t.searchNoResults : formatTranslation(t.searchCount, { count: state.first.total })}
              </p>
            )}
          </div>
          {filterErrors.length > 0 && <p className="error-note" role="alert">{t.searchFixFilters}</p>}
          {state.kind === 'error' && <p className="error-note" role="alert">{errorText(state.error, t)}</p>}
          {state.kind === 'ready' && state.items.length > 0 && (
            <ArticleTable {...list} articles={state.items} labelledBy="results-heading" selection={rowSelection} sort={columnSort} showPinned />
          )}
          <div role="status">{loadingMore && <p className="loading-note">{t.loadingArticles}</p>}</div>
          {moreError !== null && <p className="error-note" role="alert">{errorText(moreError, t)}</p>}
          {state.kind === 'ready' && state.cursor && (
            <button className="button button-secondary" type="button" onClick={() => void loadMore()} disabled={loadingMore}>{t.showMoreArticles}</button>
          )}
        </section>
      )}
    </>
  );
}

/** The verb of each bulk action, and its result ("4 deleted"). */
function bulkTexts(t: Translations): Record<BulkAction, { label: string; done: string; danger: boolean }> {
  return {
    submit: { label: t.submitForReview, done: t.bulkSubmitted, danger: false },
    withdraw: { label: t.withdraw, done: t.bulkWithdrawn, danger: false },
    unpublish: { label: t.unpublish, done: t.bulkUnpublished, danger: true },
    republish: { label: t.republish, done: t.bulkRepublished, danger: false },
    delete: { label: t.deleteArticle, done: t.bulkDeleted, danger: true },
    restore: { label: t.restoreArticle, done: t.bulkRestored, danger: false },
  };
}

/**
 * My articles, All articles and Deleted (plan §15.3): the scope's articles as rows with checkboxes, in the scope's own
 * order or sorted by a column. One selected article offers every action it allows and shows its details under its
 * row; several offer the bulk actions, each with how many of them it applies to, asked first and sent one request
 * per article with its version.
 */
function ManagedTable({
  scope, member, toolbar, translations: t, locale, offsetMinutes, onEdit, onChanged, onOpenArticle, initialMessage = '',
}: ArticlesPaneProps & { member: MemberSession; toolbar: ReactNode; scope: Exclude<ListScopeName, 'published'> }) {
  const listScope = scope;
  const [status, setStatus] = useState<ArticleStatus | ''>('');
  const [statuses, setStatuses] = useState<Record<string, number> | null>(null);
  const [sort, setSort] = useState<ListSort | null>(null);
  const [articles, setArticles] = useState<ManagedArticle[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState(initialMessage);
  const [problem, setProblem] = useState('');
  const { selected, setSelected, selection } = useSelection();
  const [pending, setPending] = useState<{ article: ManagedArticle; action: ListAction } | null>(null);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState('');
  const [approving, setApproving] = useState<ManagedArticle | null>(null);
  const [bulk, setBulk] = useState<{ action: BulkAction; targets: ManagedArticle[] } | null>(null);
  const [working, setWorking] = useState(false);
  const exporter = useExport(t);
  const { done, label, confirmText } = actionTexts(t);
  const bulkText = bulkTexts(t);
  const source = useMemo(() => memberSource(listScope, status || null, sort), [listScope, status, sort]);
  const [generation, setGeneration] = useState(0);

  const latest = useRef(t);
  latest.current = t;
  const load = useCallback(async (cursor: string | null) => {
    try {
      const page: ManagedArticlePage = await source.list(cursor);
      setArticles((current) => (cursor ? [...current, ...page.items] : page.items));
      setNextCursor(page.nextCursor);
      if (page.statuses) setStatuses(page.statuses);
    } catch (error) {
      setProblem(errorText(error, latest.current));
    } finally {
      setLoading(false);
    }
  }, [source]);

  useEffect(() => {
    setLoading(true);
    setArticles([]);
    setNextCursor(null);
    setSelected(new Set());
    void load(null);
  }, [load, generation]);

  const chosen = articles.filter((article) => selected.has(article.id));
  const single = chosen.length === 1 ? chosen[0] : null;
  const belongs = (article: ManagedArticle) => stays(listScope, article, status);
  const replace = (updated: ManagedArticle) => {
    setArticles((current) => (belongs(updated)
      ? current.map((item) => (item.id === updated.id ? updated : item))
      : current.filter((item) => item.id !== updated.id)));
    if (!belongs(updated)) setSelected((current) => keepSelected(current, [...current].filter((id) => id !== updated.id)));
  };

  const run = async (article: ManagedArticle, action: ListAction, text?: string) => {
    setProblem('');
    setMessage('');
    try {
      if (action === 'discard') {
        await source.discard(article);
        setArticles((current) => current.filter((item) => item.id !== article.id));
        setSelected(new Set());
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

  const runBulk = async () => {
    if (!bulk) return;
    const { action, targets } = bulk;
    setBulk(null);
    setWorking(true);
    setProblem('');
    setMessage('');
    const outcomes: BulkOutcome[] = [];
    // One request per article, each with its own version, as the per-article routes take them (plan §15.3).
    for (const article of targets) {
      try {
        await source.transition(article, action);
        outcomes.push('done');
      } catch (error) {
        outcomes.push(error instanceof ApiError && error.status === 409 ? 'conflict' : 'failed');
      }
    }
    const counted = countOutcomes(outcomes);
    const parts = [
      counted.done > 0 ? formatTranslation(bulkText[action].done, { count: counted.done }) : '',
      counted.conflict > 0 ? formatTranslation(t.bulkConflicts, { count: counted.conflict }) : '',
      counted.failed > 0 ? formatTranslation(t.bulkFailed, { count: counted.failed }) : '',
    ].filter(Boolean);
    setWorking(false);
    setGeneration((current) => current + 1);
    onChanged();
    if (counted.done === targets.length) setMessage(parts.join(t.listSeparator));
    else setProblem(parts.join(t.listSeparator));
  };

  const onSort = (column: ArticleSort) => setSort((current) => (current ? nextSort(current, column) : { sort: column, order: defaultOrder(column) }));
  const columnSort: ColumnSort = { current: sort, onSort };
  const exportable = chosen.filter((article) => canExport(article, member.id));
  const exportButton = exportable.length > 0 && (
    <button type="button" className="button button-secondary" disabled={exporter.busy} onClick={() => void exporter.run(exportable.map((article) => article.id))}>
      {chosen.length === 1 ? t.exportSelected : formatTranslation(t.countedLink, { label: t.exportSelected, count: exportable.length })}
    </button>
  );

  const singleActions = single ? single.actions.filter((action) => action in ACTION_OF).map((action) => ACTION_OF[action]) : [];
  const targets = bulkTargets(chosen);
  const option = (text: string, count: number | undefined) => (statuses ? formatTranslation(t.countedLink, { label: text, count: count ?? 0 }) : text);
  const total = statuses ? Object.values(statuses).reduce((sum, count) => sum + count, 0) : 0;
  const empty = listScope === 'mine' ? t.noMyArticles : listScope === 'deleted' ? t.noDeletedArticles : status ? t.noArticlesWithStatus : t.noAllArticles;
  const ids = articles.map((article) => article.id);

  const titleOf = (article: ManagedArticle) => {
    const text = article.title || t.untitled;
    if (article.deletedAt === null && article.status === 'published') {
      return <NavLink href={articleHref(article.id)} onNavigate={() => onOpenArticle(article.id)} className="article-link">{text}</NavLink>;
    }
    if (article.deletedAt === null && (article.actions.includes('edit') || article.actions.includes('propose'))) {
      return <NavLink href={writeHref(article.id)} onNavigate={() => onEdit(article.id)} className="article-link">{text}</NavLink>;
    }
    return <span className="article-link">{text}</span>;
  };

  return (
    <>
      <div className="list-toolbar">
        {toolbar}
        {listScope === 'all' && (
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
        )}
        <SelectionBar count={chosen.length} translations={t}>
          {single ? (
            <>
              {(single.actions.includes('edit') || single.actions.includes('propose')) && (
                <NavLink className="button button-secondary" href={writeHref(single.id)} onNavigate={() => onEdit(single.id)}>
                  {single.actions.includes('edit') ? t.edit : single.revision ? t.editRevision : t.proposeEdit}
                </NavLink>
              )}
              {singleActions.map((action) => (
                <button key={action} type="button" disabled={working}
                  className={PRIMARY.includes(action) ? 'button button-primary' : ASKS[action]?.danger ? 'button danger' : 'button button-secondary'}
                  onClick={() => ask(single, action)}>
                  {label(action, single)}
                </button>
              ))}
              {exportButton}
            </>
          ) : (
            <>
              {BULK_ACTIONS.filter((action) => targets[action].length > 0).map((action) => (
                <button key={action} type="button" disabled={working}
                  className={bulkText[action].danger ? 'button danger' : 'button button-secondary'}
                  onClick={() => setBulk({ action, targets: targets[action] })}>
                  {formatTranslation(t.countedLink, { label: bulkText[action].label, count: targets[action].length })}
                </button>
              ))}
              {exportButton}
            </>
          )}
        </SelectionBar>
      </div>
      <div role="status">
        {message && <p className="success-note">{message}</p>}
        {working && <p className="loading-note">{t.bulkWorking}</p>}
        {exporter.status && <p className="field-help">{exporter.status}</p>}
      </div>
      {problem && <p className="error-note" role="alert">{problem}</p>}
      {exporter.problem && <p className="error-note" role="alert">{exporter.problem}</p>}
      <section className="article-section" aria-labelledby="managed-heading">
        <h2 id="managed-heading" className="sr-only">{t.articlesHeading}</h2>
        {loading ? <p className="loading-note">{t.loadingArticles}</p> : articles.length === 0 ? (
          <p className="empty-note">{empty}</p>
        ) : (
          <table className="article-table managed-table head-controls" aria-labelledby="managed-heading">
            <thead>
              <tr>
                <th scope="col" className="select-cell"><SelectAllBox ids={ids} selection={selection} label={t.selectPage} /></th>
                <SortHeader label={t.columnDate} column="date" sort={columnSort} />
                <SortHeader label={t.columnArticle} column="title" sort={columnSort} />
                <SortHeader label={t.columnCategory} column="category" sort={columnSort} />
                <SortHeader label={t.columnAuthor} column="author" sort={columnSort} />
              </tr>
            </thead>
            <tbody>
              {articles.map((article) => (
                <ManagedRow key={article.id} article={article} selection={selection} expanded={single?.id === article.id} title={titleOf(article)}
                  translations={t} locale={locale} offsetMinutes={offsetMinutes} scope={listScope} />
              ))}
            </tbody>
          </table>
        )}
        {nextCursor && (
          <p><button className="button button-secondary" type="button" onClick={() => void load(nextCursor)}>{t.loadMore}</button></p>
        )}
      </section>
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
      {bulk && (
        <ConfirmDialog title={formatTranslation(t.countedLink, { label: bulkText[bulk.action].label, count: bulk.targets.length })}
          text={formatTranslation(t.bulkConfirm, { count: bulk.targets.length, selected: chosen.length })}
          confirmLabel={bulkText[bulk.action].label} cancelLabel={t.cancel} tone={bulkText[bulk.action].danger ? 'danger' : 'primary'}
          onConfirm={() => void runBulk()} onCancel={() => setBulk(null)} />
      )}
      {approving && (
        <ApproveDialog article={approving} maxLevel={member.securityLevel} source={source} translations={t}
          onCancel={() => setApproving(null)}
          onApproved={(updated) => {
            setApproving(null);
            replace(updated);
            setMessage(updated.status === 'scheduled' ? t.articleScheduled : t.articleApproved);
            onChanged();
          }} />
      )}
    </>
  );
}

/** One article's row, and under it, while it is the only one selected, its details. */
function ManagedRow({ article, selection, expanded, title, translations: t, locale, offsetMinutes, scope }: {
  article: ManagedArticle;
  selection: RowSelection;
  expanded: boolean;
  title: ReactNode;
  translations: Translations;
  locale: string;
  offsetMinutes: number;
  scope: Exclude<ListScopeName, 'published'>;
}) {
  return (
    <>
      <tr className={selection.selected.has(article.id) ? 'selected-row' : undefined}>
        <td className="select-cell">
          <input type="checkbox" className="row-checkbox" checked={selection.selected.has(article.id)}
            aria-label={formatTranslation(t.selectArticle, { title: article.title || t.untitled })} onChange={() => selection.toggle(article.id)} />
        </td>
        <td data-label={t.columnDate} className="article-dates">
          <time dateTime={article.releaseDate}>{formatReleaseDate(article.releaseDate, locale)}</time>
        </td>
        <td data-label={t.columnArticle} className="article-title-cell">
          {title}
          <ArticleBadges article={article} translations={t} />
        </td>
        <td data-label={t.columnCategory}>{article.category.name}</td>
        <td data-label={t.columnAuthor}>{article.author.name}</td>
      </tr>
      {expanded && (
        <tr className="details-row">
          <td colSpan={5}>
            <div className="article-details">
              <ArticleDetails article={article} view={scope} translations={t} locale={locale} offsetMinutes={offsetMinutes} headingLevel={2} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
