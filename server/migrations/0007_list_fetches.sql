-- The civilization list's fetch status (#11, plan §5.3, spec FET-4, FET-6): one row per fetched list, written in a
-- short data write of its own after every sync, failed or not. Shown on the Admin's Civilizations tab.
CREATE TABLE list_fetches (
  list TEXT PRIMARY KEY NOT NULL CHECK (list IN ('civilizations')),
  last_attempt_at TEXT,
  last_success_at TEXT,
  -- What the last successful fetch added and marked as no longer listed.
  added INTEGER NOT NULL DEFAULT 0 CHECK (added >= 0),
  marked INTEGER NOT NULL DEFAULT 0 CHECK (marked >= 0),
  -- The last failure's reason code (FET-6), or '' after a success.
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
