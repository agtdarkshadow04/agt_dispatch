/**
 * The views of the public page (FE-4, no router): the front page at `/`, an article at `?article=<id>` (#7), the
 * pages `?page=login` (the member sign-in, MEM-8) and `?page=categories` (Chief Editors, #7), and the writing pages
 * (#8): `?page=write` (a new article) or `?page=write&id=<id>` (an existing one), `?page=my-articles`,
 * `?page=review`, `?page=deletions` and `?page=deleted`; and My images, `?page=images` (#9, UPL-5).
 */
export const PAGE_NAMES = ['login', 'categories', 'write', 'my-articles', 'review', 'deletions', 'deleted', 'images'] as const;
export type PageName = (typeof PAGE_NAMES)[number];

export type View =
  | { kind: 'home' }
  | { kind: 'page'; page: PageName }
  | { kind: 'article'; id: string }
  | { kind: 'write'; id: string | null };

export const pageHref = (page: PageName): string => `?page=${page}`;
export const articleHref = (id: string): string => `?article=${encodeURIComponent(id)}`;
/** The write page of a new article, or of an existing one. */
export const writeHref = (id: string | null): string => (id ? `?page=write&id=${encodeURIComponent(id)}` : '?page=write');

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
  if (page === 'write') return { kind: 'write', id: params.get('id') || null };
  return page ? { kind: 'page', page } : { kind: 'home' };
}

export function viewHref(view: View): string {
  if (view.kind === 'article') return articleHref(view.id);
  if (view.kind === 'write') return writeHref(view.id);
  if (view.kind === 'page') return pageHref(view.page);
  return '/';
}
