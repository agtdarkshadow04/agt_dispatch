/**
 * The one authentication hook (AUTH-9). Admin routes need the Admin's session cookie, and every state-changing admin
 * request the CSRF header (SEC-5). Member routes (spec §9.4) join this hook with member accounts (#6).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from './context';
import { HttpError } from './http';
import { hasValidSession, requireCsrfHeader } from './session';

const isWrite = (request: FastifyRequest) => request.method !== 'GET' && request.method !== 'HEAD';

export function registerAuthentication(app: FastifyInstance, context: AppContext): void {
  app.addHook('onRequest', async (request) => {
    const route = request.routeOptions.url ?? request.url.split('?')[0];
    if (route.startsWith('/api/admin/')) {
      // Admin sign-in checks its own CSRF header and credentials (AUTH-9).
      if (route === '/api/admin/login') return;
      if (isWrite(request)) requireCsrfHeader(request);
      if (!hasValidSession(context, request)) throw new HttpError(401, 'unauthorized', 'Sign in as the admin to continue.');
    }
  });
}
