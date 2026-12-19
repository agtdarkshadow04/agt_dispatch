import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { BUTTON_ALIGNMENTS, BUTTON_STYLES, BUTTON_TEXT_MAX, buttonInputErrors, buttonMarkdown } from '../lib/buttons';
import type { ButtonAlignment, ButtonStyle } from '../lib/buttons';
import { fieldErrorText } from '../lib/errors';
import type { Translations } from '../translations';
import { TextField } from './TextField';
import { useDialog } from './useDialog';

interface ButtonDialogProps {
  translations: Translations;
  /** The Markdown of the button, `[Text](https://… "button:<style>")` or `"button:<style>:<alignment>"`, to put into the text. */
  onDone: (markdown: string) => void;
  onCancel: () => void;
}

/**
 * Insert button (#34): the button's text, its address, its style and its alignment (#47), checked in the browser with
 * the URL rule every link follows (FE-6, SEC-13), with a preview of both. It writes an ordinary Markdown link whose
 * title names the style and, unless centred, the alignment; the renderer shows it as a button.
 */
export function ButtonDialog({ translations: t, onDone, onCancel }: ButtonDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [style, setStyle] = useState<ButtonStyle>('primary');
  const [align, setAlign] = useState<ButtonAlignment>('center');
  const [fields, setFields] = useState<{ text?: string; url?: string }>({});
  useDialog(dialogRef, textRef, onCancel);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors = buttonInputErrors({ text, url });
    setFields({
      text: errors.text && fieldErrorText({ code: errors.text, message: '', params: { max: BUTTON_TEXT_MAX } }, t.buttonText, t),
      url: errors.url && fieldErrorText({ code: errors.url, message: '' }, t.buttonUrl, t),
    });
    if (errors.text || errors.url) return;
    onDone(buttonMarkdown(text, url, style, align));
  }

  const previewClass = style === 'subtle' ? 'markdown-button markdown-button-subtle' : `markdown-button button button-${style}`;
  const previewText = text.replace(/\s+/g, ' ').trim() || t.buttonText;

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <div className="settings-modal image-modal" role="dialog" aria-modal="true" aria-labelledby="button-dialog-title" ref={dialogRef}>
        <header className="settings-modal-header">
          <h2 id="button-dialog-title">{t.insertButton}</h2>
        </header>
        <form className="settings-scroll-region image-form" noValidate onSubmit={submit}>
          <p className="field-help">{t.buttonHelp}</p>
          <TextField ref={textRef} label={t.buttonText} value={text} maxLength={BUTTON_TEXT_MAX} required error={fields.text}
            onChange={(event) => setText(event.target.value)} />
          <TextField label={t.buttonUrl} value={url} type="url" inputMode="url" required error={fields.url}
            help={t.buttonUrlHelp} onChange={(event) => setUrl(event.target.value)} />
          <fieldset className="button-style-choices">
            <legend>{t.buttonStyle}</legend>
            {BUTTON_STYLES.map((value) => (
              <label key={value} className="check-field">
                <input type="radio" name="button-style" value={value} checked={style === value} onChange={() => setStyle(value)} />
                <span>{t[`buttonStyle.${value}`]}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="button-style-choices" aria-describedby="button-align-help">
            <legend>{t.buttonAlignment}</legend>
            {BUTTON_ALIGNMENTS.map((value) => (
              <label key={value} className="check-field">
                <input type="radio" name="button-align" value={value} checked={align === value} onChange={() => setAlign(value)} />
                <span>{t[`buttonAlign.${value}`]}</span>
              </label>
            ))}
            <small id="button-align-help" className="field-help button-align-help">{t.buttonAlignmentHelp}</small>
          </fieldset>
          <figure className={align === 'center' ? 'button-preview' : `button-preview button-preview-${align}`} aria-labelledby="button-preview-label">
            <figcaption id="button-preview-label" className="sr-only">{t.buttonPreview}</figcaption>
            <span className={previewClass}>{previewText}</span>
          </figure>
          <div className="form-actions">
            <button className="button button-secondary" type="button" onClick={onCancel}>{t.cancel}</button>
            <button className="button button-primary" type="submit">{t.insertButton}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
