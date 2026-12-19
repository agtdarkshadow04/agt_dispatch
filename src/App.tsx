import { useCallback, useEffect, useRef, useState } from 'react';
import { roleAtLeast } from './lib/api';
import type { MemberSession, PublicSettings } from './lib/api';
import { ApiError, apiRequest } from './lib/client';
import { errorText } from './lib/errors';
import { getMemberSession, memberSignOut } from './lib/memberApi';
import type { ArticleCounts } from './lib/articles';
import { getArticleCounts } from './lib/writingApi';
import { pageHref, searchHref, viewFromSearch, viewHref, writeHref } from './lib/pages';
import type { PageName, View } from './lib/pages';
import { emptySearch } from './lib/articleSearch';
import type { SearchFilters } from './lib/articleSearch';
import { loadSettings, resolveTimeZone, saveSettings } from './lib/settings';
import { safeHttpUrl } from './lib/validation';
import { formatTranslation, getTranslations } from './translations';
import { AccountDialog } from './components/AccountDialog';
import { ArticlePage } from './components/ArticlePage';
import { AuthorPage } from './components/AuthorPage';
import { AllArticlesPage, DeletedArticlesPage, DeletionRequestsPage, MyArticlesPage, ReviewPage } from './components/ArticleLists';
import { CategoriesPage } from './components/CategoriesPage';
import { ConfirmDialog } from './components/ConfirmDialog';
import { BugIcon, SettingsIcon, UserIcon } from './components/Icons';
import { FrontPage } from './components/FrontPage';
import { MyImagesPage } from './components/MyImagesPage';
import { MaintenanceNotice } from './components/MaintenanceNotice';
import { NavLink } from './components/NavLink';
import { SettingsModal } from './components/SettingsModal';
import { SearchPage } from './components/SearchPage';
import { SignInPage } from './components/SignInPage';
import { EmbedDialog } from './components/EmbedDialog';
import { StatsPage } from './components/StatsPage';
import { WritePage, canWrite } from './components/WritePage';
import { MAX_IMAGE_BYTES } from './lib/uploads';

/** Used until `GET /api/settings/public` answers, and if it fails: the defaults of `EDITABLE_SETTINGS`. */
const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  siteTitle: 'AGT Dispatch',
  supportUrl: 'https://www.nms-agt.com/support',
  publicUrl: null,
  iam: { signIn: false },
  rememberMe: { enabled: false, days: 30 },
  uploads: { membersManage: true, maxImageBytes: MAX_IMAGE_BYTES },
  embedOrigins: [],
};

/** Links from the settings are shown only as absolute http(s) URLs (SEC-13). */
const linkOrNull = (value: string) => safeHttpUrl(value);

function App() {
  const [settings, setSettings] = useState(loadSettings);
  const [publicSettings, setPublicSettings] = useState<PublicSettings>(DEFAULT_PUBLIC_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [view, setView] = useState<View>(() => viewFromSearch(window.location.search));
  /** The signed-in member; undefined until `GET /api/member/session` answers (MEM-8). */
  const [member, setMember] = useState<MemberSession | null | undefined>(undefined);
  const [showAccount, setShowAccount] = useState(false);
  const [showEmbed, setShowEmbed] = useState(false);
  const [confirmSignOutEverywhere, setConfirmSignOutEverywhere] = useState(false);
  const [status, setStatus] = useState('');
  const [statusError, setStatusError] = useState('');
  /** The writing pages' counts (#8), for writers; refreshed after every change they make. */
  const [counts, setCounts] = useState<ArticleCounts | null>(null);
  /** A status message for the next writing page, e.g. "Article submitted." on My articles. */
  const [handoff, setHandoff] = useState('');
  /**
   * A new key for every navigation, so a write page is never reused: a new article never gets the last one's form,
   * and a write page's late first save (`onCreated`) acts only while that page is still the one shown.
   */
  const [writeKey, setWriteKey] = useState(0);
  const writeKeyRef = useRef(0);
  const nextWriteKey = useCallback(() => { writeKeyRef.current += 1; setWriteKey(writeKeyRef.current); }, []);
  const pageHeadingRef = useRef<HTMLHeadingElement>(null);
  const returnedHome = useRef(false);
  const translations = getTranslations(settings.locale);

  // No router (STACK-2): the query string names the view (FE-4); history navigation follows the URL.
  useEffect(() => {
    const follow = () => { setHandoff(''); nextWriteKey(); setView(viewFromSearch(window.location.search)); };
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, [nextWriteKey]);

  const navigate = useCallback((next: View) => {
    window.history.pushState(null, '', viewHref(next));
    nextWriteKey();
    setView(next);
    setStatus('');
    setStatusError('');
    window.scrollTo(0, 0);
  }, [nextWriteKey]);

  const openSignIn = useCallback(() => navigate({ kind: 'page', page: 'login' }), [navigate]);
  const openArticle = useCallback((id: string) => navigate({ kind: 'article', id }), [navigate]);
  const openPage = useCallback((page: PageName) => { setHandoff(''); navigate({ kind: 'page', page }); }, [navigate]);
  const openWrite = useCallback((id: string | null) => navigate({ kind: 'write', id }), [navigate]);
  const openAuthor = useCallback((id: string) => navigate({ kind: 'author', id }), [navigate]);
  const openSearch = useCallback((filters: SearchFilters) => navigate({ kind: 'search', filters }), [navigate]);

  const refreshCounts = useCallback(() => {
    if (!canWrite(member)) { setCounts(null); return; }
    getArticleCounts().then(setCounts).catch((error: unknown) => console.error('Unable to load the article counts', error));
  }, [member]);
  useEffect(() => { refreshCounts(); }, [refreshCounts]);

  // A signed-in member who reaches `?page=login` (Back, a bookmark) gets the front page, not a second sign-in.
  useEffect(() => {
    if (member && view.kind === 'page' && view.page === 'login') {
      window.history.replaceState(null, '', '/');
      setView({ kind: 'home' });
    }
  }, [member, view]);

  const showHome = useCallback(() => {
    navigate({ kind: 'home' });
    returnedHome.current = true;
  }, [navigate]);

  // Back on the front page, focus moves to its heading (A11Y-3).
  useEffect(() => {
    if (view.kind === 'home' && returnedHome.current) {
      returnedHome.current = false;
      pageHeadingRef.current?.focus();
    }
  }, [view]);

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
  /** Who reads: the front page and articles load again when it changes (sign-in, sign-out, plan §3). */
  const readerKey = member ? `${member.id}:${member.securityLevel}` : member === null ? 'visitor' : 'pending';
  const chiefEditor = member ? roleAtLeast(member.role, 'Chief Editor') : false;
  const onLoginPage = view.kind === 'page' && view.page === 'login';
  const writer = canWrite(member);
  const offsetMinutes = resolveTimeZone(settings.timeZone).offsetMinutes;
  const writingPage = view.kind === 'write' || (view.kind === 'page' && ['my-articles', 'review', 'deletions', 'deleted', 'all-articles', 'images'].includes(view.page));
  const listProps = member ? {
    member, translations, locale: settings.locale, offsetMinutes, onEdit: openWrite, onChanged: refreshCounts, initialMessage: handoff,
    publicUrl: publicSettings.publicUrl,
  } : null;
  const readingProps = {
    translations, locale: settings.locale, showLevel: member != null, onOpenArticle: openArticle, onOpenAuthor: openAuthor,
  };
  /** The Atom feed exists only with `site.publicUrl` (#10). */
  const hasFeed = publicSettings.publicUrl !== null;
  // The AGT footer (#35): the AGT Event Calendar's links, with Support on `site.supportUrl` and the Atom feed last.
  const footerLinks = [
    { href: 'https://www.nms-agt.com', label: translations.home },
    { href: 'https://www.nms-agt.com/about-the-agt', label: translations.about },
    { href: 'https://www.nms-agt.com/team', label: translations.team },
    { href: 'https://www.nms-agt.com/contribute', label: translations.contribute },
    { href: 'https://www.nms-agt.com/agt-galactic-archives', label: translations.galacticArchives },
    { href: 'https://www.nms-agt.com/engage', label: translations.engage },
    { href: 'https://www.nms-agt.com/agt-navi', label: translations.agtNavi },
    { href: 'https://www.nms-agt.com/terms', label: translations.terms },
    { href: supportUrl, label: translations.support },
    { href: 'https://www.nms-agt.com/terms/copyright', label: translations.copyright },
  ].filter((link): link is { href: string; label: string } => link.href !== null)
    .map((link) => ({ ...link, external: true }))
    .concat(hasFeed ? [{ href: '/api/articles.atom', label: translations.atomFeed, external: false }] : []);
  const countLabel = (label: string, count: number | null | undefined) => (count ? formatTranslation(translations.countedLink, { label, count }) : label);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        {translations.skipToContent}
      </a>

      <header className="site-header">
        <div className="header-content">
          <NavLink className="brand-lockup" href="/" onNavigate={showHome}>
            <img className="agt-emblem" src="/AgtOfficialLogo.webp" alt="" aria-hidden="true" />
            <span className="brand-text">
              <span className="brand-name">{translations.brandName}</span>
              <span className="product-name">{translations.productName}</span>
              <span className="sr-only">{translations.homeLink}</span>
            </span>
          </NavLink>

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
            ) : member === null && !onLoginPage && (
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
        {!onLoginPage && (
          <nav className="reading-nav" aria-label={translations.readingNav}>
            <NavLink href="/" onNavigate={showHome} aria-current={view.kind === 'home' ? 'page' : undefined}>{translations.frontPageLink}</NavLink>
            <NavLink href={searchHref(emptySearch())} onNavigate={() => openSearch(emptySearch())}
              aria-current={view.kind === 'search' ? 'page' : undefined}>{translations.searchHeading}</NavLink>
            <NavLink href={pageHref('stats')} onNavigate={() => openPage('stats')}
              aria-current={view.kind === 'page' && view.page === 'stats' ? 'page' : undefined}>{translations.statsHeading}</NavLink>
          </nav>
        )}
        {writer && member && !onLoginPage && (
          <nav className="writing-nav" aria-label={translations.writingNav}>
            <NavLink href={writeHref(null)} onNavigate={() => openWrite(null)} aria-current={view.kind === 'write' && view.id === null ? 'page' : undefined}>
              {translations.writeArticle}
            </NavLink>
            <NavLink href={pageHref('my-articles')} onNavigate={() => openPage('my-articles')}
              aria-current={view.kind === 'page' && view.page === 'my-articles' ? 'page' : undefined}>
              {countLabel(translations.myArticles, counts?.changesRequested)}
            </NavLink>
            {counts?.review !== null && counts?.review !== undefined && (
              <NavLink href={pageHref('review')} onNavigate={() => openPage('review')}
                aria-current={view.kind === 'page' && view.page === 'review' ? 'page' : undefined}>
                {countLabel(translations.reviewQueue, counts.review)}
              </NavLink>
            )}
            {counts?.review !== null && counts?.review !== undefined && (
              <NavLink href={pageHref('all-articles')} onNavigate={() => openPage('all-articles')}
                aria-current={view.kind === 'page' && view.page === 'all-articles' ? 'page' : undefined}>
                {translations.allArticles}
              </NavLink>
            )}
            {counts?.deletionRequests !== null && counts?.deletionRequests !== undefined && (
              <>
                <NavLink href={pageHref('deletions')} onNavigate={() => openPage('deletions')}
                  aria-current={view.kind === 'page' && view.page === 'deletions' ? 'page' : undefined}>
                  {countLabel(translations.deletionRequests, counts.deletionRequests)}
                </NavLink>
                <NavLink href={pageHref('deleted')} onNavigate={() => openPage('deleted')}
                  aria-current={view.kind === 'page' && view.page === 'deleted' ? 'page' : undefined}>
                  {translations.deletedArticles}
                </NavLink>
              </>
            )}
          </nav>
        )}
        {onLoginPage ? (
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
        ) : writingPage && member === undefined ? (
          <p className="loading-note" role="status">{translations.loadingArticles}</p>
        ) : writingPage && (!writer || !listProps) ? (
          <section className="state-panel" aria-labelledby="writing-denied">
            <h1 id="writing-denied" tabIndex={-1}>{translations.writingUnavailableHeading}</h1>
            <p>{member ? translations.writingNotAllowed : translations.writingSignIn}</p>
            {!member && <p><NavLink href={pageHref('login')} onNavigate={openSignIn}>{translations.signIn}</NavLink></p>}
          </section>
        ) : view.kind === 'write' && member ? (
          <WritePage
            key={writeKey}
            id={view.id}
            member={member}
            translations={translations}
            locale={settings.locale}
            offsetMinutes={offsetMinutes}
            onCreated={((pageKey) => (id: string) => {
              // A first save that ends after the member left this page changes nothing: they are elsewhere now.
              if (writeKeyRef.current !== pageKey) return;
              // The same page goes on editing the saved draft (same key); the header's Write an article starts anew.
              window.history.replaceState(null, '', writeHref(id));
              setView({ kind: 'write', id });
            })(writeKey)}
            onChanged={refreshCounts}
            onDone={(message) => { navigate({ kind: 'page', page: 'my-articles' }); setHandoff(message); }}
            maxImageBytes={publicSettings.uploads.maxImageBytes}
          />
        ) : view.kind === 'page' && view.page === 'my-articles' && listProps ? (
          <MyArticlesPage key="mine" {...listProps} />
        ) : view.kind === 'page' && view.page === 'review' && listProps ? (
          <ReviewPage key="queue" {...listProps} />
        ) : view.kind === 'page' && view.page === 'deletions' && listProps ? (
          <DeletionRequestsPage key="deletions" {...listProps} />
        ) : view.kind === 'page' && view.page === 'deleted' && listProps ? (
          <DeletedArticlesPage key="deleted" {...listProps} />
        ) : view.kind === 'page' && view.page === 'all-articles' && listProps ? (
          <AllArticlesPage key="all" {...listProps} />
        ) : view.kind === 'page' && view.page === 'images' && listProps ? (
          <MyImagesPage translations={translations} locale={settings.locale} offsetMinutes={offsetMinutes} />
        ) : view.kind === 'page' && view.page === 'categories' ? (
          <CategoriesPage translations={translations} onHome={showHome} />
        ) : view.kind === 'search' ? (
          readerKey !== 'pending' && <SearchPage {...readingProps} filters={view.filters} readerKey={readerKey} onSearch={openSearch} />
        ) : view.kind === 'author' ? (
          readerKey !== 'pending' && <AuthorPage key={view.id} {...readingProps} id={view.id} readerKey={readerKey} onHome={showHome} />
        ) : view.kind === 'page' && view.page === 'stats' ? (
          readerKey !== 'pending' && (
            <StatsPage readerKey={readerKey} translations={translations} locale={settings.locale} onSearch={openSearch} onOpenAuthor={openAuthor} />
          )
        ) : view.kind === 'article' ? (
          readerKey !== 'pending' && (
            <ArticlePage
              id={view.id}
              readerKey={readerKey}
              translations={translations}
              locale={settings.locale}
              offsetMinutes={offsetMinutes}
              showLevel={member != null}
              onHome={showHome}
              onOpenAuthor={openAuthor}
              publicUrl={publicSettings.publicUrl}
              writer={writer}
              onEdit={openWrite}
            />
          )
        ) : (
          <>
            <section className="intro" aria-labelledby="page-heading">
              <h1 id="page-heading" ref={pageHeadingRef} tabIndex={-1}>{translations.pageHeading}</h1>
              <p>{translations.pageIntro}</p>
              {chiefEditor && (
                <p className="member-links">
                  <NavLink href={pageHref('categories')} onNavigate={() => navigate({ kind: 'page', page: 'categories' })}>
                    {translations.manageCategories}
                  </NavLink>
                </p>
              )}
            </section>

            {readerKey === 'pending'
              ? <p className="loading-note" role="status">{translations.loadingArticles}</p>
              : (
                <FrontPage readerKey={readerKey} {...readingProps} />
              )}
          </>
        )}
      </main>

      <footer className="site-footer">
        <div className="footer-content">
          <nav className="footer-links" aria-label={translations.footerLinks}>
            {footerLinks.map((link, index) => (
              <span key={link.label} className="footer-link">
                {index > 0 && <span className="footer-separator" aria-hidden="true">|</span>}
                {link.external
                  ? <a href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a>
                  : <a href={link.href} type="application/atom+xml">{link.label}</a>}
              </span>
            ))}
            {/* Embed headlines (#36): only while some site may frame the embed (`embed.allowedOrigins`, EMB-2). */}
            {publicSettings.embedOrigins.length > 0 && (
              <span className="footer-link">
                <span className="footer-separator" aria-hidden="true">|</span>
                <button className="footer-button" type="button" onClick={() => setShowEmbed(true)}>{translations.embedHeadlines}</button>
              </span>
            )}
          </nav>
          <p className="footer-copyright">
            {formatTranslation(translations.copyrightNotice, { year: new Date().getFullYear() })}
          </p>
        </div>
      </footer>

      {showEmbed && (
        <EmbedDialog translations={translations} locale={settings.locale} publicUrl={publicSettings.publicUrl}
          origins={publicSettings.embedOrigins} onClose={() => setShowEmbed(false)} />
      )}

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
          onMyImages={writer && publicSettings.uploads.membersManage ? () => { setShowAccount(false); openPage('images'); } : undefined}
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
