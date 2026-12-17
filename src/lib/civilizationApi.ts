/**
 * The Admin's Civilizations tab calls (#11, plan §5.3, spec §10.10), through `apiRequest()` (FE-2), and the tab's
 * filtering, which needs no DOM: every entry with the sync's markers and status, Sync now, selecting and clearing
 * entries, and Mark all seen.
 */
import { apiRequest } from './client';
import { nameKey } from './validation';

export interface AdminCivilization {
  id: string;
  name: string;
  /** `seed`: the 44 affiliates a new installation starts with; `sync`: added by a sync; `manual`: added by hand. */
  source: 'seed' | 'sync' | 'manual';
  /** Offered by the article form. */
  selected: boolean;
  /** Still in the directory at the last sync. Never changes what is offered. */
  listed: boolean;
  isNew: boolean;
  lastSeenAt: string | null;
  /** An article names it, whatever its status: an entry added by hand can be deleted only while this is false. */
  inUse: boolean;
}

export interface CivilizationFetchStatus {
  available: boolean;
  sourceUrl: string | null;
  syncIntervalHours: number;
  running: boolean;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  added: number;
  marked: number;
  /** The last attempt's reason code (FET-6), or empty after a success. */
  lastError: string;
}

export interface CivilizationOverview {
  items: AdminCivilization[];
  fetch: CivilizationFetchStatus;
}

export interface CivilizationSyncResult {
  ok: boolean;
  error: string | null;
  entries: number;
  added: number;
  marked: number;
}

export const civilizationOverview = () => apiRequest<CivilizationOverview>('/api/admin/civilizations');

export const syncCivilizations = () => apiRequest<CivilizationSyncResult>('/api/admin/civilizations/sync', { method: 'POST' });

export const selectCivilizations = (ids: string[], selected: boolean) =>
  apiRequest<{ changed: number }>('/api/admin/civilizations/selection', { method: 'POST', json: { ids, selected } });

export const deleteAdminCivilization = (id: string) =>
  apiRequest<null>(`/api/admin/civilizations/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const markCivilizationsSeen = () => apiRequest<{ changed: number }>('/api/admin/civilizations/seen', { method: 'POST' });

export const CIVILIZATION_SHOWS = ['all', 'selected', 'unselected', 'new', 'unlisted'] as const;
export type CivilizationShow = (typeof CIVILIZATION_SHOWS)[number];

/** The entries a search shows: names containing the words as typed (ignoring case and spaces at either end), in list order. */
export function filterCivilizations(items: readonly AdminCivilization[], query: string, show: CivilizationShow): AdminCivilization[] {
  const key = nameKey(query);
  return items.filter((item) => {
    if (show === 'selected' && !item.selected) return false;
    if (show === 'unselected' && item.selected) return false;
    if (show === 'new' && !item.isNew) return false;
    if (show === 'unlisted' && item.listed) return false;
    return key === '' || nameKey(item.name).includes(key);
  });
}

/** The IDs a Select shown or Clear shown would change: only those not already in that state. */
export const idsToChange = (items: readonly AdminCivilization[], selected: boolean) =>
  items.filter((item) => item.selected !== selected).map((item) => item.id);

/** The reason code's translation key (FET-6): `http_<status>` keeps its status. */
export function fetchReason(code: string): {
  key: 'timeout' | 'network' | 'http' | 'too_large' | 'media_type' | 'invalid_text' | 'invalid_entries' | 'other';
  status?: string;
} {
  const http = /^http_(\d{3})$/.exec(code);
  if (http) return { key: 'http', status: http[1] };
  switch (code) {
    case 'timeout': case 'network': case 'too_large': case 'media_type': case 'invalid_text': case 'invalid_entries': return { key: code };
    default: return { key: 'other' };
  }
}
