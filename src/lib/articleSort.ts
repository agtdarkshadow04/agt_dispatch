/**
 * Sorting the article list (#55, docs/PLAN.md §15.3): the columns a list sorts by and each one's default direction.
 * The server maps them through its own allowlist (`SORT_KEYS` in `server/repository.ts`); the browser offers them as
 * column headers.
 */

export const ARTICLE_SORTS = ['date', 'title', 'category', 'author'] as const;
export type ArticleSort = typeof ARTICLE_SORTS[number];

export const SORT_ORDERS = ['asc', 'desc'] as const;
export type SortOrder = typeof SORT_ORDERS[number];

export const isArticleSort = (value: unknown): value is ArticleSort => typeof value === 'string' && (ARTICLE_SORTS as readonly string[]).includes(value);
export const isSortOrder = (value: unknown): value is SortOrder => value === 'asc' || value === 'desc';

/** Dates sort newest first, text A to Z, unless the reader turns them round. */
export const defaultOrder = (sort: ArticleSort): SortOrder => (sort === 'date' ? 'desc' : 'asc');

/** A list's sort: a column and its direction. */
export interface ListSort { sort: ArticleSort; order: SortOrder }

/** The list's default: newest release date first. */
export const DEFAULT_SORT: ListSort = { sort: 'date', order: 'desc' };

export const isDefaultSort = (value: ListSort): boolean => value.sort === DEFAULT_SORT.sort && value.order === DEFAULT_SORT.order;

/** What clicking a column header does: the same column turns round, another starts at its default direction. */
export function nextSort(current: ListSort, column: ArticleSort): ListSort {
  if (current.sort === column) return { sort: column, order: current.order === 'asc' ? 'desc' : 'asc' };
  return { sort: column, order: defaultOrder(column) };
}

/** A column header's `aria-sort`: only on the sorted column. */
export function ariaSort(current: ListSort, column: ArticleSort): 'ascending' | 'descending' | undefined {
  if (current.sort !== column) return undefined;
  return current.order === 'asc' ? 'ascending' : 'descending';
}
