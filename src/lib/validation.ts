/**
 * Validation rules shared by the browser and the server, so client and server validation cannot drift apart (FE-6).
 * The article form's rules arrive here with the articles (#7).
 *
 * Everything in this module is pure: no DOM, no Node APIs.
 */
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
