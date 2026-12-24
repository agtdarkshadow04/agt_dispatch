/**
 * The article list (#55, docs/PLAN.md §15.3): its filters (the search filters plus Status and Author), which of them a
 * reader gets, where they live in the address bar (FE-4), the layout, and what a selection of articles allows. No
 * DOM: `src/components/ArticlesPane.tsx` shows it.
 */
import { roleAtLeast } from './api';
import type { MemberRole } from './api';
import type { ArticleAction } from './articleRules';
import type { ManagedArticle } from './articles';
import { SEARCH_FILTER_KEYS, emptySearch, hasSearchFilters } from './articleSearch';
import type { SearchFilters } from './articleSearch';

/** The Status filter's values, in the filter's order: the workflow, then the moderation states. */
export const LIST_STATUSES = [
  'draft', 'submitted', 'changes_requested', 'rejected', 'scheduled', 'published', 'unpublished', 'proposed', 'deletion_requested', 'deleted',
] as const;
export type ListStatus = (typeof LIST_STATUSES)[number];

const isListStatus = (value: string): value is ListStatus => (LIST_STATUSES as readonly string[]).includes(value);

/**
 * The list's filters as the address bar carries them: the search filters, `status` (statuses separated by commas,
 * any of which an article has) and `author` (`me` or ''). '' is "not set".
 */
export interface ListFilters extends SearchFilters {
  status: string;
  author: string;
}

export const LIST_FILTER_KEYS = [...SEARCH_FILTER_KEYS, 'status', 'author'] as const satisfies readonly (keyof ListFilters)[];

export const emptyFilters = (): ListFilters => ({ ...emptySearch(), status: '', author: '' });

/** The statuses of a filter's text, known ones only, each once, in the filter's order. */
export function statusesOf(text: string): ListStatus[] {
  const named = new Set(text.split(',').map((value) => value.trim()));
  return LIST_STATUSES.filter((status) => named.has(status) && isListStatus(status));
}

/** The text of a set of statuses, in the filter's order. */
export const statusText = (statuses: Iterable<ListStatus>): string => {
  const chosen = new Set(statuses);
  return LIST_STATUSES.filter((status) => chosen.has(status)).join(',');
};

/** Whether the filters ask only for the author's own articles. */
export const isMine = (filters: ListFilters): boolean => filters.author === 'me';

/**
 * The statuses a reader may filter by (plan §15.3): writers (Reporters and above) every workflow status, Editors also
 * Proposed edit, Chief Editors also Deletion requested and Deleted. Readers and visitors none: they list published
 * articles only. The server refuses the same with `403`.
 */
export function statusesFor(role: MemberRole | null): ListStatus[] {
  if (!role || !roleAtLeast(role, 'Reporter')) return [];
  if (roleAtLeast(role, 'Chief Editor')) return [...LIST_STATUSES];
  const workflow = LIST_STATUSES.slice(0, 7);
  return roleAtLeast(role, 'Editor') ? [...workflow, 'proposed'] : workflow;
}

/** Whether the reader gets the Author filter: writers only (others have no articles of their own). */
export const hasAuthorFilter = (role: MemberRole | null): boolean => role !== null && roleAtLeast(role, 'Reporter');

/**
 * The filters a reader may use: statuses their role does not get and an Author filter they do not have are left out,
 * so an old link or a role change never asks the server for a list it refuses.
 */
export function allowedFilters(filters: ListFilters, role: MemberRole | null): ListFilters {
  const allowed = new Set(statusesFor(role));
  return {
    ...filters,
    status: statusText(statusesOf(filters.status).filter((status) => allowed.has(status))),
    author: isMine(filters) && hasAuthorFilter(role) ? 'me' : '',
  };
}

/** Whether a member filter (Status or Author) is set: those always show the List (plan §15.3). */
export const hasMemberFilters = (filters: ListFilters): boolean => statusesOf(filters.status).length > 0 || isMine(filters);

/** Whether any filter is set. */
export const hasListFilters = (filters: ListFilters): boolean => hasSearchFilters(filters) || hasMemberFilters(filters);

/** The Filters button's badge: each date, category, civilization, status and the author counts as one. */
export function activeFilterCount(filters: ListFilters): number {
  const set = (['from', 'to', 'category', 'civilization'] as const).filter((key) => filters[key].trim() !== '').length;
  return set + statusesOf(filters.status).length + (isMine(filters) ? 1 : 0);
}

/**
 * The Moderation button's filter (plan §15.3): what waits for the member, the former review queue (Submitted and
 * Proposed edit) and, for Chief Editors, the deletion requests.
 */
export function moderationFilters(role: MemberRole): ListFilters {
  const statuses: ListStatus[] = ['submitted', 'proposed'];
  if (roleAtLeast(role, 'Chief Editor')) statuses.push('deletion_requested');
  return { ...emptyFilters(), status: statusText(statuses) };
}

/**
 * The filters of a former list page's link (FE-4: their links keep working): My articles is Author: Me, Deleted is
 * Status: Deleted, the review queue and deletion requests their statuses, All articles no filter.
 */
export function legacyPageFilters(page: string): ListFilters | null {
  const filters = emptyFilters();
  if (page === 'my-articles') return { ...filters, author: 'me' };
  if (page === 'all-articles') return filters;
  if (page === 'deleted') return { ...filters, status: 'deleted' };
  if (page === 'review') return { ...filters, status: 'submitted,proposed' };
  if (page === 'deletions') return { ...filters, status: 'deletion_requested' };
  return null;
}

// ------------------------------------------------------------------ layout

/** The Settings dialog's Article layout (plan §15.3): Automatic, Feed or List. */
export const ARTICLE_LAYOUTS = ['auto', 'feed', 'list'] as const;
export type ArticleLayout = (typeof ARTICLE_LAYOUTS)[number];

export const isArticleLayout = (value: unknown): value is ArticleLayout =>
  typeof value === 'string' && (ARTICLE_LAYOUTS as readonly string[]).includes(value);

/**
 * The layout the reader sees: Automatic is the Feed for visitors and the List for members; a Status or Author filter
 * always shows the List.
 */
export function layoutFor(setting: ArticleLayout | undefined, signedIn: boolean, filters: ListFilters): 'feed' | 'list' {
  if (hasMemberFilters(filters)) return 'list';
  if (setting === 'feed' || setting === 'list') return setting;
  return signedIn ? 'list' : 'feed';
}

// ------------------------------------------------------------------ selection and bulk actions

/** The status changes a selection offers, in the action bar's order (plan §15.3). */
export const BULK_ACTIONS = ['submit', 'withdraw', 'unpublish', 'republish', 'delete', 'restore'] as const satisfies readonly ArticleAction[];
export type BulkAction = (typeof BULK_ACTIONS)[number];

/** Which of the selected articles each bulk action applies to, from each article's allowed `actions`. */
export function bulkTargets(articles: ManagedArticle[]): Record<BulkAction, ManagedArticle[]> {
  return Object.fromEntries(BULK_ACTIONS.map((action) => [action, articles.filter((article) => article.actions.includes(action))])) as Record<BulkAction, ManagedArticle[]>;
}

/**
 * Whether the member may export an article (`GET /api/member/articles/{id}/export`, #55): their own, unless deleted,
 * or a published one. The list holds only articles within the member's level, so a published one is readable.
 */
/**
 * The most articles one export of the selection sends: the server takes at most `news.pageSize` × 4 IDs, and
 * `news.pageSize` is at least 10 (`server/config.ts`), so 40 always fits.
 */
export const EXPORT_LIMIT = 40;

export const canExport = (article: Pick<ManagedArticle, 'status' | 'deletedAt' | 'author'>, memberId: string): boolean =>
  article.deletedAt === null && (article.author.id === memberId || article.status === 'published');

/** How one request of a bulk change ended: done, refused because someone changed the article first, or failed. */
export type BulkOutcome = 'done' | 'conflict' | 'failed';

/** The outcomes counted, for the result message ("4 deleted, 1 changed by someone else"). */
export function countOutcomes(outcomes: BulkOutcome[]): Record<BulkOutcome, number> {
  const counts: Record<BulkOutcome, number> = { done: 0, conflict: 0, failed: 0 };
  for (const outcome of outcomes) counts[outcome] += 1;
  return counts;
}

/** The selection after the list changed: only IDs still on it. */
export const keepSelected = (selected: ReadonlySet<string>, ids: readonly string[]): Set<string> =>
  new Set(ids.filter((id) => selected.has(id)));

/** The header checkbox: every row of the page selected, some, or none. */
export function headerCheckbox(selected: ReadonlySet<string>, ids: readonly string[]): { checked: boolean; indeterminate: boolean } {
  const count = ids.filter((id) => selected.has(id)).length;
  return { checked: ids.length > 0 && count === ids.length, indeterminate: count > 0 && count < ids.length };
}

/**
 * Whether an article still belongs in the list after a change: a deleted one only while Deleted is filtered, and
 * otherwise only in a filtered status. Proposed edit and Deletion requested follow the article's revision and request,
 * and Changes requested also a published article's returned edit.
 */
export function staysListed(article: ManagedArticle, filters: ListFilters): boolean {
  const statuses = statusesOf(filters.status);
  if (article.deletedAt !== null) return statuses.includes('deleted');
  if (statuses.length === 0) return true;
  return statuses.some((status) => (status === 'proposed' ? article.status === 'published' && article.revision?.status === 'submitted'
    : status === 'deletion_requested' ? article.deletionRequest?.status === 'open'
      // As the server's condition: the article sent back, or its proposed edit.
      : status === 'changes_requested' ? article.status === 'changes_requested'
        || (article.status === 'published' && article.revision?.status === 'changes_requested')
        : status === article.status));
}
