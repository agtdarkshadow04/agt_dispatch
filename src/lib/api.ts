/** Shapes of the JSON API shared by the server and the browser. */
import type { ErrorParams, FieldError } from './errors';

/** What the public pages need from the settings (CFG-10). */
export interface PublicSettings {
  siteTitle: string;
  supportUrl: string;
  /** The address visitors use (`site.publicUrl`, config file only), or null when unset (CFG-10). */
  publicUrl: string | null;
  /** AGT sign-in (IAM-1): `signIn` while it is available; `url` is `iam.baseUrl` then (IAM-10). */
  iam: { signIn: boolean; url?: string };
  /** Remember me (MEM-11): whether members may stay signed in on a device, and for how many days. */
  rememberMe: { enabled: boolean; days: number };
  /** Images (UPL-5): whether members manage their own uploads, and the largest image they may upload. */
  uploads: { membersManage: boolean; maxImageBytes: number };
  /** The sites that may frame the embed (`embed.allowedOrigins`): `['*']` for any, `[]` for none (EMB-2, #36). */
  embedOrigins: string[];
}

// ------------------------------------------------------------------ members (spec §9.4, #6)

/** Member roles, least powerful first (MEM-1, docs/PLAN.md §3). */
export const MEMBER_ROLES = ['Reader', 'Reporter', 'Editor', 'Chief Editor'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const isMemberRole = (value: unknown): value is MemberRole => (MEMBER_ROLES as readonly unknown[]).includes(value);

/** True when `role` is `minimum` or more powerful. The server authorizes every member route with it (MEM-1). */
export function roleAtLeast(role: MemberRole, minimum: MemberRole): boolean {
  return MEMBER_ROLES.indexOf(role) >= MEMBER_ROLES.indexOf(minimum);
}

/** AGT security levels (MEM-2): a member at level N reads content at level N or below; visitors read level 0. */
export const SECURITY_LEVELS = [0, 1, 2, 3, 4, 5] as const;
export type SecurityLevel = (typeof SECURITY_LEVELS)[number];

export const isSecurityLevel = (value: unknown): value is SecurityLevel => (SECURITY_LEVELS as readonly unknown[]).includes(value);

export type AuthSource = 'local' | 'agt_iam';

/** The signed-in member (MEM-6). An AGT member's `username` is their Traveller Name. */
export interface MemberSession {
  id: string;
  username: string;
  /** The byline (docs/PLAN.md §3): set by the Admin for a local member, the Traveller Name for an AGT member. */
  displayName: string;
  role: MemberRole;
  securityLevel: SecurityLevel;
  authSource: AuthSource;
}

/** A member as the Admin sees them (MEM-7). */
export interface AdminMember extends MemberSession {
  isActive: boolean;
  /** AGT members only (IAM-7). */
  agtTravellerId: string | null;
  iamPermission: string | null;
  createdAt: string;
  updatedAt: string;
}

/** AGT sign-in's status for the Admin (IAM-1). */
export interface IamStatus {
  enabled: boolean;
  available: boolean;
  missing: ('baseUrl' | 'appId' | 'apiKey')[];
}

/** One Discord webhook's status for the Admin (DSC-1, DSC-5). */
export interface DiscordWebhookStatus {
  name: 'announce' | 'staff';
  enabled: boolean;
  available: boolean;
  missing: ('webhookUrl' | 'publicUrl')[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ApiErrorBody {
  error: string;
  message: string;
  fields?: FieldError[];
  /** Values the message needs, e.g. `{ retryAfterSeconds }` for `maintenance` (API-6). */
  params?: ErrorParams;
}
