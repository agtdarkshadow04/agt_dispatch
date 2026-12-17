/**
 * Discovery (#10, docs/PLAN.md §6): search, author pages, statistics and the Atom feed.
 *
 * Search, author pages and statistics are `viewer` routes (`server/authentication.ts`), like the other reading
 * routes: a visitor reads level 0, a member their own security level, and every result and count covers only the
 * articles the reader may read (`READABLE`). The Atom feed carries level-0 articles only, whoever asks.
 */
import type { FastifyInstance } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import { ftsQuery, searchFilterErrors } from '../src/lib/articleSearch';
import { isUuidV4 } from '../src/lib/validation';
import { decodeArticleCursor, encodeArticleCursor, readerLevel } from './articleRoutes';
import { ATOM_ENTRIES, atomFeed } from './atomFeed';
import type { AppContext } from './context';
import { setting } from './context';
import { HttpError } from './http';
import { SECURITY, errorResponses } from './openapi';
import * as repo from './repository';
import { ArticleSearchQuery, ArticleSearchSchema, ArticleStatsSchema, AuthorPageQuery, AuthorPageSchema, SearchChoicesSchema, binaryResponse } from './schemas';

/** How many civilizations and authors the statistics list; the rest are counted in `distinct`. */
export const STATS_TOP = 50;

const IdParams = Type.Object({ id: Type.String({ maxLength: 64 }) }, { additionalProperties: false });

/** A page's cursor, or a `400` for one the server did not hand out (API-8). */
function cursorOf(cursor: string | undefined): repo.ArticlePosition | null {
  if (cursor === undefined) return null;
  const position = decodeArticleCursor(cursor);
  if (!position || position.id === '') throw new HttpError(400, 'invalid_request', 'The cursor is not valid.');
  return position;
}

export function registerDiscoveryRoutes(fastify: FastifyInstance, context: AppContext): void {
  const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

  app.get('/api/articles/search', {
    config: { writesData: false },
    schema: {
      operationId: 'searchArticles', tags: ['articles'], security: SECURITY.viewer,
      summary: 'Searches the articles the reader may read by words, release dates, category and civilization, newest first.',
      querystring: ArticleSearchQuery,
      response: { 200: ArticleSearchSchema, ...errorResponses },
    },
  }, async (request) => {
    const { q = '', from = '', to = '', category = '', civilization = '' } = request.query;
    const errors = searchFilterErrors({ q, from, to, category, civilization });
    if (errors.length > 0) throw new HttpError(400, 'validation_failed', errors[0].message, errors);
    const match = ftsQuery(q);
    // Text without a single word finds nothing rather than everything.
    if (q.trim() && !match) return { items: [], nextCursor: null, total: 0 };
    const page = repo.searchArticles(context.db, {
      level: readerLevel(request),
      filters: { match, from: from.trim(), to: to.trim(), categoryId: category.trim().toLowerCase(), civilizationId: civilization.trim().toLowerCase() },
      after: cursorOf(request.query.cursor),
      limit: request.query.limit ?? setting(context, 'news.pageSize'),
    });
    return { items: page.items, nextCursor: page.next ? encodeArticleCursor(page.next) : null, total: page.total };
  });

  app.get('/api/articles/search-choices', {
    config: { writesData: false },
    schema: {
      operationId: 'getSearchChoices', tags: ['articles'], security: SECURITY.viewer,
      summary: 'Lists the categories and civilizations the search form offers: every one with an article the reader may read.',
      response: { 200: SearchChoicesSchema, ...errorResponses },
    },
  }, async (request) => repo.searchChoices(context.db, readerLevel(request)));

  app.get('/api/articles/stats', {
    config: { writesData: false },
    schema: {
      operationId: 'getArticleStats', tags: ['articles'], security: SECURITY.viewer,
      summary: 'Counts the articles the reader may read per release month, category, civilization and author.',
      response: { 200: ArticleStatsSchema, ...errorResponses },
    },
  }, async (request) => repo.articleStats(context.db, readerLevel(request), STATS_TOP));

  app.get('/api/authors/:id', {
    config: { writesData: false },
    schema: {
      operationId: 'getAuthorPage', tags: ['articles'], security: SECURITY.viewer,
      summary: 'Returns a member\'s author page: their name and the articles of theirs the reader may read, newest first; 404 when there are none.',
      params: IdParams,
      querystring: AuthorPageQuery,
      response: { 200: AuthorPageSchema, ...errorResponses },
    },
  }, async (request) => {
    const id = request.params.id.toLowerCase();
    const level = readerLevel(request);
    const author = isUuidV4(id) ? repo.authorRecord(context.db, id, level) : null;
    if (!author) throw new HttpError(404, 'not_found', 'Author not found.');
    const page = repo.searchArticles(context.db, {
      level, filters: { authorId: id }, after: cursorOf(request.query.cursor), limit: request.query.limit ?? setting(context, 'news.pageSize'),
    });
    return { author, items: page.items, nextCursor: page.next ? encodeArticleCursor(page.next) : null };
  });

  // Absolute links need the app's public address, so without `site.publicUrl` there is no feed (as the HTF
  // Operations Log's). Built on every request; never cached (SEC-3, the default).
  app.get('/api/articles.atom', {
    config: { writesData: false },
    schema: {
      operationId: 'getArticlesAtom', tags: ['articles'], security: SECURITY.public,
      summary: `Returns an Atom feed of the ${ATOM_ENTRIES} most recently published level-0 articles, newest first, linked on site.publicUrl (404 while it is not set).`,
      response: { 200: binaryResponse('An Atom 1.0 feed (RFC 4287) in UTF-8.', ['application/atom+xml']), ...errorResponses },
    },
  }, async (_request, reply) => {
    const publicUrl = context.config.publicUrl;
    if (!publicUrl) throw new HttpError(404, 'not_found', 'The Atom feed needs site.publicUrl in config.yaml.');
    const xml = atomFeed({
      title: setting(context, 'site.title'), publicUrl, articles: repo.feedArticles(context.db, ATOM_ENTRIES), now: new Date().toISOString(),
    });
    reply.header('Content-Type', 'application/atom+xml; charset=utf-8');
    // A buffer is sent as it is; the response schema only documents it.
    return reply.send(Buffer.from(xml, 'utf8') as unknown as string);
  });
}
