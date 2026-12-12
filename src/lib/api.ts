/** Shapes of the JSON API shared by the server and the browser. */
import type { ErrorParams, FieldError } from './errors';

/** What the public pages need from the settings (CFG-10). */
export interface PublicSettings {
  siteTitle: string;
  supportUrl: string;
  /** The address visitors use (`site.publicUrl`, config file only), or null when unset (CFG-10). */
  publicUrl: string | null;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ApiErrorBody {
  error: string;
  message: string;
  fields?: FieldError[];
  /** Values the message needs, e.g. `{ retryAfterSeconds }` for `maintenance` (API-6). */
  params?: ErrorParams;
}
