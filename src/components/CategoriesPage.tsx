import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { ManagedCategory } from '../lib/articles';
import {
  createCategory, createCivilization, deleteCivilization, getManagedCategories, getManualCivilizations, reorderCategories, updateCategory,
} from '../lib/articleApi';
import type { ManualCivilization } from '../lib/articleApi';
import { ApiError } from '../lib/client';
import { errorText, fieldErrorText } from '../lib/errors';
import { categoryNameError, civilizationNameError } from '../lib/validation';
import { formatTranslation } from '../translations';
import type { Translations } from '../translations';
import { ConfirmDialog } from './ConfirmDialog';
import { NavLink } from './NavLink';
import { TextField } from './TextField';

interface CategoriesPageProps {
  translations: Translations;
  onHome: () => void;
}

/**
 * Category management for Chief Editors (`?page=categories`, plan §5.3): add, rename, reorder, retire and restore;
 * adding a civilization the directory lacks, offered at once, and deleting one added by hand that no article names. The
 * server decides who may (`403 forbidden`); every category change carries the category's version (`409 conflict`).
 */
export function CategoriesPage({ translations, onHome }: CategoriesPageProps) {
  const [categories, setCategories] = useState<ManagedCategory[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [newName, setNewName] = useState('');
  const [newNameError, setNewNameError] = useState('');
  const [civilizationName, setCivilizationName] = useState('');
  const [civilizationError, setCivilizationError] = useState('');
  const [manual, setManual] = useState<ManualCivilization[] | null>(null);
  const [deleting, setDeleting] = useState<ManualCivilization | null>(null);
  const manualHeadingRef = useRef<HTMLHeadingElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editError, setEditError] = useState('');
  const [busy, setBusy] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // After a move, the moved category's button to focus once the list is enabled again: while the request runs every
  // move button is disabled, which drops their focus, and a disabled button cannot take it back.
  const pendingFocus = useRef<{ id: string; by: -1 | 1 } | null>(null);
  const label = translations.categoryName;

  useEffect(() => {
    const pending = pendingFocus.current;
    if (busy || !pending) return;
    pendingFocus.current = null;
    // Keep focus on the moved category's button in its new place, or the other one at the ends.
    const button = (direction: 'up' | 'down') => document.getElementById(`move-${direction}-${pending.id}`) as HTMLButtonElement | null;
    const target = button(pending.by < 0 ? 'up' : 'down');
    (target && !target.disabled ? target : button(pending.by < 0 ? 'down' : 'up'))?.focus();
  }, [busy, categories]);

  useEffect(() => {
    headingRef.current?.focus();
    const controller = new AbortController();
    getManagedCategories(controller.signal).then(setCategories).catch((caught: unknown) => {
      if (!controller.signal.aborted) setLoadError(errorText(caught, translations));
    });
    getManualCivilizations(controller.signal).then(setManual).catch((caught: unknown) => {
      if (!controller.signal.aborted) setLoadError(errorText(caught, translations));
    });
    return () => controller.abort();
  }, []);

  /** A failed change: field errors go to their field; a conflict reloads the list and says so. */
  async function failed(caught: unknown, showFieldError: (text: string) => void) {
    if (caught instanceof ApiError && caught.fields?.length) {
      showFieldError(fieldErrorText(caught.fields[0], label, translations));
      return;
    }
    if (caught instanceof ApiError && caught.status === 409) {
      setError(translations.categoriesReloaded);
      setCategories(await getManagedCategories().catch(() => categories));
      return;
    }
    setError(errorText(caught, translations));
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setStatus('');
    setError('');
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    const problem = categoryNameError(newName);
    if (problem) {
      setNewNameError(fieldErrorText(problem, label, translations));
      return;
    }
    setNewNameError('');
    void run(async () => {
      try {
        const created = await createCategory(newName);
        setCategories((current) => [...(current ?? []), created]);
        setNewName('');
        setStatus(formatTranslation(translations.categoryAdded, { name: created.name }));
      } catch (caught) {
        await failed(caught, setNewNameError);
      }
    });
  }

  function addCivilization(event: FormEvent) {
    event.preventDefault();
    const problem = civilizationNameError(civilizationName);
    if (problem) {
      setCivilizationError(fieldErrorText(problem, translations.civilizationNameLabel, translations));
      return;
    }
    setCivilizationError('');
    void run(async () => {
      try {
        const created = await createCivilization(civilizationName);
        setCivilizationName('');
        setStatus(formatTranslation(translations.civilizationAdded, { name: created.name }));
        setManual(await getManualCivilizations().catch(() => manual));
      } catch (caught) {
        if (caught instanceof ApiError && caught.fields?.length) {
          setCivilizationError(fieldErrorText(caught.fields[0], translations.civilizationNameLabel, translations));
        } else {
          setError(errorText(caught, translations));
        }
      }
    });
  }

  /** Deletes a civilization added by hand; a refusal (an article named it meanwhile) reloads the list. */
  function removeCivilization(civilization: ManualCivilization) {
    setDeleting(null);
    void run(async () => {
      try {
        await deleteCivilization(civilization.id);
        setManual((current) => (current ?? []).filter((item) => item.id !== civilization.id));
        setStatus(formatTranslation(translations.civilizationDeleted, { name: civilization.name }));
      } catch (caught) {
        setError(errorText(caught, translations));
        setManual(await getManualCivilizations().catch(() => manual));
      }
      // The button is gone: focus goes to the list's heading.
      manualHeadingRef.current?.focus();
    });
  }

  function replace(updated: ManagedCategory) {
    setCategories((current) => (current ?? []).map((category) => category.id === updated.id ? updated : category));
  }

  function rename(event: FormEvent, category: ManagedCategory) {
    event.preventDefault();
    const problem = categoryNameError(editName);
    if (problem) {
      setEditError(fieldErrorText(problem, label, translations));
      return;
    }
    void run(async () => {
      try {
        const updated = await updateCategory(category, { name: editName, active: category.active });
        replace(updated);
        setEditing(null);
        setStatus(formatTranslation(translations.categorySaved, { name: updated.name }));
      } catch (caught) {
        await failed(caught, setEditError);
      }
    });
  }

  function toggleActive(category: ManagedCategory) {
    void run(async () => {
      try {
        const updated = await updateCategory(category, { name: category.name, active: !category.active });
        replace(updated);
        setStatus(formatTranslation(updated.active ? translations.categoryRestored : translations.categoryRetiredStatus, { name: updated.name }));
      } catch (caught) {
        await failed(caught, setError);
      }
    });
  }

  function move(index: number, by: -1 | 1) {
    if (!categories) return;
    const ids = categories.map((category) => category.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    const moved = categories[index];
    void run(async () => {
      try {
        setCategories(await reorderCategories(ids));
        setStatus(formatTranslation(translations.categoryMoved, { name: moved.name, position: index + by + 1 }));
        pendingFocus.current = { id: moved.id, by };
      } catch (caught) {
        await failed(caught, setError);
      }
    });
  }

  return (
    <section className="categories-page" aria-labelledby="categories-heading">
      <p><NavLink href="/" onNavigate={onHome} className="back-link">{translations.backToFrontPage}</NavLink></p>
      <div className="intro">
        <h1 id="categories-heading" ref={headingRef} tabIndex={-1}>{translations.categoriesHeading}</h1>
        <p>{translations.categoriesIntro}</p>
      </div>
      <div role="status">{status && <p className="success-note">{status}</p>}</div>
      {error && <p className="error-note" role="alert">{error}</p>}
      {loadError && <p className="error-note" role="alert">{loadError}</p>}
      {!categories && !loadError && <p className="loading-note" role="status">{translations.loadingCategories}</p>}

      {categories && (
        <>
          <ol className="category-list">
            {categories.map((category, index) => (
              <li key={category.id} className={category.active ? 'category-row' : 'category-row retired'}>
                {editing === category.id ? (
                  <form className="category-rename" onSubmit={(event) => rename(event, category)} noValidate>
                    <TextField
                      label={formatTranslation(translations.renameCategoryLabel, { name: category.name })}
                      value={editName}
                      onChange={(event) => setEditName(event.target.value)}
                      error={editError || undefined}
                      autoFocus
                      required
                    />
                    <div className="form-actions">
                      <button className="button button-primary" type="submit" disabled={busy}>{translations.saveCategory}</button>
                      <button className="button button-secondary" type="button" onClick={() => setEditing(null)}>{translations.cancel}</button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className="category-info">
                      <span className="category-name">{category.name}</span>
                      <span className="category-count">{formatTranslation(translations.categoryArticleCount, { count: category.articles })}</span>
                      {!category.active && <span className="category-badge">{translations.categoryRetired}</span>}
                    </div>
                    <div className="category-actions">
                      <button
                        id={`move-up-${category.id}`} className="button button-secondary" type="button" disabled={busy || index === 0}
                        onClick={() => move(index, -1)} aria-label={formatTranslation(translations.moveCategoryUp, { name: category.name })}
                      >↑</button>
                      <button
                        id={`move-down-${category.id}`} className="button button-secondary" type="button" disabled={busy || index === categories.length - 1}
                        onClick={() => move(index, 1)} aria-label={formatTranslation(translations.moveCategoryDown, { name: category.name })}
                      >↓</button>
                      <button
                        className="button button-secondary" type="button" disabled={busy}
                        onClick={() => { setEditing(category.id); setEditName(category.name); setEditError(''); }}
                      >{translations.renameCategory}<span className="sr-only"> {category.name}</span></button>
                      <button className="button button-secondary" type="button" disabled={busy} onClick={() => toggleActive(category)}>
                        {category.active ? translations.retireCategory : translations.restoreCategory}
                        <span className="sr-only"> {category.name}</span>
                      </button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ol>

          <form className="category-add" onSubmit={add} noValidate>
            <h2>{translations.newCategory}</h2>
            <TextField
              label={label}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              error={newNameError || undefined}
              required
            />
            <div className="form-actions">
              <button className="button button-primary" type="submit" disabled={busy}>{translations.addCategory}</button>
            </div>
          </form>

          <form className="category-add" onSubmit={addCivilization} noValidate>
            <h2>{translations.newCivilization}</h2>
            <p>{translations.civilizationAddIntro}</p>
            <TextField
              label={translations.civilizationNameLabel}
              value={civilizationName}
              onChange={(event) => setCivilizationName(event.target.value)}
              error={civilizationError || undefined}
              required
            />
            <div className="form-actions">
              <button className="button button-primary" type="submit" disabled={busy}>{translations.addCivilization}</button>
            </div>
          </form>

          {manual && (
            <section className="category-add" aria-labelledby="manual-civilizations-heading">
              <h2 id="manual-civilizations-heading" ref={manualHeadingRef} tabIndex={-1}>{translations.manualCivilizationsHeading}</h2>
              <p>{translations.manualCivilizationsIntro}</p>
              {manual.length === 0 ? <p className="empty-note">{translations.manualCivilizationsEmpty}</p> : (
                <ul className="category-list">
                  {manual.map((civilization) => (
                    <li key={civilization.id} className="category-row">
                      <div className="category-info">
                        <span className="category-name">{civilization.name}</span>
                        {!civilization.selected && <span className="category-badge">{translations.civilizationNotOfferedBadge}</span>}
                        {civilization.inUse && <span className="category-badge">{translations.civilizationInUseBadge}</span>}
                      </div>
                      {!civilization.inUse && (
                        <div className="category-actions">
                          <button className="button danger" type="button" disabled={busy} onClick={() => setDeleting(civilization)}>
                            {translations.deleteCivilization}<span className="sr-only"> {civilization.name}</span>
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
      {deleting && (
        <ConfirmDialog
          title={formatTranslation(translations.deleteCivilizationTitle, { name: deleting.name })}
          text={translations.deleteCivilizationText}
          confirmLabel={translations.deleteCivilization}
          cancelLabel={translations.cancel}
          onConfirm={() => removeCivilization(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}
    </section>
  );
}
