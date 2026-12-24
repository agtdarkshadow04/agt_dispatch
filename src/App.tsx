import { useCallback, useEffect, useRef, useState } from 'react';
import type { MemberSession, PublicSettings } from './lib/api';
import { ApiError, apiRequest } from './lib/client';
import { errorText } from './lib/errors';
import { getMemberSession, memberSignOut } from './lib/memberApi';
import type { ArticleCounts } from './lib/articles';
import { getArticleCounts } from './lib/writingApi';
import { dialogOfView, pageHref, viewFromSearch, viewHref, writeHref } from './lib/pages';
import { emptyFilters, hasListFilters, moderationFilters, statusesFor } from './lib/articleList';
import type { ListFilters } from './lib/articleList';
import type { HeaderDialog, PageName, View } from './lib/pages';
import { roleAtLeast } from './lib/api';
import { loadSettings, resolveTimeZone, saveSettings } from './lib/settings';
import { safeHttpUrl } from './lib/validation';
import { formatTranslation, getTranslations } from './translations';
import { AccountDialog } from './components/AccountDialog';
import { ArticlePage } from './components/ArticlePage';
import { AuthorPage } from './components/AuthorPage';
import { ArticlesPane } from './components/ArticlesPane';
import { ConfirmDialog } from './components/ConfirmDialog';
import { BugIcon, ChartIcon, PenIcon, SettingsIcon, ShieldCheckIcon, TagIcon, UndoIcon, UploadIcon, UserIcon } from './components/Icons';
import { MyImagesPage } from './components/MyImagesPage';
import { MaintenanceNotice } from './components/MaintenanceNotice';
import { CategoriesPanel } from './components/CategoriesPanel';
import { ImportDialog } from './components/ImportDialog';
import { PanelDialog } from './components/PanelDialog';
import { NavLink } from './components/NavLink';
import { SettingsModal } from './components/SettingsModal';
import { SignInPage } from './components/SignInPage';
import { EmbedDialog } from './components/EmbedDialog';
import { StatsDialog } from './components/StatsDialog';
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
  const headerRef = useRef<HTMLElement>(null);
  // The header's height, which wraps and grows with the text size, places the pinned list toolbar below it.
  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty('--header-height', `${header.offsetHeight}px`));
    observer.observe(header);
    return () => { observer.disconnect(); root.style.removeProperty('--header-height'); };
  }, []);
  const [publicSettings, setPublicSettings] = useState<PublicSettings>(DEFAULT_PUBLIC_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [view, setView] = useState<View>(() => viewFromSearch(window.location.search));
  /** The signed-in member; undefined until `GET /api/member/session` answers (MEM-8). */
  const [member, setMember] = useState<MemberSession | null | undefined>(undefined);
  const [showAccount, setShowAccount] = useState(false);
  const [showEmbed, setShowEmbed] = useState(false);
  /** The Categories or Statistics dialog opened from the header (#55); a former page's link opens one through `view`. */
  const [headerDialog, setHeaderDialog] = useState<HeaderDialog | null>(null);
  const [confirmSignOutEverywhere, setConfirmSignOutEverywhere] = useState(false);
  const [status, setStatus] = useState('');
  const [statusError, setStatusError] = useState('');
  /** The writing pages' counts (#8), for writers; refreshed after every change they make. */
  const [counts, setCounts] = useState<ArticleCounts | null>(null);
  /** A status message for the next writing page, e.g. "Article submitted." on My articles. */
  const [handoff, setHandoff] = useState('');
  /** Where the sign-in prompt of a members' address sends the member back once signed in. */
  const returnAfterSignIn = useRef<View | null>(null);
  /** The header's Import dialog (#55, plan §15.1). */
  const [showImport, setShowImport] = useState(false);
  /** A new key after an import, so the article list loads again. */
  const [reloadKey, setReloadKey] = useState(0);
  /**
   * A new key for every navigation, so a write page is never reused: a new article never gets the last one's form,
   * and a write page's late first save (`onCreated`) acts only while that page is still the one shown.
   */
  const [writeKey, setWriteKey] = useState(0);
  const writeKeyRef = useRef(0);
  const nextWriteKey = useCallback(() => { writeKeyRef.current += 1; setWriteKey(writeKeyRef.current); }, []);
  const returnedHome = useRef(false);
  const translations = getTranslations(settings.locale);

  // No router (STACK-2): the query string names the view (FE-4); history navigation follows the URL.
  useEffect(() => {
    const follow = () => { setHandoff(''); nextWriteKey(); setHeaderDialog(null); setView(viewFromSearch(window.location.search)); };
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, [nextWriteKey]);

  const navigate = useCallback((next: View) => {
    // A confirmation belongs to the page it was made for; `onDone` sets its own after navigating.
    setHandoff('');
    returnAfterSignIn.current = null;
    window.history.pushState(null, '', viewHref(next));
    nextWriteKey();
    setHeaderDialog(null);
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
  /** The article list's filters (plan §15.3): no filter is the front page `/`. */
  const openSearch = useCallback((filters: ListFilters) => {
    setHandoff('');
    navigate(hasListFilters(filters) ? { kind: 'search', filters } : { kind: 'home' });
  }, [navigate]);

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
      document.getElementById('list-heading')?.focus();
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
  const onLoginPage = view.kind === 'page' && view.page === 'login';
  const writer = canWrite(member);
  const offsetMinutes = resolveTimeZone(settings.timeZone).offsetMinutes;
  const countLabel = (label: string, count: number | null | undefined) => (count ? formatTranslation(translations.countedLink, { label, count }) : label);
  const writingPage = view.kind === 'write' || (view.kind === 'page' && view.page === 'images');
  // The header dialogs (#55, plan §15.2). A former page's link (`?page=categories`, `stats`) opens its dialog over the
  // front page while the address keeps it; closing it goes to `/`.
  const chief = member ? roleAtLeast(member.role, 'Chief Editor') : false;
  const linkDialog = dialogOfView(view);
  const linkAllowed = linkDialog?.kind === 'stats' || (linkDialog?.kind === 'categories' && chief);
  const dialog = linkDialog && linkAllowed ? linkDialog : headerDialog;
  const closeDialog = () => {
    setHeaderDialog(null);
    if (linkDialog) {
      window.history.replaceState(null, '', '/');
      setView({ kind: 'home' });
    }
  };
  // Moderation (plan §15.1) filters the list to what waits for the member: Submitted and Proposed edit, and
  // Deletion requested for Chief Editors.
  const moderator = member ? roleAtLeast(member.role, 'Editor') : false;
  const moderationCount = (counts?.review ?? 0) + (counts?.deletionRequests ?? 0);
  const moderationLabel = countLabel(translations.moderation, moderationCount);
  const moderationView: View | null = member && moderator ? { kind: 'search', filters: moderationFilters(member.role) } : null;
  // A writer's articles sent back to them (plan §15.1): shown only while there are some, as a shortcut to the list
  // filtered to Author: Me and Changes requested.
  const sentBack = writer ? counts?.changesRequested ?? 0 : 0;
  const sentBackView: View = { kind: 'search', filters: { ...emptyFilters(), author: 'me', status: 'changes_requested' } };
  const sentBackLabel = countLabel(translations.changesRequestedLink, sentBack);
  // A visitor whose address asks for members' articles (a Status or Author filter, as the former review and My articles
  // links and Discord's staff messages carry) or for Categories is asked to sign in, not shown the front page.
  const needsSignIn = member === null && ((view.kind === 'search' && (view.filters.status !== '' || view.filters.author !== ''))
    || linkDialog?.kind === 'categories');
  const showList = view.kind === 'home' || view.kind === 'search' || linkDialog !== null;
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

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        {translations.skipToContent}
      </a>

      <header className="site-header" ref={headerRef}>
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
            {writer && (
              <a
                className="icon-link"
                href={writeHref(null)}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  openWrite(null);
                }}
                aria-label={translations.writeArticle}
                aria-current={view.kind === 'write' && view.id === null ? 'page' : undefined}
                title={translations.writeArticle}
              >
                <PenIcon />
              </a>
            )}
            {writer && (
              <button
                className="icon-link"
                type="button"
                onClick={() => setShowImport(true)}
                aria-label={translations.importArticles}
                aria-haspopup="dialog"
                aria-expanded={showImport}
                aria-controls="import-dialog"
                title={translations.importArticles}
              >
                <UploadIcon />
              </button>
            )}
            {moderationView && (
              <a
                className="icon-link badge-button"
                href={viewHref(moderationView)}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  openSearch(moderationView.kind === 'search' ? moderationView.filters : emptyFilters());
                }}
                aria-current={view.kind === 'search' && viewHref(view) === viewHref(moderationView) ? 'page' : undefined}
                title={moderationLabel}
              >
                <ShieldCheckIcon />
                {/* The name is this text, not an aria-label, so the visible count is part of it (WCAG 2.5.3). */}
                <span className="sr-only">{moderationLabel}</span>
                {moderationCount > 0 && <span className="header-badge" aria-hidden="true">{moderationCount}</span>}
              </a>
            )}
            {sentBack > 0 && (
              <a
                className="icon-link badge-button"
                href={viewHref(sentBackView)}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  openSearch(sentBackView.kind === 'search' ? sentBackView.filters : emptyFilters());
                }}
                aria-current={view.kind === 'search' && viewHref(view) === viewHref(sentBackView) ? 'page' : undefined}
                title={sentBackLabel}
              >
                <UndoIcon />
                {/* The name is this text, not an aria-label, so the visible count is part of it (WCAG 2.5.3). */}
                <span className="sr-only">{sentBackLabel}</span>
                <span className="header-badge" aria-hidden="true">{sentBack}</span>
              </a>
            )}
            {chief && (
              <button
                className="icon-link"
                type="button"
                onClick={() => setHeaderDialog({ kind: 'categories' })}
                aria-label={translations.categoriesHeading}
                aria-haspopup="dialog"
                aria-expanded={dialog?.kind === 'categories'}
                aria-controls="categories-dialog"
                title={translations.categoriesHeading}
              >
                <TagIcon />
              </button>
            )}
            <button
              className="icon-link"
              type="button"
              onClick={() => setHeaderDialog({ kind: 'stats' })}
              aria-label={translations.statsHeading}
              aria-haspopup="dialog"
              aria-expanded={dialog?.kind === 'stats'}
              aria-controls="stats-dialog"
              title={translations.statsHeading}
            >
              <ChartIcon />
            </button>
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
        {onLoginPage ? (
          <SignInPage
            translations={translations}
            agtSignIn={publicSettings.iam.signIn}
            iamUrl={linkOrNull(publicSettings.iam.url ?? '') ?? undefined}
            rememberMe={publicSettings.rememberMe.enabled}
            onSignedIn={(signedIn) => {
              setMember(signedIn);
              const back = returnAfterSignIn.current;
              if (back) navigate(back);
              else showHome();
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
            onDone={(message) => { navigate({ kind: 'search', filters: { ...emptyFilters(), author: 'me' } }); setHandoff(message); }}
            maxImageBytes={publicSettings.uploads.maxImageBytes}
          />
        ) : view.kind === 'page' && view.page === 'images' && listProps ? (
          <MyImagesPage translations={translations} locale={settings.locale} offsetMinutes={offsetMinutes} />
        ) : view.kind === 'author' ? (
          readerKey !== 'pending' && <AuthorPage key={view.id} {...readingProps} id={view.id} readerKey={readerKey} onHome={showHome} />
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
        ) : needsSignIn ? (
          <section className="state-panel" aria-labelledby="list-sign-in">
            <h1 id="list-sign-in" tabIndex={-1}>{translations.listSignInHeading}</h1>
            <p>{translations.listSignIn}</p>
            <p>
              <a className="button button-primary" href={viewHref({ kind: 'page', page: 'login' })}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  const back = view;
                  openSignIn();
                  returnAfterSignIn.current = back;
                }}>{translations.signIn}</a>
            </p>
          </section>
        ) : showList && readerKey !== 'pending' ? (
          <ArticlesPane
            {...readingProps}
            filters={view.kind === 'search' ? view.filters : emptyFilters()}
            member={member ?? null}
            layout={settings.articleLayout}
            readerKey={readerKey}
            reloadKey={reloadKey}
            offsetMinutes={offsetMinutes}
            onFilters={openSearch}
            onEdit={openWrite}
            onChanged={refreshCounts}
            initialMessage={handoff}
            publicUrl={publicSettings.publicUrl}
            pinToolbar={settings.pinToolbar === true}
            onPinToolbar={(pinned) => setSettings((now) => {
              const { pinToolbar: _was, ...rest } = now;
              return pinned ? { ...rest, pinToolbar: true } : rest;
            })}
          />
        ) : (
          <p className="loading-note" role="status">{translations.loadingArticles}</p>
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

      {dialog?.kind === 'categories' && chief && (
        <PanelDialog id="categories-dialog" title={translations.categoriesHeading} icon={<TagIcon />}
          closeLabel={translations.closeCategories} onClose={closeDialog}>
          <CategoriesPanel translations={translations} />
        </PanelDialog>
      )}

      {showImport && member && (
        <ImportDialog
          translations={translations}
          locale={settings.locale}
          maxLevel={member.securityLevel}
          publicUrl={publicSettings.publicUrl}
          onClose={(imported) => {
            setShowImport(false);
            if (imported > 0) {
              refreshCounts();
              setReloadKey((key) => key + 1);
              // In the page's own status region: the Import dialog opens over any view, the List or not.
              setStatus(formatTranslation(translations.importedDrafts, { count: imported }));
            }
          }}
        />
      )}

      {dialog?.kind === 'stats' && readerKey !== 'pending' && (
        <StatsDialog readerKey={readerKey} translations={translations} locale={settings.locale} onSearch={openSearch}
          onOpenAuthor={openAuthor} publishedOnly={statusesFor(member?.role ?? null).length > 0} onClose={closeDialog} />
      )}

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
