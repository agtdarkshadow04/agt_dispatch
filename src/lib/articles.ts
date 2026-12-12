/**
 * Articles (#7, docs/PLAN.md §4–§6): their statuses, the API shapes the reading pages use, the AGT date and the
 * summary fallback. Shared by the server and the browser; pure, no DOM.
 */
import type { SecurityLevel } from './api';

export const ARTICLE_STATUSES = ['draft', 'submitted', 'changes_requested', 'rejected', 'scheduled', 'published', 'unpublished'] as const;
export type ArticleStatus = (typeof ARTICLE_STATUSES)[number];

/** A category as readers and the article form see it. */
export interface Category { id: string; name: string; position: number; active: boolean }

/** A category as Chief Editors manage it (plan §5.3), with the version every change carries. */
export interface ManagedCategory extends Category { version: number; articles: number }

/** What the front page and the older-articles pages show of a published article (plan §6). */
export interface ArticleListItem {
  id: string;
  title: string;
  /** The summary, or the start of the body without Markdown when there is none (plan §5.1). */
  summary: string;
  releaseDate: string;
  location: string;
  category: { id: string; name: string };
  civilization: { id: string; name: string } | null;
  /** The byline; `authorId` is null once the member is deleted (plan §3). */
  author: { id: string | null; name: string };
  securityLevel: SecurityLevel;
  pinned: boolean;
  /** When an Editor last edited the published article ("Updated"), or null. */
  lastEditedAt: string | null;
}

/** One published article, with its body (`?article=<id>`). */
export interface Article extends ArticleListItem {
  body: string;
  publishedAt: string;
}

/** The front page (plan §6): the pinned article, then the articles released in the last `news.frontPageDays` days. */
export interface FrontPage {
  pinned: ArticleListItem | null;
  articles: ArticleListItem[];
  /** The first release date the table covers (YYYY-MM-DD); older articles are paged from before it. */
  since: string;
  /** Whether any older article exists for the reader. */
  hasOlder: boolean;
}

export interface ArticlePage { items: ArticleListItem[]; nextCursor: string | null }

// ------------------------------------------------------------------ dates

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date written as `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === value;
}

/** The AGT year is the Earth year plus this (plan §5.1, as the HTF Operations Log's stardate). */
export const AGT_YEAR_OFFSET = 1716;

/** The AGT date of a release date: the Earth year + 1716, then the day and the month (2026-07-12 → `3742.12.07`). */
export function agtDate(releaseDate: string): string {
  const match = ISO_DATE.exec(releaseDate);
  if (!match) return '';
  return `${Number(match[1]) + AGT_YEAR_OFFSET}.${match[3]}.${match[2]}`;
}

/** Today's date in UTC as `YYYY-MM-DD`: release dates and the scheduler use UTC days (plan §4). */
export const utcToday = (now = new Date()): string => now.toISOString().slice(0, 10);

/** The UTC date `days` days before `date` (`YYYY-MM-DD`). */
export function daysBefore(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day - days)).toISOString().slice(0, 10);
}

// ------------------------------------------------------------------ summaries

/** Summaries are at most this many characters (plan §5.1). */
export const SUMMARY_MAX = 300;

/**
 * Markdown reduced to its words, for the summary fallback: images and HTML tags go, links keep their text, and
 * emphasis, headings, quotes, list markers, code fences and table pipes are dropped.
 */
export function markdownToText(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*([-*_]\s*){3,}$/gm, ' ')
    .replace(/^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The summary readers see (plan §5.1): the article's own, or else the start of its body without Markdown, cut at a
 * word boundary near `max` characters with an ellipsis.
 */
export function articleSummary(summary: string, body: string, max = SUMMARY_MAX): string {
  if (summary.trim()) return summary.trim();
  const text = markdownToText(body);
  const characters = [...text];
  if (characters.length <= max) return text;
  const cut = characters.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, '')}…`;
}

// ------------------------------------------------------------------ display (I18N-5)

/** A release date (a UTC day) in the reader's language, e.g. "12 Jul 2026". */
export function formatReleaseDate(date: string, locale: string): string {
  if (!isIsoDate(date)) return date;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}

/** The day of a UTC timestamp at the reader's UTC offset, in their language. */
export function formatDay(timestamp: string, locale: string, offsetMinutes: number): string {
  const time = Date.parse(timestamp);
  if (Number.isNaN(time)) return timestamp;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(time + offsetMinutes * 60_000));
}
