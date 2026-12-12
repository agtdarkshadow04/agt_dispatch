-- Member accounts (#6, spec §9.4) and AGT sign-in (§9.5). Roles are Reader < Reporter < Editor < Chief Editor
-- (docs/PLAN.md §3); what a member reads depends only on security_level (MEM-2), what they do only on their role.
-- Local members sign in with a username (lowercase, MEM-3) and password; AGT members (auth_source 'agt_iam') have
-- neither and are found by their AGT traveller ID (IAM-7). display_name is the byline: set by the Admin for a local
-- member, the Traveller Name for an AGT member. name_key is its NFC lowercase form: a local member's name must not
-- match any other member's (checked in server/members.ts; AGT renames may still collide, plan §3). The Admin is never
-- a member (AUTH-1).
CREATE TABLE members (
  id TEXT PRIMARY KEY NOT NULL,
  auth_source TEXT NOT NULL CHECK (auth_source IN ('local', 'agt_iam')),
  username TEXT CHECK (username IS NULL OR (
    length(username) BETWEEN 3 AND 64 AND username = lower(username) AND username NOT GLOB '*[^a-z0-9_.-]*'
  )),
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 42),
  name_key TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL CHECK (role IN ('Reader', 'Reporter', 'Editor', 'Chief Editor')),
  security_level INTEGER NOT NULL CHECK (security_level BETWEEN 0 AND 5),
  is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
  iam_traveller_id TEXT CHECK (iam_traveller_id IS NULL OR length(iam_traveller_id) BETWEEN 1 AND 200),
  iam_traveller_name TEXT CHECK (iam_traveller_name IS NULL OR length(iam_traveller_name) BETWEEN 1 AND 42),
  iam_permission TEXT CHECK (iam_permission IS NULL OR length(iam_permission) <= 200),
  iam_synced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (auth_source <> 'local' OR (username IS NOT NULL AND password_hash IS NOT NULL)),
  CHECK (auth_source <> 'agt_iam' OR (username IS NULL AND password_hash IS NULL AND iam_traveller_id IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX members_username ON members (username);
CREATE UNIQUE INDEX members_iam_traveller_id ON members (iam_traveller_id);
CREATE INDEX members_name_key ON members (name_key);
-- The Members tab: newest first, the ID breaking ties (API-8).
CREATE INDEX members_created ON members (created_at, id);

-- Member sessions (MEM-4, AUTH-8): only the SHA-256 of each token. remembered marks a Remember me session (MEM-11).
-- Never in a backup, emptied by every restore (MEM-9).
CREATE TABLE member_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  member_id TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
  remembered INTEGER NOT NULL DEFAULT 0 CHECK (remembered IN (0, 1)),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX member_sessions_member ON member_sessions (member_id);
CREATE INDEX member_sessions_expires_at ON member_sessions (expires_at);
