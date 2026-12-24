# Changelog

All notable changes to AGT Dispatch are documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html), as described in §21 of the
[AGT Web Application Specification](docs/agt-webapp-spec.md).

## [1.3.0] - 2026-12-24

### Added

- **Filtered article list** ([#55](https://github.com/agtdarkshadow04/agt_dispatch/issues/55)): `GET /api/member/articles?scope=list` lists every article the member may see:
  their own, published ones within their security level, and for Editors and above every other article but drafts,
  with deleted ones for Chief Editors. It takes `statuses` (any of `draft`, `submitted`, `changes_requested`,
  `rejected`, `scheduled`, `published`, `unpublished`; `proposed` for Editors and above; `deletion_requested` and
  `deleted` for Chief Editors, `403 forbidden` otherwise), `author=me`, the search's `q`, `from`, `to`, `category`
  and `civilization`, and `sort`/`order`; it answers with the `total`, the pinned article first. A Reporter's row of
  another member's published article carries no history, notes or actions.
- **Sorting** ([#55](https://github.com/agtdarkshadow04/agt_dispatch/issues/55)): `GET /api/articles/search` and `GET /api/member/articles` take `sort` (`date`, `title`,
  `category`, `author`) and `order` (`asc`, `desc`); title, category and author sort ignoring case. Their cursors
  carry the sort, so a cursor of another sort is refused with `400 invalid_request`, as is `order` without `sort`
  (API-8).
- **Exporting chosen articles** ([#55](https://github.com/agtdarkshadow04/agt_dispatch/issues/55)): `GET /api/member/articles/export` takes `ids`, the articles to export, separated
  by commas (at most `news.pageSize` × 4); it then exports those of them the member may export: their own, drafts
  included, and the published articles they can read, whatever their role. `GET /api/member/articles/{id}/export`
  downloads one article as a Markdown file, with the same rules, audited as a download.
- **Pin the toolbar** ([#55](https://github.com/agtdarkshadow04/agt_dispatch/issues/55)): a pin icon button at the end of the article list's toolbar keeps it, and the
  action bar, right below the header while the list scrolls; only while it is stuck there does the header's backdrop
  extend behind it. Off by default; the choice is kept with the display settings (`pinToolbar`).

### Changed

- **The article list** ([#55](https://github.com/agtdarkshadow04/agt_dispatch/issues/55)): the front page, search, My articles, All articles, Deleted, the review queue and the
  deletion requests are one list narrowed by filters. Its toolbar has a search field, a **Filters** button with how
  many filters are active, a chip for each active filter that removes it, and the number of articles. The Filters
  dialog has **Author** (Anyone or Me, for writers), **Status** (the statuses the member's role may see, as above),
  the dates, the category and the civilization. Rows show the title with the pin, status and level, then the date,
  category and author, an **Edit** button and a **More actions** menu (every other action the article allows,
  **Download as Markdown** and **Details**). Clicking a row selects it; while articles are selected an action bar
  replaces the toolbar with **Clear selection**, the count, and icon buttons for **Submit**, **Withdraw**,
  **Unpublish**, **Republish**, **Delete**, **Restore** and **Export** (`.md` for one, ZIP for several), each with
  how many of the selected articles it applies to; each asks first and says what worked ("4 deleted, 1 changed by
  someone else"). The Date, Article, Category and Author headers sort the list each way (`aria-sort`). Below 760 px
  each row is two lines. The **Search**, **My articles**, **All articles**, **Deleted articles**, **Review** and
  **Deletion requests** links under the header are gone; `?page=search` takes the filters (`status`, `author=me`),
  and `?page=my-articles`, `all-articles`, `deleted`, `review` and `deletions` still work and open the list with the
  matching filters (FE-4). For Editors and above the toolbar also has **Moderation**, a toggle beside Filters
  with a count of what waits for the member: on, it filters the list to Submitted and Proposed edit, and Deletion
  requested for Chief Editors; off again, it removes that Status filter ([#60](https://github.com/agtdarkshadow04/agt_dispatch/issues/60)). Visitors get the same list, of the published articles, without checkboxes or actions: the
  front page's **Latest news** table and **Show older articles** are gone ([#60](https://github.com/agtdarkshadow04/agt_dispatch/issues/60)), and `news.frontPageDays` now only
  shapes `GET /api/articles/front-page`.
- **Search** lists the pinned article first ([#55](https://github.com/agtdarkshadow04/agt_dispatch/issues/55)), as the front page does.
- **Header buttons** ([#55](https://github.com/agtdarkshadow04/agt_dispatch/issues/55)): the header has icon buttons for **Write an article** and **Import Markdown files** (writers;
  Import moved there from My articles), **Categories** (Chief Editors, a dialog) and **Statistics** (everyone, a dialog whose counts link to the articles
  they count), before the support link, the account button and Settings. Writers whose articles were sent back to
  them also get **Changes requested** with their count, which lists those articles. At narrow widths and large text sizes the
  buttons wrap onto a second row instead of widening the page (UI-12).
- The **Front page**, **Statistics** and **Write an article** links under the header, **Manage categories** on the
  front page, **Write an article** and **Export as Markdown (ZIP)** on My articles are gone: the logo leads home, and
  the header buttons and the list's Export replace the rest. `?page=categories` and `?page=stats` still work and open
  their dialog over the front page (FE-4).

### Fixed

- **Categories:** after **Move up** or **Move down**, keyboard focus could be lost instead of staying on the moved
  category's button. The buttons are disabled while the move is saved, and focus went back before they were enabled
  again. It now goes back once they are (A11Y-3).

## [1.2.0] - 2026-12-19

### Added

- **All articles** ([#42](https://github.com/agtdarkshadow04/agt_dispatch/issues/42)): a writing page for Editors
  and Chief Editors (`?page=all-articles`, `GET /api/member/articles?scope=all`) with every article within their
  security level, last changed first, except deleted articles and other members' drafts, filtered by status with the
  count of each (`status`, and `statuses` in the answer). Each card offers the actions the rules allow, so Chief
  Editors reach other members' articles to edit them; the rules themselves are unchanged.
- **Edit on the article page** ([#42](https://github.com/agtdarkshadow04/agt_dispatch/issues/42)): **Edit**, or
  **Propose an edit** for its Reporter, on an article's page for whoever the rules allow, as on the writing lists.
- **Button alignment** ([#47](https://github.com/agtdarkshadow04/agt_dispatch/issues/47)): a button's title may
  name an alignment after its style, `"button:primary:left"`, `:center` or `:right`. A paragraph of buttons only
  shows its row aligned as its first button says; without an alignment it stays centred, so existing articles look
  the same, and buttons inside a sentence ignore it. An unknown alignment shows a normal link. **Insert button** has
  an **Alignment** choice (Centre, Left, Right) with a preview, and writes no alignment for Centre.
- **The editor's bar** ([#48](https://github.com/agtdarkshadow04/agt_dispatch/issues/48)), laid out as in the AGT
  Knowledge Base: **Plain Markdown** and **Visual Markdown**, then **Insert image**, **Insert button**, a link to the
  Markdown Guide and an eye button that shows or hides the preview, which sits beside the text on wide screens.
- **Images and check lists in the visual editor** ([#48](https://github.com/agtdarkshadow04/agt_dispatch/issues/48)):
  its toolbar inserts images through Dispatch's dialog, with the required description, at the caret, and the page's
  **Insert image** no longer switches to plain Markdown; **Edit image** changes an image's description. Images cannot
  be resized, so they stay plain Markdown. The toolbar adds check lists (`- [ ]`).

### Changed

- **The write page's controls in the editor bar**: **Insert image**, **Insert button**, **Save draft** (or **Save
  changes**) and **Submit for review** are icon buttons in the text's bar, beside the guide and the preview, each
  named by its tooltip and accessible name; Save uses the AGT Knowledge Base's save icon. The cover image and the
  article's details (release date, location, category, civilization, suggested or final level, Announce on Discord)
  moved into the **Cover image** and **Article details** dialogs, opened from two more icons; a line under the text
  sums them up. Save or Submit opens the dialog that holds a mistake, and marks its icon until it is fixed. On an
  article you can only read, both dialogs and the preview still open, with the fields disabled.
- **Heading names** ([#48](https://github.com/agtdarkshadow04/agt_dispatch/issues/48)): the visual editor's block
  menu names the headings Heading 1–3, as in the AGT Knowledge Base; they are still stored as `##` to `####`, below
  the article's title.

## [1.1.0] - 2026-12-18

### Added

- **Inline buttons** ([#34](https://github.com/agtdarkshadow04/agt_dispatch/issues/34)): a link whose title is
  `button:primary`, `button:secondary` or `button:subtle`, such as
  `[Join the expedition](https://example.org/signup "button:primary")`, shows as a button in that style: filled,
  outlined, or quiet and text-like. It stays an ordinary link, with the same rules as every link (absolute `http:` or
  `https:` addresses only, a new tab, `rel="noopener noreferrer"`), and other renderers show a normal link; any
  other title, an unknown style included, shows a normal link. A paragraph of buttons only shows them as a centred
  row. **Insert button** on the write page, in plain and in visual mode, writes one at the caret from its text,
  address and style, with a preview, in all 10 languages.
- **Markdown export** ([#33](https://github.com/agtdarkshadow04/agt_dispatch/issues/33)): **Download as Markdown**
  on an article's page, on the writing lists' cards and on the Admin's Articles tab saves one article as
  `<releaseDate>-<slug>.md`: a YAML header (`title`, `summary`, `releaseDate`, `location`, `category`,
  `civilization`, `level`, `cover`, `coverAlt`, `author`, `published`), then the text exactly as stored, with
  Dispatch's image addresses made absolute on `site.publicUrl` or the page's origin. **Export as Markdown (ZIP)** on
  My articles (`GET /api/member/articles/export`: the member's own articles, drafts included, and for Editors and
  Chief Editors every published article they can read) and on the Admin's Articles tab
  (`GET /api/admin/articles/export`: every article but drafts and deleted ones) downloads one such file per article,
  audited with the count only.
- **Markdown import** ([#33](https://github.com/agtdarkshadow04/agt_dispatch/issues/33)): **Import Markdown
  files** on My articles reads `.md` files or a whole folder in the browser (the server never receives a file), shows
  a preview of what each becomes, and creates one draft of the member's per file through the ordinary create route
  and its checks: categories and civilizations matched by name, the level capped at the member's own, this site's
  image addresses turned back into uploads, and another member's image refused. A file whose title and release date
  match an article the member can see is still imported, with a notice; `GET /api/member/articles/similar` finds
  those articles.
- **Embed headlines** ([#36](https://github.com/agtdarkshadow04/agt_dispatch/issues/36)): a footer link, shown while
  `embed.allowedOrigins` lets some site frame the embed, opens a dialog that builds the embed's `<iframe>` code from
  its options (count, category, thumbnails, background and language), with a title in the chosen language and a
  height that suits the count, on `site.publicUrl` or the page's origin. **Copy code** copies it and **Open preview**
  opens the embed with those options in a new tab; the dialog says on which sites the code works.
  `GET /api/settings/public` gains `embedOrigins`, the configured `embed.allowedOrigins`.

## [1.0.1] - 2026-12-18

### Fixed

- **The header's brand takes you home** ([#37](https://github.com/agtdarkshadow04/agt_dispatch/issues/37)): the AGT
  logo and the site name in the public header are now a link to the front page, from every page, as in the other AGT
  apps.
- **The footer matches the other AGT apps** ([#35](https://github.com/agtdarkshadow04/agt_dispatch/issues/35)): the
  AGT Event Calendar's links (Home, About, Team, Contribute, Galactic Archives, Engage, AGT NAVI, Terms, Support,
  Copyright) and its copyright line, in all 10 languages. **Support** still goes to `site.supportUrl`, and the
  **Atom feed** link stays last while `site.publicUrl` is set.

## [1.0.0] - 2026-12-17

### Added

- **The app's skeleton** ([#5](https://github.com/agtdarkshadow04/agt_dispatch/issues/5)), following the
  AGT Web Application Specification 8.1.0 and built from the HTF Operations Log's skeleton, itself built from the
  spec's reference implementation, AGT Event Calendar 3.1.0:
  - **Server:** Fastify 5 with a SQLite database (`better-sqlite3`), migrations at startup, the security headers,
    rate limits and an OpenAPI 3.1 document at `/api/openapi.json`. It refuses to start with one clear line on an
    invalid config, a database or log store newer than the app or damaged, a failed restore, an invalid setup
    password or a port in use.
  - **First run and the Admin:** setup with `AGT_DISPATCH_SETUP_PASSWORD`, sign-in, sessions and the password
    change.
  - **Admin dashboard** (`/admin`): **Settings**, **Server log**, **Audit log**, **Backup & restore** and **Account**
    tabs.
  - **Settings:** `site.title`, `site.supportUrl`, `news.frontPageDays` (default 60), `news.pageSize` (default 25),
    the backup limits and log retention in the dashboard; `site.publicUrl` in `config.yaml` only, returned by
    `GET /api/settings/public` as `publicUrl`.
  - **Public page** (`/`): the page chrome and display settings (language, time zone, text size) in all 10 locales.
  - **Deployment:** Docker Compose (service `dispatch`, port 8084 on loopback, volume `dispatch-data`) or a systemd
    service (`deploy/agt-dispatch.service`), with a Caddy example.
  - **Docs:** the README and the API guide (`docs/API.md`).
- **Members and AGT sign-in** ([#6](https://github.com/agtdarkshadow04/agt_dispatch/issues/6), spec §9.4, §9.5):
  - **Roles and levels:** Readers, Reporters, Editors and Chief Editors (MEM-1), each with a security level from 0
    to 5 (MEM-2). A member's display name is their byline: 1–42 characters, unique ignoring case.
  - **Members tab** in the admin dashboard (MEM-7): create local members (username, display name, role, security
    level, password), search, edit, deactivate, set passwords, sign out on all devices and delete. Changing a role or
    security level, deactivating, setting a password and signing out end the member's sessions (AUTH-4). Deleting a
    member keeps their articles, with the name as text.
  - **Sign-in page** (`/?page=login`) and an account button in the header (MEM-8) with the member's details, the
    password change (which keeps the current session), Sign out and **Sign out on all devices**.
  - **Remember me** (MEM-11, off by default): the dashboard settings `session.rememberMe` and
    `session.rememberMeDays` (default 30). Turning it off or lowering the days shortens existing remembered sessions,
    also at startup.
  - **AGT sign-in** (off by default): members sign in with their AGT account through AGT IAM, which sets their name,
    role and security level at every sign-in; links to AGT IAM to reset or change the password (IAM-10). New
    `config.yaml` keys `iam.baseUrl`, `iam.appId`, `iam.timeoutSeconds`, `iam.defaultRole` (`Reader`) and
    `iam.roleMap`, the dashboard setting `iam.enabled`, and the secret `AGT_DISPATCH_IAM_API_KEY`. Settings shows
    whether it works.
  - **API:** `POST /api/member/login`, `POST /api/member/iam/login`, `POST /api/member/logout` (with `allDevices`),
    `GET /api/member/session`, `POST /api/member/password`, `/api/admin/members` with
    `POST /api/admin/members/{id}/logout`, and `GET /api/admin/iam`; `GET /api/settings/public` gains `iam` and
    `rememberMe`.
  - Backups include members and their password hashes, never their sessions; a restore signs every member out (MEM-9).
- **Articles and reading** ([#7](https://github.com/agtdarkshadow04/agt_dispatch/issues/7), plan §4–§6, §9):
  - **Front page** (`/`): the pinned article, then a table of the articles released in the last `news.frontPageDays`
    days, newest first, with the Earth and AGT dates, title and summary, category, location and byline with the
    civilization; the security level for signed-in members. **Show older articles** pages through the rest,
    `news.pageSize` at a time.
  - **Article page** (`/?article=<id>`) with the body rendered from Markdown without raw HTML (SEC-12).
  - **Visibility:** visitors read level 0, members their own security level; anything above, and anything not
    published, is invisible everywhere (`404`).
  - **Categories:** Announcements, Events, Community News and Game News to start with; Chief Editors add, rename,
    reorder, retire and restore them (`/?page=categories`).
  - **Civilizations:** the 44 civilizations of the AGT civilization directory, ready for the article form (#8).
  - **API:** `GET /api/articles/front-page`, `GET /api/articles/older`, `GET /api/articles/{id}`,
    `GET /api/categories`, and the Chief Editors' `/api/member/categories` routes.
  - New runtime dependencies `react-markdown` and `remark-gfm` render article bodies, as in the AGT Event Calendar.
  - Backups count articles in their summary.
- **Writing and review: the API** ([#8](https://github.com/agtdarkshadow04/agt_dispatch/issues/8), plan §3, §4; the
  writing pages and the Admin's Articles tab follow):
  - **Drafts:** Reporters and above write drafts, saved on the server; only their author sees one, and deletes it
    for good. The release date and category are required even in a draft.
  - **Review:** submitting, withdrawing, asking for changes with a note, rejecting and redrafting. The review queue
    is oldest first; Editors approve (their own drafts too) with the final level, release date, category,
    civilization and **Announce on Discord** (level 0 only, sent from #11). A release date after today schedules the
    article, and a job publishes it at the start of that day (UTC); Editors publish it now or unschedule it.
  - **Levels:** nobody sets a level above their own, and moderation covers only articles at or below the member's
    level; Reporters may not submit a past release date.
  - **After approval:** Editors edit in place ("Updated"), unpublish and publish again; a Reporter proposes edits of
    their own published article, which an Editor accepts, sends back or rejects. Raising an article above level 0
    clears Announce on Discord and unpins it.
  - **Pinning:** Chief Editors and the Admin pin one published level-0 article; unpublishing or deleting it unpins it.
  - **Deletion:** authors request the deletion of their approved articles; Chief Editors and the Admin decide, and
    delete and restore articles. A deleted article disappears at once, stays restorable for 30 days, and is then
    removed for good by the article job, which runs every five minutes.
  - **History:** every change is at the article's version (`409 conflict` otherwise) and adds a history entry.
  - **API:** `/api/member/articles*` (with `GET /api/member/articles/counts` for the header) and the Admin's
    `/api/admin/articles*`, which moderate every level but never edit content; error code `revision_open`.
- **Writing and review: the pages** ([#8](https://github.com/agtdarkshadow04/agt_dispatch/issues/8), plan §4, §6):
  - **Write an article** (`/?page=write`): title, summary, the text in plain Markdown or a **visual editor**, a live
    preview, release date, location, category, civilization and the suggested level; drafts save themselves every
    few seconds. The same page edits a draft, an article sent back for changes, an approved article (Editors: the
    final level and Announce on Discord too) and a Reporter's proposed edit.
  - **My articles**, **Review**, **Deletion requests** and **Deleted** (`/?page=my-articles`, `review`, `deletions`,
    `deleted`), linked under the header for the roles that have them, with counts: each article with its status, its
    history, the latest note and only the actions the member may take, the dangerous ones asked first. Approving asks
    for the final level, release date, category, civilization and Announce on Discord; a proposed edit shows its
    changes line by line.
  - New runtime dependency `@mdxeditor/editor`, the visual editor, as in the AGT Knowledge Base (a deviation from
    STACK-3, UI-9 and A11Y-2, listed in `AGENTS.md`). Pasting Markdown into it keeps the formatting.
  - **API:** `GET /api/member/civilizations`, the selected civilizations for the form.
- **The Admin's Articles tab** ([#8](https://github.com/agtdarkshadow04/agt_dispatch/issues/8), plan §3, §12), the
  dashboard's first tab: every article but drafts, at every security level, filtered by status, the review queue,
  deletion requests or deleted articles, each with its count. The Admin approves (at any level from 0 to 5), sends
  back, rejects, schedules, publishes, unpublishes, pins, deletes and restores articles and decides deletion requests,
  but never edits an article's text or decides proposed edits (the review queue shows them, marked as an Editor's to
  decide). **API:** `GET /api/admin/civilizations`, every
  civilization with whether the article form offers it.
- **Images: the server** ([#9](https://github.com/agtdarkshadow04/agt_dispatch/issues/9), plan §5.2, spec §7.4,
  SEC-9):
  - **Uploads:** Reporters and above upload PNG, JPEG, WebP and GIF images (`POST /api/member/uploads`), checked by
    their bytes (never SVG; the declared type and file name must match, `415 image_rejected` otherwise), at most
    `uploads.maxImageBytes` (dashboard setting, default and maximum 10 MB) and `rateLimits.memberUploads` (60 per 15
    minutes). An article shows one through its path, `/uploads/<id>.<ext>`, in its text.
  - **Cover image:** an article's optional cover is an upload or an `https:` image URL, with its alt text, required
    once the article is submitted (`coverUploadId`, `coverUrl`, `coverAlt`; `cover` in the public article).
  - **Who sees an image:** anyone once a published level-0 article shows it; readers of a published article within
    their level that shows it; its uploader; and whoever sees an article or an open proposed edit that uses it in the
    writing pages. Anyone else gets `404`, the Admin cookie too (the Admin previews through the Images tab's route).
    A writer may add only images they uploaded themselves (`400 validation_failed`, field code `not_allowed`).
  - **Uses and expiry:** the server records which articles and open proposed edits use an image, in the same write,
    reading the text's links, images and reference definitions as the renderer does, however their address is written
    (entities, escapes, dot segments, percent-encoding, any host), and a cover URL that points at an image;
    an image unused for 24 hours is deleted by an hourly job (UPL-2, UPL-3).
  - **The Images tab's API** (UPL-4): `GET /api/admin/images` (with `unused` and `uploader` filters),
    `…/summary`, `…/{id}/file`, `DELETE /api/admin/images/{id}` (a cover that names it is emptied and the article's
    history says so; the text keeps its link and shows the missing-image fallback) and
    `POST /api/admin/images/cleanup`.
  - **My images' API** (UPL-5): `GET /api/member/images` and `DELETE /api/member/images/{id}`, for images used only
    in the member's own articles and proposed edits (`409 image_in_use` otherwise), while the dashboard setting
    `uploads.membersManage` (default on) is on (`403 member_images_closed` otherwise).
  - **Backups** carry every stored image and no stray file; a restore refuses an archive missing one (BAK-3). An
    image whose file is missing from `uploads/` is left out of the backup, with its uses and cover, and the server log
    says so with a warning. Deleting an image never changes existing backups, and restoring an older one brings it
    back (UPL-7).
- **Images: the UI** ([#9](https://github.com/agtdarkshadow04/agt_dispatch/issues/9), plan §5.2, spec §7.4):
  - **Insert image** on the write page uploads an image with its required description (A11Y-3) and puts it into the
    text at the caret. The browser checks the file's type and size first; the server still reads its bytes.
  - **Cover image** on the write page: upload one, or give an `https:` address, with its description; replace or
    remove it. The article's page shows it above the text.
  - **My images** (`?page=images`, UPL-5), linked from the account dialog while `uploads.membersManage` is on: the
    member's own images with their uses, **Unused only**, and **Delete** after a confirmation.
  - **The Images tab** (UPL-4): the summary, **Unused only**, each image previewed from `…/file` with its type, size,
    upload time, uploader and uses (or when it expires), **Delete** and **Remove unused images**, both asked first.
- **Discovery: the server** ([#10](https://github.com/agtdarkshadow04/agt_dispatch/issues/10), plan §6). Every
  result and count covers only the articles the reader may read:
  - **Search:** `GET /api/articles/search` with words over the title, summary, body and location (each word matched
    as the start of a word, all required, FTS5 syntax never passed through), release dates `from` and `to`, a
    category and a civilization; newest first, paged with cursors (API-8), with the `total`. `GET
    /api/articles/search-choices` lists every category and civilization with an article the reader may read, for the
    search form.
  - **Author pages:** `GET /api/authors/{id}`, a member's current name and their articles, newest first; `404` for a
    deleted member and for one whose articles the reader may read none of.
  - **Statistics:** `GET /api/articles/stats`, articles per release month, category, civilization and author (the 50
    with the most articles, and how many there are); a deleted member's articles count under their byline.
  - **Atom feed:** `GET /api/articles.atom` (RFC 4287), the 50 most recently published level-0 articles with absolute links on
    `site.publicUrl`; `404` while it is not set.
- **Discovery: the pages** ([#10](https://github.com/agtdarkshadow04/agt_dispatch/issues/10), plan §6), linked
  from a **Reading** bar under the header (Front page, Search, Statistics):
  - **Search** (`?page=search&q=…&from=…&to=…&category=…&civilization=…`): words, release dates, and a category or
    civilization chosen from all those of the articles the reader may read; checked in the browser with the server's rules
    first (FE-6), kept in the address bar (FE-4), with the number found and **Show more articles**.
  - **Author pages** (`?author=<member id>`): every byline links to its author's page, except a deleted member's.
  - **Statistics** (`?page=stats`): tables per month, category, civilization and author, each row linking to the
    articles it counts.
  - **Share links** under each article: X, Reddit, Facebook and Bluesky for level-0 articles, as plain links built in
    the browser on `site.publicUrl` (or the page's own address), and **Copy link**, the only one restricted articles
    offer (SEC-13, SEC-14).
  - An **Atom feed** link in the footer while `site.publicUrl` is set.
- **Discord: the server** ([#11](https://github.com/agtdarkshadow04/agt_dispatch/issues/11), plan §7, spec §10.9),
  off by default, with two webhooks whose URLs are secrets in `.env`:
  - **Announcements** (`AGT_DISPATCH_DISCORD_ANNOUNCE_WEBHOOK_URL`, `discord.announce.enabled`): a level-0 article an
    Editor ticked **Announce on Discord** for is posted once, when it first goes live (at approval, **Publish now** or
    its scheduled day): its title, summary, cover image, Earth and AGT date, category and a link. Republishing never
    announces again.
  - **Staff messages** (`AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL`, `discord.staff.enabled`): a submitted article, a new
    or resent proposed edit and a deletion request each tell Editors their kind, level and category, with a link to
    the queue; never the title, text or author.
  - Messages are queued in the change's own transaction (`discord_outbox`, migration 0006) and sent every 30 seconds
    outside any data write, after checking the article may still be announced (DSC-4): up to 5 sends with backoff and
    Discord's `retry_after`; text kept literal and cut to Discord's limits; no mentions (DSC-3). A staff message
    about something no longer waiting is dropped. Each send is claimed before it goes out, so an accepted message is
    never posted twice; a run ends once a backup or restore begins. Turning a webhook off, and a restore, give up
    every pending message.
  - `GET /api/admin/discord` (each webhook's status and counts, the latest messages given up) and
    `POST /api/admin/discord/test` (a test message now; `409 discord_unavailable` while not available) (DSC-5);
    `discord.timeoutSeconds` (1–30, default 10) in `config.yaml`. A webhook URL that is set but not a Discord webhook
    stops the server with one line naming the variable; one that is on but missing something is a startup warning.
- **Discord: the Admin's tab** ([#11](https://github.com/agtdarkshadow04/agt_dispatch/issues/11), plan §7, DSC-5): a
  **Discord** tab after Members shows each webhook's state (on, off, or on without its URL or `site.publicUrl`, named),
  its messages waiting, sent and given up, **Send a test message**, and the latest messages given up with their
  article, attempts and translated reason. `GET /api/admin/discord` now returns each given-up message's
  `articleTitle`. The webhook URLs are never shown.
- **Civilizations: the directory sync** ([#11](https://github.com/agtdarkshadow04/agt_dispatch/issues/11), plan §5.3,
  spec §10.10):
  - `POST /api/admin/civilizations/sync` fetches the AGT civilization directory (`civilizations.sourceUrl`, default
    `https://civ.nms-agt.com/civilizations.csv`) and applies it. New entries arrive unselected and marked new;
    entries that left the directory are marked no longer listed and stay offered while selected. Nothing is deleted,
    and entries added by hand are never touched (FET-4).
  - The request is made outside any data write: one `GET`, no credentials, no redirects, `civilizations.timeoutSeconds`
    and `civilizations.maxBytes`. A failed sync changes nothing and records its reason code (FET-2, FET-3, FET-6).
    One sync runs at a time (`409 fetch_running`); an empty `sourceUrl` turns syncing off (`409 fetch_unavailable`).
  - `civilizations.syncIntervalHours` (dashboard, default 0) runs it on a schedule, never during a restore (FET-5).
  - `GET /api/admin/civilizations` now returns each entry's `source`, `listed`, `isNew` and `lastSeenAt`, and the
    sync's status (`fetch`).
  - `POST /api/admin/civilizations/selection` selects or clears entries, and `POST /api/admin/civilizations/seen`
    clears the New marks.
  - Migration 0007 adds `list_fetches`, the sync's status.
- **Civilizations: the Admin's tab** ([#11](https://github.com/agtdarkshadow04/agt_dispatch/issues/11), plan §5.3,
  FET-6): a **Civilizations** tab after Images lists every entry with a checkbox that offers it in the article form or
  stops offering it, a name search and a filter (selected, not selected, new, no longer listed), **Select all shown**
  and **Clear all shown** with a confirmation, and **Mark all as seen**. It shows the directory's address, the sync's
  schedule, the last sync and the last successful one with their counts, the last failure's translated reason, and
  **Sync now**.
- **Civilizations added by hand** ([#11](https://github.com/agtdarkshadow04/agt_dispatch/issues/11), plan §2, §5.3):
  Chief Editors add a civilization the directory lacks under **New civilization** on the Manage categories page
  (`POST /api/member/civilizations`). It is offered in the article form at once and a sync never touches it; a name
  the list already has, ignoring case, is refused: as `duplicate` when it is offered, and as `not_offered`, asking for
  the Admin's selection, when it is not. A mistyped one that no article names is deleted under **Civilizations added
  by hand** on the same page or with **Delete** on the Admin's Civilizations tab (`GET /api/member/civilizations/manual`,
  `DELETE /api/member/civilizations/{id}`, `DELETE /api/admin/civilizations/{id}`; `409 civilization_in_use`,
  `409 civilization_from_directory`); the Admin's list says whether an article names each entry (`inUse`).
- **The embed** ([#12](https://github.com/agtdarkshadow04/agt_dispatch/issues/12), plan §8, spec §10.11): a
  headline list other sites show in an `<iframe>`, at `/embed` only (`/embed.html` and `/embed/` are not served). It
  lists the newest level-0 articles with their Earth and AGT dates, title, summary and, with `images=1`, the cover's
  thumbnail; each headline opens the article in a new tab. Options in its address: `count` (1–20, default 5),
  `category`, `images`, `theme` (`dark` or `transparent`) and `lang`; an invalid value falls back to its default. No
  header, sign-in or settings, nothing kept in the browser, `noindex`. Its one read, `GET /api/embed/headlines`, never
  reads a cookie, and the page sends none. New config-file-only key `embed.allowedOrigins` (default
  `["https://nms-agt.com", "https://*.nms-agt.com"]`; `*` for any site, `[]` for none; an invalid entry refuses
  startup): only the `/embed` document's `frame-ancestors` names them and drops `X-Frame-Options` (EMB-2); every other
  response keeps `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
