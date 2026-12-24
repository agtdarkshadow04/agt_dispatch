import { useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { XIcon } from './Icons';
import { useDialog } from './useDialog';

interface PanelDialogProps {
  id: string;
  title: string;
  /** The icon beside the title, decorative. */
  icon?: ReactNode;
  closeLabel: string;
  onClose: () => void;
  /** Takes focus when the dialog opens; the close button otherwise. */
  initialFocus?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}

/**
 * A dialog of the header's or the article list's (#55, A11Y-2, `useDialog`): the settings dialog's frame, a title
 * with a close button, and a scrolling body. Categories, Filters and an article's Details use it.
 */
export function PanelDialog({ id, title, icon, closeLabel, onClose, initialFocus, className, children }: PanelDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useDialog(dialogRef, initialFocus ?? closeRef, onClose);
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div id={id} className={`settings-modal${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} ref={dialogRef}>
        <header className="settings-modal-header">
          <div className="settings-modal-title">
            {icon}
            <h2 id={`${id}-title`}>{title}</h2>
          </div>
          <div className="modal-header-actions">
            <button ref={closeRef} className="button button-icon settings-close" type="button" onClick={onClose} aria-label={closeLabel}>
              <XIcon />
            </button>
          </div>
        </header>
        <div className="settings-scroll-region">{children}</div>
      </div>
    </div>
  );
}
