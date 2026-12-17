-- Discord (#11, docs/PLAN.md §7, spec §10.9 DSC-4): the outbox of messages to the two webhooks. A row is written in
-- the transaction of the event that causes it and sent later by the sender job, outside any data write.
--   webhook: 'announce' (a level-0 article's first publication) or 'staff' (something waiting for Editors).
--   event:   what happened: 'published' for announcements; 'submitted', 'revision' or 'deletion_request' for staff.
-- The message itself is built when it is sent, from the article as it is then (the check before sending, DSC-4), so
-- no text members typed is stored twice. attempts counts every send (at most 5); last_error is a DSC-2 reason code,
-- or 'restored' for a row a restore stopped.
CREATE TABLE discord_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  webhook TEXT NOT NULL CHECK (webhook IN ('announce', 'staff')),
  event TEXT NOT NULL CHECK (event IN ('published', 'submitted', 'revision', 'deletion_request')),
  article_id TEXT NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TEXT NOT NULL,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((webhook = 'announce') = (event = 'published'))
) STRICT;
-- Each article is announced at most once.
CREATE UNIQUE INDEX discord_outbox_announce ON discord_outbox (article_id) WHERE webhook = 'announce';
CREATE INDEX discord_outbox_due ON discord_outbox (status, next_attempt_at);
CREATE INDEX discord_outbox_article ON discord_outbox (article_id);
