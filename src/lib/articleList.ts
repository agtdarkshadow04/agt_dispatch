/**
 * The article list (#55, docs/PLAN.md §15.3): its scopes, which of them a reader may use, where each lives in the
 * address bar (FE-4), and what a selection of articles allows. No DOM: `src/components/ArticlesPane.tsx` shows it.
 */
import { roleAtLeast } from './api';
import type { MemberRole } from './api';
import type { ArticleAction } from './articleRules';
import type { ManagedArticle } from './articles';
import type { PageName, View } from './pages';

/** The list's scopes, in the scope switch's order. */
export const LIST_SCOPES = ['published', 'mine', 'all', 'deleted'] as const;
export type ListScopeName = (typeof LIST_SCOPES)[number];

export const isListScope = (value: unknown): value is ListScopeName =>
  typeof value === 'string' && (LIST_SCOPES as readonly string[]).includes(value);

/**
 * The scopes a reader may use: Published for everyone, My articles for writers (Reporters and above), All articles
 * from Editor up (#42) and Deleted for Chief Editors (plan §3). The server checks the same on every list route.
 */
export function scopesFor(role: MemberRole | null): ListScopeName[] {
  if (!role || !roleAtLeast(role, 'Reporter')) return ['published'];
  if (roleAtLeast(role, 'Chief Editor')) return [...LIST_SCOPES];
  return roleAtLeast(role, 'Editor') ? ['published', 'mine', 'all'] : ['published', 'mine'];
}

/** The former pages each member scope keeps as its address (FE-4: their links keep working). */
const SCOPE_PAGES: Record<Exclude<ListScopeName, 'published'>, PageName> = { mine: 'my-articles', all: 'all-articles', deleted: 'deleted' };

/** The list's address for a scope: `/` for Published, the former page for the others. */
export const scopeHref = (scope: ListScopeName): string => (scope === 'published' ? '/' : `?page=${SCOPE_PAGES[scope]}`);

/** The view that shows a scope. */
export const scopeView = (scope: ListScopeName): View => (scope === 'published' ? { kind: 'home' } : { kind: 'page', page: SCOPE_PAGES[scope] });

/** The scope a view shows, or null when it is not the list: the front page and search are Published. */
export function scopeOfView(view: View): ListScopeName | null {
  if (view.kind === 'home' || view.kind === 'search') return 'published';
  if (view.kind !== 'page') return null;
  const found = (Object.entries(SCOPE_PAGES) as [ListScopeName, PageName][]).find(([, page]) => page === view.page);
  return found ? found[0] : null;
}

/** A remembered scope the reader may still use, else Published (after a role change or signing out). */
export const restoredScope = (remembered: ListScopeName, role: MemberRole | null): ListScopeName =>
  (scopesFor(role).includes(remembered) ? remembered : 'published');

// ------------------------------------------------------------------ selection and bulk actions

/** The status changes a selection of several articles offers, in the toolbar's order (plan §15.3). */
export const BULK_ACTIONS = ['submit', 'withdraw', 'unpublish', 'republish', 'delete', 'restore'] as const satisfies readonly ArticleAction[];
export type BulkAction = (typeof BULK_ACTIONS)[number];

/** Which of the selected articles each bulk action applies to, from each article's allowed `actions`. */
export function bulkTargets(articles: ManagedArticle[]): Record<BulkAction, ManagedArticle[]> {
  return Object.fromEntries(BULK_ACTIONS.map((action) => [action, articles.filter((article) => article.actions.includes(action))])) as Record<BulkAction, ManagedArticle[]>;
}

/**
 * Whether the member may export an article (`GET /api/member/articles/{id}/export`, #55): their own, unless deleted,
 * or a published one. The lists hold only articles within the member's level, so a published one is readable.
 */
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
