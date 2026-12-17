import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { SEARCH_LIMITS, emptySearch, hasSearchFilters, searchFilterErrors } from '../lib/articleSearch';
import type { SearchFilters } from '../lib/articleSearch';
import { getArticleStats, searchArticles } from '../lib/articleApi';
import type { StatRow } from '../lib/articleApi';
import { isAbortError } from '../lib/client';
import { errorText, fieldErrorText } from '../lib/errors';
import { formatTranslation } from '../translations';
import { ArticleTable } from './FrontPage';
import type { ArticleListProps } from './FrontPage';
import { FormField } from './FormField';
import { TextField } from './TextField';
import { usePagedArticles } from './usePagedArticles';

interface SearchPageProps extends ArticleListProps {
  /** The filters of the address bar (FE-4), as they are: checked here before the search runs (FE-6). */
  filters: SearchFilters;
  /** Changes whenever the reader's level may have changed: the results load again. */
  readerKey: string;
  /** Applies a search: the address changes and the results load. */
  onSearch: (filters: SearchFilters) => void;
}

/**
 * `?page=search` (#10, plan §6): words, a range of release dates, a category and a civilization, newest first, paged
 * (API-8). The category and civilization choices are those of the articles the reader may read (the statistics).
 */
export function SearchPage({ filters, readerKey, onSearch, ...list }: SearchPageProps) {
  const { translations: t } = list;
  const [draft, setDraft] = useState<SearchFilters>(filters);
  const [options, setOptions] = useState<{ categories: StatRow[]; civilizations: StatRow[] } | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const labels: Record<keyof SearchFilters, string> = {
    q: t.searchWords, from: t.searchFrom, to: t.searchTo, category: t.columnCategory, civilization: t.searchCivilization,
  };
  const urlErrors = searchFilterErrors(filters);
  const [errors, setErrors] = useState(urlErrors);
  const key = `${readerKey}|${JSON.stringify(filters)}`;

  // A search from the address bar (Back, Forward, a shared link) replaces what was typed.
  useEffect(() => { setDraft(filters); setErrors(searchFilterErrors(filters)); }, [JSON.stringify(filters)]);
  useEffect(() => { headingRef.current?.focus(); }, []);

  useEffect(() => {
    const controller = new AbortController();
    setOptions(null);
    getArticleStats(controller.signal).then((stats) => setOptions({
      categories: stats.categories.filter((row) => row.id !== null),
      civilizations: stats.civilizations.rows.filter((row) => row.id !== null).sort((a, b) => a.name.localeCompare(b.name)),
    })).catch((error: unknown) => {
      // The form works without the choices: words and dates still search.
      if (!isAbortError(error)) console.error('Unable to load the search choices', error);
    });
    return () => controller.abort();
  }, [readerKey]);

  const { state, loadingMore, moreError, loadMore } = usePagedArticles(
    key, urlErrors.length === 0 ? (cursor, signal) => searchArticles(filters, cursor, signal) : null,
  );

  const set = (field: keyof SearchFilters, value: string) => setDraft((now) => ({ ...now, [field]: value }));
  const errorOf = (field: keyof SearchFilters) => {
    const error = errors.find((each) => each.field === field);
    return error ? fieldErrorText(error, labels[field], t) : undefined;
  };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const found = searchFilterErrors(draft);
    setErrors(found);
    if (found.length === 0) onSearch(draft);
  }

  /** A choice for a filter, with the current value kept when the reader's articles no longer have it. */
  const choice = (field: 'category' | 'civilization', rows: StatRow[] | undefined) => {
    const value = draft[field];
    const known = rows?.some((row) => row.id === value) ?? false;
    return (
      <FormField label={labels[field]} error={errorOf(field)}>
        {(control) => (
          <select {...control} value={value} onChange={(change) => set(field, change.target.value)}>
            <option value="">{t.searchAny}</option>
            {value && !known && <option value={value}>{t.searchCurrentChoice}</option>}
            {rows?.map((row) => <option key={row.id} value={row.id!}>{row.name}</option>)}
          </select>
        )}
      </FormField>
    );
  };

  return (
    <section className="search-page" aria-labelledby="search-heading">
      <section className="intro">
        <h1 id="search-heading" ref={headingRef} tabIndex={-1}>{t.searchHeading}</h1>
        <p>{t.searchIntro}</p>
      </section>

      <form className="article-search" role="search" aria-label={t.searchHeading} onSubmit={submit} noValidate>
        <TextField label={labels.q} type="search" value={draft.q} maxLength={SEARCH_LIMITS.q} error={errorOf('q')} help={t.searchWordsHelp}
          onChange={(change) => set('q', change.target.value)} />
        <div className="article-search-grid">
          <TextField label={labels.from} type="date" value={draft.from} error={errorOf('from')} onChange={(change) => set('from', change.target.value)} />
          <TextField label={labels.to} type="date" value={draft.to} error={errorOf('to')} onChange={(change) => set('to', change.target.value)} />
          {choice('category', options?.categories)}
          {choice('civilization', options?.civilizations)}
        </div>
        <div className="form-actions">
          <button className="button button-primary" type="submit">{t.searchButton}</button>
          {hasSearchFilters(filters) && (
            <button className="button button-secondary" type="button" onClick={() => onSearch(emptySearch())}>{t.clearSearch}</button>
          )}
        </div>
      </form>

      <section className="article-section" aria-labelledby="results-heading">
        <h2 id="results-heading">{t.searchResults}</h2>
        <div role="status">
          {urlErrors.length === 0 && state.kind === 'loading' && <p className="loading-note">{t.loadingArticles}</p>}
          {state.kind === 'ready' && (
            <p className={state.first.total === 0 ? 'empty-note' : 'result-count'}>
              {state.first.total === 0 ? t.searchNoResults : formatTranslation(t.searchCount, { count: state.first.total })}
            </p>
          )}
        </div>
        {urlErrors.length > 0 && <p className="error-note" role="alert">{t.searchFixFilters}</p>}
        {state.kind === 'error' && <p className="error-note" role="alert">{errorText(state.error, t)}</p>}
        {state.kind === 'ready' && state.items.length > 0 && <ArticleTable {...list} articles={state.items} labelledBy="results-heading" />}
        <div role="status">{loadingMore && <p className="loading-note">{t.loadingArticles}</p>}</div>
        {moreError !== null && <p className="error-note" role="alert">{errorText(moreError, t)}</p>}
        {state.kind === 'ready' && state.cursor && (
          <button className="button button-secondary" type="button" onClick={() => void loadMore()} disabled={loadingMore}>{t.showMoreArticles}</button>
        )}
      </section>
    </section>
  );
}
