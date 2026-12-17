import { useEffect, useRef, useState } from 'react';
import type { ArticleListItem, ArticlePage } from '../lib/articles';

export type PagedState<P> =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; error: unknown }
  | { kind: 'ready'; first: P; items: ArticleListItem[]; cursor: string | null };

/**
 * A paged list of articles (API-8) for search and author pages (#10): the first page whenever `key` changes (new
 * filters, another reader), then **Show more** from each page's `nextCursor`. A change of `key` aborts every request
 * of the previous list, so a late page never joins the new one. Without `load` (filters the page cannot use) the list
 * is idle: nothing of the previous list stays.
 */
export function usePagedArticles<P extends ArticlePage>(key: string, load: ((cursor: string | null, signal: AbortSignal) => Promise<P>) | null) {
  const [state, setState] = useState<PagedState<P>>({ kind: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const current = useRef<{ controller: AbortController; load: (cursor: string | null, signal: AbortSignal) => Promise<P> } | null>(null);

  useEffect(() => {
    setLoadingMore(false);
    setMoreError(null);
    if (!load) { current.current = null; setState({ kind: 'idle' }); return; }
    const controller = new AbortController();
    current.current = { controller, load };
    setState({ kind: 'loading' });
    load(null, controller.signal).then((first) => {
      if (!controller.signal.aborted) setState({ kind: 'ready', first, items: first.items, cursor: first.nextCursor });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setState({ kind: 'error', error });
    });
    return () => controller.abort();
    // `key` names everything `load` depends on.
  }, [key]);

  async function loadMore() {
    const list = current.current;
    if (!list || state.kind !== 'ready' || !state.cursor) return;
    const { controller } = list;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await list.load(state.cursor, controller.signal);
      if (controller.signal.aborted) return;
      setState((now) => (now.kind === 'ready' ? { ...now, items: [...now.items, ...page.items], cursor: page.nextCursor } : now));
    } catch (error) {
      if (!controller.signal.aborted) setMoreError(error);
    } finally {
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  return { state, loadingMore, moreError, loadMore };
}
