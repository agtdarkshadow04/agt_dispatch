import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { agtDate, formatReleaseDate } from '../lib/articles';
import type { ArticleListItem } from '../lib/articles';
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
 * `sort` (#55) the Date, Article, Category and Author headers sort.
 */
export function ArticleTable({ articles, labelledBy, translations, locale, showLevel, onOpenArticle, onOpenAuthor, sort, showPinned = false }: ArticleListProps & {
  articles: ArticleListItem[];
  labelledBy: string;
  sort?: ColumnSort;
  /** Marks the pinned article (search results list it first, #55). */
  showPinned?: boolean;
}) {
  return (
    <table className={sort ? 'article-table head-controls' : 'article-table'} aria-labelledby={labelledBy}>
      <thead>
        <tr>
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
          <tr key={article.id}>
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
