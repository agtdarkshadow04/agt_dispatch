/**
 * Articles as Markdown files (#33): a YAML header in Dispatch's own field names, then the body exactly as stored
 * (SEC-12). One serializer and parser, shared by the browser (single export, import) and the server (the bulk ZIP
 * export). This app's image paths, `/uploads/<id>.<ext>`, are written as absolute links on `site.publicUrl` (or the
 * page's own origin), so they keep working outside Dispatch, and import maps them back.
 */
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { parse, stringify } from 'yaml';
import { articleSummary, isIsoDate } from './articles';
import { parseUploadUrl } from './uploads';

/** The header's keys, in the order they are written. `author` and `published` are written only, never read. */
export const HEADER_KEYS = ['title', 'summary', 'releaseDate', 'location', 'category', 'civilization', 'level', 'cover', 'coverAlt', 'author', 'published'] as const;
export type HeaderKey = (typeof HEADER_KEYS)[number];

/** The keys an import reads; the others it ignores with a notice. */
export const IMPORTED_KEYS = ['title', 'summary', 'releaseDate', 'location', 'category', 'civilization', 'level', 'cover', 'coverAlt'] as const;
export type ImportedKey = (typeof IMPORTED_KEYS)[number];

/** What an export needs of an article: a reader's `Article` and a writer's `ManagedArticle` both have it. */
export interface ExportableArticle {
  id: string;
  title: string;
  summary: string;
  body: string;
  releaseDate: string;
  location: string;
  category: { name: string };
  civilization: { name: string } | null;
  /** The final level, or the suggested one before approval. */
  level: number;
  cover: { url: string; alt: string } | null;
  author: { name: string };
  publishedAt: string | null;
}

/** The base absolute upload links are written on: `site.publicUrl` when it is set, else the page's own origin. */
export const exportBase = (publicUrl: string | null, origin: string): string => (publicUrl || origin).replace(/\/+$/, '');

interface MdNode {
  type: string;
  url?: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: MdNode[];
}

const parser = unified().use(remarkParse).use(remarkGfm);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Rewrites the destinations of the links, images and reference definitions whose URL `map` returns a new value for,
 * where the source writes that URL as it is (between `](` or `]:` and an optional `<`). Code, text and every other
 * URL stay byte for byte as they are.
 */
export function rewriteLinkUrls(body: string, map: (url: string) => string | null): string {
  const edits: { at: number; length: number; text: string }[] = [];
  const visit = (node: MdNode) => {
    if ((node.type === 'link' || node.type === 'image' || node.type === 'definition') && typeof node.url === 'string') {
      const next = map(node.url);
      // A link's destination comes after its label, which may hold an image with the same URL ("click to enlarge"):
      // search from the end of the label, not from the link's start.
      const start = node.type === 'link' && node.children?.length
        ? node.children[node.children.length - 1].position?.end.offset
        : node.position?.start.offset;
      const end = node.position?.end.offset;
      if (next !== null && start !== undefined && end !== undefined) {
        const source = body.slice(start, end);
        const lead = node.type === 'definition' ? '\\]:[ \\t]*\\n?[ \\t]*<?' : '\\]\\([ \\t]*\\n?[ \\t]*<?';
        const match = new RegExp(`${lead}(${escapeRegExp(node.url)})`).exec(source);
        const at = match ? start + match.index + match[0].length - node.url.length : -1;
        // A second edit at the same place would cut into the first one's result.
        if (match && !edits.some((edit) => edit.at === at)) edits.push({ at, length: node.url.length, text: next });
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(parser.parse(body) as MdNode);
  let result = body;
  for (const edit of edits.sort((a, b) => b.at - a.at)) {
    result = `${result.slice(0, edit.at)}${edit.text}${result.slice(edit.at + edit.length)}`;
  }
  return result;
}

/** This app's upload paths as absolute links on `base` (export). */
export const absoluteUploadLinks = (body: string, base: string): string =>
  rewriteLinkUrls(body, (url) => (parseUploadUrl(url) ? `${base}${url}` : null));

/** An absolute link to an upload on `base`, back to its path (import); null for any other URL. */
export function localUploadPath(url: string, base: string): string | null {
  const prefix = `${base.replace(/\/+$/, '')}/uploads/`;
  if (!url.startsWith(prefix)) return null;
  const path = url.slice(prefix.length - '/uploads/'.length);
  return parseUploadUrl(path) ? path : null;
}

/** Absolute links to this site's uploads, back to their paths (import). */
export const localUploadLinks = (body: string, base: string): string => rewriteLinkUrls(body, (url) => localUploadPath(url, base));

/** The Markdown file of an article: the header, a blank line, the body as stored with its upload links made absolute. */
export function articleToMarkdown(article: ExportableArticle, base: string): string {
  const header: Partial<Record<HeaderKey, string | number>> = { title: article.title };
  // A reader's article carries the summary or, without one, the start of the body: leave that one out.
  const summary = article.summary.trim();
  if (summary && summary !== articleSummary('', article.body)) header.summary = summary;
  header.releaseDate = article.releaseDate;
  if (article.location) header.location = article.location;
  header.category = article.category.name;
  if (article.civilization) header.civilization = article.civilization.name;
  header.level = article.level;
  if (article.cover) {
    header.cover = parseUploadUrl(article.cover.url) ? `${base}${article.cover.url}` : article.cover.url;
    header.coverAlt = article.cover.alt;
  }
  header.author = article.author.name;
  if (article.publishedAt) header.published = article.publishedAt;
  const yaml = stringify(header, { lineWidth: 0, defaultStringType: 'PLAIN', defaultKeyType: 'PLAIN' });
  return `---\n${yaml}---\n\n${absoluteUploadLinks(article.body, base)}`;
}

/** The file name of an article: `<releaseDate>-<slug of the title>.md`, or `<releaseDate>-article-<id>.md`. */
export function articleFileName(article: { id: string; title: string; releaseDate: string }): string {
  const slug = article.title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  const date = isIsoDate(article.releaseDate) ? article.releaseDate : 'undated';
  return `${date}-${slug || `article-${article.id.slice(0, 8)}`}.md`;
}

/** File names made unique within one ZIP: a second `x.md` becomes `x-2.md`, ignoring case. */
export function uniqueFileNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const stem = name.replace(/\.md$/, '');
    let candidate = name;
    for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = `${stem}-${n}.md`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** What a Markdown file holds: the header's values Dispatch reads, the body, and what was left out. */
export interface ParsedArticleFile {
  fields: Partial<Record<ImportedKey, string | number>>;
  body: string;
  /** `author`, `published` and keys Dispatch does not know, which import ignores (each with a notice). */
  ignoredKeys: string[];
  /** Header keys whose value has the wrong type (a list, a mapping, `level: high`): left out, with a problem. */
  invalidKeys: ImportedKey[];
  /** `no_header`: the file has no `---` header (all of it is the body); `invalid_header`: its YAML cannot be read. */
  headerProblem: 'no_header' | 'invalid_header' | null;
}

const FENCE = /^---[ \t]*$/;

/** Reads a Markdown file: its header (if it starts with one) and its body, line endings as `\n`. Never throws. */
export function parseArticleMarkdown(text: string): ParsedArticleFile {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const empty: ParsedArticleFile = { fields: {}, body: normalized, ignoredKeys: [], invalidKeys: [], headerProblem: 'no_header' };
  if (!FENCE.test(lines[0] ?? '')) return empty;
  const close = lines.findIndex((line, index) => index > 0 && FENCE.test(line));
  if (close < 0) return empty;
  let body = lines.slice(close + 1).join('\n');
  if (body.startsWith('\n')) body = body.slice(1);
  let header: unknown;
  try {
    header = parse(lines.slice(1, close).join('\n'), { schema: 'core', uniqueKeys: true, prettyErrors: false }) ?? {};
  } catch {
    return { fields: {}, body, ignoredKeys: [], invalidKeys: [], headerProblem: 'invalid_header' };
  }
  if (typeof header !== 'object' || header === null || Array.isArray(header)) {
    return { fields: {}, body, ignoredKeys: [], invalidKeys: [], headerProblem: 'invalid_header' };
  }
  const fields: ParsedArticleFile['fields'] = {};
  const ignoredKeys: string[] = [];
  const invalidKeys: ImportedKey[] = [];
  for (const [key, value] of Object.entries(header)) {
    if (!(IMPORTED_KEYS as readonly string[]).includes(key)) {
      ignoredKeys.push(key);
      continue;
    }
    const name = key as ImportedKey;
    if (value === null || value === undefined) continue;
    if (name === 'level') {
      if (typeof value === 'number' && Number.isInteger(value)) fields.level = value;
      else if (typeof value === 'string' && /^\d+$/.test(value.trim())) fields.level = Number(value.trim());
      else invalidKeys.push(name);
    } else if (typeof value === 'string') {
      fields[name] = value;
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      // A title or location such as `2026` or `yes` read as a number or boolean by YAML: keep it as written.
      fields[name] = String(value);
    } else {
      invalidKeys.push(name);
    }
  }
  return { fields, body, ignoredKeys, invalidKeys, headerProblem: null };
}
