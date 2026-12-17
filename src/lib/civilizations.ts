/**
 * The AGT civilization directory's CSV (#11, plan §5.3, spec FET-3): read in memory with the RFC 4180 reader, the
 * `Civilization Name` column found by its header, every name checked with the rule a name typed by hand meets.
 * Shared with the server's sync; pure, no DOM.
 */
import { CsvSyntaxError, parseCsv } from './csv';
import { civilizationNameError, nameKey } from './validation';

/** The header of the directory's name column; other columns are ignored. */
export const DIRECTORY_NAME_HEADER = 'Civilization Name';

/** The most entries a directory may have: the real one has about 900 (2026-12). */
export const DIRECTORY_MAX_ENTRIES = 10_000;

export interface DirectoryEntry {
  name: string;
  /** `nameKey(name)`: NFC, lowercase. Entries are matched by it alone (FET-4). */
  key: string;
}

/**
 * The directory's entries in its order, or `null` when the text is not a directory: a CSV syntax error, no
 * `Civilization Name` column, an invalid name, or more than `DIRECTORY_MAX_ENTRIES` entries (FET-3: any bad entry
 * fails the whole fetch). Empty rows are skipped; a name listed twice is kept once.
 */
export function readCivilizationDirectory(text: string): DirectoryEntry[] | null {
  let rows: string[][];
  try {
    rows = parseCsv(text);
  } catch (error) {
    if (error instanceof CsvSyntaxError) return null;
    throw error;
  }
  const column = rows[0]?.findIndex((cell) => cell.trim() === DIRECTORY_NAME_HEADER) ?? -1;
  if (column < 0) return null;
  const entries: DirectoryEntry[] = [];
  const keys = new Set<string>();
  for (const row of rows.slice(1)) {
    if (row.every((cell) => cell.trim() === '')) continue;
    const raw = row[column] ?? '';
    if (civilizationNameError(raw)) return null;
    const name = raw.trim();
    const key = nameKey(name);
    if (keys.has(key)) continue;
    keys.add(key);
    entries.push({ name, key });
    if (entries.length > DIRECTORY_MAX_ENTRIES) return null;
  }
  return entries;
}
