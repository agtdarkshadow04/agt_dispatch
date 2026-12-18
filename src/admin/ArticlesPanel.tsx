import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ManagedArticle } from '../lib/articles';
import type { AdminArticleFilter, AdminArticlePage } from '../lib/writingApi';
import { adminSource, listAdminArticles } from '../lib/writingApi';
import type { Translations } from '../translations';
import { formatTranslation } from '../translations';
import { ExportArticles, ManagedArticles } from '../components/ArticleLists';
import { apiRequest } from '../lib/client';
import { useAdmin } from './context';

type Counts = AdminArticlePage['counts'];

const STATUSES = ['submitted', 'changes_requested', 'rejected', 'scheduled', 'published', 'unpublished'] as const;

/** Whether an article still belongs under a filter after a change (the member lists' rule for the three lists). */
function stays(filter: AdminArticleFilter, article: ManagedArticle): boolean {
  if (filter === 'queue') return article.deletedAt === null && (article.status === 'submitted' || article.revision?.status === 'submitted');
  if (filter === 'deletions') return article.deletedAt === null && article.deletionRequest?.status === 'open';
  if (filter === 'deleted') return article.deletedAt !== null;
  if (filter === '') return article.deletedAt === null;
  return article.deletedAt === null && article.status === filter;
}

/**
 * The Articles tab (#8, plan §3, §12): every article but drafts, at every level, filtered by status or by one of the
 * Editors' and Chief Editors' lists. The Admin approves, sends back, rejects, schedules, publishes, unpublishes,
 * pins, deletes, restores and decides deletion requests, but never edits content or decides proposed edits. It
 * exports every article but drafts as Markdown (#33).
 */
export function ArticlesPanel() {
  const { t, pt, locale, timeZoneOffset } = useAdmin();
  const [filter, setFilter] = useState<AdminArticleFilter>('');
  const [counts, setCounts] = useState<Counts | null>(null);
  const source = useMemo(() => adminSource(filter), [filter]);
  // `site.publicUrl`, for the image links of Download as Markdown (#33); until it answers, the page's own origin.
  const [publicUrl, setPublicUrl] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    apiRequest<{ publicUrl: string | null }>('/api/settings/public', { signal: controller.signal })
      .then((settings) => setPublicUrl(settings.publicUrl)).catch(() => undefined);
    return () => controller.abort();
  }, []);

  // Every page of the list brings the counts; after an action, which reloads no page, one short request refreshes them.
  const refreshCounts = useCallback(async () => {
    try {
      setCounts((await listAdminArticles('', null, undefined, 1)).counts);
    } catch {
      // The list shows its own errors; the counts keep their last values.
    }
  }, []);

  const statuses = counts?.statuses ?? {};
  const all = STATUSES.reduce((sum, status) => sum + (statuses[status] ?? 0), 0);
  const option = (label: string, count: number | undefined) => (counts ? formatTranslation(t.articleFilterCount, { label, count: count ?? 0 }) : label);
  const options: { value: AdminArticleFilter; label: string }[] = [
    { value: '', label: option(t.articleFilterAll, all) },
    { value: 'queue', label: option(pt.reviewQueue, counts?.review) },
    { value: 'deletions', label: option(pt.deletionRequests, counts?.deletionRequests) },
    ...STATUSES.map((status) => ({ value: status, label: option(pt[`status.${status}` as keyof Translations], statuses[status]) })),
    { value: 'deleted', label: option(pt.statusDeleted, statuses.deleted) },
  ];

  return (
    <div className="admin-stack">
      <section className="admin-panel" aria-labelledby="articles-title">
        <h2 id="articles-title">{t.tabArticles}</h2>
        <p>{t.articlesIntro}</p>
        <div className="admin-toolbar">
          <label className="field">
            <span>{t.articleFilter}</span>
            <select value={filter} onChange={(event) => setFilter(event.target.value as AdminArticleFilter)}>
              {options.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
        </div>
        <ExportArticles path="/api/admin/articles/export" fallbackName="dispatch-all-articles.zip" help={t.exportArticlesHelp} translations={pt} />
        <ManagedArticles key={filter} view="admin" source={source} stays={(article) => stays(filter, article)} maxLevel={5}
          translations={pt} locale={locale} offsetMinutes={timeZoneOffset} onChanged={() => void refreshCounts()}
          onLoaded={(page) => setCounts((page as AdminArticlePage).counts)}
          empty={t.noAdminArticles} cardHeadingLevel={3} publicUrl={publicUrl} />
      </section>
    </div>
  );
}
