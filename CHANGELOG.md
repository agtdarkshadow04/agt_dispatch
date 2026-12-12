# Changelog

All notable changes to AGT Dispatch are documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html), as described in §21 of the
[AGT Web Application Specification](docs/agt-webapp-spec.md).

## [0.1.0] - Unreleased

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
