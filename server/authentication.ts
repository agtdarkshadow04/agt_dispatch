/**
 * The one authentication hook (AUTH-9, MEM-5). A route's mode comes from its path:
 * - `/api/admin/*` (except the Admin's sign-in): the Admin's session cookie only;
 * - `/api/member/*` (except the two sign-in routes, which need only the CSRF header): the member cookie only;
 * - `/api/articles*` (#7): `viewer`, the member cookie if a valid one is sent (never renewed), else a visitor, who
 *   reads level 0. A wrong or ended cookie is not an error there: the reader just reads as a visitor. The image
 *   route `/uploads/:name` (#9) is a viewer route too.
 * One cookie never grants the other, and a request carrying both is judged by the route's mode alone. Every
 * state-changing request to these routes needs the CSRF header (SEC-5). Handlers read `request.member` and never
 * inspect cookies.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AdminMember } from '../src/lib/api';
import { setAudit } from './audit';
import type { AppContext } from './context';
import { HttpError } from './http';
import { MemberAuthService } from './members';
import { hasValidSession, memberToken, memberTokenHash, requireCsrfHeader, setMemberCookie, tokenHash } from './session';

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in member on member routes (MEM-5). */
    member?: AdminMember;
    /** On viewer routes: the signed-in member, or null for a visitor (#7). */
    viewer?: AdminMember | null;
  }
}

/** Member routes that need only the CSRF header: the sign-ins (MEM-6, IAM-6). */
const MEMBER_SIGN_IN_ROUTES = new Set(['/api/member/login', '/api/member/iam/login']);

/** The image route (#9, SEC-9): `viewer`, so it never reads the Admin cookie and never answers `401` (MEM-5). */
export const UPLOAD_ROUTE = '/uploads/:name';

export type AuthMode = 'none' | 'csrf' | 'admin' | 'member' | 'viewer';

/** The authentication mode of a route path. */
export function authMode(route: string): AuthMode {
  if (route === '/api/admin/login' || MEMBER_SIGN_IN_ROUTES.has(route)) return 'csrf';
  if (route.startsWith('/api/admin/')) return 'admin';
  if (route.startsWith('/api/member/')) return 'member';
  if (route === '/api/articles' || route.startsWith('/api/articles/') || route.startsWith('/api/authors/') || route === UPLOAD_ROUTE) return 'viewer';
  return 'none';
}

const isWrite = (request: FastifyRequest) => request.method !== 'GET' && request.method !== 'HEAD';

export function registerAuthentication(app: FastifyInstance, context: AppContext): void {
  app.addHook('onRequest', async (request, reply) => {
    const route = request.routeOptions.url ?? request.url.split('?')[0];
    const mode = authMode(route);
    // The Admin's sign-in checks its own CSRF header and credentials (AUTH-9).
    if (mode === 'none' || route === '/api/admin/login') return;
    // Every write needs the CSRF header (SEC-5), a viewer route's included should one ever take a write.
    if (isWrite(request)) requireCsrfHeader(request);
    if (mode === 'viewer') {
      // The session is looked up without renewing it, and a visitor reads level 0. A route that needs a member
      // checks `request.viewer` itself.
      request.viewer = new MemberAuthService(context).session(memberTokenHash(request));
      if (request.viewer) setAudit(request, { actorType: 'member', actor: request.viewer.username });
      return;
    }
    if (mode === 'admin' && !hasValidSession(context, request)) {
      throw new HttpError(401, 'unauthorized', 'Sign in as the admin to continue.');
    }
    if (mode === 'member') {
      const token = memberToken(request);
      const found = new MemberAuthService(context).authenticate(token === null ? null : tokenHash(token));
      if (!found) throw new HttpError(401, 'unauthorized', 'Sign in to continue.');
      const { member, renewedUntil } = found;
      request.member = member;
      // MEM-11: a renewed remembered session sends its cookie again with the new Max-Age; the token stays the same.
      if (renewedUntil && token) setMemberCookie(context, request, reply, token, renewedUntil);
      // LOG-10: member requests name the member.
      setAudit(request, { actorType: 'member', actor: member.username });
    }
  });
}
