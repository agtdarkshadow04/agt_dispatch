/**
 * The views of the public page (FE-4, no router): the front page at `/`, an article at `?article=<id>` (#7), and the
 * pages `?page=login` (the member sign-in, MEM-8) and `?page=categories` (Chief Editors, #7).
 */
export const PAGE_NAMES = ['login', 'categories'] as const;
export type PageName = (typeof PAGE_NAMES)[number];

export type View = { kind: 'home' } | { kind: 'page'; page: PageName } | { kind: 'article'; id: string };

export const pageHref = (page: PageName): string => `?page=${page}`;
export const articleHref = (id: string): string => `?article=${encodeURIComponent(id)}`;

export function pageFromSearch(search: string): PageName | null {
  const page = new URLSearchParams(search).get('page');
  return (PAGE_NAMES as readonly string[]).includes(page ?? '') ? page as PageName : null;
}

/** The view a query string asks for; an unknown page is the front page. */
export function viewFromSearch(search: string): View {
  const article = new URLSearchParams(search).get('article');
  if (article) return { kind: 'article', id: article };
  const page = pageFromSearch(search);
  return page ? { kind: 'page', page } : { kind: 'home' };
}

export function viewHref(view: View): string {
  if (view.kind === 'article') return articleHref(view.id);
  if (view.kind === 'page') return pageHref(view.page);
  return '/';
}
