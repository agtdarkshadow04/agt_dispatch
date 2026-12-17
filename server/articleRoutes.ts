/**
 * Reading articles and managing categories (#7, docs/PLAN.md §5.3, §6, §9).
 *
 * The article routes are `viewer` routes (`server/authentication.ts`): a visitor reads level 0, a signed-in member
 * reads at their own security level. An article above it, or one that is not published, is invisible everywhere:
 * lists leave it out and `GET /api/articles/{id}` answers `404 not_found`, exactly as for an ID that does not exist.
 * Only Chief Editors manage categories (`403 forbidden` otherwise; the server decides, not the UI).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import { roleAtLeast } from '../src/lib/api';
import type { AdminMember } from '../src/lib/api';
import { daysBefore, isIsoDate, utcToday } from '../src/lib/articles';
import { fieldError } from '../src/lib/errors';
import { categoryNameError, civilizationNameError, isUuidV4 } from '../src/lib/validation';
import { setAudit } from './audit';
import type { AppContext } from './context';
import { setting } from './context';
import { HttpError } from './http';
import { SECURITY, errorResponses } from './openapi';
import * as repo from './repository';
import {
  ArticlePageSchema, ArticleSchema, CategoryCreateSchema, CategoryListSchema, CategoryOrderSchema, CategoryReplaceSchema,
  CategoryResultSchema, CivilizationCreateSchema, CivilizationResultSchema, FrontPageSchema, ManagedCategoryListSchema,
  ManualCivilizationListSchema, NoContent, OlderArticlesQuery,
} from './schemas';
import { deleteCivilization } from './civilizations';

const IdParams = Type.Object({ id: Type.String({ maxLength: 64 }) }, { additionalProperties: false });

const notFound = () => new HttpError(404, 'not_found', 'Article not found.');
const categoryNotFound = () => new HttpError(404, 'not_found', 'Category not found.');

/** The security level the request reads at: the member's own, or 0 for a visitor (plan §3). */
export const readerLevel = (request: FastifyRequest): number => request.viewer?.securityLevel ?? 0;

/** The first release date the front page covers: the last `news.frontPageDays` days, today included (plan §6). */
export const frontPageSince = (days: number, today = utcToday()): string => daysBefore(today, days - 1);

/** API-8: the older-articles cursor, opaque to clients. */
export const encodeArticleCursor = (position: repo.ArticlePosition) =>
  Buffer.from(JSON.stringify([position.releaseDate, position.id])).toString('base64url');

export function decodeArticleCursor(cursor: string): repo.ArticlePosition | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    // An empty ID is the start of a day (`ArticlePosition`): the front page hands that out when it was not cut short.
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && isIsoDate(value[0])
      && typeof value[1] === 'string' && (value[1] === '' || isUuidV4(value[1]))) {
      return { releaseDate: value[0], id: value[1] };
    }
  } catch {
    // An unreadable cursor is a wrong one.
  }
  return null;
}

function requireChiefEditor(request: FastifyRequest): AdminMember {
  const member = request.member;
  if (!member || !roleAtLeast(member.role, 'Chief Editor')) {
    throw new HttpError(403, 'forbidden', 'Only Chief Editors manage categories and civilizations added by hand.');
  }
  return member;
}

function validation(errors: ReturnType<typeof fieldError>[]): never {
  throw new HttpError(400, 'validation_failed', errors[0].message, errors);
}

/** The trimmed name, or a validation error: the shared rule, then unique ignoring case. */
function checkedName(context: AppContext, raw: string, exceptId?: string): string {
  const problem = categoryNameError(raw);
  if (problem) validation([problem]);
  const name = raw.trim();
  if (repo.categoryNameTaken(context.db, name, exceptId)) validation([fieldError('name', 'duplicate', 'The name')]);
  return name;
}

export function registerArticleRoutes(fastify: FastifyInstance, context: AppContext): void {
  const app = fastify.withTypeProvider<TypeBoxTypeProvider>();

  // ------------------------------------------------------------------ reading (plan §6)

  app.get('/api/articles/front-page', {
    config: { writesData: false },
    schema: {
      operationId: 'getFrontPage', tags: ['articles'], security: SECURITY.viewer,
      summary: 'Returns the pinned article and the articles released in the last news.frontPageDays days, newest first.',
      response: { 200: FrontPageSchema, ...errorResponses },
    },
  }, async (request) => {
    const since = frontPageSince(setting(context, 'news.frontPageDays'));
    const { pinned, articles, older } = repo.frontPageArticles(context.db, readerLevel(request), since);
    return { pinned, articles, since, olderCursor: older ? encodeArticleCursor(older) : null };
  });

  app.get('/api/articles/older', {
    config: { writesData: false },
    schema: {
      operationId: 'listOlderArticles', tags: ['articles'], security: SECURITY.viewer,
      summary: 'Pages through the articles after the front page\'s, newest first, from its olderCursor.',
      querystring: OlderArticlesQuery,
      response: { 200: ArticlePageSchema, ...errorResponses },
    },
  }, async (request) => {
    const after = decodeArticleCursor(request.query.cursor);
    if (!after) throw new HttpError(400, 'invalid_request', 'The cursor is not valid.');
    const limit = request.query.limit ?? setting(context, 'news.pageSize');
    const page = repo.olderArticles(context.db, { level: readerLevel(request), after, limit });
    return { items: page.items, nextCursor: page.next ? encodeArticleCursor(page.next) : null };
  });

  app.get('/api/articles/:id', {
    config: { writesData: false },
    schema: {
      operationId: 'getArticle', tags: ['articles'], security: SECURITY.viewer,
      summary: 'Returns one published article the reader may read; 404 for any other.',
      params: IdParams,
      response: { 200: ArticleSchema, ...errorResponses },
    },
  }, async (request) => {
    const id = request.params.id.toLowerCase();
    if (!isUuidV4(id)) throw notFound();
    const article = repo.readableArticle(context.db, id, readerLevel(request));
    if (!article) throw notFound();
    return article;
  });

  app.get('/api/categories', {
    config: { writesData: false },
    schema: {
      operationId: 'listCategories', tags: ['articles'], security: SECURITY.public,
      summary: 'Lists the active categories in their order.',
      response: { 200: CategoryListSchema, ...errorResponses },
    },
  }, async () => ({ items: repo.listCategories(context.db, true) }));

  // ------------------------------------------------------------------ categories (Chief Editors, plan §5.3)

  app.get('/api/member/categories', {
    config: { writesData: false },
    schema: {
      operationId: 'listManagedCategories', tags: ['articles'], security: SECURITY.memberRead,
      summary: 'Lists every category, retired ones included, with versions and article counts (Chief Editors).',
      response: { 200: ManagedCategoryListSchema, ...errorResponses },
    },
  }, async (request) => {
    requireChiefEditor(request);
    return { items: repo.listManagedCategories(context.db) };
  });

  app.post('/api/member/categories', {
    config: { writesData: true },
    schema: {
      operationId: 'createCategory', tags: ['articles'], security: SECURITY.memberWrite,
      summary: 'Adds an active category at the end of the order (Chief Editors).',
      body: CategoryCreateSchema,
      response: { 201: CategoryResultSchema, ...errorResponses },
    },
  }, async (request, reply) => {
    requireChiefEditor(request);
    const name = checkedName(context, request.body.name);
    const id = repo.insertCategory(context.db, name);
    setAudit(request, { targetType: 'category', targetId: id, details: { name } });
    reply.code(201);
    return { category: repo.getManagedCategory(context.db, id)!, notices: [] };
  });

  // A civilization the directory lacks, added by hand (plan §2, §5.3): offered at once, and a sync never touches it.
  app.post('/api/member/civilizations', {
    config: { writesData: true },
    schema: {
      operationId: 'createCivilization', tags: ['articles'], security: SECURITY.memberWrite,
      summary: 'Adds a civilization by hand, offered in the article form at once (Chief Editors).',
      description: 'A name an offered civilization already has, ignoring case, is refused with the field code `duplicate`; '
        + 'one the list has but does not offer, with `not_offered`: the Admin selects it in the Civilizations tab.',
      body: CivilizationCreateSchema,
      response: { 201: CivilizationResultSchema, ...errorResponses },
    },
  }, async (request, reply) => {
    requireChiefEditor(request);
    const problem = civilizationNameError(request.body.name);
    if (problem) validation([problem]);
    const name = request.body.name.trim();
    const existing = repo.civilizationWithName(context.db, name);
    if (existing) {
      validation([existing.selected
        ? fieldError('name', 'duplicate', 'The name')
        : fieldError('name', 'not_offered', 'The civilization is on the list but not offered: the Admin selects it')]);
    }
    const id = repo.insertManualCivilization(context.db, name);
    setAudit(request, { targetType: 'civilization', targetId: id, details: { name } });
    reply.code(201);
    return { civilization: { id, name }, notices: [] };
  });

  app.get('/api/member/civilizations/manual', {
    config: { writesData: false },
    schema: {
      operationId: 'listManualCivilizations', tags: ['articles'], security: SECURITY.memberRead,
      summary: 'Lists the civilizations added by hand, with whether they are offered and whether an article names them (Chief Editors).',
      response: { 200: ManualCivilizationListSchema, ...errorResponses },
    },
  }, async (request) => {
    requireChiefEditor(request);
    return { items: repo.manualCivilizations(context.db) };
  });

  app.delete('/api/member/civilizations/:id', {
    config: { writesData: true },
    schema: {
      operationId: 'deleteCivilization', tags: ['articles'], security: SECURITY.memberWrite,
      summary: 'Deletes a civilization added by hand that no article names, such as a mistyped one (Chief Editors).',
      description: '`409 civilization_from_directory` for an entry of the directory (the Admin clears it instead), '
        + '`409 civilization_in_use` while an article of any status names it.',
      params: IdParams,
      response: { 204: NoContent, ...errorResponses },
    },
  }, async (request, reply) => {
    requireChiefEditor(request);
    deleteCivilization(context, request, request.params.id);
    return reply.status(204).send(null);
  });

  // Registered before `/:id` so the static path wins (Fastify prefers static segments anyway).
  app.put('/api/member/categories/order', {
    config: { writesData: true },
    schema: {
      operationId: 'reorderCategories', tags: ['articles'], security: SECURITY.memberWrite,
      summary: 'Puts the categories in a new order; the list must hold every category once (Chief Editors).',
      body: CategoryOrderSchema,
      response: { 200: ManagedCategoryListSchema, ...errorResponses },
    },
  }, async (request) => {
    requireChiefEditor(request);
    const ids = request.body.ids.map((id) => id.toLowerCase());
    const current = repo.listManagedCategories(context.db).map((category) => category.id);
    const complete = ids.length === current.length && new Set(ids).size === ids.length
      && ids.every((id) => current.includes(id));
    if (!complete) throw new HttpError(409, 'conflict', 'The categories changed: reload them and try again.');
    repo.reorderCategories(context.db, ids);
    setAudit(request, { targetType: 'category', details: { reordered: ids.length } });
    return { items: repo.listManagedCategories(context.db) };
  });

  app.put('/api/member/categories/:id', {
    config: { writesData: true },
    schema: {
      operationId: 'replaceCategory', tags: ['articles'], security: SECURITY.memberWrite,
      summary: 'Renames, retires or restores a category at its version (Chief Editors).',
      params: IdParams,
      body: CategoryReplaceSchema,
      response: { 200: CategoryResultSchema, ...errorResponses },
    },
  }, async (request) => {
    requireChiefEditor(request);
    const id = request.params.id.toLowerCase();
    const existing = isUuidV4(id) ? repo.getManagedCategory(context.db, id) : null;
    if (!existing) throw categoryNotFound();
    const name = checkedName(context, request.body.name, id);
    const { active, version } = request.body;
    if (!repo.updateCategory(context.db, id, version, { name, active })) {
      throw new HttpError(409, 'conflict', 'Someone else changed this category: reload it and try again.');
    }
    const changed = [...(name !== existing.name ? ['name'] : []), ...(active !== existing.active ? ['active'] : [])];
    setAudit(request, { targetType: 'category', targetId: id, details: { name, changed } });
    return { category: repo.getManagedCategory(context.db, id)!, notices: [] };
  });
}
