import { useCallback, useEffect, useRef, useState } from 'react';
import type { MemberSession, PublicSettings } from './lib/api';
import { ApiError, apiRequest } from './lib/client';
import { errorText } from './lib/errors';
import { getMemberSession, memberSignOut } from './lib/memberApi';
import { pageFromSearch, pageHref } from './lib/pages';
import type { PageName } from './lib/pages';
import { loadSettings, saveSettings } from './lib/settings';
import { safeHttpUrl } from './lib/validation';
import { formatTranslation, getTranslations } from './translations';
import { AccountDialog } from './components/AccountDialog';
import { ConfirmDialog } from './components/ConfirmDialog';
import { BugIcon, SettingsIcon, UserIcon } from './components/Icons';
import { MaintenanceNotice } from './components/MaintenanceNotice';
import { SettingsModal } from './components/SettingsModal';
import { SignInPage } from './components/SignInPage';

/** Used until `GET /api/settings/public` answers, and if it fails: the defaults of `EDITABLE_SETTINGS`. */
const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  siteTitle: 'AGT Dispatch',
  supportUrl: 'https://www.nms-agt.com/support',
  publicUrl: null,
  iam: { signIn: false },
  rememberMe: { enabled: false, days: 30 },
};

/** Links from the settings are shown only as absolute http(s) URLs (SEC-13). */
const linkOrNull = (value: string) => safeHttpUrl(value);

function App() {
  const [settings, setSettings] = useState(loadSettings);
  const [publicSettings, setPublicSettings] = useState<PublicSettings>(DEFAULT_PUBLIC_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [page, setPage] = useState<PageName | null>(() => pageFromSearch(window.location.search));
  /** The signed-in member; undefined until `GET /api/member/session` answers (MEM-8). */
  const [member, setMember] = useState<MemberSession | null | undefined>(undefined);
  const [showAccount, setShowAccount] = useState(false);
  const [confirmSignOutEverywhere, setConfirmSignOutEverywhere] = useState(false);
  const [status, setStatus] = useState('');
  const [statusError, setStatusError] = useState('');
  const pageHeadingRef = useRef<HTMLHeadingElement>(null);
  const returnedHome = useRef(false);
  const translations = getTranslations(settings.locale);

  // No router (STACK-2): `?page=login` opens the sign-in page (FE-4); history navigation follows the URL.
  useEffect(() => {
    const follow = () => setPage(pageFromSearch(window.location.search));
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, []);

  const openSignIn = useCallback(() => {
    window.history.pushState(null, '', pageHref('login'));
    setPage('login');
    setStatus('');
    setStatusError('');
    window.scrollTo(0, 0);
  }, []);

  // A signed-in member who reaches `?page=login` (Back, a bookmark) gets the front page, not a second sign-in.
  useEffect(() => {
    if (member && page === 'login') {
      window.history.replaceState(null, '', '/');
      setPage(null);
    }
  }, [member, page]);

  const showHome = useCallback(() => {
    window.history.pushState(null, '', '/');
    returnedHome.current = true;
    setPage(null);
  }, []);

  // Back on the front page, focus moves to its heading (A11Y-3).
  useEffect(() => {
    if (page === null && returnedHome.current) {
      returnedHome.current = false;
      pageHeadingRef.current?.focus();
    }
  }, [page]);

  useEffect(() => {
    const controller = new AbortController();
    getMemberSession(controller.signal).then(setMember).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        console.error('Unable to load the member session', error);
        setMember(null);
      }
    });
    return () => controller.abort();
  }, []);

  async function signOutEverywhere() {
    setConfirmSignOutEverywhere(false);
    setStatus('');
    setStatusError('');
    try {
      await memberSignOut(true);
      setMember(null);
      setStatus(translations.signedOutEverywhere);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        // This device's session had already ended, so the server signed out none of the others.
        setMember(null);
        setStatusError(translations.signOutEverywhereEnded);
      } else {
        setStatusError(errorText(error, translations));
      }
    }
  }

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
            {member ? (
              <button
                className="icon-link account-button"
                type="button"
                onClick={() => setShowAccount(true)}
                title={formatTranslation(translations.openAccount, { name: member.displayName, role: translations[`role.${member.role}`] })}
                aria-haspopup="dialog"
                aria-expanded={showAccount}
                aria-controls="account-dialog"
              >
                <UserIcon />
                {/* The accessible name is the visible text, after a hidden "Your account" (WCAG 2.5.3). */}
                <span className="sr-only">{translations.accountTitle}: </span>
                <span className="account-button-text">
                  <span className="account-button-name">{member.displayName}</span>
                  <span className="account-button-role">{translations[`role.${member.role}`]}</span>
                </span>
              </button>
            ) : member === null && page !== 'login' && (
              <a
                className="icon-link"
                href={pageHref('login')}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  openSignIn();
                }}
                aria-label={translations.signIn}
                title={translations.signIn}
              >
                <UserIcon />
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
        <div role="status" className="member-status">{status && <p className="success-note">{status}</p>}</div>
        {statusError && <p className="error-note" role="alert">{statusError}</p>}
        {page === 'login' ? (
          <SignInPage
            translations={translations}
            agtSignIn={publicSettings.iam.signIn}
            iamUrl={linkOrNull(publicSettings.iam.url ?? '') ?? undefined}
            rememberMe={publicSettings.rememberMe.enabled}
            onSignedIn={(signedIn) => {
              setMember(signedIn);
              showHome();
              setStatus(formatTranslation(translations.signedInAs, { name: signedIn.displayName }));
            }}
          />
        ) : (
          <>
            <section className="intro" aria-labelledby="page-heading">
              <h1 id="page-heading" ref={pageHeadingRef} tabIndex={-1}>{translations.pageHeading}</h1>
              <p>{translations.pageIntro}</p>
            </section>

            <section className="state-panel" aria-labelledby="news-heading">
              <h2 id="news-heading">{translations.newsHeading}</h2>
              <p>{translations.newsComingSoon}</p>
            </section>
          </>
        )}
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

      {showAccount && member && (
        <AccountDialog
          member={member}
          translations={translations}
          onClose={() => setShowAccount(false)}
          onChanged={setMember}
          onSignedOut={() => {
            setShowAccount(false);
            setMember(null);
            setStatus(translations.signedOut);
          }}
          onSignOutEverywhere={() => {
            setShowAccount(false);
            setConfirmSignOutEverywhere(true);
          }}
          iamUrl={linkOrNull(publicSettings.iam.url ?? '') ?? undefined}
        />
      )}

      {confirmSignOutEverywhere && (
        <ConfirmDialog
          title={translations.signOutEverywhere}
          text={translations.confirmSignOutEverywhere}
          confirmLabel={translations.signOutEverywhere}
          cancelLabel={translations.cancel}
          onConfirm={() => void signOutEverywhere()}
          onCancel={() => setConfirmSignOutEverywhere(false)}
        />
      )}

      {showSettings && (
        <SettingsModal settings={settings} onChange={setSettings} onClose={() => setShowSettings(false)} />
      )}
    </div>
  );
}

export default App;
