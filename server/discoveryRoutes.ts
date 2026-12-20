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
import { DEFAULT_SORT, defaultOrder } from '../src/lib/articleSort';
import type { ArticleSort, ListSort, SortOrder } from '../src/lib/articleSort';
import { isUuidV4 } from '../src/lib/validation';
import { readerLevel } from './articleRoutes';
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

/** The sort a request asks for (#55); `order` alone is refused, so a client never thinks it sorted. */
export function sortOf(query: { sort?: ArticleSort; order?: SortOrder }): ListSort | null {
  if (query.sort === undefined) {
    if (query.order !== undefined) throw new HttpError(400, 'invalid_request', 'The order needs a sort.');
    return null;
  }
  return { sort: query.sort, order: query.order ?? defaultOrder(query.sort) };
}

/** API-8: a search cursor, opaque to clients; it carries the sort, so a page never continues another sort's order. */
export const encodeSearchCursor = (sort: ListSort, position: repo.SortedPosition) =>
  Buffer.from(JSON.stringify([sort.sort, sort.order, position.pinned, position.key, position.id])).toString('base64url');

/** A page's cursor, or a `400` for one the server did not hand out or one of another sort (API-8). */
export function cursorOf(cursor: string | undefined, sort: ListSort): repo.SortedPosition | null {
  if (cursor === undefined) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(value) && value.length === 5 && value[0] === sort.sort && value[1] === sort.order
      && (value[2] === 0 || value[2] === 1) && typeof value[3] === 'string' && typeof value[4] === 'string' && isUuidV4(value[4])) {
      return { pinned: value[2], key: value[3], id: value[4] };
    }
  } catch {
    // An unreadable cursor is a wrong one.
  }
  throw new HttpError(400, 'invalid_request', 'The cursor is not valid.');
}

/**
 * A request's search filters, checked with the search form's rules (FE-6; `400 validation_failed` otherwise), or null
 * when the words hold not a single word: such a search finds nothing rather than everything. Search and the member
 * article list (#55) share it.
 */
export function articleFiltersOf(query: { q?: string; from?: string; to?: string; category?: string; civilization?: string }): repo.ArticleFilters | null {
  const { q = '', from = '', to = '', category = '', civilization = '' } = query;
  const errors = searchFilterErrors({ q, from, to, category, civilization });
  if (errors.length > 0) throw new HttpError(400, 'validation_failed', errors[0].message, errors);
  const match = ftsQuery(q);
  if (q.trim() && !match) return null;
  return { match, from: from.trim(), to: to.trim(), categoryId: category.trim().toLowerCase(), civilizationId: civilization.trim().toLowerCase() };
}

export function registerDiscoveryRoutes(fastify: FastifyInstance, context: AppContext): void {
  const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

  app.get('/api/articles/search', {
    config: { writesData: false },
    schema: {
      operationId: 'searchArticles', tags: ['articles'], security: SECURITY.viewer,
      summary: 'Searches the articles the reader may read by words, release dates, category and civilization: the pinned article first, then newest first or by the sort asked for.',
      querystring: ArticleSearchQuery,
      response: { 200: ArticleSearchSchema, ...errorResponses },
    },
  }, async (request) => {
    const sort = sortOf(request.query) ?? DEFAULT_SORT;
    const filters = articleFiltersOf(request.query);
    if (!filters) return { items: [], nextCursor: null, total: 0 };
    const page = repo.searchArticles(context.db, {
      level: readerLevel(request),
      filters,
      after: cursorOf(request.query.cursor, sort),
      limit: request.query.limit ?? setting(context, 'news.pageSize'),
      sort,
    });
    return { items: page.items, nextCursor: page.next ? encodeSearchCursor(sort, page.next) : null, total: page.total };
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
      level, filters: { authorId: id }, after: cursorOf(request.query.cursor, DEFAULT_SORT), limit: request.query.limit ?? setting(context, 'news.pageSize'), pinnedFirst: false,
    });
    return { author, items: page.items, nextCursor: page.next ? encodeSearchCursor(DEFAULT_SORT, page.next) : null };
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
