/**
 * AGT sign-in through AGT IAM (spec §9.5, #6), ported from the HTF Operations Log, with security levels (MEM-2). `IamClient` is the only code in the app
 * that makes an outbound request (IAM-2, the SEC-14 exception), and only to `iam.baseUrl` while `iam.enabled` is on.
 * It sends the traveller's name and password once (IAM-3), never stores, logs or returns them or AGT IAM's token
 * (IAM-9), and never retries.
 */
import { Type } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import type { IamStatus, MemberRole, SecurityLevel } from '../src/lib/api';
import { fieldError } from '../src/lib/errors';
import type { AppContext } from './context';
import { setting } from './context';
import { HttpError } from './http';

/** Whether AGT sign-in is on and configured (IAM-1). */
export function iamStatus(context: Pick<AppContext, 'config' | 'iamApiKey' | 'db'>, enabled?: boolean): IamStatus {
  const { iam } = context.config;
  const missing: IamStatus['missing'] = [];
  if (!iam.baseUrl) missing.push('baseUrl');
  if (!iam.appId) missing.push('appId');
  if (!context.iamApiKey) missing.push('apiKey');
  const on = enabled ?? setting(context as AppContext, 'iam.enabled');
  return { enabled: on, available: on && missing.length === 0, missing };
}

/** Where the operator sets a missing item (IAM-1). */
export const iamMissingName = (missing: IamStatus['missing'][number]): string =>
  missing === 'apiKey' ? 'AGT_DISPATCH_IAM_API_KEY' : `iam.${missing}`;

/** A traveller AGT IAM authenticated and authorized for this app (IAM-4). */
export interface IamTraveller {
  travellerId: string;
  /** Trimmed, at most 42 code points, not empty. */
  travellerName: string;
  /** `applicationAuthorization.permissionAssigned`, trimmed: the tier. */
  permission: string;
  /** The role `iam.roleMap` gives the tier, or `iam.defaultRole` (IAM-7). */
  role: MemberRole;
  /** `traveller.securityLevel` (MEM-2, IAM-4). */
  securityLevel: SecurityLevel;
  /** `metadata.expiresIn` in seconds, when readable. */
  expiresInSeconds?: number;
}

export interface IamVerifier {
  verify(travellerName: string, password: string): Promise<IamTraveller>;
}

export interface IamLog {
  error(message: string): void;
  warn(message: string): void;
}

/** The parts of the `200` answer the app reads (IAM-4); everything else is ignored. */
const VerifyResponse = Type.Object({
  authenticated: Type.Unknown(),
  verified: Type.Unknown(),
  traveller: Type.Optional(Type.Object({
    agtTravellerId: Type.Optional(Type.Unknown()),
    travellerName: Type.Optional(Type.Unknown()),
    securityLevel: Type.Optional(Type.Unknown()),
  })),
  applicationAuthorization: Type.Optional(Type.Object({
    requestedAppId: Type.Optional(Type.Unknown()),
    permissionAssigned: Type.Optional(Type.Unknown()),
    isAuthorized: Type.Optional(Type.Unknown()),
  })),
  metadata: Type.Optional(Type.Object({ expiresIn: Type.Optional(Type.Unknown()) })),
});

/** IAM-2: the most of an answer that is read. */
export const IAM_MAX_RESPONSE_BYTES = 64 * 1024;

const CREDENTIAL_CODES = new Set(['ERR_IDENTITY_NOT_FOUND', 'ERR_INVALID_CREDENTIALS']);
const UNAVAILABLE_CODES = new Set(['MISSING_APP_ID', 'UNAUTHORIZED_APP', 'INACTIVE_APP', 'INVALID_API_KEY']);

export function invalidCredentials(): HttpError {
  return new HttpError(401, 'invalid_credentials', 'The username or password is incorrect.');
}

export function iamUnavailable(): HttpError {
  return new HttpError(503, 'iam_unavailable', 'AGT sign-in is unavailable. Try again later or ask the administrator.');
}

export function iamDisabled(): HttpError {
  return new HttpError(403, 'iam_disabled', 'AGT sign-in is turned off.');
}

const badGateway = () => new HttpError(502, 'iam_bad_gateway', 'The AGT sign-in service answered unexpectedly. Try again later.');
const timedOut = () => new HttpError(504, 'iam_timeout', 'The AGT sign-in service did not answer in time. Try again later.');
const accessDenied = () => new HttpError(403, 'app_access_denied', 'Your AGT account is not authorized for AGT Dispatch.');

/**
 * IAM-4: the leading integer of `metadata.expiresIn` and its unit (`s`, `m`, `h`, `d`; none means seconds), so
 * `"86400s (24h)"` is 86400 seconds; a number is seconds. Anything else is ignored.
 */
export function parseExpiresIn(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
  if (typeof value !== 'string') return undefined;
  // The number, then its unit as a whole word: "86400s (24h)" reads 86400 seconds; "24 hours" cannot be read.
  const match = /^\s*(\d{1,9})([a-z]*)/i.exec(value);
  if (!match) return undefined;
  const unit = ({ '': 1, s: 1, m: 60, h: 3600, d: 86_400 } as Record<string, number | undefined>)[match[2].toLowerCase()];
  if (unit === undefined || /^\s*\d+\s+[a-z]/i.test(value)) return undefined;
  const seconds = Number(match[1]) * unit;
  return seconds > 0 ? seconds : undefined;
}

/** IAM-4: `traveller.securityLevel`, the string `"0"` to `"5"` or an integer 0–5; anything else is null. */
export function parseSecurityLevel(value: unknown): SecurityLevel | null {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 && value <= 5 ? value as SecurityLevel : null;
  if (typeof value === 'string' && /^[0-5]$/.test(value)) return Number(value) as SecurityLevel;
  return null;
}

/** IAM-5: the `error` field, only when it is an upper-case code. */
function upstreamCode(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const value = (body as Record<string, unknown>).error;
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : undefined;
}

/** `Retry-After` in seconds (1–3600), or 60 when IAM sends none or a date (IAM-5). */
function retryAfter(header: string | null): number {
  const seconds = header && /^\d{1,6}$/.test(header.trim()) ? Number(header.trim()) : 60;
  return Math.min(3600, Math.max(1, seconds));
}

class TooLarge extends Error {}

async function readBody(response: Response): Promise<{ json: unknown; ok: boolean }> {
  if (!response.body) return { json: undefined, ok: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > IAM_MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new TooLarge();
    }
    chunks.push(value);
  }
  try {
    return { json: JSON.parse(Buffer.concat(chunks).toString('utf8')), ok: true };
  } catch {
    return { json: undefined, ok: false };
  }
}

const isTimeout = (error: unknown) => error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

/** Calls `POST <iam.baseUrl>/api/v1/auth/verify` (IAM-3) and maps the answer to a traveller or an `HttpError` (IAM-5). */
export class IamClient implements IamVerifier {
  constructor(
    private readonly context: Pick<AppContext, 'config' | 'iamApiKey'>,
    private readonly log: IamLog,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async verify(travellerName: string, password: string): Promise<IamTraveller> {
    const { iam } = this.context.config;
    const apiKey = this.context.iamApiKey;
    if (!iam.baseUrl || !iam.appId || !apiKey) throw iamUnavailable();
    const url = new URL('api/v1/auth/verify', iam.baseUrl.endsWith('/') ? iam.baseUrl : `${iam.baseUrl}/`);

    let response: Response;
    let body: { json: unknown; ok: boolean };
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ identifier: travellerName, password, appId: iam.appId }),
        redirect: 'error',
        signal: AbortSignal.timeout(iam.timeoutSeconds * 1000),
      });
      body = await readBody(response);
    } catch (error) {
      if (isTimeout(error)) {
        this.log.error(`AGT IAM did not answer within ${iam.timeoutSeconds} seconds.`);
        throw timedOut();
      }
      if (error instanceof TooLarge) {
        this.log.error('AGT IAM sent an answer larger than 64 KiB.');
        throw badGateway();
      }
      this.log.error('AGT IAM could not be reached or closed the connection.');
      throw badGateway();
    }

    const code = upstreamCode(body.json);
    const { status } = response;
    if (status === 200) {
      if (!body.ok) {
        this.log.error('AGT IAM answered 200 with a body that is not JSON.');
        throw badGateway();
      }
      return this.traveller(body.json);
    }
    if (status === 401 && (code === undefined || CREDENTIAL_CODES.has(code))) throw invalidCredentials();
    if (status === 400 && code === 'INVALID_IDENTIFIER_FORMAT') {
      const error = fieldError('travellerName', 'email_not_allowed', 'The Traveller Name');
      throw new HttpError(400, 'validation_failed', error.message, [error]);
    }
    if (status === 400 && code === 'MISSING_APP_ID') {
      this.log.error('AGT IAM refused this app (400 MISSING_APP_ID): check iam.appId.');
      throw iamUnavailable();
    }
    if (status === 400) throw new HttpError(400, 'validation_failed', 'Enter your Traveller Name and password.');
    if ((status === 401 && code !== undefined && UNAVAILABLE_CODES.has(code)) || status === 403) {
      this.log.error(`AGT IAM refused this app (${status} ${code ?? 'without an error code'}): check iam.appId and the API key.`);
      throw iamUnavailable();
    }
    if (status === 429) {
      const seconds = retryAfter(response.headers.get('retry-after'));
      throw new HttpError(429, 'rate_limited', `Too many requests. Try again in ${seconds} seconds.`, undefined, { retryAfterSeconds: seconds });
    }
    this.log.error(`AGT IAM answered ${status}${code ? ` ${code}` : ''}.`);
    throw badGateway();
  }

  private traveller(body: unknown): IamTraveller {
    const { iam } = this.context.config;
    if (!Value.Check(VerifyResponse, body)) {
      this.log.error('AGT IAM sent a sign-in answer the app does not understand.');
      throw badGateway();
    }
    if (body.authenticated !== true || body.verified !== true) throw invalidCredentials();
    const authorization = body.applicationAuthorization;
    if (authorization?.requestedAppId !== undefined && authorization.requestedAppId !== iam.appId) {
      this.log.error('AGT IAM answered for a different App ID than iam.appId.');
      throw badGateway();
    }
    const permission = typeof authorization?.permissionAssigned === 'string' ? authorization.permissionAssigned.trim() : '';
    if (authorization?.isAuthorized !== true || !permission || permission.toUpperCase() === 'NOACCESS') throw accessDenied();
    const id = body.traveller?.agtTravellerId;
    const rawName = body.traveller?.travellerName;
    const name = typeof rawName === 'string' ? [...rawName.trim()].slice(0, 42).join('') : '';
    if (typeof id !== 'string' || id.length < 1 || [...id].length > 200 || !name) {
      this.log.error('AGT IAM sent a sign-in answer without a valid traveller ID or name.');
      throw badGateway();
    }
    const securityLevel = parseSecurityLevel(body.traveller?.securityLevel);
    if (securityLevel === null) {
      this.log.error('AGT IAM sent a sign-in answer without a valid security level.');
      throw badGateway();
    }
    return {
      travellerId: id,
      travellerName: name,
      permission,
      role: iam.roleMap[permission] ?? iam.defaultRole,
      securityLevel,
      expiresInSeconds: parseExpiresIn(body.metadata?.expiresIn),
    };
  }
}
