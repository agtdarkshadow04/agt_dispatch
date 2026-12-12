/** All SQL of the main database (SRV-4), parameterized. Every function that writes calls `assertDataWrite()` (BAK-8). */
import type { AdminMember, AuthSource, MemberRole, MemberSession, SecurityLevel } from '../src/lib/api';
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
  return { members: (db.prepare('SELECT count(*) AS n FROM members').get() as { n: number }).n };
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
