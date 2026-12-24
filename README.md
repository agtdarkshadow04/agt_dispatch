# AGT Dispatch

> **AI Disclosure:** This software was created using generative AI.

AGT Dispatch is the community news feed of the Alliance of Galactic Travellers (AGT) in No Man's Sky: members write
articles, Editors approve them, and readers see the news newest first, each article only at or below the reader's AGT
security level.

It runs completely locally, with **Docker Compose** or as a **systemd service** on Ubuntu/Debian: a Fastify server
with a SQLite database serves the public pages, the writing and review pages, an embeddable headline list and an
admin dashboard.

- No cloud services, no third-party CDNs, and no outbound requests from the server, except these optional features,
  each only while it is on:
  - [AGT sign-in](#agt-sign-in), to AGT IAM (off by default);
  - [Discord](#discord), to the two webhooks (each off by default);
  - the [civilization list](#civilizations)'s sync, to the AGT civilization directory, only when the Admin clicks
    **Sync now** or sets a sync interval.
- All data lives in one data directory: a Docker volume, or `/var/lib/agt-dispatch` for a local installation.

## Contents

- [Installation](#installation)
- [First run](#first-run)
- [Configuration reference](#configuration-reference)
- [Admin dashboard](#admin-dashboard)
- [Members](#members)
- [AGT sign-in](#agt-sign-in)
- [Reading](#reading)
- [Writing and review](#writing-and-review)
- [Images](#images)
- [Discovery](#discovery)
- [Discord](#discord)
- [Civilizations](#civilizations)
- [Embed](#embed)
- [Backup & restore](#backup--restore)
- [Logs](#logs)
- [Content safety](#content-safety)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Credits](#credits)

## Installation

Choose one method: [Docker Compose](#docker-compose) (recommended) or a [local installation](#local-installation-ubuntudebian) on Ubuntu 24.04 LTS or Debian 12/13.

### Docker Compose

Requirements: Docker with the Compose plugin.

Installations run released versions. Replace `vX.Y.Z` below with the latest release from the [releases page](https://github.com/agtdarkshadow04/agt_dispatch/releases); never run `main` in production.

```bash
git clone https://github.com/agtdarkshadow04/agt_dispatch.git
cd agt_dispatch
git checkout vX.Y.Z
cp config.example.yaml config.yaml
cp .env.example .env
```

Edit `.env` and set a temporary `AGT_DISPATCH_SETUP_PASSWORD` (see [First run](#first-run)). Edit `config.yaml` if you need anything other than the defaults; every key is optional.

```bash
docker compose up -d --build
```

The app is served over plain HTTP on port 8084 of this host only: `http://localhost:8084/`. The admin dashboard is at `http://localhost:8084/admin`. To make it reachable from other machines, put a TLS proxy in front (see [TLS and reverse proxies](#tls-and-reverse-proxies)).

What `docker-compose.yml` sets up:

| Item | Details |
| --- | --- |
| Volume `dispatch-data` → `/app/data` | SQLite database, log store, uploads and automatic pre-restore backups. Survives restarts and image upgrades. |
| `./config.yaml` → `/app/config.yaml` | Mounted **read-only**. |
| `env_file: .env` | Secrets and bootstrap values only (`AGT_DISPATCH_SETUP_PASSWORD`). |
| Port `127.0.0.1:8084` | One HTTP port, published on the host's loopback interface only. Inside the container the app listens on `0.0.0.0` (`AGT_DISPATCH_SERVER_HOST`, set by the `Dockerfile`). |
| Healthcheck | `GET /api/health`. |
| User | The container runs as the non-root `node` user with a read-only root filesystem. |

### Local installation (Ubuntu/Debian)

The app runs as a hardened systemd service under its own system user. Paths:

| Path | Contents |
| --- | --- |
| `/opt/agt-dispatch` | The code and the built app |
| `/etc/agt-dispatch/config.yaml` | Configuration |
| `/etc/agt-dispatch/.env` | Secrets and bootstrap values (`AGT_DISPATCH_SETUP_PASSWORD`), readable only by root |
| `/var/lib/agt-dispatch` | Database, log store, uploads and automatic pre-restore backups (created by systemd) |

1. Install Node.js 26 from NodeSource, plus Git and the build tools for the SQLite driver:

   ```bash
   curl -fsSL https://deb.nodesource.com/setup_26.x -o /tmp/nodesource_setup.sh
   sudo -E bash /tmp/nodesource_setup.sh
   sudo apt-get install -y nodejs git build-essential python3
   ```

2. Create the system user, then download the latest release and build it. Replace `vX.Y.Z` with the latest release from the [releases page](https://github.com/agtdarkshadow04/agt_dispatch/releases):

   ```bash
   sudo useradd --system --home-dir /var/lib/agt-dispatch --shell /usr/sbin/nologin agt-dispatch
   sudo git clone https://github.com/agtdarkshadow04/agt_dispatch.git /opt/agt-dispatch
   sudo git -C /opt/agt-dispatch checkout vX.Y.Z
   cd /opt/agt-dispatch
   sudo npm ci
   sudo npm run build
   sudo npm prune --omit=dev
   ```

3. Create the configuration:

   ```bash
   sudo mkdir -p /etc/agt-dispatch
   sudo cp config.example.yaml /etc/agt-dispatch/config.yaml
   sudo cp .env.example /etc/agt-dispatch/.env
   sudo chmod 600 /etc/agt-dispatch/.env
   ```

   Edit `/etc/agt-dispatch/config.yaml` and set the data directory (the service can only write there):

   ```yaml
   storage:
     dataDir: /var/lib/agt-dispatch
   ```

   Edit `/etc/agt-dispatch/.env` and set a temporary `AGT_DISPATCH_SETUP_PASSWORD` (see [First run](#first-run)).

4. Install and start the service:

   ```bash
   sudo cp deploy/agt-dispatch.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now agt-dispatch
   ```

The app is served over plain HTTP on port 8084, listening on `127.0.0.1` only: `http://localhost:8084/`, and the admin dashboard at `http://localhost:8084/admin`. To make it reachable from other machines, put a TLS proxy in front (see [TLS and reverse proxies](#tls-and-reverse-proxies)). Logs: `journalctl -u agt-dispatch`.

### TLS and reverse proxies

The app serves **plain HTTP only**, so by default it is reachable **only from the host it runs on**: a local installation listens on `127.0.0.1` (`server.host`), and Docker Compose publishes the port on `127.0.0.1` only. To serve it to other machines, put your own TLS-terminating reverse proxy (Caddy, nginx, Traefik, …) in front of it. Never expose the plain HTTP port itself: the admin password would cross the network unencrypted. If a login or setup request arrives over plain HTTP from another machine, the server log gets a `security` warning.

1. Install the proxy on the same host. [`deploy/Caddyfile.example`](deploy/Caddyfile.example) is a complete Caddy configuration, including automatic certificates; it proxies to `127.0.0.1:8084`.
2. Set `server.trustProxy` in `config.yaml` to the address the app sees the proxy connect from, so client IPs and HTTPS are detected: `127.0.0.1` for a local installation, or the Docker network's gateway or the proxy container's address/CIDR with Docker.
3. Keep `session.secureCookie: auto` (the default): the admin session cookie is then marked `Secure` for HTTPS requests.

Only if the proxy runs on **another machine**, make the app listen where that proxy can reach it: set `server.host` to that interface's address (local installation), or change the published address in `docker-compose.yml` (for example `"192.0.2.10:8084:8084"`, Docker). Then restrict that port to the proxy's address with a firewall.

### Upgrading

Every release is a `vX.Y.Z` tag; [`CHANGELOG.md`](CHANGELOG.md) lists what changed. A new major version (the first number) may need action from you; minor and patch versions never do.

1. Read the **Upgrade notes** in [`CHANGELOG.md`](CHANGELOG.md) for every version between yours and the new one. The dashboard header shows the version you run.
2. Download a backup (see [Backup & restore](#backup--restore)) and keep it until the new version works. You need it to roll back.
3. Check out the new release tag and rebuild. Database migrations run automatically at startup.

Docker Compose:

```bash
git fetch --tags
git checkout vX.Y.Z
docker compose up -d --build
```

Local installation:

```bash
cd /opt/agt-dispatch
sudo git fetch --tags
sudo git checkout vX.Y.Z
sudo npm ci
sudo npm run build
sudo npm prune --omit=dev
sudo systemctl restart agt-dispatch
```

### Rolling back

Downgrading in place is not supported: when the newer version has migrated the database, the previous version refuses to start (`Database schema version N is newer than this application supports`). To go back, run the previous release on a fresh database and restore the backup you took before the upgrade:

1. Stop the app, check out the previous release tag and move the database aside. The files are kept in `rollback/` in the data directory, so nothing is deleted.

   Docker Compose:

   ```bash
   docker compose down
   git checkout vX.Y.Z
   docker compose run --rm --no-deps --entrypoint sh dispatch -c 'mkdir -p /app/data/rollback && mv /app/data/agt-dispatch.sqlite* /app/data/rollback/'
   ```

   Local installation:

   ```bash
   sudo systemctl stop agt-dispatch
   cd /opt/agt-dispatch
   sudo git checkout vX.Y.Z
   sudo -u agt-dispatch sh -c 'mkdir -p /var/lib/agt-dispatch/rollback && mv /var/lib/agt-dispatch/agt-dispatch.sqlite* /var/lib/agt-dispatch/rollback/'
   ```

   If the error names the log store (`Log store schema version …`), move `logs.sqlite*` aside the same way.

2. Set `AGT_DISPATCH_SETUP_PASSWORD` in `.env` again and rebuild and start the previous version: `docker compose up -d --build`, or `sudo npm ci && sudo npm run build && sudo npm prune --omit=dev && sudo systemctl start agt-dispatch`.
3. Create a temporary admin account at `/admin` (see [First run](#first-run)), then restore the backup under **Backup & restore → Restore** (see [Restore](#restore)). The restore brings back your data, settings and admin account.
4. Remove `AGT_DISPATCH_SETUP_PASSWORD` from `.env` again and restart.

## First run

1. Set a temporary setup password in `.env` (`/etc/agt-dispatch/.env` for a local installation):

   ```dotenv
   AGT_DISPATCH_SETUP_PASSWORD=some-long-random-value
   ```

2. Start the app and open `/admin`. Because no admin account exists yet, the dashboard shows a setup screen.
3. Enter the setup password, then choose the admin **username** (1–64 characters; surrounding spaces are removed) and a **new** admin password (12–1024 characters). The setup password does not become the admin password and cannot be reused as it.
4. **Remove `AGT_DISPATCH_SETUP_PASSWORD` from `.env` and restart**: `docker compose up -d` with Docker, or `sudo systemctl restart agt-dispatch` for a local installation.

The setup password is used **only on first run**. Once the admin account exists it is ignored permanently and the setup endpoint is disabled, even if the variable is still set. While it is still set, the server logs a warning at every startup and the dashboard shows a reminder to remove it. If no admin exists and the variable is unset or empty, setup is refused with a message telling you to set it and restart.

There is exactly one admin account. Its password is stored only as a salted one-way scrypt hash; the plaintext is never stored or logged. The admin can change it under **Account**.

## Configuration reference

Configuration comes from three places:

- **`config.yaml`** (mounted read-only with Docker; `/etc/agt-dispatch/config.yaml` for a local installation) for everything that is not secret. It is validated at startup against a schema: an invalid value or an unknown key stops the server with an error naming the bad key. A missing file means "all defaults".
- **The process environment**, for the variables below only. `.env` holds the operator's secrets and bootstrap values; the others are set by the shipped `Dockerfile`, systemd unit or development tooling, and you change them only by editing those files.
- **Dashboard settings** for the keys in the second table below, unless `config.yaml` defines them.

| Variable | Set by | Purpose |
| --- | --- | --- |
| `AGT_DISPATCH_SETUP_PASSWORD` | You, in `.env` | First-run setup only (see [First run](#first-run)). At most 1024 characters: while no admin exists, a longer value stops the server. |
| `AGT_DISPATCH_IAM_API_KEY` | You, in `.env` | The API key of the App ID that `iam.appId` names, for [AGT sign-in](#agt-sign-in). Sent only to `iam.baseUrl`; never logged or returned. |
| `AGT_DISPATCH_CONFIG_FILE` | `Dockerfile` / systemd unit | Path of `config.yaml` (default `./config.yaml`). |
| `AGT_DISPATCH_SERVER_HOST` | `Dockerfile` | Listen address when `server.host` is not in `config.yaml`. The Docker image sets `0.0.0.0`. |
| `AGT_DISPATCH_STATIC_DIR` | Development only | Override path to the built `dist/`. |
| `NODE_ENV` | `Dockerfile` / systemd unit | `production`. |

`.env` is git-ignored and never included in backups. `config.example.yaml` documents every key with its default.

### Precedence: the config file always wins

Settings in the second table can also be changed in the dashboard (**Settings**). When `config.yaml` defines one of them:

- the dashboard shows it as read-only, marked "Set in the configuration file", and
- the API rejects any attempt to change it with `409`, for example: *"`site.title` is defined in the configuration file and cannot be changed from the dashboard."*

This is enforced on the server. No API path, migration, backup restore or bulk update can override a key defined in the config file.

### Config-file-only keys

| Key | Default | Description |
| --- | --- | --- |
| `server.host` | `127.0.0.1` | Listen address. When unset, `AGT_DISPATCH_SERVER_HOST` is used if set (`0.0.0.0` in the Docker image), else `127.0.0.1`, so a default installation is reachable from its own host only. See [TLS and reverse proxies](#tls-and-reverse-proxies). |
| `server.port` | `8084` | Listen port (the app's port in the AGT app registry). |
| `server.trustProxy` | `false` | `true`, or the proxy's IP/CIDR (string or list), when behind a reverse proxy. |
| `server.logLevel` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. |
| `storage.dataDir` | `data` | Data directory, relative to the working directory (`/app` in Docker). |
| `storage.databaseFile` | `agt-dispatch.sqlite` | SQLite file, relative to `dataDir`. |
| `storage.uploadsDir` | `uploads` | Uploaded files, relative to `dataDir`. |
| `storage.backupsDir` | `backups` | Automatic pre-restore backups and temporary files, relative to `dataDir`. |
| `storage.logDatabaseFile` | `logs.sqlite` | Log store (server log and audit log), relative to `dataDir`. Never part of a backup. |
| `session.ttlHours` | `12` | Admin and member session lifetime. |
| `session.secureCookie` | `auto` | `auto` marks the cookie `Secure` for HTTPS requests; `true`/`false` force it. |
| `rateLimits.login` | `max: 10`, `windowMinutes: 15` | Sign-in and password-change attempts per client; the Admin's sign-in, the member sign-in, AGT sign-in and each password change count separately. |
| `rateLimits.setup` | `max: 10`, `windowMinutes: 15` | First-run setup attempts per client. |
| `rateLimits.adminUploads` | `max: 120`, `windowMinutes: 15` | Admin uploads per client. |
| `rateLimits.memberUploads` | `max: 60`, `windowMinutes: 15` | Members' image uploads per client. |
| `iam.baseUrl` | none | AGT IAM's address: `https://`, or `http://` only to a loopback host; no credentials, query or fragment. Also the address of the AGT IAM links on the sign-in page and in the account dialog. |
| `iam.appId` | none | The App ID registered for this app in AGT IAM. |
| `iam.timeoutSeconds` | `10` | How long to wait for AGT IAM's answer (1–60). |
| `iam.defaultRole` | `Reader` | The role of an AGT IAM tier `iam.roleMap` does not list. |
| `iam.roleMap` | `{}` | AGT IAM tier → role (`Reader`, `Reporter`, `Editor` or `Chief Editor`), as AGT IAM sends the tier, case included. See [AGT sign-in](#agt-sign-in). |
| `discord.timeoutSeconds` | `10` | How long to wait for Discord's answer (1–30). See [Discord](#discord). |
| `civilizations.sourceUrl` | `https://civ.nms-agt.com/civilizations.csv` | The AGT civilization directory's CSV that **Sync now** fetches (`https://`, or `http://` to a loopback host); `''` turns syncing off. See [Civilizations](#civilizations). |
| `civilizations.timeoutSeconds` | `10` | How long to wait for the directory (1–30). |
| `civilizations.maxBytes` | `1048576` | The largest answer read from the directory (1 KB to 10 MB). |
| `embed.allowedOrigins` | `['https://nms-agt.com', 'https://*.nms-agt.com']` | The sites that may show the embed in a frame. See [Embed](#embed). Returned by `GET /api/settings/public` as `embedOrigins`; with `[]` the footer's **Embed headlines** is hidden. |
| `site.publicUrl` | unset | The address visitors use, for example `https://dispatch.example.org`, for links built outside a request (Discord, the Atom feed, share links). Returned by `GET /api/settings/public` as `publicUrl`. |

### Keys that can also be set in the dashboard

| Key | Default | Description |
| --- | --- | --- |
| `site.title` | `AGT Dispatch` | Browser tab title. |
| `site.supportUrl` | `https://www.nms-agt.com/support` | Support link in the header and footer. |
| `news.frontPageDays` | `60` | Days the front page covers (1–365). |
| `news.pageSize` | `25` | Articles per page of older articles and search results (10–100). |
| `session.rememberMe` | `false` | Offer **Keep me signed in on this device** on the sign-in page. See [Remember me](#remember-me). |
| `session.rememberMeDays` | `30` | How long a remembered sign-in lasts (1–90 days). |
| `iam.enabled` | `false` | [AGT sign-in](#agt-sign-in). Turning it off signs every AGT member out. |
| `discord.announce.enabled` | `false` | [Discord](#discord) announcements of level-0 articles. |
| `discord.staff.enabled` | `false` | [Discord](#discord) messages to Editors. |
| `civilizations.syncIntervalHours` | `0` | Hours between automatic [civilization list](#civilizations) syncs (0–168); `0` syncs only when the Admin asks. |
| `uploads.maxImageBytes` | `10485760` | Largest image a member may upload (1 KB to 10 MB). See [Images](#images). |
| `uploads.membersManage` | `true` | Members list and delete their own images. See [Images](#images). |
| `backup.maxZipBytes` | `209715200` | Maximum backup ZIP upload (200 MB). |
| `backup.maxUncompressedBytes` | `1073741824` | Maximum total uncompressed ZIP size (zip-bomb protection). |
| `backup.maxEntries` | `10000` | Maximum number of ZIP entries. |
| `logs.serverRetentionDays` | `30` | Days server log entries are kept (1–3650). |
| `logs.serverMaxEntries` | `100000` | Maximum number of server log entries (1000–10000000); the oldest are deleted first. |
| `logs.auditRetentionDays` | `365` | Days audit log entries are kept (30–3650). The minimum of 30 stops anyone from erasing recent history by shortening it. |
| `logs.auditMaxEntries` | `1000000` | Maximum number of audit log entries (10000–10000000); failed, denied and rate-limited entries are deleted before successful ones. |

## Admin dashboard

Open `/admin` and sign in. The dashboard has these tabs:

- **Articles** (the tab it opens on): every article but drafts, at every level, with a **Show** filter and its
  counts; approve, send back, reject, schedule, publish, unpublish, pin, delete and restore, and decide deletion
  requests; **Download as Markdown** on each article, and **Export as Markdown (ZIP)** of them all. See
  [Writing and review](#writing-and-review).
- **Images**: every uploaded image with its size, uploader and uses, **Unused only**, delete, and **Remove unused
  images**. See [Images](#images).
- **Civilizations**: the civilization list, which entries the article form offers, **Sync now** and the last sync's
  status. See [Civilizations](#civilizations).
- **Members**: create, edit, deactivate, sign out and delete member accounts. See [Members](#members).
- **Discord**: each webhook's state (on, off, or on without something it needs, named), how many messages wait, were
  sent and were given up, **Send a test message**, and the latest messages given up with their reason. See
  [Discord](#discord).
- **Settings**: the dashboard-editable keys above. Keys defined in `config.yaml` are read-only. Under `iam.enabled`, it
  shows whether AGT sign-in works and, if not, what is missing.
- **Server log**: warnings, errors and other entries the server recorded by itself. A badge on the tab (red when there are errors) and a link in the header show new warnings and errors; opening the tab marks them as seen. See [Logs](#logs).
- **Audit log**: what users did, read-only. See [Logs](#logs).
- **Backup & restore**: see below.
- **Account**: change the admin password (other sessions are signed out).

## Members

Members sign in on the public site, with **Sign in** in the header (`/?page=login`). There are four roles, each with
everything the one before it can do:

| Role | Can |
| --- | --- |
| **Reader** | Read the articles at or below their security level |
| **Reporter** | Write articles, keep drafts and submit them for review |
| **Editor** | Review articles: approve, request changes or reject, and set their final level; edit published articles directly |
| **Chief Editor** | Manage categories, add civilizations the directory lacks and delete mistyped ones, pin a featured article, delete and restore articles and handle deletion requests |

Reading and category management are described under [Reading](#reading), writing and review under
[Writing and review](#writing-and-review).

Every member also has a **security level** from 0 (Public) to 5: they read the articles at or below it. Visitors who
are not signed in read level 0 only.

The Admin is not a member, and a member is never the Admin. There is no self-registration: you create **local
members** in the **Members** tab, with a username (3–64 characters: `a`–`z`, digits, `.`, `_` and `-`; sign-in ignores
case and surrounding spaces), a **display name** (the byline of their articles: 1–42 characters, no control characters,
unique among all members ignoring case, AGT members' Traveller Names included), a role, a security level and a first
password (at least 12 characters). **AGT members** are created by their first [AGT sign-in](#agt-sign-in).

While signed in, a member's name and role are in the header; the account button opens their account: their details
(security level included), **Change password** (local members; their other sessions are signed out, this one stays),
**Sign out**, and **Sign out on all devices**, which ends every session of theirs, this one included.

In the **Members** tab you can search members, change a local member's display name, role, security level and whether
they are active, set their password, sign them out on all devices, and delete them. Changing a role or a security
level, deactivating a member and setting their password sign them out everywhere. Deleting a member signs them out and
removes their account; their articles stay, with their name kept as text. An AGT member's name, role, security level
and password come from AGT IAM: you can only activate, deactivate, sign out or delete them.

### Remember me

With `session.rememberMe` on (off by default), the sign-in page offers **Keep me signed in on this device**. A
remembered sign-in lasts `session.rememberMeDays` (default 30), or `session.ttlHours` if that is longer, and survives
closing the browser. A local member's remembered sign-in is renewed while they use it; an AGT member's never outlasts
what AGT IAM allows and is never renewed, so they sign in again with AGT IAM.

The trade-off: anyone with the device, or a copy of its cookies, stays signed in as that member for that long. Members
should not use it on shared or public devices; the checkbox says so. Turning `session.rememberMe` off ends every
remembered AGT sign-in and shortens every remembered local one to `session.ttlHours`; lowering
`session.rememberMeDays` shortens every remembered sign-in to the new limit. Both apply at once, and at startup when
`config.yaml` changed. **Sign out on all devices**, the Admin's sign-out, a password change and every change that ends
a member's access end remembered sign-ins too.

## AGT sign-in

With AGT sign-in on, members can also sign in with their **AGT account**: their Traveller Name and AGT password, checked
by AGT IAM, the AGT community's identity service. It is **off by default**; while it is off, the server makes no
outbound request at all.

### Setting it up

1. In AGT IAM, register an App ID for this app **without** the `census:update` capability, and assign tiers to the
   travellers who may sign in. Note the App ID and its API key.
2. In `config.yaml`, set `iam.baseUrl` (AGT IAM's address, `https://`), `iam.appId`, and, if you like, `iam.roleMap`
   and `iam.defaultRole` (below).
3. In `.env`, set `AGT_DISPATCH_IAM_API_KEY` to the App ID's API key, and restart.
4. Turn on `iam.enabled` in **Settings** (or set `iam.enabled: true` in `config.yaml`). Settings shows whether AGT
   sign-in works and, if not, what is missing; so does a warning in the server log at startup.

The sign-in page then offers a choice between **Local account** and **AGT account**, with a link to reset a forgotten
AGT password at AGT IAM; an AGT member's account dialog links to AGT IAM to change it.

### Roles and security levels

Every AGT sign-in sets the member's role and security level again from AGT IAM. `iam.roleMap` maps a tier, exactly as
AGT IAM sends it (case included), to a role; any other tier gets `iam.defaultRole` (`Reader`). The tier `NOACCESS`
never signs in, and no tier ever makes anyone the installation Admin. The security level is the traveller's AGT
security level as AGT IAM sends it. For example:

```yaml
iam:
  roleMap:
    WRITE: Reporter
    SUBADMIN1: Editor
    SUBADMIN2: Editor
    ADMIN: Chief Editor
```

A changed role or security level signs the member out of their other sessions.

### What is sent and stored

At each AGT sign-in, and only then, the server sends one request to `<iam.baseUrl>/api/v1/auth/verify` with the
Traveller Name and password as typed, `iam.appId`, and the API key. It waits at most `iam.timeoutSeconds`, follows no
redirect and never retries. The password goes only to AGT IAM: it is never stored or logged, and neither are AGT IAM's
token or the API key.

The app stores only the member's AGT traveller ID, Traveller Name, tier, role, security level and the time of their
last sign-in. A member's session ends after `session.ttlHours`, or sooner when AGT IAM says so; there is no automatic
re-sign-in.

### Turning it off

Turning `iam.enabled` off signs every AGT member out at once. Their accounts stay, and they can sign in again when it is
back on. While AGT sign-in is on but not working (for example without the API key), AGT members cannot use their
sessions either.

## Reading

The **front page** (`/`) shows the pinned article, then a table of the articles released in the last
`news.frontPageDays` days (default 60, today included), newest first: the Earth date and the AGT date (the Earth year
+ 1716, then the day and the month: 12 July 2026 is `3742.12.07`), the title with its summary (or the start of the
body when it has none), the category, the location and the byline with the author's civilization. Signed-in members
also see each article's security level. **Show older articles** loads the rest, `news.pageSize` (default 25) at a
time.

The front page is the **Feed** layout of the **article list**; signed-in members get its **List** layout instead.
**Article layout** in Settings chooses: **Automatic** (the Feed for visitors, the List for members), **Feed** or
**List**. Above the list, a toolbar holds a search field, a **Filters** button with how many filters are active, a
chip for each active filter (its × removes it), the number of articles and **Pin the toolbar**, a pin button that
keeps the toolbar right below the header while you scroll (off by default; your browser remembers the choice).

- **Filters** opens a dialog with **Author** (Anyone or Me, for Reporters and above), **Status** (Draft, Submitted,
  Changes requested, Rejected, Scheduled, Published and Unpublished for Reporters and above; **Proposed edit** for
  Editors and above; **Deletion requested** and **Deleted** for Chief Editors), the release dates, the category and
  the civilization. A Status or Author filter always shows the List. The filters stay in the address bar
  (`?page=search&q=…&status=draft,submitted&author=me`), so a filtered list can be bookmarked or shared.
- **The List** shows every article the member may see: their own, every published article within their security
  level, and for Editors and above every other article but drafts. Each row has a checkbox, the title with the pin,
  its status and level, the date, category and author, an **Edit** button (or **Propose an edit**) and a **More
  actions** menu with every other action the article allows, **Download as Markdown** and **Details** (its history,
  latest note and details in a dialog). Below 760 px each row is two lines.
- **Sorting:** the column headings sort the list (the date newest first, the others A to Z; choose a heading again
  to turn the order round). The pinned article stays first. The Feed's front page and **Show older articles** always
  stay newest first; any other sort, or a search, lists every readable article.
- **Selecting:** clicking a row, or its checkbox, selects it (the heading's checkbox selects or clears the page).
  While articles are selected, an action bar takes the toolbar's place with **Clear selection**, the count, and an
  icon button for each action with the number of selected articles it applies to (**Submit**, **Withdraw**,
  **Unpublish**, **Publish again**, **Delete**, **Restore**), each after a confirmation, one article at a time; a
  summary then says how many succeeded and how many had changed meanwhile or failed. **Export** saves one article as
  a `.md` file and several as one ZIP.

The former links still work (`?page=my-articles` is Author: Me, `?page=deleted` Status: Deleted, `?page=review` and
`?page=deletions` the review queue's statuses, `?page=all-articles` no filter).

Each article has its own page, `/?article=<id>`, with both dates, the location, the category and the body. An article
above the reader's security level is invisible: it is left out of every list, and its page says that it does not exist
or is not available, exactly as for an article that does not exist. Drafts and articles in review are never shown
here.

**Categories:** a new installation has Announcements, Events, Community News and Game News. Chief Editors manage them
in the header's **Categories** dialog (`/?page=categories` opens it): add, rename, reorder,
and retire or restore. A
retired category is no longer offered for new articles but stays on the articles that have it.

## Writing and review

Writing and review happen on the public site. The header has a **Write an article** and an **Import Markdown files**
button for Reporters and above, and a **Moderation** button for Editors and above, with a count of what waits for
you: it filters the [article list](#reading) to **Submitted** and **Proposed edit**, and **Deletion requested** for
Chief Editors. Writers whose articles were sent back to them get a **Changes requested** button with their count,
which lists those articles. Chief Editors also have a **Categories** button. Members find their own and other
articles through the list's filters: Author: Me, a Status, or none. An article's title opens it: its page when it is
published, else the write page, read-only when you may not edit it, so an Editor reads a submission before deciding.
Its **More actions** menu downloads any article as Markdown. **Export** takes at most 40 selected articles at once.
A visitor who follows a link to members' articles (a review link from Discord, say) is asked to sign in first.

- **Writing** (`?page=write`): the title, summary, text, release date, location, category, civilization and a
  suggested security level. Drafts are saved on the server as you type, and only their author sees them. Nobody sets
  a level above their own.
- **The text's bar** switches between **Plain Markdown** and **Visual Markdown**, and holds icon buttons, each
  named by its tooltip: **Insert image**, **Insert button**, **Cover image** and **Article details** (dialogs with
  the cover and with the release date, location, category, civilization and levels), a link to the
  [Markdown Guide](https://www.markdownguide.org/basic-syntax/) (in a new tab), the eye button, which shows or hides
  the live preview, beside the text on wide screens and below it on narrow ones, then **Save draft** (or **Save
  changes**) and **Submit for review**. A line under the text sums up the category, release date, level and cover.
  When Save or Submit finds a mistake in a dialog's fields, that dialog opens, and its icon stays marked until the
  mistake is fixed.
  The visual editor offers headings 1–3 (stored as `##` to `####`, since the article's title is the page's heading),
  bold, italic, bulleted, numbered and check lists, links, and images: its own **Insert image** opens the same dialog
  as the page's, with the required description, and both put the image at the caret without leaving visual mode. An
  image in the visual editor has **Edit image**, which changes its description, and **Delete image**; it cannot be
  resized.
- **Buttons:** **Insert button** puts a link styled as a button into the text, at the caret, in plain or visual mode:
  its text, an absolute `http:` or `https:` address, a style, **Primary** (filled), **Secondary** (outlined) or
  **Subtle** (quiet, text-like), and an alignment, **Centre**, **Left** or **Right**. It is an ordinary Markdown
  link whose title names the style and, unless centred, the alignment,
  `[Join the expedition](https://example.org/signup "button:primary")` or `"button:primary:left"` (`:center` and
  `:right` too), so you can also type it; any other title, an unknown style or alignment included, shows a normal
  link. A button can sit inside a sentence, where its alignment does nothing; a paragraph of buttons only (with a
  blank line before and after) shows them as a row, aligned as its first button says. Buttons open in a new tab,
  like every link.
- **Submitting** puts the article in the review queue, oldest first. While it waits, its author may withdraw it to a
  draft.
- **Review:** an Editor approves, requests changes or rejects, with a note the author sees. Approving sets the final
  level, release date, category and civilization, and **Announce on Discord** for a level-0 article. A release date
  today or earlier publishes at once; a later one schedules the article, which a job publishes at the start of that
  day (UTC). Editors may also approve their own drafts.
- **Changes requested or rejected:** the author edits and submits again, withdraws it to a draft, revises a rejected
  one into a draft, or deletes it, permanently, after a confirmation.
- **Published articles:** Editors and Chief Editors edit them in place, and the article shows when it was updated. A
  Reporter's edit of their own published article is a **proposed edit**: the published text stays until an Editor
  accepts it, and the Review list shows the changes line by line. While a proposed edit is open, nobody edits the
  article in place until the proposed edit is accepted or rejected, or its Reporter withdraws it; sending it back
  leaves it open. Editors unpublish an article and publish it again (it is never announced twice); Chief Editors pin
  one featured article to the top of the front page.
- **Deleting:** once an article has been approved, only Chief Editors and the Admin delete it; its author may request
  deletion, with a reason. A deleted article disappears for everyone at once and can be restored from **Deleted** for
  30 days, after which it is removed for good, with its history.
- **Levels:** everything an Editor reviews, edits or deletes is limited to their own security level (for an
  unapproved article, its suggested level). An article above an Editor's level waits for an Editor with a high
  enough level, or for the Admin.
- **History:** every step is recorded in the article's history, with who did it and when, and every change checks
  that nobody else changed the article in the meantime.
- **The Admin** moderates every article but drafts on the dashboard's **Articles** tab, at every level, but never
  edits an article's text and never decides proposed edits.
- **Editors' view:** without filters, the List shows Editors and Chief Editors every article within their security
  level except other members' drafts, so they find others' scheduled, published and unpublished articles to edit,
  and Chief Editors also submitted, changes-requested and rejected ones.
- **Edit on the article page:** an article's page shows **Edit** to whoever may edit it, and **Propose an edit** to
  its Reporter, as the article list's rows do.
- **Markdown export:** **Download as Markdown** on an article's page and in a row's **More actions** menu, and **Export**
  with one article selected in the article list, save the article as a `.md` file named `<release date>-<title>.md`: a YAML header with `title`, `summary` (when one was
  written), `releaseDate`, `location`, `category`, `civilization`, `level` (the final one, or the suggested one before
  approval), `cover` and `coverAlt`, `author` and `published`, then the text exactly as written. Images uploaded to
  Dispatch are linked by their full address on `site.publicUrl` (or the address the page was opened at), so the file
  still shows them elsewhere. **Export** with several articles selected downloads them as one ZIP, one such file
  each: your own articles, drafts included, and published articles you can read (at most four pages of the list at
  a time). **Export as Markdown (ZIP)** on the dashboard's **Articles** tab downloads every article but drafts and
  deleted ones. An export never
  holds an article you could not read already, and the audit log records each one with the number of articles.
- **Markdown import:** **Import Markdown files** in the header takes one or more `.md` files, or a whole folder
  (such as an unzipped export), at most 200 at a time and 1 MiB each. Your browser reads them; the server never
  receives a file. A preview lists each file with what it becomes and what was changed or left out, and nothing is
  saved until you choose **Import as drafts**. Each file becomes a new draft of yours, which you then submit as usual:
  an import never publishes and never changes an existing article. The category and the civilization are matched by
  name, ignoring case (a file without a known category gets the one you choose in the dialog, and an unknown
  civilization is left out); a level above your own becomes your level; a missing or invalid release date becomes
  today; `author`, `published` and any other key are ignored; this site's image addresses become uploads again. A file
  that links to an image another member uploaded is not imported: upload the image again yourself, or link to it on
  another site. A file whose title and release date match an article you can already see is imported anyway, with a
  note naming that article, so you can discard the copy. The Admin has no import.

## Images

Reporters and above add images to articles: an image in the text, or a **cover image**, which is either an uploaded image or an `https:` address, always with a text alternative for readers who cannot see it.

- **Adding images:** on the write page, **Insert image** uploads an image with its description and puts it into the text at the caret: in plain Markdown as a paragraph of its own, in the visual editor where the caret is. In the editor bar's **Cover image** dialog, **Upload a cover image** uploads one, or the **Cover image address** field takes the `https:` address of an image on another site; the cover shows above the article's text. A proposed edit of a published article keeps the article's cover.

- **Uploads** are PNG, JPEG, WebP or GIF, checked by their content (never SVG), at most `uploads.maxImageBytes` (10 MB). The app stores each under a name of its own in `uploads/` in the data directory.
- **Who sees an image:** everyone once a published level-0 article shows it; readers of a published article within their security level that shows it; the member who uploaded it; and whoever may see an article or proposed edit that uses it in the writing pages (its author, Editors within their level, and Chief Editors for deleted articles). Anyone else gets "not found". A writer may add only images they uploaded themselves.
- **Unused images expire:** an image no article, proposed edit or deleted article still in its 30 days uses is deleted 24 hours after it became unused, by a job that runs every hour.
- **The Admin's Images tab** lists every image, newest first, with its size, uploader and uses (or when it will be deleted), a summary of the total and unused sizes, and **Unused only**. It previews each image, deletes one, and removes every unused image at once with **Remove unused images**, which also removes images uploaded in the last 24 hours for articles not saved yet; both ask first. Deleting an image an article still shows leaves the article's text as it is: the image shows its fallback text instead. A cover image that was the deleted image is removed from its article, and the article's history says so.
- **My images:** while `uploads.membersManage` is on, the account dialog of Reporters and above links to **My images** (`?page=images`), where members list their own images and delete those that are unused or used only in their own articles and proposed edits. An image someone else's article uses can only be deleted by the Admin.
- **Backups and taking an image down:** deleting an image never changes backups that already exist, and restoring a backup made before the delete brings the image back. To remove an image for good (for example illegal content), delete it in the Images tab, then delete every backup that contains it: the backups you downloaded and the automatic pre-restore backups in `backups/` in the data directory. A restore keeps each image's unused time as the backup has it, so images that were unused for more than 24 hours by then are deleted at the job's next run.

## Discovery

The header's logo leads to the front page, and its **Statistics** button opens the Statistics dialog; the article
list's search field and **Filters** search.

- **Search** (the article list's search field and Filters; `?page=search` keeps them) finds articles by words (each word matches the start of a word in the title, summary,
  text or location; all must match), a range of release dates, a category and a civilization. The search stays in the
  address bar, so a search can be bookmarked or shared.
- **Author pages** (`?author=<member id>`): every byline links to its author's page, with every article of theirs the
  reader may read. **Statistics** (a dialog; `?page=stats` opens it) counts articles per month, category,
  civilization and author; each row closes the dialog and opens the articles it counts.
- **Share links:** under each public (level-0) article, links to share it on X, Reddit, Facebook or Bluesky, and
  **Copy link**. They are plain links that open those sites' share forms in a new tab; Dispatch contacts none of
  them and loads none of their scripts. The address is built on `site.publicUrl`, or on the address the page was
  opened at when it is not set. Restricted articles offer **Copy link** only: the link opens only for members who
  may read the article.
- **Atom feed:** `/api/articles.atom`, linked in the footer, carries the 50 most recently published level-0 articles (RFC 4287) for feed readers and bots,
  newest first, with links on `site.publicUrl`. It exists only while `site.publicUrl` is set in `config.yaml`, since
  a feed needs absolute links; restricted articles are never in it, whoever asks.
- **Search, author pages and statistics** cover only what the reader may read: a visitor searches and counts level-0
  articles, a member everything up to their security level. An author page exists only while the member does and the
  reader may read at least one of their articles; a deleted member's bylines stay as text. The API is in
  `docs/API.md`.

## Discord

Dispatch can post to two Discord channels through webhooks, each **off by default**; while both are off, the server
makes no request to Discord.

| Webhook | Secret in `.env` | Switch | What it posts |
| --- | --- | --- | --- |
| Announcements | `AGT_DISPATCH_DISCORD_ANNOUNCE_WEBHOOK_URL` | `discord.announce.enabled` | A level-0 article an Editor ticked **Announce on Discord** for, once, when it first goes live: its title, summary, cover image, Earth and AGT date, category and a link. Unpublishing and republishing never announce it again. |
| Staff | `AGT_DISPATCH_DISCORD_STAFF_WEBHOOK_URL` | `discord.staff.enabled` | "A level-0 article in Events is waiting for review", for a submitted article, a proposed edit and a deletion request, with a link to the queue. Never the title, text or author, which only Editors may read. |

To set one up:

1. In Discord, create a webhook for the channel (**Edit Channel → Integrations → Webhooks**) and copy its URL,
   `https://discord.com/api/webhooks/<id>/<token>`.
2. Put it in `.env` and restart. Any other value stops the server with one line naming the variable.
3. Set `site.publicUrl` in `config.yaml`: messages link to it.
4. Turn the webhook's switch on in **Settings** (or in `config.yaml`). The server log warns at startup about a switch
   that is on while its URL or `site.publicUrl` is missing.
5. On the dashboard's **Discord** tab, **Send a test message** checks the webhook at once.

Messages are sent within a minute, never during a restore. A message Discord does not take is tried again later, up
to 5 times; one that fails for good is listed, with its reason, on the dashboard's **Discord** tab and in the server log. Before
sending, the app checks the message is still due: an announcement of an article that was unpublished, deleted or
raised above level 0 in the meantime is dropped, and so is a staff message about something no longer waiting (an
article withdrawn or already decided, a proposed edit decided, a deletion request decided). Turning a webhook off gives
up what it had waiting, and so does a restore, so neither ever posts old news later. Members' text is posted literally (no formatting, links or mentions), and messages never mention
anyone. The webhook URLs are never logged, stored, backed up or returned.

## Civilizations

An article's byline can name a civilization. The article form offers only the civilizations the Admin selected; a new
installation starts with the 44 current AGT affiliates selected.
Chief Editors add a civilization the directory lacks in the header's **Categories** dialog (`?page=categories`): it is
offered at once and marked **Added by hand** on the Admin's tab. A name the list already has, ignoring case, is
refused; when the list has it but does not offer it, the message asks the Chief Editor to have the Admin select it.
A mistyped entry is deleted under **Civilizations added by hand** on the same page, or with **Delete** on the Admin's
tab, after a confirmation, while no article (of any status) names it. One an article names stays: the Admin clears it
so it is no longer offered. Entries from the directory are never deleted, only cleared.

The Admin chooses them in the **Civilizations** tab: a checkbox per entry offers it or stops offering it, the search
and the **Show** filter (selected, not selected, new, no longer listed) narrow the list, and **Select all shown** or
**Clear all shown** change everything it shows, after a confirmation. **Mark all as seen** clears the **New** marks.
The tab also shows the directory's address, the sync's schedule, the last sync with its counts or its failure, and
**Sync now**.

The list comes from the AGT civilization directory, `https://civ.nms-agt.com/civilizations.csv` by default
(`civilizations.sourceUrl`; the `Civilization Name` column, about 900 entries). Nothing is fetched until the Admin
syncs it (**Sync now**, `POST /api/admin/civilizations/sync`), or `civilizations.syncIntervalHours` is above 0. A sync never changes
what members are offered:

- an entry the directory adds arrives **unselected** and marked **New**;
- an entry that left the directory is only marked **No longer listed**: it stays offered while it is selected, and
  articles keep their civilization either way;
- nothing is deleted, and entries Chief Editors added by hand are never touched.

The request is one `GET` with no cookies or credentials, no redirects, a timeout and a size limit, made outside any
data write. A sync that fails (an error status, another media type, text that is not UTF-8, a row that is not a valid
name, an answer over `civilizations.maxBytes`) changes nothing; its reason is shown on the tab and logged (source
`fetch`). Set `civilizations.sourceUrl: ''` to turn syncing off.

## Embed

Other sites can show Dispatch's latest public headlines in a frame. **Embed headlines**, in the footer of every page
while some site may frame the embed, builds the code: choose the options below, then **Copy code** or **Open preview**
(the embed with those options in a new tab); the dialog says on which sites the code works. Or write it yourself,
with your own address:

```html
<iframe src="https://dispatch.example.org/embed?count=5&images=1" title="AGT Dispatch headlines" width="100%" height="480"></iframe>
```

The embed lists the newest level-0 articles, with their Earth and AGT dates, title and summary; each headline opens
the article in a new tab. It has no header, footer, sign-in or settings, keeps nothing in the browser, sends no
cookie and asks search engines not to index it. It works in frames from 280 pixels wide. Its options, in the address:

| Option | Values | Default |
| --- | --- | --- |
| `count` | How many headlines, 1–20 | `5` |
| `category` | A category's ID (from `GET /api/categories`), to show only its articles | every category |
| `images` | `1` shows each article's cover image as a thumbnail | no thumbnails |
| `theme` | `dark`, or `transparent` to let the framing page's background show through. The text keeps the dark theme's light colours, so use `transparent` only on a dark background | `dark` |
| `lang` | A language code: `en`, `fr`, `de`, `es`, `pt`, `it`, `th`, `zh`, `hi` or `ja` | the visitor's browser language, else English |

An invalid value falls back to its default.

**Which sites may frame it:** only the origins in `embed.allowedOrigins` (`config.yaml` only), by default
`https://nms-agt.com` and its subdomains. **If you run Dispatch outside the AGT, set your own sites**, or the embed
shows nowhere:

```yaml
embed:
  allowedOrigins: ['https://example.org', 'https://*.example.org']
```

Each entry is `https://host` or `https://host:port`, written in lower case without a path; `*.` before a host with a dot allows
its subdomains (not the host itself), and `http://` is allowed only for a loopback host. `['*']` lets any site frame
it, `[]` none. An invalid entry stops the server from starting with one line naming it. Only the `/embed` page itself
may be framed; every other page and response still refuses framing.

## Backup & restore

### Backup

**Backup & restore → Download backup** produces `agt-dispatch-backup-<timestamp>.zip` containing:

- `database.sqlite`: a consistent snapshot made with SQLite's online backup (admin sessions are removed),
- `uploads/`: every uploaded image the database records (see [Images](#images)),
- `config.yaml`: the current file exactly as mounted,
- `manifest.json`: the backup format and its version, the app version, the database schema version, the creation time, and the size and SHA-256 checksum of every other file.

`.env` and the logs (`logs.sqlite`) are **never** included, and neither are admin or member sessions. The backup **does** contain sensitive data (the admin's and local members' password hashes), so store it securely, and only restore backups made by an instance you trust.

The backup is consistent: while it is made, the app keeps serving pages and reads, and changes (for example a settings change) wait until the snapshot of the database and the uploads is done. A change that is already running when you click **Download backup** finishes first and is in the backup. If a change is still running after 30 seconds, the backup is cancelled with "The server is busy. Try again." and nothing is affected; a change that waits more than 30 seconds for a backup gets "Maintenance in progress" and can simply be repeated. Only one backup or restore runs at a time; another one gets "A backup or restore is already running."

### Restore

Upload a backup under **Backup & restore → Restore** and review the preview. Before anything is replaced, the server checks the manifest (its exact format, a format version this app can read, safe file paths, and that it lists every file in the archive with the right checksum), that the archive is within the size limits, that the database passes `PRAGMA integrity_check` and has the expected schema (older schema versions are upgraded; newer ones are refused), and that the backup's admin password hash is valid. Confirming the restore uploads the file again, and all of these checks run again on that upload before anything changes.

While the restore runs, every API request gets `503` "Maintenance in progress" and the pages show a notice that retries automatically; `GET /api/health` answers `{ "status": "maintenance" }`, so Docker does not restart the container. The restore first waits up to 30 seconds for requests already in progress; if one is still running then, it is cancelled with "The server is busy. Try again." and nothing changes.

Restoring replaces the database, uploads and dashboard settings, **including the admin account and the members**, and signs everyone out, members included. An automatic backup of the current state is saved first to `backups/pre-restore-backup-<timestamp>.zip` in the data directory (`/app/data` with Docker, `/var/lib/agt-dispatch` for a local installation) and kept. The new database and uploads are then put in place, the current ones are set aside as `<name>.restore-old-<timestamp>`, and the restored data is migrated and checked (integrity, references, schema version, and tables) before it is committed. If any of that fails, the set-aside files are put back and the restore reports "The restore failed and was rolled back. Nothing was changed."; your session stays valid. After a successful restore the set-aside files are deleted; any that cannot be deleted are listed in the result and the server log, for you to delete by hand (see [Troubleshooting](#leftover-restore-old--files)).

If even the rollback fails, the app stays in maintenance instead of serving data it cannot trust: see [A restore failed and the app stays in maintenance](#a-restore-failed-and-the-app-stays-in-maintenance). Dashboard settings in the backup for keys that `config.yaml` now defines are ignored and listed in the report. The server log and audit log are not changed by a restore, and the restore is recorded in the audit log.

### Restoring `config.yaml` by hand

The app **never restores `config.yaml`**: it is mounted read-only, and restoring it would let a backup override the config-file-wins rule. When a backup contains one, the preview says so, shows how it differs from the current file, and offers it for download. To use it:

```bash
unzip -p agt-dispatch-backup-<timestamp>.zip config.yaml > config.yaml
docker compose up -d --force-recreate
```

For a local installation:

```bash
sudo sh -c 'unzip -p agt-dispatch-backup-<timestamp>.zip config.yaml > /etc/agt-dispatch/config.yaml'
sudo systemctl restart agt-dispatch
```

## Logs

The app keeps two logs in their own SQLite file, `logs.sqlite` in the data directory (`storage.logDatabaseFile`), next to the main database. Both are shown in the admin dashboard with filters, paging and an entry detail view, and both can be exported as JSON Lines or CSV (**Export**; CSV cells that would start a spreadsheet formula are prefixed with `'`). Times are stored in UTC and shown in your chosen time zone.

| | Server log | Audit log |
| --- | --- | --- |
| Contains | What the server did by itself: startup (version, schema versions, listen address, configuration file or defaults), configuration warnings such as the `AGT_DISPATCH_SETUP_PASSWORD` reminders, database migrations, log retention runs, unexpected errors (with the error message and stack) and shutdown | What users did: every change, sign-in and sign-out, first-run setup, password change, backup download, restore, log export, and every denied (401/403), rate-limited (429) or failed attempt |
| Levels / outcomes | `info`, `warn`, `error`, `fatal` (debug and trace lines go to stdout only) | `success`, `denied`, `rate_limited`, `failure` |
| Retention | `logs.serverRetentionDays` (30 days), `logs.serverMaxEntries` (100 000) | `logs.auditRetentionDays` (365 days, at least 30), `logs.auditMaxEntries` (1 000 000) |
| Admin can | Filter, search, export and **Clear log** | Filter, search and export. It cannot be edited or cleared |

Retention runs at startup and then hourly: it deletes entries older than the retention period, then the oldest entries above the cap. Each run that deletes something is recorded in the server log. The retention settings are in **Settings** (or `logs.*` in `config.yaml`), and changing them is itself audited.

Each audit entry records the actor (`admin` with the username, or `anonymous`), the action (the API's `operationId`, for example `updateSettings` or `login`), the route, the affected resource, the outcome, the HTTP status, a request ID and a short summary of the change: names and changed field names, the old and new value of changed settings, file sizes and report counts. Passwords, request bodies and the values of fields that failed validation are never logged. Repeated failed attempts from the same client within a minute are merged into one entry with a count. When a request fails with an unexpected error, the audit entry and the server log entry share the same request ID. Access logs ("request completed") are not stored.

**Privacy.** The audit log never stores IP addresses. It stores a pseudonymous network identifier: a keyed hash (HMAC-SHA256, 16 hex characters) of the client address, with IPv6 addresses cut to their /64 network, and a key generated once and kept in the log store. Behind a reverse proxy, set `server.trustProxy` so the hash is of the visitor's address rather than the proxy's. The audit log also holds the admin username, for `logs.auditRetentionDays`.

Logs are **not** part of backups, and a restore leaves both logs untouched; the restore itself is recorded in the audit log.

## Content safety

- **Content-Security-Policy:** every response carries a CSP that allows scripts only from the app itself (`script-src 'self'`; `object-src 'none'`; `frame-ancestors 'none'`). Only the embed page, `/embed`, may be framed, by the sites `embed.allowedOrigins` lists; see [Embed](#embed). Images may come from anywhere, because articles may show images by URL; visitors' browsers then load those images directly from their hosts.
- **Links** from the settings are shown only when they are absolute `http:` or `https:` URLs, and open in a new tab with `rel="noopener noreferrer"`.
- **Article bodies** are Markdown, rendered without raw HTML: any HTML in a body is shown as text. Links and images keep only absolute `http:` and `https:` URLs and the app's own image paths (`/uploads/<id>.<ext>`); links open in a new tab with `rel="noopener noreferrer"`. A link styled as a button (see [Writing and review](#writing-and-review)) is still a link under the same rules. Images load lazily and without a referrer; a broken image shows its alt text.
- **External images:** an article may show images, and a cover image, from other sites by their `https:` address. Visitors' browsers load those images directly from their hosts, which then see the visitor's address; the app itself never fetches them.
- **Uploaded images** are checked by their content, never trusted by name or declared type, never SVG, and served with their detected type, `Content-Disposition: inline` and `X-Content-Type-Options: nosniff`.
- **Who may read an uploaded image:** everyone once a published level-0 article shows it; readers within their level of a published article that shows it; its uploader; and whoever may see, in the writing pages, an article or proposed edit that uses it. Anyone else gets "not found", so an image is never readable above its article's level.
- **Unused uploads** are deleted 24 hours after nothing uses them any more. **Deleting an image** (Images tab, My images) leaves an article's text as it is, where the image then shows its text alternative, and removes it as an article's cover, which the article's history records. **Deleted images stay in older backups**: to remove one for good, also delete the backups that contain it. See [Images](#images).
- **Bundled assets:** all fonts and scripts are served by the app; see [Credits](#credits) for the fonts and their licences.

## Development

Requirements: Node.js 26 LTS with npm 11.20 or newer (npm 11).

```bash
npm ci
npm run check        # lint + all tests + build
npm run dev:server   # API + built UI on http://localhost:8084 (uses ./config.yaml if present)
npm run dev          # Vite dev server with hot reload; proxies /api to port 8084
```

The browser tests need Chromium, which `npm ci` does not install. Install it once, with its system libraries, using the project's Playwright version:

```bash
npx playwright install --with-deps chromium
```

Then run `npm run test:e2e`. Failures leave a trace in `test-results/`; open it with `npx playwright show-trace`.

For local development, start the API with a setup password, for example `AGT_DISPATCH_SETUP_PASSWORD=dev-setup-password npm run dev:server`.

The app follows the [AGT Web Application Specification](docs/agt-webapp-spec.md) v8.1.0, a pinned copy from [`agtdarkshadow04/agt_webapp_specification`](https://github.com/agtdarkshadow04/agt_webapp_specification); [`AGENTS.md`](AGENTS.md) is the guide for AI coding agents and lists where the app deviates from the spec.

**API:** the REST API is described by an OpenAPI 3.1 document generated from the route schemas and served at `/api/openapi.json`. Admin routes need the session cookie from `POST /api/admin/login`; state-changing admin, setup and login requests also need the header `x-agt-request: 1`.

| Command | Purpose |
| --- | --- |
| `npm run lint` | Strict TypeScript check of the client, server and tests. |
| `npm test` | Client tests (`src/lib/*.test.ts`) and server tests (`server/test/*.test.ts`, Fastify `inject()` with `node:test`). |
| `npm run build` | Builds the SPA (`dist/`) and the server bundle (`dist-server/`). |
| `npm run test:e2e` | Builds, then runs the Playwright browser tests (`tests/e2e/`) against the built server with a fresh data directory: first-run setup and sign-in, every dialog with the keyboard, axe WCAG 2.2 AA checks, no horizontal scroll from 300 px to 1180 px and at the 2× font scale. Not part of `check`, because it needs a browser. |
| `npm start` | Runs the built server. |

Project layout:

| Path | Purpose |
| --- | --- |
| `server/` | Fastify server: config, SQLite migrations (`server/migrations/*.sql`), auth, routes, OpenAPI (`openapi.ts`, `schemas.ts`), backup & restore, logs |
| `deploy/` | systemd unit and Caddy example for local installations |
| `docs/agt-webapp-spec.md` | Pinned copy of the AGT Web Application Specification (don't edit; changes go to the spec repository) |
| `server/test/` | Server tests |
| `src/` | Public pages (React) |
| `src/admin/` | Admin dashboard (separate Vite entry, `admin.html`) |
| `src/lib/validation.ts` | Validation rules shared by the server and the browser |
| `src/translations.ts`, `src/admin/i18n.ts` | UI strings for all 10 locales |

## Troubleshooting

Start with the **Server log** tab in the admin dashboard: warnings and errors show there with their details, and the **Audit log** tab shows which requests failed or were denied (filter by outcome). If the app does not start at all, use the stdout log below.

### The server refuses to start

Read the log: `docker compose logs dispatch` with Docker, or `journalctl -u agt-dispatch` for a local installation. An invalid `config.yaml` is reported with the offending key, for example `Invalid config.yaml: server.prot: Unexpected property`. While no admin exists, an `AGT_DISPATCH_SETUP_PASSWORD` longer than 1024 characters also stops the server: set a shorter value in `.env` and restart. While `restore-failed.json` exists in the data directory, the server refuses to start: see [A restore failed and the app stays in maintenance](#a-restore-failed-and-the-app-stays-in-maintenance).

### "Maintenance in progress"

A restore is running (or, for a single change, a backup took longer than 30 seconds). Pages show the notice and retry by themselves; wait a moment. `GET /api/health` answers `{ "status": "maintenance" }` meanwhile. If the notice never goes away, a restore failed: see below.

### A restore failed and the app stays in maintenance

If a restore fails and putting the previous data back fails too, the app keeps answering "Maintenance in progress", writes an error to the server log naming the pre-restore backup, and creates `restore-failed.json` in the data directory: `{ "preRestoreBackup": "<file name>", "failedAt": "<time>" }`.

**While the app is still running**, the admin who started the restore can repair it from the same browser session (until that session would have expired): open **Backup & restore**, choose a backup, preview it and restore it. The pre-restore backup named in the marker, in the `backups/` folder of the data directory, is the state before the failed restore; download it from the server first if you don't have a copy. This restore skips the automatic pre-restore backup, and if it succeeds, the marker is removed and the app returns to normal.

**Otherwise, recover by hand.** The server refuses to start while `restore-failed.json` exists. Put the pre-restore backup's database and uploads in place, then delete the marker. Local installation (replace `<file>` with the name in the marker):

```bash
sudo systemctl stop agt-dispatch
cd /var/lib/agt-dispatch
sudo mkdir broken && sudo sh -c 'mv agt-dispatch.sqlite* uploads broken/ 2>/dev/null; true'
sudo unzip backups/<file> -d restored
sudo mkdir -p restored/uploads
sudo mv restored/database.sqlite agt-dispatch.sqlite
sudo mv restored/uploads uploads
sudo rm -r restored
sudo chown -R agt-dispatch:agt-dispatch agt-dispatch.sqlite uploads
sudo rm restore-failed.json
sudo systemctl start agt-dispatch
```

With Docker, the data is in the `dispatch-data` volume (its full name starts with the Compose project name: `docker volume ls | grep dispatch-data`). A throwaway `busybox` container does the same steps:

```bash
docker compose down
docker run --rm -v <project>_dispatch-data:/data busybox sh -c 'cd /data && mkdir broken && mv agt-dispatch.sqlite* uploads broken/; unzip backups/<file> -d restored && mkdir -p restored/uploads && mv restored/database.sqlite agt-dispatch.sqlite && mv restored/uploads uploads && rm -r restored && chown -R 1000:1000 agt-dispatch.sqlite uploads && rm restore-failed.json'
docker compose up -d
```

Sign in, check the data, then delete the `broken` folder and any [leftover set-aside files](#leftover-restore-old--files).

### Leftover `.restore-old-` files

A restore sets the previous database and uploads aside as `agt-dispatch.sqlite.restore-old-<timestamp>` and `uploads.restore-old-<timestamp>` in the data directory, and deletes them once the restored data is live. If it could not delete them, the restore result and the server log list them. The app never deletes them later, because after a failed rollback they may hold the only copy of your data. Once you have checked the restored data, delete them by hand: `sudo rm -r /var/lib/agt-dispatch/*.restore-old-*` for a local installation, or `docker run --rm -v <project>_dispatch-data:/data busybox sh -c 'rm -r /data/*.restore-old-*'` with Docker.

### The app can't be reached from another machine

That is the default: the app is reachable only from the host it runs on, because it serves plain HTTP. Put a TLS proxy in front of it as described in [TLS and reverse proxies](#tls-and-reverse-proxies).

### Setup says AGT_DISPATCH_SETUP_PASSWORD is not set

Set it in `.env` and restart so the app picks it up: `docker compose up -d` with Docker, or `sudo systemctl restart agt-dispatch` for a local installation.

### I am locked out of the admin account

Restore a backup that contains a known admin account. Otherwise stop the app, open the database (in the `dispatch-data` volume with Docker, or `/var/lib/agt-dispatch/agt-dispatch.sqlite` for a local installation) with the `sqlite3` command-line tool and run `DELETE FROM admin; DELETE FROM sessions;`, then set `AGT_DISPATCH_SETUP_PASSWORD` and start the app again to run first-run setup.

### A member can't sign in

A wrong username or password, a deactivated account and an AGT account used with the local form all get the same
message, "The username or password is incorrect.", so the message does not tell who exists. Check the member in the
**Members** tab: that they are active, and whether they are a local or an AGT member. For an AGT member, check that AGT
sign-in works (**Settings**, under `iam.enabled`) and that their AGT IAM tier is not `NOACCESS`. "Your AGT account is not
authorized for AGT Dispatch" means AGT IAM gave them no access to this app.

### Requests are rejected with "Too many requests"

Logins, setup attempts and admin uploads are rate limited per client. Wait for the time given in the message, or raise the limits under `rateLimits` in `config.yaml`. Behind a reverse proxy, set `server.trustProxy`; otherwise every visitor appears to come from the proxy's address and shares one limit.

### HTTPS, the admin cookie or client IPs behave wrongly behind a proxy

Set `server.trustProxy` to `true` or to the proxy's address, so the app sees the real client IP and that the request used HTTPS. With `session.secureCookie: auto`, the admin cookie is then marked `Secure` for HTTPS requests. If you can't sign in over plain HTTP, check that `session.secureCookie` is not forced to `true`.

## Credits

The app bundles these fonts unmodified (`public/` and `public/fonts/`), with their licence files where the licence requires one. The AGT logo is © Alliance of Galactic Travellers, all rights reserved, and is used only in AGT apps.

- **NMS Futura** (`NMSFuturaProBook_Kerned.ttf`), the interface font. By No Man's Sky Community Developers & Designers (NMSCD), designer Blend3rman; licence notice © 2020 Hector Javier Gonzalez Rivera. The original game typeface is by Hello Games (No Man's Sky). Licence: [SIL Open Font License 1.1](public/fonts/NMSFuturaProBook-OFL.txt). Source: [NMSCD/No-Mans-Sky-Universal-Font](https://github.com/NMSCD/No-Mans-Sky-Universal-Font/blob/master/assets/font/NMSFuturaProBook_Kerned/Web-TT/NMSFuturaProBook_Kerned.ttf).
- **NMS Glyphs Mono** (`NMS-Glyphs-Mono-fixed2026.ttf`), the portal glyphs. © 2017 Hello Games & Stephan van der Feest; portal glyph designs by Hello Games (No Man's Sky). Licence: [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). Source: [No Man's Sky Wiki: File:NMS-Glyphs-Mono.ttf](https://nms.miraheze.org/wiki/File:NMS-Glyphs-Mono.ttf). It is used unmodified and only non-commercially; because of its licence, this app must not be used commercially.
- **Twemoji Country Flags** (`TwemojiCountryFlags.woff2`), the flags in the language picker. Flag artwork by Twitter, Inc. and other contributors (Twemoji), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); font packaging © 2022 TalkJS, MIT licence ([licence file](public/fonts/TwemojiCountryFlags-LICENSE.md)). Source: [talkjs/country-flag-emoji-polyfill](https://github.com/talkjs/country-flag-emoji-polyfill) 0.1.10.
