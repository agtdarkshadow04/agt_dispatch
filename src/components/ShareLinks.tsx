import { useState } from 'react';
import type { ArticleListItem } from '../lib/articles';
import { SHARE_TARGETS, articleUrl, shareUrl } from '../lib/share';
import type { ShareTarget } from '../lib/share';
import { formatTranslation } from '../translations';
import type { Translations } from '../translations';
import { ExternalLinkIcon, ShareIcon } from './Icons';

const TARGET_NAMES: Record<ShareTarget, 'shareX' | 'shareReddit' | 'shareFacebook' | 'shareBluesky'> = {
  x: 'shareX', reddit: 'shareReddit', facebook: 'shareFacebook', bluesky: 'shareBluesky',
};

interface ShareLinksProps {
  article: Pick<ArticleListItem, 'id' | 'title' | 'securityLevel'>;
  translations: Translations;
  /** `site.publicUrl`; the page's own origin without it. */
  publicUrl: string | null;
}

/**
 * Share links (#10, plan §6): X, Reddit, Facebook and Bluesky for a level-0 article, as plain links built in the browser
 * (the server contacts nothing, no third-party script loads, SEC-13, SEC-14), and **Copy link**, the only one a
 * restricted article offers.
 */
export function ShareLinks({ article, translations: t, publicUrl }: ShareLinksProps) {
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const url = articleUrl(article.id, publicUrl, window.location.origin);

  async function copy() {
    setMessage(null);
    try {
      await navigator.clipboard.writeText(url);
      setMessage({ text: t.linkCopied, error: false });
    } catch {
      setMessage({ text: formatTranslation(t.linkCopyFailed, { url }), error: true });
    }
  }

  return (
    <section className="share-links" aria-labelledby="share-heading">
      <h2 id="share-heading"><ShareIcon /> {t.shareHeading}</h2>
      {article.securityLevel > 0 && <p className="field-help">{t.shareRestricted}</p>}
      <ul>
        {article.securityLevel === 0 && SHARE_TARGETS.map((target) => (
          <li key={target}>
            <a className="button button-secondary" href={shareUrl(target, article.title, url)} target="_blank" rel="noopener noreferrer"
              title={formatTranslation(t.shareOn, { site: t[TARGET_NAMES[target]] })}>
              {t[TARGET_NAMES[target]]}
              <ExternalLinkIcon />
              <span className="sr-only">{` (${t.opensInNewTab})`}</span>
            </a>
          </li>
        ))}
        <li>
          <button className="button button-secondary" type="button" onClick={() => void copy()}>{t.copyLink}</button>
        </li>
      </ul>
      <div role="status">{message && !message.error && <p className="success-note">{message.text}</p>}</div>
      {message?.error && <p className="error-note" role="alert">{message.text}</p>}
    </section>
  );
}
