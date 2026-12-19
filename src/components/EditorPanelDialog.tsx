import { useRef } from 'react';
import type { ReactNode } from 'react';
import { useDialog } from './useDialog';

interface EditorPanelDialogProps {
  id: string;
  title: string;
  doneLabel: string;
  /** The article's form is read-only, or busy saving. */
  disabled: boolean;
  onClose: () => void;
  children: ReactNode;
}

/**
 * The write page's Cover image and Article details (the editor bar's icons): the fields stay the form's own and change
 * it as they are edited, so the dialog has only **Done**. It is not a `<form>` and sits outside the article's form, so
 * Enter in a field never submits the article.
 */
export function EditorPanelDialog({ id, title, doneLabel, disabled, onClose, children }: EditorPanelDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialog(dialogRef, dialogRef, onClose);
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="settings-modal editor-panel-modal" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
        ref={dialogRef} tabIndex={-1}>
        <header className="settings-modal-header">
          <h2 id={`${id}-title`}>{title}</h2>
        </header>
        <div className="settings-scroll-region editor-panel-fields">
          <fieldset disabled={disabled}>{children}</fieldset>
          <div className="form-actions">
            <button className="button button-primary" type="button" onClick={onClose}>{doneLabel}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
