/**
 * The embed's options and its one API read (#12, plan §8, spec §10.11 EMB-1), shared by the embed page and the
 * server. The options come from the `/embed` address: an invalid value falls back to its default rather than breaking
 * the page, and the read it makes is a public one that never reads a cookie.
 */
import { apiRequest } from './client';
import { isUuidV4 } from './validation';
import type { Locale } from '../translations';
import { LOCALES } from '../translations';

export const EMBED_DEFAULT_COUNT = 5;
export const EMBED_MAX_COUNT = 20;
export const EMBED_THEMES = ['dark', 'transparent'] as const;
export type EmbedTheme = (typeof EMBED_THEMES)[number];

export interface EmbedOptions {
  /** How many headlines, 1–20 (default 5). */
  count: number;
  /** A category ID, or null for every category. */
  category: string | null;
  /** Whether each headline shows its cover image's thumbnail (`images=1`). */
  images: boolean;
  theme: EmbedTheme;
  /** A locale (I18N-1), or null for the browser's language. */
  lang: Locale | null;
}

/** Reads the options from a query string; each invalid or missing value is its default (EMB-1). */
export function embedOptions(search: string): EmbedOptions {
  const query = new URLSearchParams(search);
  const count = query.get('count') ?? '';
  const category = (query.get('category') ?? '').trim().toLowerCase();
  const theme = query.get('theme') ?? '';
  const lang = query.get('lang') ?? '';
  return {
    count: /^\d{1,2}$/.test(count) && Number(count) >= 1 && Number(count) <= EMBED_MAX_COUNT ? Number(count) : EMBED_DEFAULT_COUNT,
    category: isUuidV4(category) ? category : null,
    images: query.get('images') === '1',
    theme: (EMBED_THEMES as readonly string[]).includes(theme) ? theme as EmbedTheme : 'dark',
    lang: LOCALES.some((locale) => locale.value === lang) ? lang as Locale : null,
  };
}

/** One headline: what a visitor may read of a level-0 article, and no more (API-3). */
export interface EmbedHeadline {
  id: string;
  title: string;
  summary: string;
  releaseDate: string;
  category: { id: string; name: string };
  /** An upload's path or an `https:` URL, with its text alternative; null without a cover. */
  cover: { url: string; alt: string } | null;
}

export interface EmbedHeadlines {
  items: EmbedHeadline[];
  /** The category the list is narrowed to, or null for every category (also for an unknown one). */
  category: { id: string; name: string } | null;
}

export function getEmbedHeadlines(options: Pick<EmbedOptions, 'count' | 'category'>, signal?: AbortSignal): Promise<EmbedHeadlines> {
  const query = new URLSearchParams({ count: String(options.count) });
  if (options.category) query.set('category', options.category);
  // No cookie goes with it: the embed never reads as a signed-in member, wherever it is framed (EMB-1).
  return apiRequest<EmbedHeadlines>(`/api/embed/headlines?${query}`, { signal, credentials: 'omit' });
}

/**
 * The embed's language: `lang` when it is a locale, otherwise the first of the browser's languages whose primary
 * subtag is one (`pt-BR` → `pt`, `zh-Hans-CN` → `zh`), otherwise English. The embed keeps no settings of its own.
 */
export function embedLocale(lang: Locale | null, languages: readonly string[]): Locale {
  if (lang) return lang;
  for (const language of languages) {
    const primary = language.split('-')[0].toLowerCase();
    const locale = LOCALES.find((entry) => entry.value === primary);
    if (locale) return locale.value;
  }
  return 'en';
}

// ------------------------------------------------------------------ the embed code builder (#36)

/** The query string of `options`, only the values that differ from the defaults besides `count`; `embedOptions()` reads it back. */
export function embedQuery(options: EmbedOptions): string {
  const query = new URLSearchParams({ count: String(options.count) });
  if (options.category) query.set('category', options.category);
  if (options.images) query.set('images', '1');
  if (options.theme !== 'dark') query.set('theme', options.theme);
  if (options.lang) query.set('lang', options.lang);
  return query.toString();
}

/** The embed's absolute address with `options`: on `publicUrl` when it is set, else on `origin` (`location.origin`). */
export function embedUrl(options: EmbedOptions, publicUrl: string | null, origin: string): string {
  return `${(publicUrl || origin).replace(/\/+$/, '')}/embed?${embedQuery(options)}`;
}

/**
 * A frame height that shows `count` headlines without a scroll bar at about 600 pixels wide: the heading and the
 * closing link, and two lines of summary per headline (a little more with thumbnails). Sites can change it.
 */
export function embedHeight(options: Pick<EmbedOptions, 'count' | 'images'>): number {
  return 90 + options.count * (options.images ? 120 : 110);
}

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The `<iframe>` a site pastes: the address, a title for screen readers, the full width and `height` pixels. */
export function embedCode(url: string, title: string, height: number): string {
  return `<iframe src="${escapeAttribute(url)}" title="${escapeAttribute(title)}" width="100%" height="${height}"></iframe>`;
}

/** One entry of where the code works: a site, a site and its subdomains, or only the subdomains of a site. */
export interface EmbedSite { host: string; kind: 'site' | 'siteAndSubdomains' | 'subdomains' }

/**
 * Where the code works, from `embed.allowedOrigins` (`embedOrigins` of the public settings): `'any'` for `*`, else one
 * entry per site in the list's order, with `https://` left out and `https://host` beside `https://*.host` as one entry.
 * An empty list means nowhere; the footer link is hidden then.
 */
export function embedSites(origins: readonly string[]): 'any' | EmbedSite[] {
  if (origins.includes('*')) return 'any';
  const sites: EmbedSite[] = [];
  const shown = (origin: string) => origin.replace(/^https:\/\//, '');
  for (const origin of origins) {
    if (origin.startsWith('https://*.') || origin.startsWith('http://*.')) {
      const site = origin.replace('*.', '');
      if (origins.includes(site)) continue;
      sites.push({ host: shown(site), kind: 'subdomains' });
    } else {
      const wildcard = origin.replace('://', '://*.');
      sites.push({ host: shown(origin), kind: origins.includes(wildcard) ? 'siteAndSubdomains' : 'site' });
    }
  }
  return sites;
}
