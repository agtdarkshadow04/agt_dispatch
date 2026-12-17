/**
 * Share links (#10, docs/PLAN.md §6): an article's address on `site.publicUrl` (or the page's own origin), and the
 * X, Reddit, Facebook and Bluesky links that open their share forms with the title and address filled in. Plain
 * links built in the browser: the server contacts nothing and no third-party script loads (SEC-13, SEC-14).
 */
import { articleHref } from './pages';

export const SHARE_TARGETS = ['x', 'reddit', 'facebook', 'bluesky'] as const;
export type ShareTarget = (typeof SHARE_TARGETS)[number];

/** An article's absolute address: on `publicUrl` when it is set, else on `origin` (`location.origin`). */
export function articleUrl(id: string, publicUrl: string | null, origin: string): string {
  const base = (publicUrl || origin).replace(/\/+$/, '');
  return `${base}/${articleHref(id)}`;
}

/** The share form of `target` with the article's title and address. */
export function shareUrl(target: ShareTarget, title: string, url: string): string {
  switch (target) {
    case 'x': return `https://x.com/intent/tweet?${new URLSearchParams({ text: title, url })}`;
    case 'reddit': return `https://www.reddit.com/submit?${new URLSearchParams({ url, title })}`;
    case 'facebook': return `https://www.facebook.com/sharer/sharer.php?${new URLSearchParams({ u: url })}`;
    case 'bluesky': return `https://bsky.app/intent/compose?${new URLSearchParams({ text: `${title} ${url}` })}`;
  }
}
