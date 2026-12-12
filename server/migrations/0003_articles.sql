-- Articles and reading (#7, docs/PLAN.md §5, §6, §9): the articles, their history, their full-text index, the
-- categories and the civilizations. Cover images, revisions and deletion requests arrive with their own migrations
-- (#8, #9). Optional text is '' rather than NULL; release dates are YYYY-MM-DD; times are ISO 8601 UTC (DATA-7).

-- Categories (plan §5.3): Chief Editors rename, reorder, add and retire them. A retired category (active = 0) stays
-- on its articles but is not offered for new ones. name_key is the name NFC-normalized and lowercased in JavaScript
-- (nameKey() in src/lib/validation.ts), because SQLite's NOCASE folds ASCII only.
CREATE TABLE categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  name_key TEXT NOT NULL UNIQUE,
  position INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX categories_position ON categories (position, id);

-- Civilizations (plan §5.3): the article form offers the selected ones. The sync (#11) adds entries from the AGT
-- civilization directory and marks the ones that left it (listed = 0); it never changes what is offered.
CREATE TABLE civilizations (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  name_key TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL CHECK (source IN ('seed', 'sync', 'manual')),
  selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
  listed INTEGER NOT NULL DEFAULT 1 CHECK (listed IN (0, 1)),
  is_new INTEGER NOT NULL DEFAULT 0 CHECK (is_new IN (0, 1)),
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- Articles (plan §4, §5.1). security_level is set at approval (suggested_level is the writer's), so it is NULL only
-- before then. Readers at level N see published, undeleted articles whose security_level is at most N; visitors read
-- level 0 (plan §3). author_id becomes NULL when the member is deleted; author_name keeps the byline as text (MEM-7).
CREATE TABLE articles (
  id TEXT PRIMARY KEY NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'submitted', 'changes_requested', 'rejected', 'scheduled', 'published', 'unpublished')),
  author_id TEXT REFERENCES members (id) ON DELETE SET NULL,
  author_name TEXT NOT NULL CHECK (length(author_name) BETWEEN 1 AND 42),
  title TEXT NOT NULL CHECK (length(title) <= 150),
  summary TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 300),
  body TEXT NOT NULL,
  release_date TEXT NOT NULL CHECK (release_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  location TEXT NOT NULL DEFAULT '' CHECK (length(location) <= 200),
  category_id TEXT NOT NULL REFERENCES categories (id),
  civilization_id TEXT REFERENCES civilizations (id),
  suggested_level INTEGER NOT NULL CHECK (suggested_level BETWEEN 0 AND 5),
  security_level INTEGER CHECK (security_level IS NULL OR security_level BETWEEN 0 AND 5),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  announce INTEGER NOT NULL DEFAULT 0 CHECK (announce IN (0, 1)),
  submitted_at TEXT,
  published_at TEXT,
  last_edited_at TEXT,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (status NOT IN ('scheduled', 'published', 'unpublished') OR security_level IS NOT NULL),
  -- Only a published level-0 article is pinned (plan §5.1).
  CHECK (pinned = 0 OR (status = 'published' AND security_level = 0 AND deleted_at IS NULL))
) STRICT;
-- At most one pinned article.
CREATE UNIQUE INDEX articles_pinned ON articles (pinned) WHERE pinned = 1;
-- The front page and older articles: published, newest release date first, the ID as the unique tie-breaker (API-8).
CREATE INDEX articles_reading ON articles (status, release_date DESC, id DESC);
CREATE INDEX articles_author ON articles (author_id);

-- Every step of an article's life (plan §4): who did what, with an optional note and details such as old and new
-- level. Append-only; it goes with its article.
CREATE TABLE article_events (
  id TEXT PRIMARY KEY NOT NULL,
  article_id TEXT NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('member', 'admin', 'system')),
  actor_id TEXT,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX article_events_article ON article_events (article_id, created_at, id);

-- Full-text search (#10) over each article, kept in step by the repository's writes.
CREATE VIRTUAL TABLE articles_fts USING fts5 (article_id UNINDEXED, title, summary, body, location);

-- The categories a new installation starts with (plan §5.3).
INSERT INTO categories (id, name, name_key, position, active, version, created_at, updated_at) VALUES
  ('36adbdfe-fab0-48ad-9a75-1fdcfb8f72fb', 'Announcements', 'announcements', 1, 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('7e666dbe-3974-4d10-a10d-cdfc7f3c99c0', 'Events', 'events', 2, 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('38e635de-4d58-4f79-bc5f-9ef346943e2a', 'Community News', 'community news', 3, 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('8e2f9b3c-e283-4ef7-ac36-a7cd5939b606', 'Game News', 'game news', 4, 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- The 44 current AGT affiliates, selected (docs/civilizations-seed.csv, as supplied by the maintainer; generated from
-- it, and server/test/articles-schema.test.ts checks that they match).
INSERT INTO civilizations (id, name, name_key, source, selected, listed, is_new, last_seen_at, created_at, updated_at) VALUES
  ('3221681c-5490-4124-be45-b3cfe4ee9395', 'AAAM Expeditionary', 'aaam expeditionary', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('02600eaf-69b4-4c68-aeaf-044db38e1f88', 'AGT Bureau of Multi-Tool Registration', 'agt bureau of multi-tool registration', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('b7140ef6-c3a6-4729-bc5f-ee219e5d80af', 'AGT Bureau of Starship Registration', 'agt bureau of starship registration', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('75ef970f-66bc-4b24-84cd-9553be3ba43e', 'AGT Bureau of Zoological Research', 'agt bureau of zoological research', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('c5354181-f655-4289-9104-e4766916afdd', 'AGT Defence Force', 'agt defence force', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('841ca045-7fc1-4579-8321-9e39df5b8722', 'AGT Department of Phantom Initiatives', 'agt department of phantom initiatives', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('6c45cc70-95e0-4eb7-b476-15387afdbdff', 'Alliance of Galactic Travellers', 'alliance of galactic travellers', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('46244ffe-211e-4c0f-b01f-751ae25fca7b', 'Animal Cracker Projects', 'animal cracker projects', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('c899b6fa-d075-4019-9b81-b3ac73993d35', 'Atlas Travel Agency', 'atlas travel agency', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('31849a3f-40e6-4758-9c4d-26fae39ab85d', 'Budullangr Travellers Foundation', 'budullangr travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('eea7b989-ad59-421d-af73-d00ecd656d94', 'Calypso Travellers Foundation', 'calypso travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('0cfeeade-9860-4274-bdda-419fda65ff18', 'CELAB Galactic Industries', 'celab galactic industries', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('9b22fe1f-6dad-4ee6-b7a2-58e266f1de4b', 'Doctinawyra Travellers Foundation', 'doctinawyra travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('2d517cf4-6fb4-4231-86ad-19575a3107d2', 'Eissentam Travellers Foundation', 'eissentam travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('dbbbaef6-d685-416e-9f7f-a13d648ffcc9', 'Exosuit Storage Solutions', 'exosuit storage solutions', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('f23c0eb5-720b-4dc0-8aed-b59e2d6ce50d', 'Ferrite Construction Supply', 'ferrite construction supply', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('03064401-89da-4223-8778-4ef02ee6f418', 'Galactic Space Parking Authority', 'galactic space parking authority', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('79c3e6c1-5a41-44bf-bd40-c8de3ba2401b', 'Gravemind Expeditionary Force', 'gravemind expeditionary force', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('68399811-a549-42e6-af3e-1074bafab84e', 'Hyades Manufacturing Corporation', 'hyades manufacturing corporation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('6261fcf7-47ed-4076-bb8e-c127c9fabfa2', 'Hyades Travellers Foundation', 'hyades travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('6bce42fb-26cb-461a-abd1-b5cd95e10bff', 'Ickjamatew Travellers Foundation', 'ickjamatew travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('d12141d4-a33d-48ee-9f63-0f929930b047', 'Intergalactic Travellers Foundation', 'intergalactic travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('64721797-b34e-4e19-bc10-d12cb1b2911f', 'InterGalactic Voyage Corridor', 'intergalactic voyage corridor', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('b58b0005-7bcb-4536-be0c-c4a3b2c62551', 'Isdoraijung Travellers Foundation', 'isdoraijung travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('abd1895c-d59c-40e1-bafe-264556ebf2b7', 'IVc Project', 'ivc project', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('3e4534f0-aebd-4e78-bd90-e3427cadd501', 'Kikolgallr Travellers Foundation', 'kikolgallr travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('ac564c51-1e9f-4721-95df-091f4c43d429', 'Mama Geks Galactic Treats', 'mama geks galactic treats', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('b3a2cf71-b191-4b1f-b007-a598c6519e40', 'Multi-Tool Masters', 'multi-tool masters', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('b3c431ea-785e-44fe-916d-0a8836bb8548', 'Nanite Financial Services', 'nanite financial services', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('46aeb97c-03c0-4f90-9a98-8bb3498d2f01', 'Portal Insurance', 'portal insurance', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('33c58de6-8473-44aa-a183-13e4683eeb53', 'Project Quartzite', 'project quartzite', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('079a275c-249f-428b-9170-f4b95cdd2d60', 'Rewmanawa Travellers Foundation', 'rewmanawa travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('738d185f-44b8-491b-a3c0-9b859abf7a5d', 'Riven Minerals and Exploration', 'riven minerals and exploration', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('69a2c73f-cb47-4118-a277-e328977cc8ec', 'Rycempler Travellers Foundation', 'rycempler travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('19b0ac3e-5920-4138-a3b3-a38775f56f38', 'Sentinel Damage Repair Services', 'sentinel damage repair services', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('49ae0d41-a7e7-49aa-a5a5-7df28b118cf8', 'Signal Finder Ltd', 'signal finder ltd', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('915923e4-e8e7-4e5e-8f71-85d8fb294862', 'The Last Cafe Before Galaxy End', 'the last cafe before galaxy end', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('54f43302-9d16-4930-9c0e-fb17fa583d05', 'The Void Mothers Church', 'the void mothers church', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('d1d65895-0786-4ed3-bf72-623a88f2ef3a', 'United Federation of Travellers', 'united federation of travellers', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('acc0eead-e93c-4a2a-80df-de461fb6fbe9', 'United Star Navy', 'united star navy', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('18f189c0-43fa-4676-83d1-3850d81d1569', 'Warp Fuel Unlimited', 'warp fuel unlimited', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('f92ed28b-99b0-442e-b33c-40d3a789a0c1', 'Zalienkosm Travellers Foundation', 'zalienkosm travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('096a46af-5cd1-4f55-a4b5-25b2606ae8ab', 'Zavainlani Travellers Foundation', 'zavainlani travellers foundation', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('4665016d-1cbf-46d7-add8-8bd5765de46d', 'Zorgo Used Starship SuperStore', 'zorgo used starship superstore', 'seed', 1, 1, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
