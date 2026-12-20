import { useRef } from 'react';
import type { KeyboardEvent } from 'react';
import type { MemberSession } from '../lib/api';
import type { ArticleCounts } from '../lib/articles';
import { MODERATION_TABS, moderationTabs } from '../lib/pages';
import type { ModerationTab } from '../lib/pages';
import type { Translations } from '../translations';
import { formatTranslation } from '../translations';
import { DeletionRequestsPage, ReviewPage } from './ArticleLists';
import { CategoriesPanel } from './CategoriesPanel';
import { ShieldCheckIcon, XIcon } from './Icons';
import { useDialog } from './useDialog';

interface ModerationDialogProps {
  member: MemberSession;
  /** The tab to show; one the member's role does not allow shows their first one. */
  tab: ModerationTab;
  onTab: (tab: ModerationTab) => void;
  counts: ArticleCounts | null;
  translations: Translations;
  locale: string;
  offsetMinutes: number;
  publicUrl: string | null;
  /** Opens the write page; the dialog closes first. */
  onEdit: (id: string | null) => void;
  /** Something changed that the counts count. */
  onChanged: () => void;
  onClose: () => void;
}

/**
 * The Moderation dialog (#55, plan §15.2; A11Y-2): a tab for each queue the member's role allows (the review queue for
 * Editors, deletion requests and categories for Chief Editors), each with its count. The tabs follow the ARIA tabs
 * pattern: arrow keys, Home and End move between them and select the one they reach.
 */
export function ModerationDialog({ member, tab, onTab, counts, translations: t, onClose, ...listProps }: ModerationDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<ModerationTab, HTMLButtonElement | null>>>({});
  const tabs = moderationTabs(member.role);
  const shown = tabs.includes(tab) ? tab : tabs[0];
  // The selected tab takes focus when the dialog opens (its ref sets this before the dialog's first frame).
  const initialFocus = useRef<HTMLButtonElement | null>(null);
  useDialog(dialogRef, initialFocus, onClose);

  const labels: Record<ModerationTab, string> = { review: t.reviewQueue, deletions: t.deletionRequests, categories: t.categoriesHeading };
  const tabCount: Record<ModerationTab, number | null | undefined> = { review: counts?.review, deletions: counts?.deletionRequests, categories: null };
  const tabLabel = (name: ModerationTab) => {
    const count = tabCount[name];
    return count ? formatTranslation(t.countedLink, { label: labels[name], count }) : labels[name];
  };

  const select = (name: ModerationTab) => {
    onTab(name);
    tabRefs.current[name]?.focus();
  };
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!shown) return;
    const index = tabs.indexOf(shown);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(tabs[(next + tabs.length) % tabs.length]);
  };

  const list = { member, translations: t, embedded: true, ...listProps };
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div id="moderation-dialog" className="settings-modal moderation-modal" role="dialog" aria-modal="true"
        aria-labelledby="moderation-dialog-title" ref={dialogRef}>
        <header className="settings-modal-header">
          <div className="settings-modal-title">
            <ShieldCheckIcon className="settings-modal-icon static-icon" />
            <h2 id="moderation-dialog-title">{t.moderation}</h2>
          </div>
          <div className="modal-header-actions">
            <button className="button button-icon settings-close" type="button" onClick={onClose} aria-label={t.closeModeration}>
              <XIcon />
            </button>
          </div>
        </header>
        <div className="moderation-tabs" role="tablist" aria-label={t.moderation} onKeyDown={keyDown}>
          {MODERATION_TABS.filter((name) => tabs.includes(name)).map((name) => (
            <button key={name} ref={(element) => { tabRefs.current[name] = element; if (shown === name) initialFocus.current = element; }} id={`moderation-tab-${name}`}
              className="button button-secondary" type="button" role="tab" aria-selected={shown === name}
              aria-controls="moderation-panel" tabIndex={shown === name ? 0 : -1} onClick={() => onTab(name)}>
              {tabLabel(name)}
            </button>
          ))}
        </div>
        <div id="moderation-panel" className="settings-scroll-region" role="tabpanel"
          aria-labelledby={shown ? `moderation-tab-${shown}` : undefined}>
          {shown === 'review' && <ReviewPage key="queue" {...list} />}
          {shown === 'deletions' && <DeletionRequestsPage key="deletions" {...list} />}
          {shown === 'categories' && <CategoriesPanel translations={t} />}
        </div>
      </div>
    </div>
  );
}
