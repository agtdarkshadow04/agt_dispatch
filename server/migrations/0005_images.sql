-- Images (#9, docs/PLAN.md §5.2, spec §7.4, DATA-9, SEC-9): uploaded files, what uses them, and the articles' cover
-- images. A file is stored as uploads/<id>.<extension> under the data directory, never in the database; the row keeps
-- its detected type, size, SHA-256 and dimensions (UPL-1).

-- uploader_type is 'member' for members' uploads (uploaded_by is their ID, NULL once they are deleted: that pair is a
-- deleted member) and 'admin' for the Admin's. unused_since is NULL while anything uses the upload (UPL-2), otherwise
-- when it last became unused; the hourly job deletes it 24 hours later (UPL-3).
CREATE TABLE uploads (
  id TEXT PRIMARY KEY NOT NULL,
  uploader_type TEXT NOT NULL CHECK (uploader_type IN ('admin', 'member', 'anonymous')),
  uploaded_by TEXT REFERENCES members (id) ON DELETE SET NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  extension TEXT NOT NULL CHECK (extension IN ('png', 'jpg', 'webp', 'gif')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  unused_since TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (uploader_type = 'member' OR uploaded_by IS NULL)
) STRICT;
CREATE INDEX uploads_created ON uploads (created_at, id);
CREATE INDEX uploads_unused ON uploads (unused_since) WHERE unused_since IS NOT NULL;
CREATE INDEX uploads_uploader ON uploads (uploaded_by, created_at, id);

-- What uses an upload (UPL-2): an article (its body's image URLs and its cover image, in any status, deleted ones
-- included until they are removed for good) or a proposed edit while it is open (its body). article_id is the article
-- either way. The repository keeps these rows in step with every write of the content, in its transaction.
CREATE TABLE upload_uses (
  upload_id TEXT NOT NULL REFERENCES uploads (id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('article', 'revision')),
  target_id TEXT NOT NULL,
  article_id TEXT NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (upload_id, target_type, target_id)
) STRICT;
CREATE INDEX upload_uses_target ON upload_uses (target_type, target_id);
CREATE INDEX upload_uses_article ON upload_uses (article_id);

-- An article's cover image (plan §5.1): an upload or an https: URL, never both, with its text alternative (A11Y-3).
-- Deleting the upload empties cover_upload_id in the same write (UPL-4).
ALTER TABLE articles ADD COLUMN cover_upload_id TEXT REFERENCES uploads (id);
ALTER TABLE articles ADD COLUMN cover_url TEXT NOT NULL DEFAULT '' CHECK (length(cover_url) <= 2000);
ALTER TABLE articles ADD COLUMN cover_alt TEXT NOT NULL DEFAULT '' CHECK (length(cover_alt) <= 300);
CREATE INDEX articles_cover ON articles (cover_upload_id) WHERE cover_upload_id IS NOT NULL;
