import { useRef } from 'react';
import type { ListFilters } from '../lib/articleList';
import type { Translations } from '../translations';
import { ChartIcon, XIcon } from './Icons';
import { StatsPanel } from './StatsPanel';
import { useDialog } from './useDialog';

interface StatsDialogProps {
  readerKey: string;
  translations: Translations;
  locale: string;
  /** Opens a search; the dialog closes first. */
  onSearch: (filters: ListFilters) => void;
  onOpenAuthor: (id: string) => void;
  /** Whether the reader's list has a Status filter: their links then ask for Published, which is what the counts count. */
  publishedOnly: boolean;
  onClose: () => void;
}

/** The Statistics dialog (#55, plan §15.2; A11Y-2): the former Statistics page. A count's link closes it and opens the articles it counts. */
export function StatsDialog({ onClose, ...panel }: StatsDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useDialog(dialogRef, closeRef, onClose);
  const t = panel.translations;
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div id="stats-dialog" className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="stats-dialog-title" ref={dialogRef}>
        <header className="settings-modal-header">
          <div className="settings-modal-title">
            <ChartIcon className="settings-modal-icon static-icon" />
            <h2 id="stats-dialog-title">{t.statsHeading}</h2>
          </div>
          <div className="modal-header-actions">
            <button ref={closeRef} className="button button-icon settings-close" type="button" onClick={onClose} aria-label={t.closeStats}>
              <XIcon />
            </button>
          </div>
        </header>
        <div className="settings-scroll-region">
          <StatsPanel {...panel} />
        </div>
      </div>
    </div>
  );
}
