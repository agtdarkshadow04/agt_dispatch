-- Writing and review (#8, docs/PLAN.md §4, §9): Reporters' proposed edits of their published articles, deletion
-- requests, and the indexes the review queue, the authors' lists and the Deleted list read.

-- A Reporter's edit of their own published article (plan §4): the published text stays live until an Editor accepts
-- it. content is the edited fields as JSON (title, summary, body, location). At most one open revision per article;
-- base_version is the article's version it was written against, version the revision's own (409 when stale).
CREATE TABLE article_revisions (
  id TEXT PRIMARY KEY NOT NULL,
  article_id TEXT NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  author_id TEXT REFERENCES members (id) ON DELETE SET NULL,
  author_name TEXT NOT NULL CHECK (length(author_name) BETWEEN 1 AND 42),
  content TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('submitted', 'changes_requested', 'accepted', 'rejected', 'withdrawn')),
  base_version INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX article_revisions_open ON article_revisions (article_id) WHERE status IN ('submitted', 'changes_requested');

-- An author's request to delete their own approved article (plan §4), decided by a Chief Editor or the Admin. One
-- open request per article; decided ones stay, so the author sees the outcome. Names are kept as text.
CREATE TABLE deletion_requests (
  id TEXT PRIMARY KEY NOT NULL,
  article_id TEXT NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  requested_by TEXT REFERENCES members (id) ON DELETE SET NULL,
  requested_by_name TEXT NOT NULL CHECK (length(requested_by_name) BETWEEN 1 AND 42),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 2000),
  status TEXT NOT NULL CHECK (status IN ('open', 'accepted', 'declined')),
  decided_by_name TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX deletion_requests_open ON deletion_requests (article_id) WHERE status = 'open';
CREATE INDEX deletion_requests_article ON deletion_requests (article_id, created_at);

-- The review queue (oldest first), the Deleted list and the jobs that publish scheduled articles and purge deleted ones.
CREATE INDEX articles_queue ON articles (status, submitted_at, id);
CREATE INDEX articles_deleted ON articles (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX articles_scheduled ON articles (release_date) WHERE status = 'scheduled';
