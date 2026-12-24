/**
 * The writing pages' API calls (#8, plan §3, §4), all through `apiRequest()` (FE-2). Every change carries the
 * article's `version` (or the proposed edit's `revisionVersion`) and answers `409 conflict` when it is stale.
 */
import type { ArticleCounts, ArticleStatus, ManagedArticle, ManagedArticlePage, RevisionContent } from './articles';
import { apiDownload, apiRequest } from './client';
import type { ListSort } from './articleSort';
import { statusesOf } from './articleList';
import type { ListFilters } from './articleList';
import { SEARCH_FILTER_KEYS } from './articleSearch';
import type { FieldError } from './errors';

export type ListScope = 'mine' | 'queue' | 'deletions' | 'deleted' | 'all';

/** The writer's fields, as the form sends them. */
export interface ArticleFields {
  title: string;
  summary: string;
  body: string;
  releaseDate: string;
  location: string;
  categoryId: string;
  civilizationId: string | null;
  suggestedLevel: number;
  /**
   * The cover image (#9): an upload of the writer's or an https address, and its text. The form sends them back with
   * every save, because a save without them removes the cover.
   */
  coverUploadId: string | null;
  coverUrl: string;
  coverAlt: string;
}

/** An Editor's fields of an approved article: its final level and Announce on Discord. */
export interface ApprovedFields { securityLevel: number; announce: boolean }

/** What approval sets (plan §4). */
export interface Approval {
  securityLevel: number;
  releaseDate: string;
  categoryId: string;
  civilizationId: string | null;
  announce: boolean;
}

type Result = { article: ManagedArticle; notices: FieldError[] };

const path = (id: string, rest = '') => `/api/member/articles/${encodeURIComponent(id)}${rest}`;

/**
 * A list's page; `status` filters All articles (#42), `limit` 1 fetches only its counts, and `sort` (#55) sorts by a
 * column instead of the scope's own order.
 */
export const listArticles = (scope: ListScope, cursor: string | null, signal?: AbortSignal, status?: ArticleStatus | null, limit?: number, sort?: ListSort | null) =>
  apiRequest<ManagedArticlePage>(`/api/member/articles?${new URLSearchParams({
    scope, ...(status ? { status } : {}), ...(sort ? { sort: sort.sort, order: sort.order } : {}), ...(cursor ? { cursor } : {}),
    ...(limit ? { limit: String(limit) } : {}),
  })}`, { signal });

/**
 * A page of the article list (#55, plan §15.3): the filters (already checked, FE-6) and `sort`, from `cursor` when
 * given (API-8). The first page carries the `total`.
 */
export function listFilteredArticles(filters: ListFilters, sort: ListSort, cursor: string | null, signal?: AbortSignal) {
  const params = new URLSearchParams({ scope: 'list' });
  for (const key of SEARCH_FILTER_KEYS) if (filters[key].trim()) params.set(key, filters[key].trim());
  const statuses = statusesOf(filters.status);
  if (statuses.length > 0) params.set('statuses', statuses.join(','));
  if (filters.author === 'me') params.set('author', 'me');
  params.set('sort', sort.sort);
  params.set('order', sort.order);
  if (cursor) params.set('cursor', cursor);
  return apiRequest<ManagedArticlePage>(`/api/member/articles?${params}`, { signal });
}

/** The article list's Export (#55): one article as `.md`, or several as a ZIP; the server leaves out any the member may not export. */
export const exportArticles = (ids: string[]) => (ids.length === 1
  ? apiDownload(`/api/member/articles/${encodeURIComponent(ids[0])}/export`, 'article.md')
  : apiDownload(`/api/member/articles/export?${new URLSearchParams({ ids: ids.join(',') })}`, 'dispatch-articles.zip'));

export const getArticleCounts = (signal?: AbortSignal) => apiRequest<ArticleCounts>('/api/member/articles/counts', { signal });

export const getManagedArticle = (id: string, signal?: AbortSignal) => apiRequest<ManagedArticle>(path(id), { signal });

export const getCivilizations = (signal?: AbortSignal) =>
  apiRequest<{ items: { id: string; name: string }[] }>('/api/member/civilizations', { signal }).then((body) => body.items);

/** The articles the member can see with this title and release date: the Markdown import's duplicate check (#33). */
export const findSimilarArticles = (title: string, releaseDate: string, signal?: AbortSignal) =>
  apiRequest<{ items: { id: string; title: string }[] }>(`/api/member/articles/similar?${new URLSearchParams({ title, releaseDate })}`, { signal })
    .then((body) => body.items);

export const createArticle = (fields: ArticleFields) =>
  apiRequest<Result>('/api/member/articles', { method: 'POST', json: fields });

export const updateArticle = (article: ManagedArticle, fields: ArticleFields & Partial<ApprovedFields>) =>
  apiRequest<Result>(path(article.id), { method: 'PUT', json: { ...fields, version: article.version } });

/** Deletes one's own unapproved article for good (plan §4). */
export const discardArticle = (article: ManagedArticle) =>
  apiRequest<null>(`${path(article.id)}?${new URLSearchParams({ version: String(article.version) })}`, { method: 'DELETE' });

/** The status changes that take only the version, or the version and an optional note or reason. */
export type ArticleTransition =
  | 'submit' | 'withdraw' | 'redraft' | 'request-changes' | 'reject' | 'publish-now' | 'unschedule' | 'unpublish'
  | 'republish' | 'pin' | 'unpin' | 'delete' | 'restore' | 'request-deletion' | 'accept-deletion' | 'decline-deletion';

/** The transitions whose body has a `note`; `request-deletion` has a `reason`; the others take the version only. */
const WITH_NOTE: readonly ArticleTransition[] = ['request-changes', 'reject', 'unpublish', 'delete', 'accept-deletion', 'decline-deletion'];

/** A status change at `<base>/{id}/<action>`: the members' routes or the Admin's. */
function transitionAt(base: string, article: ManagedArticle, action: ArticleTransition, text?: string) {
  const json: Record<string, unknown> = { version: article.version };
  if (text?.trim() && WITH_NOTE.includes(action)) json.note = text;
  if (text?.trim() && action === 'request-deletion') json.reason = text;
  return apiRequest<Result>(`${base}/${encodeURIComponent(article.id)}/${action}`, { method: 'POST', json });
}

const approveAt = (base: string, article: ManagedArticle, approval: Approval) =>
  apiRequest<Result>(`${base}/${encodeURIComponent(article.id)}/approve`, { method: 'POST', json: { ...approval, version: article.version } });

export const transitionArticle = (article: ManagedArticle, action: ArticleTransition, text?: string) =>
  transitionAt('/api/member/articles', article, action, text);

export const approveArticle = (article: ManagedArticle, approval: Approval) => approveAt('/api/member/articles', article, approval);

/** Proposes an edit of one's own published article, or replaces the open one. */
export const proposeRevision = (article: ManagedArticle, content: RevisionContent) =>
  apiRequest<Result>(path(article.id, '/revision'), {
    method: 'PUT',
    json: { ...content, version: article.version, ...(article.revision ? { revisionVersion: article.revision.version } : {}) },
  });

export type RevisionAction = 'accept' | 'request-changes' | 'reject' | 'withdraw';

export function decideRevision(article: ManagedArticle, action: RevisionAction, note?: string) {
  if (!article.revision) throw new Error('The article has no open proposed edit.');
  return apiRequest<Result>(path(article.id, `/revision/${action}`), {
    method: 'POST',
    json: { revisionVersion: article.revision.version, ...(note?.trim() && action !== 'accept' && action !== 'withdraw' ? { note } : {}) },
  });
}

/**
 * Where an article list reads and changes its articles: the members' routes (`memberSource()`) or the Admin's
 * (`adminSource()`). The list offers only the actions the server sends in each article's `actions`.
 */
export interface ArticleSource {
  list(cursor: string | null, signal?: AbortSignal): Promise<ManagedArticlePage>;
  transition(article: ManagedArticle, action: ArticleTransition, text?: string): Promise<Result>;
  approve(article: ManagedArticle, approval: Approval): Promise<Result>;
  decideRevision(article: ManagedArticle, action: RevisionAction, note?: string): Promise<Result>;
  discard(article: ManagedArticle): Promise<null>;
  /** The civilizations approval offers: the Admin's selection. */
  civilizations(signal?: AbortSignal): Promise<{ id: string; name: string }[]>;
}

export const memberSource = (scope: ListScope, status: ArticleStatus | null = null, sort: ListSort | null = null): ArticleSource => ({
  list: (cursor, signal) => listArticles(scope, cursor, signal, status, undefined, sort),
  transition: transitionArticle,
  approve: approveArticle,
  decideRevision,
  discard: discardArticle,
  civilizations: getCivilizations,
});

/** The Admin's Articles tab's filters (plan §3): every article but drafts, one status, or one of the three lists. */
export type AdminArticleFilter = '' | 'submitted' | 'changes_requested' | 'rejected' | 'scheduled' | 'published' | 'unpublished'
  | 'queue' | 'deletions' | 'deleted';

/** What the Admin's list answers: a page with the counts per filter. */
export interface AdminArticlePage extends ManagedArticlePage {
  counts: { review: number; deletionRequests: number; statuses: Record<string, number> };
}

const ADMIN_BASE = '/api/admin/articles';

export const listAdminArticles = (filter: AdminArticleFilter, cursor: string | null, signal?: AbortSignal, limit?: number) =>
  apiRequest<AdminArticlePage>(`${ADMIN_BASE}?${new URLSearchParams({
    ...(filter ? { filter } : {}), ...(cursor ? { cursor } : {}), ...(limit ? { limit: String(limit) } : {}),
  })}`, { signal });

/** The Admin moderates but never writes content or decides proposed edits (plan §3): those calls do not exist. */
export const adminSource = (filter: AdminArticleFilter): ArticleSource => ({
  list: (cursor, signal) => listAdminArticles(filter, cursor, signal),
  transition: (article, action, text) => transitionAt(ADMIN_BASE, article, action, text),
  approve: (article, approval) => approveAt(ADMIN_BASE, article, approval),
  decideRevision: () => Promise.reject(new Error('The Admin decides no proposed edits.')),
  discard: () => Promise.reject(new Error('The Admin discards no drafts.')),
  civilizations: (signal) => apiRequest<{ items: { id: string; name: string; selected: boolean }[] }>('/api/admin/civilizations', { signal })
    .then((body) => body.items.filter((item) => item.selected).map(({ id, name }) => ({ id, name }))),
});
