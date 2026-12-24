import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, MouseEvent, ReactNode, RefObject } from 'react';
import { roleAtLeast } from '../lib/api';
import type { MemberSession } from '../lib/api';
import {
  BULK_ACTIONS, EXPORT_LIMIT, activeFilterCount, allowedFilters, bulkTargets, canExport, countOutcomes, emptyFilters, hasAuthorFilter, hasListFilters,
  isMine, isModeration, keepSelected, statusesFor, toggleModeration, statusesOf, statusText, staysListed,
} from '../lib/articleList';
import type { BulkAction, BulkOutcome, ListFilters, ListStatus } from '../lib/articleList';
import { getCategories, getSearchChoices, searchArticles } from '../lib/articleApi';
import type { SearchChoices } from '../lib/articleApi';
import type { ManagedArticle } from '../lib/articles';
import { formatReleaseDate } from '../lib/articles';
import { MAX_NOTE_LENGTH } from '../lib/articleRules';
import { SEARCH_LIMITS, hasSearchFilters, searchFilterErrors } from '../lib/articleSearch';
import type { SearchFilters } from '../lib/articleSearch';
import { DEFAULT_SORT, nextSort } from '../lib/articleSort';
import type { ArticleSort, ListSort } from '../lib/articleSort';
import { ApiError, isAbortError } from '../lib/client';
import { downloadArticleMarkdown, downloadBlob } from '../lib/download';
import { errorText, fieldErrorText } from '../lib/errors';
import { articleHref, authorHref, writeHref } from '../lib/pages';
import type { ArticleTransition, RevisionAction } from '../lib/writingApi';
import { exportArticles, getCivilizations, listFilteredArticles, memberSource } from '../lib/writingApi';
import type { Translations } from '../translations';
import { formatTranslation } from '../translations';
import { ACTION_OF, ASKS, ApproveDialog, ArticleDetails, actionTexts } from './ArticleLists';
import type { ListAction } from './ArticleLists';
import { ConfirmDialog } from './ConfirmDialog';
import { SelectAllBox, SortHeader } from './ArticleTable';
import type { ArticleListProps, ColumnSort, RowSelection } from './ArticleTable';
import { FormField } from './FormField';
import {
  DownloadIcon, EyeIcon, EyeOffIcon, FilterIcon, PenIcon, PinIcon, ReloadIcon, SearchIcon, SendIcon, ShieldCheckIcon, TrashIcon, UndoIcon, XIcon,
} from './Icons';
import { NavLink } from './NavLink';
import { PanelDialog } from './PanelDialog';
import { RowMenu } from './RowMenu';
import type { RowMenuItem } from './RowMenu';
import { TextField } from './TextField';
import { usePagedArticles } from './usePagedArticles';

interface ArticlesPaneProps extends ArticleListProps {
  /** The filters of the address bar (FE-4), as they are: those the reader's role does not get are dropped here. */
  filters: ListFilters;
  member: MemberSession | null;
  /** Changes whenever the reader's level may have changed: the lists load again. */
  readerKey: string;
  /** Changes after an import (the header's Import): the list loads again. */
  reloadKey: number;
  offsetMinutes: number;
  /** Applies filters: the address changes and the list loads. */
  onFilters: (filters: ListFilters) => void;
  onEdit: (id: string | null) => void;
  onChanged: () => void;
  /** A status message from the page that sent the member here, e.g. after a submission. */
  initialMessage?: string;
  /** Whether the toolbar stays below the header while the list scrolls (the toolbar's Pin button; off by default). */
  pinToolbar: boolean;
  onPinToolbar: (pinned: boolean) => void;
  /** `site.publicUrl`, for the absolute image links of a row's **Download as Markdown** (#33). */
  publicUrl: string | null;
  /** What waits for the member's moderation (submissions, proposed edits, deletion requests), for the toolbar's
   * Moderation button (Editors and above, #60). */
  moderationCount: number;
}

/** The toolbar with the number of articles, pinned below the header when the reader chose so; `replacement` (the
 * action bar while articles are selected) takes the toolbar's place. */
type Toolbar = (count: number | null, replacement?: ReactNode) => ReactNode;

/** A Status filter's label in the reader's language. */
function statusLabel(status: ListStatus, t: Translations): string {
  if (status === 'proposed') return t['listStatus.proposed'];
  if (status === 'deletion_requested') return t['listStatus.deletion_requested'];
  if (status === 'deleted') return t.statusDeleted;
  return t[`status.${status}`];
}

/** The categories and civilizations the Filters dialog offers: writers get every one, others those with a readable article. */
function useFilterChoices(member: MemberSession | null, readerKey: string): SearchChoices | null {
  const [choices, setChoices] = useState<SearchChoices | null>(null);
  const writer = hasAuthorFilter(member?.role ?? null);
  useEffect(() => {
    const controller = new AbortController();
    const load = writer
      ? Promise.all([getCategories(controller.signal), getCivilizations(controller.signal)])
        .then(([categories, civilizations]) => ({ categories, civilizations }))
      : getSearchChoices(controller.signal);
    load.then(setChoices).catch((error: unknown) => {
      // The filters work without the choices: words, dates and statuses still filter. A session that ended while they
      // loaded (signed out elsewhere) answers 401; the page follows the sign-out, so that is no error either.
      if (isAbortError(error) || controller.signal.aborted || (error instanceof ApiError && error.status === 401)) return;
      console.error('Unable to load the filter choices', error);
    });
    return () => controller.abort();
  }, [readerKey, writer]);
  return choices;
}

/**
 * The article list (#55, docs/PLAN.md §15.3): one list for every article, narrowed by filters. A slim toolbar holds
 * the search field, the Filters button with its badge, a chip for each active filter and the number of articles;
 * while articles are selected an action bar takes its place. Members get their List; visitors the same table of
 * published articles, without check boxes or actions (#60).
 */
export function ArticlesPane(props: ArticlesPaneProps) {
  const { member, readerKey, translations: t, onFilters } = props;
  const role = member?.role ?? null;
  const filterKey = JSON.stringify(props.filters);
  const filters = useMemo(() => allowedFilters(props.filters, role), [filterKey, role]);
  const choices = useFilterChoices(member, readerKey);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersButton = useRef<HTMLButtonElement>(null);
  // The words typed in the search field, applied or not: Filters' Done and a chip's removal keep them too, so what
  // the field shows is what the list is filtered by. Applied filters (Back, Forward, a link) replace them.
  const [words, setWords] = useState(filters.q);
  const appliedKey = JSON.stringify(filters);
  useEffect(() => { setWords(filters.q); }, [appliedKey]);
  const withWords = (next: ListFilters): ListFilters => {
    const typed = { ...next, q: words.trim() };
    return searchFilterErrors(typed).some((error) => error.field === 'q') ? next : typed;
  };

  const { pinToolbar, onPinToolbar } = props;
  // Moderation (plan §15.1, in the toolbar since #60) filters the list to what waits for the member: Submitted and
  // Proposed edit, and Deletion requested for Chief Editors. Pressed again, it removes that Status filter.
  const moderation = member && roleAtLeast(member.role, 'Editor') ? {
    count: props.moderationCount,
    on: isModeration(filters, member.role),
    toggle: () => onFilters(isModeration(filters, member.role) ? withWords(toggleModeration(filters, member.role)) : toggleModeration(filters, member.role)),
  } : null;
  const toolbar: Toolbar = (count, replacement) => (
    <ToolbarFrame pinned={pinToolbar}>
      {replacement ?? (
        <ListToolbar filters={filters} choices={choices} count={count} translations={t} onFilters={onFilters}
          words={words} onWords={setWords} withWords={withWords}
          filtersButton={filtersButton} filtersOpen={filtersOpen} onOpenFilters={() => setFiltersOpen(true)}
          pinned={pinToolbar} onPin={onPinToolbar} moderation={moderation} />
      )}
    </ToolbarFrame>
  );

  return (
    <section className="article-pane" aria-labelledby="list-heading">
      <h1 id="list-heading" className="sr-only" tabIndex={-1}>{t.articlesHeading}</h1>
      {member ? (
        <MemberList key={`${readerKey}:${props.reloadKey}`} {...props} member={member} filters={filters} toolbar={toolbar} />
      ) : (
        <PublishedResults key={readerKey} {...props} filters={filters} toolbar={toolbar} />
      )}
      {filtersOpen && (
        <FiltersDialog filters={withWords(filters)} role={role} choices={choices} translations={t}
          onApply={(next) => { setFiltersOpen(false); onFilters(next); }}
          onClose={() => setFiltersOpen(false)} />
      )}
    </section>
  );
}

/**
 * The toolbar's frame. Pinned, it sticks below the header; only while it is stuck there (the list has scrolled under
 * it) does it get a backdrop, the header's, as wide as the window, so it reads as part of the header. In place it has
 * none and sits on the page background (UI-6). The backdrop's offset and width come from the layout, so it never
 * makes the page scroll sideways.
 */
function ToolbarFrame({ pinned, children }: { pinned: boolean; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const element = frame.current;
    if (!pinned || !element) {
      setStuck(false);
      return;
    }
    let pending = 0;
    const measure = () => {
      pending = 0;
      const top = Number.parseFloat(getComputedStyle(element).top) || 0;
      const box = element.getBoundingClientRect();
      // In place, the toolbar is below where it sticks; stuck, it is exactly there while the page has scrolled.
      setStuck(window.scrollY > 0 && box.top <= top + 0.5);
      element.style.setProperty('--bleed-left', `${box.left}px`);
      element.style.setProperty('--bleed-width', `${document.documentElement.clientWidth}px`);
    };
    const schedule = () => { if (!pending) pending = window.requestAnimationFrame(measure); };
    measure();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (pending) window.cancelAnimationFrame(pending);
    };
  }, [pinned]);
  const className = ['list-toolbar', pinned ? 'pinned' : '', pinned && stuck ? 'stuck' : ''].filter(Boolean).join(' ');
  return <div ref={frame} className={className}>{children}</div>;
}

/**
 * The toolbar (plan §15.3): the search field (the words), the Filters button with how many filters are active, a
 * chip for each with a button that removes it, and the number of articles.
 */
function ListToolbar({
  filters, choices, count, translations: t, onFilters, words, onWords: setWords, withWords, filtersButton, filtersOpen, onOpenFilters, pinned, onPin,
  moderation,
}: {
  /** The Moderation toggle, for Editors and above (#60); null hides it. */
  moderation: { count: number; on: boolean; toggle: () => void } | null;
  filters: ListFilters;
  words: string;
  onWords: (words: string) => void;
  /** `next` with the typed words when they are valid, for a chip's removal. */
  withWords: (next: ListFilters) => ListFilters;
  choices: SearchChoices | null;
  count: number | null;
  translations: Translations;
  onFilters: (filters: ListFilters) => void;
  filtersButton: RefObject<HTMLButtonElement | null>;
  filtersOpen: boolean;
  onOpenFilters: () => void;
  pinned: boolean;
  onPin: (pinned: boolean) => void;
}) {
  const [wordsError, setWordsError] = useState('');
  useEffect(() => { setWordsError(''); }, [filters.q]);
  const active = activeFilterCount(filters);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const problem = searchFilterErrors({ ...filters, q: words }).find((error) => error.field === 'q');
    if (problem) {
      setWordsError(fieldErrorText(problem, t.searchWords, t));
      return;
    }
    setWordsError('');
    onFilters({ ...filters, q: words.trim() });
  };

  const nameOf = (rows: { id: string; name: string }[] | undefined, id: string) => rows?.find((row) => row.id === id)?.name ?? t.searchCurrentChoice;
  const chip = (name: string, value: string) => formatTranslation(t.filterChip, { name, value });
  const chips: { key: string; text: string; without: ListFilters }[] = [];
  if (isMine(filters)) chips.push({ key: 'author', text: chip(t.filterAuthor, t.authorMe), without: { ...filters, author: '' } });
  for (const status of statusesOf(filters.status)) {
    chips.push({
      key: `status-${status}`, text: chip(t.filterStatus, statusLabel(status, t)),
      without: { ...filters, status: statusText(statusesOf(filters.status).filter((other) => other !== status)) },
    });
  }
  if (filters.from) chips.push({ key: 'from', text: chip(t.searchFrom, filters.from), without: { ...filters, from: '' } });
  if (filters.to) chips.push({ key: 'to', text: chip(t.searchTo, filters.to), without: { ...filters, to: '' } });
  if (filters.category) {
    chips.push({ key: 'category', text: chip(t.columnCategory, nameOf(choices?.categories, filters.category)), without: { ...filters, category: '' } });
  }
  if (filters.civilization) {
    chips.push({ key: 'civilization', text: chip(t.searchCivilization, nameOf(choices?.civilizations, filters.civilization)), without: { ...filters, civilization: '' } });
  }
  const filterLabel = active > 0 ? formatTranslation(t.filtersActive, { count: active }) : t.filtersButton;
  const moderationLabel = moderation && moderation.count > 0
    ? formatTranslation(t.countedLink, { label: t.moderation, count: moderation.count }) : t.moderation;

  return (
    <div className="toolbar-row">
      <form className="toolbar-search" role="search" aria-label={t.searchArticles} onSubmit={submit} noValidate>
        <SearchIcon className="toolbar-search-icon" />
        <input id="list-search" type="search" value={words} maxLength={SEARCH_LIMITS.q} placeholder={t.searchArticles}
          aria-label={t.searchArticles} aria-invalid={wordsError ? true : undefined} aria-describedby={wordsError ? 'list-search-error' : undefined}
          onChange={(event) => setWords(event.target.value)} />
      </form>
      <button ref={filtersButton} type="button" className="icon-button badge-button toolbar-filter" title={filterLabel}
        aria-haspopup="dialog" aria-expanded={filtersOpen} aria-controls="filters-dialog" onClick={onOpenFilters}>
        <FilterIcon />
        {/* The name is this text, so the visible count is part of it (WCAG 2.5.3). */}
        <span className="sr-only">{filterLabel}</span>
        {active > 0 && <span className="header-badge" aria-hidden="true">{active}</span>}
      </button>
      {moderation && (
        // A toggle (aria-pressed); its name is this text, so the visible count is part of it (WCAG 2.5.3).
        <button type="button" className="icon-button badge-button toolbar-moderation" title={moderationLabel}
          aria-pressed={moderation.on} onClick={moderation.toggle}>
          <ShieldCheckIcon />
          <span className="sr-only">{moderationLabel}</span>
          {moderation.count > 0 && <span className="header-badge" aria-hidden="true">{moderation.count}</span>}
        </button>
      )}
      {chips.length > 0 && (
        <ul className="filter-chips" aria-label={t.activeFilters}>
          {chips.map((each) => {
            const remove = formatTranslation(t.removeFilter, { filter: each.text });
            return (
              <li key={each.key} className="filter-chip">
                <span>{each.text}</span>
                <button type="button" className="chip-remove" aria-label={remove} title={remove} onClick={() => onFilters(withWords(each.without))}>
                  <XIcon />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <span className="toolbar-count" role="status">{count === null ? '' : formatTranslation(t.articleCount, { count })}</span>
      {/* A toggle: its name stays the same and aria-pressed says whether the toolbar is pinned. */}
      <button type="button" className="icon-button toolbar-pin" aria-pressed={pinned} aria-label={t.pinToolbar} title={t.pinToolbar}
        onClick={() => onPin(!pinned)}>
        <PinIcon />
      </button>
      {wordsError && <p id="list-search-error" className="error-note toolbar-error" role="alert">{wordsError}</p>}
    </div>
  );
}

/**
 * The Filters dialog (plan §15.3): Author (writers), Status (the statuses the role gets), dates, category and
 * civilization. Done applies them, checked first with the search's rules (FE-6); Clear all empties every one.
 */
function FiltersDialog({ filters, role, choices, translations: t, onApply, onClose }: {
  filters: ListFilters;
  role: MemberSession['role'] | null;
  choices: SearchChoices | null;
  translations: Translations;
  onApply: (filters: ListFilters) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<ListFilters>(filters);
  // A filter from the address that cannot be used shows its error at once (FE-6).
  const [errors, setErrors] = useState(() => searchFilterErrors(filters));
  const statuses = statusesFor(role);
  const chosen = new Set(statusesOf(draft.status));
  const labels: Record<keyof SearchFilters, string> = {
    q: t.searchWords, from: t.searchFrom, to: t.searchTo, category: t.columnCategory, civilization: t.searchCivilization,
  };
  const errorOf = (field: keyof SearchFilters) => {
    const error = errors.find((each) => each.field === field);
    return error ? fieldErrorText(error, labels[field], t) : undefined;
  };
  const set = (field: keyof ListFilters, value: string) => setDraft((now) => ({ ...now, [field]: value }));
  const toggleStatus = (status: ListStatus) => {
    const next = new Set(chosen);
    if (next.has(status)) next.delete(status); else next.add(status);
    set('status', statusText(next));
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const found = searchFilterErrors(draft);
    setErrors(found);
    if (found.length === 0) onApply(draft);
  };
  const choice = (field: 'category' | 'civilization', rows: { id: string; name: string }[] | undefined) => {
    const value = draft[field];
    const known = rows?.some((row) => row.id === value) ?? false;
    return (
      <FormField label={labels[field]} error={errorOf(field)}>
        {(control) => (
          <select {...control} value={value} onChange={(change) => set(field, change.target.value)}>
            <option value="">{t.searchAny}</option>
            {value && !known && <option value={value}>{t.searchCurrentChoice}</option>}
            {rows?.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        )}
      </FormField>
    );
  };

  return (
    <PanelDialog id="filters-dialog" title={t.filtersHeading} icon={<FilterIcon className="settings-modal-icon static-icon" />}
      closeLabel={t.closeFilters} onClose={onClose} className="filters-modal">
      <form className="filters-form" onSubmit={submit} noValidate>
        {hasAuthorFilter(role) && (
          <fieldset className="segmented">
            <legend>{t.filterAuthor}</legend>
            {(['', 'me'] as const).map((value) => (
              <label key={value || 'anyone'} className="segment">
                <input type="radio" name="filter-author" value={value} checked={draft.author === value} onChange={() => set('author', value)} />
                <span>{value ? t.authorMe : t.authorAnyone}</span>
              </label>
            ))}
          </fieldset>
        )}
        {statuses.length > 0 && (
          <fieldset className="status-choices">
            <legend>{t.filterStatus}</legend>
            {statuses.map((status) => (
              <label key={status} className="check-row">
                <input type="checkbox" checked={chosen.has(status)} onChange={() => toggleStatus(status)} />
                <span className={`status-dot status-${status}`} aria-hidden="true" />
                <span>{statusLabel(status, t)}</span>
              </label>
            ))}
          </fieldset>
        )}
        <div className="article-search-grid">
          <TextField label={labels.from} type="date" value={draft.from} error={errorOf('from')} onChange={(change) => set('from', change.target.value)} />
          <TextField label={labels.to} type="date" value={draft.to} error={errorOf('to')} onChange={(change) => set('to', change.target.value)} />
          {choice('category', choices?.categories)}
          {choice('civilization', choices?.civilizations)}
        </div>
        <div className="form-actions">
          <button className="button button-secondary" type="button" onClick={() => { setErrors([]); setDraft({ ...emptyFilters(), q: draft.q }); }}>
            {t.clearAllFilters}
          </button>
          <button className="button button-primary" type="submit">{t.applyFilters}</button>
        </div>
      </form>
    </PanelDialog>
  );
}

/**
 * The visitors' List (plan §15.3): the published articles through search, the pinned article first, sortable, with
 * Show more articles. Nothing to select, and no actions.
 */
function PublishedResults({ filters, toolbar, translations: t, locale, onOpenArticle, onOpenAuthor }: ArticlesPaneProps & { toolbar: Toolbar }) {
  const [sort, setSort] = useState<ListSort>(DEFAULT_SORT);
  const filterErrors = searchFilterErrors(filters);
  const key = `${JSON.stringify(filters)}|${sort.sort}:${sort.order}`;
  const { state, loadingMore, moreError, loadMore } = usePagedArticles(
    key,
    filterErrors.length === 0 ? (cursor, signal) => searchArticles(filters, cursor, signal, sort) : null,
  );
  const columnSort: ColumnSort = { current: sort, onSort: (column) => setSort(nextSort(sort, column)) };
  return (
    <>
      {toolbar(state.kind === 'ready' ? state.first.total : null)}
      <section className="article-section" aria-labelledby="results-heading">
        <h2 id="results-heading" className="sr-only">{hasSearchFilters(filters) ? t.searchResults : t.articlesHeading}</h2>
        <div role="status">
          {filterErrors.length === 0 && state.kind === 'loading' && <p className="loading-note">{t.loadingArticles}</p>}
          {state.kind === 'ready' && state.first.total === 0 && (
            // The visitors' front page is this list too (#60): without filters, nothing has been published yet.
            <p className="empty-note">{hasSearchFilters(filters) ? t.searchNoResults : t.noArticlesYet}</p>
          )}
        </div>
        {filterErrors.length > 0 && <p className="error-note" role="alert">{t.searchFixFilters}</p>}
        {state.kind === 'error' && <p className="error-note" role="alert">{errorText(state.error, t)}</p>}
        {state.kind === 'ready' && state.items.length > 0 && (
          // The members' List table (#60), without check boxes, status pills or actions: everything here is published.
          <table className="article-table list-table visitor-table" aria-labelledby="results-heading">
            <thead>
              <tr>
                <SortHeader label={t.columnArticle} column="title" sort={columnSort} />
                <SortHeader label={t.columnDate} column="date" sort={columnSort} />
                <SortHeader label={t.columnCategory} column="category" sort={columnSort} />
                <SortHeader label={t.columnAuthor} column="author" sort={columnSort} />
              </tr>
            </thead>
            <tbody>
              {state.items.map((article) => (
                <tr key={article.id}>
                  <td className="article-title-cell">
                    <span className="row-title">
                      {article.pinned && (
                        <span className="pin-mark" title={t.pinnedLabel}><PinIcon /><span className="sr-only">{t.pinnedLabel}</span></span>
                      )}
                      <NavLink href={articleHref(article.id)} onNavigate={() => onOpenArticle(article.id)} className="article-link">{article.title}</NavLink>
                    </span>
                    <span className="row-meta" aria-hidden="true">
                      {formatReleaseDate(article.releaseDate, locale)} · {article.category.name}
                    </span>
                  </td>
                  <td className="date-cell"><time dateTime={article.releaseDate}>{formatReleaseDate(article.releaseDate, locale)}</time></td>
                  <td className="category-cell">{article.category.name}</td>
                  <td className="author-cell">
                    {article.author.id
                      ? <NavLink href={authorHref(article.author.id)} onNavigate={() => onOpenAuthor(article.author.id!)} className="author-link">{article.author.name}</NavLink>
                      : article.author.name}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div role="status">{loadingMore && <p className="loading-note">{t.loadingArticles}</p>}</div>
        {moreError !== null && <p className="error-note" role="alert">{errorText(moreError, t)}</p>}
        {state.kind === 'ready' && state.cursor && (
          <button className="button button-secondary" type="button" onClick={() => void loadMore()} disabled={loadingMore}>{t.showMoreArticles}</button>
        )}
      </section>
    </>
  );
}

/** The bulk actions' verbs, icons and results ("4 deleted"). */
function bulkTexts(t: Translations): Record<BulkAction, { label: string; done: string; danger: boolean; icon: ReactNode }> {
  return {
    submit: { label: t.submitForReview, done: t.bulkSubmitted, danger: false, icon: <SendIcon /> },
    withdraw: { label: t.withdraw, done: t.bulkWithdrawn, danger: false, icon: <UndoIcon /> },
    unpublish: { label: t.unpublish, done: t.bulkUnpublished, danger: true, icon: <EyeOffIcon /> },
    republish: { label: t.republish, done: t.bulkRepublished, danger: false, icon: <EyeIcon /> },
    delete: { label: t.deleteArticle, done: t.bulkDeleted, danger: true, icon: <TrashIcon /> },
    restore: { label: t.restoreArticle, done: t.bulkRestored, danger: false, icon: <ReloadIcon /> },
  };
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

/** The view an article's details are written for: the author's own, the review queue's, the Deleted list's or any. */
const detailsView = (article: ManagedArticle, memberId: string) => (article.author.id === memberId ? 'mine'
  : article.deletedAt ? 'deleted'
    : article.status === 'submitted' || article.revision?.status === 'submitted' ? 'queue' : 'all');

/** Whether a click landed on something of its own (a link, a button, a check box, a menu), not on the row. */
const ownTarget = (event: MouseEvent) => (event.target as HTMLElement).closest('a, button, input, select, textarea, label, [role="menu"]') !== null;

/**
 * The members' List (plan §15.3): every article they may see, filtered and sorted by the server, with a check box on
 * each row; clicking a row selects it. Each row has Edit and a More actions menu (every other action the article
 * allows, Export as Markdown and Details). While articles are selected, the action bar's icon buttons offer the bulk
 * actions, each with how many of them it applies to, asked first and sent one request per article with its version.
 */
function MemberList({
  filters, member, toolbar, translations: t, locale, offsetMinutes, showLevel, onEdit, onChanged, onOpenArticle, onOpenAuthor, initialMessage = '', publicUrl,
}: ArticlesPaneProps & { member: MemberSession; toolbar: Toolbar }) {
  const [sort, setSort] = useState<ListSort>(DEFAULT_SORT);
  const [articles, setArticles] = useState<ManagedArticle[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [message, setMessage] = useState(initialMessage);
  const [problem, setProblem] = useState('');
  const { selected, setSelected, selection } = useSelection();
  const [pending, setPending] = useState<{ article: ManagedArticle; action: ListAction } | null>(null);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState('');
  const [approving, setApproving] = useState<ManagedArticle | null>(null);
  const [details, setDetails] = useState<ManagedArticle | null>(null);
  const [bulk, setBulk] = useState<{ action: BulkAction; targets: ManagedArticle[] } | null>(null);
  const [working, setWorking] = useState(false);
  const [exportStatus, setExportStatus] = useState('');
  const [exportProblem, setExportProblem] = useState('');
  const [generation, setGeneration] = useState(0);
  const { done, label, confirmText } = actionTexts(t);
  const bulkText = bulkTexts(t);
  const source = useMemo(() => memberSource('mine'), []);
  const filterErrors = searchFilterErrors(filters);
  const filterKey = JSON.stringify(filters);
  /** Aborted when the filters or the sort change, so a late page of the last list never lands in the new one. */
  const requests = useRef<AbortController | null>(null);

  const latest = useRef(t);
  latest.current = t;
  const load = useCallback(async (cursor: string | null) => {
    const controller = requests.current;
    if (!controller) return;
    try {
      const page = await listFilteredArticles(filters, sort, cursor, controller.signal);
      if (controller.signal.aborted) return;
      setArticles((current) => (cursor ? [...current, ...page.items] : page.items));
      setNextCursor(page.nextCursor);
      if (!cursor) setTotal(page.total ?? page.items.length);
    } catch (error) {
      if (!controller.signal.aborted) setProblem(errorText(error, latest.current));
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [filterKey, sort]);

  useEffect(() => {
    requests.current?.abort();
    requests.current = new AbortController();
    setLoading(true);
    setArticles([]);
    setNextCursor(null);
    setTotal(null);
    setSelected(new Set());
    if (filterErrors.length === 0) void load(null);
    else setLoading(false);
    return () => requests.current?.abort();
  }, [load, generation]);

  // Another list (other filters or another sort) is not what an earlier message or error was about.
  const shownList = useRef(`${filterKey}|${sort.sort}:${sort.order}`);
  useEffect(() => {
    const next = `${filterKey}|${sort.sort}:${sort.order}`;
    if (shownList.current === next) return;
    shownList.current = next;
    setMessage('');
    setProblem('');
    setExportStatus('');
    setExportProblem('');
  }, [filterKey, sort]);

  const chosen = articles.filter((article) => selected.has(article.id));
  const drop = (id: string) => {
    setArticles((current) => current.filter((item) => item.id !== id));
    setSelected((current) => keepSelected(current, [...current].filter((other) => other !== id)));
    setTotal((current) => (current === null ? current : current - 1));
  };
  const replace = (updated: ManagedArticle) => {
    if (staysListed(updated, filters)) setArticles((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    else drop(updated.id);
  };

  const run = async (article: ManagedArticle, action: ListAction, text?: string) => {
    setProblem('');
    setMessage('');
    try {
      if (action === 'discard') {
        await source.discard(article);
        drop(article.id);
      } else if (action.startsWith('revision-')) {
        replace((await source.decideRevision(article, action.slice('revision-'.length) as RevisionAction, text)).article);
      } else if (action === 'pin' || action === 'unpin') {
        // Pinning unpins the article pinned before, in the same write: the list loads again to show both.
        await source.transition(article, action, text);
        setGeneration((current) => current + 1);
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

  const runExport = async (ids: string[]) => {
    setExportProblem('');
    // The server takes at most `news.pageSize` × 4 IDs; EXPORT_LIMIT is the smallest that can be.
    if (ids.length > EXPORT_LIMIT) {
      setExportStatus('');
      setExportProblem(formatTranslation(t.exportTooMany, { count: EXPORT_LIMIT }));
      return;
    }
    setExportStatus(t.exportingArticles);
    try {
      const { blob, fileName } = await exportArticles(ids);
      downloadBlob(blob, fileName);
      setExportStatus(t.articlesExported);
    } catch (error) {
      setExportStatus('');
      setExportProblem(errorText(error, t));
    }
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

  const columnSort: ColumnSort = { current: sort, onSort: (column: ArticleSort) => setSort((current) => nextSort(current, column)) };
  const exportable = chosen.filter((article) => canExport(article, member.id));
  const targets = bulkTargets(chosen);
  const ids = articles.map((article) => article.id);

  const titleOf = (article: ManagedArticle) => {
    const text = article.title || t.untitled;
    if (article.deletedAt === null && article.status === 'published') {
      return <NavLink href={articleHref(article.id)} onNavigate={() => onOpenArticle(article.id)} className="article-link">{text}</NavLink>;
    }
    // Any other article the member may see opens on the write page, read-only without Edit: an Editor reads a
    // submission there before deciding on it.
    if (article.deletedAt === null) {
      return <NavLink href={writeHref(article.id)} onNavigate={() => onEdit(article.id)} className="article-link">{text}</NavLink>;
    }
    return <span className="article-link">{text}</span>;
  };

  const menuItems = (article: ManagedArticle): RowMenuItem[] => {
    const items: RowMenuItem[] = article.actions.filter((action) => action in ACTION_OF).map((action) => {
      const listAction = ACTION_OF[action];
      return { key: action, label: label(listAction, article), danger: ASKS[listAction]?.danger, onSelect: () => ask(article, listAction) };
    });
    // Built in the browser from the row, which carries the text: every article the member can see, deleted ones too.
    items.push({
      key: 'export', label: t.downloadMarkdown,
      onSelect: () => void downloadArticleMarkdown({ ...article, level: article.securityLevel ?? article.suggestedLevel }, publicUrl),
    });
    if (article.events.length > 0) items.push({ key: 'details', label: t.articleDetailsAction, onSelect: () => setDetails(article) });
    return items;
  };

  const countedButton = (key: string, text: string, count: number, icon: ReactNode, onClick: () => void, danger = false) => {
    const name = formatTranslation(t.countedLink, { label: text, count });
    return (
      <button key={key} type="button" disabled={working} title={name} className={danger ? 'icon-button badge-button danger' : 'icon-button badge-button'} onClick={onClick}>
        {icon}
        {/* The name is this text, so the visible count is part of it (WCAG 2.5.3). */}
        <span className="sr-only">{name}</span>
        <span className="header-badge" aria-hidden="true">{count}</span>
      </button>
    );
  };

  const actionBar = (
    <div className="toolbar-row action-bar">
      <button type="button" className="icon-button" aria-label={t.clearSelection} title={t.clearSelection} onClick={() => setSelected(new Set())}>
        <XIcon />
      </button>
      <span className="selection-count" role="status">{formatTranslation(t.selectedCount, { count: chosen.length })}</span>
      <div className="action-icons" role="group" aria-label={t.selectionActions}>
        {BULK_ACTIONS.filter((action) => targets[action].length > 0).map((action) => countedButton(
          action, bulkText[action].label, targets[action].length, bulkText[action].icon,
          () => setBulk({ action, targets: targets[action] }), bulkText[action].danger,
        ))}
        {exportable.length > 0 && countedButton('export', t.exportSelected, exportable.length, <DownloadIcon />,
          () => void runExport(exportable.map((article) => article.id)))}
      </div>
    </div>
  );

  return (
    <>
      {toolbar(loading ? null : total, chosen.length > 0 ? actionBar : undefined)}
      <div role="status">
        {message && <p className="success-note">{message}</p>}
        {working && <p className="loading-note">{t.bulkWorking}</p>}
        {exportStatus && <p className="field-help">{exportStatus}</p>}
      </div>
      {problem && <p className="error-note" role="alert">{problem}</p>}
      {exportProblem && <p className="error-note" role="alert">{exportProblem}</p>}
      {filterErrors.length > 0 && <p className="error-note" role="alert">{t.searchFixFilters}</p>}
      <section className="article-section" aria-labelledby="managed-heading">
        <h2 id="managed-heading" className="sr-only">{t.articlesHeading}</h2>
        {loading ? <p className="loading-note" role="status">{t.loadingArticles}</p> : articles.length === 0 ? (
          filterErrors.length === 0 && <p className="empty-note">{hasListFilters(filters) ? t.searchNoResults : t.noArticlesYet}</p>
        ) : (
          <table className="article-table list-table" aria-labelledby="managed-heading">
            <thead>
              <tr>
                <th scope="col" className="select-cell"><SelectAllBox ids={ids} selection={selection} label={t.selectPage} /></th>
                <SortHeader label={t.columnArticle} column="title" sort={columnSort} />
                <SortHeader label={t.columnDate} column="date" sort={columnSort} />
                <SortHeader label={t.columnCategory} column="category" sort={columnSort} />
                <SortHeader label={t.columnAuthor} column="author" sort={columnSort} />
                <th scope="col" className="actions-cell"><span className="sr-only">{t.actionsColumn}</span></th>
              </tr>
            </thead>
            <tbody>
              {articles.map((article) => {
                const isSelected = selection.selected.has(article.id);
                const title = article.title || t.untitled;
                const level = article.securityLevel ?? article.suggestedLevel;
                const editable = article.deletedAt === null && (article.actions.includes('edit') || article.actions.includes('propose'));
                const editLabel = formatTranslation(article.actions.includes('edit') ? t.editNamed : t.proposeEditNamed, { title });
                return (
                  <tr key={article.id} className={isSelected ? 'selected-row' : undefined}
                    onClick={(event) => { if (!ownTarget(event)) selection.toggle(article.id); }}>
                    <td className="select-cell">
                      <input type="checkbox" className="row-checkbox" checked={isSelected}
                        aria-label={formatTranslation(t.selectArticle, { title })} onChange={() => selection.toggle(article.id)} />
                    </td>
                    <td className="article-title-cell">
                      <span className="row-title">
                        {article.pinned && !article.deletedAt && (
                          <span className="pin-mark" title={t.pinnedLabel}><PinIcon /><span className="sr-only">{t.pinnedLabel}</span></span>
                        )}
                        {titleOf(article)}
                        <span className={`status-pill status-${article.deletedAt ? 'deleted' : article.status}`}>
                          {article.deletedAt ? t.statusDeleted : t[`status.${article.status}`]}
                        </span>
                        {article.revision?.status === 'submitted' && <span className="status-pill status-proposed">{t['listStatus.proposed']}</span>}
                        {article.revision?.status === 'changes_requested' && (
                          <span className="status-pill status-changes_requested">{t.revisionChangesRequested}</span>
                        )}
                        {article.deletionRequest?.status === 'open' && (
                          <span className="status-pill status-deletion_requested">{t['listStatus.deletion_requested']}</span>
                        )}
                        {showLevel && (
                          <span className="level-mark" title={formatTranslation(t.levelValue, { level })}>
                            <span aria-hidden="true">{formatTranslation(t.levelShort, { level })}</span>
                            <span className="sr-only">{formatTranslation(t.levelValue, { level })}</span>
                          </span>
                        )}
                      </span>
                      <span className="row-meta" aria-hidden="true">
                        {formatReleaseDate(article.releaseDate, locale)} · {article.category.name}
                      </span>
                    </td>
                    <td className="date-cell"><time dateTime={article.releaseDate}>{formatReleaseDate(article.releaseDate, locale)}</time></td>
                    <td className="category-cell">{article.category.name}</td>
                    <td className="author-cell">
                      {/* An author's page needs a published article the reader can read, so only a published row links
                          to it: a first-time author's draft or submission would lead to "not found". */}
                      {article.author.id && article.status === 'published' && article.deletedAt === null
                        ? <NavLink href={authorHref(article.author.id)} onNavigate={() => onOpenAuthor(article.author.id!)} className="author-link">{article.author.name}</NavLink>
                        : article.author.name}
                    </td>
                    <td className="actions-cell">
                      <div className="row-actions">
                        {editable && (
                          <NavLink href={writeHref(article.id)} onNavigate={() => onEdit(article.id)} className="icon-button" aria-label={editLabel} title={editLabel}>
                            <PenIcon />
                          </NavLink>
                        )}
                        <RowMenu label={formatTranslation(t.moreActions, { title })} items={menuItems(article)} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div role="status">{loadingMore && <p className="loading-note">{t.loadingArticles}</p>}</div>
        {nextCursor && (
          <p className="show-more">
            <button className="button button-secondary" type="button" disabled={loadingMore}
              onClick={() => { setProblem(''); setLoadingMore(true); void load(nextCursor); }}>{t.showMoreArticles}</button>
          </p>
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
      {details && (
        <PanelDialog id="details-dialog" title={formatTranslation(t.articleDetailsHeading, { title: details.title || t.untitled })}
          closeLabel={t.closeDetails} onClose={() => setDetails(null)}>
          <div className="article-details">
            <ArticleDetails article={details} view={detailsView(details, member.id)} translations={t} locale={locale}
              offsetMinutes={offsetMinutes} headingLevel={2} />
          </div>
        </PanelDialog>
      )}
    </>
  );
}
