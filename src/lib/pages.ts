import { roleAtLeast } from './api';
import type { MemberRole } from './api';
import { SEARCH_FILTER_KEYS, emptySearch } from './articleSearch';
import type { SearchFilters } from './articleSearch';

/**
 * The views of the public page (FE-4, no router): the front page at `/`, an article at `?article=<id>` (#7), the
 * pages `?page=login` (the member sign-in, MEM-8) and `?page=categories` (Chief Editors, #7), and the writing pages
 * (#8): `?page=write` (a new article) or `?page=write&id=<id>` (an existing one), `?page=my-articles`,
 * `?page=review`, `?page=deletions`, `?page=deleted` and `?page=all-articles` (#42); My images, `?page=images` (#9, UPL-5); and discovery (#10):
 * search, `?page=search&q=…&from=…&to=…&category=…&civilization=…`, statistics, `?page=stats`, and an author's page,
 * `?author=<member id>`.
 */
export const PAGE_NAMES = ['login', 'categories', 'write', 'my-articles', 'review', 'deletions', 'deleted', 'all-articles', 'images', 'search', 'stats'] as const;
export type PageName = (typeof PAGE_NAMES)[number];

export type View =
  | { kind: 'home' }
  | { kind: 'page'; page: PageName }
  | { kind: 'article'; id: string }
  | { kind: 'write'; id: string | null }
  | { kind: 'search'; filters: SearchFilters }
  | { kind: 'author'; id: string };

export const pageHref = (page: PageName): string => `?page=${page}`;
export const articleHref = (id: string): string => `?article=${encodeURIComponent(id)}`;
/** The write page of a new article, or of an existing one. */
export const writeHref = (id: string | null): string => (id ? `?page=write&id=${encodeURIComponent(id)}` : '?page=write');

/** The search page with these filters; unset filters stay out of the address. */
export function searchHref(filters: SearchFilters): string {
  const params = new URLSearchParams({ page: 'search' });
  for (const key of SEARCH_FILTER_KEYS) {
    const value = filters[key].trim();
    if (value) params.set(key, value);
  }
  return `?${params}`;
}

export const authorHref = (id: string): string => `?author=${encodeURIComponent(id)}`;

/** The search filters of a query string, as they are: the page checks them before it searches. */
export function searchFromParams(params: URLSearchParams): SearchFilters {
  const filters = emptySearch();
  for (const key of SEARCH_FILTER_KEYS) filters[key] = params.get(key) ?? '';
  return filters;
}

export function pageFromSearch(search: string): PageName | null {
  const page = new URLSearchParams(search).get('page');
  return (PAGE_NAMES as readonly string[]).includes(page ?? '') ? page as PageName : null;
}

/** The view a query string asks for; an unknown page is the front page. */
export function viewFromSearch(search: string): View {
  const params = new URLSearchParams(search);
  const article = params.get('article');
  if (article) return { kind: 'article', id: article };
  const author = params.get('author');
  if (author) return { kind: 'author', id: author };
  const page = pageFromSearch(search);
  if (page === 'write') return { kind: 'write', id: params.get('id') || null };
  if (page === 'search') return { kind: 'search', filters: searchFromParams(params) };
  return page ? { kind: 'page', page } : { kind: 'home' };
}

export function viewHref(view: View): string {
  if (view.kind === 'article') return articleHref(view.id);
  if (view.kind === 'write') return writeHref(view.id);
  if (view.kind === 'search') return searchHref(view.filters);
  if (view.kind === 'author') return authorHref(view.id);
  if (view.kind === 'page') return pageHref(view.page);
  return '/';
}

/** The Moderation dialog's tabs (#55, plan §15.2), in their order. */
export const MODERATION_TABS = ['review', 'deletions', 'categories'] as const;
export type ModerationTab = (typeof MODERATION_TABS)[number];

/** The tabs a role gets: the review queue from Editor up, deletion requests and categories for Chief Editors. */
export function moderationTabs(role: MemberRole): ModerationTab[] {
  if (roleAtLeast(role, 'Chief Editor')) return [...MODERATION_TABS];
  return roleAtLeast(role, 'Editor') ? ['review'] : [];
}

/** The header dialogs (#55): the Moderation dialog at one of its tabs, or Statistics. */
export type HeaderDialog = { kind: 'moderation'; tab: ModerationTab } | { kind: 'stats' };

/**
 * The dialog a former page's link opens (#55, FE-4): `?page=review`, `?page=deletions` and `?page=categories` open the
 * Moderation dialog at that tab, `?page=stats` the Statistics dialog; any other view opens none.
 */
export function dialogOfView(view: View): HeaderDialog | null {
  if (view.kind !== 'page') return null;
  if (view.page === 'stats') return { kind: 'stats' };
  return (MODERATION_TABS as readonly string[]).includes(view.page) ? { kind: 'moderation', tab: view.page as ModerationTab } : null;
}
