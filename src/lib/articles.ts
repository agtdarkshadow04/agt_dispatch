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

/** An article's cover image (plan §5.1): an upload's path or an `https:` URL, with its required alt text (A11Y-3). */
export interface ArticleCover { url: string; alt: string }

/** One published article, with its body (`?article=<id>`). */
export interface Article extends ArticleListItem {
  body: string;
  publishedAt: string;
  cover: ArticleCover | null;
}

/** The front page (plan §6): the pinned article, then the articles released in the last `news.frontPageDays` days. */
export interface FrontPage {
  pinned: ArticleListItem | null;
  articles: ArticleListItem[];
  /** The first release date the table covers (YYYY-MM-DD). */
  since: string;
  /** Where Older articles starts, or null when the reader has nothing older (API-8). */
  olderCursor: string | null;
}

export interface ArticlePage { items: ArticleListItem[]; nextCursor: string | null }

// ------------------------------------------------------------------ writing and review (#8, plan §3, §4)

/** One step of an article's history (plan §4): who did what, with the note the author sees. */
export interface ArticleEvent {
  id: string;
  actorType: 'member' | 'admin' | 'system';
  actorName: string;
  action: string;
  note: string;
  /** e.g. `{ from: 1, to: 3 }` for a level change, or `{ changed: ['title'] }` for an edit. */
  details: Record<string, unknown>;
  createdAt: string;
}

/** The fields a Reporter's proposed edit of their published article changes (plan §4). */
export interface RevisionContent { title: string; summary: string; body: string; location: string }

export const REVISION_FIELDS = ['title', 'summary', 'body', 'location'] as const;

/** A published article's open revision, as its author and Editors see it. */
export interface ArticleRevision {
  id: string;
  status: 'submitted' | 'changes_requested';
  /** Sent back with every change of the revision; a stale one answers 409 conflict. */
  version: number;
  authorName: string;
  content: RevisionContent;
  createdAt: string;
  updatedAt: string;
}

/** The latest deletion request of an article (plan §4): open, or decided so its author sees the outcome. */
export interface DeletionRequest {
  id: string;
  status: 'open' | 'accepted' | 'declined';
  reason: string;
  requestedByName: string;
  decidedByName: string | null;
  decidedAt: string | null;
  createdAt: string;
}

/** An article as the writing and review pages see it, in any status, with what the viewer may do with it. */
export interface ManagedArticle {
  id: string;
  status: ArticleStatus;
  title: string;
  summary: string;
  body: string;
  releaseDate: string;
  location: string;
  category: { id: string; name: string };
  civilization: { id: string; name: string } | null;
  author: { id: string | null; name: string };
  /** The cover image as the writer set it: an upload (#9) or an `https:` URL, never both; `coverAlt` is its alt text. */
  coverUploadId: string | null;
  coverUrl: string;
  coverAlt: string;
  /** The cover to show, or null: the upload's path, or the URL. Null when the upload was deleted (UPL-4). */
  cover: ArticleCover | null;
  suggestedLevel: number;
  /** Set at approval; null before. */
  securityLevel: number | null;
  pinned: boolean;
  /** **Announce on Discord** (plan §7): ticked at approval, level 0 only; sent from #11. */
  announce: boolean;
  submittedAt: string | null;
  publishedAt: string | null;
  lastEditedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Sent back with every change; a stale one answers 409 conflict. */
  version: number;
  events: ArticleEvent[];
  revision: ArticleRevision | null;
  deletionRequest: DeletionRequest | null;
  actions: string[];
}

export interface ManagedArticlePage {
  items: ManagedArticle[];
  nextCursor: string | null;
  /** All articles only (#42): the list's articles per status, whatever the filter. */
  statuses?: Record<string, number>;
  /** The article list only (#55): how many articles match in all. */
  total?: number;
}

/** The header's counts (plan §4): only what the member may handle. Null where their role has no such queue. */
export interface ArticleCounts {
  /** The member's own articles sent back to them. */
  changesRequested: number;
  /** Submitted articles and proposed edits waiting for review (Editors). */
  review: number | null;
  /** Open deletion requests (Chief Editors and the Admin). */
  deletionRequests: number | null;
}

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

/** A release month (YYYY-MM) in the reader's language, e.g. "March 3001" (the statistics, #10). */
export function formatMonth(month: string, locale: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return month;
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
}

/** The first and last day of a release month (YYYY-MM), for a search over it. */
export function monthRange(month: string): { from: string; to: string } {
  const [year, number] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/** The day of a UTC timestamp at the reader's UTC offset, in their language. */
export function formatDay(timestamp: string, locale: string, offsetMinutes: number): string {
  const time = Date.parse(timestamp);
  if (Number.isNaN(time)) return timestamp;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(time + offsetMinutes * 60_000));
}

/** A UTC timestamp at the reader's UTC offset, with its day and time, in their language (the writing pages' history). */
export function formatTimestamp(timestamp: string, locale: string, offsetMinutes: number): string {
  const time = Date.parse(timestamp);
  if (Number.isNaN(time)) return timestamp;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(time + offsetMinutes * 60_000));
}
