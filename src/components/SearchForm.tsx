import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { SEARCH_LIMITS, emptySearch, hasSearchFilters, searchFilterErrors } from '../lib/articleSearch';
import type { SearchFilters } from '../lib/articleSearch';
import { getSearchChoices } from '../lib/articleApi';
import type { SearchChoices } from '../lib/articleApi';
import { isAbortError } from '../lib/client';
import { fieldErrorText } from '../lib/errors';
import type { Translations } from '../translations';
import { FormField } from './FormField';
import { TextField } from './TextField';

interface SearchFormProps {
  id: string;
  translations: Translations;
  /** The filters of the address bar (FE-4), as they are: checked here before a search runs (FE-6). */
  filters: SearchFilters;
  /** Changes whenever the reader's level may have changed: the choices load again. */
  readerKey: string;
  /** Applies a search: the address changes and the results load. */
  onSearch: (filters: SearchFilters) => void;
}

/**
 * The article list's search fields (#10, #55, plan §6, §15.3): words, a range of release dates, a category and a
 * civilization. The category and civilization choices are all those of the articles the reader may read.
 */
export function SearchForm({ id, translations: t, filters, readerKey, onSearch }: SearchFormProps) {
  const [draft, setDraft] = useState<SearchFilters>(filters);
  const [options, setOptions] = useState<SearchChoices | null>(null);
  const labels: Record<keyof SearchFilters, string> = {
    q: t.searchWords, from: t.searchFrom, to: t.searchTo, category: t.columnCategory, civilization: t.searchCivilization,
  };
  const [errors, setErrors] = useState(() => searchFilterErrors(filters));

  // A search from the address bar (Back, Forward, a shared link) replaces what was typed.
  useEffect(() => { setDraft(filters); setErrors(searchFilterErrors(filters)); }, [JSON.stringify(filters)]);

  useEffect(() => {
    const controller = new AbortController();
    setOptions(null);
    getSearchChoices(controller.signal).then(setOptions).catch((error: unknown) => {
      // The form works without the choices: words and dates still search.
      if (!isAbortError(error)) console.error('Unable to load the search choices', error);
    });
    return () => controller.abort();
  }, [readerKey]);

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
  const choice = (field: 'category' | 'civilization', rows: SearchChoices['categories'] | undefined) => {
    const value = draft[field];
    const known = rows?.some((row) => row.id === value) ?? false;
    return (
      <FormField label={labels[field]} error={errorOf(field)}>
        {(control) => (
          <select {...control} value={value} onChange={(change) => set(field, change.target.value)}>
            <option value="">{t.searchAny}</option>
            {value && !known && <option value={value}>{t.searchCurrentChoice}</option>}
            {rows?.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        )}
      </FormField>
    );
  };

  return (
    <form id={id} className="article-search" role="search" aria-label={t.searchHeading} onSubmit={submit} noValidate>
      <p className="field-help">{t.searchIntro}</p>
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
  );
}
