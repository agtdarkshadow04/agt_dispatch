# AGT Dispatch API

The REST API lives under `/api/` on the same origin as the pages. Its reference is the OpenAPI 3.1 document the server
generates from the route schemas, `GET /api/openapi.json` (API-10..API-13). This guide covers what the document does
not: the conventions every route shares. It follows §7 of the [AGT Web Application Specification](agt-webapp-spec.md).

## Conventions

- **JSON only.** Requests and responses are JSON, except backup downloads and restores (ZIP, multipart) and log
  exports. JSON bodies are limited to 2 MiB.
- **No undeclared properties.** Every body and query string is checked against its schema; an unknown property, a
  wrong type or a missing required property answers `400 validation_failed` with one field error per problem.
  Nothing is silently dropped or converted.
- **Times** are ISO 8601 UTC strings ending in `Z`. **IDs** are UUIDv4 strings.
- **Pages** (API-8): list routes return `{ items, nextCursor }`. Pass `nextCursor` back as `cursor` for the next
  page; `null` means there is none. Cursors are opaque.

## Authentication

| Who | How | Routes |
| --- | --- | --- |
| Visitors | Nothing | `GET /api/health`, `GET /api/settings/public`, `GET /api/setup/status`, `GET /api/openapi.json`, `GET /api/categories`, and `/api/articles*` at level 0 |
| Readers of articles | The member cookie if a valid one is sent, else nothing | `/api/articles*`: a signed-in member reads at their security level. A wrong or ended cookie is no error there: the request reads as a visitor, and the session is never renewed |
| Members | The HttpOnly cookie `agt_dispatch_member_session` from `POST /api/member/login` or `POST /api/member/iam/login` (MEM-4) | `/api/member/*` |
| The Admin | The HttpOnly cookie `agt_dispatch_session` from `POST /api/admin/login` (or `POST /api/setup`) | `/api/admin/*` |

The Admin cookie is never accepted on member routes, nor the member cookie on admin routes; a request carrying both
is judged by the route alone (MEM-5). No route accepts a bearer token. A member at security level *N* (0–5, MEM-2)
reads content at level *N* or below; what they may do depends only on their role (`Reader < Reporter < Editor < Chief
Editor`, MEM-1). A remembered member session (MEM-11) is renewed by use, and the answer then sets the cookie again
with its new `Max-Age`; an AGT member's is never renewed.

**CSRF (AUTH-9, SEC-5):** every request that changes something (`POST`, `PUT`, `PATCH`, `DELETE`) to `/api/admin/*`,
`/api/member/*`, `/api/setup` and the sign-in routes must carry the header `x-agt-request: 1`; without it the answer is `403 csrf`.

**Rate limits (SEC-7):** sign-in, password changes, setup and admin uploads are limited per client
(`rateLimits.*` in `config.yaml`). Over the limit the answer is `429 rate_limited` with a `Retry-After` header and
`params.retryAfterSeconds`.

**Articles (#7):** an article is readable when it is published, not deleted, and its security level is at most the
reader's (visitors: 0). Every other article is invisible: lists leave it out and `GET /api/articles/{id}` answers
`404 not_found`, exactly as for an ID that does not exist. Nothing is ever redacted. Article bodies are Markdown;
clients render them without raw HTML (SEC-12).

**Writing and review (#8, plan §3, §4):** `/api/member/articles*` (members) and `/api/admin/articles*` (the Admin)
return an article in any status as `ManagedArticle`: its fields, `version`, history (`events`), the open proposed
edit (`revision`, with its own `version`), the latest deletion request, and `actions`, what the caller may do with it
now. Every change sends the article's `version` (a revision's decisions its `revisionVersion`) and answers
`409 conflict` when it is stale. An article the caller may not see answers `404 not_found`: someone else's draft, a
deleted article for anyone but Chief Editors and the Admin, and any article whose level (the final one, or the
suggested one before approval) is above the caller's own; moderation covers only articles at or below it, and the
Admin sees every level but never drafts. A role that may not take an action answers `403 forbidden`. Nobody sets a
level or suggested level above their own (`400 validation_failed`, field code `not_allowed`), and Reporters may not
submit a release date before today (UTC). The Admin moderates but never edits content (plan §3).

## Routes

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Health check for Docker and monitoring |
| `GET /api/settings/public` | What the pages need: `siteTitle`, `supportUrl`, `publicUrl`, `iam: { signIn, url? }` (IAM-1, IAM-10), `rememberMe: { enabled, days }` (MEM-11), `uploads: { membersManage, maxImageBytes }` (UPL-5), `embedOrigins` (`embed.allowedOrigins`: `["*"]` for any site, `[]` for none; the Embed headlines dialog, #36) (CFG-10) |
| `GET /api/setup/status` | Whether the Admin exists and the setup password is configured |
| `POST /api/setup` | First-run setup: creates the Admin with the setup password (AUTH-5, AUTH-6) |
| `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/session` | The Admin's session (AUTH-3, AUTH-8) |
| `POST /api/admin/password` | The Admin's password change; other sessions end (AUTH-4) |
| `POST /api/member/login`, `POST /api/member/iam/login` | A member signs in with a local or an AGT account, optionally `rememberMe` (MEM-6, IAM-6, MEM-11) |
| `POST /api/member/logout`, `GET /api/member/session` | Ends the session, or with `{ "allDevices": true }` every session of the member (MEM-11); the signed-in member |
| `POST /api/member/password` | A local member's own password change; their other sessions end (MEM-6). `409 managed_by_iam` for AGT members |
| `GET /api/admin/members`, `POST /api/admin/members` | The Members tab: list (`limit`, `cursor`, `q`) and create a local member (MEM-7) |
| `PUT /api/admin/members/{id}`, `DELETE /api/admin/members/{id}` | Change a member's display name, role, security level and activation, or delete them (MEM-7, IAM-8) |
| `POST /api/admin/members/{id}/password`, `POST /api/admin/members/{id}/logout` | Set a local member's password; sign a member out on every device (MEM-7, MEM-11) |
| `GET /api/admin/iam` | AGT sign-in's status: `{ enabled, available, missing }` (IAM-1) |
| `GET /api/admin/discord` | Discord's status (DSC-5): per webhook (`announce`, `staff`) `{ name, enabled, available, missing, counts: { pending, sent, failed } }`, and the latest messages given up (`failed`: webhook, event, article ID and title, attempts, reason code; `restored` after a restore, `unavailable` once the webhook was turned off), never the webhook URLs or message text |
| `POST /api/admin/discord/test` | Sends a test message to `{ "webhook": "announce" \| "staff" }` now: `{ sent, error }` (`error` is the reason code: `timeout`, `network`, `rate_limited`, `http_<status>`); `409 discord_unavailable` while the webhook is not available. Audited; rate-limited by `rateLimits.adminUploads` |
| `GET /api/articles/front-page` | The front page (#7): `{ pinned, articles, since, olderCursor }`: the pinned article, then the articles released on or after `since` (the last `news.frontPageDays` days, today included), newest first, at most 500. `olderCursor` is where Older articles starts (after the last row when the window held more), or null when there is nothing older |
| `GET /api/articles/older?cursor=&limit=` | The articles after `cursor` (the front page's `olderCursor`, then each page's `nextCursor`), newest first, `limit` (default `news.pageSize`) at a time: `{ items, nextCursor }` (API-8). A missing or wrong cursor is `400` |
| `GET /api/articles/{id}` | One article with its Markdown `body` and its `cover` (`{ url, alt }` or null) |
| `GET /api/articles/search?q=&from=&to=&category=&civilization=&sort=&order=&cursor=&limit=` | Search (#10): the readable articles whose title, summary, body or location has every word of `q` (each matched as the start of a word; at most 200 characters, 20 words), released from `from` to `to` (YYYY-MM-DD, inclusive), in a category or civilization (IDs); every filter optional. The pinned article first, then newest first, or by `sort` (#55: `date`, `title`, `category` or `author`; the text ones ignoring case) in `order` (`asc` or `desc`; `desc` for `date` and `asc` for the others by default; `order` without `sort` is `400 invalid_request`), the ID breaking ties; `limit` (default `news.pageSize`) at a time: `{ items, nextCursor, total }` (API-8). A cursor carries its sort: one of another sort is `400 invalid_request`. Bad filters are `400 validation_failed` with field errors; text without a word finds nothing |
| `GET /api/articles/search-choices` | The search form's choices (#10): `{ categories, civilizations }`, each `{ id, name }`, every category (in their order) and every civilization (by name) with an article the reader may read, never cut short |
| `GET /api/articles/stats` | Statistics (#10): `{ total, withoutCivilization, months, categories, civilizations, authors }`, counted from the readable articles only. `months` is every `YYYY-MM` with articles, newest first; `categories` in their order; `civilizations` and `authors` are `{ rows, distinct }`, the 50 with the most articles and how many there are. A deleted member's articles count under their byline, with `id: null` |
| `GET /api/authors/{id}?cursor=&limit=` | An author page (#10): `{ author: { id, name, articleCount }, items, nextCursor }`, the member's current name and their readable articles, newest first. `404 not_found` for a deleted member and for one whose articles the reader may read none of, so the page never shows a name the reader would not see on a byline |
| `GET /api/articles.atom` | The Atom feed (#10, RFC 4287): the 50 most recently published level-0 articles, newest first (by publication, so an article approved with a past release date still enters it), with absolute links on `site.publicUrl`, whoever asks. `404 not_found` while `site.publicUrl` is not set |
| `GET /api/embed/headlines?count=&category=` | The embed's read (#12, EMB-1): `{ items: [{ id, title, summary, releaseDate, category, cover }], category }`, the `count` (1–20, default 5) newest published level-0 articles by release date, in one category or all. Never reads a cookie, so a member sees what a visitor sees. An unknown category lists every category with `category: null`; a category that is not a UUID is `400 validation_failed`, other bad parameters `400 invalid_request` |
| `GET /api/categories` | The active categories, in order |
| `GET /api/member/categories`, `POST /api/member/categories` | Chief Editors: every category with its `version` and article count; add one at the end (`201 { category, notices }`) |
| `PUT /api/member/categories/{id}`, `PUT /api/member/categories/order` | Chief Editors: rename, retire or restore at the category's `version` (`409 conflict` when stale); put every category, once, in a new order (`409 conflict` otherwise) |
| `GET /api/member/articles?scope=&status=&statuses=&author=&q=&sort=&order=&cursor=&limit=` | The caller's own articles (`mine`, last changed first), or the review queue (`queue`, oldest first: submitted articles and proposed edits, Editors), the open deletion requests (`deletions`, oldest first) or the Deleted list (`deleted`, restorable for 30 days), both Chief Editors, or all articles (`all`, #42, Editors: every article but deleted ones and other members' drafts, last changed first, optionally one `status`; only this scope takes `status`, `400 invalid_request` otherwise); at or below the caller's level. `sort` and `order` (#55) sort any scope by a column instead, as search does (without the pinned article first). `{ items, nextCursor }`, and with `all` also `statuses`, the list's articles per status whatever `status` filters. The scope `list` (#55, every member) is the article list: every article the caller may see in the other scopes and every published article they can read, pinned first, then newest first or by `sort`. It takes `statuses` (comma-separated, any of them: `draft`, `submitted`, `changes_requested`, `rejected`, `scheduled`, `published`, `unpublished`, `proposed` for a proposed edit waiting for review (Editors), `deletion_requested` and `deleted` (Chief Editors; `403 forbidden` for other roles); without it every status but deleted), `author=me` and search's `q`, `from`, `to`, `category` and `civilization` (`400 validation_failed` as search answers). Published articles the caller may not see in the other scopes come with empty `events` and `actions` and no `revision` or `deletionRequest`. It answers `total` too. Only `list` takes these parameters, `400 invalid_request` otherwise |
| `GET /api/member/articles/export` | A ZIP of Markdown files (#33), one per article: the caller's own articles within their level, drafts included, and for Editors and Chief Editors every published article they can read. Never a deleted article. Each file is a YAML header (`title`, `summary`, `releaseDate`, `location`, `category` and `civilization` by name, `level`, `cover`, `coverAlt`, and, written only, `author` and `published`) and the body as stored, with the app's `/uploads/…` links made absolute on `site.publicUrl` (or the address the request came to). With `ids` (#55: article IDs separated by commas, at most `news.pageSize` × 4; a malformed or longer list is `400 invalid_request`), only those of the caller's own articles and the published articles they can read, whatever their role; any other ID is left out like an unknown one. Audited as a download, with the count |
| `GET /api/member/articles/{id}/export` | One article as a Markdown file (#55), in the format above: one of the caller's own (drafts included) or a published article they can read; `404 not_found` otherwise, deleted articles included. Audited as a download |
| `GET /api/member/articles/similar` | The Markdown import's duplicate check (#33), Reporters and above: `?title=…&releaseDate=YYYY-MM-DD` answers `{ items: [{ id, title }] }`, the articles the caller can see with that release date and that title, ignoring case and surrounding spaces: their own within their level (drafts included) and every article they can read. Deleted articles are left out. The import itself creates each draft with `POST /api/member/articles`; files never reach the server |
| `GET /api/member/articles/counts` | The header counts: `{ changesRequested, review, deletionRequests }`, `null` where the caller's role has no such queue |
| `GET /api/member/civilizations` | The civilizations the article form offers, the Admin's selection in name order: `{ items: [{ id, name }] }` (Reporters and above) |
| `POST /api/member/civilizations` | Chief Editors: add a civilization the directory lacks, `{ name }` (1–100 characters, one line). It is `manual`, offered at once, and a sync never touches it. A name an offered civilization already has, ignoring case, is the field error `duplicate`; one the list has but does not offer (a directory entry the Admin has not selected, or one the Admin cleared) is `not_offered`, and the Admin selects it instead (`201 { civilization: { id, name }, notices }`) |
| `GET /api/member/civilizations/manual`, `DELETE /api/member/civilizations/{id}` | Chief Editors: the civilizations added by hand in name order, `{ items: [{ id, name, selected, inUse }] }` (`inUse`: an article of any status, drafts and deleted ones included, names it); delete one no article names, such as a mistyped one (`204`). `409 civilization_in_use` while an article names it, `409 civilization_from_directory` for a directory entry (the Admin clears it instead), `404` for an unknown ID. Audited with the name |
| `POST /api/member/articles` | A new draft of the caller's own (Reporters and above): `201 { article, notices }`. The release date and category are required even in a draft. The cover image is `coverUploadId` (an upload of the caller's own) or `coverUrl` (an `https:` URL), never both, with `coverAlt`, required once submitted |
| `POST /api/member/uploads` | Reporters and above upload a PNG, JPEG, WebP or GIF (multipart field `file`, at most `uploads.maxImageBytes`, `rateLimits.memberUploads`): `201 { id, url, mimeType, sizeBytes, width, height }`. Put `url` in an article's text, or send `id` as `coverUploadId`. Unused, it is deleted after 24 hours (UPL-3) |
| `GET /uploads/{id}.{ext}` | An uploaded image (not under `/api/`): public once a published level-0 article shows it; otherwise for its uploader, readers of a published article within their level that shows it, and whoever sees an article or open proposed edit that uses it in the writing pages. Anyone else, and the Admin cookie, get `404` (SEC-9) |
| `GET /api/member/images?unused=&cursor=&limit=`, `DELETE /api/member/images/{id}` | My images (UPL-5): the caller's own uploads, newest first, with the uses they may read; delete one that is unused or used only in content they created (`409 image_in_use` otherwise, `404` for anyone else's). `403 member_images_closed` while `uploads.membersManage` is off |
| `GET /api/member/articles/{id}`, `PUT /api/member/articles/{id}` | One article with its history and actions; replace its fields at its `version`. Drafts are autosaved this way. Editors editing an approved article also send `securityLevel` and `announce`; raising the level above 0 clears Announce on Discord and unpins it. `409 revision_open` while a proposed edit is open |
| `DELETE /api/member/articles/{id}?version=` | The author deletes their draft, changes-requested or rejected article for good, with its history: `204` |
| `POST /api/member/articles/{id}/submit`, `…/withdraw`, `…/redraft` | The author: submit for review; take a submitted or changes-requested article back to a draft; turn a rejected one into a draft |
| `POST /api/member/articles/{id}/approve` | Editors: `{ version, securityLevel, releaseDate, categoryId, civilizationId, announce }`; today or earlier publishes at once, a later date schedules it, and a job publishes it at the start of that day (UTC) |
| `POST /api/member/articles/{id}/request-changes`, `…/reject` | Editors, with a `note` (required when asking for changes) |
| `POST /api/member/articles/{id}/publish-now`, `…/unschedule`, `…/unpublish`, `…/republish` | Editors: publish a scheduled article today; put it back in the queue; take a published one down (it is unpinned); publish it again |
| `POST /api/member/articles/{id}/pin`, `…/unpin` | Chief Editors: pin a published level-0 article (the one pinned before is unpinned) |
| `POST /api/member/articles/{id}/delete`, `…/restore` | Chief Editors: delete (restorable for 30 days, then removed for good by the article job, which runs every five minutes); restore |
| `POST /api/member/articles/{id}/request-deletion`, `…/accept-deletion`, `…/decline-deletion` | The author asks for their approved article's deletion with an optional `reason`; Chief Editors decide |
| `PUT /api/member/articles/{id}/revision` | A Reporter proposes an edit of their published article (`title`, `summary`, `body`, `location`), or replaces their open one with its `revisionVersion` |
| `POST /api/member/articles/{id}/revision/accept`, `…/request-changes`, `…/reject`, `…/withdraw` | Editors decide a proposed edit; its author takes it back |
| `GET /api/admin/articles?filter=`, `GET /api/admin/articles/{id}` | The Admin's Articles tab: every article but drafts at every level, or one status, `queue`, `deletions` or `deleted`, with `counts` |
| `GET /api/admin/civilizations` | Every civilization in name order: `{ items: [{ id, name, selected, source, listed, isNew, lastSeenAt, inUse }], fetch }`; the article form offers the selected ones. `source` is `seed`, `sync` or `manual`; `listed` is false once a sync no longer finds the entry in the directory; `isNew` marks an entry a sync added; `inUse` says an article of any status names it. `fetch` is the sync's status (FET-6): `{ available, sourceUrl, syncIntervalHours, running, lastAttemptAt, lastSuccessAt, added, marked, lastError }` |
| `POST /api/admin/civilizations/sync` | Fetches the AGT civilization directory (`civilizations.sourceUrl`) now and applies it (FET-4, FET-5): `{ ok, error, entries, added, marked }`. New entries arrive unselected and marked new; entries that left the directory are marked, never deleted or cleared; entries added by hand are never touched. A failed fetch answers `200` with `ok: false` and its reason code (`timeout`, `network`, `http_<status>`, `too_large`, `media_type`, `invalid_text`, `invalid_entries`) and changes no entry. `409 fetch_unavailable` while `sourceUrl` is empty, `409 fetch_running` while another sync runs. Audited with the counts; rate-limited by `rateLimits.adminUploads` |
| `POST /api/admin/civilizations/selection` | `{ "ids": [...], "selected": true \| false }`: offers or stops offering those civilizations in the article form, and clears their New mark: `{ changed }`. Unknown IDs are ignored. Articles keep their civilization either way |
| `POST /api/admin/civilizations/seen` | Clears every New mark: `{ changed }` |
| `DELETE /api/admin/civilizations/{id}` | Deletes a civilization added by hand that no article names (`204`), with the same refusals as the Chief Editors' route: `409 civilization_in_use`, `409 civilization_from_directory`, `404` |
| `GET /api/admin/articles/export` | The Admin's Markdown export (#33): a ZIP of every article but drafts and deleted ones, at every level, in the format above |
| `POST /api/admin/articles/{id}/approve`, `…/request-changes`, `…/reject`, `…/publish-now`, `…/unschedule`, `…/unpublish`, `…/republish`, `…/pin`, `…/unpin`, `…/delete`, `…/restore`, `…/accept-deletion`, `…/decline-deletion` | The Admin's moderation, as the members' routes; approving, the Admin sets any level |
| `GET /api/admin/images?unused=&uploader=&cursor=&limit=`, `GET /api/admin/images/summary`, `GET /api/admin/images/{id}/file` | The Images tab (UPL-4): every upload, newest first, with its uploader and at most 20 uses; `{ count, totalBytes, unusedCount, unusedBytes }`; the file for previews |
| `DELETE /api/admin/images/{id}`, `POST /api/admin/images/cleanup` | Delete an upload whatever uses it (a cover that names it is emptied, the text keeps its link): `204`; delete every unused upload now: `{ deleted, bytes }` |
| `GET /api/admin/settings`, `PUT /api/admin/settings` | Dashboard settings with their source and lock (CFG-6..CFG-9) |
| `GET /api/admin/backup`, `POST /api/admin/restore` | Backup download and restore, with a preview mode (§12) |
| `GET /api/admin/logs/server`, `…/summary`, `…/export`, `POST …/seen`, `DELETE /api/admin/logs/server` | The server log (§13) |
| `GET /api/admin/logs/audit`, `…/export` | The audit log, read-only (LOG-18) |

## Errors

Every error has the body of API-6:

```json
{ "error": "validation_failed", "message": "Some fields need attention.", "fields": [{ "field": "username", "code": "required", "message": "username is required." }] }
```

`error` is a stable code; `message` is English and only for people reading the raw response. The UI translates the
code. `params` holds values the message needs (`retryAfterSeconds`, `maxBytes`, `key`).

| Code | Status | Meaning |
| --- | --- | --- |
| `invalid_request` | 400 | The request is malformed (for example, invalid JSON) |
| `validation_failed` | 400 | One or more fields failed their checks; see `fields` |
| `unknown_setting` | 400 | A settings update names a key the dashboard cannot set |
| `invalid_setting` | 400 | A setting has an invalid value |
| `unauthorized` | 401 | No valid session |
| `invalid_credentials` | 401 | Wrong username or password |
| `invalid_setup_password` | 401 | Wrong setup password |
| `csrf` | 403 | The `x-agt-request: 1` header is missing |
| `not_found` | 404 | No such resource, or one the caller may not see |
| `defined_in_config` | 409 | The key is set in `config.yaml` and cannot be changed here (`params.key`) |
| `conflict` | 409 | The change conflicts with the current state |
| `setup_complete` | 410 | The Admin already exists |
| `file_too_large` | 413 | An upload is over its limit (`params.maxBytes`) |
| `field_too_large` | 413 | A multipart field is over its limit (`params.maxBytes`) |
| `multipart_required` | 415 | The route expects a multipart upload |
| `archive_rejected` | 422 | A backup archive failed its checks; nothing was changed |
| `rate_limited` | 429 | Too many requests (`params.retryAfterSeconds`) |
| `internal` | 500 | An unexpected error; the server log has the details under the request ID |
| `setup_password_missing` | 503 | `AGT_DISPATCH_SETUP_PASSWORD` is not set |
| `maintenance` | 503 | A backup or restore is running (`params.retryAfterSeconds`) |
| `forbidden` | 403 | The member's role is too low for the route (MEM-1) |
| `managed_by_iam` | 409 | AGT IAM owns this AGT member's name, role, level and password (IAM-8, MEM-6) |
| `iam_disabled` | 403 | AGT sign-in is turned off (`iam.enabled`, IAM-6) |
| `app_access_denied` | 403 | The AGT account is not authorized for AGT Dispatch (IAM-5) |
| `iam_bad_gateway` | 502 | AGT IAM answered unexpectedly (IAM-5) |
| `iam_unavailable` | 503 | AGT sign-in is on but not configured, or AGT IAM refused this app (IAM-5, IAM-6) |
| `iam_timeout` | 504 | AGT IAM did not answer within `iam.timeoutSeconds` (IAM-5) |
| `image_rejected` | 415 | An upload is not a PNG, JPEG, WebP or GIF by its bytes, or its declared type or file name does not match them (SEC-9) |
| `image_in_use` | 409 | A member deletes their own image that content they did not create still uses (UPL-5); only the Admin can |
| `member_images_closed` | 403 | Members' own images are switched off (`uploads.membersManage`, UPL-5) |
| `unexpected_file` | 400 | An upload contained a file the route does not take |
| `revision_open` | 409 | An Editor edits a published article while a Reporter's proposed edit of it is open: accept or reject the proposed edit first |
| `civilization_in_use` | 409 | A civilization added by hand was to be deleted while an article (of any status) names it: the Admin clears it instead |
| `civilization_from_directory` | 409 | A civilization from the directory (`seed` or `sync`) was to be deleted: only ones added by hand can be; the Admin clears a directory entry instead |
| `file_required` | 400 | A restore was sent without its archive |
| `discord_unavailable` | 409 | A Discord test message was asked for a webhook that is off, or without its URL or `site.publicUrl` |
| `fetch_unavailable` | 409 | A civilization list sync was asked for while `civilizations.sourceUrl` is empty (FET-1) |
| `fetch_running` | 409 | A civilization list sync was asked for while another one runs (FET-5) |

Field codes (`fields[].code`): `required`, `too_long`, `too_short`, `out_of_range`, `too_many`, `invalid_format`,
`invalid_url`, `not_allowed`, `duplicate`, `mismatch`, `same_as_setup_password`, `not_offered` (a civilization the list has but does not offer), and `email_not_allowed` (an AGT sign-in
with an email address in place of a Traveller Name, IAM-5).
