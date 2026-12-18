import { useEffect, useRef, useState } from 'react';
import { getCategories } from '../lib/articleApi';
import type { Category } from '../lib/articles';
import { isAbortError } from '../lib/client';
import { EMBED_MAX_COUNT, EMBED_THEMES, embedCode, embedHeight, embedOptions, embedSites, embedUrl } from '../lib/embed';
import type { EmbedOptions, EmbedTheme } from '../lib/embed';
import { LOCALES, formatTranslation, getTranslations } from '../translations';
import type { Locale, Translations } from '../translations';
import { FormField } from './FormField';
import { ExternalLinkIcon } from './Icons';
import { useDialog } from './useDialog';

interface EmbedDialogProps {
  translations: Translations;
  locale: Locale;
  /** `site.publicUrl`; the page's own origin without it. */
  publicUrl: string | null;
  /** `embed.allowedOrigins`, from the public settings. */
  origins: string[];
  onClose: () => void;
}

const THEME_LABELS: Record<EmbedTheme, 'embedThemeDark' | 'embedThemeTransparent'> = {
  dark: 'embedThemeDark', transparent: 'embedThemeTransparent',
};

/**
 * Embed headlines (#36, plan §8): the embed's options as a form, the `<iframe>` code they make, **Copy code** and
 * **Open preview** (the embed in a new tab: Dispatch itself may not frame it, EMB-2), and the sites where the code
 * works. The code is built in the browser by `src/lib/embed.ts`, which the embed reads its options with.
 */
export function EmbedDialog({ translations: t, locale, publicUrl, origins, onClose }: EmbedDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const countRef = useRef<HTMLSelectElement>(null);
  const codeRef = useRef<HTMLTextAreaElement>(null);
  const [options, setOptions] = useState<EmbedOptions>(() => embedOptions(''));
  const [categories, setCategories] = useState<Category[]>([]);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  useDialog(dialogRef, countRef, onClose);

  useEffect(() => {
    const controller = new AbortController();
    // Without the categories the dialog still offers every category.
    getCategories(controller.signal)
      .then((items) => setCategories(items.filter((category) => category.active)))
      .catch((error: unknown) => { if (!isAbortError(error)) setCategories([]); });
    return () => controller.abort();
  }, []);

  const change = (patch: Partial<EmbedOptions>) => {
    setOptions((current) => ({ ...current, ...patch }));
    setMessage(null);
  };
  const url = embedUrl(options, publicUrl, window.location.origin);
  const title = getTranslations(options.lang ?? locale).embedFrameTitle;
  const code = embedCode(url, title, embedHeight(options));

  const sites = embedSites(origins);
  const where = sites === 'any'
    ? t.embedWorksAnywhere
    : formatTranslation(t.embedWorksOn, {
      sites: new Intl.ListFormat(locale, { type: 'conjunction' }).format(sites.map((site) => (
        site.kind === 'site' ? site.host
          : formatTranslation(site.kind === 'subdomains' ? t.embedSubdomains : t.embedSiteAndSubdomains, { site: site.host })
      ))),
    });

  async function copy() {
    setMessage(null);
    try {
      await navigator.clipboard.writeText(code);
      setMessage({ text: t.codeCopied, error: false });
    } catch {
      codeRef.current?.select();
      setMessage({ text: t.codeCopyFailed, error: true });
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="settings-modal embed-modal" role="dialog" aria-modal="true" aria-labelledby="embed-dialog-title" ref={dialogRef}>
        <header className="settings-modal-header">
          <h2 id="embed-dialog-title">{t.embedHeadlines}</h2>
        </header>
        <div className="settings-scroll-region embed-form">
          <p className="field-help">{t.embedIntro}</p>
          <p className="embed-where">{where}</p>
          <div className="embed-options">
            <FormField label={t.embedCount}>
              {(control) => (
                <select {...control} ref={countRef} value={options.count} onChange={(event) => change({ count: Number(event.target.value) })}>
                  {Array.from({ length: EMBED_MAX_COUNT }, (_, index) => index + 1).map((count) => (
                    <option key={count} value={count}>{count}</option>
                  ))}
                </select>
              )}
            </FormField>
            <FormField label={t.columnCategory}>
              {(control) => (
                <select {...control} value={options.category ?? ''} onChange={(event) => change({ category: event.target.value || null })}>
                  <option value="">{t.embedEveryCategory}</option>
                  {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                </select>
              )}
            </FormField>
            <FormField label={t.embedTheme} help={t.embedThemeHelp}>
              {(control) => (
                <select {...control} value={options.theme} onChange={(event) => change({ theme: event.target.value as EmbedTheme })}>
                  {EMBED_THEMES.map((theme) => <option key={theme} value={theme}>{t[THEME_LABELS[theme]]}</option>)}
                </select>
              )}
            </FormField>
            <FormField label={t.embedLanguage}>
              {(control) => (
                <select {...control} value={options.lang ?? ''} onChange={(event) => change({ lang: (event.target.value || null) as Locale | null })}>
                  <option value="">{t.embedLanguageBrowser}</option>
                  {LOCALES.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
                </select>
              )}
            </FormField>
          </div>
          <label className="check-field">
            <input type="checkbox" checked={options.images} onChange={(event) => change({ images: event.target.checked })} />
            <span>{t.embedImages}</span>
          </label>
          <FormField label={t.embedCode} help={t.embedCodeHelp}>
            {(control) => (
              <textarea {...control} ref={codeRef} className="embed-code" value={code} readOnly rows={4} spellCheck={false}
                onFocus={(event) => event.target.select()} />
            )}
          </FormField>
          <div role="status">{message && !message.error && <p className="success-note">{message.text}</p>}</div>
          {message?.error && <p className="error-note" role="alert">{message.text}</p>}
          <div className="form-actions">
            <a className="button button-secondary" href={url} target="_blank" rel="noopener noreferrer">
              {t.openPreview}
              <ExternalLinkIcon />
              <span className="sr-only">{` (${t.opensInNewTab})`}</span>
            </a>
            <button className="button button-primary" type="button" onClick={() => void copy()}>{t.copyCode}</button>
            <button className="button button-secondary" type="button" onClick={onClose}>{t.embedClose}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
