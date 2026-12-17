import { useEffect, useState } from 'react';
import { agtDate, formatReleaseDate } from '../lib/articles';
import { isAbortError } from '../lib/client';
import { getEmbedHeadlines } from '../lib/embed';
import type { EmbedHeadlines, EmbedOptions } from '../lib/embed';
import { articleHref } from '../lib/pages';
import { parseUploadUrl } from '../lib/uploads';
import { safeHttpUrl } from '../lib/validation';
import { formatTranslation, getTranslations } from '../translations';
import type { Locale } from '../translations';

type State = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; headlines: EmbedHeadlines };

/** Links leave the frame: each opens the full page in a new tab, without telling it where it came from (SEC-13). */
function NewTabLink({ href, children, label }: { href: string; children: React.ReactNode; label: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <span className="sr-only"> ({label})</span>
    </a>
  );
}

/**
 * A cover's thumbnail: an upload's path or an absolute http(s) URL only, as the Markdown renderer allows (SEC-13), and
 * its text alternative when it cannot be shown. Kept here so the embed does not load the Markdown renderer.
 */
function Thumbnail({ url, alt, fallbackAlt }: { url: string; alt: string; fallbackAlt: string }) {
  const [failed, setFailed] = useState(false);
  const safe = parseUploadUrl(url) ? url : safeHttpUrl(url);
  if (!safe || failed) return <span className="embed-thumb-fallback">[{alt || fallbackAlt}]</span>;
  return (
    <img className="embed-thumb" src={safe} alt={alt || fallbackAlt} loading="lazy" decoding="async"
      referrerPolicy="no-referrer" onError={() => setFailed(true)} />
  );
}

/**
 * The headline list other sites frame (EMB-1): the newest level-0 articles with their Earth and AGT dates, title,
 * summary and, with `images=1`, the cover's thumbnail. No header, footer, sign-in or settings (plan §8).
 */
export default function EmbedApp({ options, locale }: { options: EmbedOptions; locale: Locale }) {
  const t = getTranslations(locale);
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    getEmbedHeadlines(options, controller.signal)
      .then((headlines) => setState({ status: 'ready', headlines }))
      .catch((error: unknown) => { if (!isAbortError(error)) setState({ status: 'failed' }); });
    return () => controller.abort();
  }, [options]);

  const category = state.status === 'ready' ? state.headlines.category : null;
  const heading = category ? formatTranslation(t.embedCategoryHeading, { category: category.name }) : t.embedHeading;
  const message = state.status === 'loading' ? t.embedLoading
    : state.status === 'failed' ? t.embedFailed
      : state.headlines.items.length === 0 ? t.embedEmpty : '';

  return (
    <main className="embed" aria-busy={state.status === 'loading'}>
      <h1 className="embed-heading">{heading}</h1>
      <p className={message ? 'embed-message' : 'sr-only'} role="status">{message}</p>
      {state.status === 'ready' && state.headlines.items.length > 0 && (
        <ol className="embed-list">
          {state.headlines.items.map((item) => (
            <li key={item.id} className={options.images && item.cover ? 'embed-item has-thumb' : 'embed-item'}>
              {options.images && item.cover && (
                <Thumbnail url={item.cover.url} alt={item.cover.alt} fallbackAlt={t.coverImage} />
              )}
              <div className="embed-text">
                <h2 className="embed-title">
                  <NewTabLink href={`/${articleHref(item.id)}`} label={t.opensInNewTab}>{item.title}</NewTabLink>
                </h2>
                <p className="embed-dates">
                  <time dateTime={item.releaseDate}>{formatReleaseDate(item.releaseDate, locale)}</time>
                  <span aria-hidden="true"> · </span>
                  <span>{formatTranslation(t.agtDateValue, { date: agtDate(item.releaseDate) })}</span>
                </p>
                {item.summary && <p className="embed-summary">{item.summary}</p>}
              </div>
            </li>
          ))}
        </ol>
      )}
      <p className="embed-more">
        <NewTabLink href="/" label={t.opensInNewTab}>{formatTranslation(t.embedMore, { product: t.productName })}</NewTabLink>
      </p>
    </main>
  );
}
