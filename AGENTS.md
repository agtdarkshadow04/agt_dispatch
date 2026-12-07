# Agent guide — AGT Dispatch

AGT Dispatch is the community news feed of the Alliance of Galactic Travellers (AGT): members write articles, Editors
approve them, and readers see them newest first, each at or below their AGT security level. It will be a React 19 +
Vite UI (`index.html` → `src/`), an admin dashboard (`admin.html` → `src/admin/`) and an embeddable headline list
(`embed.html` → `src/embed/`), served with the REST API under `/api/` by a **Fastify 5** server (`server/`, Node.js
26, TypeScript) on **SQLite** (`better-sqlite3`, DATA-2: a few writes a day, one process). Default port **8084**.

**There is no code yet.** The repository holds the plan; the work is tracked in a GitHub tracking issue with one
sub-issue per step of [`docs/PLAN.md`](docs/PLAN.md) §13. Read the plan before any work: it records every decision
taken with the maintainer and the reviewers (roles, workflow, fields, Discord, civilizations, embed).

This app follows the **[AGT Web Application Specification](docs/agt-webapp-spec.md) v8.0.0**
(`agtdarkshadow04/agt_webapp_specification@v8.0.0`). Read it before changing architecture, API, security, UI or
deployment. `docs/agt-webapp-spec.md` is a pinned copy of that tag: never edit it (SPEC-2; `.gitattributes` keeps it
byte-identical; the skeleton adds a test of its SHA-256). Propose rule changes as a PR to the spec repository
(SPEC-4); move to a newer spec version in a PR of its own (SPEC-3). Discord announcements, the civilization list
fetch and the embed need spec 8.1.0 (plan §11): build them only after the app has moved to it. When the spec is silent, follow its reference implementation
`agtdarkshadow04/agt_event_calendar` at the spec's Reference version; port members, AGT sign-in, uploads, revisions
and the Discord client from `agtdarkshadow04/agt_htf_operations_log` (whose members and sign-in came from
`agtdarkshadow04/agt_trivia`), and the article editor from `agtdarkshadow04/agt_knowledge_base`.

## Branches

- `main` is the default branch. Work on a feature branch and open a PR into `main`.

## Where things live

| Path | Purpose |
| --- | --- |
| `docs/PLAN.md` | The development plan: decisions, roles, workflow, fields, data model, settings, spec changes, delivery steps |
| `docs/agt-webapp-spec.md` | Pinned copy of the AGT Web Application Specification v8.0.0. Never edit |
| `docs/civilizations-seed.csv` | The 44 civilizations a new installation starts with selected (plan §5.3), as supplied by the maintainer. The seed migration (step 5) is generated from it; never edit by hand |

## Conventions

- **Versioning (§21):** the app starts at `0.1.0` and is pre-1.0 (VER-7). Docs-only, CI and `AGENTS.md` changes need
  no version bump (VER-6); the skeleton (step 3) adds `package.json` and `CHANGELOG.md`.
- **Spec work:** cite rule IDs in commits and PRs (WF-2). One concern per PR (WF-3); each step of the plan is one or
  more PRs of its own. When a PR adds a deviation, add its row below in the same PR.
- **Security (do not weaken, WF-4):** the API is the authorization boundary. Articles above a reader's security level
  are invisible (`404`), never redacted. No outbound requests from the server except `IamClient` (§9.5) and, once
  spec 8.1.0 allows them, the Discord client and the civilization list fetch. Never log, store or return passwords,
  IAM tokens, `AGT_DISPATCH_IAM_API_KEY` or the Discord webhook URLs.
- Commit subjects are short and imperative, with `Refs #<issue>` in the body when working from an issue.
- Update this file as code arrives: commands, the full "Where things live" table and conventions, as the other AGT
  apps' guides have them.

## Deviations from the AGT web app spec

None yet. Step 6 adds the editor's row (plan §11): STACK-3, UI-9, A11Y-2 for `@mdxeditor/editor`, copied from the
AGT Knowledge Base's `AGENTS.md`.
