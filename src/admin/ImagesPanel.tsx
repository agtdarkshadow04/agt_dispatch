import { useCallback, useEffect, useState } from 'react';
import { adminImageFile, cleanUpImages, deleteAdminImage, imageSummary, listAdminImages } from '../lib/imageApi';
import type { AdminImage, ImageSummary } from '../lib/imageApi';
import { formatBytes } from '../lib/uploads';
import { formatTranslation } from '../translations';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ImageBrowser } from '../components/ImageList';
import type { ImageListItem } from '../components/ImageList';
import { errorMessage, useAdmin } from './context';

/**
 * The Images tab (#9, UPL-4): every upload, newest first, with the summary, **Unused only**, each image's uses, and
 * **Delete** (whatever uses it: a cover is emptied, a text keeps its link and shows the missing-image fallback) and
 * **Remove unused images**, both asked first (A11Y-2). Previews load from `…/file`: the image route never reads the
 * Admin cookie (MEM-5).
 */
export function ImagesPanel() {
  const { t, pt, locale, timeZoneOffset } = useAdmin();
  const [summary, setSummary] = useState<ImageSummary | null>(null);
  const [confirmCleanUp, setConfirmCleanUp] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const size = (bytes: number) => formatBytes(bytes, locale);

  const refreshSummary = useCallback(async () => {
    try {
      setSummary(await imageSummary());
    } catch (caught) {
      setError(errorMessage(caught, { t, pt }));
    }
  }, [t, pt]);

  useEffect(() => { void refreshSummary(); }, [refreshSummary]);

  const toItem = useCallback((image: AdminImage): ImageListItem => ({
    id: image.id, src: adminImageFile(image.id), mimeType: image.mimeType, sizeBytes: image.sizeBytes, width: image.width,
    height: image.height, createdAt: image.createdAt, unusedSince: image.unusedSince, uses: image.uses, useCount: image.useCount,
    uploader: image.uploader.type === 'member' ? formatTranslation(t.uploadedByMember, { name: image.uploader.username ?? '' })
      : image.uploader.type === 'deleted_member' ? t.uploadedByDeletedMember
        : image.uploader.type === 'anonymous' ? t.uploadedAnonymously : t.uploadedByAdmin,
  }), [t]);

  async function cleanUp() {
    setConfirmCleanUp(false);
    setMessage('');
    setError('');
    try {
      const result = await cleanUpImages();
      setMessage(formatTranslation(t.unusedImagesRemoved, { count: result.deleted, size: size(result.bytes) }));
      setReloadKey((key) => key + 1);
      await refreshSummary();
    } catch (caught) {
      setError(errorMessage(caught, { t, pt }));
    }
  }

  return (
    <div className="admin-stack">
      <section className="admin-panel" aria-labelledby="images-title">
        <h2 id="images-title">{t.tabImages}</h2>
        <p>{t.imagesIntro}</p>
        {summary && (
          <p className="image-summary">
            {formatTranslation(t.imageSummary, {
              count: summary.count, size: size(summary.totalBytes), unusedCount: summary.unusedCount, unusedSize: size(summary.unusedBytes),
            })}
          </p>
        )}
        <div role="status">{message && <p className="success-note">{message}</p>}</div>
        {error && <p className="error-note" role="alert">{error}</p>}
        <div className="form-actions">
          <button className="button danger" type="button" disabled={!summary || summary.unusedCount === 0} onClick={() => setConfirmCleanUp(true)}>
            {t.removeUnusedImages}
          </button>
        </div>
        <ImageBrowser translations={pt} locale={locale} offsetMinutes={timeZoneOffset} headingId="images-title"
          load={listAdminImages} toItem={toItem} remove={deleteAdminImage} linkHref={(url) => `/${url}`}
          onChanged={() => void refreshSummary()} reloadKey={reloadKey} empty={pt.noImages} />
      </section>
      {confirmCleanUp && summary && (
        <ConfirmDialog title={t.removeUnusedImages}
          text={formatTranslation(t.confirmRemoveUnused, { count: summary.unusedCount, size: size(summary.unusedBytes) })}
          confirmLabel={t.removeUnusedImages} cancelLabel={pt.cancel}
          onConfirm={() => void cleanUp()} onCancel={() => setConfirmCleanUp(false)} />
      )}
    </div>
  );
}
