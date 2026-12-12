/** All SQL of the main database (SRV-4), parameterized. Every function that writes calls `assertDataWrite()` (BAK-8). */
import { randomUUID } from 'node:crypto';
import type { AdminMember, AuthSource, MemberRole, MemberSession, SecurityLevel } from '../src/lib/api';
import { articleSummary } from '../src/lib/articles';
import type { Article, ArticleListItem, ArticleStatus, Category, ManagedCategory } from '../src/lib/articles';
import { nameKey } from '../src/lib/validation';
import type { Db } from './db';
import { assertDataWrite } from './dataWrite';

const now = () => new Date().toISOString();

// ---------------------------------------------------------------- settings

export function getSettingRows(db: Db): Map<string, unknown> {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const settings = new Map<string, unknown>();
  for (const row of rows) {
    try {
      settings.set(row.key, JSON.parse(row.value));
    } catch {
      // Ignore corrupt values; the default applies.
    }
  }
  return settings;
}

export function setSetting(db: Db, key: string, value: unknown): void {
  assertDataWrite('setSetting()');
  const timestamp = now();
  db.prepare(`INSERT INTO settings (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(key, JSON.stringify(value), timestamp, timestamp);
}

export function deleteSetting(db: Db, key: string): void {
  assertDataWrite('deleteSetting()');
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

// ---------------------------------------------------------------- admin & sessions

export interface AdminRow { username: string; password_hash: string }

export function getAdmin(db: Db): AdminRow | null {
  return (db.prepare('SELECT username, password_hash FROM admin WHERE id = 1').get() as AdminRow | undefined) ?? null;
}

/** Creates the single admin account. Returns false if one already exists. */
export function createAdmin(db: Db, username: string, passwordHash: string): boolean {
  assertDataWrite('createAdmin()');
  const timestamp = now();
  return db.prepare(`INSERT OR IGNORE INTO admin (id, username, password_hash, created_at, updated_at)
    VALUES (1, ?, ?, ?, ?)`).run(username, passwordHash, timestamp, timestamp).changes > 0;
}

export function updateAdminPassword(db: Db, passwordHash: string): void {
  assertDataWrite('updateAdminPassword()');
  db.prepare('UPDATE admin SET password_hash = ?, updated_at = ? WHERE id = 1').run(passwordHash, now());
}

export function createSession(db: Db, tokenHash: string, ttlHours: number): string {
  const created = new Date();
  const expires = new Date(created.getTime() + ttlHours * 3600_000).toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(created.toISOString());
  db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)')
    .run(tokenHash, created.toISOString(), expires);
  return expires;
}

/** The expiry of a valid session, or null. */
export function sessionExpiry(db: Db, tokenHash: string): string | null {
  const row = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?').get(tokenHash, now()) as
    { expires_at: string } | undefined;
  return row?.expires_at ?? null;
}

export function sessionValid(db: Db, tokenHash: string): boolean {
  return db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?').get(tokenHash, now()) !== undefined;
}

export function deleteSession(db: Db, tokenHash: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function deleteAllSessions(db: Db): void {
  db.prepare('DELETE FROM sessions').run();
}

// ---------------------------------------------------------------- secrets

/** Stores a generated secret unless one with this name exists. Called at startup and after a restore only (SEC-8). */
export function createSecretIfMissing(db: Db, name: string, create: () => string): boolean {
  assertDataWrite('createSecretIfMissing()');
  if (getSecret(db, name) !== null) return false;
  const timestamp = now();
  return db.prepare('INSERT OR IGNORE INTO app_secrets (name, value, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(name, create(), timestamp, timestamp).changes > 0;
}

export function getSecret(db: Db, name: string): string | null {
  return (db.prepare('SELECT value FROM app_secrets WHERE name = ?').get(name) as { value: string } | undefined)?.value ?? null;
}

/** Rows per content table, for the restore report. Articles join with step 5 (#7). */
export function contentCounts(db: Db): Record<string, number> {
  const count = (table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { members: count('members'), articles: count('articles') };
}

// ---------------------------------------------------------------- members (#6, spec §9.4, §9.5)
// Writing a member is a data write (BAK-8); session rows are not, so the session functions do not call
// assertDataWrite(). Callers validate and normalize input first.

interface MemberRow {
  id: string;
  auth_source: AuthSource;
  username: string | null;
  display_name: string;
  password_hash: string | null;
  role: MemberRole;
  security_level: number;
  is_active: number;
  iam_traveller_id: string | null;
  iam_traveller_name: string | null;
  iam_permission: string | null;
  created_at: string;
  updated_at: string;
}

function toMember(row: MemberRow): AdminMember {
  return {
    id: row.id,
    // MEM-6: an AGT member's username is their Traveller Name.
    username: row.auth_source === 'agt_iam' ? row.iam_traveller_name ?? row.display_name : row.username ?? '',
    displayName: row.display_name,
    role: row.role,
    securityLevel: row.security_level as SecurityLevel,
    authSource: row.auth_source,
    isActive: row.is_active === 1,
    agtTravellerId: row.iam_traveller_id,
    iamPermission: row.iam_permission,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** What `GET /api/member/session` returns (MEM-6). */
export function toMemberSession(member: AdminMember): MemberSession {
  const { id, username, displayName, role, securityLevel, authSource } = member;
  return { id, username, displayName, role, securityLevel, authSource };
}

export function getMember(db: Db, id: string): AdminMember | null {
  const row = db.prepare('SELECT * FROM members WHERE id = ?').get(id) as MemberRow | undefined;
  return row ? toMember(row) : null;
}

export function memberUsernameTaken(db: Db, username: string): boolean {
  return db.prepare('SELECT 1 FROM members WHERE username = ?').get(username) !== undefined;
}

/** Whether another member (any but `exceptId`) has this display name, ignoring case (NFC + lowercase, plan §3). */
export function memberNameTaken(db: Db, displayName: string, exceptId?: string): boolean {
  return db.prepare('SELECT 1 FROM members WHERE name_key = ? AND id <> ?').get(nameKey(displayName), exceptId ?? '') !== undefined;
}

/** A local member's account and password hash, by username (stored lowercase) or ID, active or not. */
export function localMemberCredentials(db: Db, by: { username: string } | { id: string }): { member: AdminMember; passwordHash: string } | null {
  const row = ('username' in by
    ? db.prepare("SELECT * FROM members WHERE username = ? AND auth_source = 'local'").get(by.username)
    : db.prepare("SELECT * FROM members WHERE id = ? AND auth_source = 'local'").get(by.id)) as MemberRow | undefined;
  return row ? { member: toMember(row), passwordHash: row.password_hash! } : null;
}

export interface MemberPagePosition { createdAt: string; id: string }

/** One page of members, newest first, the ID breaking ties (API-8). `search` matches usernames and names. */
export function listMembers(db: Db, options: { limit: number; after: MemberPagePosition | null; search: string }):
  { members: AdminMember[]; more: boolean } {
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  if (options.after) {
    conditions.push('(created_at < ? OR (created_at = ? AND id < ?))');
    values.push(options.after.createdAt, options.after.createdAt, options.after.id);
  }
  if (options.search) {
    const pattern = `%${options.search.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    conditions.push("(username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' OR iam_traveller_name LIKE ? ESCAPE '\\')");
    values.push(pattern, pattern, pattern);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT * FROM members ${where} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...values, options.limit + 1) as MemberRow[];
  return { members: rows.slice(0, options.limit).map(toMember), more: rows.length > options.limit };
}

export interface LocalMemberInput {
  id: string;
  username: string;
  displayName: string;
  role: MemberRole;
  securityLevel: SecurityLevel;
  passwordHash: string;
}

export function insertLocalMember(db: Db, input: LocalMemberInput): AdminMember {
  assertDataWrite('insertLocalMember()');
  const at = now();
  db.prepare(`INSERT INTO members (id, auth_source, username, display_name, name_key, password_hash, role, security_level, is_active,
    created_at, updated_at) VALUES (?, 'local', ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
    .run(input.id, input.username, input.displayName, nameKey(input.displayName), input.passwordHash, input.role, input.securityLevel, at, at);
  return getMember(db, input.id)!;
}

/** The Admin-editable fields of a member (MEM-7). For an AGT member only `isActive` changes (IAM-8). */
export function updateMember(db: Db, id: string, input: { displayName: string; role: MemberRole; securityLevel: SecurityLevel; isActive: boolean }): AdminMember {
  assertDataWrite('updateMember()');
  db.prepare('UPDATE members SET display_name = ?, name_key = ?, role = ?, security_level = ?, is_active = ?, updated_at = ? WHERE id = ?')
    .run(input.displayName, nameKey(input.displayName), input.role, input.securityLevel, input.isActive ? 1 : 0, now(), id);
  return getMember(db, id)!;
}

export function updateMemberPassword(db: Db, id: string, passwordHash: string): void {
  assertDataWrite('updateMemberPassword()');
  db.prepare('UPDATE members SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, now(), id);
}

/** Deletes a member; their sessions go with them (`ON DELETE CASCADE`). */
export function deleteMember(db: Db, id: string): void {
  assertDataWrite('deleteMember()');
  db.prepare('DELETE FROM members WHERE id = ?').run(id);
}

/** An AGT member by traveller ID, active or not (IAM-7). */
export function iamMember(db: Db, travellerId: string): AdminMember | null {
  const row = db.prepare("SELECT * FROM members WHERE iam_traveller_id = ? AND auth_source = 'agt_iam'").get(travellerId) as MemberRow | undefined;
  return row ? toMember(row) : null;
}

export interface IamMemberInput { travellerId: string; travellerName: string; permission: string; role: MemberRole; securityLevel: SecurityLevel }

/** Creates an AGT member at their first sign-in, or refreshes their name, tier, role and level (IAM-7). */
export function upsertIamMember(db: Db, id: string, input: IamMemberInput, existing: boolean): AdminMember {
  assertDataWrite('upsertIamMember()');
  const at = now();
  const key = nameKey(input.travellerName);
  if (existing) {
    db.prepare(`UPDATE members SET display_name = ?, name_key = ?, role = ?, security_level = ?, iam_traveller_name = ?, iam_permission = ?,
      iam_synced_at = ?, updated_at = ? WHERE id = ?`)
      .run(input.travellerName, key, input.role, input.securityLevel, input.travellerName, input.permission, at, at, id);
  } else {
    db.prepare(`INSERT INTO members (id, auth_source, username, display_name, name_key, password_hash, role, security_level, is_active,
      iam_traveller_id, iam_traveller_name, iam_permission, iam_synced_at, created_at, updated_at)
      VALUES (?, 'agt_iam', NULL, ?, ?, NULL, ?, ?, 1, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.travellerName, key, input.role, input.securityLevel, input.travellerId, input.travellerName, input.permission, at, at, at);
  }
  return getMember(db, id)!;
}

/** Stores a member session (MEM-4, MEM-11) and purges the expired ones. */
export function insertMemberSession(db: Db, tokenHash: string, memberId: string, expiresAt: Date, remembered: boolean): void {
  const at = now();
  db.prepare('DELETE FROM member_sessions WHERE expires_at <= ?').run(at);
  db.prepare('INSERT INTO member_sessions (token_hash, member_id, remembered, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(tokenHash, memberId, remembered ? 1 : 0, expiresAt.toISOString(), at);
}

/** The active member of an unexpired session with the session's expiry, or null (MEM-4). */
export function memberForSession(db: Db, tokenHash: string): { member: AdminMember; remembered: boolean; expiresAt: string } | null {
  const row = db.prepare(`SELECT members.*, member_sessions.remembered AS session_remembered, member_sessions.expires_at AS session_expires_at
    FROM member_sessions JOIN members ON members.id = member_sessions.member_id
    WHERE member_sessions.token_hash = ? AND member_sessions.expires_at > ? AND members.is_active = 1`).get(tokenHash, now()) as
    (MemberRow & { session_remembered: number; session_expires_at: string }) | undefined;
  return row ? { member: toMember(row), remembered: row.session_remembered === 1, expiresAt: row.session_expires_at } : null;
}

/** MEM-11: moves a remembered session's expiry (renewal). */
export function setMemberSessionExpiry(db: Db, tokenHash: string, expiresAt: Date): void {
  db.prepare('UPDATE member_sessions SET expires_at = ? WHERE token_hash = ?').run(expiresAt.toISOString(), tokenHash);
}

export function deleteMemberSession(db: Db, tokenHash: string): void {
  db.prepare('DELETE FROM member_sessions WHERE token_hash = ?').run(tokenHash);
}

/** AUTH-4: ends every session of a member, or every one but `except`. Returns how many ended. */
export function deleteMemberSessions(db: Db, memberId: string, except?: string): number {
  if (except) return db.prepare('DELETE FROM member_sessions WHERE member_id = ? AND token_hash <> ?').run(memberId, except).changes;
  return db.prepare('DELETE FROM member_sessions WHERE member_id = ?').run(memberId).changes;
}

/** IAM-8: turning AGT sign-in off ends every AGT member's sessions. */
export function deleteIamMemberSessions(db: Db): void {
  db.prepare("DELETE FROM member_sessions WHERE member_id IN (SELECT id FROM members WHERE auth_source = 'agt_iam')").run();
}

/**
 * MEM-11, turning Remember me off: every remembered local session ends at most `ttlHours` from now and is no longer
 * remembered; every remembered AGT session is deleted.
 */
export function endRememberedSessions(db: Db, ttlHours: number): void {
  const cap = new Date(Date.now() + ttlHours * 3_600_000).toISOString();
  db.prepare(`DELETE FROM member_sessions WHERE remembered = 1
    AND member_id IN (SELECT id FROM members WHERE auth_source = 'agt_iam')`).run();
  db.prepare(`UPDATE member_sessions SET remembered = 0, expires_at = min(expires_at, ?) WHERE remembered = 1`).run(cap);
}

/** MEM-11, lowering `session.rememberMeDays`: every remembered session ends at most `days` from now. */
export function capRememberedSessions(db: Db, days: number): void {
  const cap = new Date(Date.now() + days * 86_400_000).toISOString();
  db.prepare('UPDATE member_sessions SET expires_at = min(expires_at, ?) WHERE remembered = 1').run(cap);
}

// ---------------------------------------------------------------- categories (#7, plan §5.3)

interface CategoryRow { id: string; name: string; position: number; active: number; version: number; articles?: number }

const toCategory = (row: CategoryRow): Category => ({ id: row.id, name: row.name, position: row.position, active: row.active === 1 });

/** Categories in their order; with `activeOnly`, only those offered for new articles. */
export function listCategories(db: Db, activeOnly = false): Category[] {
  const rows = db.prepare(`SELECT id, name, position, active, version FROM categories
    ${activeOnly ? 'WHERE active = 1' : ''} ORDER BY position, id`).all() as CategoryRow[];
  return rows.map(toCategory);
}

/** Every category with its version and how many articles (any status) use it, for Chief Editors. */
export function listManagedCategories(db: Db): ManagedCategory[] {
  const rows = db.prepare(`SELECT c.id, c.name, c.position, c.active, c.version,
      (SELECT count(*) FROM articles a WHERE a.category_id = c.id) AS articles
    FROM categories c ORDER BY c.position, c.id`).all() as CategoryRow[];
  return rows.map((row) => ({ ...toCategory(row), version: row.version, articles: row.articles ?? 0 }));
}

export function getManagedCategory(db: Db, id: string): ManagedCategory | null {
  return listManagedCategories(db).find((category) => category.id === id) ?? null;
}

/** Whether another category has this name, ignoring case (NFC + lowercase). */
export function categoryNameTaken(db: Db, name: string, exceptId?: string): boolean {
  return db.prepare('SELECT 1 FROM categories WHERE name_key = ? AND id IS NOT ?').get(nameKey(name), exceptId ?? null) !== undefined;
}

/** Adds an active category at the end of the order. */
export function insertCategory(db: Db, name: string): string {
  assertDataWrite('insertCategory()');
  const id = randomUUID();
  const timestamp = now();
  const { last } = db.prepare('SELECT coalesce(max(position), 0) AS last FROM categories').get() as { last: number };
  db.prepare(`INSERT INTO categories (id, name, name_key, position, active, version, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 1, ?, ?)`).run(id, name, nameKey(name), last + 1, timestamp, timestamp);
  return id;
}

/** Renames, retires or restores a category at `version`. False when the version is stale or the category gone. */
export function updateCategory(db: Db, id: string, version: number, change: { name: string; active: boolean }): boolean {
  assertDataWrite('updateCategory()');
  return db.prepare(`UPDATE categories SET name = ?, name_key = ?, active = ?, version = version + 1, updated_at = ?
    WHERE id = ? AND version = ?`).run(change.name, nameKey(change.name), change.active ? 1 : 0, now(), id, version).changes > 0;
}

/** Puts the categories in the given order (every category ID, once); each moved category's version goes up. */
export function reorderCategories(db: Db, ids: string[]): void {
  assertDataWrite('reorderCategories()');
  const timestamp = now();
  const update = db.prepare(`UPDATE categories SET position = ?, version = version + 1, updated_at = ?
    WHERE id = ? AND position IS NOT ?`);
  // All or nothing: the data-write lock is not a transaction.
  db.transaction(() => ids.forEach((id, index) => update.run(index + 1, timestamp, id, index + 1)))();
}

// ---------------------------------------------------------------- articles (#7, plan §4–§6, §9)
// An article is readable by a reader at level N when it is published, not deleted, and its security_level is at most
// N; visitors read level 0 (plan §3). Everything above is invisible: lists leave it out and reads answer 404.

interface ArticleRow {
  id: string;
  status: ArticleStatus;
  author_id: string | null;
  author_name: string;
  title: string;
  summary: string;
  body: string;
  release_date: string;
  location: string;
  category_id: string;
  category_name: string;
  civilization_id: string | null;
  civilization_name: string | null;
  security_level: number;
  pinned: number;
  published_at: string;
  last_edited_at: string | null;
}

const ARTICLE_SELECT = `SELECT a.id, a.status, a.author_id, a.author_name, a.title, a.summary, a.body, a.release_date,
    a.location, a.category_id, c.name AS category_name, a.civilization_id, v.name AS civilization_name, a.security_level,
    a.pinned, a.published_at, a.last_edited_at
  FROM articles a JOIN categories c ON c.id = a.category_id LEFT JOIN civilizations v ON v.id = a.civilization_id`;

/** The readable condition, with the reader's level as `@level`. */
const READABLE = "a.status = 'published' AND a.deleted_at IS NULL AND a.security_level <= @level";

function toListItem(row: ArticleRow): ArticleListItem {
  return {
    id: row.id,
    title: row.title,
    summary: articleSummary(row.summary, row.body),
    releaseDate: row.release_date,
    location: row.location,
    category: { id: row.category_id, name: row.category_name },
    civilization: row.civilization_id && row.civilization_name ? { id: row.civilization_id, name: row.civilization_name } : null,
    author: { id: row.author_id, name: row.author_name },
    securityLevel: row.security_level as SecurityLevel,
    pinned: row.pinned === 1,
    lastEditedAt: row.last_edited_at,
  };
}

/** The most front-page rows one response carries; `news.frontPageDays` is at most 365 days of a few articles a day. */
export const FRONT_PAGE_LIMIT = 500;

/**
 * Where a list of articles stopped: the last article's release date and ID (API-8). Paging continues with the
 * articles after it in the order release date, then ID, both descending. An empty `id` stands for the start of
 * `releaseDate`: everything released before that day.
 */
export interface ArticlePosition { releaseDate: string; id: string }

/**
 * The front page for a reader at `level` (plan §6): the pinned article, then the readable articles released on or
 * after `since`, newest release date first (the pinned one is not repeated), and where Older articles continues:
 * after the last row when the window holds more than `limit` articles, so none of them is lost, else at the start of
 * `since`; null when there is nothing older.
 */
export function frontPageArticles(db: Db, level: number, since: string, limit = FRONT_PAGE_LIMIT):
  { pinned: ArticleListItem | null; articles: ArticleListItem[]; older: ArticlePosition | null } {
  const pinned = db.prepare(`${ARTICLE_SELECT} WHERE ${READABLE} AND a.pinned = 1`).get({ level }) as ArticleRow | undefined;
  const rows = db.prepare(`${ARTICLE_SELECT} WHERE ${READABLE} AND a.pinned = 0 AND a.release_date >= @since
    ORDER BY a.release_date DESC, a.id DESC LIMIT @take`).all({ level, since, take: limit + 1 }) as ArticleRow[];
  const articles = rows.slice(0, limit).map(toListItem);
  const last = articles.at(-1);
  let older: ArticlePosition | null = null;
  if (rows.length > limit && last) older = { releaseDate: last.releaseDate, id: last.id };
  else if (db.prepare(`SELECT 1 FROM articles a WHERE ${READABLE} AND a.pinned = 0 AND a.release_date < @since LIMIT 1`).get({ level, since })) {
    older = { releaseDate: since, id: '' };
  }
  return { pinned: pinned ? toListItem(pinned) : null, articles, older };
}

/** A page of the readable articles after `after`, newest first (API-8); the pinned one is on top of the front page instead. */
export function olderArticles(db: Db, options: { level: number; after: ArticlePosition; limit: number }): { items: ArticleListItem[]; next: ArticlePosition | null } {
  const { level, after, limit } = options;
  const rows = db.prepare(`${ARTICLE_SELECT} WHERE ${READABLE} AND a.pinned = 0
      AND (a.release_date < @afterDate OR (a.release_date = @afterDate AND a.id < @afterId))
    ORDER BY a.release_date DESC, a.id DESC LIMIT @take`)
    .all({ level, take: limit + 1, afterDate: after.releaseDate, afterId: after.id }) as ArticleRow[];
  const items = rows.slice(0, limit).map(toListItem);
  const last = items.at(-1);
  return { items, next: rows.length > limit && last ? { releaseDate: last.releaseDate, id: last.id } : null };
}

/** One readable article with its body, or null when it does not exist or the reader may not see it (404). */
export function readableArticle(db: Db, id: string, level: number): Article | null {
  const row = db.prepare(`${ARTICLE_SELECT} WHERE ${READABLE} AND a.id = @id`).get({ level, id }) as ArticleRow | undefined;
  return row ? { ...toListItem(row), body: row.body, publishedAt: row.published_at } : null;
}

/** An article as the repository stores it; used by the workflow (#8) and by tests. */
export interface NewArticle {
  status: ArticleStatus;
  authorId: string | null;
  authorName: string;
  title: string;
  summary?: string;
  body: string;
  releaseDate: string;
  location?: string;
  categoryId: string;
  civilizationId?: string | null;
  suggestedLevel: number;
  securityLevel?: number | null;
  pinned?: boolean;
  submittedAt?: string | null;
  publishedAt?: string | null;
  lastEditedAt?: string | null;
  deletedAt?: string | null;
}

/** Inserts an article and its search entry in one transaction. */
export function insertArticle(db: Db, article: NewArticle): string {
  assertDataWrite('insertArticle()');
  const id = randomUUID();
  const timestamp = now();
  db.transaction(() => {
    db.prepare(`INSERT INTO articles (id, status, author_id, author_name, title, summary, body, release_date, location,
        category_id, civilization_id, suggested_level, security_level, pinned, announce, submitted_at, published_at,
        last_edited_at, deleted_at, version, created_at, updated_at)
      VALUES (@id, @status, @authorId, @authorName, @title, @summary, @body, @releaseDate, @location, @categoryId,
        @civilizationId, @suggestedLevel, @securityLevel, @pinned, 0, @submittedAt, @publishedAt, @lastEditedAt,
        @deletedAt, 1, @timestamp, @timestamp)`).run({
      id, timestamp, status: article.status, authorId: article.authorId, authorName: article.authorName,
      title: article.title, summary: article.summary ?? '', body: article.body, releaseDate: article.releaseDate,
      location: article.location ?? '', categoryId: article.categoryId, civilizationId: article.civilizationId ?? null,
      suggestedLevel: article.suggestedLevel, securityLevel: article.securityLevel ?? null, pinned: article.pinned ? 1 : 0,
      submittedAt: article.submittedAt ?? null, publishedAt: article.publishedAt ?? null,
      lastEditedAt: article.lastEditedAt ?? null, deletedAt: article.deletedAt ?? null,
    });
    db.prepare('INSERT INTO articles_fts (article_id, title, summary, body, location) VALUES (?, ?, ?, ?, ?)')
      .run(id, article.title, article.summary ?? '', article.body, article.location ?? '');
  })();
  return id;
}

/** The civilizations in name order; with `selectedOnly`, those the article form offers (plan §5.3). */
export function listCivilizations(db: Db, selectedOnly = false): { id: string; name: string; selected: boolean }[] {
  const rows = db.prepare(`SELECT id, name, selected FROM civilizations ${selectedOnly ? 'WHERE selected = 1' : ''}
    ORDER BY name_key, id`).all() as { id: string; name: string; selected: number }[];
  return rows.map((row) => ({ id: row.id, name: row.name, selected: row.selected === 1 }));
}
