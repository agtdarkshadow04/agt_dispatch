import { useCallback, useEffect, useRef, useState } from 'react';
import { formatTimestamp } from '../lib/articles';
import { errorText } from '../lib/errors';
import type { ImagePage, ImageUse } from '../lib/imageApi';
import { formatBytes, imageTypeName, UNUSED_UPLOAD_HOURS } from '../lib/uploads';
import type { Translations } from '../translations';
import { formatTranslation } from '../translations';
import { ConfirmDialog } from './ConfirmDialog';

/** One image as the list shows it, from the Admin's or a member's list (UPL-4, UPL-5). */
export interface ImageListItem {
  id: string;
  /** Where the preview loads from: the image route for members, `…/file` for the Admin (UPL-4). */
  src: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  createdAt: string;
  unusedSince: string | null;
  /** The uploader, as the Admin sees it; members see only their own images. */
  uploader?: string;
  uses: ImageUse[];
  /** How many uses the image has in all (the Admin's `useCount`); null when the caller does not know (members). */
  useCount: number | null;
}

interface ImageBrowserProps<T> {
  translations: Translations;
  locale: string;
  offsetMinutes: number;
  /** The list's heading level, under the page's or the tab's heading. */
  headingId: string;
  load: (cursor: string | null, unused: boolean, signal?: AbortSignal) => Promise<ImagePage<T>>;
  toItem: (image: T) => ImageListItem;
  remove: (id: string) => Promise<unknown>;
  /** A use's link: members follow it in the page; the Admin's opens the public page (`/` + the link). */
  linkHref: (url: string) => string;
  /** Something was deleted (the Admin's summary refreshes). */
  onChanged?: () => void;
  /** Bumped by the caller to reload from the first page (after the Admin's clean-up). */
  reloadKey?: number;
  empty: string;
}

const unusedUntil = (since: string) => new Date(Date.parse(since) + UNUSED_UPLOAD_HOURS * 3_600_000).toISOString();

/**
 * The image list of the Admin's Images tab and the members' My images page (UPL-4, UPL-5): newest first, paged, with
 * **Unused only** and **Delete** with a confirmation (A11Y-2). Each image is scaled by the browser, lazily, with a text
 * alternative that gives its type, size and time (A11Y-3); its uses are links, or it says when it will be deleted.
 */
export function ImageBrowser<T>({ translations: t, locale, offsetMinutes, headingId, load, toItem, remove, linkHref, onChanged, reloadKey = 0, empty }: ImageBrowserProps<T>) {
  const [unused, setUnused] = useState(false);
  const [items, setItems] = useState<ImageListItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [confirming, setConfirming] = useState<ImageListItem | null>(null);
  // The pending Show more request: a filter change or a reload aborts it, so an old page never joins the new list.
  const moreRef = useRef<AbortController | null>(null);
  const time = (value: string) => formatTimestamp(value, locale, offsetMinutes);

  const fetchPage = useCallback(async (from: string | null, signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const page = await load(from, unused, signal);
      if (signal?.aborted) return;
      setItems((current) => [...(from ? current : []), ...page.items.map(toItem)]);
      setCursor(page.nextCursor);
    } catch (caught) {
      if (!signal?.aborted) setError(errorText(caught, t));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [load, toItem, unused, t]);

  useEffect(() => {
    const controller = new AbortController();
    moreRef.current?.abort();
    moreRef.current = null;
    setItems([]);
    void fetchPage(null, controller.signal);
    return () => controller.abort();
  }, [fetchPage, reloadKey]);

  async function confirmDelete() {
    const item = confirming;
    setConfirming(null);
    if (!item) return;
    setMessage('');
    setError('');
    try {
      await remove(item.id);
      setItems((current) => current.filter((entry) => entry.id !== item.id));
      setMessage(t.imageDeleted);
      onChanged?.();
    } catch (caught) {
      setError(errorText(caught, t));
    }
  }

  const describe = (item: ImageListItem) => formatTranslation(t.imagePreviewAlt, {
    type: imageTypeName(item.mimeType), size: formatBytes(item.sizeBytes, locale), time: time(item.createdAt),
  });
  const confirmText = (item: ImageListItem) => {
    if (item.unusedSince) return t.confirmDeleteImage;
    return item.useCount === null ? t.confirmDeleteImageInUse : formatTranslation(t.confirmDeleteImageUses, { count: item.useCount });
  };
  const statusLabel = (use: ImageUse) => (use.status === 'deleted' ? t.statusDeleted : t[`status.${use.status}` as keyof Translations] ?? use.status);

  return (
    <div className="image-browser">
      <div className="admin-toolbar image-toolbar">
        <label className="checkbox-field">
          <input type="checkbox" checked={unused} onChange={(event) => setUnused(event.target.checked)} />
          {t.unusedOnly}
        </label>
      </div>
      <div role="status">{message && <p className="success-note">{message}</p>}</div>
      {error && <p className="error-note" role="alert">{error}</p>}
      {!loading && items.length === 0 && !error && <p className="empty-note">{empty}</p>}
      {items.length > 0 && (
        <ul className="image-list" aria-labelledby={headingId}>
          {items.map((item) => (
            <li key={item.id} className="image-item">
              <img className="image-thumb" src={item.src} alt={describe(item)} loading="lazy" decoding="async" />
              <div className="image-details">
                <p className="image-facts">
                  {imageTypeName(item.mimeType)} · {formatBytes(item.sizeBytes, locale)} · {item.width} × {item.height}
                </p>
                <p>{formatTranslation(t.imageUploadedAt, { time: time(item.createdAt) })}</p>
                {item.uploader && <p>{item.uploader}</p>}
                {item.unusedSince ? (
                  <p className="image-unused">{formatTranslation(t.imageUnusedUntil, { time: time(unusedUntil(item.unusedSince)) })}</p>
                ) : item.uses.length > 0 ? (
                  <>
                    <p>{t.imageUsedIn}</p>
                    <ul className="image-uses">
                      {item.uses.map((use) => (
                        <li key={`${use.targetType}:${use.targetId}`}>
                          {use.url ? <a href={linkHref(use.url)}>{use.title}</a> : use.title}
                          {' · '}{use.targetType === 'revision' ? t.imageUseRevision : statusLabel(use)}
                        </li>
                      ))}
                    </ul>
                    {item.useCount !== null && item.useCount > item.uses.length && (
                      <p>{formatTranslation(t.imageMoreUses, { count: item.useCount - item.uses.length })}</p>
                    )}
                  </>
                ) : (
                  <p>{t.imageInUseHidden}</p>
                )}
              </div>
              <div className="image-actions">
                <button className="button danger" type="button" onClick={() => setConfirming(item)}
                  aria-label={formatTranslation(t.deleteImageNamed, { image: describe(item) })}>
                  {t.deleteImage}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {loading && <p className="loading-note" role="status">{t.loadingImages}</p>}
      {!loading && cursor && (
        <div className="form-actions">
          <button className="button button-secondary" type="button" onClick={() => {
            const controller = new AbortController();
            moreRef.current = controller;
            void fetchPage(cursor, controller.signal);
          }}>{t.loadMore}</button>
        </div>
      )}
      {confirming && (
        <ConfirmDialog title={t.deleteImageTitle} text={confirmText(confirming)} confirmLabel={t.deleteImage} cancelLabel={t.cancel}
          onConfirm={() => void confirmDelete()} onCancel={() => setConfirming(null)} />
      )}
    </div>
  );
}
