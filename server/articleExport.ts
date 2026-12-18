/**
 * The bulk Markdown export (#33): a ZIP of `.md` files, one per article, in the format of `src/lib/articleMarkdown.ts`.
 * A member gets their own articles (drafts included) and, as an Editor or Chief Editor, every published article they
 * can read; the Admin gets every article but drafts and deleted ones, as the Articles tab lists them. Both go through
 * the visibility rules of `exportArticleRecords()` (never above the exporter's level, never a deleted article). It
 * makes nothing readable that the exporter could not already read; it is audited as a download, with the count only.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { roleAtLeast } from '../src/lib/api';
import { articleFileName, articleToMarkdown, exportBase, uniqueFileNames } from '../src/lib/articleMarkdown';
import { utcToday } from '../src/lib/articles';
import { setAudit } from './audit';
import type { AppContext } from './context';
import { SECURITY, errorResponses } from './openapi';
import { exportArticleRecords } from './repository';
import type { ArticleRecord } from './repository';
import { binaryResponse } from './schemas';
import { zipBuffer } from './zip';

/** The ZIP of `records`, with absolute upload links on `base`. */
export async function articlesZip(records: ArticleRecord[], base: string): Promise<Buffer> {
  const names = uniqueFileNames(records.map(articleFileName));
  return zipBuffer(records.map((record, index) => ({
    name: names[index],
    data: articleToMarkdown({ ...record, level: record.securityLevel ?? record.suggestedLevel }, base),
  })));
}

/** Where upload links point: `site.publicUrl`, else the address the request came to (as share links use the page's). */
const baseOf = (context: AppContext, request: FastifyRequest) => exportBase(context.config.publicUrl ?? null, `${request.protocol}://${request.host}`);

async function send(request: FastifyRequest, reply: FastifyReply, records: ArticleRecord[], base: string, prefix: string) {
  const zip = await articlesZip(records, base);
  setAudit(request, { targetType: 'articles', details: { count: records.length } });
  reply.header('Content-Type', 'application/zip');
  reply.header('Content-Disposition', `attachment; filename="${prefix}-${utcToday()}.zip"`);
  return reply.send(zip);
}

export function registerArticleExportRoutes(app: FastifyInstance, context: AppContext): void {
  app.get('/api/member/articles/export', {
    config: { writesData: false, audit: true },
    schema: {
      operationId: 'exportMyArticles', tags: ['writing'], security: SECURITY.memberRead,
      summary: 'Downloads a ZIP of Markdown files: the caller\'s own articles, drafts included, and for Editors and Chief Editors every published article they can read.',
      response: { 200: binaryResponse('A ZIP of Markdown files, one per article.', ['application/zip']), ...errorResponses },
    },
  }, async (request, reply) => {
    const member = request.member!;
    const records = exportArticleRecords(context.db, {
      kind: 'member', authorId: member.id, maxLevel: member.securityLevel, published: roleAtLeast(member.role, 'Editor'),
    });
    return send(request, reply, records, baseOf(context, request), 'dispatch-articles');
  });

  app.get('/api/admin/articles/export', {
    config: { writesData: false, audit: true },
    schema: {
      operationId: 'exportAdminArticles', tags: ['writing'], security: SECURITY.adminRead,
      summary: 'Downloads a ZIP of Markdown files: every article but drafts and deleted ones, at every level.',
      response: { 200: binaryResponse('A ZIP of Markdown files, one per article.', ['application/zip']), ...errorResponses },
    },
  }, async (request, reply) => send(request, reply, exportArticleRecords(context.db, { kind: 'admin' }), baseOf(context, request), 'dispatch-all-articles'));
}
