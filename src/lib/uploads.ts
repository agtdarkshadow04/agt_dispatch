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

/**
 * The browser's check of a chosen file before it is sent (FE-6): its declared type among the accepted ones and its size
 * within `uploads.maxImageBytes`. The server still reads the bytes (SEC-9) and stays the authority.
 */
export function imageFileProblem(file: { type: string; size: number }, maxBytes: number): 'type' | 'size' | null {
  if (!(Object.values(UPLOAD_TYPES) as string[]).includes(file.type)) return 'type';
  if (file.size === 0) return 'type';
  return file.size > maxBytes ? 'size' : null;
}

/** An image in Markdown, `![alt](url)`, with the alt text's brackets and backslashes escaped and on one line. */
export function imageMarkdown(alt: string, url: string): string {
  const text = alt.replace(/\s+/g, ' ').trim().replace(/[\\[\]]/g, (character) => `\\${character}`);
  return `![${text}](${url})`;
}

/**
 * Puts a block (an image) into a text in place of its selection, as a paragraph of its own: blank lines around it
 * unless the text already has them. Returns the new text and where the caret goes, right after the block.
 */
export function insertBlock(text: string, start: number, end: number, block: string): { text: string; caret: number } {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trail = after === '' || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const inserted = `${lead}${block}${trail}`;
  return { text: `${before}${inserted}${after}`, caret: before.length + lead.length + block.length };
}

/** A file size in the reader's language: bytes, kB or MB (I18N-5). */
export function formatBytes(bytes: number, locale: string): string {
  const [value, unit] = bytes >= 1_000_000 ? [bytes / 1_000_000, 'megabyte'] : bytes >= 1_000 ? [bytes / 1_000, 'kilobyte'] : [bytes, 'byte'];
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: unit === 'byte' ? 0 : 1 }).format(value);
}

/** An image type's short name (a format name, the same in every language): PNG, JPEG, WebP or GIF. */
export function imageTypeName(mimeType: string): string {
  return ({ 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WebP', 'image/gif': 'GIF' } as Record<string, string>)[mimeType] ?? mimeType;
}
