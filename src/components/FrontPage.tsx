import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { agtDate, formatReleaseDate } from '../lib/articles';
import type { ArticleListItem, FrontPage as FrontPageData } from '../lib/articles';
import { getFrontPage, getOlderArticles } from '../lib/articleApi';
import { errorText } from '../lib/errors';
import { articleHref, authorHref } from '../lib/pages';
import { formatTranslation } from '../translations';
import { headerCheckbox } from '../lib/articleList';
import { ariaSort } from '../lib/articleSort';
import type { ArticleSort, ListSort } from '../lib/articleSort';
import type { Translations } from '../translations';
import { NavLink } from './NavLink';

export interface ArticleListProps {
  translations: Translations;
  locale: string;
  /** Whether to show each article's security level: signed-in members only (plan §6). */
  showLevel: boolean;
  onOpenArticle: (id: string) => void;
  /** Opens an author's page (#10); bylines of deleted members are not links. */
  onOpenAuthor: (id: string) => void;
}

/** The byline: the author's name, with their civilization when the article names one. */
export function byline(article: ArticleListItem, translations: Translations): string {
  return article.civilization
    ? formatTranslation(translations.bylineCivilization, { name: article.author.name, civilization: article.civilization.name })
    : formatTranslation(translations.byline, { name: article.author.name });
}

/**
 * The byline with the author's name linked to their page (`?author=<id>`, #10). A deleted member's byline (no `id`)
 * stays text. The template is split at `{{name}}` before the civilization goes in, so no name can add a placeholder.
 */
export function Byline({ article, translations, onOpenAuthor }: { article: ArticleListItem; translations: Translations; onOpenAuthor: (id: string) => void }): ReactNode {
  const authorId = article.author.id;
  if (!authorId) return byline(article, translations);
  const template = article.civilization ? translations.bylineCivilization : translations.byline;
  const civilization = { civilization: article.civilization?.name ?? '' };
  const [before, ...after] = template.split('{{name}}');
  if (after.length === 0) return byline(article, translations);
  return (
    <>
      {formatTranslation(before, civilization)}
      <NavLink href={authorHref(authorId)} onNavigate={() => onOpenAuthor(authorId)} className="author-link">{article.author.name}</NavLink>
      {formatTranslation(after.join('{{name}}'), civilization)}
    </>
  );
}

/** A list's row selection (#55): members' checkboxes, and what toggling a row or the header does. */
export interface RowSelection {
  selected: ReadonlySet<string>;
  toggle: (id: string) => void;
  /** Selects every row of `ids`, or none of them when all are selected. */
  toggleAll: (ids: string[]) => void;
}

/** A list's sortable columns (#55): the current sort (null for the list's own order) and what a header click does. */
export interface ColumnSort {
  current: ListSort | null;
  onSort: (column: ArticleSort) => void;
}

/** A column header that sorts its list: a button, with `aria-sort` on the sorted column (plan §15.3). */
export function SortHeader({ label, column, sort }: { label: string; column: ArticleSort; sort?: ColumnSort }) {
  if (!sort) return <th scope="col">{label}</th>;
  const current = sort.current ? ariaSort(sort.current, column) : undefined;
  return (
    <th scope="col" aria-sort={current}>
      <button type="button" className="sort-button" onClick={() => sort.onSort(column)}>
        {label}
        <span className="sort-arrow" aria-hidden="true">{current === 'ascending' ? '▲' : current === 'descending' ? '▼' : '↕'}</span>
      </button>
    </th>
  );
}

/** The header checkbox of a page's rows (#55): checked when all are selected, mixed when some are. */
export function SelectAllBox({ ids, selection, label }: { ids: string[]; selection: RowSelection; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const state = headerCheckbox(selection.selected, ids);
  useEffect(() => { if (ref.current) ref.current.indeterminate = state.indeterminate; }, [state.indeterminate]);
  return <input ref={ref} type="checkbox" className="row-checkbox" checked={state.checked} aria-label={label} onChange={() => selection.toggleAll(ids)} />;
}

/**
 * The articles as a table: Earth and AGT date, title with summary, category, location, byline and, for members, the
 * level. Below the wide layout each row stacks into a block whose cells carry their column name (`data-label`). With
 * `selection` (#55) each row has a checkbox, and with `sort` the Date, Article, Category and Author headers sort.
 */
export function ArticleTable({ articles, labelledBy, translations, locale, showLevel, onOpenArticle, onOpenAuthor, selection, sort, showPinned = false }: ArticleListProps & {
  articles: ArticleListItem[];
  labelledBy: string;
  selection?: RowSelection;
  sort?: ColumnSort;
  /** Marks the pinned article (search results list it first, #55). */
  showPinned?: boolean;
}) {
  const ids = articles.map((article) => article.id);
  return (
    <table className={sort || selection ? 'article-table head-controls' : 'article-table'} aria-labelledby={labelledBy}>
      <thead>
        <tr>
          {selection && <th scope="col" className="select-cell"><SelectAllBox ids={ids} selection={selection} label={translations.selectPage} /></th>}
          <SortHeader label={translations.columnDate} column="date" sort={sort} />
          <SortHeader label={translations.columnArticle} column="title" sort={sort} />
          <SortHeader label={translations.columnCategory} column="category" sort={sort} />
          <th scope="col">{translations.columnLocation}</th>
          <SortHeader label={translations.columnAuthor} column="author" sort={sort} />
          {showLevel && <th scope="col">{translations.columnLevel}</th>}
        </tr>
      </thead>
      <tbody>
        {articles.map((article) => (
          <tr key={article.id} className={selection?.selected.has(article.id) ? 'selected-row' : undefined}>
            {selection && (
              <td className="select-cell">
                <input type="checkbox" className="row-checkbox" checked={selection.selected.has(article.id)}
                  aria-label={formatTranslation(translations.selectArticle, { title: article.title })} onChange={() => selection.toggle(article.id)} />
              </td>
            )}
            <td data-label={translations.columnDate} className="article-dates">
              <time dateTime={article.releaseDate}>{formatReleaseDate(article.releaseDate, locale)}</time>
              <span className="agt-date">{formatTranslation(translations.agtDateValue, { date: agtDate(article.releaseDate) })}</span>
            </td>
            <td data-label={translations.columnArticle} className="article-title-cell">
              {showPinned && article.pinned && <span className="status-pill">{translations.pinnedLabel}</span>}
              <NavLink href={articleHref(article.id)} onNavigate={() => onOpenArticle(article.id)} className="article-link">
                {article.title}
              </NavLink>
              {article.summary && <p className="article-summary">{article.summary}</p>}
            </td>
            <td data-label={translations.columnCategory}>{article.category.name}</td>
            <td data-label={translations.columnLocation}>{article.location || '–'}</td>
            <td data-label={translations.columnAuthor}><Byline article={article} translations={translations} onOpenAuthor={onOpenAuthor} /></td>
            {showLevel && <td data-label={translations.columnLevel}>{article.securityLevel}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface FrontPageProps extends ArticleListProps {
  /** Changes whenever the reader's level may have changed (sign-in, sign-out): the page loads again. */
  readerKey: string;
  /** Members' row selection (#55), the pinned article included. */
  selection?: RowSelection;
  /** The sortable headers (#55): the front page is the default sort, newest first; another sort lists every article. */
  sort?: ColumnSort;
}

/** The front page (plan §6): the pinned article, the recent articles, and Older articles, page by page (API-8). */
export function FrontPage({ readerKey, selection, sort, ...list }: FrontPageProps) {
  const { translations, locale, onOpenArticle, onOpenAuthor } = list;
  const [front, setFront] = useState<FrontPageData | null>(null);
  const [error, setError] = useState('');
  const [older, setOlder] = useState<ArticleListItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState('');
  /** Aborted when the reader changes, so a page loaded for the previous reader is never shown to the next (plan §3). */
  const readerRequests = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    readerRequests.current = controller;
    setFront(null);
    setError('');
    setOlder(null);
    setCursor(null);
    setLoadingOlder(false);
    setOlderError('');
    getFrontPage(controller.signal).then((page) => {
      setFront(page);
      setCursor(page.olderCursor);
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) setError(errorText(caught, translations));
    });
    return () => controller.abort();
    // A new reader loads the page again; the translations only word the error.
  }, [readerKey]);

  async function loadOlder() {
    const controller = readerRequests.current;
    if (!cursor || !controller) return;
    setLoadingOlder(true);
    setOlderError('');
    try {
      const page = await getOlderArticles(cursor, controller.signal);
      if (controller.signal.aborted) return;
      setOlder((current) => [...(current ?? []), ...page.items]);
      setCursor(page.nextCursor);
    } catch (caught) {
      if (!controller.signal.aborted) setOlderError(errorText(caught, translations));
    } finally {
      if (!controller.signal.aborted) setLoadingOlder(false);
    }
  }

  if (error) return <p className="error-note" role="alert">{error}</p>;
  if (!front) return <p className="loading-note" role="status">{translations.loadingArticles}</p>;

  const pinned = front.pinned;
  const moreOlder = cursor !== null;

  return (
    <>
      {pinned && (
        <section className="pinned-article" aria-labelledby="pinned-heading">
          {selection && (
            <input type="checkbox" className="row-checkbox pinned-checkbox" checked={selection.selected.has(pinned.id)}
              aria-label={formatTranslation(translations.selectArticle, { title: pinned.title })} onChange={() => selection.toggle(pinned.id)} />
          )}
          <p className="eyebrow" id="pinned-heading">{translations.pinnedLabel}</p>
          <h2>
            <NavLink href={articleHref(pinned.id)} onNavigate={() => onOpenArticle(pinned.id)} className="article-link">{pinned.title}</NavLink>
          </h2>
          {pinned.summary && <p className="article-summary">{pinned.summary}</p>}
          <p className="article-meta">
            <time dateTime={pinned.releaseDate}>{formatReleaseDate(pinned.releaseDate, locale)}</time>
            <span>{formatTranslation(translations.agtDateValue, { date: agtDate(pinned.releaseDate) })}</span>
            <span>{pinned.category.name}</span>
            {pinned.location && <span>{pinned.location}</span>}
            <span><Byline article={pinned} translations={translations} onOpenAuthor={onOpenAuthor} /></span>
          </p>
        </section>
      )}

      <section className="article-section" aria-labelledby="news-heading">
        <h2 id="news-heading">{translations.newsHeading}</h2>
        {front.articles.length > 0 ? (
          <ArticleTable {...list} articles={front.articles} labelledBy="news-heading" selection={selection} sort={sort} />
        ) : (
          <p className="empty-note">{formatTranslation(translations.noRecentArticles, { date: formatReleaseDate(front.since, locale) })}</p>
        )}
      </section>

      {(front.olderCursor !== null || older !== null) && (
        <section className="article-section" aria-labelledby="older-heading">
          <h2 id="older-heading">{translations.olderArticles}</h2>
          {older !== null && older.length > 0 && (
            <ArticleTable {...list} articles={older} labelledBy="older-heading" selection={selection} sort={sort} />
          )}
          {older !== null && older.length === 0 && <p className="empty-note">{translations.noOlderArticles}</p>}
          <div role="status">{loadingOlder && <p className="loading-note">{translations.loadingArticles}</p>}</div>
          {olderError && <p className="error-note" role="alert">{olderError}</p>}
          {moreOlder && (
            <button className="button button-secondary" type="button" onClick={() => void loadOlder()} disabled={loadingOlder}>
              {translations.showOlderArticles}
            </button>
          )}
        </section>
      )}
    </>
  );
}
