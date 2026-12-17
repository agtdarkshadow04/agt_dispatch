/**
 * Validation rules shared by the browser and the server, so client and server validation cannot drift apart (FE-6).
 * The article fields' rules (#7, docs/PLAN.md §5.1) are here too; the article form uses them from #8.
 *
 * Everything in this module is pure: no DOM, no Node APIs.
 */
import { isIsoDate } from './articles';
import { fieldError } from './errors';
import type { FieldError } from './errors';

export type { FieldError } from './errors';

export type ValidationResult<T> =
  | { ok: true; value: T; notices: FieldError[] }
  | { ok: false; errors: FieldError[]; notices: FieldError[] };

const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** RFC 9562 version 4 UUID: version nibble `4`, variant bits `10xx` (DATA-6). */
export function isUuidV4(value: string): boolean {
  return UUID_V4_PATTERN.test(value);
}

/** An absolute `http:` or `https:` URL without credentials, normalized, or null (SEC-13). */
export function safeHttpUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ members (spec §9.4, §9.5; #6)

export const MEMBER_LIMITS = {
  username: { min: 3, max: 64 },
  password: { min: 12, max: 1024 },
  /** The byline: 1–42 characters, as long as an AGT Traveller Name (docs/PLAN.md §3). */
  displayName: { max: 42 },
  /** AGT IAM's Traveller Name and password (IAM-6). */
  iam: { max: 42 },
} as const;

const MEMBER_USERNAME = /^[a-z0-9_.-]{3,64}$/;
const lengthOf = (value: string) => [...value].length;

/** Sign-in and the Members tab trim a username and lowercase it (MEM-3). */
export const normalizeMemberUsername = (username: string): string => username.trim().toLowerCase();

/** A local member's username (MEM-3): after trimming and lowercasing, `^[a-z0-9_.-]{3,64}$`. */
export function memberUsernameError(username: string, field = 'username'): FieldError | null {
  const value = normalizeMemberUsername(username);
  const { min, max } = MEMBER_LIMITS.username;
  if (!value) return fieldError(field, 'required', 'The username');
  if (value.length < min) return fieldError(field, 'too_short', 'The username', { min });
  if (value.length > max) return fieldError(field, 'too_long', 'The username', { max });
  if (!MEMBER_USERNAME.test(value)) return fieldError(field, 'invalid_format', 'The username');
  return null;
}

/** A member's new password: 12–1024 characters (AUTH-3). */
export function newPasswordError(password: string, field = 'password'): FieldError | null {
  const length = lengthOf(password);
  const { min, max } = MEMBER_LIMITS.password;
  if (!length) return fieldError(field, 'required', 'The password');
  if (length < min) return fieldError(field, 'too_short', 'The password', { min });
  if (length > max) return fieldError(field, 'too_long', 'The password', { max });
  return null;
}

/** A display name, trimmed: 1–42 characters, no control characters (docs/PLAN.md §3). */
export function displayNameError(displayName: string, field = 'displayName'): FieldError | null {
  const value = displayName.trim();
  if (!value) return fieldError(field, 'required', 'The display name');
  if (lengthOf(value) > MEMBER_LIMITS.displayName.max) {
    return fieldError(field, 'too_long', 'The display name', { max: MEMBER_LIMITS.displayName.max });
  }
  if (/\p{Cc}/u.test(value)) return fieldError(field, 'invalid_format', 'The display name');
  return null;
}

/** A civilization's name (plan §5.3, FET-3): the same rule for a directory entry and one typed by hand. */
export const CIVILIZATION_NAME_MAX = 100;

/** A civilization name, trimmed: 1–100 characters, no control characters. Keyed by `nameKey()`. */
export function civilizationNameError(name: string, field = 'name'): FieldError | null {
  const value = name.trim();
  if (!value) return fieldError(field, 'required', 'The civilization');
  if (lengthOf(value) > CIVILIZATION_NAME_MAX) return fieldError(field, 'too_long', 'The civilization', { max: CIVILIZATION_NAME_MAX });
  if (/\p{Cc}/u.test(value)) return fieldError(field, 'invalid_format', 'The civilization');
  return null;
}

/** The form display names are compared in: NFC, lowercase, so "Ana" and "ANA" are the same name (plan §3). */
export const nameKey = (name: string): string => name.trim().normalize('NFC').toLowerCase();

/**
 * AGT sign-in's Traveller Name or password (IAM-6): 1–42 code points, no control characters (so no CR or LF). Never
 * trimmed: the values go to AGT IAM unchanged.
 */
export function iamCredentialError(value: string, field: 'travellerName' | 'password'): FieldError | null {
  const label = field === 'travellerName' ? 'The Traveller Name' : 'The password';
  if (!value) return fieldError(field, 'required', label);
  if (lengthOf(value) > MEMBER_LIMITS.iam.max) return fieldError(field, 'too_long', label, { max: MEMBER_LIMITS.iam.max });
  if (/\p{Cc}/u.test(value)) return fieldError(field, 'invalid_format', label);
  return null;
}

/** The errors among several checks. */
export const errorsOf = (...errors: (FieldError | null)[]): FieldError[] => errors.filter((error): error is FieldError => error !== null);

// ------------------------------------------------------------------ articles (docs/PLAN.md §5.1; #7)

export const ARTICLE_LIMITS = {
  title: { max: 150 },
  summary: { max: 300 },
  /** Bounds a request; no article comes near it. */
  body: { max: 100_000 },
  location: { max: 200 },
  categoryName: { max: 40 },
  coverUrl: { max: 2000 },
  coverAlt: { max: 300 },
} as const;

/** An article's fields as a writer sends them; the byline, the dates of the workflow and the version are the server's. */
export interface ArticleInput {
  title: string;
  summary: string;
  body: string;
  releaseDate: string;
  location: string;
  categoryId: string;
  civilizationId: string | null;
  suggestedLevel: number;
  /** The cover image (plan §5.1): an upload's ID or an `https:` URL, never both, with its text alternative (A11Y-3). */
  coverUploadId: string | null;
  coverUrl: string;
  coverAlt: string;
}

const ARTICLE_FIELDS = [
  'title', 'summary', 'body', 'releaseDate', 'location', 'categoryId', 'civilizationId', 'suggestedLevel', 'coverUploadId', 'coverUrl', 'coverAlt',
] as const;

const hasControlCharacters = (value: string) => /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
const isSingleLine = (value: string) => !/[\r\n]/.test(value);

/**
 * An article's fields (plan §5.1). A draft may leave the title and body empty; submitting and approving check the
 * complete article. The release date and category are required even in a draft, which the table stores with both. Text is trimmed except the body, which stays as written. Whether the
 * category is active, the civilization selected, the level within the writer's own and a past release date allowed
 * are the server's checks, since they depend on the database and the writer (plan §3, §4).
 */
export function validateArticleInput(raw: unknown, options: { draft?: boolean } = {}): ValidationResult<ArticleInput> {
  const errors: FieldError[] = [];
  const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!(ARTICLE_FIELDS as readonly string[]).includes(key)) errors.push(fieldError(key, 'not_allowed', `The field ${key}`));
  }
  const text = (key: string, label: string) => {
    const value = input[key];
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') {
      errors.push(fieldError(key, 'invalid_format', label));
      return '';
    }
    return value;
  };
  const required = !options.draft;

  const title = text('title', 'The title').trim();
  if (!title && required) errors.push(fieldError('title', 'required', 'The title'));
  else if (lengthOf(title) > ARTICLE_LIMITS.title.max) errors.push(fieldError('title', 'too_long', 'The title', { max: ARTICLE_LIMITS.title.max }));
  else if (hasControlCharacters(title) || !isSingleLine(title)) errors.push(fieldError('title', 'invalid_format', 'The title'));

  const summary = text('summary', 'The summary').trim();
  if (lengthOf(summary) > ARTICLE_LIMITS.summary.max) errors.push(fieldError('summary', 'too_long', 'The summary', { max: ARTICLE_LIMITS.summary.max }));
  else if (hasControlCharacters(summary)) errors.push(fieldError('summary', 'invalid_format', 'The summary'));

  const body = text('body', 'The body');
  if (!body.trim() && required) errors.push(fieldError('body', 'required', 'The body'));
  else if (lengthOf(body) > ARTICLE_LIMITS.body.max) errors.push(fieldError('body', 'too_long', 'The body', { max: ARTICLE_LIMITS.body.max }));
  else if (hasControlCharacters(body)) errors.push(fieldError('body', 'invalid_format', 'The body'));

  const releaseDate = text('releaseDate', 'The release date').trim();
  if (!releaseDate) errors.push(fieldError('releaseDate', 'required', 'The release date'));
  else if (!isIsoDate(releaseDate)) errors.push(fieldError('releaseDate', 'invalid_format', 'The release date'));

  const location = text('location', 'The location').trim();
  if (lengthOf(location) > ARTICLE_LIMITS.location.max) errors.push(fieldError('location', 'too_long', 'The location', { max: ARTICLE_LIMITS.location.max }));
  else if (hasControlCharacters(location) || !isSingleLine(location)) errors.push(fieldError('location', 'invalid_format', 'The location'));

  const categoryId = text('categoryId', 'The category').trim().toLowerCase();
  if (!categoryId) errors.push(fieldError('categoryId', 'required', 'The category'));
  else if (!isUuidV4(categoryId)) errors.push(fieldError('categoryId', 'invalid_format', 'The category'));

  const civilization = text('civilizationId', 'The civilization').trim().toLowerCase();
  if (civilization && !isUuidV4(civilization)) errors.push(fieldError('civilizationId', 'invalid_format', 'The civilization'));

  const level = input.suggestedLevel ?? 0;
  if (typeof level !== 'number' || !Number.isInteger(level) || level < 0 || level > 5) {
    errors.push(fieldError('suggestedLevel', 'out_of_range', 'The security level', { min: 0, max: 5 }));
  }

  // The cover image: an upload or an https: URL (SEC-13: only https, since the page itself is), with required alt text
  // once the article is complete. Without an image the text is dropped.
  const coverUploadId = text('coverUploadId', 'The cover image').trim().toLowerCase();
  if (coverUploadId && !isUuidV4(coverUploadId)) errors.push(fieldError('coverUploadId', 'invalid_format', 'The cover image'));
  const coverUrlText = text('coverUrl', 'The cover image address').trim();
  let coverUrl = '';
  if (coverUrlText) {
    const safe = safeHttpUrl(coverUrlText);
    // The limit applies to the address as stored: `safeHttpUrl()` percent-encodes, so it can be longer than typed.
    if (lengthOf(coverUrlText) > ARTICLE_LIMITS.coverUrl.max || (safe !== null && lengthOf(safe) > ARTICLE_LIMITS.coverUrl.max)) {
      errors.push(fieldError('coverUrl', 'too_long', 'The cover image address', { max: ARTICLE_LIMITS.coverUrl.max }));
    } else if (!safe || !safe.startsWith('https:')) errors.push(fieldError('coverUrl', 'invalid_format', 'The cover image address'));
    else if (coverUploadId) errors.push(fieldError('coverUrl', 'not_allowed', 'The cover image address'));
    else coverUrl = safe;
  }
  const hasCover = Boolean(coverUploadId || coverUrlText);
  const coverAlt = text('coverAlt', 'The cover image text').trim();
  if (hasCover && !coverAlt && required) errors.push(fieldError('coverAlt', 'required', 'The cover image text'));
  else if (lengthOf(coverAlt) > ARTICLE_LIMITS.coverAlt.max) errors.push(fieldError('coverAlt', 'too_long', 'The cover image text', { max: ARTICLE_LIMITS.coverAlt.max }));
  else if (hasControlCharacters(coverAlt) || !isSingleLine(coverAlt)) errors.push(fieldError('coverAlt', 'invalid_format', 'The cover image text'));

  if (errors.length) return { ok: false, errors, notices: [] };
  return {
    ok: true,
    value: {
      title, summary, body, releaseDate, location, categoryId, civilizationId: civilization || null, suggestedLevel: level as number,
      coverUploadId: coverUploadId || null, coverUrl, coverAlt: hasCover ? coverAlt : '',
    },
    notices: [],
  };
}

/** A category name (plan §5.3), trimmed: 1–40 characters on one line, no control characters; unique ignoring case. */
export function categoryNameError(name: string, field = 'name'): FieldError | null {
  const value = name.trim();
  if (!value) return fieldError(field, 'required', 'The name');
  if (lengthOf(value) > ARTICLE_LIMITS.categoryName.max) return fieldError(field, 'too_long', 'The name', { max: ARTICLE_LIMITS.categoryName.max });
  if (/\p{Cc}/u.test(value)) return fieldError(field, 'invalid_format', 'The name');
  return null;
}
