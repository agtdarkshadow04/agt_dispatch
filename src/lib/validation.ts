/**
 * Validation rules shared by the browser and the server, so client and server validation cannot drift apart (FE-6).
 * The article form's rules arrive here with the articles (#7).
 *
 * Everything in this module is pure: no DOM, no Node APIs.
 */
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
