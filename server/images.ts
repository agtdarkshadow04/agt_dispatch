/**
 * Uploaded images (#9, docs/PLAN.md §5.2, spec §7.4, SEC-9, DATA-9): detection by magic bytes, storage as
 * `uploads/<uuid>.<ext>`, who may read an upload, and the routes `POST /api/member/uploads` and `GET /uploads/{name}`.
 * Detection and storage are ported from the HTF Operations Log. The uses an article and its open revision make of
 * uploads are kept in step by the repository, in the transaction of every content write (UPL-2).
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AdminMember } from '../src/lib/api';
import { roleAtLeast } from '../src/lib/api';
import { canSeeArticle } from '../src/lib/articleRules';
import { articleHref, writeHref } from '../src/lib/pages';
import { FILE_EXTENSIONS, STORED_UPLOAD_NAME, UNUSED_UPLOAD_HOURS, UPLOAD_TYPES, uploadPath } from '../src/lib/uploads';
import { isUuidV4 } from '../src/lib/validation';
import type { UploadExtension, UploadMimeType } from '../src/lib/uploads';
import { setAudit } from './audit';
import { UPLOAD_ROUTE } from './authentication';
import type { AppContext } from './context';
import { setting } from './context';
import { HttpError, readMultipart } from './http';
import type { UploadedFile } from './http';
import { SECURITY, errorResponses } from './openapi';
import * as repo from './repository';
import type { UploadListItem, UploadPosition, UploadRecord, UploadUse } from './repository';
import {
  AdminImageListQuery, AdminImagePageSchema, IdParams, ImageCleanupSchema, ImageSummarySchema, MemberImageListQuery,
  MemberImagePageSchema, NoContent, UploadFormSchema, UploadSchema,
} from './schemas';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';

export interface DetectedImage { mimeType: UploadMimeType; extension: UploadExtension; width: number; height: number }

/**
 * The type and dimensions of a PNG, JPEG, WebP or GIF from its bytes (SEC-9); null for anything else, SVG included,
 * and for an image whose header cannot be read.
 */
export function detectImage(data: Buffer): DetectedImage | null {
  const found = (extension: UploadExtension, width: number, height: number): DetectedImage | null =>
    width > 0 && height > 0 ? { mimeType: UPLOAD_TYPES[extension], extension, width, height } : null;
  if (data.length >= 24 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    && data.toString('latin1', 12, 16) === 'IHDR') {
    return found('png', data.readUInt32BE(16), data.readUInt32BE(20));
  }
  if (data.length >= 10 && (data.toString('latin1', 0, 6) === 'GIF87a' || data.toString('latin1', 0, 6) === 'GIF89a')) {
    return found('gif', data.readUInt16LE(6), data.readUInt16LE(8));
  }
  if (data.length >= 30 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = data.toString('latin1', 12, 16);
    if (chunk === 'VP8 ' && data[23] === 0x9d && data[24] === 0x01 && data[25] === 0x2a) {
      return found('webp', data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff);
    }
    if (chunk === 'VP8L' && data[20] === 0x2f) {
      const bits = data.readUInt32LE(21);
      return found('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (chunk === 'VP8X') return found('webp', data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1);
    return null;
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    let offset = 2;
    while (offset + 4 <= data.length) {
      if (data[offset] !== 0xff) return null;
      const marker = data[offset + 1];
      if (marker === 0xff) { offset += 1; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      if (marker === 0xd9 || marker === 0xda) return null;
      const length = data.readUInt16BE(offset + 2);
      if (length < 2) return null;
      const startOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (startOfFrame) {
        if (offset + 9 > data.length) return null;
        return found('jpg', data.readUInt16BE(offset + 7), data.readUInt16BE(offset + 5));
      }
      offset += 2 + length;
    }
    return null;
  }
  return null;
}

const rejected = () => new HttpError(415, 'image_rejected', 'Upload a PNG, JPEG, WebP or GIF image.');

/** The checks of SEC-9 on one uploaded file: its bytes decide the type, and its declared type and name must agree. */
export function checkImage(file: UploadedFile): DetectedImage {
  const detected = detectImage(file.data ?? Buffer.alloc(0));
  if (!detected) throw rejected();
  if (file.mimeType && file.mimeType !== 'application/octet-stream' && file.mimeType !== detected.mimeType) throw rejected();
  const extension = path.extname(file.fileName ?? '').slice(1).toLowerCase();
  if (extension && !FILE_EXTENSIONS[detected.extension].includes(extension)) throw rejected();
  return detected;
}

/** Where an upload's file is (DATA-9). */
export const uploadFile = (context: AppContext, upload: Pick<UploadRecord, 'id' | 'extension'>) =>
  path.join(context.config.uploadsDir, `${upload.id}.${upload.extension}`);

/** Stores a member's image inside the route's data write: the file first, then its row (BAK-8). */
export function storeUpload(context: AppContext, member: AdminMember, file: UploadedFile): UploadRecord {
  const detected = checkImage(file);
  const data = file.data!;
  const id = randomUUID();
  const target = uploadFile(context, { id, extension: detected.extension });
  const temporary = path.join(context.config.uploadsDir, `.${id}.${detected.extension}.tmp`);
  mkdirSync(context.config.uploadsDir, { recursive: true });
  writeFileSync(temporary, data);
  renameSync(temporary, target);
  try {
    return repo.insertUpload(context.db, {
      id, uploaderType: 'member', uploadedBy: member.id, mimeType: detected.mimeType, extension: detected.extension,
      sizeBytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), width: detected.width, height: detected.height,
    });
  } catch (error) {
    rmSync(target, { force: true });
    throw error;
  }
}

export const toApiUpload = (upload: UploadRecord) => ({
  id: upload.id, url: uploadPath(upload.id, upload.extension), mimeType: upload.mimeType, sizeBytes: upload.sizeBytes,
  width: upload.width, height: upload.height,
});

/**
 * Whether a viewer may read an upload on the image route (SEC-9), and whether a visitor could too:
 * - `public`: a published, not deleted article at level 0 shows it, so anyone may;
 * - `private`: the viewer may, but not every visitor: a published article within the viewer's level shows it, the
 *   viewer uploaded it, or the viewer may see an article or open proposed edit that uses it in the writing pages
 *   (`canSeeArticle()`: its author, or Editors within their level; deleted articles only Chief Editors);
 * - null: anyone else, who gets `404`. The Admin reads uploads only through the Images tab's admin route (UPL-4).
 */
export function uploadAccess(context: AppContext, upload: UploadRecord, member: AdminMember | null): 'public' | 'private' | null {
  const level = repo.uploadReaderLevel(context.db, upload.id);
  if (level === 0) return 'public';
  if (!member) return null;
  if (level !== null && level <= member.securityLevel) return 'private';
  if (upload.uploaderType === 'member' && upload.uploadedBy === member.id) return 'private';
  const viewer = { kind: 'member' as const, id: member.id, role: member.role, level: member.securityLevel };
  for (const use of repo.uploadUseArticles(context.db, upload.id)) {
    const record = repo.getArticleRecord(context.db, use.articleId);
    if (record && canSeeArticle(viewer, record)) return 'private';
  }
  return null;
}

/** Sends a stored file as SEC-9 says: its detected type, inline, `nosniff`; `404` when the file is missing. */
export function sendUpload(context: AppContext, reply: FastifyReply, upload: UploadRecord, cache: string) {
  let data: Buffer;
  try {
    data = readFileSync(uploadFile(context, upload));
  } catch {
    throw new HttpError(404, 'not_found', 'This image does not exist.');
  }
  return reply
    .header('Content-Type', upload.mimeType)
    .header('Content-Disposition', `inline; filename="${upload.id}.${upload.extension}"`)
    .header('X-Content-Type-Options', 'nosniff')
    .header('Cache-Control', cache)
    .send(data);
}

// ------------------------------------------------------------------ expiry (UPL-3)

const HOUR_MS = 60 * 60 * 1000;
export const UNUSED_UPLOAD_MS = UNUSED_UPLOAD_HOURS * HOUR_MS;

/** The expiry changes the main database and `uploads/`, so it is a data write (BAK-8). */
export const UPLOAD_EXPIRY_JOB = { name: 'uploadExpiry', writesData: true } as const;

/** Removes the files of deleted uploads, after the commit (BAK-8). */
function removeFiles(context: AppContext, uploads: { id: string; extension: UploadExtension }[]): void {
  for (const upload of uploads) rmSync(uploadFile(context, upload), { force: true });
}

/**
 * Deletes every upload unused for more than 24 hours (UPL-3): the rows in one statement whose condition is in the
 * `DELETE` (UPL-2), then their files. Files no row names that are older than 24 hours go too: a crash between a
 * commit and a file delete leaves them, and a write in progress writes its file within moments of its row.
 */
export function expireUploads(context: AppContext, now = Date.now()): { deleted: number; bytes: number; strayFiles: number } {
  const deleted = repo.deleteUnusedUploads(context.db, new Date(now - UNUSED_UPLOAD_MS).toISOString());
  removeFiles(context, deleted);
  let strayFiles = 0;
  const dir = context.config.uploadsDir;
  if (existsSync(dir)) {
    const known = new Set(repo.storedUploads(context.db).map((upload) => `${upload.id}.${upload.extension}`));
    for (const name of readdirSync(dir)) {
      if (known.has(name) || !(STORED_UPLOAD_NAME.test(name) || /^\..+\.tmp$/.test(name))) continue;
      const file = path.join(dir, name);
      if (statSync(file).mtimeMs >= now - UNUSED_UPLOAD_MS) continue;
      rmSync(file, { force: true });
      strayFiles += 1;
    }
  }
  return { deleted: deleted.length, bytes: deleted.reduce((sum, upload) => sum + upload.sizeBytes, 0), strayFiles };
}

/** Runs the expiry when the app is ready and then every hour, inside the operation lock (UPL-3, BAK-8). */
export function scheduleUploadExpiry(app: FastifyInstance, context: AppContext): void {
  let timer: NodeJS.Timeout | null = null;
  const run = () => void context.operation.runJob(UPLOAD_EXPIRY_JOB, () => {
    const result = expireUploads(context);
    if (result.deleted + result.strayFiles > 0) {
      app.log.info({ source: 'uploads', details: result }, `Deleted ${result.deleted} unused images (${result.bytes} bytes) and ${result.strayFiles} stray files.`);
    }
  }).catch((error: unknown) => app.log.error({ source: 'uploads', err: error }, 'The expiry of unused images failed.'));
  app.addHook('onReady', async () => {
    run();
    timer = setInterval(run, HOUR_MS);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer);
  });
}

// ------------------------------------------------------------------ the Images tab (UPL-4) and My images (UPL-5)

const encodeCursor = (position: UploadPosition) => Buffer.from(JSON.stringify([position.createdAt, position.id])).toString('base64url');

function decodeCursor(cursor: string | undefined): UploadPosition | null {
  if (cursor === undefined) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'string' && isUuidV4(value[1])) {
      return { createdAt: value[0], id: value[1] };
    }
  } catch {
    // An unreadable cursor is a wrong one.
  }
  throw new HttpError(400, 'invalid_request', 'The cursor is not valid.');
}

const imageFields = (upload: UploadRecord) => ({
  id: upload.id, url: uploadPath(upload.id, upload.extension), mimeType: upload.mimeType, sizeBytes: upload.sizeBytes,
  width: upload.width, height: upload.height, createdAt: upload.createdAt, unusedSince: upload.unusedSince,
});

const useStatus = (use: UploadUse) => (use.deleted ? 'deleted' : use.status);
const isPublic = (use: UploadUse) => use.targetType === 'article' && use.status === 'published' && !use.deleted;

function adminImage(upload: UploadListItem, uses: UploadUse[]) {
  const uploader = upload.uploaderType !== 'member'
    ? { type: upload.uploaderType }
    : upload.uploadedBy ? { type: 'member' as const, id: upload.uploadedBy, ...(upload.uploaderUsername ? { username: upload.uploaderUsername } : {}) }
      : { type: 'deleted_member' as const };
  return {
    ...imageFields(upload), sha256: upload.sha256, uploader, useCount: upload.useCount,
    uses: uses.map((use) => ({ targetType: use.targetType, targetId: use.targetId, title: use.title, status: useStatus(use), url: isPublic(use) ? articleHref(use.articleId) : null })),
  };
}

/** A member's own upload with the uses they may read (UPL-5, SEC-9): published within their level, or in the writing pages. */
function memberImage(context: AppContext, member: AdminMember, upload: UploadListItem, uses: UploadUse[]) {
  const viewer = { kind: 'member' as const, id: member.id, role: member.role, level: member.securityLevel };
  const readable = [];
  for (const use of uses) {
    const record = repo.getArticleRecord(context.db, use.articleId);
    if (!record) continue;
    const published = isPublic(use) && (record.securityLevel ?? 0) <= member.securityLevel;
    const managed = canSeeArticle(viewer, record);
    if (!published && !managed) continue;
    readable.push({
      targetType: use.targetType, targetId: use.targetId, title: use.title, status: useStatus(use),
      url: published ? articleHref(use.articleId) : managed && !use.deleted ? writeHref(use.articleId) : null,
    });
  }
  return { ...imageFields(upload), inUse: upload.useCount > 0, uses: readable };
}

const imageNotFound = () => new HttpError(404, 'not_found', 'This image does not exist.');
const LIST_LIMIT = 25;

export function registerImageRoutes(fastify: FastifyInstance, context: AppContext): void {
  const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
  scheduleUploadExpiry(fastify, context);
  const adminActor = () => ({ actorType: 'admin' as const, actorId: null, actorName: repo.getAdmin(context.db)?.username ?? 'admin' });
  const audited = (request: FastifyRequest, deleted: { id: string; mimeType: string; sizeBytes: number; useCount: number }) =>
    setAudit(request, { targetType: 'upload', targetId: deleted.id, details: { mimeType: deleted.mimeType, sizeBytes: deleted.sizeBytes, useCount: deleted.useCount } });

  app.get('/api/admin/images', {
    config: { writesData: false },
    schema: {
      operationId: 'listImages', tags: ['images'], security: SECURITY.adminRead,
      summary: 'Lists the uploaded images, newest first, with their uploader and uses (UPL-4).',
      querystring: AdminImageListQuery,
      response: { 200: AdminImagePageSchema, ...errorResponses },
    },
  }, async (request) => {
    const { items, next } = repo.listUploads(context.db, {
      uploader: request.query.uploader, unused: request.query.unused, limit: request.query.limit ?? LIST_LIMIT, after: decodeCursor(request.query.cursor),
    });
    const uses = repo.uploadUses(context.db, items.map((item) => item.id));
    return { items: items.map((item) => adminImage(item, uses.get(item.id) ?? [])), nextCursor: next ? encodeCursor(next) : null };
  });

  app.get('/api/admin/images/summary', {
    config: { writesData: false },
    schema: {
      operationId: 'getImageSummary', tags: ['images'], security: SECURITY.adminRead,
      summary: 'Counts the uploaded images and their bytes, all and unused (UPL-4).',
      response: { 200: ImageSummarySchema, ...errorResponses },
    },
  }, async () => repo.uploadSummary(context.db));

  app.get('/api/admin/images/:id/file', {
    config: { writesData: false },
    schema: {
      operationId: 'getImageFile', tags: ['images'], security: SECURITY.adminRead,
      summary: 'Sends an uploaded image for the Admin\'s previews, whatever uses it (UPL-4).',
      params: IdParams,
      response: { 200: Type.String({ format: 'binary' }), ...errorResponses },
    },
  }, async (request, reply) => {
    const upload = isUuidV4(request.params.id) ? repo.getUpload(context.db, request.params.id) : null;
    if (!upload) throw imageNotFound();
    return sendUpload(context, reply, upload, 'private, no-store');
  });

  app.delete('/api/admin/images/:id', {
    config: { writesData: true },
    schema: {
      operationId: 'deleteImage', tags: ['images'], security: SECURITY.adminWrite,
      summary: 'Deletes an image, its uses and its file, whatever uses it; a cover that named it is emptied (UPL-4).',
      params: IdParams,
      response: { 204: NoContent, ...errorResponses },
    },
  }, async (request, reply) => {
    const deleted = isUuidV4(request.params.id) ? repo.deleteUpload(context.db, request.params.id, adminActor()) : null;
    if (!deleted) throw imageNotFound();
    removeFiles(context, [deleted]);
    audited(request, deleted);
    return reply.status(204).send(null);
  });

  app.post('/api/admin/images/cleanup', {
    config: { writesData: true },
    schema: {
      operationId: 'cleanUpImages', tags: ['images'], security: SECURITY.adminWrite,
      summary: 'Deletes every image unused at this moment, however recently it was uploaded (UPL-4).',
      response: { 200: ImageCleanupSchema, ...errorResponses },
    },
  }, async (request) => {
    const deleted = repo.deleteUnusedUploads(context.db, null);
    removeFiles(context, deleted);
    const result = { deleted: deleted.length, bytes: deleted.reduce((sum, upload) => sum + upload.sizeBytes, 0) };
    setAudit(request, { targetType: 'upload', details: result });
    return result;
  });

  const membersManage = () => {
    if (!(setting(context, 'uploads.membersManage') as boolean)) {
      throw new HttpError(403, 'member_images_closed', 'Managing your own images is switched off.');
    }
  };

  app.get('/api/member/images', {
    config: { writesData: false },
    schema: {
      operationId: 'listMemberImages', tags: ['images'], security: SECURITY.memberRead,
      summary: 'Lists the caller\'s own uploaded images, newest first, with the uses they may read (UPL-5).',
      querystring: MemberImageListQuery,
      response: { 200: MemberImagePageSchema, ...errorResponses },
    },
  }, async (request) => {
    membersManage();
    const member = request.member!;
    const { items, next } = repo.listUploads(context.db, {
      uploader: member.id, unused: request.query.unused, limit: request.query.limit ?? LIST_LIMIT, after: decodeCursor(request.query.cursor),
    });
    const uses = repo.uploadUses(context.db, items.map((item) => item.id), Number.MAX_SAFE_INTEGER);
    return { items: items.map((item) => memberImage(context, member, item, uses.get(item.id) ?? [])), nextCursor: next ? encodeCursor(next) : null };
  });

  app.delete('/api/member/images/:id', {
    config: { writesData: true },
    schema: {
      operationId: 'deleteMemberImage', tags: ['images'], security: SECURITY.memberWrite,
      summary: 'Deletes one of the caller\'s own images while it is unused or used only in content they created (UPL-5).',
      params: IdParams,
      response: { 204: NoContent, ...errorResponses },
    },
  }, async (request, reply) => {
    membersManage();
    const member = request.member!;
    const upload = isUuidV4(request.params.id) ? repo.getUpload(context.db, request.params.id) : null;
    if (!upload || upload.uploaderType !== 'member' || upload.uploadedBy !== member.id) throw imageNotFound();
    // SQLite runs one write at a time, so the check and the delete see the same uses (UPL-2).
    if (!repo.usedOnlyInContentOf(context.db, upload.id, member.id)) {
      throw new HttpError(409, 'image_in_use', 'Content you did not create still uses this image. Only the Admin can delete it.');
    }
    const deleted = repo.deleteUpload(context.db, upload.id, { actorType: 'member', actorId: member.id, actorName: member.displayName });
    if (!deleted) throw imageNotFound();
    removeFiles(context, [deleted]);
    audited(request, deleted);
    return reply.status(204).send(null);
  });

  const limit = context.config.rateLimits.memberUploads;
  app.post('/api/member/uploads', {
    config: { writesData: true, multipartBody: UploadFormSchema, rateLimit: { max: limit.max, timeWindow: limit.windowMinutes * 60_000 } },
    schema: {
      operationId: 'uploadImage', tags: ['writing'],
      summary: 'Uploads an image (PNG, JPEG, WebP or GIF) for the caller\'s articles (Reporters and above).',
      security: SECURITY.memberWrite,
      response: { 201: UploadSchema, ...errorResponses },
    },
  }, async (request, reply) => {
    const member = request.member!;
    if (!roleAtLeast(member.role, 'Reporter')) throw new HttpError(403, 'forbidden', 'Only Reporters and above upload images.');
    const form = await readMultipart(request, { fileFields: ['file'], maxFileBytes: setting(context, 'uploads.maxImageBytes') as number });
    try {
      const file = form.files.get('file');
      if (!file?.data || file.data.length === 0) throw rejected();
      const upload = storeUpload(context, member, file);
      setAudit(request, { targetType: 'upload', targetId: upload.id, details: { mimeType: upload.mimeType, sizeBytes: upload.sizeBytes, useCount: 0 } });
      return reply.status(201).send(toApiUpload(upload));
    } finally {
      form.cleanup();
    }
  });

  // Not an API route: articles link their images here. Unknown and unreadable uploads are both 404 (SEC-9).
  app.get(UPLOAD_ROUTE, { schema: { hide: true } }, async (request: FastifyRequest<{ Params: { name: string } }>, reply: FastifyReply) => {
    const notFound = () => new HttpError(404, 'not_found', 'This image does not exist.');
    const match = STORED_UPLOAD_NAME.exec(request.params.name);
    if (!match) throw notFound();
    const upload = repo.getUpload(context.db, match[1]);
    if (!upload || upload.extension !== match[2]) throw notFound();
    const access = uploadAccess(context, upload, request.viewer ?? null);
    if (!access) throw notFound();
    // A public image may be cached briefly; any other never is (its article can change level or be unpublished).
    return sendUpload(context, reply, upload, access === 'public' ? 'public, max-age=300' : 'private, no-store');
  });
}
