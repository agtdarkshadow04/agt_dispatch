/** All SQL of the main database (SRV-4), parameterized. Every function that writes calls `assertDataWrite()` (BAK-8). */
import { randomUUID } from 'node:crypto';
import type { AdminMember, AuthSource, MemberRole, MemberSession, SecurityLevel } from '../src/lib/api';
import { articleSummary } from '../src/lib/articles';
import type {
  Article, ArticleCover, ArticleEvent, ArticleListItem, ArticleStatus, Category, DeletionRequest, ManagedArticle, ManagedCategory, RevisionContent,
} from '../src/lib/articles';
import type { RevisionStatus } from '../src/lib/articleRules';
import { DEFAULT_SORT } from '../src/lib/articleSort';
import type { ArticleSort, ListSort } from '../src/lib/articleSort';
import { uploadPath } from '../src/lib/uploads';
import { uploadIdsInMarkdown, uploadIdsInUrl } from './markdownUploads';
import type { UploadExtension, UploadMimeType } from '../src/lib/uploads';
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

/** The cover columns, with the upload's extension for its path (#9). */
interface CoverRow { cover_upload_id: string | null; cover_extension: UploadExtension | null; cover_url: string; cover_alt: string }

const COVER_COLUMNS = 'a.cover_upload_id, u.extension AS cover_extension, a.cover_url, a.cover_alt';
const COVER_JOIN = 'LEFT JOIN uploads u ON u.id = a.cover_upload_id';

/** The cover to show: the upload's path, or the URL; null without one. */
function coverOf(row: CoverRow): ArticleCover | null {
  if (row.cover_upload_id && row.cover_extension) return { url: uploadPath(row.cover_upload_id, row.cover_extension), alt: row.cover_alt };
  if (row.cover_url) return { url: row.cover_url, alt: row.cover_alt };
  return null;
}

const ARTICLE_SELECT = `SELECT a.id, a.status, a.author_id, a.author_name, a.title, a.summary, a.body, a.release_date,
    a.location, a.category_id, c.name AS category_name, a.civilization_id, v.name AS civilization_name, a.security_level,
    a.pinned, a.published_at, a.last_edited_at, ${COVER_COLUMNS}
  FROM articles a JOIN categories c ON c.id = a.category_id LEFT JOIN civilizations v ON v.id = a.civilization_id ${COVER_JOIN}`;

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
  const row = db.prepare(`${ARTICLE_SELECT} WHERE ${READABLE} AND a.id = @id`).get({ level, id }) as (ArticleRow & CoverRow) | undefined;
  return row ? { ...toListItem(row), body: row.body, publishedAt: row.published_at, cover: coverOf(row) } : null;
}

// ---------------------------------------------------------------- discovery (#10, plan §6)
// Search, author pages, statistics and the Atom feed read through `READABLE` like every other reading query: an
// article above the reader's level is never found, listed or counted.

/** What a list of readable articles is narrowed to; '' and null mean "any". */
export interface ArticleFilters {
  /** An FTS5 query from `ftsQuery()` (`src/lib/articleSearch.ts`), never the reader's text. */
  match?: string | null;
  from?: string;
  to?: string;
  categoryId?: string;
  civilizationId?: string;
  authorId?: string;
}

/** The filters as SQL conditions on `a`, all parameterized (SRV-4). */
function filterConditions(filters: ArticleFilters): { where: string[]; params: Record<string, string> } {
  const where: string[] = [];
  const params: Record<string, string> = {};
  if (filters.match) {
    where.push('a.id IN (SELECT article_id FROM articles_fts WHERE articles_fts MATCH @match)');
    params.match = filters.match;
  }
  if (filters.from) { where.push('a.release_date >= @from'); params.from = filters.from; }
  if (filters.to) { where.push('a.release_date <= @to'); params.to = filters.to; }
  if (filters.categoryId) { where.push('a.category_id = @categoryId'); params.categoryId = filters.categoryId; }
  if (filters.civilizationId) { where.push('a.civilization_id = @civilizationId'); params.civilizationId = filters.civilizationId; }
  if (filters.authorId) { where.push('a.author_id = @authorId'); params.authorId = filters.authorId; }
  return { where, params };
}

/** The columns a list sorts by (#55, plan §15.3): the allowlist that maps `sort` to SQL, never the request's text. */
const SORT_KEYS: Record<ArticleSort, string> = {
  date: 'a.release_date',
  title: 'a.title COLLATE NOCASE',
  category: 'c.name COLLATE NOCASE',
  author: 'a.author_name COLLATE NOCASE',
};

/** Where a sorted page of search results stopped (API-8): the last article's pinned flag, sort key and ID. */
export interface SortedPosition { pinned: number; key: string; id: string }

/**
 * A page of the readable articles that match `filters`, and how many match in all. With `pinnedFirst` (the default),
 * the pinned article comes first (#55: it stays at the top of Published whatever the sort), then the rest by `sort` in `order` (newest release date
 * first by default), with the ID as the unique tie-breaker in the same direction (API-8).
 */
export function searchArticles(db: Db, options: {
  level: number; filters: ArticleFilters; after: SortedPosition | null; limit: number; sort?: ListSort; pinnedFirst?: boolean;
}): { items: ArticleListItem[]; next: SortedPosition | null; total: number } {
  const { level, filters, after, limit, sort = DEFAULT_SORT, pinnedFirst = true } = options;
  const pinned = pinnedFirst ? 'a.pinned' : '0';
  const { where, params } = filterConditions(filters);
  const condition = [READABLE, ...where].join(' AND ');
  const total = (db.prepare(`SELECT count(*) AS n FROM articles a WHERE ${condition}`).get({ ...params, level }) as { n: number }).n;
  const key = SORT_KEYS[sort.sort];
  const direction = sort.order === 'asc' ? 'ASC' : 'DESC';
  const beyond = sort.order === 'asc' ? '>' : '<';
  const page = after
    ? ` AND (${pinned} < @afterPinned OR (${pinned} = @afterPinned AND (${key} ${beyond} @afterKey OR (${key} = @afterKey AND a.id ${beyond} @afterId))))`
    : '';
  const rows = db.prepare(`${ARTICLE_SELECT.replace(' FROM articles a', `, ${key} AS sort_key, ${pinned} AS sort_pinned FROM articles a`)} WHERE ${condition}${page}
    ORDER BY sort_pinned DESC, ${key} ${direction}, a.id ${direction} LIMIT @take`)
    .all({ ...params, level, take: limit + 1, ...(after ? { afterPinned: after.pinned, afterKey: after.key, afterId: after.id } : {}) }) as (ArticleRow & { sort_key: string; sort_pinned: number })[];
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(toListItem),
    next: rows.length > limit && last ? { pinned: last.sort_pinned, key: last.sort_key, id: last.id } : null,
    total,
  };
}

/**
 * An author page's member (plan §6): their current name and how many of their articles the reader may read; null when
 * the member does not exist (a deleted member has no page) or the reader may read none of their articles, so a page
 * never shows the name of someone whose articles are all above the reader's level.
 */
export function authorRecord(db: Db, id: string, level: number): { id: string; name: string; articleCount: number } | null {
  const row = db.prepare(`SELECT m.id, m.display_name AS name, count(*) AS articleCount
    FROM members m JOIN articles a ON a.author_id = m.id WHERE m.id = @id AND ${READABLE} GROUP BY m.id`)
    .get({ id, level }) as { id: string; name: string; articleCount: number } | undefined;
  return row ?? null;
}

/** One row of the statistics: what is counted, and how many readable articles it has. */
export interface StatRow { id: string | null; name: string; count: number }

/**
 * The statistics page (plan §6), counted only from the articles the reader may read: the total, articles per release
 * month (newest first), per category (in the categories' order) and per civilization, and the `top` authors with the
 * most articles. A deleted member's articles count under their name without an ID (MEM-7). Civilizations and authors
 * also say how many there are in all, since only the first `top` are listed.
 */
export function articleStats(db: Db, level: number, top: number): {
  total: number; withoutCivilization: number; months: { month: string; count: number }[]; categories: StatRow[];
  civilizations: { rows: StatRow[]; distinct: number }; authors: { rows: StatRow[]; distinct: number };
} {
  const params = { level, top };
  const scalar = (sql: string) => (db.prepare(sql).get(params) as { n: number }).n;
  const rows = <T>(sql: string) => db.prepare(sql).all(params) as T[];
  const total = scalar(`SELECT count(*) AS n FROM articles a WHERE ${READABLE}`);
  const withoutCivilization = scalar(`SELECT count(*) AS n FROM articles a WHERE ${READABLE} AND a.civilization_id IS NULL`);
  const months = rows<{ month: string; count: number }>(`SELECT substr(a.release_date, 1, 7) AS month, count(*) AS count
    FROM articles a WHERE ${READABLE} GROUP BY month ORDER BY month DESC`);
  const categories = rows<StatRow>(`SELECT c.id, c.name, count(*) AS count FROM articles a JOIN categories c ON c.id = a.category_id
    WHERE ${READABLE} GROUP BY c.id ORDER BY c.position, c.id`);
  const civilizationGroups = `FROM articles a JOIN civilizations v ON v.id = a.civilization_id WHERE ${READABLE} GROUP BY v.id`;
  const civilizations = rows<StatRow>(`SELECT v.id, v.name, count(*) AS count ${civilizationGroups} ORDER BY count DESC, v.name COLLATE NOCASE, v.id LIMIT @top`);
  // A member's articles count together under their current name; a deleted member's under the name on their bylines.
  const authorGroups = `FROM articles a LEFT JOIN members m ON m.id = a.author_id WHERE ${READABLE}
    GROUP BY a.author_id, CASE WHEN a.author_id IS NULL THEN a.author_name END`;
  const authors = rows<StatRow>(`SELECT a.author_id AS id, coalesce(m.display_name, a.author_name) AS name, count(*) AS count
    ${authorGroups} ORDER BY count DESC, name COLLATE NOCASE, id LIMIT @top`);
  return {
    total, withoutCivilization, months, categories,
    civilizations: { rows: civilizations, distinct: scalar(`SELECT count(*) AS n FROM (SELECT 1 ${civilizationGroups})`) },
    authors: { rows: authors, distinct: scalar(`SELECT count(*) AS n FROM (SELECT 1 ${authorGroups})`) },
  };
}

/**
 * The search form's choices (#10): every category and every civilization with an article the reader may read, never
 * cut short; categories in their order, civilizations by name.
 */
export function searchChoices(db: Db, level: number): { categories: { id: string; name: string }[]; civilizations: { id: string; name: string }[] } {
  const params = { level };
  return {
    categories: db.prepare(`SELECT c.id, c.name FROM categories c WHERE EXISTS (SELECT 1 FROM articles a WHERE a.category_id = c.id AND ${READABLE})
      ORDER BY c.position, c.id`).all(params) as { id: string; name: string }[],
    civilizations: db.prepare(`SELECT v.id, v.name FROM civilizations v
      WHERE EXISTS (SELECT 1 FROM articles a WHERE a.civilization_id = v.id AND ${READABLE}) ORDER BY v.name COLLATE NOCASE, v.id`)
      .all(params) as { id: string; name: string }[],
  };
}

/** An article as the Atom feed shows it: with its text, when it was published and when it last changed. */
export interface FeedArticle extends ArticleListItem { body: string; publishedAt: string; updatedAt: string }

/**
 * The Atom feed's articles (plan §6): the `limit` most recently published level-0 articles, newest first. Ordered by
 * publication, not release date: Editors may approve an article dated in the past, and it must still reach the feed.
 */
export function feedArticles(db: Db, limit: number): FeedArticle[] {
  const rows = db.prepare(`${ARTICLE_SELECT} WHERE ${READABLE} ORDER BY a.published_at DESC, a.id DESC LIMIT @limit`)
    .all({ level: 0, limit }) as ArticleRow[];
  return rows.map((row) => ({ ...toListItem(row), body: row.body, publishedAt: row.published_at, updatedAt: row.last_edited_at ?? row.published_at }));
}

/** One headline of the embed (#12, EMB-1): a level-0 article's public fields and its cover. */
export interface EmbedHeadline {
  id: string;
  title: string;
  summary: string;
  releaseDate: string;
  category: { id: string; name: string };
  cover: ArticleCover | null;
}

/**
 * The newest level-0 articles for the embed (#12, plan §8), by release date like the front page, in one category or
 * all of them. Always level 0 through `READABLE`: the embed is a visitor, whoever looks at it.
 */
export function embedHeadlines(db: Db, count: number, categoryId: string | null): EmbedHeadline[] {
  const rows = db.prepare(`${ARTICLE_SELECT} WHERE ${READABLE} ${categoryId ? 'AND a.category_id = @categoryId' : ''}
    ORDER BY a.release_date DESC, a.id DESC LIMIT @count`).all({ level: 0, count, categoryId }) as (ArticleRow & CoverRow)[];
  return rows.map((row) => {
    const { id, title, summary, releaseDate, category } = toListItem(row);
    return { id, title, summary, releaseDate, category, cover: coverOf(row) };
  });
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
  coverUploadId?: string | null;
  coverUrl?: string;
  coverAlt?: string;
  suggestedLevel: number;
  securityLevel?: number | null;
  pinned?: boolean;
  submittedAt?: string | null;
  publishedAt?: string | null;
  lastEditedAt?: string | null;
  deletedAt?: string | null;
}

/** Inserts an article with its search entry and its uploads' uses (UPL-2) in one transaction. */
export function insertArticle(db: Db, article: NewArticle): string {
  assertDataWrite('insertArticle()');
  const id = randomUUID();
  const timestamp = now();
  db.transaction(() => {
    db.prepare(`INSERT INTO articles (id, status, author_id, author_name, title, summary, body, release_date, location,
        category_id, civilization_id, cover_upload_id, cover_url, cover_alt, suggested_level, security_level, pinned,
        announce, submitted_at, published_at, last_edited_at, deleted_at, version, created_at, updated_at)
      VALUES (@id, @status, @authorId, @authorName, @title, @summary, @body, @releaseDate, @location, @categoryId,
        @civilizationId, @coverUploadId, @coverUrl, @coverAlt, @suggestedLevel, @securityLevel, @pinned, 0, @submittedAt,
        @publishedAt, @lastEditedAt, @deletedAt, 1, @timestamp, @timestamp)`).run({
      id, timestamp, status: article.status, authorId: article.authorId, authorName: article.authorName,
      title: article.title, summary: article.summary ?? '', body: article.body, releaseDate: article.releaseDate,
      location: article.location ?? '', categoryId: article.categoryId, civilizationId: article.civilizationId ?? null,
      coverUploadId: article.coverUploadId ?? null, coverUrl: article.coverUrl ?? '', coverAlt: article.coverAlt ?? '',
      suggestedLevel: article.suggestedLevel, securityLevel: article.securityLevel ?? null, pinned: article.pinned ? 1 : 0,
      submittedAt: article.submittedAt ?? null, publishedAt: article.publishedAt ?? null,
      lastEditedAt: article.lastEditedAt ?? null, deletedAt: article.deletedAt ?? null,
    });
    db.prepare('INSERT INTO articles_fts (article_id, title, summary, body, location) VALUES (?, ?, ?, ?, ?)')
      .run(id, article.title, article.summary ?? '', article.body, article.location ?? '');
    syncArticleUses(db, id);
  })();
  return id;
}

/** The civilizations in name order; with `selectedOnly`, those the article form offers (plan §5.3). */
export function listCivilizations(db: Db, selectedOnly = false): { id: string; name: string; selected: boolean }[] {
  const rows = db.prepare(`SELECT id, name, selected FROM civilizations ${selectedOnly ? 'WHERE selected = 1' : ''}
    ORDER BY name_key, id`).all() as { id: string; name: string; selected: number }[];
  return rows.map((row) => ({ id: row.id, name: row.name, selected: row.selected === 1 }));
}

/**
 * The civilization that has this name already, ignoring case (`name_key`), whatever its source: whether the article
 * form offers it, or `undefined` when the name is free.
 */
export function civilizationWithName(db: Db, name: string): { selected: boolean } | undefined {
  const row = db.prepare('SELECT selected FROM civilizations WHERE name_key = ?').get(nameKey(name)) as { selected: number } | undefined;
  return row && { selected: row.selected === 1 };
}

/**
 * Adds a civilization by hand (a Chief Editor, plan §2): `manual`, offered at once, never touched by a sync (FET-4).
 * The caller checks the name first.
 */
export function insertManualCivilization(db: Db, name: string, at = now()): string {
  assertDataWrite('insertManualCivilization()');
  const id = randomUUID();
  db.prepare(`INSERT INTO civilizations (id, name, name_key, source, selected, listed, is_new, last_seen_at, created_at, updated_at)
    VALUES (?, ?, ?, 'manual', 1, 1, 0, NULL, ?, ?)`).run(id, name, nameKey(name), at, at);
  return id;
}

/** A civilization added by hand, as the Chief Editors' list shows it: whether the article form offers it and any article uses it. */
export interface ManualCivilization {
  id: string;
  name: string;
  selected: boolean;
  inUse: boolean;
}

/** The ids of the civilizations an article names, whatever its status (drafts and deleted articles included). */
const CIVILIZATIONS_IN_USE = 'SELECT civilization_id FROM articles WHERE civilization_id IS NOT NULL';

/** Every civilization added by hand, in name order (plan §5.3). */
export function manualCivilizations(db: Db): ManualCivilization[] {
  const rows = db.prepare(`SELECT id, name, selected, id IN (${CIVILIZATIONS_IN_USE}) AS in_use FROM civilizations
    WHERE source = 'manual' ORDER BY name_key, id`).all() as { id: string; name: string; selected: number; in_use: number }[];
  return rows.map((row) => ({ id: row.id, name: row.name, selected: row.selected === 1, inUse: row.in_use === 1 }));
}

export type CivilizationDeletion =
  | { outcome: 'not_found' }
  | { outcome: 'deleted' | 'from_directory' | 'in_use'; name: string };

/**
 * Deletes a civilization added by hand that no article names (a mistyped one, #11). Entries from the directory (`seed`,
 * `sync`) are never deleted: a sync would bring them back, and clearing them stops offering them. The condition is in
 * the `DELETE` itself, so an article saved in between keeps its civilization.
 */
export function deleteManualCivilization(db: Db, id: string): CivilizationDeletion {
  assertDataWrite('deleteManualCivilization()');
  return db.transaction((): CivilizationDeletion => {
    const row = db.prepare('SELECT name, source FROM civilizations WHERE id = ?').get(id) as { name: string; source: string } | undefined;
    if (!row) return { outcome: 'not_found' };
    if (row.source !== 'manual') return { outcome: 'from_directory', name: row.name };
    const deleted = db.prepare(`DELETE FROM civilizations WHERE id = ? AND source = 'manual'
      AND id NOT IN (${CIVILIZATIONS_IN_USE})`).run(id).changes;
    return { outcome: deleted === 1 ? 'deleted' : 'in_use', name: row.name };
  })();
}

/** A civilization as the Admin's Civilizations tab lists it (#11, plan §5.3). */
export interface AdminCivilization {
  id: string;
  name: string;
  source: 'seed' | 'sync' | 'manual';
  selected: boolean;
  listed: boolean;
  isNew: boolean;
  lastSeenAt: string | null;
  inUse: boolean;
}

/** Every civilization in name order, with the sync's markers and whether any article names it, for the Admin. */
export function adminCivilizations(db: Db): AdminCivilization[] {
  const rows = db.prepare(`SELECT id, name, source, selected, listed, is_new, last_seen_at, id IN (${CIVILIZATIONS_IN_USE}) AS in_use
    FROM civilizations ORDER BY name_key, id`)
    .all() as { id: string; name: string; source: AdminCivilization['source']; selected: number; listed: number; is_new: number; last_seen_at: string | null; in_use: number }[];
  return rows.map((row) => ({
    id: row.id, name: row.name, source: row.source, selected: row.selected === 1, listed: row.listed === 1,
    isNew: row.is_new === 1, lastSeenAt: row.last_seen_at, inUse: row.in_use === 1,
  }));
}

/**
 * Applies a fetched directory in one transaction (FET-4): a name not stored yet is added unselected and marked new; a
 * stored entry the directory has is listed again; a stored entry it no longer has is marked as no longer listed. It
 * never deletes an entry, never changes `selected` (what users see) and never touches an entry added by hand.
 * `entries` are the directory's names with their `nameKey()`, without duplicate keys.
 */
export function applyCivilizationDirectory(db: Db, entries: { name: string; key: string }[], at = now()): { added: number; marked: number } {
  assertDataWrite('applyCivilizationDirectory()');
  return db.transaction(() => {
    const stored = new Map((db.prepare('SELECT id, name_key, source, listed FROM civilizations').all() as
      { id: string; name_key: string; source: string; listed: number }[]).map((row) => [row.name_key, row]));
    const insert = db.prepare(`INSERT INTO civilizations (id, name, name_key, source, selected, listed, is_new, last_seen_at, created_at, updated_at)
      VALUES (?, ?, ?, 'sync', 0, 1, 1, ?, ?, ?)`);
    const seen = db.prepare('UPDATE civilizations SET listed = 1, last_seen_at = ?, updated_at = CASE WHEN listed = 1 THEN updated_at ELSE ? END WHERE id = ?');
    const unlist = db.prepare('UPDATE civilizations SET listed = 0, updated_at = ? WHERE id = ?');
    const keys = new Set<string>();
    let added = 0;
    for (const entry of entries) {
      keys.add(entry.key);
      const row = stored.get(entry.key);
      if (!row) {
        insert.run(randomUUID(), entry.name, entry.key, at, at, at);
        added += 1;
      } else if (row.source !== 'manual') {
        seen.run(at, at, row.id);
      }
    }
    let marked = 0;
    for (const row of stored.values()) {
      if (row.source !== 'manual' && row.listed === 1 && !keys.has(row.name_key)) {
        unlist.run(at, row.id);
        marked += 1;
      }
    }
    return { added, marked };
  })();
}

/** Selects or clears civilizations for the article form; either clears their New mark. Returns how many exist. */
export function setCivilizationsSelected(db: Db, ids: string[], selected: boolean): number {
  assertDataWrite('setCivilizationsSelected()');
  const update = db.prepare('UPDATE civilizations SET selected = ?, is_new = 0, updated_at = ? WHERE id = ?');
  const at = now();
  return db.transaction(() => ids.reduce((count, id) => count + update.run(selected ? 1 : 0, at, id).changes, 0))();
}

/** Clears every New mark (the Admin has seen them). Returns how many. */
export function clearNewCivilizations(db: Db): number {
  assertDataWrite('clearNewCivilizations()');
  return db.prepare('UPDATE civilizations SET is_new = 0, updated_at = ? WHERE is_new = 1').run(now()).changes;
}

/** A fetched list's status (FET-6). */
export interface ListFetchStatus {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  added: number;
  marked: number;
  lastError: string;
}

export function listFetchStatus(db: Db, list: 'civilizations'): ListFetchStatus {
  const row = db.prepare(`SELECT last_attempt_at AS lastAttemptAt, last_success_at AS lastSuccessAt, added, marked, last_error AS lastError
    FROM list_fetches WHERE list = ?`).get(list) as ListFetchStatus | undefined;
  return row ?? { lastAttemptAt: null, lastSuccessAt: null, added: 0, marked: 0, lastError: '' };
}

/** Records a fetch, failed or not, in a short write of its own (FET-4, FET-6). A failure keeps the last success's counts. */
export function recordListFetch(db: Db, list: 'civilizations', result: { ok: true; added: number; marked: number } | { ok: false; error: string }, at = now()): void {
  assertDataWrite('recordListFetch()');
  if (result.ok) {
    db.prepare(`INSERT INTO list_fetches (list, last_attempt_at, last_success_at, added, marked, last_error, created_at, updated_at)
      VALUES (@list, @at, @at, @added, @marked, '', @at, @at)
      ON CONFLICT (list) DO UPDATE SET last_attempt_at = @at, last_success_at = @at, added = @added, marked = @marked, last_error = '', updated_at = @at`)
      .run({ list, at, added: result.added, marked: result.marked });
  } else {
    db.prepare(`INSERT INTO list_fetches (list, last_attempt_at, last_error, created_at, updated_at) VALUES (@list, @at, @error, @at, @at)
      ON CONFLICT (list) DO UPDATE SET last_attempt_at = @at, last_error = @error, updated_at = @at`)
      .run({ list, at, error: result.error });
  }
}

// ---------------------------------------------------------------- writing and review (#8, plan §3, §4, §9)
// These read articles in every status for the writing pages, the review queue and the Admin's Articles tab. Who may
// see which article is decided by `canSeeArticle()` (src/lib/articleRules.ts) and, for lists, by the scope's level.

/** An article as the writing and review pages store it, without its history and the viewer's actions. */
export type ArticleRecord = Omit<ManagedArticle, 'events' | 'revision' | 'deletionRequest' | 'actions'>;

interface ArticleRecordRow {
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
  cover_upload_id: string | null;
  cover_extension: UploadExtension | null;
  cover_url: string;
  cover_alt: string;
  suggested_level: number;
  security_level: number | null;
  pinned: number;
  announce: number;
  submitted_at: string | null;
  published_at: string | null;
  last_edited_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

/** The level that decides who sees and moderates an article (`articleLevel()` in src/lib/articleRules.ts). */
const ARTICLE_LEVEL = 'coalesce(a.security_level, a.suggested_level)';

const RECORD_FROM = `FROM articles a JOIN categories c ON c.id = a.category_id
  LEFT JOIN civilizations v ON v.id = a.civilization_id ${COVER_JOIN}
  LEFT JOIN article_revisions r ON r.article_id = a.id AND r.status IN ('submitted', 'changes_requested')
  LEFT JOIN deletion_requests d ON d.article_id = a.id AND d.status = 'open'`;

const RECORD_SELECT = `SELECT a.id, a.status, a.author_id, a.author_name, a.title, a.summary, a.body, a.release_date,
    a.location, a.category_id, c.name AS category_name, a.civilization_id, v.name AS civilization_name, ${COVER_COLUMNS},
    a.suggested_level, a.security_level, a.pinned, a.announce, a.submitted_at, a.published_at, a.last_edited_at,
    a.deleted_at, a.created_at, a.updated_at, a.version`;

function toRecord(row: ArticleRecordRow): ArticleRecord {
  return {
    id: row.id,
    status: row.status,
    title: row.title,
    summary: row.summary,
    body: row.body,
    releaseDate: row.release_date,
    location: row.location,
    category: { id: row.category_id, name: row.category_name },
    civilization: row.civilization_id && row.civilization_name ? { id: row.civilization_id, name: row.civilization_name } : null,
    author: { id: row.author_id, name: row.author_name },
    coverUploadId: row.cover_upload_id,
    coverUrl: row.cover_url,
    coverAlt: row.cover_alt,
    cover: coverOf(row),
    suggestedLevel: row.suggested_level,
    securityLevel: row.security_level,
    pinned: row.pinned === 1,
    announce: row.announce === 1,
    submittedAt: row.submitted_at,
    publishedAt: row.published_at,
    lastEditedAt: row.last_edited_at,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

/** An article in any status, deleted ones included, or null. */
export function getArticleRecord(db: Db, id: string): ArticleRecord | null {
  const row = db.prepare(`${RECORD_SELECT} ${RECORD_FROM} WHERE a.id = ?`).get(id) as ArticleRecordRow | undefined;
  return row ? toRecord(row) : null;
}

/** The lists of the writing pages and the Admin's Articles tab (plan §6). */
export type ArticleScope =
  | { kind: 'mine'; authorId: string; maxLevel: number }
  | { kind: 'queue'; maxLevel: number }
  | { kind: 'deletions'; maxLevel: number }
  | { kind: 'deleted'; maxLevel: number }
  | { kind: 'all'; authorId: string; maxLevel: number; status: ArticleStatus | null }
  | { kind: 'admin'; status: ArticleStatus | null };

/** Where a list stopped: its sort key and the last article's ID (API-8). */
export interface ManagedArticlePosition { key: string; id: string }

/** A submitted article, or a published one whose proposed edit waits for review. */
const IN_QUEUE = "(a.status = 'submitted' OR (a.status = 'published' AND r.status = 'submitted'))";

/** The All articles list (#42): every article within the level but deleted ones and other members' drafts. */
const ALL_ARTICLES = `a.deleted_at IS NULL AND ${ARTICLE_LEVEL} <= @maxLevel AND (a.status <> 'draft' OR a.author_id = @authorId)`;

const SCOPES: Record<ArticleScope['kind'], { where: string; key: string; order: 'ASC' | 'DESC' }> = {
  // The author's own articles within their level (plan §3: above it they are invisible), last changed first.
  mine: { where: `a.deleted_at IS NULL AND a.author_id = @authorId AND ${ARTICLE_LEVEL} <= @maxLevel`, key: 'a.updated_at', order: 'DESC' },
  // The review queue, oldest first: by submission, or by the proposed edit's last change.
  queue: {
    where: `a.deleted_at IS NULL AND ${ARTICLE_LEVEL} <= @maxLevel AND ${IN_QUEUE}`,
    key: "CASE WHEN a.status = 'published' THEN r.updated_at ELSE coalesce(a.submitted_at, a.updated_at) END",
    order: 'ASC',
  },
  // Open deletion requests, oldest first.
  deletions: { where: `a.deleted_at IS NULL AND ${ARTICLE_LEVEL} <= @maxLevel AND d.id IS NOT NULL`, key: 'd.created_at', order: 'ASC' },
  // The Deleted list, most recently deleted first.
  deleted: { where: `a.deleted_at IS NOT NULL AND ${ARTICLE_LEVEL} <= @maxLevel`, key: 'a.deleted_at', order: 'DESC' },
  // All articles (#42, Editors and Chief Editors), last changed first, optionally one status.
  all: { where: `${ALL_ARTICLES} AND (@status IS NULL OR a.status = @status)`, key: 'a.updated_at', order: 'DESC' },
  // The Admin's Articles tab: every article but drafts and deleted ones, last changed first.
  admin: { where: "a.deleted_at IS NULL AND a.status <> 'draft' AND (@status IS NULL OR a.status = @status)", key: 'a.updated_at', order: 'DESC' },
};

function scopeValues(scope: ArticleScope): Record<string, unknown> {
  const { kind: _kind, ...values } = scope;
  return values;
}

/** The named parameters a statement uses, from `values` (better-sqlite3 binds exactly those). */
function bind(sql: string, values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([name]) => new RegExp(`@${name}\\b`).test(sql)));
}

/**
 * A page of a scope's articles: in the scope's own order, or with `sort` (#55) by that column, the ID breaking ties in
 * the same direction (API-8).
 */
export function listManagedArticles(db: Db, scope: ArticleScope, options: { limit: number; after: ManagedArticlePosition | null; sort?: ListSort | null }):
  { items: ArticleRecord[]; next: ManagedArticlePosition | null } {
  const { where } = SCOPES[scope.kind];
  const key = options.sort ? SORT_KEYS[options.sort.sort] : SCOPES[scope.kind].key;
  const order = options.sort ? (options.sort.order === 'asc' ? 'ASC' : 'DESC') : SCOPES[scope.kind].order;
  const after = options.after
    ? `AND (${key} ${order === 'DESC' ? '<' : '>'} @afterKey OR (${key} = @afterKey AND a.id ${order === 'DESC' ? '<' : '>'} @afterId))`
    : '';
  const sql = `${RECORD_SELECT}, ${key} AS sort_key ${RECORD_FROM} WHERE ${where} ${after}
    ORDER BY sort_key ${order}, a.id ${order} LIMIT @take`;
  const rows = db.prepare(sql).all(bind(sql, {
    ...scopeValues(scope), afterKey: options.after?.key ?? null, afterId: options.after?.id ?? null, take: options.limit + 1,
  })) as (ArticleRecordRow & { sort_key: string })[];
  const items = rows.slice(0, options.limit);
  const last = items.at(-1);
  return { items: items.map(toRecord), next: rows.length > options.limit && last ? { key: last.sort_key, id: last.id } : null };
}

/**
 * The statuses of the article list's Status filter (#55, plan §15.3), each with its condition. `proposed` is a published
 * article whose proposed edit waits for review, `deletion_requested` one with an open deletion request; only `deleted`
 * lists deleted articles. The map is the allowlist: a request's text never reaches the SQL.
 */
export const LIST_STATUS_CONDITIONS = {
  draft: "a.deleted_at IS NULL AND a.status = 'draft'",
  submitted: "a.deleted_at IS NULL AND a.status = 'submitted'",
  // An article sent back to its author, or a published one whose proposed edit was (as `changesRequestedCount()`).
  changes_requested: "a.deleted_at IS NULL AND (a.status = 'changes_requested' OR (a.status = 'published' AND r.status = 'changes_requested'))",
  rejected: "a.deleted_at IS NULL AND a.status = 'rejected'",
  scheduled: "a.deleted_at IS NULL AND a.status = 'scheduled'",
  published: "a.deleted_at IS NULL AND a.status = 'published'",
  unpublished: "a.deleted_at IS NULL AND a.status = 'unpublished'",
  proposed: "a.deleted_at IS NULL AND a.status = 'published' AND r.status = 'submitted'",
  deletion_requested: 'a.deleted_at IS NULL AND d.id IS NOT NULL',
  deleted: 'a.deleted_at IS NOT NULL',
} as const;
export type ListStatus = keyof typeof LIST_STATUS_CONDITIONS;

/**
 * A page of the article list (#55, plan §15.3) and how many articles match in all. A member sees, within their level:
 * their own articles; every article but other members' drafts from Editor up; deleted ones as Chief Editors, and only
 * when `statuses` asks for them; and the published articles they can read. `statuses` (any of them), `mine` and the
 * search `filters` narrow it. Pinned articles first, then by `sort`, the ID breaking ties (API-8).
 */
export function listArticleRecords(db: Db, options: {
  memberId: string; maxLevel: number; editor: boolean; chief: boolean; statuses: ListStatus[]; mine: boolean;
  filters: ArticleFilters; sort: ListSort; after: SortedPosition | null; limit: number;
}): { items: ArticleRecord[]; next: SortedPosition | null; total: number } {
  const { filters, sort, after, limit } = options;
  const visible = `${ARTICLE_LEVEL} <= @maxLevel AND ((a.deleted_at IS NULL AND (a.author_id = @memberId
    OR a.status = 'published' OR (@editor = 1 AND a.status <> 'draft'))) OR (@chief = 1 AND a.deleted_at IS NOT NULL))`;
  const status = options.statuses.length > 0
    ? `(${options.statuses.map((name) => `(${LIST_STATUS_CONDITIONS[name]})`).join(' OR ')})`
    : 'a.deleted_at IS NULL';
  const { where, params } = filterConditions(filters);
  const condition = [visible, status, ...(options.mine ? ['a.author_id = @memberId'] : []), ...where].join(' AND ');
  const values = { ...params, memberId: options.memberId, maxLevel: options.maxLevel, editor: options.editor ? 1 : 0, chief: options.chief ? 1 : 0 };
  const countSql = `SELECT count(*) AS n ${RECORD_FROM} WHERE ${condition}`;
  const total = (db.prepare(countSql).get(bind(countSql, values)) as { n: number }).n;
  const key = SORT_KEYS[sort.sort];
  const pinned = '(a.pinned = 1 AND a.deleted_at IS NULL)';
  const direction = sort.order === 'asc' ? 'ASC' : 'DESC';
  const beyond = sort.order === 'asc' ? '>' : '<';
  const page = after
    ? ` AND (${pinned} < @afterPinned OR (${pinned} = @afterPinned AND (${key} ${beyond} @afterKey OR (${key} = @afterKey AND a.id ${beyond} @afterId))))`
    : '';
  const sql = `${RECORD_SELECT}, ${key} AS sort_key, ${pinned} AS sort_pinned ${RECORD_FROM} WHERE ${condition}${page}
    ORDER BY sort_pinned DESC, sort_key ${direction}, a.id ${direction} LIMIT @take`;
  const rows = db.prepare(sql).all(bind(sql, {
    ...values, take: limit + 1, ...(after ? { afterPinned: after.pinned, afterKey: after.key, afterId: after.id } : {}),
  })) as (ArticleRecordRow & { sort_key: string; sort_pinned: number })[];
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(toRecord),
    next: rows.length > limit && last ? { pinned: last.sort_pinned, key: last.sort_key, id: last.id } : null,
    total,
  };
}

/**
 * The articles a Markdown export holds (#33), oldest release first. A member: their own articles within their level,
 * drafts included (the `mine` list), and with `published`, every article they can read (`READABLE`). The Admin: every
 * article but drafts and deleted ones (the Articles tab). Deleted articles are never exported. With `ids` (#55), only
 * those of them; an ID outside the scope is left out like an unknown one.
 */
export function exportArticleRecords(db: Db, scope: ({ kind: 'member'; authorId: string; maxLevel: number; published: boolean } | { kind: 'admin' }) & { ids?: string[] }): ArticleRecord[] {
  const base = scope.kind === 'admin'
    ? "a.deleted_at IS NULL AND a.status <> 'draft'"
    : `a.deleted_at IS NULL AND ((a.author_id = @authorId AND ${ARTICLE_LEVEL} <= @maxLevel)
        OR (@published = 1 AND ${READABLE.replace('@level', '@maxLevel')}))`;
  const where = scope.ids ? `${base} AND a.id IN (SELECT value FROM json_each(@ids))` : base;
  const values = {
    ...(scope.kind === 'admin' ? {} : { authorId: scope.authorId, maxLevel: scope.maxLevel, published: scope.published ? 1 : 0 }),
    ...(scope.ids ? { ids: JSON.stringify(scope.ids) } : {}),
  };
  const sql = `${RECORD_SELECT} ${RECORD_FROM} WHERE ${where} ORDER BY a.release_date, a.created_at, a.id`;
  return (db.prepare(sql).all(bind(sql, values)) as ArticleRecordRow[]).map(toRecord);
}

/**
 * The articles a member can see that a file being imported looks like (#33): the same release date and the same title,
 * ignoring case and surrounding spaces, among their own articles (drafts included, within their level) and every article
 * they can read. Deleted articles are left out.
 */
export function similarArticles(db: Db, query: { authorId: string; maxLevel: number; title: string; releaseDate: string }): { id: string; title: string }[] {
  const rows = db.prepare(`SELECT a.id, a.title FROM articles a WHERE a.deleted_at IS NULL AND a.release_date = @releaseDate
    AND ((a.author_id = @authorId AND ${ARTICLE_LEVEL} <= @maxLevel) OR (${READABLE.replace('@level', '@maxLevel')}))
    ORDER BY a.created_at, a.id`).all({ authorId: query.authorId, maxLevel: query.maxLevel, releaseDate: query.releaseDate }) as { id: string; title: string }[];
  const key = (title: string) => title.trim().toLocaleLowerCase('en');
  return rows.filter((row) => key(row.title) === key(query.title));
}

/** How many articles a scope holds. */
export function countManagedArticles(db: Db, scope: ArticleScope): number {
  const sql = `SELECT count(*) AS count ${RECORD_FROM} WHERE ${SCOPES[scope.kind].where}`;
  const row = db.prepare(sql).get(bind(sql, scopeValues(scope))) as { count: number };
  return row.count;
}

/** The member's own articles and proposed edits sent back to them. */
export function changesRequestedCount(db: Db, authorId: string, maxLevel: number): number {
  const row = db.prepare(`SELECT count(*) AS count ${RECORD_FROM} WHERE a.deleted_at IS NULL AND a.author_id = ?
    AND ${ARTICLE_LEVEL} <= ? AND (a.status = 'changes_requested' OR r.status = 'changes_requested')`).get(authorId, maxLevel) as { count: number };
  return row.count;
}

/** The Admin's counts per status (drafts left out) and of deleted articles. */
/** The All articles list's counts per status (#42): what the list holds without a status filter. */
export function allArticleStatusCounts(db: Db, authorId: string, maxLevel: number): Record<string, number> {
  const rows = db.prepare(`SELECT a.status AS status, count(*) AS count FROM articles a WHERE ${ALL_ARTICLES} GROUP BY 1`)
    .all({ authorId, maxLevel }) as { status: string; count: number }[];
  return Object.fromEntries(rows.map((row) => [row.status, row.count]));
}

export function adminArticleStatusCounts(db: Db): Record<string, number> {
  const rows = db.prepare(`SELECT CASE WHEN deleted_at IS NOT NULL THEN 'deleted' ELSE status END AS status, count(*) AS count
    FROM articles WHERE status <> 'draft' OR deleted_at IS NOT NULL GROUP BY 1`).all() as { status: string; count: number }[];
  return Object.fromEntries(rows.map((row) => [row.status, row.count]));
}

/** What an article write may change; every update also raises `version` and sets `updated_at`. */
export interface ArticleChanges {
  status?: ArticleStatus;
  title?: string;
  summary?: string;
  body?: string;
  releaseDate?: string;
  location?: string;
  categoryId?: string;
  civilizationId?: string | null;
  coverUploadId?: string | null;
  coverUrl?: string;
  coverAlt?: string;
  suggestedLevel?: number;
  securityLevel?: number | null;
  pinned?: boolean;
  announce?: boolean;
  submittedAt?: string | null;
  publishedAt?: string | null;
  lastEditedAt?: string | null;
  deletedAt?: string | null;
}

const ARTICLE_COLUMNS: Record<keyof ArticleChanges, string> = {
  status: 'status', title: 'title', summary: 'summary', body: 'body', releaseDate: 'release_date', location: 'location',
  categoryId: 'category_id', civilizationId: 'civilization_id', coverUploadId: 'cover_upload_id', coverUrl: 'cover_url',
  coverAlt: 'cover_alt', suggestedLevel: 'suggested_level',
  securityLevel: 'security_level', pinned: 'pinned', announce: 'announce', submittedAt: 'submitted_at',
  publishedAt: 'published_at', lastEditedAt: 'last_edited_at', deletedAt: 'deleted_at',
};

const SEARCHED = ['title', 'summary', 'body', 'location'] as const;
/** The fields whose change changes the article's uploads' uses (UPL-2). */
const USING = ['body', 'coverUploadId'] as const;

/**
 * Changes an article at `version`, keeping `articles_fts` and its uploads' uses (UPL-2) in step when its text or
 * cover changes. False when the version is stale or the article gone (`409 conflict`).
 */
export function updateArticle(db: Db, id: string, version: number, changes: ArticleChanges): boolean {
  assertDataWrite('updateArticle()');
  const keys = (Object.keys(changes) as (keyof ArticleChanges)[]).filter((key) => changes[key] !== undefined);
  const values: Record<string, unknown> = { id, version, updatedAt: now() };
  for (const key of keys) {
    const value = changes[key];
    values[key] = typeof value === 'boolean' ? (value ? 1 : 0) : value;
  }
  const assignments = keys.map((key) => `${ARTICLE_COLUMNS[key]} = @${key}`);
  return db.transaction(() => {
    const changed = db.prepare(`UPDATE articles SET ${[...assignments, 'version = version + 1', 'updated_at = @updatedAt'].join(', ')}
      WHERE id = @id AND version = @version`).run(values).changes > 0;
    if (changed && keys.some((key) => (SEARCHED as readonly string[]).includes(key))) {
      const row = db.prepare('SELECT title, summary, body, location FROM articles WHERE id = ?').get(id) as RevisionContent;
      db.prepare('DELETE FROM articles_fts WHERE article_id = ?').run(id);
      db.prepare('INSERT INTO articles_fts (article_id, title, summary, body, location) VALUES (?, ?, ?, ?, ?)')
        .run(id, row.title, row.summary, row.body, row.location);
    }
    if (changed && keys.some((key) => (USING as readonly string[]).includes(key))) syncArticleUses(db, id);
    return changed;
  })();
}

/** Deletes an article for good at `version`, with its history, revisions, deletion requests and search entry. */
export function deleteArticlePermanently(db: Db, id: string, version: number | null): boolean {
  assertDataWrite('deleteArticlePermanently()');
  return db.transaction(() => {
    // The uses go with the article (ON DELETE CASCADE); the uploads they named become unused (UPL-2).
    const used = (db.prepare('SELECT DISTINCT upload_id FROM upload_uses WHERE article_id = ?').all(id) as { upload_id: string }[])
      .map((row) => row.upload_id);
    const deleted = db.prepare('DELETE FROM articles WHERE id = ? AND (? IS NULL OR version = ?)').run(id, version, version).changes > 0;
    if (deleted) {
      db.prepare('DELETE FROM articles_fts WHERE article_id = ?').run(id);
      markUsage(db, used);
    }
    return deleted;
  })();
}

/** The pinned article, if any. */
export function pinnedArticle(db: Db): { id: string; version: number } | null {
  return (db.prepare('SELECT id, version FROM articles WHERE pinned = 1').get() as { id: string; version: number } | undefined) ?? null;
}

/** Scheduled articles whose release date has come (plan §4). */
export function dueScheduledArticles(db: Db, today: string): { id: string; version: number }[] {
  return db.prepare(`SELECT id, version FROM articles WHERE status = 'scheduled' AND deleted_at IS NULL AND release_date <= ?
    ORDER BY release_date, id`).all(today) as { id: string; version: number }[];
}

/** Deleted articles past their 30 days (plan §4). */
export function expiredDeletedArticles(db: Db, before: string): string[] {
  return (db.prepare('SELECT id FROM articles WHERE deleted_at IS NOT NULL AND deleted_at < ? ORDER BY deleted_at, id')
    .all(before) as { id: string }[]).map((row) => row.id);
}

export function getCategory(db: Db, id: string): Category | null {
  const row = db.prepare('SELECT id, name, position, active FROM categories WHERE id = ?').get(id) as CategoryRow | undefined;
  return row ? toCategory(row) : null;
}

export function getCivilization(db: Db, id: string): { id: string; name: string; selected: boolean } | null {
  const row = db.prepare('SELECT id, name, selected FROM civilizations WHERE id = ?').get(id) as { id: string; name: string; selected: number } | undefined;
  return row ? { id: row.id, name: row.name, selected: row.selected === 1 } : null;
}

// --- history

export interface ArticleEventInput {
  actorType: 'member' | 'admin' | 'system';
  actorId: string | null;
  actorName: string;
  action: string;
  note?: string;
  details?: Record<string, unknown>;
}

export function insertArticleEvent(db: Db, articleId: string, event: ArticleEventInput): void {
  assertDataWrite('insertArticleEvent()');
  db.prepare(`INSERT INTO article_events (id, article_id, actor_type, actor_id, actor_name, action, note, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), articleId, event.actorType, event.actorId, event.actorName,
    event.action, event.note ?? '', JSON.stringify(event.details ?? {}), now());
}

export function listArticleEvents(db: Db, articleId: string): ArticleEvent[] {
  const rows = db.prepare(`SELECT id, actor_type, actor_name, action, note, details, created_at FROM article_events
    WHERE article_id = ? ORDER BY created_at, rowid`).all(articleId) as {
    id: string; actor_type: ArticleEvent['actorType']; actor_name: string; action: string; note: string; details: string; created_at: string;
  }[];
  return rows.map((row) => {
    let details: Record<string, unknown> = {};
    try {
      details = JSON.parse(row.details) as Record<string, unknown>;
    } catch {
      // Unreadable details are shown as none.
    }
    return { id: row.id, actorType: row.actor_type, actorName: row.actor_name, action: row.action, note: row.note, details, createdAt: row.created_at };
  });
}

// --- revisions

export interface RevisionRecord {
  id: string;
  articleId: string;
  authorId: string | null;
  authorName: string;
  content: RevisionContent;
  status: RevisionStatus;
  baseVersion: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

interface RevisionRow {
  id: string; article_id: string; author_id: string | null; author_name: string; content: string; status: RevisionStatus;
  base_version: number; version: number; created_at: string; updated_at: string;
}

const toRevision = (row: RevisionRow): RevisionRecord => ({
  id: row.id, articleId: row.article_id, authorId: row.author_id, authorName: row.author_name,
  content: JSON.parse(row.content) as RevisionContent, status: row.status, baseVersion: row.base_version,
  version: row.version, createdAt: row.created_at, updatedAt: row.updated_at,
});

/** The article's open revision (submitted or sent back), if any. */
export function getOpenRevision(db: Db, articleId: string): RevisionRecord | null {
  const row = db.prepare(`SELECT * FROM article_revisions WHERE article_id = ? AND status IN ('submitted', 'changes_requested')`)
    .get(articleId) as RevisionRow | undefined;
  return row ? toRevision(row) : null;
}

/** Inserts a submitted revision with its uploads' uses (UPL-2); returns its ID. */
export function insertRevision(db: Db, revision: { articleId: string; authorId: string; authorName: string; content: RevisionContent; baseVersion: number }): string {
  assertDataWrite('insertRevision()');
  const id = randomUUID();
  const timestamp = now();
  db.transaction(() => {
    db.prepare(`INSERT INTO article_revisions (id, article_id, author_id, author_name, content, status, base_version, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'submitted', ?, 1, ?, ?)`).run(id, revision.articleId, revision.authorId, revision.authorName,
      JSON.stringify(revision.content), revision.baseVersion, timestamp, timestamp);
    syncRevisionUses(db, id);
  })();
  return id;
}

/** Replaces an open revision's content at `version`; it is submitted again. Its uses follow its body (UPL-2). */
export function updateRevisionContent(db: Db, id: string, version: number, content: RevisionContent, baseVersion: number): boolean {
  assertDataWrite('updateRevisionContent()');
  return db.transaction(() => {
    const changed = db.prepare(`UPDATE article_revisions SET content = ?, base_version = ?, status = 'submitted', version = version + 1, updated_at = ?
      WHERE id = ? AND version = ? AND status IN ('submitted', 'changes_requested')`)
      .run(JSON.stringify(content), baseVersion, now(), id, version).changes > 0;
    if (changed) syncRevisionUses(db, id);
    return changed;
  })();
}

/** Changes an open revision's status at `version`; a closed revision no longer uses anything (UPL-2). */
export function setRevisionStatus(db: Db, id: string, version: number, status: RevisionStatus): boolean {
  assertDataWrite('setRevisionStatus()');
  return db.transaction(() => {
    const changed = db.prepare(`UPDATE article_revisions SET status = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND version = ? AND status IN ('submitted', 'changes_requested')`).run(status, now(), id, version).changes > 0;
    if (changed) syncRevisionUses(db, id);
    return changed;
  })();
}

// --- deletion requests

/** The article's latest deletion request: the open one, or the last decided one. */
export function latestDeletionRequest(db: Db, articleId: string): DeletionRequest | null {
  const row = db.prepare(`SELECT id, status, reason, requested_by_name, decided_by_name, decided_at, created_at FROM deletion_requests
    WHERE article_id = ? ORDER BY status = 'open' DESC, created_at DESC, rowid DESC LIMIT 1`).get(articleId) as {
    id: string; status: DeletionRequest['status']; reason: string; requested_by_name: string; decided_by_name: string | null;
    decided_at: string | null; created_at: string;
  } | undefined;
  return row ? {
    id: row.id, status: row.status, reason: row.reason, requestedByName: row.requested_by_name,
    decidedByName: row.decided_by_name, decidedAt: row.decided_at, createdAt: row.created_at,
  } : null;
}

export function insertDeletionRequest(db: Db, request: { articleId: string; requestedBy: string; requestedByName: string; reason: string }): void {
  assertDataWrite('insertDeletionRequest()');
  const timestamp = now();
  db.prepare(`INSERT INTO deletion_requests (id, article_id, requested_by, requested_by_name, reason, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`).run(randomUUID(), request.articleId, request.requestedBy, request.requestedByName,
    request.reason, timestamp, timestamp);
}

/** Decides the article's open deletion request. False when none is open. */
export function decideDeletionRequest(db: Db, articleId: string, status: 'accepted' | 'declined', decidedByName: string): boolean {
  assertDataWrite('decideDeletionRequest()');
  const timestamp = now();
  return db.prepare(`UPDATE deletion_requests SET status = ?, decided_by_name = ?, decided_at = ?, updated_at = ?
    WHERE article_id = ? AND status = 'open'`).run(status, decidedByName, timestamp, timestamp, articleId).changes > 0;
}

// ------------------------------------------------------------------ uploads (#9, spec §7.4, SEC-9, DATA-9)

/** An upload row (UPL-1). */
export interface UploadRecord {
  id: string;
  uploaderType: 'admin' | 'member' | 'anonymous';
  uploadedBy: string | null;
  mimeType: UploadMimeType;
  extension: UploadExtension;
  sizeBytes: number;
  sha256: string;
  width: number;
  height: number;
  unusedSince: string | null;
  createdAt: string;
  updatedAt: string;
}

interface UploadRow {
  id: string;
  uploader_type: UploadRecord['uploaderType'];
  uploaded_by: string | null;
  mime_type: UploadMimeType;
  extension: UploadExtension;
  size_bytes: number;
  sha256: string;
  width: number;
  height: number;
  unused_since: string | null;
  created_at: string;
  updated_at: string;
}

const toUpload = (row: UploadRow): UploadRecord => ({
  id: row.id, uploaderType: row.uploader_type, uploadedBy: row.uploaded_by, mimeType: row.mime_type, extension: row.extension,
  sizeBytes: row.size_bytes, sha256: row.sha256, width: row.width, height: row.height, unusedSince: row.unused_since,
  createdAt: row.created_at, updatedAt: row.updated_at,
});

/** Records a stored file (its file is written first, BAK-8). Unused until content uses it (UPL-1: its upload time). */
export function insertUpload(db: Db, upload: Omit<UploadRecord, 'unusedSince' | 'createdAt' | 'updatedAt'>): UploadRecord {
  assertDataWrite('insertUpload()');
  const timestamp = now();
  db.prepare(`INSERT INTO uploads (id, uploader_type, uploaded_by, mime_type, extension, size_bytes, sha256, width, height,
      unused_since, created_at, updated_at)
    VALUES (@id, @uploaderType, @uploadedBy, @mimeType, @extension, @sizeBytes, @sha256, @width, @height, @timestamp, @timestamp, @timestamp)`)
    .run({ ...upload, timestamp });
  return { ...upload, unusedSince: timestamp, createdAt: timestamp, updatedAt: timestamp };
}

export function getUpload(db: Db, id: string): UploadRecord | null {
  const row = db.prepare('SELECT * FROM uploads WHERE id = ?').get(id) as UploadRow | undefined;
  return row ? toUpload(row) : null;
}

/** Of `ids`, those that exist and that `memberId` uploaded (SEC-9: the uploads a writer may add to content). */
export function uploadsOwnedBy(db: Db, ids: readonly string[], memberId: string): Set<string> {
  if (ids.length === 0) return new Set();
  const rows = db.prepare(`SELECT id FROM uploads WHERE id IN (SELECT value FROM json_each(?))
    AND uploader_type = 'member' AND uploaded_by = ?`).all(JSON.stringify(ids), memberId) as { id: string }[];
  return new Set(rows.map((row) => row.id));
}

/** The articles whose stored content uses an upload: the article itself or its open revision (SEC-9). */
export function uploadUseArticles(db: Db, uploadId: string): { articleId: string; targetType: 'article' | 'revision' }[] {
  return (db.prepare(`SELECT article_id, target_type FROM upload_uses WHERE upload_id = ? ORDER BY target_type, article_id`)
    .all(uploadId) as { article_id: string; target_type: 'article' | 'revision' }[])
    .map((row) => ({ articleId: row.article_id, targetType: row.target_type }));
}

/**
 * The lowest level of a published, not deleted article that shows an upload (the article itself, not a proposed
 * edit), or null: readers at that level or above read the upload (SEC-9). Uses `READABLE`'s conditions.
 */
export function uploadReaderLevel(db: Db, uploadId: string): number | null {
  const row = db.prepare(`SELECT min(a.security_level) AS level FROM upload_uses x JOIN articles a ON a.id = x.target_id
    WHERE x.upload_id = ? AND x.target_type = 'article' AND a.status = 'published' AND a.deleted_at IS NULL`)
    .get(uploadId) as { level: number | null };
  return row.level;
}

/**
 * Sets `unused_since` of `ids` from their uses (UPL-1, UPL-2): cleared while anything uses an upload, else set to now
 * when it becomes unused (kept when it already was). Runs in the transaction of the write that changed the uses.
 */
export function markUsage(db: Db, ids: readonly string[]): void {
  assertDataWrite('markUsage()');
  if (ids.length === 0) return;
  const timestamp = now();
  db.prepare(`UPDATE uploads SET
      unused_since = CASE WHEN EXISTS (SELECT 1 FROM upload_uses x WHERE x.upload_id = uploads.id) THEN NULL ELSE coalesce(unused_since, @timestamp) END,
      updated_at = @timestamp
    WHERE id IN (SELECT value FROM json_each(@ids))
      AND (unused_since IS NULL) = NOT EXISTS (SELECT 1 FROM upload_uses x WHERE x.upload_id = uploads.id)`)
    .run({ ids: JSON.stringify(ids), timestamp });
}

/** Makes `target`'s recorded uses exactly `uploadIds` (those that still exist), and marks every upload it touched. */
function setUses(db: Db, targetType: 'article' | 'revision', targetId: string, articleId: string, uploadIds: readonly string[]): void {
  const before = (db.prepare('SELECT upload_id FROM upload_uses WHERE target_type = ? AND target_id = ?').all(targetType, targetId) as { upload_id: string }[])
    .map((row) => row.upload_id);
  const ids = JSON.stringify(uploadIds);
  db.prepare(`DELETE FROM upload_uses WHERE target_type = ? AND target_id = ? AND upload_id NOT IN (SELECT value FROM json_each(?))`)
    .run(targetType, targetId, ids);
  const timestamp = now();
  db.prepare(`INSERT OR IGNORE INTO upload_uses (upload_id, target_type, target_id, article_id, created_at, updated_at)
    SELECT id, ?, ?, ?, ?, ? FROM uploads WHERE id IN (SELECT value FROM json_each(?))`).run(targetType, targetId, articleId, timestamp, timestamp, ids);
  markUsage(db, [...new Set([...before, ...uploadIds])]);
}

/** An article's uses (UPL-2): the uploads its body names and its cover upload, found by the server. */
function syncArticleUses(db: Db, articleId: string): void {
  const row = db.prepare('SELECT body, cover_upload_id, cover_url FROM articles WHERE id = ?').get(articleId) as
    { body: string; cover_upload_id: string | null; cover_url: string | null } | undefined;
  if (!row) return;
  const ids = new Set(uploadIdsInMarkdown(row.body));
  if (row.cover_url) for (const id of uploadIdsInUrl(row.cover_url)) ids.add(id);
  if (row.cover_upload_id) ids.add(row.cover_upload_id);
  setUses(db, 'article', articleId, articleId, [...ids]);
}

/** A revision's uses (UPL-2): the uploads its body names while it is open; none once it is closed. */
function syncRevisionUses(db: Db, revisionId: string): void {
  const row = db.prepare('SELECT article_id, content, status FROM article_revisions WHERE id = ?').get(revisionId) as
    { article_id: string; content: string; status: RevisionStatus } | undefined;
  if (!row) return;
  const open = row.status === 'submitted' || row.status === 'changes_requested';
  setUses(db, 'revision', revisionId, row.article_id, open ? uploadIdsInMarkdown((JSON.parse(row.content) as RevisionContent).body) : []);
}

/** Every upload row (backups: each needs its file, BAK-3). */
export function storedUploads(db: Db): UploadRecord[] {
  return (db.prepare('SELECT * FROM uploads ORDER BY id').all() as UploadRow[]).map(toUpload);
}

/** An upload with who uploaded it and how many uses it has (UPL-4, UPL-5). */
export interface UploadListItem extends UploadRecord {
  uploaderUsername: string | null;
  useCount: number;
}

/** Where an upload list stopped (API-8): the last upload's time and ID. */
export interface UploadPosition { createdAt: string; id: string }

/**
 * Uploads newest first (UPL-4, UPL-5): every one, or one member's (`uploader`), only the unused ones with `unused`.
 */
export function listUploads(db: Db, options: { uploader?: string; unused?: boolean; limit: number; after: UploadPosition | null }):
  { items: UploadListItem[]; next: UploadPosition | null } {
  const rows = db.prepare(`SELECT u.*, m.username AS uploader_username,
      (SELECT count(*) FROM upload_uses x WHERE x.upload_id = u.id) AS use_count
    FROM uploads u LEFT JOIN members m ON m.id = u.uploaded_by
    WHERE (@uploader IS NULL OR (u.uploader_type = 'member' AND u.uploaded_by = @uploader))
      AND (@unused = 0 OR u.unused_since IS NOT NULL)
      AND (@afterAt IS NULL OR u.created_at < @afterAt OR (u.created_at = @afterAt AND u.id < @afterId))
    ORDER BY u.created_at DESC, u.id DESC LIMIT @take`).all({
    uploader: options.uploader ?? null, unused: options.unused ? 1 : 0, afterAt: options.after?.createdAt ?? null,
    afterId: options.after?.id ?? null, take: options.limit + 1,
  }) as (UploadRow & { uploader_username: string | null; use_count: number })[];
  const items = rows.slice(0, options.limit).map((row) => ({ ...toUpload(row), uploaderUsername: row.uploader_username, useCount: row.use_count }));
  const last = items.at(-1);
  return { items, next: rows.length > options.limit && last ? { createdAt: last.createdAt, id: last.id } : null };
}

/** The Images tab's summary (UPL-4). */
export function uploadSummary(db: Db): { count: number; totalBytes: number; unusedCount: number; unusedBytes: number } {
  return db.prepare(`SELECT count(*) AS count, coalesce(sum(size_bytes), 0) AS totalBytes,
      count(unused_since) AS unusedCount, coalesce(sum(CASE WHEN unused_since IS NOT NULL THEN size_bytes END), 0) AS unusedBytes
    FROM uploads`).get() as { count: number; totalBytes: number; unusedCount: number; unusedBytes: number };
}

/** One use of an upload, with the content it is in (UPL-4): an article, or an article's open proposed edit. */
export interface UploadUse {
  targetType: 'article' | 'revision';
  targetId: string;
  articleId: string;
  title: string;
  status: ArticleStatus;
  deleted: boolean;
  /** Who created the content: the article's author, or the proposed edit's (UPL-5). */
  authorId: string | null;
}

/** The uses of `uploadIds`, at most `limit` per upload, articles first. */
export function uploadUses(db: Db, uploadIds: readonly string[], limit = 20): Map<string, UploadUse[]> {
  const uses = new Map<string, UploadUse[]>();
  if (uploadIds.length === 0) return uses;
  const rows = db.prepare(`SELECT x.upload_id, x.target_type, x.target_id, x.article_id, a.title, a.status, a.deleted_at,
      CASE WHEN x.target_type = 'revision' THEN r.author_id ELSE a.author_id END AS author_id
    FROM upload_uses x JOIN articles a ON a.id = x.article_id
    LEFT JOIN article_revisions r ON x.target_type = 'revision' AND r.id = x.target_id
    WHERE x.upload_id IN (SELECT value FROM json_each(?))
    ORDER BY x.upload_id, x.target_type, a.title, x.target_id`).all(JSON.stringify(uploadIds)) as {
    upload_id: string; target_type: 'article' | 'revision'; target_id: string; article_id: string; title: string;
    status: ArticleStatus; deleted_at: string | null; author_id: string | null;
  }[];
  for (const row of rows) {
    const list = uses.get(row.upload_id) ?? [];
    if (list.length >= limit) continue;
    list.push({
      targetType: row.target_type, targetId: row.target_id, articleId: row.article_id, title: row.title, status: row.status,
      deleted: row.deleted_at !== null, authorId: row.author_id,
    });
    uses.set(row.upload_id, list);
  }
  return uses;
}

/**
 * Whether every use of an upload is in content `memberId` created (UPL-5): their own articles and their own proposed
 * edits, whatever their status.
 */
export function usedOnlyInContentOf(db: Db, uploadId: string, memberId: string): boolean {
  const row = db.prepare(`SELECT count(*) AS count FROM upload_uses x JOIN articles a ON a.id = x.article_id
    LEFT JOIN article_revisions r ON x.target_type = 'revision' AND r.id = x.target_id
    WHERE x.upload_id = ? AND (CASE WHEN x.target_type = 'revision' THEN r.author_id ELSE a.author_id END) IS NOT ?`)
    .get(uploadId, memberId) as { count: number };
  return row.count === 0;
}

/**
 * Deletes an upload whatever uses it (UPL-4, UPL-5), in one transaction: a cover that names it is emptied, which
 * changes that article's `version` and adds a `cover_removed` event; its uses go with it (ON DELETE CASCADE); stored text keeps its link (SEC-12).
 * Returns what was deleted, so the caller removes the file after the commit, or null when it is gone.
 */
export function deleteUpload(db: Db, id: string, actor: Omit<ArticleEventInput, 'action'>):
  { id: string; extension: UploadExtension; sizeBytes: number; mimeType: UploadMimeType; useCount: number } | null {
  assertDataWrite('deleteUpload()');
  return db.transaction(() => {
    const useCount = (db.prepare('SELECT count(*) AS count FROM upload_uses WHERE upload_id = ?').get(id) as { count: number }).count;
    const covers = (db.prepare('SELECT id FROM articles WHERE cover_upload_id = ?').all(id) as { id: string }[]).map((row) => row.id);
    db.prepare(`UPDATE articles SET cover_upload_id = NULL, cover_alt = '', version = version + 1, updated_at = ?
      WHERE cover_upload_id = ?`).run(now(), id);
    for (const articleId of covers) insertArticleEvent(db, articleId, { ...actor, action: 'cover_removed' });
    const row = db.prepare('DELETE FROM uploads WHERE id = ? RETURNING id, extension, size_bytes, mime_type').get(id) as
      { id: string; extension: UploadExtension; size_bytes: number; mime_type: UploadMimeType } | undefined;
    return row ? { id: row.id, extension: row.extension, sizeBytes: row.size_bytes, mimeType: row.mime_type, useCount } : null;
  })();
}

/**
 * Deletes every upload unused since before `before` (UPL-3), or every unused one with `before` null (UPL-4's
 * clean-up). The condition is in the `DELETE` itself (UPL-2); the caller removes exactly the files it returns.
 */
export function deleteUnusedUploads(db: Db, before: string | null): { id: string; extension: UploadExtension; sizeBytes: number }[] {
  assertDataWrite('deleteUnusedUploads()');
  return (db.prepare(`DELETE FROM uploads WHERE unused_since IS NOT NULL AND (? IS NULL OR unused_since < ?)
      AND NOT EXISTS (SELECT 1 FROM upload_uses x WHERE x.upload_id = uploads.id)
    RETURNING id, extension, size_bytes`).all(before, before) as { id: string; extension: UploadExtension; size_bytes: number }[])
    .map((row) => ({ id: row.id, extension: row.extension, sizeBytes: row.size_bytes }));
}

// ---------------------------------------------------------------- Discord outbox (#11, plan §7, DSC-4)

export type DiscordWebhook = 'announce' | 'staff';
export type DiscordEvent = 'published' | 'submitted' | 'revision' | 'deletion_request';

export interface OutboxRow {
  id: string;
  webhook: DiscordWebhook;
  event: DiscordEvent;
  articleId: string;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  nextAttemptAt: string;
  lastError: string;
  createdAt: string;
  updatedAt: string;
}

const OUTBOX_SELECT = `SELECT id, webhook, event, article_id AS articleId, status, attempts, next_attempt_at AS nextAttemptAt,
  last_error AS lastError, created_at AS createdAt, updated_at AS updatedAt FROM discord_outbox`;

/**
 * Queues a message in the event's own transaction. An article is announced once: a second announcement of it is
 * ignored (the partial unique index). Returns whether a row was added.
 */
export function insertOutbox(db: Db, message: { webhook: DiscordWebhook; event: DiscordEvent; articleId: string }): boolean {
  assertDataWrite('insertOutbox()');
  const at = now();
  return db.prepare(`INSERT INTO discord_outbox (id, webhook, event, article_id, status, attempts, next_attempt_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .run(randomUUID(), message.webhook, message.event, message.articleId, at, at, at).changes > 0;
}

/** Whether an article was ever queued for announcement, sent or not. */
export function wasAnnounced(db: Db, articleId: string): boolean {
  return db.prepare("SELECT 1 FROM discord_outbox WHERE webhook = 'announce' AND article_id = ?").get(articleId) !== undefined;
}

/** The pending messages of a webhook due at `at`, oldest first. */
export function dueOutbox(db: Db, webhook: DiscordWebhook, at: string, limit: number): OutboxRow[] {
  return db.prepare(`${OUTBOX_SELECT} WHERE status = 'pending' AND webhook = ? AND next_attempt_at <= ?
    ORDER BY next_attempt_at, created_at, id LIMIT ?`).all(webhook, at, limit) as OutboxRow[];
}

/** Drops a message that may no longer be sent (the check before sending, DSC-4). */
export function deleteOutbox(db: Db, id: string): void {
  assertDataWrite('deleteOutbox()');
  db.prepare('DELETE FROM discord_outbox WHERE id = ?').run(id);
}

/**
 * Claims a message before it is sent (DSC-4): counts the send and moves its next attempt to after the backoff, so a
 * result that cannot be recorded never makes the next run post an accepted message again at once.
 */
export function claimOutbox(db: Db, id: string, nextAttemptAt: string): void {
  assertDataWrite('claimOutbox()');
  db.prepare(`UPDATE discord_outbox SET attempts = attempts + 1, next_attempt_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'`)
    .run(nextAttemptAt, now(), id);
}

/** Records the result of a claimed send: `sent`, `pending` again (at the claim's next attempt unless given), or `failed`. */
export function recordOutboxAttempt(db: Db, id: string, result: { status: OutboxRow['status']; error: string; nextAttemptAt?: string }): void {
  assertDataWrite('recordOutboxAttempt()');
  db.prepare(`UPDATE discord_outbox SET status = ?, last_error = ?, next_attempt_at = coalesce(?, next_attempt_at), updated_at = ?
    WHERE id = ? AND status = 'pending'`).run(result.status, result.error, result.nextAttemptAt ?? null, now(), id);
}

/** Each webhook's messages by status (DSC-5). */
export function outboxCounts(db: Db): Record<DiscordWebhook, Record<OutboxRow['status'], number>> {
  const counts: Record<DiscordWebhook, Record<OutboxRow['status'], number>> = {
    announce: { pending: 0, sent: 0, failed: 0 }, staff: { pending: 0, sent: 0, failed: 0 },
  };
  const rows = db.prepare('SELECT webhook, status, count(*) AS n FROM discord_outbox GROUP BY webhook, status')
    .all() as { webhook: DiscordWebhook; status: OutboxRow['status']; n: number }[];
  for (const row of rows) counts[row.webhook][row.status] = row.n;
  return counts;
}

/** The latest failed messages, newest first, for the Discord tab: no text, only what and why (DSC-5). */
/** The latest messages given up, newest first, with their article's title for the Discord tab. */
export function failedOutbox(db: Db, limit: number): (OutboxRow & { articleTitle: string })[] {
  return db.prepare(`SELECT o.id, o.webhook, o.event, o.article_id AS articleId, o.status, o.attempts,
      o.next_attempt_at AS nextAttemptAt, o.last_error AS lastError, o.created_at AS createdAt, o.updated_at AS updatedAt,
      a.title AS articleTitle
    FROM discord_outbox o JOIN articles a ON a.id = o.article_id
    WHERE o.status = 'failed' ORDER BY o.updated_at DESC, o.id LIMIT ?`).all(limit) as (OutboxRow & { articleTitle: string })[];
}

/** Whether a webhook has messages waiting. */
export function hasPendingOutbox(db: Db, webhook: DiscordWebhook): boolean {
  return db.prepare("SELECT 1 FROM discord_outbox WHERE webhook = ? AND status = 'pending' LIMIT 1").get(webhook) !== undefined;
}

/** Gives up a webhook's waiting messages, e.g. once it is turned off (DSC-4). Returns how many. */
export function failWebhookOutbox(db: Db, webhook: DiscordWebhook, reason: string): number {
  assertDataWrite('failWebhookOutbox()');
  return db.prepare("UPDATE discord_outbox SET status = 'failed', last_error = ?, updated_at = ? WHERE webhook = ? AND status = 'pending'")
    .run(reason, now(), webhook).changes;
}

/** A restore stops every pending message of the restored data (DSC-4). Returns how many. */
export function failPendingOutbox(db: Db, reason: string): number {
  assertDataWrite('failPendingOutbox()');
  return db.prepare("UPDATE discord_outbox SET status = 'failed', last_error = ?, updated_at = ? WHERE status = 'pending'").run(reason, now()).changes;
}
