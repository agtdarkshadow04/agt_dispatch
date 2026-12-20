/**
 * The routes of writing and review (#8, docs/PLAN.md §3, §4, §6): the members' `/api/member/articles*` and the
 * Admin's Articles tab, `/api/admin/articles*`. The authentication hook requires the member or the Admin session
 * and the CSRF header on writes; `ArticleService` decides who may do what.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { TSchema } from '@sinclair/typebox';
import { roleAtLeast } from '../src/lib/api';
import { ArticleService } from './articleWorkflow';
import type { ArticleActor } from './articleWorkflow';
import { setAudit } from './audit';
import { articleFiltersOf, cursorOf, encodeSearchCursor, sortOf } from './discoveryRoutes';
import type { AppContext } from './context';
import { SECURITY, errorResponses } from './openapi';
import { HttpError } from './http';
import { LIST_STATUS_CONDITIONS, getAdmin, listCivilizations, similarArticles } from './repository';
import type { ListStatus } from './repository';
import { setting } from './context';
import { DEFAULT_SORT } from '../src/lib/articleSort';
import {
  AdminArticleListQuery, AdminArticlePageSchema, ArticleApproveSchema, ArticleCountsSchema, ArticleCreateSchema, ArticleNoteSchema,
  ArticleReplaceSchema, ArticleVersionQuery, ArticleVersionSchema, CivilizationListSchema, DeletionRequestBodySchema, IdParams, ManagedArticleListQuery,
  ManagedArticlePageSchema, ManagedArticleResultSchema, ManagedArticleSchema, NoContent, RevisionActionSchema, RevisionProposeSchema,
  SimilarArticlesQuery, SimilarArticlesSchema,
} from './schemas';

const memberActor = (request: FastifyRequest): ArticleActor & { kind: 'member' } => ({ kind: 'member', member: request.member! });

/** LOG-14: the article's ID and status, and changed field names; never its text, notes or reasons. */
const audited = (request: FastifyRequest, article: { id: string; status: string; deletedAt?: string | null }, details: Record<string, unknown> = {}) =>
  setAudit(request, { targetType: 'article', targetId: article.id, details: { status: article.deletedAt ? 'deleted' : article.status, ...details } });

type Body = { version: number; note?: string };
type Handler = (service: ArticleService, actor: ArticleActor, id: string, body: Record<string, unknown>) => ReturnType<ArticleService['get']>;

interface Action {
  path: string;
  operation: string;
  summary: string;
  body: TSchema;
  handler: Handler;
  /** Members only: the Admin never edits content, decides revisions or requests deletion (plan §3). */
  memberOnly?: boolean;
}

const note = (body: Record<string, unknown>) => (body as Body).note;
const version = (body: Record<string, unknown>) => (body as Body).version;

/** The status-changing actions, `POST …/articles/{id}/<path>`; the member and the Admin routes share them. */
const ACTIONS: Action[] = [
  { path: 'submit', operation: 'submitArticle', summary: 'Submits an article for review (its author).', body: ArticleVersionSchema, memberOnly: true,
    handler: (service, actor, id, body) => service.submit(actor, id, version(body)) },
  { path: 'withdraw', operation: 'withdrawArticle', summary: 'Takes a submitted or changes-requested article back to a draft (its author).', body: ArticleVersionSchema, memberOnly: true,
    handler: (service, actor, id, body) => service.withdraw(actor, id, version(body)) },
  { path: 'redraft', operation: 'redraftArticle', summary: 'Turns a rejected article into a draft to revise it (its author).', body: ArticleVersionSchema, memberOnly: true,
    handler: (service, actor, id, body) => service.redraft(actor, id, version(body)) },
  { path: 'approve', operation: 'approveArticle', summary: 'Approves an article with its final level, release date, category, civilization and Announce on Discord: published at once, or scheduled.', body: ArticleApproveSchema,
    handler: (service, actor, id, body) => {
      const { version: at, ...approval } = body as { version: number; securityLevel: number; releaseDate: string; categoryId: string; civilizationId: string | null; announce: boolean };
      return service.approve(actor, id, at, approval);
    } },
  { path: 'request-changes', operation: 'requestArticleChanges', summary: 'Sends a submitted article back to its author with a note.', body: ArticleNoteSchema,
    handler: (service, actor, id, body) => service.requestChanges(actor, id, version(body), note(body)) },
  { path: 'reject', operation: 'rejectArticle', summary: 'Rejects a submitted article, with an optional note.', body: ArticleNoteSchema,
    handler: (service, actor, id, body) => service.reject(actor, id, version(body), note(body)) },
  { path: 'publish-now', operation: 'publishArticleNow', summary: 'Publishes a scheduled article now, released today.', body: ArticleVersionSchema,
    handler: (service, actor, id, body) => service.publishNow(actor, id, version(body)) },
  { path: 'unschedule', operation: 'unscheduleArticle', summary: 'Puts a scheduled article back in the review queue.', body: ArticleVersionSchema,
    handler: (service, actor, id, body) => service.unschedule(actor, id, version(body)) },
  { path: 'unpublish', operation: 'unpublishArticle', summary: 'Takes a published article down, with an optional note.', body: ArticleNoteSchema,
    handler: (service, actor, id, body) => service.unpublish(actor, id, version(body), note(body)) },
  { path: 'republish', operation: 'republishArticle', summary: 'Publishes an unpublished article again (never announced again).', body: ArticleVersionSchema,
    handler: (service, actor, id, body) => service.republish(actor, id, version(body)) },
  { path: 'pin', operation: 'pinArticle', summary: 'Pins a published level-0 article to the top of the front page, unpinning the one before.', body: ArticleVersionSchema,
    handler: (service, actor, id, body) => service.pin(actor, id, version(body)) },
  { path: 'unpin', operation: 'unpinArticle', summary: 'Unpins the pinned article.', body: ArticleVersionSchema,
    handler: (service, actor, id, body) => service.unpin(actor, id, version(body)) },
  { path: 'delete', operation: 'deleteArticle', summary: 'Deletes an article: hidden at once, restorable from the Deleted list for 30 days.', body: ArticleNoteSchema,
    handler: (service, actor, id, body) => service.delete(actor, id, version(body), note(body)) },
  { path: 'restore', operation: 'restoreArticle', summary: 'Restores a deleted article from the Deleted list.', body: ArticleVersionSchema,
    handler: (service, actor, id, body) => service.restore(actor, id, version(body)) },
  { path: 'request-deletion', operation: 'requestArticleDeletion', summary: 'Asks Chief Editors and the Admin to delete one\'s own approved article.', body: DeletionRequestBodySchema, memberOnly: true,
    handler: (service, actor, id, body) => service.requestDeletion(actor as ArticleActor & { kind: 'member' }, id, version(body), (body as { reason?: string }).reason) },
  { path: 'accept-deletion', operation: 'acceptArticleDeletion', summary: 'Accepts an article\'s deletion request and deletes it.', body: ArticleNoteSchema,
    handler: (service, actor, id, body) => service.acceptDeletion(actor, id, version(body), note(body)) },
  { path: 'decline-deletion', operation: 'declineArticleDeletion', summary: 'Declines an article\'s deletion request, with an optional note.', body: ArticleNoteSchema,
    handler: (service, actor, id, body) => service.declineDeletion(actor, id, version(body), note(body)) },
];

type RevisionBody = { revisionVersion: number; note?: string };

/** The decisions on a proposed edit, `POST /api/member/articles/{id}/revision/<path>` (members only). */
const REVISION_ACTIONS: Action[] = [
  { path: 'accept', operation: 'acceptArticleRevision', summary: 'Applies a proposed edit to the published article (Editors).', body: RevisionActionSchema,
    handler: (service, actor, id, body) => service.acceptRevision(actor, id, (body as RevisionBody).revisionVersion) },
  { path: 'request-changes', operation: 'requestArticleRevisionChanges', summary: 'Sends a proposed edit back to its author with a note (Editors).', body: RevisionActionSchema,
    handler: (service, actor, id, body) => service.requestRevisionChanges(actor, id, (body as RevisionBody).revisionVersion, (body as RevisionBody).note) },
  { path: 'reject', operation: 'rejectArticleRevision', summary: 'Rejects a proposed edit, with an optional note (Editors).', body: RevisionActionSchema,
    handler: (service, actor, id, body) => service.rejectRevision(actor, id, (body as RevisionBody).revisionVersion, (body as RevisionBody).note) },
  { path: 'withdraw', operation: 'withdrawArticleRevision', summary: 'Takes back one\'s own proposed edit.', body: RevisionActionSchema,
    handler: (service, actor, id, body) => service.withdrawRevision(actor, id, (body as RevisionBody).revisionVersion) },
];

export function registerArticleWriteRoutes(fastify: FastifyInstance, context: AppContext): void {
  const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
  const service = () => new ArticleService(context);

  // ------------------------------------------------------------------ members

  app.get('/api/member/articles', {
    config: { writesData: false },
    schema: {
      operationId: 'listManagedArticles', tags: ['writing'], security: SECURITY.memberRead,
      summary: 'Lists the caller\'s own articles, the review queue, the deletion requests, the Deleted list, all articles or the filtered article list, at or below the caller\'s level, in the scope\'s order or the sort asked for.',
      querystring: ManagedArticleListQuery,
      response: { 200: ManagedArticlePageSchema, ...errorResponses },
    },
  }, async (request) => {
    const { scope = 'mine', statuses, author, q, from, to, category, civilization, ...query } = request.query;
    const sort = sortOf(query);
    if (scope !== 'list') {
      if ([statuses, author, q, from, to, category, civilization].some((value) => value !== undefined)) {
        throw new HttpError(400, 'invalid_request', 'Only the list scope takes statuses, author and search filters.');
      }
      return service().list(memberActor(request), scope, { ...query, sort });
    }
    if (query.status !== undefined) throw new HttpError(400, 'invalid_request', 'Only the all scope takes a status.');
    const listSort = sort ?? DEFAULT_SORT;
    const after = cursorOf(query.cursor, listSort);
    const filters = articleFiltersOf({ q, from, to, category, civilization });
    const names = statuses === undefined ? [] : [...new Set(statuses.split(','))];
    if (names.some((name) => !Object.hasOwn(LIST_STATUS_CONDITIONS, name))) {
      throw new HttpError(400, 'invalid_request', 'An unknown status.');
    }
    // Words without a single word find nothing rather than everything (as search).
    if (!filters) return { items: [], nextCursor: null, total: 0 };
    const page = service().filteredList(memberActor(request), {
      statuses: names as ListStatus[], mine: author === 'me', filters, sort: listSort, after, limit: query.limit ?? setting(context, 'news.pageSize'),
    });
    return { items: page.items, nextCursor: page.next ? encodeSearchCursor(listSort, page.next) : null, total: page.total };
  });

  app.get('/api/member/articles/counts', {
    config: { writesData: false },
    schema: {
      operationId: 'getArticleCounts', tags: ['writing'], security: SECURITY.memberRead,
      summary: 'Counts what waits for the caller: their articles sent back, and the queues their role handles.',
      response: { 200: ArticleCountsSchema, ...errorResponses },
    },
  }, async (request) => service().counts(request.member!));

  app.get('/api/member/articles/similar', {
    config: { writesData: false },
    schema: {
      operationId: 'findSimilarArticles', tags: ['writing'], security: SECURITY.memberRead,
      summary: 'Lists the articles the caller can see with a title and release date, so the Markdown import can flag likely duplicates (Reporters and above).',
      querystring: SimilarArticlesQuery,
      response: { 200: SimilarArticlesSchema, ...errorResponses },
    },
  }, async (request) => {
    const member = request.member!;
    if (!roleAtLeast(member.role, 'Reporter')) throw new HttpError(403, 'forbidden', 'Only writers import articles.');
    return { items: similarArticles(context.db, { authorId: member.id, maxLevel: member.securityLevel, ...request.query }) };
  });

  app.get('/api/member/civilizations', {
    config: { writesData: false },
    schema: {
      operationId: 'listSelectedCivilizations', tags: ['writing'], security: SECURITY.memberRead,
      summary: 'Lists the civilizations the article form offers: the Admin\'s selection, in name order (Reporters and above).',
      response: { 200: CivilizationListSchema, ...errorResponses },
    },
  }, async (request) => {
    if (!roleAtLeast(request.member!.role, 'Reporter')) throw new HttpError(403, 'forbidden', 'Only writers use the article form.');
    return { items: listCivilizations(context.db, true).map(({ id, name }) => ({ id, name })) };
  });

  app.post('/api/member/articles', {
    config: { writesData: true },
    schema: {
      operationId: 'createArticle', tags: ['writing'], security: SECURITY.memberWrite,
      summary: 'Creates a draft of the caller\'s own (Reporters and above).',
      body: ArticleCreateSchema,
      response: { 201: ManagedArticleResultSchema, ...errorResponses },
    },
  }, async (request, reply) => {
    const article = service().create(memberActor(request), request.body);
    audited(request, article);
    return reply.status(201).send({ article, notices: [] });
  });

  app.get('/api/member/articles/:id', {
    config: { writesData: false },
    schema: {
      operationId: 'getManagedArticle', tags: ['writing'], security: SECURITY.memberRead,
      summary: 'Returns an article in any status that the caller may see, with its history and the caller\'s allowed actions.',
      params: IdParams,
      response: { 200: ManagedArticleSchema, ...errorResponses },
    },
  }, async (request) => service().get(memberActor(request), request.params.id));

  app.put('/api/member/articles/:id', {
    config: { writesData: true },
    schema: {
      operationId: 'replaceArticle', tags: ['writing'], security: SECURITY.memberWrite,
      summary: 'Replaces an article\'s fields at its version: the author until approval, Editors once approved, in place.',
      params: IdParams,
      body: ArticleReplaceSchema,
      response: { 200: ManagedArticleResultSchema, ...errorResponses },
    },
  }, async (request) => {
    const { version: at, ...fields } = request.body;
    const { article, changed } = service().update(memberActor(request), request.params.id, at, fields);
    audited(request, article, { changed });
    return { article, notices: [] };
  });

  app.delete('/api/member/articles/:id', {
    config: { writesData: true },
    schema: {
      operationId: 'discardArticle', tags: ['writing'], security: SECURITY.memberWrite,
      summary: 'Deletes one\'s own draft, changes-requested or rejected article for good, with its history (its author).',
      params: IdParams,
      querystring: ArticleVersionQuery,
      response: { 204: NoContent, ...errorResponses },
    },
  }, async (request, reply) => {
    const record = service().discard(memberActor(request), request.params.id, request.query.version);
    setAudit(request, { targetType: 'article', targetId: record.id, details: { status: record.status, discarded: true } });
    return reply.status(204).send(null);
  });

  app.put('/api/member/articles/:id/revision', {
    config: { writesData: true },
    schema: {
      operationId: 'proposeArticleRevision', tags: ['writing'], security: SECURITY.memberWrite,
      summary: 'Proposes an edit of one\'s own published article, or replaces the open one; it waits for an Editor (Reporters).',
      params: IdParams,
      body: RevisionProposeSchema,
      response: { 200: ManagedArticleResultSchema, ...errorResponses },
    },
  }, async (request) => {
    const { version: at, revisionVersion, ...fields } = request.body;
    const { article, changed } = service().propose(memberActor(request), request.params.id, at, revisionVersion, fields);
    audited(request, article, { revision: true, changed });
    return { article, notices: [] };
  });

  for (const action of REVISION_ACTIONS) {
    app.post(`/api/member/articles/:id/revision/${action.path}`, {
      config: { writesData: true },
      schema: {
        operationId: action.operation, tags: ['writing'], security: SECURITY.memberWrite, summary: action.summary,
        params: IdParams, body: action.body,
        response: { 200: ManagedArticleResultSchema, ...errorResponses },
      },
    }, async (request) => {
      const article = action.handler(service(), memberActor(request), (request.params as { id: string }).id, request.body as Record<string, unknown>);
      audited(request, article, { revision: action.path });
      return { article, notices: [] };
    });
  }

  for (const action of ACTIONS) {
    app.post(`/api/member/articles/:id/${action.path}`, {
      config: { writesData: true },
      schema: {
        operationId: action.operation, tags: ['writing'], security: SECURITY.memberWrite, summary: action.summary,
        params: IdParams, body: action.body,
        response: { 200: ManagedArticleResultSchema, ...errorResponses },
      },
    }, async (request) => {
      const article = action.handler(service(), memberActor(request), (request.params as { id: string }).id, request.body as Record<string, unknown>);
      audited(request, article, { action: action.path });
      return { article, notices: [] };
    });
  }

  // ------------------------------------------------------------------ the Admin's Articles tab (plan §3)

  const adminActor = (): ArticleActor & { kind: 'admin' } => ({ kind: 'admin', username: getAdmin(context.db)?.username ?? 'admin' });

  app.get('/api/admin/articles', {
    config: { writesData: false },
    schema: {
      operationId: 'listAdminArticles', tags: ['writing'], security: SECURITY.adminRead,
      summary: 'Lists every article but drafts, at every level, or one status, the review queue, the deletion requests or the Deleted list.',
      querystring: AdminArticleListQuery,
      response: { 200: AdminArticlePageSchema, ...errorResponses },
    },
  }, async (request) => {
    const { filter, ...query } = request.query;
    return service().listForAdmin(adminActor(), filter ?? null, query);
  });

  app.get('/api/admin/articles/:id', {
    config: { writesData: false },
    schema: {
      operationId: 'getAdminArticle', tags: ['writing'], security: SECURITY.adminRead,
      summary: 'Returns any article but a draft, with its history and the Admin\'s allowed actions.',
      params: IdParams,
      response: { 200: ManagedArticleSchema, ...errorResponses },
    },
  }, async (request) => service().get(adminActor(), request.params.id));

  for (const action of ACTIONS.filter((candidate) => !candidate.memberOnly)) {
    app.post(`/api/admin/articles/:id/${action.path}`, {
      config: { writesData: true },
      schema: {
        operationId: `admin${action.operation[0].toUpperCase()}${action.operation.slice(1)}`, tags: ['writing'],
        security: SECURITY.adminWrite, summary: action.summary.replace(/\.$/, ' (the Admin).'),
        params: IdParams, body: action.body,
        response: { 200: ManagedArticleResultSchema, ...errorResponses },
      },
    }, async (request) => {
      const article = action.handler(service(), adminActor(), (request.params as { id: string }).id, request.body as Record<string, unknown>);
      audited(request, article, { action: action.path });
      return { article, notices: [] };
    });
  }
}
