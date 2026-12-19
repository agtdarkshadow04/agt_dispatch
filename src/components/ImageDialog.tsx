import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError } from '../lib/client';
import { errorText, fieldErrorText } from '../lib/errors';
import { uploadImage } from '../lib/imageApi';
import type { Upload } from '../lib/imageApi';
import { formatBytes, imageFileProblem, UPLOAD_ACCEPT } from '../lib/uploads';
import { ARTICLE_LIMITS } from '../lib/validation';
import type { Translations } from '../translations';
import { formatTranslation } from '../translations';
import { FormField } from './FormField';
import { TextField } from './TextField';
import { useDialog } from './useDialog';

interface ImageDialogProps {
  translations: Translations;
  locale: string;
  /** The dialog's heading and its confirm button: Insert image, or Upload a cover image. */
  title: string;
  confirmLabel: string;
  /** `uploads.maxImageBytes`, for the check before sending (FE-6). */
  maxBytes: number;
  initialAlt?: string;
  /** After the upload: the stored image and the text that describes it (A11Y-3). */
  onDone: (upload: Upload, alt: string) => void;
  /**
   * Editing an image already in the text (the visual editor, #48): no file, only its description, which this gets.
   * Without it, the dialog uploads a new image.
   */
  onAltOnly?: (alt: string) => void;
  onCancel: () => void;
}

/**
 * Uploads an image with the text that describes it (#9, SEC-9, A11Y-3): both are required. The file is checked in the
 * browser first (type and size); the server reads its bytes and stays the authority (`415 image_rejected`).
 */
export function ImageDialog({ translations: t, locale, title, confirmLabel, maxBytes, initialAlt = '', onDone, onAltOnly, onCancel }: ImageDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const altRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState(initialAlt);
  const [fields, setFields] = useState<{ file?: string; alt?: string }>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  // While the image uploads, nothing closes the dialog (Escape included): the upload's answer would otherwise still
  // insert the image after the member cancelled.
  const close = () => { if (!busy) onCancel(); };
  useDialog(dialogRef, onAltOnly ? altRef : fileRef, close);
  const max = formatBytes(maxBytes, locale);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // In the visual editor the dialog renders outside the article form, but React still bubbles its submit there.
    event.stopPropagation();
    setFormError('');
    if (onAltOnly) {
      const missing = !alt.trim();
      setFields(missing ? { alt: fieldErrorText({ code: 'required', message: '' }, t.imageAlt, t) } : {});
      if (!missing) onAltOnly(alt.trim());
      return;
    }
    const next: { file?: string; alt?: string } = {};
    const problem = file ? imageFileProblem(file, maxBytes) : null;
    if (!file) next.file = fieldErrorText({ code: 'required', message: '' }, t.imageFile, t);
    else if (problem === 'type') next.file = t.imageTypeProblem;
    else if (problem === 'size') next.file = formatTranslation(t.imageTooLarge, { max });
    if (!alt.trim()) next.alt = fieldErrorText({ code: 'required', message: '' }, t.imageAlt, t);
    setFields(next);
    if (!file || Object.keys(next).length > 0) return;
    setBusy(true);
    try {
      onDone(await uploadImage(file), alt.trim());
    } catch (error) {
      if (error instanceof ApiError && error.status === 413) setFields({ file: formatTranslation(t.imageTooLarge, { max }) });
      else setFormError(errorText(error, t));
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="settings-modal image-modal" role="dialog" aria-modal="true" aria-labelledby="image-dialog-title" ref={dialogRef}>
        <header className="settings-modal-header">
          <h2 id="image-dialog-title">{title}</h2>
        </header>
        <form className="settings-scroll-region image-form" noValidate onSubmit={(event) => void submit(event)}>
          {!onAltOnly && <p className="field-help">{t.imageUnusedNote}</p>}
          {formError && <p className="error-note" role="alert">{formError}</p>}
          {!onAltOnly && (
            <FormField label={t.imageFile} error={fields.file} help={formatTranslation(t.imageFileHelp, { max })}>
              {(control) => (
                <input {...control} ref={fileRef} type="file" accept={UPLOAD_ACCEPT} required
                  onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
              )}
            </FormField>
          )}
          <TextField ref={altRef} label={t.imageAlt} value={alt} maxLength={ARTICLE_LIMITS.coverAlt.max} required error={fields.alt}
            help={t.imageAltHelp} onChange={(event) => setAlt(event.target.value)} />
          <div role="status">{busy && <p className="loading-note">{t.uploadingImage}</p>}</div>
          <div className="form-actions">
            <button className="button button-secondary" type="button" disabled={busy} onClick={onCancel}>{t.cancel}</button>
            <button className="button button-primary" type="submit" disabled={busy}>{confirmLabel}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
