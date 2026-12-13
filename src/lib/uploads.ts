/**
 * Uploaded images (#9, SEC-9, DATA-9, spec §7.4): the accepted types, the stored names `<uuid>.<ext>`, the path an
 * article carries for one (`/uploads/<id>.<ext>`), and finding those paths in an article's text. Shared by the
 * server, which records the uses it finds (UPL-2), and the browser. Ported from the HTF Operations Log.
 */

/** The accepted image types by stored extension (SEC-9: never SVG). */
export const UPLOAD_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
} as const;

export type UploadExtension = keyof typeof UPLOAD_TYPES;
export type UploadMimeType = (typeof UPLOAD_TYPES)[UploadExtension];

/** The largest image the app ever accepts (SEC-9); `uploads.maxImageBytes` can only lower it. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** How long an unused upload is kept before the hourly job deletes it (UPL-3): fixed, not a setting. */
export const UNUSED_UPLOAD_HOURS = 24;

/** The `accept` attribute of the file input. */
export const UPLOAD_ACCEPT = Object.values(UPLOAD_TYPES).join(',');

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';

/** A stored upload's file name (DATA-9). */
export const STORED_UPLOAD_NAME = new RegExp(`^(${UUID})\\.(png|jpg|webp|gif)$`);

/** The path of an upload on this app, as an article's text and cover image hold it. */
export const uploadPath = (id: string, extension: UploadExtension) => `/uploads/${id}.${extension}`;

/** The upload a URL points at, if it is exactly one of this app's upload paths; null for any other URL. */
export function parseUploadUrl(url: string): { id: string; extension: UploadExtension } | null {
  if (!url.startsWith('/uploads/')) return null;
  const match = STORED_UPLOAD_NAME.exec(url.slice('/uploads/'.length));
  return match ? { id: match[1], extension: match[2] as UploadExtension } : null;
}

const UPLOAD_PATH_IN_TEXT = new RegExp(`/uploads/(${UUID})\\.(?:png|jpg|webp|gif)(?![0-9A-Za-z])`, 'g');

/**
 * The IDs of the uploads an article's text mentions, in order of first mention (UPL-2: the server finds them when it
 * saves). Any mention counts, not only images, so a link to an upload is checked and recorded like an image.
 */
export function uploadIdsIn(text: string): string[] {
  const ids = new Set<string>();
  for (const match of text.matchAll(UPLOAD_PATH_IN_TEXT)) ids.add(match[1]);
  return [...ids];
}

/** The stored extensions a file name may have for a detected type (`photo.jpeg` is a JPEG). */
export const FILE_EXTENSIONS: Record<UploadExtension, readonly string[]> = {
  png: ['png'],
  jpg: ['jpg', 'jpeg', 'jfif'],
  webp: ['webp'],
  gif: ['gif'],
};
