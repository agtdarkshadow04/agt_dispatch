import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { getCategories } from '../lib/articleApi';
import { IMPORT_LIMITS, importBases, isMarkdownName, planImport, readImportBytes, refusedPlan } from '../lib/articleImport';
import type { ImportNote, ImportPlan } from '../lib/articleImport';
import { formatReleaseDate, utcToday } from '../lib/articles';
import { ApiError } from '../lib/client';
import { errorText, fieldErrorText } from '../lib/errors';
import type { FieldError } from '../lib/errors';
import { createArticle, findSimilarArticles, getCivilizations } from '../lib/writingApi';
import type { Translations } from '../translations';
import { formatTranslation } from '../translations';
import { FormField } from './FormField';
import { useDialog } from './useDialog';

interface ImportDialogProps {
  translations: Translations;
  locale: string;
  /** The importer's security level: no suggested level above it. */
  maxLevel: number;
  /** `site.publicUrl`: this site's absolute upload links go back to `/uploads/…`. */
  publicUrl: string | null;
  /** After the dialog closes, with how many drafts were created. */
  onClose: (imported: number) => void;
}

/** A file read from the picker: its name (with the folder's path) and its text, or why it was not read. */
type ReadFile = { name: string; text: string } | { name: string; problem: ImportNote };

/** The outcome of one file once the import ran. */
type Outcome = { imported: true } | { imported: false; reasons: string[] };

/**
 * **Import Markdown files** (#33): the member picks `.md` files or a folder; the browser reads them (the server never
 * receives a file), shows what each becomes, and creates one draft of the member's per importable file through the
 * ordinary create route and its checks. Nothing is saved before **Import**, and nothing is ever published.
 */
export function ImportDialog({ translations: t, locale, maxLevel, publicUrl, onClose }: ImportDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [civilizations, setCivilizations] = useState<{ id: string; name: string }[]>([]);
  const [fallbackId, setFallbackId] = useState('');
  const [files, setFiles] = useState<ReadFile[] | null>(null);
  // Each pick gets a number; a pick that is still being read when another starts drops its results.
  const lastPick = useRef(0);
  const [duplicates, setDuplicates] = useState<Record<string, string[]>>({});
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const [status, setStatus] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const imported = outcomes?.filter((outcome) => outcome.imported).length ?? 0;
  const close = () => { if (!busy) onClose(imported); };
  useDialog(dialogRef, filesRef, close);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([getCategories(controller.signal), getCivilizations(controller.signal)]).then(([all, selected]) => {
      const active = all.filter((category) => category.active);
      setCategories(active);
      setFallbackId((current) => current || (active[0]?.id ?? ''));
      setCivilizations(selected);
    }).catch((error: unknown) => { if (!controller.signal.aborted) setProblem(errorText(error, t)); });
    return () => controller.abort();
  }, []);

  const fallback = categories.find((category) => category.id === fallbackId);
  const plans = useMemo<ImportPlan[]>(() => {
    if (!files || !fallback) return [];
    const context = {
      categories, civilizations, fallbackCategory: fallback, maxLevel, bases: importBases(publicUrl, window.location.origin), today: utcToday(),
    };
    return files.map((file) => ('text' in file ? planImport(file.name, file.text, context) : refusedPlan(file.name, file.problem)));
  }, [files, fallback, categories, civilizations, maxLevel, publicUrl]);

  // The duplicate check: articles the member can already see with the same title and release date.
  useEffect(() => {
    const controller = new AbortController();
    const keys = [...new Set(plans.flatMap((plan) => (plan.fields?.title ? [`${plan.fields.releaseDate}\n${plan.fields.title}`] : [])))];
    void (async () => {
      const found: Record<string, string[]> = {};
      for (const key of keys) {
        const [releaseDate, title] = key.split('\n');
        try {
          const items = await findSimilarArticles(title, releaseDate, controller.signal);
          if (items.length) found[key] = items.map((item) => item.title);
        } catch {
          // The check only adds a notice: without it the files still import.
          if (controller.signal.aborted) return;
        }
      }
      if (!controller.signal.aborted) setDuplicates(found);
    })();
    return () => controller.abort();
  }, [plans]);

  async function pick(event: ChangeEvent<HTMLInputElement>, folder: boolean) {
    const picked = [...(event.target.files ?? [])];
    event.target.value = '';
    if (!picked.length) return;
    const pickNumber = ++lastPick.current;
    setFiles(null);
    setStatus(t.importReading);
    setProblem('');
    setOutcomes(null);
    setDuplicates({});
    // From a folder, only Markdown files count; a picked file of another kind is listed as skipped.
    const candidates = folder ? picked.filter((file) => isMarkdownName(file.name)) : picked;
    const read: ReadFile[] = [];
    for (const [index, file] of candidates.entries()) {
      const name = file.webkitRelativePath || file.name;
      if (index >= IMPORT_LIMITS.files) read.push({ name, problem: { code: 'tooMany', params: { max: IMPORT_LIMITS.files } } });
      else if (!isMarkdownName(file.name)) read.push({ name, problem: { code: 'notMarkdown' } });
      else {
        const result = readImportBytes(new Uint8Array(await file.arrayBuffer()));
        read.push('text' in result ? { name, text: result.text } : { name, problem: result.problem });
      }
      if (pickNumber !== lastPick.current) return;
    }
    if (pickNumber !== lastPick.current) return;
    setFiles(read);
    setStatus(read.length ? '' : t.importNoMarkdown);
  }

  const labels: Record<string, string> = {
    title: t.fieldTitle, summary: t.fieldSummary, body: t.fieldBody, releaseDate: t.fieldReleaseDate, location: t.columnLocation,
    categoryId: t.columnCategory, civilizationId: t.fieldCivilization, suggestedLevel: t.fieldSuggestedLevel,
    coverUploadId: t.coverImage, coverUrl: t.coverUrl, coverAlt: t.imageAlt,
  };
  const fieldText = (error: FieldError) => (
    error.code === 'not_allowed' && (error.field === 'body' || error.field.startsWith('cover'))
      ? t.importOtherImage
      : fieldErrorText(error, labels[error.field] ?? error.field, t)
  );
  const noteText = (note: ImportNote) => formatTranslation(t[`import.${note.code}` as keyof Translations], note.params ?? {});
  const importable = plans.filter((plan) => plan.fields);

  async function runImport() {
    setBusy(true);
    setProblem('');
    const results: Outcome[] = [];
    for (const [index, plan] of plans.entries()) {
      setStatus(formatTranslation(t.importProgress, { done: index, total: plans.length }));
      if (!plan.fields) {
        results.push({ imported: false, reasons: [] });
        continue;
      }
      try {
        await createArticle(plan.fields);
        results.push({ imported: true });
      } catch (error) {
        const fields = error instanceof ApiError ? error.fields ?? [] : [];
        results.push({ imported: false, reasons: fields.length ? fields.map(fieldText) : [errorText(error, t)] });
      }
    }
    setOutcomes(results);
    setStatus(formatTranslation(t.importDone, { imported: results.filter((result) => result.imported).length, total: plans.length }));
    setBusy(false);
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="settings-modal import-modal" role="dialog" aria-modal="true" aria-labelledby="import-dialog-title" ref={dialogRef}>
        <header className="settings-modal-header">
          <h2 id="import-dialog-title">{t.importArticles}</h2>
        </header>
        <div className="settings-scroll-region">
          <p>{t.importIntro}</p>
          {problem && <p className="error-note" role="alert">{problem}</p>}
          {!outcomes && (
            <>
              <FormField label={t.importFiles} help={formatTranslation(t.importFilesHelp, { max: IMPORT_LIMITS.files })}>
                {(control) => (
                  <input {...control} ref={filesRef} type="file" multiple accept=".md,.markdown,text/markdown" disabled={busy}
                    onChange={(event) => void pick(event, false)} />
                )}
              </FormField>
              <FormField label={t.importFolder}>
                {(control) => (
                  <input {...control} type="file" disabled={busy} {...{ webkitdirectory: '' }} onChange={(event) => void pick(event, true)} />
                )}
              </FormField>
              {categories.length > 0 && (
                <FormField label={t.importFallbackCategory} help={t.importFallbackHelp}>
                  {(control) => (
                    <select {...control} value={fallbackId} disabled={busy} onChange={(event) => setFallbackId(event.target.value)}>
                      {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                    </select>
                  )}
                </FormField>
              )}
            </>
          )}
          <div role="status">{status && <p className="field-help">{status}</p>}</div>
          {plans.length > 0 && (
            <ul className="import-list" aria-label={t.importPreview}>
              {plans.map((plan, index) => {
                const outcome = outcomes?.[index];
                const ok = outcome ? outcome.imported : plan.fields !== null;
                const duplicate = plan.fields?.title ? duplicates[`${plan.fields.releaseDate}\n${plan.fields.title}`] : undefined;
                const category = categories.find((entry) => entry.id === plan.fields?.categoryId)?.name ?? '';
                return (
                  <li key={`${plan.name}-${index}`} className="import-file">
                    <p className="article-badges">
                      <span className={`status-pill ${ok ? 'status-draft' : 'status-rejected'}`}>
                        {outcome ? (outcome.imported ? t.importImported : t.importNotImported) : ok ? t.importWillImport : t.importNotImported}
                      </span>
                    </p>
                    <p className="import-file-name">{plan.name}</p>
                    {plan.fields && (
                      <p className="managed-meta">
                        <strong>{plan.fields.title || t.untitled}</strong>
                        {' · '}<time dateTime={plan.fields.releaseDate}>{formatReleaseDate(plan.fields.releaseDate, locale)}</time>
                        {' · '}{category}
                        {' · '}{formatTranslation(t.suggestedLevelValue, { level: plan.fields.suggestedLevel })}
                      </p>
                    )}
                    {(plan.problems.length > 0 || plan.fieldErrors.length > 0 || (outcome && !outcome.imported && outcome.reasons.length > 0)) && (
                      <ul className="import-problems">
                        {plan.problems.map((note, at) => <li key={`p${at}`}>{noteText(note)}</li>)}
                        {plan.fieldErrors.map((error, at) => <li key={`f${at}`}>{fieldText(error)}</li>)}
                        {outcome && !outcome.imported && outcome.reasons.map((reason, at) => <li key={`r${at}`}>{reason}</li>)}
                      </ul>
                    )}
                    {(plan.notices.length > 0 || duplicate) && (
                      <ul className="import-notices">
                        {duplicate && <li>{formatTranslation(t.importDuplicate, { title: duplicate[0] })}</li>}
                        {plan.notices.map((note, at) => <li key={`n${at}`}>{noteText(note)}</li>)}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="form-actions">
            <button className="button button-secondary" type="button" disabled={busy} onClick={close}>{outcomes ? t.importClose : t.cancel}</button>
            {!outcomes && (
              <button className="button button-primary" type="button" disabled={busy || importable.length === 0} onClick={() => void runImport()}>
                {formatTranslation(t.importConfirm, { count: importable.length })}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
