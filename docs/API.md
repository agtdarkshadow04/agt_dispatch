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

## Routes

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Health check for Docker and monitoring |
| `GET /api/settings/public` | What the pages need: `siteTitle`, `supportUrl`, `publicUrl`, `iam: { signIn, url? }` (IAM-1, IAM-10), `rememberMe: { enabled, days }` (MEM-11) (CFG-10) |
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
| `GET /api/articles/front-page` | The front page (#7): `{ pinned, articles, since, olderCursor }`: the pinned article, then the articles released on or after `since` (the last `news.frontPageDays` days, today included), newest first, at most 500. `olderCursor` is where Older articles starts (after the last row when the window held more), or null when there is nothing older |
| `GET /api/articles/older?cursor=&limit=` | The articles after `cursor` (the front page's `olderCursor`, then each page's `nextCursor`), newest first, `limit` (default `news.pageSize`) at a time: `{ items, nextCursor }` (API-8). A missing or wrong cursor is `400` |
| `GET /api/articles/{id}` | One article with its Markdown `body` |
| `GET /api/categories` | The active categories, in order |
| `GET /api/member/categories`, `POST /api/member/categories` | Chief Editors: every category with its `version` and article count; add one at the end (`201 { category, notices }`) |
| `PUT /api/member/categories/{id}`, `PUT /api/member/categories/order` | Chief Editors: rename, retire or restore at the category's `version` (`409 conflict` when stale); put every category, once, in a new order (`409 conflict` otherwise) |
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
| `unexpected_file` | 400 | An upload contained a file the route does not take |
| `file_required` | 400 | A restore was sent without its archive |

Field codes (`fields[].code`): `required`, `too_long`, `too_short`, `out_of_range`, `too_many`, `invalid_format`,
`invalid_url`, `not_allowed`, `duplicate`, `mismatch`, `same_as_setup_password`, and `email_not_allowed` (an AGT sign-in
with an email address in place of a Traveller Name, IAM-5).
