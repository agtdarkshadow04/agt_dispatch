import { LIST_FILTER_KEYS, emptyFilters, legacyPageFilters } from './articleList';
import type { ListFilters } from './articleList';

/**
 * The views of the public page (FE-4, no router): the front page at `/`, an article at `?article=<id>` (#7), the
 * pages `?page=login` (the member sign-in, MEM-8) and `?page=categories` (Chief Editors, #7), and the writing pages
 * (#8): `?page=write` (a new article) or `?page=write&id=<id>` (an existing one), `?page=my-articles`,
 * `?page=review`, `?page=deletions`, `?page=deleted` and `?page=all-articles` (#42); My images, `?page=images` (#9, UPL-5); and discovery (#10):
 * search, `?page=search&q=…&from=…&to=…&category=…&civilization=…`, statistics, `?page=stats`, and an author's page,
 * `?author=<member id>`. Since #55 the search address is the article list's filtered address, with `status=` and
 * `author=me` too, and the former list pages open it with their filters (`legacyPageFilters()`).
 */
export const PAGE_NAMES = ['login', 'categories', 'write', 'my-articles', 'review', 'deletions', 'deleted', 'all-articles', 'images', 'search', 'stats'] as const;
export type PageName = (typeof PAGE_NAMES)[number];

export type View =
  | { kind: 'home' }
  | { kind: 'page'; page: PageName }
  | { kind: 'article'; id: string }
  | { kind: 'write'; id: string | null }
  | { kind: 'search'; filters: ListFilters }
  | { kind: 'author'; id: string };

export const pageHref = (page: PageName): string => `?page=${page}`;
export const articleHref = (id: string): string => `?article=${encodeURIComponent(id)}`;
/** The write page of a new article, or of an existing one. */
export const writeHref = (id: string | null): string => (id ? `?page=write&id=${encodeURIComponent(id)}` : '?page=write');

/** The article list with these filters (#55); unset filters stay out of the address, and none is `/`. */
export function searchHref(filters: Partial<ListFilters>): string {
  const params = new URLSearchParams({ page: 'search' });
  for (const key of LIST_FILTER_KEYS) {
    const value = (filters[key] ?? '').trim();
    if (value) params.set(key, value);
  }
  return [...params.keys()].length > 1 ? `?${params}` : '/';
}

export const authorHref = (id: string): string => `?author=${encodeURIComponent(id)}`;

/** The list filters of a query string, as they are: the page checks them before it searches. */
export function searchFromParams(params: URLSearchParams): ListFilters {
  const filters = emptyFilters();
  for (const key of LIST_FILTER_KEYS) filters[key] = params.get(key) ?? '';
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
  const page = pageFromSearch(search);
  // The list's Author filter is `author=me` beside `page=search`; `?author=<id>` alone is an author's page.
  if (page === 'search') return { kind: 'search', filters: searchFromParams(params) };
  const author = params.get('author');
  if (author) return { kind: 'author', id: author };
  if (page === 'write') return { kind: 'write', id: params.get('id') || null };
  const legacy = page ? legacyPageFilters(page) : null;
  if (legacy) return { kind: 'search', filters: legacy };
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

/** The header dialogs (#55, plan §15.2): Categories (Chief Editors) and Statistics. */
export type HeaderDialog = { kind: 'categories' } | { kind: 'stats' };

/** The dialog a former page's link opens (#55, FE-4): `?page=categories` and `?page=stats`; any other view opens none. */
export function dialogOfView(view: View): HeaderDialog | null {
  if (view.kind !== 'page') return null;
  if (view.page === 'stats') return { kind: 'stats' };
  return view.page === 'categories' ? { kind: 'categories' } : null;
}
