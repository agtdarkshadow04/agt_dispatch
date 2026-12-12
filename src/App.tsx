import { useEffect, useState } from 'react';
import type { PublicSettings } from './lib/api';
import { apiRequest } from './lib/client';
import { loadSettings, saveSettings } from './lib/settings';
import { safeHttpUrl } from './lib/validation';
import { getTranslations } from './translations';
import { BugIcon, SettingsIcon } from './components/Icons';
import { MaintenanceNotice } from './components/MaintenanceNotice';
import { SettingsModal } from './components/SettingsModal';

/** Used until `GET /api/settings/public` answers, and if it fails: the defaults of `EDITABLE_SETTINGS`. */
const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  siteTitle: 'AGT Dispatch',
  supportUrl: 'https://www.nms-agt.com/support',
  publicUrl: null,
};

/** Links from the settings are shown only as absolute http(s) URLs (SEC-13). */
const linkOrNull = (value: string) => safeHttpUrl(value);

function App() {
  const [settings, setSettings] = useState(loadSettings);
  const [publicSettings, setPublicSettings] = useState<PublicSettings>(DEFAULT_PUBLIC_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const translations = getTranslations(settings.locale);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<PublicSettings>('/api/settings/public', { signal: controller.signal })
      .then(setPublicSettings)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.error('Unable to load the public settings', error);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    try {
      saveSettings(settings);
    } catch (error: unknown) {
      console.error('Unable to save the display settings', error);
    }
  }, [settings]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.fontSize = `${Number.parseFloat(settings.fontScale) * 100}%`;
    root.lang = settings.locale;
    document.title = publicSettings.siteTitle || translations.productName;
  }, [settings.fontScale, settings.locale, translations.productName, publicSettings.siteTitle]);

  const supportUrl = linkOrNull(publicSettings.supportUrl);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        {translations.skipToContent}
      </a>

      <header className="site-header">
        <div className="header-content">
          <div className="brand-lockup">
            <img className="agt-emblem" src="/AgtOfficialLogo.webp" alt="" aria-hidden="true" />
            <div>
              <p className="brand-name">{translations.brandName}</p>
              <p className="product-name">{translations.productName}</p>
            </div>
          </div>

          <div className="header-actions">
            {supportUrl && (
              <a
                className="icon-link"
                href={supportUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={translations.contactSupport}
                title={translations.contactSupport}
              >
                <BugIcon />
              </a>
            )}
            <button
              className="icon-link"
              type="button"
              onClick={() => setShowSettings(true)}
              aria-label={translations.openSettings}
              aria-haspopup="dialog"
              aria-expanded={showSettings}
              aria-controls="settings-dialog"
              title={translations.settings}
            >
              <SettingsIcon />
            </button>
          </div>
        </div>
        <div className="header-divider" />
      </header>

      <MaintenanceNotice className="maintenance-notice" text={translations.maintenanceNotice} />

      <main id="main-content" className="main-content">
        <section className="intro" aria-labelledby="page-heading">
          <h1 id="page-heading">{translations.pageHeading}</h1>
          <p>{translations.pageIntro}</p>
        </section>

        <section className="state-panel" aria-labelledby="news-heading">
          <h2 id="news-heading">{translations.newsHeading}</h2>
          <p>{translations.newsComingSoon}</p>
        </section>
      </main>

      <footer className="site-footer">
        <div className="footer-content">
          <nav className="footer-links" aria-label={translations.footerLinks}>
            {supportUrl && (
              <a href={supportUrl} target="_blank" rel="noopener noreferrer">{translations.support}</a>
            )}
          </nav>
        </div>
      </footer>

      {showSettings && (
        <SettingsModal settings={settings} onChange={setSettings} onClose={() => setShowSettings(false)} />
      )}
    </div>
  );
}

export default App;
