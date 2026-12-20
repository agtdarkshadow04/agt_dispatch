# Agent guide — AGT Dispatch

AGT Dispatch is the community news feed of the Alliance of Galactic Travellers (AGT): members write articles, Editors
approve them, and readers see them newest first, each at or below their AGT security level. It is a React 19 + Vite
UI (`index.html` → `src/`), an admin dashboard (`admin.html` → `src/admin/`) and an embeddable headline list
(`embed.html` → `src/embed/`, served only at `/embed`), served with the REST API under `/api/` by a **Fastify 5** server
(`server/`, Node.js 26, TypeScript) on **SQLite**. Default port **8084**.

The work is tracked in #2, with one sub-issue per step of [`docs/PLAN.md`](docs/PLAN.md) §13. Read the plan before any
work: it records every decision taken with the maintainer and the reviewers (roles, workflow, fields, Discord,
civilizations, embed). The code is at step 10 (#12): the skeleton (#5), members with AGT sign-in (#6), articles with
the reading pages and category management (#7), writing and review (#8): its API, the writing pages and the
Admin's Articles tab, images (#9): uploads, cover images, uses, expiry, backups, the write page's Insert image
and cover, My images and the Admin's Images tab, and discovery (#10): search, author pages, statistics, share links
and the Atom feed, and Discord and civilizations (#11): Discord's outbox, sender, admin API and tab, and the civilization list's
sync with its admin API, job and the Admin's Civilizations tab, and the embed (#12): the headline list other sites
frame at `/embed`, its public read and its framing headers.

**Database: SQLite** (`better-sqlite3`, DATA-2): a few article writes a day, one process, no need for PostgreSQL
features. The server opens `storage.dataDir/storage.databaseFile` (default `data/agt-dispatch.sqlite`) and applies
the migrations at startup. Deployment: Docker Compose (service `dispatch`, port 8084 on loopback, volume
`dispatch-data`) or a systemd service on Ubuntu/Debian (`deploy/agt-dispatch.service`), with
`deploy/Caddyfile.example` for TLS (README, Installation).

This app follows the **[AGT Web Application Specification](docs/agt-webapp-spec.md) v8.1.0**
(`agtdarkshadow04/agt_webapp_specification@v8.1.0`). Read it before changing architecture, API, security, UI or
deployment. `docs/agt-webapp-spec.md` is a pinned copy of that tag: never edit it (SPEC-2; `.gitattributes` keeps it
byte-identical and `server/test/spec.test.ts` checks its SHA-256). Propose rule changes as a PR to the spec repository
(SPEC-4); move to a newer spec version in a PR of its own (SPEC-3). Discord announcements, the civilization list
fetch and the embed follow the spec's optional sections §10.9, §10.10 and §10.11 (plan §11). When the spec is
silent, follow its reference implementation `agtdarkshadow04/agt_event_calendar` at the spec's Reference version;
port members, AGT sign-in, uploads, revisions and the Discord client from `agtdarkshadow04/agt_htf_operations_log`
(whose members and sign-in came from `agtdarkshadow04/agt_trivia`), and the article editor from
`agtdarkshadow04/agt_knowledge_base`.

## Branches

- `main` is the default branch. Work on a feature branch and open a PR into `main`.

## Commands

Requires Node.js 26 and npm 11.20 or newer within npm 11 (`engines`, `engine-strict=true` in `.npmrc`). Install with
`npm ci`.

```bash
npm run check       # lint + test + build — run this before every commit
npm run lint        # tsc -b over the app, node and server projects (strict, no unused symbols; no ESLint)
npm test            # test:client (src/lib/*.test.ts) + test:server (server/test/*.test.ts)
npm run test:e2e    # build, then the Playwright browser tests in tests/e2e/ against the real server (needs Chromium)
npm run build       # Vite build → dist/, server bundle → dist-server/index.mjs
npm run dev:server  # build and run the server on 127.0.0.1:8084 (reads ./config.yaml if present; data in ./data/)
npm run dev         # Vite dev server on :5173, proxies /api/ to :8084
```

Run a single test file:

```bash
npx esbuild server/test/backup.test.ts --bundle --platform=node --target=node26 --format=esm --packages=external --loader:.sql=text --outdir=.test-build/server --out-extension:.js=.mjs && node --test .test-build/server/backup.test.mjs
npx playwright test tests/e2e/pages.spec.ts -g "name"   # one browser test file, or one test (after npm run build)
```

`npm run test:e2e` starts `node dist-server/index.mjs` itself on a fresh data directory with a test `config.yaml`
(`playwright.config.ts`); it needs Chromium (`npx playwright install --with-deps chromium`, or
`PLAYWRIGHT_CHROMIUM_EXECUTABLE` pointing at an installed one). CI (`.github/workflows/ci.yml`) runs `npm ci`, the
install-script check (STACK-7) and `npm run check`, then `npm run test:e2e`, builds the image and starts the Compose
stack until it is healthy, and runs the README's *Local installation (Ubuntu/Debian)* commands, taken from its four
indented `bash` blocks, on a systemd runner (both TEST-8), on pull requests and pushes to `main`. A README change to
those blocks must keep the `local-install` job's substitutions applying.
Releases use `.github/PULL_REQUEST_TEMPLATE/release.md` (VER-12, TEST-6 to TEST-9).

## Where things live

| Path | Purpose |
| --- | --- |
| `docs/agt-webapp-spec.md` | Pinned copy of the AGT Web Application Specification v8.1.0. Never edit; `server/test/spec.test.ts` checks its SHA-256 |
| `docs/PLAN.md` | The development plan: decisions, roles, workflow, fields, data model, settings, spec changes, steps |
| `docs/API.md` | API guide: conventions, authentication, routes, error codes (every code in `ERROR_CODES` and `FIELD_CODES` must be listed; `server/test/errors.test.ts` checks it) |
| `docs/civilizations-seed.csv` | The 44 civilizations a new installation starts with selected (plan §5.3), as supplied by the maintainer. The seed migration (step 5) is generated from it; never edit by hand |
| `CHANGELOG.md` | Release notes (Keep a Changelog 1.1.0), newest first; `server/test/version.test.ts` checks it against `package.json` |
| `config.example.yaml` | Every `config.yaml` key, commented out, with its default (CFG-4; `server/test/config.test.ts` checks it) |
| `server/index.ts` | Entry point and the only file that reads `process.env`: `AGT_DISPATCH_CONFIG_FILE`, `_SETUP_PASSWORD`, `_IAM_API_KEY`, `_DISCORD_ANNOUNCE_WEBHOOK_URL`, `_DISCORD_STAFF_WEBHOOK_URL` (`readDiscordWebhooks()`), `_STATIC_DIR`; opens the log store and the database, refuses to start with one line (SRV-8) on a bad config, a failed restore, a newer or damaged database or log store, or a port in use, listens, shuts down on SIGTERM/SIGINT |
| `server/startup.ts` | Server log entries written at startup (version, migrations, config and setup-password warnings), the setup password check, the `restore-failed.json` check, and `refusalMessage()`, the one SRV-8 line `server/index.ts` prints before it exits 1 (`server/test/startup.test.ts` runs the bundled server against each case) |
| `server/config.ts` | `config.yaml`: its TypeBox schema (unknown keys are errors), defaults (port 8084), and `EDITABLE_SETTINGS` (CFG-6), including `news.frontPageDays`, `news.pageSize`, `session.rememberMe`, `session.rememberMeDays` and `iam.enabled`; `site.publicUrl` is config-file only (CFG-5) and resolved to `publicUrl` |
| `server/context.ts` | `AppContext` and the settings precedence: **config file > dashboard > default** (`settingStates()`, `setting()`, CFG-7) |
| `server/app.ts` | `buildApp()`: security headers and CSP (SEC-1..SEC-3), rate limits, the error handler, the public routes (`/api/health`, `/api/settings/public`), setup and admin sign-in, the static UI |
| `server/authentication.ts` | The one `onRequest` hook (AUTH-9, MEM-5): `authMode()` from the path; the Admin cookie `agt_dispatch_session` on `/api/admin/*`, the member cookie `agt_dispatch_member_session` on `/api/member/*` (one never grants the other; a renewed remembered session re-sends the cookie, MEM-11), `request.member`, the CSRF header on every admin and member write and the sign-ins; the `viewer` mode of `/api/articles*` (#7) and `/api/authors/*` (#10): `request.viewer` is the member of a valid cookie, never renewed, or null for a visitor |
| `server/articleRoutes.ts` | Reading (#7, plan §6): `GET /api/articles/front-page`, `/older` (API-8 cursors) and `/{id}` at `readerLevel()` (`404` above it), `GET /api/categories`, and the Chief Editors' `/api/member/categories` routes (add, rename, retire and restore at a `version`, reorder) and the civilizations added by hand: `POST /api/member/civilizations` (`manual`, offered at once, never touched by a sync; `duplicate` or `not_offered` for a name the list has), `GET …/manual` and `DELETE …/{id}` (only `manual` ones no article names, through `deleteCivilization()` in `server/civilizations.ts`) |
| `server/articleWorkflow.ts`, `server/articleWriteRoutes.ts` | Writing and review (#8, plan §3, §4): `ArticleService` (drafts, submit, withdraw, redraft, discard; approve with scheduling, request changes, reject, publish now, unschedule, unpublish, republish, pin, unpin; edits in place with `409 revision_open`; Reporters' proposed edits; deletion, restore and deletion requests; the lists and header counts; every change at a `version` with an `article_events` row) and `scheduleArticleJob()` (every five minutes: publish due scheduled articles, purge deleted ones after 30 days; a data write, BAK-8); the `/api/member/articles*` routes and the Admin's `/api/admin/articles*` |
| `server/articleExport.ts`, `src/lib/articleMarkdown.ts`, `src/lib/download.ts` | Markdown export (#33): `articleToMarkdown()` (the YAML header in Dispatch's field names, then the body as stored, `/uploads/…` links made absolute on `exportBase()`: `site.publicUrl` or the page's origin), `parseArticleMarkdown()` for the import, `articleFileName()` and `uniqueFileNames()`; `GET /api/member/articles/export` (own articles, drafts included, and for Editors every published article they can read) and `GET /api/admin/articles/export` (every article but drafts and deleted ones), ZIPs built by `zipBuffer()` from `exportArticleRecords()` in `server/repository.ts` and audited with the count only (`audit: true`); `downloadArticleMarkdown()`, the browser's single download, and `ExportArticles` in `ArticleLists.tsx`, the ZIP button the Admin's Articles tab shares |
| `src/lib/articleImport.ts`, `src/components/ImportDialog.tsx` | Markdown import (#33): `readImportBytes()` (1 MiB, UTF-8 text only) and `planImport()` (what a file becomes as a draft: categories and civilizations by name, the level capped at the importer's, an invalid date today, this site's upload links back to `/uploads/…`, each change an `ImportNote` with an `import.<code>` string, the draft rules of `validateArticleInput()`); the dialog on My articles (files or a folder, the fallback category, the preview with the duplicate check of `GET /api/member/articles/similar`, `similarArticles()` in `server/repository.ts`, and one `POST /api/member/articles` per file). The server never receives a file, so there is no SEC-9 deviation; never add an upload route for it |
| `server/discoveryRoutes.ts`, `server/atomFeed.ts` | Discovery (#10, plan §6): `GET /api/articles/search` (the filters of `src/lib/articleSearch.ts`, with the `total`), `GET /api/authors/{id}` (`404` for a deleted member or one the reader may read nothing of), `GET /api/articles/search-choices` (every category and civilization with a readable article, never cut short), `GET /api/articles/stats` (`STATS_TOP` civilizations and authors) and `GET /api/articles.atom` (level 0 only, `404` without `site.publicUrl`); `atomFeed()` builds the XML of the `ATOM_ENTRIES` most recently published articles (by `published_at`, so a backdated approval still enters it), every link absolute, `xmlText()` escapes, as the HTF Operations Log's |
| `server/images.ts` | Images (#9, spec §7.4, SEC-9): `detectImage()`/`checkImage()` (magic bytes, never SVG, `415 image_rejected`), `storeUpload()` (file, then row), `uploadAccess()` (who may read an upload on `GET /uploads/:name`, a `viewer` route that never reads the Admin cookie), `expireUploads()` and `scheduleUploadExpiry()` (hourly, a data write, UPL-3), `POST /api/member/uploads`, the Images tab's `/api/admin/images*` (UPL-4) and My images' `/api/member/images*` (UPL-5) |
| `server/markdownUploads.ts` | The uploads an article's text and cover URL name (#9, UPL-2, SEC-9): `uploadIdsInMarkdown()` parses the text with the renderer's parser (`unified`, `remark-parse`, `remark-gfm`) and `uploadIdsInUrl()` resolves each address (dot segments, backslashes, percent-encoding, any host); the uses and `checkReferences()` both read it |
| `server/discord.ts` | Discord (#11, plan §7, spec §10.9): `checkDiscordWebhookUrl()` and `readDiscordWebhooks()` (startup refuses any other value, DSC-1), `discordStatus()`, `announcementPayload()` and `staffPayload()` (public fields only, text escaped and cut, no mentions, DSC-3), `DiscordClient` (no redirects, the timeout, a 64 KiB answer limit, reason codes, DSC-2), `queueAnnouncement()` and `queueStaffMessage()` (in the event's transaction; `ArticleService` calls them), `sendDueMessages()` (the check before sending, outside the data write, each result in its own short write, backoff and `retry_after`, 5 sends, DSC-4), `scheduleDiscordSender()` (a `runJob`, BAK-8), `GET /api/admin/discord` and `POST /api/admin/discord/test` (DSC-5); the Admin's tab is `src/admin/DiscordPanel.tsx` with its calls in `src/lib/discordApi.ts` |
| `server/listFetch.ts`, `server/civilizations.ts` | The civilization list (#11, plan §5.3, spec §10.10): `ListFetcher` (FET-2: one `GET` without credentials, no redirects, `civilizations.timeoutSeconds`, `civilizations.maxBytes`, the expected media types, the text checks of FET-3, reason codes); `fetchDirectory()` (the request and `readCivilizationDirectory()` from `src/lib/civilizations.ts`, outside the write lock), `applyDirectory()` (one data write: new entries unselected and new, departed ones marked, nothing deleted, hand-added ones untouched; then the status in `list_fetches`; one log entry, source `fetch`), `runScheduledSync()` and its job (`civilizations.syncIntervalHours`, a `runJob`, never during a restore), and the routes: `GET /api/admin/civilizations`, `POST /api/admin/civilizations/sync` (the fetch in its `prepare` step; one at a time, `409 fetch_running`; `409 fetch_unavailable` with an empty `sourceUrl`), `/selection`, `/seen` and `DELETE …/{id}` (`deleteCivilization()`, shared with the Chief Editors' route: a `manual` entry no article names, `409 civilization_in_use` or `409 civilization_from_directory` otherwise); the Admin's tab is `src/admin/CivilizationsPanel.tsx` with its calls and filtering in `src/lib/civilizationApi.ts` |
| `server/embed.ts` | The embed (#12, plan §8, spec §10.11): `EMBED_PATH`, `embedContentSecurityPolicy()` (SEC-1's policy with `frame-ancestors` naming `embed.allowedOrigins`; `app.ts` sends it, without `X-Frame-Options`, only on a `200` GET or HEAD of `/embed`, EMB-2) and `GET /api/embed/headlines` (`auth: 'none'`, so it never reads a cookie; level 0 only, `embedHeadlines()` in `server/repository.ts`). `app.ts` serves `embed.html` at `/embed` only, never at `/embed.html` or `/embed/` (EMB-1); `checkEmbedOrigins()` in `server/config.ts` refuses startup on an invalid origin |
| `server/members.ts`, `server/memberRoutes.ts` | Members (#6, §9.4): `MemberAuthService` (local sign-in, sessions with Remember me, MEM-11, the password change, sign-out on all devices; AGT sign-in: `verifyIam()` in the route's `prepare` step, outside the write lock, `completeIamLogin()` inside the data write), `applyRememberMeLimits()` (at startup and on every settings change) and `AdminMemberService` (the Members tab; every access change ends the member's sessions, AUTH-4); the `/api/member/*` routes, `/api/admin/members*` (with `POST …/{id}/logout`) and `GET /api/admin/iam` |
| `server/iam.ts` | AGT sign-in (§9.5): `IamClient`, the only code besides `DiscordClient` and `ListFetcher` that makes an outbound request (IAM-2), its answer mapping (IAM-4, IAM-5; the role from `iam.roleMap`, the security level as AGT IAM sends it), `iamStatus()` and `parseExpiresIn()` |
| `server/adminRoutes.ts`, `server/logRoutes.ts` | Admin API: session, logout, password, settings, backup and restore; the log routes (`/api/admin/logs/*`), which never edit or delete audit entries |
| `server/session.ts`, `server/passwords.ts` | Admin and member cookie sessions and the recovery session (BAK-11); scrypt hashes and the stored-hash check (AUTH-2) |
| `server/schemas.ts`, `server/openapi.ts` | TypeBox schemas of every route and `@fastify/swagger` (`/api/openapi.json`, API-10..API-13) |
| `server/db.ts`, `server/migrations/*.sql` | Numbered plain-SQL migrations (`MIGRATIONS`, `EXPECTED_TABLES`), version in `PRAGMA user_version`; `0003_articles.sql` (#7) has `articles`, `article_events`, `articles_fts` (FTS5), `categories` and `civilizations` with their seed rows, generated from `docs/civilizations-seed.csv` (`server/test/articles-schema.test.ts` checks them); `0004_writing.sql` (#8) adds `article_revisions` (one open per article) and `deletion_requests` (one open per article); `0005_images.sql` (#9) adds `uploads`, `upload_uses` and the articles' cover columns; `0006_discord.sql` (#11) adds `discord_outbox`, the messages to send; `0007_list_fetches.sql` (#11) adds `list_fetches`, the civilization sync's status |
| `server/repository.ts` | All SQL of the main database (SRV-4): settings, the Admin, sessions, `app_secrets`, members (display names unique by `name_key`, `nameKey()` in `src/lib/validation.ts`) and `member_sessions`; categories, civilizations, and articles (`READABLE`, the one visibility condition; `frontPageArticles()`, `olderArticles()`, `readableArticle()`, `insertArticle()` with its `articles_fts` row); for writing and review (#8), `getArticleRecord()`, `listManagedArticles()` with its scopes (`mine`, `queue`, `deletions`, `deleted`, `all` (#42), `admin`), `updateArticle()` (at a `version`, keeping `articles_fts` in step), `deleteArticlePermanently()`, the history, revisions and deletion requests; discovery (#10): `searchArticles()` (`ArticleFilters`, with the `total`), `authorRecord()`, `searchChoices()`, `articleStats()` and `feedArticles()`, all through `READABLE`; uploads (#9): `insertUpload()`, the uses kept in step by every article and revision write (`syncArticleUses()`, `syncRevisionUses()`, `markUsage()`), `uploadReaderLevel()`, the lists, `deleteUpload()` and `deleteUnusedUploads()` |
| `server/dataWrite.ts` | The operation lock (`idle`/`backup`/`restore`/`restore_failed`), `withDataWrite()`, `assertDataWrite()`, `503 maintenance`, the job runner (BAK-8) |
| `server/backup.ts`, `server/zip.ts` | Backup and restore (§12): the archive, its checks, the pre-restore backup, swap, rollback and `restore-failed.json`; the only ZIP reader and writer (SEC-10) |
| `server/logs.ts`, `server/audit.ts`, `server/migrations/logs/*.sql` | The log store (§13): server log and audit log, pino logger, retention, exports, the IP hash; the one `onResponse` audit hook |
| `server/test/` | `node:test` + Fastify `inject()`; `helpers.ts` has `createTestServer()`, `setupAdmin()`, `multipart()`, `makeZip()`, `createMember()`, `memberCookie()` and `seedArticle()`; `discovery.test.ts` (#10: search words, FTS5 syntax, visibility, filters, paging; author pages and their `404`s; statistics; the Atom feed); `images.test.ts` (#9: detection, the upload route, who reads an image, uses and references, expiry, the Images tab, My images, backups); `articles.test.ts` (#7: visibility for visitors and every role at every level, the front page, older pages, cursors), `writing.test.ts` (#8: drafts, the queue and counts, approval and scheduling, the state machine at a version, levels, edits, pinning, proposed edits, deletion, the Admin's tab, audit entries without text), `categories.test.ts`, `members.test.ts` (MEM-1..MEM-10), `remember-me.test.ts` (MEM-11) and `iam.test.ts` (IAM-1..IAM-11, against a fake AGT IAM on a loopback port); `discord.test.ts` (#11, DSC-1..DSC-7, against a fake Discord on a loopback port); `civilizations.test.ts` (#11, FET-1..FET-7, against a fake directory on a loopback port, with `tests/fixtures/civilizations/civilizations.csv`, a cut of the real directory kept byte for byte); `export.test.ts` (#33: what each role, level and the Admin exports, the format, unique names, session separation, the audit entry; the import's duplicate check); `embed.test.ts` (#12, EMB-3: the framing headers with the default list, `[]`, `*` and own origins, every other response unchanged, `/embed.html` and `/embed/` not served, invalid origins refusing startup, the headline read's level, count, category and refusals, a member's cookie ignored; #36: `embedOrigins` in the public settings) |
| `src/App.tsx` | The public page: UI-7 chrome with the header buttons (#55: **Write an article**, **Moderation** with its count, **Statistics**), the support link, **Sign in** or the account button and Settings, the settings, account, Moderation and Statistics dialogs, and the view (`src/lib/pages.ts`, FE-4, no router): the front page, an article `?article=<id>`, the sign-in page `?page=login`, the writing pages with their links under the header (#8), My images `?page=images` (#9, linked from the account dialog), search `?page=search` from the **Reading** bar (#10) and author pages `?author=<id>`; `?page=review`, `deletions`, `categories` and `stats` open their dialog over the front page (`dialogOfView()`); the footer's Atom feed link while `publicUrl` is set |
| `src/components/FrontPage.tsx`, `ArticlePage.tsx`, `CategoriesPanel.tsx`, `Markdown.tsx`, `NavLink.tsx` | Reading (#7): the front page (pinned article, the table that stacks below 760 px, Show older articles), an article's page, the Chief Editors' category management (the Moderation dialog's Categories tab since #55; with the civilizations added by hand: add, and delete one no article names), the one Markdown renderer (SEC-12: raw HTML as text, absolute http(s) URLs only, ported from the AGT Event Calendar) and a link that opens a view in place |
| `src/components/SearchPage.tsx`, `AuthorPage.tsx`, `StatsPanel.tsx`, `ShareLinks.tsx`, `usePagedArticles.ts` | Discovery (#10): the search form (choices from `search-choices`, checked with `searchFilterErrors()`, FE-6) and its results, an author's page, the statistics tables linking to searches and author pages (in `StatsDialog.tsx` since #55), an article's share links and Copy link (level 0 only, SEC-13), and the paged list both pages share (a new list aborts the old one's requests). `FrontPage.tsx` exports `ArticleTable` and `Byline`, which links a byline to its author's page |
| `src/components/WritePage.tsx`, `ArticleLists.tsx`, `ArticleHistory.tsx`, `RevisionDiff.tsx`, `RichMarkdownEditor.tsx`, `FormField.tsx` | Writing and review (#8): `?page=write` (`&id=` to edit; the form, the text's bar (#48: Plain and Visual Markdown, then icon buttons: Insert image, Insert button, the Cover image and Article details dialogs (`EditorPanelDialog.tsx`, outside the form, which open on a Save or Submit error in their fields), the Markdown Guide link, the preview's eye toggle, Save and Submit), plain or visual text, the live preview, autosaved drafts, an Editor's final level and Announce on Discord, a Reporter's proposed edit; #9: **Insert image** and the cover image through `ImageDialog.tsx`; #34: **Insert button** through `ButtonDialog.tsx`, at the caret in both modes), `?page=my-articles`, `deleted` and `all-articles` (#42, with its status filter), and the review queue and deletion requests in the Moderation dialog (`ModerationDialog.tsx`, #55: its tabs and their counts, `moderationTabs()` in `src/lib/pages.ts`) (one `ArticleList` per scope over `ManagedArticles`, which the Admin's Articles tab shares: each article's allowed actions, the confirmation and approval dialogs; an `ArticleSource` from `src/lib/writingApi.ts`, `memberSource()` or `adminSource()`, says which routes it calls), an article's history and latest note, a proposed edit's line diff, the lazily loaded MDXEditor (the deviation below) and a labelled control with its help and error (A11Y-5) |
| `src/components/ImageDialog.tsx`, `ImageList.tsx`, `MyImagesPage.tsx` | Images (#9): the upload dialog with the required description (A11Y-3) and the browser's check of the file (FE-6); `ImageBrowser`, the paged list with **Unused only**, the uses and **Delete** that My images and the Admin's Images tab share (UPL-4, UPL-5); `?page=images` |
| `src/components/SignInPage.tsx`, `AccountDialog.tsx`, `ConfirmDialog.tsx`, `TextField.tsx` | The member sign-in with the choice of a local or an AGT account, Remember me and the AGT IAM link (MEM-8, MEM-11, IAM-10), the account dialog (details, password change, sign out, sign out on all devices), the shared confirmation dialog (A11Y-2, also used by the admin), and a labelled field with its help and error (A11Y-5) |
| `src/components/EmbedDialog.tsx` | Embed headlines (#36): the footer's dialog, shown while `embedOrigins` (the public settings' `embed.allowedOrigins`) is not empty; the embed's options as a form, the code from `embedUrl()`, `embedHeight()` and `embedCode()` in `src/lib/embed.ts`, **Copy code**, **Open preview** in a new tab (Dispatch never frames the embed itself, EMB-2) and where the code works (`embedSites()`) |
| `src/embed/`, `embed.html` | The embed page (#12): `main.tsx` (the options from the address, the language from `lang` or the browser, the theme on `<html>`; no `localStorage`), `EmbedApp.tsx` (the heading, the headlines with both dates, the summary and the thumbnail with `images=1`, links in a new tab; it does not load the Markdown renderer) and `embed.css` (imports `agt-base.css`; works from 280 px). `embed.html` has `noindex` |
| `src/translations.ts`, `src/admin/i18n.ts` | Public and admin strings for all 10 locales (I18N-1..I18N-3); brand names in `COMMON_TRANSLATIONS` |
| `src/lib/` | Code shared with the server where it needs it: `api.ts` (API types; `MEMBER_ROLES`, `roleAtLeast()` and `SECURITY_LEVELS`, MEM-1, MEM-2), `memberApi.ts` (the member UI's calls), `articles.ts` (article types, the AGT date, `articleSummary()`, date formatting, the writing pages' `ManagedArticle`), `articleRules.ts` (#8: `canSeeArticle()` and `allowedArticleActions()`, who may do what with an article; the server enforces them, the UI only offers them), `articleApi.ts` (the reading and category calls), `pages.ts` (the `?page=` pages, `searchHref()`, `authorHref()`), `share.ts` (#10: `articleUrl()` and `shareUrl()`, the share forms' addresses), `articleSearch.ts` (#10: `SearchFilters`, `searchFilterErrors()` and `ftsQuery()`, which quotes each word as a prefix so FTS5 syntax never reaches the index), `writingApi.ts` (#8: the writing pages' calls), `uploads.ts` (#9: the image types, upload paths, `uploadIdsIn()`, the file check, `imageMarkdown()`, `insertBlock()`, `formatBytes()`), `imageApi.ts` (#9: the upload, My images and Images tab calls), `diff.ts` (a proposed edit's line diff and changed fields), `buttons.ts` (#34: inline buttons, links titled `button:primary|secondary|subtle`, with `:left|center|right` since #47: `buttonOf()`, `buttonRowAlignment()`, `buttonStyleOf()` and `isButtonRow()` for `Markdown.tsx`, the dialog's checks and `buttonMarkdown()`), `editorTranslation.ts` and `markdownPaste.ts` (the visual editor's strings and Markdown paste, from the AGT Knowledge Base), `client.ts` (`apiRequest()`, FE-2), `errors.ts` (error and field codes, `errorText()`), `validation.ts` (shared validators, including the member, display-name and AGT credential rules, `validateArticleInput()`, `categoryNameError()` and `civilizationNameError()`), `csv.ts` (the RFC 4180 reader, from the HTF Operations Log) and `civilizations.ts` (#11: `readCivilizationDirectory()`, the directory's CSV by its `Civilization Name` header, FET-3), `civilizationApi.ts` (#11: the Civilizations tab's calls, `filterCivilizations()`, `idsToChange()` and `fetchReason()`), `embed.ts` (#12: `embedOptions()`, each invalid option its default; `embedLocale()`; #36: `embedQuery()`, which `embedOptions()` reads back, `embedUrl()`, `embedHeight()`, `embedCode()` and `embedSites()`; `getEmbedHeadlines()`, sent with `credentials: 'omit'`, which `apiRequest()` accepts for it only), `settings.ts` (the `agt_dispatch_settings` `localStorage` object), `maintenance.ts` (FE-5), `logs.ts` |
| `src/components/` | `SettingsModal.tsx`, `MaintenanceNotice.tsx`, `Icons.tsx` (FE-7), `useDialog.ts` (A11Y-2) |
| `src/admin/` | Admin dashboard: `AdminApp.tsx` (setup, sign-in, tabs: Articles, Images, Civilizations, Members, Discord, Settings, Server log, Audit log, Backup & restore, Account), the panels (`ArticlesPanel.tsx`: #8, every article but drafts with its filter and counts, through the shared `ManagedArticles` with `adminSource()`; `ImagesPanel.tsx`: #9, UPL-4, the summary, Remove unused images and the shared `ImageBrowser` with previews from `…/file`; `MembersPanel.tsx`: MEM-7; `DiscordPanel.tsx`: #11, DSC-5, each webhook's state, counts and test message, and the messages given up with their translated reasons; `CivilizationsPanel.tsx`: #11, FET-6, the entries with search, filter and checkboxes, Select or Clear all shown, Mark all as seen, Sync now and the sync's status with its translated reason), `admin.css` |
| `src/agt-base.css`, `src/styles.css` | The AGT base stylesheet, copied unmodified (UI-16), and the app's own rules |
| `public/` | The AGT logo, the fonts and their licence files, copied unmodified from the spec's `assets/` (UI-15; `server/test/assets.test.ts` checks them by SHA-256) |
| `tests/e2e/`, `playwright.config.ts` | Browser tests (TEST-6): `setup.e2e.ts` runs first-run setup; `fixtures.ts` fails a test on any console error or CSP violation; `fake-iam.ts` is a fake AGT IAM that `playwright.config.ts` starts on port 4182 for `iam.spec.ts` (IAM-11); `seed.ts` writes articles straight into the server's database with plain SQL (and their `articles_fts` rows) for `articles.spec.ts`; `images.spec.ts` (#9) covers Insert image, the cover, My images and the Images tab; `discovery.spec.ts` (#10) search, author pages, statistics and share links; `fake-discord.ts` is a fake Discord webhook (port 4183, `GET /messages` lists what it took) that the staff webhook posts to, and `discord.spec.ts` (#11) covers the Discord tab; `fake-directory.ts` is a fake civilization directory (port 4184, the fixture cut of the real one; `POST /fail` and `/recover`) that the test `config.yaml`'s `civilizations.sourceUrl` names, and `civilizations.spec.ts` (#11) covers the Civilizations tab; `embed.spec.ts` (#12, EMB-3) serves a host page on a loopback port that the test `config.yaml`'s `embed.allowedOrigins` lists (and one it does not), and checks the headlines, the options and their fallbacks, links in a new tab, no cookie, axe and 280 px at 2× text; its articles carry release dates in the year 4000 and are deleted afterwards, and it covers the footer's Embed headlines dialog (#36); the test `config.yaml` sets `site.publicUrl` to the test server; `export.spec.ts` (#33) covers Download as Markdown and the ZIP exports of a Reporter, an Editor and the Admin, and `import.spec.ts` (#33) the import of files and of a folder, its preview, a duplicate and another member's image; `all-articles.spec.ts` (#42) covers All articles with its status filter and Edit on the article page for each role; `editor.spec.ts` (#48) the text's bar and its icons' dialogs, the preview beside the text, and images, check lists and headings in the visual editor |
| `Dockerfile`, `docker-compose.yml`, `.env.example`, `deploy/` | DEP-1 image, DEP-2 Compose stack, the secrets template (DEP-4), the systemd unit (DEP-7) and the Caddy example (DEP-10) |

## Conventions and gotchas

- **Versioning (§21):** since 1.0.0, VER-3..VER-6 apply in full: major for a break (VER-3), minor for a new
  feature, setting, field or additive migration (VER-4), patch for a fix (VER-5). A major version's CHANGELOG section
  has **Upgrade notes** (`server/test/version.test.ts`). Removing or renaming an API field or route, a `config.yaml`
  key or an environment variable, or making a request field required, is a major change after at least one minor
  release that lists it under **Deprecated** (VER-10). The PR description states the level and the rule. Each PR
  sets `package.json` with `npm version X.Y.Z --no-git-tag-version` relative to the last released tag and adds its
  entries under `## [X.Y.Z] - Unreleased` in `CHANGELOG.md`; if `main` already carries an unreleased version at that
  level or higher, keep it (VER-8). Docs-only, test-only, CI and `AGENTS.md` changes need no bump (VER-6). Create
  tags and GitHub Releases only when the maintainer asks (VER-12).
- **Spec work:** cite rule IDs in commits and PRs (WF-2). One concern per PR (WF-3); each sub-issue of #2 is one or
  more PRs of its own. When a PR adds a deviation, add its row below in the same PR.
- **Server structure (SRV-1..SRV-3):** only `server/index.ts` reads `process.env`; a new variable must be in the CFG-2
  set (`AGT_DISPATCH_*`). Everything else gets what it needs from the `AppContext` passed to `buildApp()`.
- **API routes:** every `/api/` route declares `config: { writesData }` (registration throws otherwise), TypeBox
  schemas (`params`, `querystring`, `body`, every success response and `default` via `errorResponses`), an
  `operationId`, `tags`, a `summary` and `security` (`SECURITY.*`). Response schemas list every field: the serializer
  drops undeclared ones, which also keeps public responses public (API-3). `server/test/openapi.test.ts` fails if a
  route is incomplete or its security is wrong. Multipart bodies are documented with `config.multipartBody`.
- **Errors (API-6, I18N-6):** throw `HttpError` with a snake_case code listed in `ERROR_CODES` / `ADMIN_ERROR_CODES`
  (`src/lib/errors.ts`) and field errors built with `fieldError()`. Every code needs an `error.<code>` / `field.<code>`
  string in all 10 locales. The UI shows errors only through `errorText()` / `fieldErrorText()` (admin:
  `errorMessage()` / `fieldMessage()`), never the English `message`.
- **Data writes (BAK-8):** `writesData: true` means the route changes the main database or `uploads/`; session rows and
  the log store are not data. Every writing function in `server/repository.ts` calls `assertDataWrite()` and throws
  outside `withDataWrite()`. Startup and restore write as the operation owner (`asOperationOwner()`).
- **Schema changes:** add `server/migrations/NNNN_<snake_case>.sql` (STRICT tables, `TEXT` UUIDv4 IDs from
  `crypto.randomUUID()`, ISO 8601 UTC times, `created_at`/`updated_at`; DATA-6..DATA-8), append it to `MIGRATIONS` and
  new tables to `EXPECTED_TABLES` in `server/db.ts`. Never edit a migration once it is on `main` in a release.
- **Configuration:** non-secret settings live in `config.yaml` (documented, commented out, in `config.example.yaml`);
  a dashboard-editable setting is an `EDITABLE_SETTINGS` entry plus its `config.yaml` key. Anything that writes the
  `settings` table must refuse or skip keys `config.yaml` defines (CFG-8).
- **Logging (§13):** user actions go to the audit log only, through `setAudit(request, { targetType, targetId,
  details })`; `details` hold names, changed field names and counts, never passwords, bodies or failed values.
  Server-caused entries use `app.log` with a `source`. Never `console.*` in the server.
- **Security (do not weaken, WF-4):** the API is the authorization boundary. Articles above a reader's security level
  are invisible (`404`), never redacted. Never widen the CSP (only `/embed` changes `frame-ancestors`, EMB-2), never
  add CORS (SEC-6), never use `dangerouslySetInnerHTML` (SEC-11), no CDN assets (SEC-14). No outbound requests from
  the server except `IamClient` to `iam.baseUrl` while AGT sign-in is on (§9.5, IAM-2) and `DiscordClient` (`server/discord.ts`) to
  the webhooks while Discord is on (§10.9), and the civilization list's `ListFetcher` (`server/listFetch.ts`) to `civilizations.sourceUrl` when the Admin syncs or the job runs (§10.10); tests use fake services on a loopback port. Never log, store or return passwords, IAM tokens, `AGT_DISPATCH_IAM_API_KEY` or the Discord webhook
  URLs. Links from settings or content are shown only as absolute `http:`/`https:` URLs with
  `rel="noopener noreferrer"` (SEC-13, `safeHttpUrl()`).
- **Frontend (§14–§16):** no router, no state library (STACK-2), no CSS framework (STACK-3). Call the API only
  through `apiRequest()`; every dialog uses `useDialog()` (A11Y-2); `localStorage` only through `src/lib/settings.ts`.
  CSS adds to `src/agt-base.css` and never edits it or redefines its tokens (UI-16): Dispatch uses the standard AGT
  theme.
- **Reading (#7):** an article is readable only through `READABLE` in `server/repository.ts` (published, not deleted,
  `security_level` at most the reader's; visitors 0). Every query that returns or counts articles for readers uses it, search, author pages, statistics and the Atom feed (level 0) included; an
  unreadable article answers `404 not_found` like a missing one, never a redacted body. Article routes read
  `request.viewer`/`readerLevel()`, never cookies. Render bodies only through `src/components/Markdown.tsx`; never add
  `rehype-raw`. Every write of an article keeps `articles_fts` in step.
- **Writing and review (#8):** who may see and do what lives once in `src/lib/articleRules.ts`; change it there and
  in `writing.test.ts` and `articleRules.test.ts`. An article the actor may not see (someone else's draft, a deleted
  article for anyone but Chief Editors and the Admin, any article above the actor's level: the final one, or the
  suggested one before approval; its author's own included) answers `404`, never `403`, and stays out of every
  list, the author's own too. Every change takes the article's `version` (`409
  conflict` when stale) and adds an `article_events` row; an author's own edits before approval do not. Nobody sets a
  level above their own. The Admin moderates every level but never edits content or decides proposed edits. Raising
  an article above level 0 clears `announce` and unpins it in the same write. Request schemas refuse undeclared
  properties (`removeAdditional: false` in `server/app.ts`).
- **Images (#9, spec §7.4, SEC-9):** uploads are checked by their bytes through `checkImage()`, never trusted by name
  or declared type, never SVG. An article's uses of uploads (the uploads its body and cover URL name, however the address is
  written (`server/markdownUploads.ts`), its cover upload, an
  open proposed edit's body) are found by the server and kept in step by the repository in the write's transaction,
  with `unused_since`; never take them from the client. A content write may add only an upload its writer uploaded
  (`checkReferences()` in `ArticleService`, `400 not_allowed`); keep that check in every write that saves content. Who
  reads an upload is `uploadAccess()`: never widen it, or an image becomes readable above its article's level. Deletes
  of unused uploads put the condition in the `DELETE` and remove only the files it returns, after the commit.
- **Members (§9.4, §9.5):** roles are `Reader < Reporter < Editor < Chief Editor` (`src/lib/api.ts`); authorize member
  routes with `roleAtLeast()` on the server (`403 forbidden`), never by hiding UI, and reading by the member's
  `securityLevel` (0–5, MEM-2). Handlers read `request.member`, never cookies. Anything that ends a member's access
  (password set, deactivation, a role or security level change, deletion, the Admin's sign-out, `iam.enabled` off)
  deletes their `member_sessions` rows in the same write (AUTH-4); role and level handling needs regression tests. A
  member's `displayName` is their byline, unique ignoring case (`name_key`); an AGT member's is their Traveller Name,
  and their role and level come from AGT IAM at every sign-in. Deleting a member keeps their articles, with the name
  as text. Member sessions are never backed up and every restore empties them (MEM-9).
- **Translations (§17):** every string the UI shows comes from `src/translations.ts` or `src/admin/i18n.ts`, in all 10
  locales, with the same `{{placeholders}}`; `src/lib/translations.test.ts` and `adminTranslations.test.ts` fail on a
  missing key. Article content and setting values (names, titles) stay as entered.
- **Tests:** server tests in `server/test/*.test.ts`, client tests next to their file in `src/lib/`, both `node:test`
  with `node:assert/strict`, read repository files by paths relative to the repository root. UI behaviour is tested in
  the browser (`tests/e2e/`, one worker, axe WCAG 2.2 AA, every UI-12 width). A UI change runs `npm run test:e2e`.
  Never skip or weaken a test to make a change pass (TEST-5).
- **Dependencies:** a new runtime dependency needs a reason in the PR (STACK-1). Every dependency with an install script
  needs an `allowScripts` decision (`npm install-scripts approve|deny <pkg>`, STACK-7); `esbuild` and `better-sqlite3`
  are approved. `react-markdown` and `remark-gfm` render article bodies (#7), as in the AGT Event Calendar, and the
  server reads the uploads a body names with `unified` and `remark-parse`, the same parser (#9);
  `@mdxeditor/editor` is the visual editor (#8, the deviation below), as in the AGT Knowledge Base.
- Update `README.md` when a change affects setup, configuration or user-visible behaviour.
- Commit subjects are short and imperative, with `Refs #<issue>` in the body when working from an issue.

## Deviations from the AGT web app spec

This table is the only list of Dispatch's deviations (plan §11).

| Rule | What differs | Why |
| --- | --- | --- |
| STACK-3, UI-9, A11Y-2 | `@mdxeditor/editor` (the **Visual** mode of the article text, #8) brings its own toolbar, select and link-dialog components (Radix-based) instead of `.button`/`.modal-*` classes and `useDialog`. Opening its block-type select makes Radix add two `<style>` elements, its scroll lock and a rule that hides the list's scroll bar, which the CSP blocks (`style-src-elem`): the select works, but the page keeps scrolling while it is open and the list may show a scroll bar. Its select keeps focus from returning to the trigger on close; `RichMarkdownEditor.tsx` puts it back after Escape | Rich Markdown editing is what Reporters asked for, and no reasonable plain-React replacement exists; ported from the AGT Knowledge Base, which lists the same row. Limits: used only inside the article form, which always offers plain Markdown too; headings (Heading 1–3 in its menu, stored as `##`–`####`, #48), bulleted, numbered and check lists, quotes, rules, links, bold, italic and images only (no tables, no underline); images only through Dispatch's `ImageDialog.tsx` (`RichImageDialog` in `RichMarkdownEditor.tsx`: the required description, the upload route, and Edit image for the description alone) and never resized, which would store HTML; `noTagImagesPlugin()` removes `imagePlugin()`'s importers of HTML and JSX `<img>` tags, so a text with one stays unsupported and falls back to plain Markdown, never parsed as HTML (SEC-11, SEC-12); its check lists' `<ul>` is marked `role="group"` (`useCheckListGroups()`), since Lexical makes their items checkboxes; styled with AGT tokens through its own CSS variables and public classes (`styles.css`), never by overriding UI-9 classes; its strings go through its `translation` prop (`mdx.*` in `src/translations.ts`, `src/lib/editorTranslation.ts`); its popovers must still pass the TEST-6 checks (keyboard opening, Escape closes, focus returns, axe WCAG 2.2 AA). `tests/e2e/writing.spec.ts` checks the CSP behaviour and the select's focus, and runs axe on the editor; `tests/e2e/editor.spec.ts` (#48) checks images, check lists and heading levels |
