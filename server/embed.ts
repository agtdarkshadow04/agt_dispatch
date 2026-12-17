/**
 * The embed (#12, plan §8, spec §10.11): the one page other sites may frame, on the origins `embed.allowedOrigins`
 * lists, and its one API read. The read is public (`auth: 'none'`): it never reads a cookie and always reads at level
 * 0, so the embed shows only what a visitor may read, whoever looks at it (EMB-1). `app.ts` serves the page at
 * `/embed` and sets its framing headers with `embedContentSecurityPolicy()` (EMB-2).
 */
import type { FastifyInstance } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { EMBED_DEFAULT_COUNT } from '../src/lib/embed';
import { fieldError } from '../src/lib/errors';
import { isUuidV4 } from '../src/lib/validation';
import type { AppContext } from './context';
import { HttpError } from './http';
import { SECURITY, errorResponses } from './openapi';
import * as repo from './repository';
import { EmbedHeadlinesQuery, EmbedHeadlinesSchema } from './schemas';

/** The path of the embed page (EMB-1): the only response whose `frame-ancestors` may differ from `'none'`. */
export const EMBED_PATH = '/embed';

/** The Content-Security-Policy of the `/embed` document: SEC-1's, with `frame-ancestors` naming the allowed origins. */
export function embedContentSecurityPolicy(policy: string, origins: readonly string[]): string {
  return policy.replace("frame-ancestors 'none'", `frame-ancestors ${origins.join(' ')}`);
}

export function registerEmbedRoutes(appInstance: FastifyInstance, context: AppContext): void {
  const app = appInstance.withTypeProvider<TypeBoxTypeProvider>();

  app.get('/api/embed/headlines', {
    config: { writesData: false },
    schema: {
      operationId: 'listEmbedHeadlines', tags: ['public'], security: SECURITY.public,
      summary: 'Lists the newest level-0 articles for the embed, by release date, in one category or all (EMB-1). Never reads a cookie.',
      querystring: EmbedHeadlinesQuery,
      response: { 200: EmbedHeadlinesSchema, ...errorResponses },
    },
  }, async (request) => {
    const raw = (request.query.category ?? '').trim().toLowerCase();
    if (raw && !isUuidV4(raw)) {
      const error = fieldError('category', 'invalid_format', 'The category');
      throw new HttpError(400, 'validation_failed', error.message, [error]);
    }
    const category = raw ? repo.getCategory(context.db, raw) : null;
    return {
      items: repo.embedHeadlines(context.db, request.query.count ?? EMBED_DEFAULT_COUNT, category?.id ?? null),
      category: category ? { id: category.id, name: category.name } : null,
    };
  });
}
