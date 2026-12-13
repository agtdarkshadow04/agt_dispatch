/**
 * The writing pages' API calls (#8, plan §3, §4), all through `apiRequest()` (FE-2). Every change carries the
 * article's `version` (or the proposed edit's `revisionVersion`) and answers `409 conflict` when it is stale.
 */
import type { ArticleCounts, ManagedArticle, ManagedArticlePage, RevisionContent } from './articles';
import { apiRequest } from './client';
import type { FieldError } from './errors';

export type ListScope = 'mine' | 'queue' | 'deletions' | 'deleted';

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

export const listArticles = (scope: ListScope, cursor: string | null, signal?: AbortSignal) =>
  apiRequest<ManagedArticlePage>(`/api/member/articles?${new URLSearchParams({ scope, ...(cursor ? { cursor } : {}) })}`, { signal });

export const getArticleCounts = (signal?: AbortSignal) => apiRequest<ArticleCounts>('/api/member/articles/counts', { signal });

export const getManagedArticle = (id: string, signal?: AbortSignal) => apiRequest<ManagedArticle>(path(id), { signal });

export const getCivilizations = (signal?: AbortSignal) =>
  apiRequest<{ items: { id: string; name: string }[] }>('/api/member/civilizations', { signal }).then((body) => body.items);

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

export function transitionArticle(article: ManagedArticle, action: ArticleTransition, text?: string) {
  const json: Record<string, unknown> = { version: article.version };
  if (text?.trim() && WITH_NOTE.includes(action)) json.note = text;
  if (text?.trim() && action === 'request-deletion') json.reason = text;
  return apiRequest<Result>(path(article.id, `/${action}`), { method: 'POST', json });
}

export const approveArticle = (article: ManagedArticle, approval: Approval) =>
  apiRequest<Result>(path(article.id, '/approve'), { method: 'POST', json: { ...approval, version: article.version } });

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
