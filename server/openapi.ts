/**
 * OpenAPI 3.1 document generated from the route schemas (AGT web app spec
 * API-10..13). Registered before any route so @fastify/swagger sees them all.
 * The document is served at GET /api/openapi.json.
 */
import fastifySwagger from '@fastify/swagger';
import type { FastifyInstance, FastifySchema } from 'fastify';
import { CSRF_HEADER, MEMBER_SESSION_COOKIE, SESSION_COOKIE } from './session';
import { ErrorBodySchema } from './schemas';

declare module 'fastify' {
  interface FastifyInstance {
    /** Every /api/ route registered on the app (HEAD excluded); used by the OpenAPI completeness test. */
    apiRoutes: { method: string; url: string; hidden: boolean; audit: boolean }[];
  }
  interface FastifyContextConfig {
    /**
     * Documentation-only schema of a multipart/form-data body. Fastify cannot
     * validate multipart bodies with a schema (the handler reads the parts),
     * so it is added to the OpenAPI document only.
     */
    multipartBody?: { readonly [key: string]: unknown };
  }
}

/** Security requirements, as used in route schemas. */
export const SECURITY = {
  /** Anonymous; no cookie or header needed. */
  public: [],
  /** Anonymous, but the CSRF header is required (first-run setup and login). */
  csrf: [{ csrfHeader: [] }],
  /** Admin reads: a valid session cookie. */
  adminRead: [{ sessionCookie: [] }],
  /** Admin writes: a valid session cookie and the CSRF header. */
  adminWrite: [{ sessionCookie: [], csrfHeader: [] }],
  /** Member reads: a valid member session cookie (MEM-10). */
  memberRead: [{ memberSessionCookie: [] }],
  /** Reading articles (#7): anonymous, or with the member session cookie to read at the member's level. */
  viewer: [{}, { memberSessionCookie: [] }],
  /** Member writes: a valid member session cookie and the CSRF header. */
  memberWrite: [{ memberSessionCookie: [], csrfHeader: [] }],
} as const;

/** The `default` response every operation declares: the shared error body. */
export const errorResponses = { default: ErrorBodySchema };

export async function registerOpenApi(app: FastifyInstance, version: string): Promise<void> {
  const apiRoutes: FastifyInstance['apiRoutes'] = [];
  app.decorate('apiRoutes', apiRoutes);
  app.addHook('onRoute', (route) => {
    if (!route.url.startsWith('/api/')) return;
    for (const method of ([] as string[]).concat(route.method)) {
      if (method !== 'HEAD') {
        apiRoutes.push({ method, url: route.url, hidden: route.schema?.hide === true, audit: route.config?.audit === true });
      }
    }
  });

  await app.register(fastifySwagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'AGT Dispatch API',
        version,
        description:
          'REST API of the self-hosted AGT Dispatch. Admin routes need the session cookie set by /api/admin/login, '
          + 'member routes the member session cookie set by /api/member/login or /api/member/iam/login; '
          + `state-changing admin, member, setup and sign-in requests also need the \`${CSRF_HEADER}: 1\` header. `
          + 'Errors use the ErrorBody shape. Server messages are English.',
      },
      tags: [
        { name: 'public', description: 'Anonymous reads.' },
        { name: 'articles', description: 'Reading articles, each at or below the reader\'s security level, and categories.' },
        { name: 'writing', description: 'Writing and review: drafts, the review queue, approval, proposed edits, deletion (members and the Admin).' },
        { name: 'images', description: 'Uploaded images: the Admin\'s Images tab and members\' own images (spec §7.4).' },
        { name: 'auth', description: 'First-run setup, admin sign-in, and members\' sign-in, session and password.' },
        { name: 'discord', description: 'Discord announcements and staff messages: the Admin\'s Discord tab (spec §10.9).' },
        { name: 'civilizations', description: 'The civilization list: the Admin\'s Civilizations tab and the directory sync (spec §10.10).' },
        { name: 'members', description: 'The Admin\'s Members tab: member accounts and AGT sign-in\'s status.' },
        { name: 'admin', description: 'Admin account and dashboard settings.' },
        { name: 'backup', description: 'Backup and restore.' },
        { name: 'logs', description: 'Server log and audit log. Audit entries can be read and exported, never changed.' },
      ],
      components: {
        securitySchemes: {
          sessionCookie: { type: 'apiKey', in: 'cookie', name: SESSION_COOKIE },
          memberSessionCookie: { type: 'apiKey', in: 'cookie', name: MEMBER_SESSION_COOKIE },
          csrfHeader: { type: 'apiKey', in: 'header', name: CSRF_HEADER, description: 'Must be "1".' },
        },
      },
    },
    transform: ({ schema, url, route }) => {
      const multipartBody = route.config?.multipartBody;
      if (!multipartBody) return { schema, url };
      const documented: FastifySchema = { ...schema, body: multipartBody, consumes: ['multipart/form-data'] };
      return { schema: documented, url };
    },
  });

  app.get('/api/openapi.json', { config: { writesData: false }, schema: { hide: true } }, async () => app.swagger());
}
