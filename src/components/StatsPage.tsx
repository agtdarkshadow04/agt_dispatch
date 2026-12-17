import { useEffect, useRef, useState } from 'react';
import { emptySearch } from '../lib/articleSearch';
import type { SearchFilters } from '../lib/articleSearch';
import { getArticleStats } from '../lib/articleApi';
import type { ArticleStats } from '../lib/articleApi';
import { formatMonth, monthRange } from '../lib/articles';
import { isAbortError } from '../lib/client';
import { errorText } from '../lib/errors';
import { authorHref, searchHref } from '../lib/pages';
import { formatTranslation } from '../translations';
import type { Translations } from '../translations';
import { NavLink } from './NavLink';

type StatsState = { kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; stats: ArticleStats };

/** One row: a label, where it links (the articles it counts), and the count. */
interface Row { key: string; label: string; count: number; href: string | null; open?: () => void }

interface StatsPageProps {
  readerKey: string;
  translations: Translations;
  locale: string;
  onSearch: (filters: SearchFilters) => void;
  onOpenAuthor: (id: string) => void;
}

/** One table, with a bar beside each count for a quick comparison; the number is the data. */
function StatTable({ id, heading, column, rows, note, t }: { id: string; heading: string; column: string; rows: Row[]; note?: string; t: Translations }) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <section className="stats-section" aria-labelledby={id}>
      <h2 id={id}>{heading}</h2>
      {note && <p className="field-help">{note}</p>}
      {rows.length === 0 ? <p className="empty-note">{t.statsNone}</p> : (
        <table className="stats-table" aria-labelledby={id}>
          <thead>
            <tr><th scope="col">{column}</th><th scope="col">{t.statsArticles}</th></tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <th scope="row">{row.href && row.open ? <NavLink href={row.href} onNavigate={row.open}>{row.label}</NavLink> : row.label}</th>
                <td>
                  <span className="stats-count">{row.count}</span>
                  <span className="stats-bar" aria-hidden="true"><span style={{ width: `${(row.count / max) * 100}%` }} /></span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/**
 * `?page=stats` (#10, plan §6): the articles the reader may read per release month, category, civilization and author,
 * as tables; each row links to the articles it counts (a search, or the author's page).
 */
export function StatsPage({ readerKey, translations: t, locale, onSearch, onOpenAuthor }: StatsPageProps) {
  const [state, setState] = useState<StatsState>({ kind: 'loading' });
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => { headingRef.current?.focus(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: 'loading' });
    getArticleStats(controller.signal)
      .then((stats) => setState({ kind: 'ready', stats }))
      .catch((error: unknown) => { if (!isAbortError(error)) setState({ kind: 'error', error }); });
    return () => controller.abort();
  }, [readerKey]);

  const search = (key: string, label: string, count: number, filters: Partial<SearchFilters>): Row => {
    const all = { ...emptySearch(), ...filters };
    return { key, label, count, href: searchHref(all), open: () => onSearch(all) };
  };
  const topNote = (shown: number, distinct: number) =>
    (distinct > shown ? formatTranslation(t.statsTopNote, { shown, count: distinct }) : undefined);

  return (
    <section className="stats-page" aria-labelledby="stats-heading">
      <section className="intro">
        <h1 id="stats-heading" ref={headingRef} tabIndex={-1}>{t.statsHeading}</h1>
        <p>{t.statsIntro}</p>
        {state.kind === 'ready' && <p className="stats-total">{formatTranslation(t.statsTotal, { count: state.stats.total })}</p>}
      </section>

      <div role="status">
        {state.kind === 'loading' && <p className="loading-note">{t.loadingStats}</p>}
        {state.kind === 'ready' && state.stats.total === 0 && <p className="empty-note">{t.statsEmpty}</p>}
      </div>
      {state.kind === 'error' && <p className="error-note" role="alert">{errorText(state.error, t)}</p>}

      {state.kind === 'ready' && state.stats.total > 0 && (
        <div className="stats-grid">
          <StatTable id="stats-months" heading={t.statsByMonth} column={t.statsMonth} t={t}
            rows={state.stats.months.map((row) => search(row.month, formatMonth(row.month, locale), row.count, monthRange(row.month)))} />
          <StatTable id="stats-categories" heading={t.statsByCategory} column={t.columnCategory} t={t}
            rows={state.stats.categories.map((row) => search(row.id ?? row.name, row.name, row.count, { category: row.id ?? '' }))} />
          <StatTable id="stats-civilizations" heading={t.statsByCivilization} column={t.searchCivilization} t={t}
            note={[topNote(state.stats.civilizations.rows.length, state.stats.civilizations.distinct),
              state.stats.withoutCivilization > 0 ? formatTranslation(t.statsWithoutCivilization, { count: state.stats.withoutCivilization }) : '']
              .filter(Boolean).join(' ') || undefined}
            rows={state.stats.civilizations.rows.map((row) => search(row.id ?? row.name, row.name, row.count, { civilization: row.id ?? '' }))} />
          <StatTable id="stats-authors" heading={t.statsByAuthor} column={t.columnAuthor} t={t}
            note={topNote(state.stats.authors.rows.length, state.stats.authors.distinct)}
            rows={state.stats.authors.rows.map((row, index) => {
              const authorId = row.id;
              return authorId
                ? { key: authorId, label: row.name, count: row.count, href: authorHref(authorId), open: () => onOpenAuthor(authorId) }
                : { key: `former-${index}`, label: row.name, count: row.count, href: null };
            })} />
        </div>
      )}
    </section>
  );
}
