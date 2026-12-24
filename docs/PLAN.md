# AGT Dispatch — development plan

Status: reviewed, ready to build. This plan is for the maintainer, the reviewers from the AGT Discord thread, and the
agents that build the app. It follows the
[AGT Web Application Specification](https://github.com/agtdarkshadow04/agt_webapp_specification) **v8.1.0**
(pinned at [`agt-webapp-spec.md`](agt-webapp-spec.md)); rule IDs below refer to that version. Step 1 (§11) added the
three optional sections this app needs to the spec in 8.1.0: Discord webhooks (§10.9), fetching a public list
(§10.10) and embeds (§10.11).

## 1. What we are building

AGT Dispatch is the Alliance of Galactic Travellers' community news feed: members write articles, Editors approve
them, and readers see the news newest first, each article only at or below the reader's AGT security level.

Decisions taken with the maintainer and the reviewers:

| Topic | Decision |
| --- | --- |
| Name | **AGT Dispatch** (brainstormed against *AGT Press Box* and *AGT News*) |
| Separate app | Yes: its own small SQLite app, not a section of the AGT Knowledge Base |
| Roles | Reader, Reporter, Editor, Chief Editor, mapped from AGT IAM tiers (§3) |
| Security levels | 0–5 (MEM-2); the writer suggests, the Editor decides; nobody sets a level above their own; restricted articles are invisible to lower levels |
| Approval | Editors and the Admin approve articles, Editors their own included; the history records who did |
| Release date | Required; shown as Earth date and AGT date; a future date schedules the article; Editors may backdate |
| Editing published articles | Editors and Chief Editors edit directly ("Updated"); a Reporter's edit goes back to review while the published text stays live |
| Editor | The AGT Knowledge Base's plain/visual Markdown editor (`@mdxeditor/editor`), with its recorded deviation (§11) |
| Deleting | Authors delete their own unapproved articles; once approved, only Chief Editors and the Admin delete, and authors request deletion; deleted articles are restorable for 30 days |
| Civilizations | Optional byline field from the AGT civilization directory; the Admin selects which entries are offered and syncs the list (§5.3) |
| Discord | **Announce on Discord** checkbox at approval (level 0 only), and a separate webhook for editor notifications; unpublishing has no effect on Discord; no email (§7) |
| Share links | X, Reddit, Facebook, Bluesky and Copy link: plain links, no scripts |
| Embed | A headline list other sites can embed, by default on `*.nms-agt.com` (§8) |
| Extras in 1.0 | Atom feed, author pages, article history, statistics |
| Look | Standard AGT theme: no theme deviation |

## 2. Identity (NAME-1, NAME-2, §2.1)

| Item | Value |
| --- | --- |
| Slug | `dispatch` (NAME-1: no `agt` prefix) |
| Display name (`site.title` default) | `AGT Dispatch` |
| Repository | `agtdarkshadow04/agt_dispatch` |
| npm package | `agt-dispatch` |
| Environment variables | `AGT_DISPATCH_*`: `_SETUP_PASSWORD`, `_CONFIG_FILE`, `_IAM_API_KEY`, `_DISCORD_ANNOUNCE_WEBHOOK_URL`, `_DISCORD_STAFF_WEBHOOK_URL` |
| Cookies | `agt_dispatch_session` (Admin), `agt_dispatch_member_session` (members, MEM-4) |
| `localStorage` | `agt_dispatch_settings` |
| Compose service / volume / image | `dispatch` / `dispatch-data` / `agt-dispatch:latest` |
| Local install | user `agt-dispatch`, `/opt/agt-dispatch`, `/etc/agt-dispatch/`, `/var/lib/agt-dispatch/`, `agt-dispatch.service` |
| Default port | **8084** (next free in the §2.1 registry) |
| Database | **SQLite** (DATA-2): articles are written a few times a day at most, by one process; nothing needs PostgreSQL. Full-text search with SQLite FTS5 |

Before any code (NAME-1): register the slug in the spec's app registry (step 1, §11).

## 3. Roles and security levels

Members follow §9.4 (MEM-1..MEM-11, Remember me included) and AGT sign-in follows §9.5 (IAM-1..IAM-12). Both local
and AGT accounts are supported; AGT sign-in is off by default (`iam.enabled`). There is no self-registration. What a
member may **read** depends only on their security level; what they may **do** depends only on their role.

| Who | AGT IAM tier (`config.example.yaml` `iam.roleMap`) | Can |
| --- | --- | --- |
| Visitor | — | Read level-0 articles, search them, use the Atom feed, share links and the embed |
| **Reader** | `READ` | Read articles up to their own security level |
| **Reporter** | `WRITE` | Everything a Reader can; write articles, keep drafts, submit them, suggest a level; edit their own articles until approved; withdraw a submitted or changes-requested article to a draft; revise a rejected one into a draft; delete their own drafts and changes-requested or rejected articles; propose an edit to their own published article (back to review); request deletion of their own articles |
| **Editor** | `SUBADMIN1`, `SUBADMIN2` | Everything a Reporter can; the review queue; approve (own articles included), request changes, reject; set the final level, release date, category and civilization; tick **Announce on Discord**; edit any published article directly; accept or reject Reporters' edits; unpublish and publish again |
| **Chief Editor** | `ADMIN` | Everything an Editor can; manage categories; add civilizations by hand; pin a featured article; delete and restore articles and handle deletion requests; edit any article in any status except other members' drafts |
| **Admin** (AUTH-1) | never from IAM (IAM-7) | The installation's operator: settings, members, logs, backups, images, the civilization list, Discord and embed status. Not a member and never writes or edits an article's content (title, summary, body, cover image, location). The **Articles** tab reads every article at every level except drafts, and approves, requests changes, rejects, publishes a scheduled article now, unschedules, unpublishes, publishes again, pins and unpins, deletes, restores and decides deletion requests, as the HTF Operations Log's Admin does, so the installation can be run without a member account. Approving, the Admin sets the final level (any of 0–5: the Admin has no level of its own to cap it), release date, category, civilization and **Announce on Discord**, as an Editor does |

- Roles are `Reader < Reporter < Editor < Chief Editor` in `src/lib/api.ts` with `roleAtLeast()` (MEM-1);
  `iam.defaultRole` is `Reader`. The default `iam.roleMap` is empty; `config.example.yaml` shows the mapping above.
- **Security levels** follow MEM-2 (0 Public, 1 Private, 2 Restricted, 3 Top Secret, 4 SLT Restricted, 5 SCC
  Restricted). A member at level *N* reads articles at level *N* or below; visitors read level 0. An AGT member's
  level comes from AGT IAM at every sign-in; the Admin sets a local member's level.
- An article above a reader's level is **invisible**: it never appears in lists, search, statistics, the feed, the
  embed or Discord announcements, and its page and API answer `404 not_found`. The one exception is the editor
  notifications webhook (§7), which says that an item is waiting for review, with its kind, level and category but
  never its title, summary, body or author, at every level: an unapproved item is content visitors may not read
  (DSC-3).
- **Moderation follows the level too.** The review queue, the deletion requests, the Deleted list and every
  moderation action (approve, request changes, reject, edit, unpublish, accept a revision, delete, restore, pin) cover
  only articles whose level, or for an unapproved article whose suggested level, is at or below the actor's own;
  anything else answers `404`. An article no Editor may handle stays in the queue for a higher-level Editor or for the
  Admin, who sees every level. The queue counts in the header count only what the member may handle.
- Nobody sets an article's level, or its suggested level, above their own (`400 validation_failed`, field code
  `not_allowed`), so nobody locks themselves out of an article.
- **Names:** an AGT member's name is their Traveller Name from AGT IAM (IAM-7). A local member's `display_name` is
  set by the Admin in the Members tab (MEM-7 allows the field): 1–42 characters, no control characters, unique
  ignoring case (NFC + lowercase) among every stored member name, AGT members' Traveller Names included. AGT IAM can
  rename a Traveller at any sign-in, so a later rename may still collide with a local name; that is accepted, since
  bylines link to author pages by member ID, and the Admin can rename the local member. It is the byline and the
  author page's title.
- Deleting a member keeps their articles; `author_name` keeps their name as text (MEM-7, README says so). Their
  bylines then show the name without a link, since their author page goes with them.
- No anonymous writes, so no ALTCHA (§11 of the spec).

## 4. Article workflow

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> submitted: submit
    draft --> scheduled: Editor approves own draft (future date)
    draft --> published: Editor approves own draft
    submitted --> draft: author withdraws
    submitted --> changes_requested: Editor asks for changes
    changes_requested --> submitted: author edits and submits
    changes_requested --> draft: author withdraws
    submitted --> rejected: Editor rejects
    rejected --> draft: author revises
    submitted --> scheduled: Editor approves (future release date)
    submitted --> published: Editor approves (release date today or earlier)
    scheduled --> published: release date arrives, or Editor publishes now
    scheduled --> submitted: Editor unschedules
    published --> unpublished: Editor unpublishes
    unpublished --> published: Editor publishes again
    draft --> [*]: author deletes
    changes_requested --> [*]: author deletes
    rejected --> [*]: author deletes
```

- **Draft:** only the author sees it (other members get `404`); autosaved on the server. The author can delete it.
- **Submitted:** waits in the review queue, oldest first; the queue count shows in the header for Editors. An Editor
  may also approve their own draft directly.
- **Approve:** the Editor sets the final level, release date, category and civilization and may tick **Announce on
  Discord** (level 0 only). A release date today or earlier publishes at once; a later one makes the article
  `scheduled`, and a job publishes it at the start of that day (UTC). The scheduler is a data write (BAK-8).
- **Changes requested / rejected:** with a note the author sees. The author may withdraw a changes-requested article
  to a draft, revise a rejected one into a draft, or delete either (as a draft). Once an article has been approved,
  only Chief Editors and the Admin delete it (below).
- **An author's deletion of an unapproved article is permanent:** after a confirmation dialog, the article, its
  history and its revisions go at once, without the Deleted list (it was never public, and only its author saw a
  draft). Its uploads become unused at once and expire under UPL-3; nothing restorable holds them (UPL-2).
- **Release dates before approval:** a draft may hold any date. Submitting with a date before today (UTC) is refused
  for Reporters (`400 validation_failed`, field code `not_allowed`); only an approving Editor or the Admin sets a past
  date.
- **Scheduled:** Editors edit a scheduled article in place, publish it now, or unschedule it back to the queue; its
  author can no longer edit it, as after any approval.
- **Published:** Editors and Chief Editors edit in place; the article shows "Updated" with `last_edited_at`. A
  Reporter's edit to their own published article becomes an `article_revisions` row (at most one open per
  article, with its own `version`); the published text stays live until an Editor accepts it (as HTF's revisions).
- **Unpublished:** hidden again; publishing again keeps `published_at` and never announces again. Unpublishing,
  unscheduling or deleting the pinned article, or raising its level above 0, unpins it in the same write and adds an
  `unpinned` history entry.
- **Deleting approved articles:** only Chief Editors and the Admin delete them (authors delete their own unapproved
  ones, above). An author requests deletion of their own article with an optional reason; the request waits in the Chief
  Editors' and the Admin's queue (count in the header), and the author sees the outcome. A deleted article
  (`deleted_at`) disappears for everyone at once; Chief Editors and the Admin restore it from a **Deleted** list for 30
  days, after which a daily job removes it for good, with its revisions and history. Its uploads then become unused and
  expire under UPL-3. Deleted articles count as uses until then (UPL-2).
- Every change carries the article's `version` (`409 conflict` when stale) and adds an `article_events` row.

## 5. Articles

### 5.1 Fields

| Field | Rules |
| --- | --- |
| Title | Required, 1–150 characters |
| Summary | Optional, up to 300 characters; used in the table, the embed, the feed and Discord. Without one, the start of the body (Markdown stripped, cut at a word near 300 characters) is used |
| Body | Required Markdown, written in the plain/visual editor; rendered only by `Markdown.tsx` (SEC-12): raw HTML as text, `http:`/`https:` URLs only |
| Release date | Required, `YYYY-MM-DD`; shown as the Earth date and the AGT date. A future date schedules the article; only Editors and above may set a past date on approval |
| AGT date | Computed, never stored as input: Earth year + 1716, then `.DD.MM` (12 July 2026 → `3742.12.07`), as the HTF Operations Log computes its stardate. Shared in `src/lib/` |
| Location | Optional free text, up to 200 characters |
| Category | Required, one of the active categories |
| Civilization | Optional, one of the selected civilizations (§5.3); any writer may pick any entry, and the approving Editor can correct it. Shown in the byline |
| Byline | The creator's name (an AGT member's Traveller Name, a local member's display name) plus the civilization; set by the server, never changed by edits |
| Security level | 0–5 (§3); `suggested_level` from the writer, `security_level` set at approval |
| Cover image | Optional: an upload or an `https:` image URL, with required alt text (A11Y-3) |
| Pinned | Chief Editors and the Admin pin at most one published level-0 article to the top of the front page; raising its level unpins it (§4) |

Validation lives once in `src/lib/validation.ts` (REPO-3, FE-6). Article content stays as written; only the UI is
translated (§17).

### 5.2 Images

Uploads follow SEC-9 and §7.4 (UPL-1..UPL-8): PNG, JPEG, WebP and GIF by magic bytes, never SVG, at most 10 MB; an
upload is readable by whoever may read an article that uses it, by its uploader, and by the Admin through admin
routes; unused uploads expire after 24 hours; the Admin's **Images** tab and the members' **My images** page
(`uploads.membersManage`). Uses come from the body's image URLs (found by the server on save), the cover image,
open revisions and deleted articles still in their 30 days. External images in Markdown render with
`loading="lazy"`, `referrerPolicy="no-referrer"` and a fallback (SEC-12), and the README says that visitors' browsers
load them from their hosts (SEC-14).

### 5.3 Categories and civilizations

- **Categories:** a new installation starts with **Announcements, Events, Community News, Game News** (a migration
  seeds them). Chief Editors rename, reorder, add and retire them; a retired category stays on its articles but is
  not offered for new ones.
- **Civilizations:** the list comes from the AGT civilization directory, which is large, so the Admin chooses which
  entries the article form offers.
  - The Admin's **Civilizations** tab lists every entry with a search box and checkboxes: select several at once,
    select or clear everything the search shows. Only selected entries are offered.
  - A new installation starts with the 44 current AGT affiliates selected:
    [`civilizations-seed.csv`](civilizations-seed.csv), as supplied by the maintainer (a migration seeds them).
  - **Sync now**, or automatically every `civilizations.syncIntervalHours` hours (`0`, the default, means manual
    only), fetches `civilizations.sourceUrl` (default `https://civ.nms-agt.com/civilizations.csv`; empty turns
    syncing off, FET-1). The sync reads the `Civilization Name` column by its header and ignores other columns.
    Entries are keyed by their name only (`name_key`), so a renamed entry arrives as a new one and FET-4 has no
    changed entries to hold.
  - New entries arrive unselected and marked **New**. An entry that left the directory is only marked **No longer
    listed** on the tab: it stays offered while it is selected, and the Admin decides whether to clear it (FET-4: a
    sync never changes what users see). Articles keep their civilization either way. A sync deletes nothing and
    never touches entries Chief Editors added by hand.
  - The request and parsing happen outside the write lock; the changes and the sync's status are data writes
    (FET-4, FET-5). Each sync writes one server log entry (source `fetch`, FET-6) with the counts added and marked.
    A failed sync changes no entry, records its reason code in `list_fetches` (shown on the tab) and logs it, never
    the response body.
  - **Sync now** is `POST /api/admin/civilizations/sync`: `409 fetch_unavailable` while `sourceUrl` is empty,
    `409 fetch_running` while another sync runs (FET-5). The scheduled job never runs during a restore (BAK-8).
  - The fetch is an outbound request under spec §10.10 (FET-1..FET-7).
  - The directory's real output is checked against the fixture before the sync is built (step 9).

## 6. Reading

| Page | Deep link (FE-4) | What it shows |
| --- | --- | --- |
| **Front page** | `/` | The article list (§15.3), for visitors too since #60: the pinned article first, then every article the reader may read, newest first, `news.pageSize` (25) at a time with **Show more articles** and opaque cursors (API-8). Originally the pinned article and a table of the last `news.frontPageDays` days with **Older articles** |
| **Article** | `?article=<id>` | Cover image, title, byline, both dates, location, category, body, "Updated" if edited, share links; its author and Editors also see its status and history |
| **Search** | `?page=search&q=…&from=…&to=…` | Words (title, summary, body, location; FTS5, each word quoted as a prefix), a date range, optionally a category or civilization; newest first, paged |
| **Author** | `?author=<member id>` | Every article that member wrote that the reader may see. Member IDs are random UUIDs and reveal nothing; a deleted member has no author page (§3) |
| **Statistics** | `?page=stats` | Articles per month, category, civilization and author, counted only from articles the reader may see |
| **Atom feed** | `/api/articles.atom` | The latest level-0 articles (RFC 4287), absolute links on `site.publicUrl`; `404` without it (as HTF's feed) |
| Writing pages | `?page=write`, `?page=my-articles`, `?page=review`, `?page=deletions`, `?page=deleted` | The form with preview, the author's list, the Editors' queue, the Chief Editors' deletion requests and deleted articles |

1.3.0 replaces the front page and the list pages with one article list, and the queues and statistics with dialogs;
every link above keeps working (§15).

**Share links** on every level-0 article open X, Reddit, Facebook or Bluesky with the title and URL filled in, plus
**Copy link**. The URL is built on `site.publicUrl`, which `GET /api/settings/public` returns as `publicUrl` (CFG-10),
or on `location.origin` when it is not set. They are plain `<a target="_blank" rel="noopener noreferrer">` links built
in the browser: the server contacts nothing and no third-party script loads (SEC-13, SEC-14). Restricted articles
offer **Copy link** only.

## 7. Discord

Two webhooks, both optional and off by default, sent by one `DiscordClient` ported from the HTF Operations Log
(`server/discord.ts` there: outbox, backoff, `retry_after`, 5 attempts, no redirects, a timeout, a 64 KiB answer
limit, `allowed_mentions: { parse: [] }`).

| | Announcements | Editor notifications |
| --- | --- | --- |
| Webhook secret (`.env`) | `AGT_DISPATCH_DISCORD_ANNOUNCE_WEBHOOK_URL` | `AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL` |
| Switch (dashboard) | `discord.announce.enabled` | `discord.staff.enabled` |
| Sent when | An Editor ticked **Announce on Discord** at approval, and the article goes live (on its release date if scheduled) | A Reporter submits an article or a published-article edit; a deletion request arrives |
| Which articles | Level 0 only; the checkbox is not offered above level 0 and the server refuses it | Every level, with only the kind of item, its level and category and a link to the queue; never the title, summary, body or author, because an unapproved item is content visitors may not read (DSC-3, the exception named in §3) |
| Message | One embed: title, summary, cover image (absolute URL), AGT and Earth date, link | "A level-0 article in Events is waiting for review" or "A deletion request for a level-3 article in Events is waiting", with the link |

- Text members typed (an announcement's title and summary, a category name in either message) is escaped for
  Discord Markdown and cut to Discord's limits (DSC-3).
- Webhook URLs are secrets (CFG-2, SEC-8): never in `config.yaml`, the database, backups, logs or responses. Only
  `https://discord.com` or `discordapp.com` `/api/webhooks/<id>/<token>` (and `http://` to loopback for tests);
  anything else refuses startup with one line (SRV-8).
- The outbox row is written in the transaction of the event that causes it; a job sends due messages outside the
  data write (BAK-8), at most 5 sends in all, the first included, with backoff and Discord's `retry_after` (DSC-4).
  A failure never blocks publishing.
- **Check before sending (DSC-4):** the job checks again that the message may still be sent: an announcement's
  article is still published, not deleted and at level 0; a staff message's article still exists. Otherwise the
  row is deleted without sending.
- **Restore (DSC-4):** a restore marks every `pending` outbox row `failed` with the reason `restored`, so restoring
  an old backup never sends old messages.
- **Admin (DSC-5, DSC-6):** `GET /api/admin/discord` returns each webhook's `enabled`, `available`, `missing` and
  outbox counts; `POST /api/admin/discord/test` with `{ webhook }` sends a test message (`409 discord_unavailable`
  when it is not available). The Discord tab shows both and the failed messages' reasons. Messages that fail for
  good are logged with source `discord`.
- **Level changes:** raising an article above level 0 clears its **Announce on Discord** flag in the same write
  and records it in the history, so a scheduled article that became restricted is never announced. The server also
  checks the level when the announcement is queued and again before sending it.
- An article is announced at most once. Unpublishing has no effect on Discord, and publishing again never
  re-announces.
- **No email:** it needs an outside mail service, which Principle 1 and SEC-14 rule out; editor notifications cover
  the need.

## 8. Embed

Other websites show a live headline list in an `<iframe>`, only on origins the operator allows.

```html
<iframe src="https://dispatch.example.org/embed?count=5&images=1"
        title="AGT Dispatch headlines" width="100%" height="480"></iframe>
```

- A third Vite entry, `embed.html` → `src/embed/main.tsx`, served only at `/embed` (`/embed.html` and `/embed/`
  answer `404`, EMB-1, SRV-9): no header, footer, sign-in or settings.
- Shows the latest level-0 articles: Earth and AGT date, title, summary, optional cover thumbnail; each headline
  opens the article in a new tab (`target="_blank"`, `rel="noopener noreferrer"`).
- Query options: `count` (1–20, default 5), `category`, `images` (`0`/`1`), `theme` (`dark` default, `transparent`)
  and `lang` (a locale, I18N-1; otherwise the browser's language). An invalid value falls back to its default. The
  page uses no `localStorage` and has `<meta name="robots" content="noindex">` (EMB-1).
- `embed.allowedOrigins` (config file only), default `["https://nms-agt.com", "https://*.nms-agt.com"]`, as the
  maintainer decided for AGT's own installation (`https://*.nms-agt.com` does not match the bare domain, so both
  are listed). `*` allows any origin; `[]` none. The README tells operators outside AGT to set their own list.
  Only the `GET /embed` HTML document gets `frame-ancestors <origins>` and no `X-Frame-Options`; every other
  response keeps SEC-1 and SEC-2 unchanged (EMB-2).
- The embed's API call is a public read that never reads cookies, and the page has no forms or actions, so framing
  cannot be used against a signed-in member.
- Works from 280 px wide; axe WCAG 2.2 AA and the layout checks run on it (TEST-6).

## 9. Data model (SQLite, STRICT tables, DATA-6..DATA-9)

Besides `settings`, `admin`, `sessions`, `app_secrets` and the log store (LOG-1). UUIDv4 IDs from
`crypto.randomUUID()`, ISO 8601 UTC times, `created_at`/`updated_at` on every content table.

| Table | Columns (besides `id`, `created_at`, `updated_at`) |
| --- | --- |
| `articles` | `status` (`draft`, `submitted`, `changes_requested`, `rejected`, `scheduled`, `published`, `unpublished`), `author_id` (nullable after member deletion), `author_name`, `title`, `summary`, `body`, `release_date`, `location`, `category_id`, `civilization_id`, `suggested_level`, `security_level`, `cover_upload_id` / `cover_url`, `cover_alt`, `pinned` (partial unique index: at most one pinned article), `announce`, `submitted_at`, `published_at`, `last_edited_at`, `deleted_at`, `version` |
| `article_revisions` | `article_id`, `author_id`, the edited fields as JSON, `status` (`submitted`, `changes_requested`, `accepted`, `rejected`, `withdrawn`), `base_version`, `version`; partial unique index: one open per article |
| `article_events` | `article_id`, `actor_type`, `actor_id`, `actor_name`, `action`, `note`, `details` (e.g. old and new level) |
| `deletion_requests` | `article_id`, `requested_by`, `reason`, `status` (`open`, `accepted`, `declined`), `decided_by`, `decided_at`; one open per article |
| `articles_fts` | FTS5 over title, summary, body, location; kept in step by the repository on every write |
| `categories` | `name` (unique), `position`, `active` |
| `civilizations` | `name`, `name_key` (unique: the name NFC-normalized and lowercased in JavaScript, because SQLite's `NOCASE` folds ASCII only), `source` (`seed`, `sync`, `manual`), `selected` (the Admin's choice: offered in the form), `listed` (the sync's marker: still in the directory; never changes what is offered), `is_new`, `last_seen_at` |
| `list_fetches` | One row per fetched list (`list`: `civilizations`): `last_attempt_at`, `last_success_at`, `added`, `marked`, `last_error` (a FET-6 reason code); written in a short data write of its own after every sync, failed or not (FET-4, FET-6) |
| `uploads`, `upload_uses` | UPL-1, UPL-2 |
| `discord_outbox` | `kind` (`announce`, `staff`), `article_id`, payload, `attempts`, `next_attempt_at`, `status` (`pending`, `sent`, `failed`), `last_error` (a DSC-2 reason code, or `restored`, DSC-4) |
| `members`, `member_sessions` | §9.4/§9.5 with `security_level`, `display_name` (local members) and the IAM-7 columns |

## 10. Configuration and settings

Standard keys (CFG-5) plus these. Dashboard settings are `EDITABLE_SETTINGS` entries resolved config file → Settings
tab → default (CFG-7); keys that decide where the server connects or who may frame it are config-file only.

| Key | Default | Where | Purpose |
| --- | --- | --- | --- |
| `news.frontPageDays` | `60` | Dashboard | Days the front-page table covers (1–365) |
| `news.pageSize` | `25` | Dashboard | Articles per page of older articles and search results (10–100) |
| `site.publicUrl` | none | Config file (CFG-5) | Absolute URL for links in Discord, the Atom feed and share links; returned by `GET /api/settings/public` as `publicUrl` (CFG-10) |
| `discord.announce.enabled` | `false` | Dashboard | Public announcements |
| `discord.staff.enabled` | `false` | Dashboard | Editor notifications |
| `discord.timeoutSeconds` | `10` | Config file | Discord request timeout |
| `civilizations.sourceUrl` | `https://civ.nms-agt.com/civilizations.csv` | Config file | Directory CSV; empty turns syncing off (FET-1) |
| `civilizations.timeoutSeconds` | `10` | Config file | Fetch timeout, 1–30 (FET-1) |
| `civilizations.maxBytes` | `1048576` | Config file | Largest answer read, 1024–10485760 (FET-1) |
| `civilizations.syncIntervalHours` | `0` | Dashboard | Hours between automatic syncs (0 = manual only, else 1–168) |
| `embed.allowedOrigins` | `["https://nms-agt.com", "https://*.nms-agt.com"]` | Config file | Origins allowed to frame `/embed` |
| `iam.*`, `session.rememberMe*`, `uploads.membersManage` | spec defaults | as the spec says | §9.5, MEM-11, UPL-5 |

A default installation makes no outbound request: Discord is off, automatic sync is off, and the directory is
fetched only when the Admin clicks **Sync now**.

## 11. Spec changes and deviations

Three features broke the 8.0.0 spec rules. They went into the spec as optional sections first, in one PR to
`agtdarkshadow04/agt_webapp_specification` (SPEC-4, minor: **8.1.0**, released 2026-12-08), together with the
registry row (agtdarkshadow04/agt_webapp_specification#97):

| Change | Rule in 8.0.0 | Optional section in 8.1.0 |
| --- | --- | --- |
| **Discord announcements** | SEC-14, Principle 1 | §10.9 (DSC-1..DSC-7), modelled on HTF's permanent deviation (#36 there): webhook URLs as secrets, Discord hosts only, no redirects, timeout, answer limit, bounded retries, outbox outside the data write, no mentions, public fields only. HTF can then drop its deviation row |
| **Fetching a public list** | SEC-14, Principle 1 | §10.10 (FET-1..FET-7): `https://` URL in `config.yaml` only, no redirects, timeout and size limit, no credentials or cookies sent, manual or on a schedule the Admin turns on, parsed as data and validated, a failed fetch changes nothing |
| **Embeds** | SEC-1, SEC-2 (`frame-ancestors 'none'`, `X-Frame-Options: DENY`) | §10.11 (EMB-1..EMB-3): one embed page per app, framable only by configured origins, read-only, public content only, no cookies, its own Vite entry |
| **App registry** | NAME-1 | `dispatch`, AGT Dispatch, `agtdarkshadow04/agt_dispatch`, port 8084, SQLite |

**Deviation to record in `AGENTS.md`**, copied from the AGT Knowledge Base: STACK-3, UI-9, A11Y-2 for
`@mdxeditor/editor` (its own toolbar, select and link dialog; the CSP-blocked scroll-lock style; focus return after
Escape). Limits: only inside the article editor, styled with AGT tokens through its own CSS variables, translated
through its `translation` prop, and its popovers pass the TEST-6 keyboard, focus and axe checks.

## 12. Architecture

Standard AGT layout (§4, §5) from the reference implementation `agt_event_calendar` v3.1.0, with members, AGT
sign-in, uploads, revisions and Discord ported from `agt_htf_operations_log` (whose members and sign-in came
from `agt_trivia`), and the editor from `agt_knowledge_base`. Entries: `index.html` (public and member UI),
`admin.html` (dashboard), `embed.html` (embed). Admin tabs (UI-8): Articles (every article but drafts, with the
moderation actions of §3), Images, Civilizations, Members, Settings, Discord, Server log, Audit log, Backup &
restore, Account.

## 13. Delivery plan

Tracked in a GitHub tracking issue with one sub-issue per step; each step is one or more PRs (WF-3). The app starts
at `0.1.0` (VER-7) and releases everything here as `1.0.0`. Every PR runs `npm run check`, and every UI change
`npm run test:e2e` (TEST-6).

| Step | Contents | Depends on |
| --- | --- | --- |
| 1. Spec PR | Registry row (port 8084) and the Discord, list-fetch and embed sections (spec 8.1.0) | — |
| 2. Repository and plan | This plan, `AGENTS.md`, the pinned spec, the tracking issue | — |
| 3. Skeleton | The full AGT skeleton: config, first-run setup, Admin sessions, headers, rate limits, OpenAPI, logging and audit, backup and restore, translations in all 10 locales, Docker, systemd, Caddy example, CI, README, CHANGELOG, and a test of the pinned spec's SHA-256 (SPEC-2, as AGT Galactic Trivia's `spec.test.ts`) | 1 (registry) |
| 4. Members and AGT sign-in | §9.4, §9.5, MEM-11; the four roles and security levels | 3 |
| 5. Articles and reading | Schema, categories, civilizations (seeded), the front page, older pages, the article page, AGT dates, visibility | 3, 4 |
| 6. Writing and review | The editor and its deviation, drafts, queue, approval, scheduling, revisions, history, unpublish, deletion requests, deleted list and purge, Chief Editor tools | 5 |
| 7. Images | Uploads, cover images, §7.4 (Images tab, My images, expiry) | 6 |
| 8. Discovery | Search, author pages, statistics, Atom feed, share links | 5 |
| 9. Discord and civilizations | Both webhooks; the Civilizations tab with selection and sync | 1, 6 |
| 10. Embed | `embed.html`, origins, headers | 1, 5 |
| 11. Release 1.0.0 | Release PR with TEST-6..TEST-9 and deployment | all |

Steps 7–10 can run in parallel once their dependencies are done.

## 14. Open questions

None blocking. Raise new questions in the sub-issue they belong to.

## 15. 1.3.0: layout (#55)

Agreed with the maintainer in #55. The app's navigation rows, the Front page link and the list pages give way to
header buttons, two dialogs and one article list. It ships as **1.3.0** (VER-4): no route, link or field goes away,
and the export route only gains a parameter.

### 15.1 Header (spec UI-17)

The header follows UI-17 from spec 9.0.0 (agtdarkshadow04/agt_webapp_specification#103). The brand lockup links home,
the article list without filters. Left to right, the buttons are icon buttons with a tooltip and an accessible name:

| Button | Who | Does |
| --- | --- | --- |
| **Write** | Reporters and above | Opens the editor page (`?page=write`); it stays a page, not a dialog |
| **Import** | Reporters and above | Opens the import dialog (#33); it moved here from the list in PR 2 |
| **Changes requested** | Writers, only while some of their articles were sent back to them; a badge counts them | Filters the article list to Author: Me and Status Changes requested (§15.3), which also matches a published article whose proposed edit was sent back (its row shows a pill for it), as the count does |
| **Categories** | Chief Editors | Opens the Categories dialog (§15.2) |
| **Statistics** | Everyone | Opens the Statistics dialog (§15.2); a count's link adds Status Published for writers, whose list holds more than the published articles it counts |
| **Account**, **Bug report**, **Settings** | Everyone (Account: Sign in for visitors) | As UI-17 says; the account button keeps the name and role |

The icons fit on one row at 300 px with UI-17's sizes, so there is no overflow menu; at the 2× text size they wrap
onto a second row. The Front page, Statistics, Write, Review and Deletion requests links and the Manage categories
link are removed in PR 1; the Search, My articles, All articles and Deleted links in PR 2.

### 15.2 Dialogs

- **Categories** (Chief Editors, `useDialog`, A11Y-2): the former Manage categories page, with the civilizations added
  by hand. PR 1 put it in a Moderation dialog with the review queue and the deletion requests; PR 2 folds those two
  queues into the article list (§15.3), so the Moderation dialog goes and Categories becomes a dialog of its own.
- **Statistics:** the former Statistics page. A count closes the dialog and opens the article list filtered to it.
- **Links:** `?page=categories` and `?page=stats` keep working and open the matching dialog (FE-4); `?page=review`
  and `?page=deletions` open the list with the matching filter (§15.3).

### 15.3 The article list

One list replaces the front page, Search, My articles, All articles, Deleted, the review queue and the deletion
requests, for visitors and members alike. Agreed with the maintainer on a clickable mockup: there are no scopes, only
filters, and everything fits in one slim toolbar row.

- **One layout:** the List, for visitors too: they get the published articles they may read in the same table,
  without checkboxes, status pills or actions. A Feed layout (the original front page: the pinned article, Latest
  news and **Older articles**) and an **Article layout** setting shipped in the 1.3.0 work and were removed before
  its release (#60): two very different list styles to check on every change was not worth it. A saved
  `articleLayout` value is ignored.
- **Toolbar:** a search field (the words), then a **Filters** icon button with a badge counting the active filters,
  then each active filter as a chip with a button that removes it, then the number of articles (`role="status"`).
  Last comes **Pin the toolbar**, a pin icon button (`aria-pressed`): pinned, the toolbar (and the action bar that
  takes its place) stays right below the sticky header while the list scrolls; unpinned, the default, it scrolls away
  with the page. The toolbar never has a background of its own: only while it is stuck below the header does the
  header's backdrop appear behind it, as wide as the window, so it reads as part of the header (the page background
  stays UI-6's). The choice is kept in `agt_dispatch_settings` (`pinToolbar`, FE-3).
- **Filters** (a dialog, `useDialog`): **Author** (Anyone or Me, writers), **Status** (check boxes; writers), dates
  from and to, category and civilization, **Clear all** and **Done**. Without a Status filter the list holds every
  article the member may see, deleted ones left out. The statuses each role gets:

  | Status | Who | Lists |
  | --- | --- | --- |
  | Draft, Submitted, Changes requested, Rejected, Scheduled, Published, Unpublished | Writers | Articles in that status: their own, and for Editors and above everyone's (never other members' drafts) |
  | Proposed edit | Editors and above | Published articles with a proposed edit waiting for review |
  | Deletion requested | Chief Editors | Articles with an open deletion request |
  | Deleted | Chief Editors | Deleted articles |

  Readers and visitors list published articles only and get no Author or Status filter. A Reporter's list holds their
  own articles and the published articles they can read.
- **Moderation** (toolbar, since #60; first a header button): a toggle icon button right after Filters, for Editors
  and above, with a badge counting what waits for the member (`aria-pressed`, its name carrying the count). On, the
  list's filters become Status Submitted and Proposed edit, and for Chief Editors also Deletion requested: the former
  review queue and deletion requests. It shows as on whenever the Status filter is exactly those statuses with no
  Author filter, however they were set; pressed then, it removes the Status filter and keeps the words and other
  filters (`isModeration()`, `toggleModeration()` in `src/lib/articleList.ts`).
- **Members' addresses for visitors:** a visitor whose address carries a Status or Author filter (the former review,
  deletions, My articles and Deleted links, which Discord's staff messages use) or `?page=categories` is asked to
  sign in, and is taken back to that list once signed in.
- **Messages** belong to the list and the page they were made on: a confirmation or error goes when the filters or
  the sort change, and when the reader moves to another page; the import's result shows in the page's status region.
- **Rows:** a check box, the title (pinned articles first, with a pin icon) with a status pill and, for members, the
  level; the date, category and author; then an **Edit** icon button (when the member may edit it or propose an edit)
  and a **More actions** (⋯) menu with every other action the article allows, **Download as Markdown** (built in the
  browser from the row, for every article the member can see) and
  **Details** (when it last changed, the note sent back, the deletion request, a proposed edit's diff and the
  history, in a dialog). Clicking a row selects it; the title opens the article: its page when it is published, else
  the write page, read-only when the member may not edit it, so an Editor reads a submission before deciding. Visitors get no check boxes. Below 760 px each row is two lines: the title,
  then the status, date and category.
- **Selection:** while articles are selected an action bar takes the toolbar's place: **Clear selection**, how many
  are selected (`role="status"`), then icon buttons for the bulk actions, each with a badge saying how many of the
  selected articles it applies to:

  | Action | Applies to |
  | --- | --- |
  | Submit, Withdraw, Unpublish, Republish, Delete, Restore | The selected articles that allow it |
  | Export | The selected articles the member may export: a single article downloads as `.md`, several as a ZIP; at most 40 at once (the server takes `news.pageSize` × 4, at least 40), above which it asks for a smaller selection |

  A bulk change asks first in a confirmation dialog that names those counts, then sends one request per article, each
  with that article's `version`, as the per-article routes do today. Each request is audited on its own. The result
  says what worked and what did not, for example "4 deleted, 1 changed by someone else", and the list loads again.
- **Sorting:** the Date, Article (title), Category and Author column headers sort the list, each way, with
  `aria-sort` on the sorted column; a header starts newest first for dates and A to Z otherwise. The list starts
  newest first. Pinned articles stay at the top whatever the sort. The server sorts, through an allowlist of sort
  fields, and the API-8 cursors carry the sort, so paging stays stable. The sort is not part of the address.
- **Address (FE-4):** the filters are in the address, `?page=search&q=…&from=…&to=…&category=…&civilization=…`
  plus `status=` (a comma-separated list) and `author=me`, so a filtered list can be shared and Back restores it.
  `/`, `?page=my-articles` (Author: Me), `?page=all-articles` (no filter), `?page=deleted` (Status: Deleted),
  `?page=review` and `?page=deletions` keep working and open the list with the matching filters.

### 15.4 Server changes

`GET /api/articles/search` and `GET /api/member/articles` take an optional `sort` (`date`, `title`, `category`,
`author`) and `order` (`asc`, `desc`), each a new optional parameter (VER-4). `order` defaults to `desc` for `date`
and `asc` for the others, and alone it is a `400`. Title, category and author sort ignoring case; the ID breaks ties.
The cursors carry the sort, and a cursor of another sort is a `400`. Search lists the pinned article first, whatever
the sort (author pages do not). `GET /api/articles/front-page` and `/older` stay newest first; the UI no longer uses
them (#60), but the API keeps them (VER-10).

`GET /api/member/articles` gains the scope `list` (every member), the List's one source. It takes the search filters
(`q`, `from`, `to`, `category`, `civilization`, checked as search checks them), `statuses` (the values of §15.3,
comma-separated; Proposed edit is `proposed`, Deletion requested `deletion_requested`) and `author=me`. A status the
member's role does not get is a `403`, like the scopes. It lists what `canSeeArticle()` lets the member see, plus,
for members below Editor, the published articles they can read (`READABLE`): those come without history, notes,
revision, deletion request or actions. Pinned articles come first. It answers the `total` with the first page.

`GET /api/member/articles/export` takes an optional `ids` (UUIDs separated by commas, at most `news.pageSize` × 4).
Without it, it exports what it does today. With it, it exports those articles, but only the ones the caller may
export: their own (drafts included, never deleted ones) and every published article they can read, for every role,
as Download as Markdown on an article's page already allows. An ID they may not export is left out, exactly like an
unknown one. A new route, `GET /api/member/articles/{id}/export`, downloads one article's `.md`, with the same rules
(`404` otherwise) and audited as a download. Bulk actions need no new route: they use the existing per-article
routes.

### 15.5 Pull requests

| PR | Contents |
| --- | --- |
| 1. Header and dialogs | §15.1 and §15.2, including the removed links and the Moderation tabs' counts, with browser tests at every width |
| 2. Article list | §15.3 and §15.4, the Categories dialog and the Moderation filter, with server tests for the `list` scope's filters and visibility, the export rules, the sort allowlist and sorted cursors, and browser tests for the filters, the layouts, selection, row menus, bulk actions, export, sorting and the old links |

The move to spec 9.0.0 (the pinned spec and base stylesheet, the UI-17 classes, Bug report after Account, and its
other features) is separate work for 1.4.0, one PR per feature (SPEC-3).

Later, each as its own issue: a feed per category or civilization, Ctrl+S and a word count in the editor, a table of
contents with heading links, image captions, and related articles.
