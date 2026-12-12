-- Initial schema of AGT Dispatch: the tables every AGT app has (spec §7, §8.2, §9, SEC-8).
-- The schema version is recorded in PRAGMA user_version by the migration runner.

-- Dashboard-editable settings (CFG-6). Keys defined in config.yaml always win (CFG-7).
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,                 -- JSON
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- The single admin account (AUTH-1). Only a salted scrypt hash is stored (AUTH-2).
CREATE TABLE admin (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- Admin sessions; only a SHA-256 of the session token is stored (AUTH-8). Never backed up (BAK-2).
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;

-- Server-generated secrets that belong to the data (SEC-8), created at startup, never by a request.
CREATE TABLE app_secrets (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
