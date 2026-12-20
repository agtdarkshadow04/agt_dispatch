/** The reading pages', discovery's (#10) and category management's API calls (#7), all through `apiRequest()` (FE-2). */
import { SEARCH_FILTER_KEYS } from './articleSearch';
import type { SearchFilters } from './articleSearch';
import type { Article, ArticlePage, Category, FrontPage, ManagedCategory } from './articles';
import { apiRequest } from './client';
import type { ListSort } from './articleSort';

export const getFrontPage = (signal?: AbortSignal) => apiRequest<FrontPage>('/api/articles/front-page', { signal });

/** A page of older articles from `cursor`: the front page's `olderCursor`, then each page's `nextCursor` (API-8). */
export const getOlderArticles = (cursor: string, signal?: AbortSignal) =>
  apiRequest<ArticlePage>(`/api/articles/older?${new URLSearchParams({ cursor })}`, { signal });

export const getArticle = (id: string, signal?: AbortSignal) =>
  apiRequest<Article>(`/api/articles/${encodeURIComponent(id)}`, { signal });

export const getCategories = (signal?: AbortSignal) =>
  apiRequest<{ items: Category[] }>('/api/categories', { signal }).then((body) => body.items);

export const getManagedCategories = (signal?: AbortSignal) =>
  apiRequest<{ items: ManagedCategory[] }>('/api/member/categories', { signal }).then((body) => body.items);

export const createCategory = (name: string) =>
  apiRequest<{ category: ManagedCategory }>('/api/member/categories', { method: 'POST', json: { name } }).then((body) => body.category);

/** Adds a civilization by hand, offered at once (Chief Editors, plan §5.3). */
export const createCivilization = (name: string) =>
  apiRequest<{ civilization: { id: string; name: string } }>('/api/member/civilizations', { method: 'POST', json: { name } })
    .then((body) => body.civilization);

/** A civilization added by hand: whether the article form offers it, and whether an article names it (then it stays). */
export interface ManualCivilization {
  id: string;
  name: string;
  selected: boolean;
  inUse: boolean;
}

export const getManualCivilizations = (signal?: AbortSignal) =>
  apiRequest<{ items: ManualCivilization[] }>('/api/member/civilizations/manual', { signal }).then((body) => body.items);

export const deleteCivilization = (id: string) =>
  apiRequest<null>(`/api/member/civilizations/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const updateCategory = (category: ManagedCategory, change: { name: string; active: boolean }) =>
  apiRequest<{ category: ManagedCategory }>(`/api/member/categories/${category.id}`, {
    method: 'PUT', json: { ...change, version: category.version },
  }).then((body) => body.category);

export const reorderCategories = (ids: string[]) =>
  apiRequest<{ items: ManagedCategory[] }>('/api/member/categories/order', { method: 'PUT', json: { ids } }).then((body) => body.items);

// ------------------------------------------------------------------ discovery (#10, plan §6)

/** A page of search results, with how many articles match in all. */
export interface SearchPage extends ArticlePage { total: number }

/** A member's author page: their current name and how many of their articles the reader may read. */
export interface AuthorPage extends ArticlePage { author: { id: string; name: string; articleCount: number } }

/** One row of the statistics; `id` is null for a deleted member. */
export interface StatRow { id: string | null; name: string; count: number }

export interface ArticleStats {
  total: number;
  withoutCivilization: number;
  months: { month: string; count: number }[];
  categories: StatRow[];
  civilizations: { rows: StatRow[]; distinct: number };
  authors: { rows: StatRow[]; distinct: number };
}

/** Searches with the filters (already checked, FE-6) in `sort`'s order (#55), from `cursor` when given (API-8). */
export function searchArticles(filters: SearchFilters, cursor: string | null, signal?: AbortSignal, sort?: ListSort | null) {
  const params = new URLSearchParams();
  for (const key of SEARCH_FILTER_KEYS) if (filters[key].trim()) params.set(key, filters[key].trim());
  if (sort) { params.set('sort', sort.sort); params.set('order', sort.order); }
  if (cursor) params.set('cursor', cursor);
  return apiRequest<SearchPage>(`/api/articles/search?${params}`, { signal });
}

export function getAuthorPage(id: string, cursor: string | null, signal?: AbortSignal) {
  const query = cursor ? `?${new URLSearchParams({ cursor })}` : '';
  return apiRequest<AuthorPage>(`/api/authors/${encodeURIComponent(id)}${query}`, { signal });
}

/** The search form's categories and civilizations: every one with an article the reader may read. */
export interface SearchChoices { categories: { id: string; name: string }[]; civilizations: { id: string; name: string }[] }

export const getSearchChoices = (signal?: AbortSignal) => apiRequest<SearchChoices>('/api/articles/search-choices', { signal });

export const getArticleStats = (signal?: AbortSignal) => apiRequest<ArticleStats>('/api/articles/stats', { signal });
