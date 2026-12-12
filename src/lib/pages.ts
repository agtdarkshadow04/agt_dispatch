/** The pages besides the front page (FE-4, no router): `?page=login` is the member sign-in (MEM-8). */
export type PageName = 'login';

export const pageHref = (page: PageName): string => `?page=${page}`;

export function pageFromSearch(search: string): PageName | null {
  return new URLSearchParams(search).get('page') === 'login' ? 'login' : null;
}
