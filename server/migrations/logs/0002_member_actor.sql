-- Audit entries of signed-in members (actor_type 'member', AGT web app spec 7.0.0 LOG-10, MEM-10). SQLite cannot
-- change a CHECK constraint, so the table is rebuilt with every entry and its seq kept.
CREATE TABLE audit_log_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('admin', 'member', 'anonymous')),
  actor TEXT,
  ip_hash TEXT,
  client TEXT NOT NULL CHECK (client IN ('web', 'api')),
  action TEXT NOT NULL,
  method TEXT NOT NULL,
  route TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'denied', 'rate_limited', 'failure')),
  status_code INTEGER NOT NULL,
  request_id TEXT,
  details TEXT NOT NULL DEFAULT '{}'
);
INSERT INTO audit_log_new SELECT * FROM audit_log;
DROP TABLE audit_log;
ALTER TABLE audit_log_new RENAME TO audit_log;

CREATE INDEX audit_log_at ON audit_log (at);
CREATE INDEX audit_log_actor_type ON audit_log (actor_type);
CREATE INDEX audit_log_action ON audit_log (action);
CREATE INDEX audit_log_outcome ON audit_log (outcome);
CREATE INDEX audit_log_target ON audit_log (target_type, target_id);
CREATE INDEX audit_log_target_id ON audit_log (target_id);
CREATE INDEX audit_log_request_id ON audit_log (request_id);
CREATE INDEX audit_log_coalesce ON audit_log (action, outcome, status_code, ip_hash, last_at);
