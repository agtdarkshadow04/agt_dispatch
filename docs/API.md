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
| Visitors | Nothing | `GET /api/health`, `GET /api/settings/public`, `GET /api/setup/status`, `GET /api/openapi.json` |
| The Admin | The HttpOnly cookie `agt_dispatch_session` from `POST /api/admin/login` (or `POST /api/setup`) | `/api/admin/*` |

Members and their cookie `agt_dispatch_member_session` arrive with step 4 of the plan (MEM-4, MEM-5); the Admin
cookie is never accepted on member routes, nor the member cookie on admin routes. No route accepts a bearer token.

**CSRF (AUTH-9, SEC-5):** every request that changes something (`POST`, `PUT`, `PATCH`, `DELETE`) to `/api/admin/*`,
`/api/setup` and the sign-in routes must carry the header `x-agt-request: 1`; without it the answer is `403 csrf`.

**Rate limits (SEC-7):** sign-in, password changes, setup and admin uploads are limited per client
(`rateLimits.*` in `config.yaml`). Over the limit the answer is `429 rate_limited` with a `Retry-After` header and
`params.retryAfterSeconds`.

## Routes

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Health check for Docker and monitoring |
| `GET /api/settings/public` | What the pages need: `siteTitle`, `supportUrl`, `publicUrl` (CFG-10) |
| `GET /api/setup/status` | Whether the Admin exists and the setup password is configured |
| `POST /api/setup` | First-run setup: creates the Admin with the setup password (AUTH-5, AUTH-6) |
| `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/session` | The Admin's session (AUTH-3, AUTH-8) |
| `POST /api/admin/password` | The Admin's password change; other sessions end (AUTH-4) |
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
| `unexpected_file` | 400 | An upload contained a file the route does not take |
| `file_required` | 400 | A restore was sent without its archive |

Field codes (`fields[].code`): `required`, `too_long`, `too_short`, `out_of_range`, `too_many`, `invalid_format`,
`invalid_url`, `not_allowed`, `duplicate`, `mismatch`, `same_as_setup_password`.
