/** The reading pages' and category management's API calls (#7), all through `apiRequest()` (FE-2). */
import type { Article, ArticlePage, Category, FrontPage, ManagedCategory } from './articles';
import { apiRequest } from './client';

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

export const updateCategory = (category: ManagedCategory, change: { name: string; active: boolean }) =>
  apiRequest<{ category: ManagedCategory }>(`/api/member/categories/${category.id}`, {
    method: 'PUT', json: { ...change, version: category.version },
  }).then((body) => body.category);

export const reorderCategories = (ids: string[]) =>
  apiRequest<{ items: ManagedCategory[] }>('/api/member/categories/order', { method: 'PUT', json: { ids } }).then((body) => body.items);
