import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CIVILIZATION_SHOWS, civilizationOverview, deleteAdminCivilization, fetchReason, filterCivilizations, idsToChange,
  markCivilizationsSeen, selectCivilizations, syncCivilizations,
} from '../lib/civilizationApi';
import type { AdminCivilization, CivilizationOverview, CivilizationShow } from '../lib/civilizationApi';
import { formatTranslation } from '../translations';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { errorMessage, useAdmin } from './context';
import type { AdminTranslations } from './i18n';
import { LogTime, TimesShownIn } from './LogShared';

type Notice = { error: boolean; text: string };

const SHOW_LABELS: Record<CivilizationShow, keyof AdminTranslations> = {
  all: 'civShowAll', selected: 'civShowSelected', unselected: 'civShowUnselected', new: 'civShowNew', unlisted: 'civShowUnlisted',
};

function reasonText(t: AdminTranslations, code: string): string {
  const reason = fetchReason(code);
  switch (reason.key) {
    case 'timeout': return t.civReasonTimeout;
    case 'network': return t.civReasonNetwork;
    case 'http': return formatTranslation(t.civReasonHttp, { status: reason.status ?? '' });
    case 'too_large': return t.civReasonTooLarge;
    case 'media_type': return t.civReasonMediaType;
    case 'invalid_text': return t.civReasonInvalidText;
    case 'invalid_entries': return t.civReasonInvalidEntries;
    default: return formatTranslation(t.civReasonOther, { code });
  }
}

/**
 * The Civilizations tab (#11, plan §5.3, spec §10.10): which entries of the AGT civilization directory the article
 * form offers, the sync's markers (New, No longer listed), Sync now and the sync's status (FET-6). A sync never
 * changes what is offered: only the Admin's choices here do.
 */
export function CivilizationsPanel() {
  const admin = useAdmin();
  const { t } = admin;
  const [overview, setOverview] = useState<CivilizationOverview | null>(null);
  const [loadError, setLoadError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<Notice | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<CivilizationShow>('all');
  const [bulk, setBulk] = useState<{ selected: boolean; ids: string[] } | null>(null);
  const [deleting, setDeleting] = useState<AdminCivilization | null>(null);
  const listHeadingRef = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);

  // A checkbox shows its new state before its request commits. A list read while one is in flight may predate it, so
  // it is dropped, and the list is read again once every change has settled.
  const changes = useRef({ pending: 0, epoch: 0, reload: false });

  const load = useCallback(async function load(): Promise<void> {
    const epoch = changes.current.epoch;
    try {
      const next = await civilizationOverview();
      if (changes.current.pending > 0 || changes.current.epoch !== epoch) {
        // Read again once nothing is pending: now if every change has settled, else when the last one does.
        if (changes.current.pending > 0) changes.current.reload = true;
        else void load();
        return;
      }
      setOverview(next);
      setLoadError('');
    } catch (caught) {
      setLoadError(errorMessage(caught, admin));
    }
  }, [admin]);

  useEffect(() => { void load(); }, [load]);

  const items = overview?.items ?? [];
  const shown = useMemo(() => filterCivilizations(items, query, show), [items, query, show]);
  const counts = useMemo(() => ({
    total: items.length,
    selected: items.filter((item) => item.selected).length,
    fresh: items.filter((item) => item.isNew).length,
    unlisted: items.filter((item) => !item.listed).length,
  }), [items]);

  const patch = (ids: readonly string[], selected: boolean) => setOverview((current) => current && ({
    ...current,
    items: current.items.map((item) => (ids.includes(item.id) ? { ...item, selected, isNew: false } : item)),
  }));

  async function sync() {
    setSyncing(true);
    setSyncNotice(null);
    try {
      const result = await syncCivilizations();
      setSyncNotice(result.ok
        ? { error: false, text: formatTranslation(t.civSynced, { entries: result.entries, added: result.added, marked: result.marked }) }
        : { error: true, text: formatTranslation(t.civSyncFailed, { reason: reasonText(t, result.error ?? '') }) });
    } catch (caught) {
      setSyncNotice({ error: true, text: errorMessage(caught, admin) });
    } finally {
      setSyncing(false);
      void load();
    }
  }

  async function toggle(item: AdminCivilization, selected: boolean) {
    const state = changes.current;
    state.pending += 1;
    state.epoch += 1;
    patch([item.id], selected);
    try {
      await selectCivilizations([item.id], selected);
      setNotice({ error: false, text: formatTranslation(selected ? t.civOffered : t.civNotOffered, { name: item.name }) });
    } catch (caught) {
      patch([item.id], item.selected);
      setNotice({ error: true, text: errorMessage(caught, admin) });
      state.reload = true;
    } finally {
      state.pending -= 1;
      state.epoch += 1;
      if (state.pending === 0 && state.reload) {
        state.reload = false;
        void load();
      }
    }
  }

  async function applyBulk(selected: boolean, ids: string[]) {
    setBulk(null);
    setBusy(true);
    try {
      const { changed } = await selectCivilizations(ids, selected);
      setNotice({ error: false, text: formatTranslation(selected ? t.civBulkSelected : t.civBulkCleared, { count: changed }) });
    } catch (caught) {
      setNotice({ error: true, text: errorMessage(caught, admin) });
    } finally {
      setBusy(false);
      void load();
    }
  }

  /** Deletes an entry added by hand that no article names; its button is gone afterwards, so focus goes to the list's heading. */
  async function remove(item: AdminCivilization) {
    setDeleting(null);
    setBusy(true);
    try {
      await deleteAdminCivilization(item.id);
      setNotice({ error: false, text: formatTranslation(t.civDeleted, { name: item.name }) });
    } catch (caught) {
      setNotice({ error: true, text: errorMessage(caught, admin) });
    } finally {
      setBusy(false);
      listHeadingRef.current?.focus();
      void load();
    }
  }

  async function markSeen() {
    setBusy(true);
    try {
      const { changed } = await markCivilizationsSeen();
      setNotice({ error: false, text: formatTranslation(t.civMarkedSeen, { count: changed }) });
    } catch (caught) {
      setNotice({ error: true, text: errorMessage(caught, admin) });
    } finally {
      setBusy(false);
      void load();
    }
  }

  const fetch = overview?.fetch;
  const toSelect = idsToChange(shown, true);
  const toClear = idsToChange(shown, false);

  return (
    <div className="admin-stack">
      <section className="admin-panel" aria-labelledby="civilizations-title">
        <h2 id="civilizations-title">{t.tabCivilizations}</h2>
        <p>{t.civIntro}</p>
        {loadError && <p className="error-note" role="alert">{loadError}</p>}
        {!overview && !loadError && <p className="loading-note" role="status">{t.loading}</p>}
        {fetch && (
          <>
            {fetch.available ? (
              <>
                <p className="civilization-source">{t.civSource} <code>{fetch.sourceUrl}</code></p>
                <p>{fetch.syncIntervalHours > 0
                  ? formatTranslation(t.civScheduleEvery, { hours: fetch.syncIntervalHours })
                  : t.civScheduleManual}</p>
              </>
            ) : <p className="admin-notice">{t.civSyncOff}</p>}
            {fetch.lastAttemptAt === null ? <p>{t.civNeverSynced}</p> : (
              <>
                <TimesShownIn />
                <p>{t.civLastAttempt} <LogTime value={fetch.lastAttemptAt} /></p>
                {fetch.lastError
                  ? <p className="admin-notice danger">{formatTranslation(t.civLastFailed, { reason: reasonText(t, fetch.lastError) })}</p>
                  : null}
                {fetch.lastSuccessAt && (
                  <p>
                    {t.civLastSuccess} <LogTime value={fetch.lastSuccessAt} />{' '}
                    {formatTranslation(t.civLastCounts, { added: fetch.added, marked: fetch.marked })}
                  </p>
                )}
              </>
            )}
            {fetch.running && !syncing && <p>{t.civRunning}</p>}
          </>
        )}
        <div className="form-actions">
          <button className="button button-primary" type="button" disabled={!fetch?.available || fetch.running || syncing}
            onClick={() => void sync()}>
            {syncing ? t.civSyncing : t.civSyncNow}
          </button>
          <button className="button button-secondary" type="button" onClick={() => void load()}>{t.civRefresh}</button>
        </div>
        <div role="status">{syncNotice && !syncNotice.error && <p className="success-note">{syncNotice.text}</p>}</div>
        {syncNotice?.error && <p className="error-note" role="alert">{syncNotice.text}</p>}
      </section>

      {overview && (
        <section className="admin-panel" aria-labelledby="civilizations-list-title">
          <h3 id="civilizations-list-title" ref={listHeadingRef} tabIndex={-1}>{t.civListTitle}</h3>
          <p>{t.civListIntro}</p>
          <p>{formatTranslation(t.civCounts, counts)}</p>
          <div className="admin-toolbar" role="search">
            <label className="field">
              <span>{t.civSearch}</span>
              <input type="search" value={query} maxLength={100} onChange={(change) => setQuery(change.target.value)} />
            </label>
            <label className="field">
              <span>{t.civShow}</span>
              <select value={show} onChange={(change) => setShow(change.target.value as CivilizationShow)}>
                {CIVILIZATION_SHOWS.map((value) => <option key={value} value={value}>{t[SHOW_LABELS[value]]}</option>)}
              </select>
            </label>
          </div>
          <p>{formatTranslation(t.civShowing, { shown: shown.length, total: items.length })}</p>
          <div className="form-actions">
            <button className="button button-secondary" type="button" disabled={busy || toSelect.length === 0}
              onClick={() => setBulk({ selected: true, ids: toSelect })}>
              {formatTranslation(t.civSelectShown, { count: toSelect.length })}
            </button>
            <button className="button button-secondary" type="button" disabled={busy || toClear.length === 0}
              onClick={() => setBulk({ selected: false, ids: toClear })}>
              {formatTranslation(t.civClearShown, { count: toClear.length })}
            </button>
            <button className="button button-secondary" type="button" disabled={busy || counts.fresh === 0} onClick={() => void markSeen()}>
              {t.civMarkSeen}
            </button>
          </div>
          <div role="status">{notice && !notice.error && <p className="success-note">{notice.text}</p>}</div>
          {notice?.error && <p className="error-note" role="alert">{notice.text}</p>}
          {shown.length === 0 ? <p className="empty-note">{t.civEmpty}</p> : (
            <ul className="civilization-list">
              {shown.map((item) => (
                <li key={item.id} className="civilization-row">
                  <label className="admin-checkbox">
                    <input type="checkbox" checked={item.selected} disabled={busy}
                      onChange={(change) => void toggle(item, change.target.checked)} />
                    <span className="civilization-name">{item.name}</span>
                  </label>
                  {(item.isNew || !item.listed || item.source === 'manual') && (
                    <span className="civilization-markers">
                      {item.isNew && <span className="status-pill pending">{t.civNew}</span>}
                      {!item.listed && <span className="status-pill rejected">{t.civUnlisted}</span>}
                      {item.source === 'manual' && <span className="status-pill unpublished">{t.civManual}</span>}
                    </span>
                  )}
                  {item.source === 'manual' && !item.inUse && (
                    <button className="button danger civilization-delete" type="button" disabled={busy} onClick={() => setDeleting(item)}>
                      {t.civDelete}<span className="sr-only"> {item.name}</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {deleting && (
        <ConfirmDialog
          title={formatTranslation(t.civDeleteTitle, { name: deleting.name })}
          text={t.civDeleteText}
          confirmLabel={t.civDelete}
          cancelLabel={t.cancel}
          onConfirm={() => void remove(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}

      {bulk && (
        <ConfirmDialog
          title={bulk.selected ? t.civConfirmSelectTitle : t.civConfirmClearTitle}
          text={formatTranslation(bulk.selected ? t.civConfirmSelect : t.civConfirmClear, { count: bulk.ids.length })}
          confirmLabel={bulk.selected ? t.civConfirmSelectButton : t.civConfirmClearButton}
          cancelLabel={t.cancel}
          tone={bulk.selected ? 'primary' : 'danger'}
          onConfirm={() => void applyBulk(bulk.selected, bulk.ids)}
          onCancel={() => setBulk(null)}
        />
      )}
    </div>
  );
}
