/**
 * The Atom feed of the most recently published level-0 articles (#10, docs/PLAN.md §6, RFC 4287): newest first, every
 * link absolute on `site.publicUrl`. Ported from the HTF Operations Log's feed. Readers and bots poll it; the server sends nothing
 * anywhere (SEC-14).
 */
import type { FeedArticle } from './repository';

/** How many entries the feed carries: the most recently published articles. */
export const ATOM_ENTRIES = 50;

/** Text as XML character data: the five special characters escaped, and characters XML 1.0 forbids dropped. */
export function xmlText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** When an entry last changed: its last edit or its (latest) publication, whichever is later. */
const updatedOf = (article: FeedArticle) => (article.updatedAt > article.publishedAt ? article.updatedAt : article.publishedAt);

/** The feed's XML. `publicUrl` has no trailing slash (`site.publicUrl` as `loadConfig()` resolves it). */
export function atomFeed(options: { title: string; publicUrl: string; articles: FeedArticle[]; now: string }): string {
  const { title, publicUrl, articles } = options;
  const home = `${publicUrl}/`;
  const updated = articles.reduce((latest, article) => {
    const value = updatedOf(article);
    return value > latest ? value : latest;
  }, articles.length > 0 ? '' : options.now);
  const entries = articles.map((article) => [
    '  <entry>',
    `    <id>urn:uuid:${article.id}</id>`,
    `    <title type="text">${xmlText(article.title)}</title>`,
    `    <link rel="alternate" type="text/html" href="${xmlText(`${publicUrl}/?article=${article.id}`)}"/>`,
    `    <published>${xmlText(article.publishedAt)}</published>`,
    `    <updated>${xmlText(updatedOf(article))}</updated>`,
    `    <author><name>${xmlText(article.author.name)}</name></author>`,
    `    <category term="${xmlText(article.category.name)}"/>`,
    ...(article.civilization ? [`    <category term="${xmlText(article.civilization.name)}"/>`] : []),
    `    <summary type="text">${xmlText(article.summary)}</summary>`,
    `    <content type="text">${xmlText(article.body)}</content>`,
    '  </entry>',
  ].join('\n'));
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">',
    `  <id>${xmlText(home)}</id>`,
    `  <title type="text">${xmlText(title)}</title>`,
    `  <updated>${xmlText(updated)}</updated>`,
    `  <link rel="alternate" type="text/html" href="${xmlText(home)}"/>`,
    `  <link rel="self" type="application/atom+xml" href="${xmlText(`${publicUrl}/api/articles.atom`)}"/>`,
    '  <generator>AGT Dispatch</generator>',
    ...entries,
    '</feed>',
    '',
  ].join('\n');
}
