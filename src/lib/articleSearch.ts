/**
 * Search (#10, docs/PLAN.md §6): the filters of `?page=search` and of `GET /api/articles/search`, their checks
 * (shared by the server and the search form, FE-6), and the FTS5 query the words become.
 */
import { isIsoDate } from './articles';
import { fieldError } from './errors';
import type { FieldError } from './errors';
import { isUuidV4 } from './validation';

/** The search filters as the address bar and the API carry them; '' is "not set". */
export interface SearchFilters {
  /** Words over the title, summary, body and location. */
  q: string;
  /** Release dates from and to, inclusive, YYYY-MM-DD. */
  from: string;
  to: string;
  /** A category or civilization ID. */
  category: string;
  civilization: string;
}

export const SEARCH_FILTER_KEYS = ['q', 'from', 'to', 'category', 'civilization'] as const satisfies readonly (keyof SearchFilters)[];

/** The longest `q`, and how many of its words the query uses. */
export const SEARCH_LIMITS = { q: 200, words: 20 } as const;

export const emptySearch = (): SearchFilters => ({ q: '', from: '', to: '', category: '', civilization: '' });

/** Whether any filter is set. */
export const hasSearchFilters = (filters: SearchFilters): boolean => SEARCH_FILTER_KEYS.some((key) => filters[key].trim() !== '');

/** The filters' problems, field by field: none means the search can run. */
export function searchFilterErrors(filters: SearchFilters): FieldError[] {
  const errors: FieldError[] = [];
  if (filters.q.length > SEARCH_LIMITS.q) errors.push(fieldError('q', 'too_long', 'The search words', { max: SEARCH_LIMITS.q }));
  const from = filters.from.trim();
  const to = filters.to.trim();
  if (from && !isIsoDate(from)) errors.push(fieldError('from', 'invalid_format', 'The first date'));
  if (to && !isIsoDate(to)) errors.push(fieldError('to', 'invalid_format', 'The last date'));
  else if (from && to && isIsoDate(from) && to < from) errors.push(fieldError('to', 'out_of_range', 'The last date'));
  for (const key of ['category', 'civilization'] as const) {
    const value = filters[key].trim();
    if (value && !isUuidV4(value.toLowerCase())) errors.push(fieldError(key, 'invalid_format', key === 'category' ? 'The category' : 'The civilization'));
  }
  return errors;
}

/**
 * The FTS5 query of the search words: each word quoted as a prefix (`"word"*`), all of them required, so FTS5's own
 * syntax (operators, columns, parentheses) never reaches the index. Null when the text has no word.
 */
export function ftsQuery(q: string): string | null {
  const words = q.normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, SEARCH_LIMITS.words);
  return words.length > 0 ? words.map((word) => `"${word}"*`).join(' ') : null;
}
