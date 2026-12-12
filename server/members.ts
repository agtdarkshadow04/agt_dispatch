/**
 * Member accounts (#6, spec §9.4) and AGT sign-in (§9.5), ported from the HTF Operations Log: sign-in, sessions with
 * Remember me (MEM-11) and the password change (`MemberAuthService`), and the Admin's Members tab
 * (`AdminMemberService`). Anything that ends a member's access ends their sessions in the same transaction (AUTH-4).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { AdminMember, MemberRole, MemberSession, SecurityLevel } from '../src/lib/api';
import { fieldError } from '../src/lib/errors';
import type { FieldError } from '../src/lib/errors';
import { isUuidV4 } from '../src/lib/validation';
import {
  displayNameError, errorsOf, iamCredentialError, memberUsernameError, newPasswordError, normalizeMemberUsername,
} from '../src/lib/validation';
import type { AppContext } from './context';
import { setting } from './context';
import { HttpError } from './http';
import { iamDisabled, iamStatus, iamUnavailable, invalidCredentials } from './iam';
import type { IamTraveller, IamVerifier } from './iam';
import { checkMemberPassword, hashPassword } from './passwords';
import * as repo from './repository';
import { tokenHash } from './session';

export interface MemberSessionResult {
  token: string;
  expiresAt: Date;
  member: MemberSession;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Whether a remembered session renews now (MEM-11): once less than `rememberMeDays` − r remains, where r is the
 * smaller of one day and half of `rememberMeDays`, so it renews at most about once a day.
 */
export function rememberedSessionRenews(expiresAt: Date, rememberMeDays: number, now = Date.now()): boolean {
  const days = rememberMeDays * DAY_MS;
  return expiresAt.getTime() - now < days - Math.min(DAY_MS, days / 2);
}

export interface RememberMeValues { enabled: boolean; days: number }

/** The effective Remember me settings (CFG-7, MEM-11). */
export const rememberMeValues = (context: AppContext): RememberMeValues =>
  ({ enabled: setting(context, 'session.rememberMe'), days: setting(context, 'session.rememberMeDays') });

/**
 * MEM-11's turning-down rules for the effective values, when they change (or at startup, without `before`, which
 * covers `config.yaml`): once it is off, no session stays remembered (local ones end within `session.ttlHours`, AGT
 * ones end); once the days are lower, no remembered session lasts longer than the new number of days from now.
 * Only session rows change, so this is not a data write (BAK-8).
 */
export function applyRememberMeLimits(context: AppContext, before?: RememberMeValues): void {
  const now = rememberMeValues(context);
  if (!now.enabled) {
    if (!before || before.enabled) repo.endRememberedSessions(context.db, context.config.sessionTtlHours);
  } else if (!before || now.days < before.days) {
    repo.capRememberedSessions(context.db, now.days);
  }
}

/** A member session as the authentication hook sees it; `renewedUntil` when MEM-11 renewed it, so the cookie goes again. */
export interface AuthenticatedMember {
  member: AdminMember;
  renewedUntil?: Date;
}

function validation(errors: FieldError[]): never {
  throw new HttpError(400, 'validation_failed', errors[0].message, errors);
}

const managedByIam = () => new HttpError(409, 'managed_by_iam', 'AGT IAM manages this member: only activate, deactivate or delete them here.');
const notFound = () => new HttpError(404, 'not_found', 'The member does not exist.');

/** A hash no password matches, checked when there is no local hash, so timing does not tell (MEM-3). */
let dummyHash: Promise<string> | null = null;
const dummy = () => (dummyHash ??= hashPassword(randomBytes(16).toString('hex')));

export class MemberAuthService {
  constructor(private readonly context: AppContext) {}

  /** `session.rememberMeDays` when the member asked to be remembered and Remember me is on (MEM-11). */
  private rememberDays(rememberMe: boolean): number | undefined {
    if (!rememberMe || !setting(this.context, 'session.rememberMe')) return undefined;
    return setting(this.context, 'session.rememberMeDays');
  }

  /**
   * A new session (AUTH-8, MEM-4): `maxSeconds` shortens it to AGT IAM's own expiry (IAM-7); a remembered one ends
   * at the later of `rememberDays` and that, so ticking the box never shortens it (MEM-11).
   */
  private newSession(member: AdminMember, rememberDays: number | undefined, maxSeconds?: number): MemberSessionResult {
    const token = randomBytes(32).toString('base64url');
    const ttlMs = Math.min(this.context.config.sessionTtlHours * HOUR_MS, maxSeconds === undefined ? Infinity : maxSeconds * 1000);
    const lifetime = rememberDays === undefined ? ttlMs : Math.max(ttlMs, rememberDays * DAY_MS);
    const expiresAt = new Date(Date.now() + lifetime);
    repo.insertMemberSession(this.context.db, tokenHash(token), member.id, expiresAt, rememberDays !== undefined);
    return { token, expiresAt, member: repo.toMemberSession(member) };
  }

  /**
   * A local sign-in (MEM-3). Only a session row is written, so this is not a data write (MEM-6). A wrong username, a
   * wrong password, a deactivated member and an AGT member all get the same 401, after checking a hash.
   */
  async login(username: string, password: string, log: FastifyBaseLogger, rememberMe = false): Promise<MemberSessionResult> {
    const normalized = normalizeMemberUsername(username);
    const found = normalized.length <= 64 ? repo.localMemberCredentials(this.context.db, { username: normalized }) : null;
    const ok = await checkMemberPassword(log, password, found?.passwordHash ?? await dummy());
    if (!found || !ok || !found.member.isActive) throw invalidCredentials();
    return this.newSession(found.member, this.rememberDays(rememberMe));
  }

  /**
   * The active member of a session token; an AGT member's only while AGT sign-in is available (IAM-8). Renews a local
   * member's remembered session once it is due (MEM-11); an AGT member's is never renewed. Renewing writes only the
   * session row, so it is not a data write (BAK-8).
   */
  authenticate(hash: string | null): AuthenticatedMember | null {
    if (hash === null) return null;
    const found = repo.memberForSession(this.context.db, hash);
    if (!found) return null;
    const { member } = found;
    if (member.authSource === 'agt_iam' && !iamStatus(this.context).available) return null;
    if (!found.remembered || member.authSource !== 'local') return { member };
    const days = this.rememberDays(true);
    const expiresAt = new Date(found.expiresAt);
    if (days === undefined || !rememberedSessionRenews(expiresAt, days)) return { member };
    const renewedUntil = new Date(Math.max(expiresAt.getTime(), Date.now() + days * DAY_MS));
    repo.setMemberSessionExpiry(this.context.db, hash, renewedUntil);
    return { member, renewedUntil };
  }

  /** The active member of a session token, without renewing it. */
  session(hash: string | null): AdminMember | null {
    if (hash === null) return null;
    const found = repo.memberForSession(this.context.db, hash);
    if (!found) return null;
    if (found.member.authSource === 'agt_iam' && !iamStatus(this.context).available) return null;
    return found.member;
  }

  /**
   * IAM-6 steps 1 and 2, before the data write and outside the write lock (the route's `prepare`): AGT sign-in must
   * be on and available, then AGT IAM is asked. The password goes only there.
   */
  async verifyIam(travellerName: string, password: string, iam: IamVerifier): Promise<IamTraveller> {
    // The shared rule (FE-6): 1–42 code points, no control characters; never trimmed.
    const problems = errorsOf(iamCredentialError(travellerName, 'travellerName'), iamCredentialError(password, 'password'));
    if (problems.length > 0) validation(problems);
    const status = iamStatus(this.context);
    if (!status.enabled) throw iamDisabled();
    if (!status.available) throw iamUnavailable();
    return iam.verify(travellerName, password);
  }

  /**
   * IAM-6 steps 3 and 4, inside the data write: creates the AGT member or refreshes their name, tier, role and
   * security level (a changed role or level ends their other sessions, IAM-7), then starts a session that ends no
   * later than AGT IAM's, or at its MEM-11 expiry when remembered. A deactivated member is refused and nothing
   * changes.
   */
  completeIamLogin(traveller: IamTraveller, rememberMe = false): MemberSessionResult {
    if (!iamStatus(this.context).available) throw iamUnavailable();
    return this.context.db.transaction(() => {
      const existing = repo.iamMember(this.context.db, traveller.travellerId);
      if (existing && !existing.isActive) throw invalidCredentials();
      const member = repo.upsertIamMember(this.context.db, existing?.id ?? randomUUID(), traveller, existing !== null);
      if (existing && (existing.role !== member.role || existing.securityLevel !== member.securityLevel)) {
        repo.deleteMemberSessions(this.context.db, member.id);
      }
      return this.newSession(member, this.rememberDays(rememberMe), traveller.expiresInSeconds);
    })();
  }

  /** Ends the current session, or with `allDevices` every session of its member (MEM-11). */
  logout(hash: string | null, allDevices = false): void {
    if (hash === null) return;
    const found = allDevices ? repo.memberForSession(this.context.db, hash) : null;
    if (found) repo.deleteMemberSessions(this.context.db, found.member.id);
    else repo.deleteMemberSession(this.context.db, hash);
  }

  /**
   * A local member changes their own password (MEM-6): needs the current one and ends every other session of theirs
   * (AUTH-4); the current one stays, still remembered if it was (MEM-11). An AGT member gets `409 managed_by_iam`.
   */
  async changePassword(member: AdminMember, currentHash: string, currentPassword: string, password: string, log: FastifyBaseLogger): Promise<AdminMember> {
    if (member.authSource !== 'local') throw managedByIam();
    const found = repo.localMemberCredentials(this.context.db, { id: member.id });
    if (!found || !(await checkMemberPassword(log, currentPassword, found.passwordHash))) throw invalidCredentials();
    const problems = errorsOf(newPasswordError(password));
    if (problems.length > 0) validation(problems);
    const passwordHash = await hashPassword(password);
    this.context.db.transaction(() => {
      repo.updateMemberPassword(this.context.db, member.id, passwordHash);
      repo.deleteMemberSessions(this.context.db, member.id, currentHash);
    })();
    return repo.getMember(this.context.db, member.id)!;
  }
}

/** API-8: the members list's opaque cursor. */
export const encodeMemberCursor = (position: repo.MemberPagePosition) =>
  Buffer.from(JSON.stringify([position.createdAt, position.id])).toString('base64url');

export function decodeMemberCursor(cursor: string): repo.MemberPagePosition | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'string' && isUuidV4(value[1])) {
      return { createdAt: value[0], id: value[1] };
    }
  } catch {
    // An unreadable cursor is a wrong one.
  }
  return null;
}

/** `securityLevel` is 0–5: the route's schema checks it. */
export interface MemberInput { username: string; displayName: string; role: MemberRole; securityLevel?: number; password: string }
export interface MemberUpdate { displayName: string; role: MemberRole; securityLevel: number; isActive: boolean }

const nameTaken = () => fieldError('displayName', 'duplicate', 'The display name');

/** The Admin's Members tab (MEM-7). There is no self-registration. */
export class AdminMemberService {
  constructor(private readonly context: AppContext) {}

  list(query: { limit?: number; cursor?: string; q?: string }) {
    const after = query.cursor === undefined ? null : decodeMemberCursor(query.cursor);
    if (query.cursor !== undefined && after === null) throw new HttpError(400, 'invalid_request', 'The cursor is invalid.');
    const page = repo.listMembers(this.context.db, { limit: query.limit ?? 50, after, search: (query.q ?? '').trim() });
    const last = page.members.at(-1);
    return { items: page.members, nextCursor: page.more && last ? encodeMemberCursor({ createdAt: last.createdAt, id: last.id }) : null };
  }

  get(id: string): AdminMember {
    const member = isUuidV4(id) ? repo.getMember(this.context.db, id.toLowerCase()) : null;
    if (!member) throw notFound();
    return member;
  }

  async create(input: MemberInput): Promise<AdminMember> {
    const username = normalizeMemberUsername(input.username);
    const problems = errorsOf(memberUsernameError(input.username), displayNameError(input.displayName), newPasswordError(input.password));
    if (problems.every((problem) => problem.field !== 'username') && repo.memberUsernameTaken(this.context.db, username)) {
      problems.push(fieldError('username', 'duplicate', 'The username'));
    }
    if (problems.every((problem) => problem.field !== 'displayName') && repo.memberNameTaken(this.context.db, input.displayName)) {
      problems.push(nameTaken());
    }
    if (problems.length > 0) validation(problems);
    const passwordHash = await hashPassword(input.password);
    return repo.insertLocalMember(this.context.db, {
      id: randomUUID(), username, displayName: input.displayName.trim(), role: input.role, securityLevel: (input.securityLevel ?? 0) as SecurityLevel, passwordHash,
    });
  }

  /**
   * Replaces the display name, role, security level and active flag. A role or level change or a deactivation ends
   * the member's sessions in the same transaction (AUTH-4, MEM-7). AGT IAM owns an AGT member's name, role and
   * level: only the active flag may change (IAM-8, `409 managed_by_iam`).
   */
  replace(id: string, input: MemberUpdate): { member: AdminMember; changed: string[] } {
    const current = this.get(id);
    const iam = current.authSource === 'agt_iam';
    const next = {
      displayName: iam ? input.displayName : input.displayName.trim(), role: input.role, securityLevel: input.securityLevel as SecurityLevel, isActive: input.isActive,
    };
    const changed = (['displayName', 'role', 'securityLevel', 'isActive'] as const).filter((key) => current[key] !== next[key]);
    if (iam && changed.some((key) => key !== 'isActive')) throw managedByIam();
    if (!iam) {
      const problems = errorsOf(displayNameError(input.displayName));
      if (problems.length === 0 && changed.includes('displayName') && repo.memberNameTaken(this.context.db, next.displayName, current.id)) {
        problems.push(nameTaken());
      }
      if (problems.length > 0) validation(problems);
    }
    const member = this.context.db.transaction(() => {
      const updated = repo.updateMember(this.context.db, current.id, next);
      if (changed.includes('role') || changed.includes('securityLevel') || !next.isActive) repo.deleteMemberSessions(this.context.db, current.id);
      return updated;
    })();
    return { member, changed };
  }

  /** Sets a local member's password and ends their sessions (AUTH-4); `409 managed_by_iam` for an AGT member. */
  async setPassword(id: string, password: string): Promise<AdminMember> {
    const member = this.get(id);
    if (member.authSource !== 'local') throw managedByIam();
    const problems = errorsOf(newPasswordError(password));
    if (problems.length > 0) validation(problems);
    const passwordHash = await hashPassword(password);
    this.context.db.transaction(() => {
      repo.updateMemberPassword(this.context.db, member.id, passwordHash);
      repo.deleteMemberSessions(this.context.db, member.id);
    })();
    return this.get(member.id);
  }

  /** Deletes a member and their sessions; their articles stay, with their name as text (docs/PLAN.md §3). */
  delete(id: string): AdminMember {
    const member = this.get(id);
    repo.deleteMember(this.context.db, member.id);
    return member;
  }

  /** Signs a member out on every device without deactivating them (MEM-11); AGT members too. Not a data write. */
  logout(id: string): { member: AdminMember; ended: number } {
    const member = this.get(id);
    return { member, ended: repo.deleteMemberSessions(this.context.db, member.id) };
  }
}
