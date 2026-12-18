/**
 * Markdown import (#33): what each picked `.md` file becomes. The browser reads and parses the files (the server never
 * receives one); each importable file becomes a new draft of the importer through the ordinary create route and its
 * checks. Categories and civilizations are matched by name, the level is capped at the importer's own, this site's
 * absolute upload links go back to `/uploads/…`, and everything left out or changed is listed.
 */
import { localUploadPath, localUploadLinks, parseArticleMarkdown } from './articleMarkdown';
import { isIsoDate } from './articles';
import type { FieldError } from './errors';
import { parseUploadUrl } from './uploads';
import { safeHttpUrl, validateArticleInput } from './validation';
import type { ArticleFields } from './writingApi';

/** The most files one import takes, and the largest file it reads. */
export const IMPORT_LIMITS = { files: 200, bytes: 1024 * 1024 } as const;

/** What the preview says about a file: a note's code (a string `import.<code>` in every locale) and its values. */
export type ImportNoteCode =
  | 'notMarkdown' | 'tooLarge' | 'notText' | 'tooMany'
  | 'noHeader' | 'invalidHeader' | 'invalidValue' | 'ignoredKeys'
  | 'categoryUnknown' | 'categoryMissing' | 'civilizationUnknown' | 'levelCapped' | 'dateMissing' | 'coverDropped';

export interface ImportNote { code: ImportNoteCode; params?: Record<string, string | number> }

/** One picked file and what it will become: the fields to send, or null when it cannot be imported. */
export interface ImportPlan {
  name: string;
  fields: ArticleFields | null;
  /** Why it cannot be imported, or what was left out. */
  problems: ImportNote[];
  /** What was changed or ignored on the way. */
  notices: ImportNote[];
  /** The browser's check of the fields (FE-6), with the server's rules. */
  fieldErrors: FieldError[];
}

export interface ImportContext {
  /** The active categories and the selected civilizations, as the article form offers them. */
  categories: { id: string; name: string }[];
  civilizations: { id: string; name: string }[];
  /** The category of files without a matching one. */
  fallbackCategory: { id: string; name: string };
  /** The importer's security level: no suggested level above it. */
  maxLevel: number;
  /** The addresses this site's absolute upload links may start with (`site.publicUrl` and the page's origin). */
  bases: string[];
  /** Today (UTC), the release date of files without a valid one. */
  today: string;
}

/** A file's text, or the reason it cannot be read: too large, or not UTF-8 text. */
export function readImportBytes(bytes: Uint8Array): { text: string } | { problem: ImportNote } {
  if (bytes.byteLength > IMPORT_LIMITS.bytes) return { problem: { code: 'tooLarge', params: { max: '1 MiB' } } };
  if (bytes.includes(0)) return { problem: { code: 'notText' } };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { problem: { code: 'notText' } };
  }
}

export const isMarkdownName = (name: string): boolean => /\.(md|markdown)$/i.test(name);

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase('en') === b.trim().toLocaleLowerCase('en');

/** A file that cannot be imported at all. */
export const refusedPlan = (name: string, problem: ImportNote): ImportPlan => ({ name, fields: null, problems: [problem], notices: [], fieldErrors: [] });

/** What a readable Markdown file becomes as a draft of the importer. */
export function planImport(name: string, text: string, context: ImportContext): ImportPlan {
  const parsed = parseArticleMarkdown(text);
  const problems: ImportNote[] = [];
  const notices: ImportNote[] = [];
  if (parsed.headerProblem === 'no_header') notices.push({ code: 'noHeader' });
  if (parsed.headerProblem === 'invalid_header') problems.push({ code: 'invalidHeader' });
  for (const key of parsed.invalidKeys) problems.push({ code: 'invalidValue', params: { key } });
  if (parsed.ignoredKeys.length) notices.push({ code: 'ignoredKeys', params: { keys: parsed.ignoredKeys.join(', ') } });
  const value = (key: keyof typeof parsed.fields) => {
    const field = parsed.fields[key];
    return field === undefined ? '' : String(field).trim();
  };
  const local = (url: string) => {
    for (const base of context.bases) {
      const path = localUploadPath(url, base);
      if (path) return path;
    }
    return null;
  };

  let category = context.fallbackCategory;
  const categoryName = value('category');
  const matched = categoryName ? context.categories.find((entry) => sameName(entry.name, categoryName)) : undefined;
  if (matched) category = matched;
  else if (categoryName) notices.push({ code: 'categoryUnknown', params: { name: categoryName, fallback: category.name } });
  else notices.push({ code: 'categoryMissing', params: { fallback: category.name } });

  let civilizationId: string | null = null;
  const civilizationName = value('civilization');
  if (civilizationName) {
    const civilization = context.civilizations.find((entry) => sameName(entry.name, civilizationName));
    if (civilization) civilizationId = civilization.id;
    else notices.push({ code: 'civilizationUnknown', params: { name: civilizationName } });
  }

  let level = 0;
  if (typeof parsed.fields.level === 'number') {
    if (parsed.fields.level < 0 || parsed.fields.level > 5) {
      problems.push({ code: 'invalidValue', params: { key: 'level' } });
    } else if (parsed.fields.level > context.maxLevel) {
      notices.push({ code: 'levelCapped', params: { level: parsed.fields.level, max: context.maxLevel } });
      level = context.maxLevel;
    } else {
      level = parsed.fields.level;
    }
  }

  let releaseDate = value('releaseDate');
  if (!isIsoDate(releaseDate)) {
    notices.push({ code: 'dateMissing' });
    releaseDate = context.today;
  }

  let coverUploadId: string | null = null;
  let coverUrl = '';
  const cover = value('cover');
  if (cover) {
    const path = local(cover);
    const safe = safeHttpUrl(cover);
    if (path) coverUploadId = parseUploadUrl(path)!.id;
    else if (safe?.startsWith('https:')) coverUrl = cover;
    else problems.push({ code: 'coverDropped' });
  }
  const hasCover = Boolean(coverUploadId || coverUrl);

  let body = parsed.body;
  for (const base of context.bases) body = localUploadLinks(body, base);

  const fields: ArticleFields = {
    title: value('title'), summary: value('summary'), body, releaseDate, location: value('location'), categoryId: category.id,
    civilizationId, suggestedLevel: level, coverUploadId, coverUrl, coverAlt: hasCover ? value('coverAlt') : '',
  };
  const checked = validateArticleInput(fields, { draft: true });
  if (!checked.ok) return { name, fields: null, problems, notices, fieldErrors: checked.errors };
  return { name, fields, problems, notices, fieldErrors: [] };
}

/** The bases this site's absolute upload links may use: `site.publicUrl` and the page's origin, each once. */
export const importBases = (publicUrl: string | null, origin: string): string[] =>
  [...new Set([publicUrl, origin].filter((base): base is string => Boolean(base)).map((base) => base.replace(/\/+$/, '')))];
