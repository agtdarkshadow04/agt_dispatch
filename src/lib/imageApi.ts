/**
 * The image calls (#9, spec §7.4), all through `apiRequest()` (FE-2): uploading an image for an article, the member's
 * My images (UPL-5) and the Admin's Images tab (UPL-4).
 */
import { apiRequest } from './client';
import type { UploadMimeType } from './uploads';

/** An uploaded image, as `POST /api/member/uploads` answers: unused until an article uses it. */
export interface Upload {
  id: string;
  /** `/uploads/<id>.<ext>`: put it in an article's text, or send `id` as `coverUploadId`. */
  url: string;
  mimeType: UploadMimeType;
  sizeBytes: number;
  width: number;
  height: number;
}

/** Content that uses an image: an article, or an article's open proposed edit (`revision`). */
export interface ImageUse {
  targetType: 'article' | 'revision';
  targetId: string;
  title: string;
  status: string;
  /** The article's page in the public UI (`?article=…` or `?page=write&id=…`), when the caller has one to open. */
  url: string | null;
}

interface ImageFields {
  id: string;
  url: string;
  mimeType: UploadMimeType;
  sizeBytes: number;
  width: number;
  height: number;
  createdAt: string;
  /** Null while the image is used; otherwise since when it is unused (it is deleted 24 hours later, UPL-3). */
  unusedSince: string | null;
}

export interface MemberImage extends ImageFields {
  inUse: boolean;
  /** Only the uses the member may read: `inUse` can be true while it is empty. */
  uses: ImageUse[];
}

export interface AdminImage extends ImageFields {
  sha256: string;
  uploader: { type: 'admin' | 'member' | 'anonymous' | 'deleted_member'; id?: string; username?: string };
  useCount: number;
  uses: ImageUse[];
}

export interface ImagePage<T> { items: T[]; nextCursor: string | null }
export interface ImageSummary { count: number; totalBytes: number; unusedCount: number; unusedBytes: number }

const query = (cursor: string | null, unused: boolean) => {
  const params = new URLSearchParams();
  if (cursor) params.set('cursor', cursor);
  if (unused) params.set('unused', 'true');
  const text = params.toString();
  return text ? `?${text}` : '';
};

/** Uploads an image for the member's articles (Reporters and above). */
export function uploadImage(file: File): Promise<Upload> {
  const body = new FormData();
  body.append('file', file);
  return apiRequest<Upload>('/api/member/uploads', { method: 'POST', body });
}

export const listMyImages = (cursor: string | null, unused: boolean, signal?: AbortSignal) =>
  apiRequest<ImagePage<MemberImage>>(`/api/member/images${query(cursor, unused)}`, { signal });

export const deleteMyImage = (id: string) => apiRequest<null>(`/api/member/images/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const listAdminImages = (cursor: string | null, unused: boolean, signal?: AbortSignal) =>
  apiRequest<ImagePage<AdminImage>>(`/api/admin/images${query(cursor, unused)}`, { signal });

export const imageSummary = (signal?: AbortSignal) => apiRequest<ImageSummary>('/api/admin/images/summary', { signal });

export const deleteAdminImage = (id: string) => apiRequest<null>(`/api/admin/images/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const cleanUpImages = () => apiRequest<{ deleted: number; bytes: number }>('/api/admin/images/cleanup', { method: 'POST' });

/** The Admin's preview of an image (UPL-4): the image route never reads the Admin cookie (MEM-5). */
export const adminImageFile = (id: string) => `/api/admin/images/${encodeURIComponent(id)}/file`;
