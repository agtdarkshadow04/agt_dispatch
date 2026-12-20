/**
 * Writing and review (#8, docs/PLAN.md §3, §4): drafts, submission and the review queue, approval with scheduling,
 * editing, Reporters' proposed edits, unpublishing, pinning, deletion with its requests, the Deleted list and the
 * jobs that publish scheduled articles and purge deleted ones. Ported from the HTF Operations Log's `LogService`.
 *
 * Every change carries the article's `version` (`409 conflict` otherwise) and adds an `article_events` row. Who may
 * do what lives once in `src/lib/articleRules.ts`; an article the actor may not see answers `404`, exactly as one that
 * does not exist, so neither its level nor someone else's draft is revealed (plan §3).
 */
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { AdminMember } from '../src/lib/api';
import { roleAtLeast } from '../src/lib/api';
import {
  APPROVED_STATUSES, DELETED_DAYS, MAX_NOTE_LENGTH, allowedArticleActions, canSeeArticle, isChief, isEditor, isOpenRevision, maxLevel,
} from '../src/lib/articleRules';
import type { ArticleAction, ArticleViewer } from '../src/lib/articleRules';
import { REVISION_FIELDS, utcToday } from '../src/lib/articles';
import type { ArticleCounts, ArticleStatus, ManagedArticle, RevisionContent } from '../src/lib/articles';
import type { ListSort } from '../src/lib/articleSort';
import { fieldError } from '../src/lib/errors';
import type { FieldError } from '../src/lib/errors';
import { isUuidV4, validateArticleInput } from '../src/lib/validation';
import type { ArticleInput } from '../src/lib/validation';
import type { AppContext } from './context';
import { queueAnnouncement, queueStaffMessage } from './discord';
import { HttpError } from './http';
import * as repo from './repository';
import type { ArticleChanges, ArticleFilters, ArticleRecord, ArticleScope, ListStatus, ManagedArticlePosition, SortedPosition } from './repository';
import { uploadIdsInMarkdown, uploadIdsInUrl } from './markdownUploads';

/** The content `checkReferences()` reads: a body, and an article's cover. */
type ReferencingContent = { body: string; coverUploadId?: string | null; coverUrl?: string | null };

const coverUploadIds = (item: ReferencingContent) => [
  ...(item.coverUploadId ? [item.coverUploadId] : []),
  ...(item.coverUrl ? uploadIdsInUrl(item.coverUrl) : []),
];

/** Who acts: a member, or the Admin (the Articles tab, plan §3). */
export type ArticleActor = { kind: 'member'; member: AdminMember } | { kind: 'admin'; username: string };

export const viewerOf = (actor: ArticleActor): ArticleViewer => (actor.kind === 'admin'
  ? { kind: 'admin' }
  : { kind: 'member', id: actor.member.id, role: actor.member.role, level: actor.member.securityLevel });

const eventActor = (actor: ArticleActor) => (actor.kind === 'admin'
  ? { actorType: 'admin' as const, actorId: null, actorName: actor.username }
  : { actorType: 'member' as const, actorId: actor.member.id, actorName: actor.member.displayName });

const SYSTEM = { actorType: 'system' as const, actorId: null, actorName: 'AGT Dispatch' };

const notFound = () => new HttpError(404, 'not_found', 'Article not found.');
const conflict = () => new HttpError(409, 'conflict', 'The article was changed meanwhile. Reload it and try again.');
const forbidden = () => new HttpError(403, 'forbidden', 'You may not do this with this article.');

function validation(errors: FieldError[]): never {
  throw new HttpError(400, 'validation_failed', errors[0].message, errors);
}

/** The fields a writer sends, as the validator reads them. */
const inputOf = (record: ArticleRecord): Record<string, unknown> => ({
  title: record.title, summary: record.summary, body: record.body, releaseDate: record.releaseDate, location: record.location,
  categoryId: record.category.id, civilizationId: record.civilization?.id ?? null, suggestedLevel: record.suggestedLevel,
  coverUploadId: record.coverUploadId, coverUrl: record.coverUrl, coverAlt: record.coverAlt,
});

/**
 * API-8: list cursors, opaque to clients. A sorted list's (#55) carries its sort, so a page never continues another
 * sort's order.
 */
export const encodeManagedCursor = (position: ManagedArticlePosition, sort: ListSort | null = null) =>
  Buffer.from(JSON.stringify(sort ? [sort.sort, sort.order, position.key, position.id] : [position.key, position.id])).toString('base64url');

export function decodeManagedCursor(cursor: string, sort: ListSort | null = null): ManagedArticlePosition | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(value)) return null;
    const rest = sort ? (value[0] === sort.sort && value[1] === sort.order ? value.slice(2) : null) : value;
    if (rest && rest.length === 2 && typeof rest[0] === 'string' && typeof rest[1] === 'string' && isUuidV4(rest[1])) {
      return { key: rest[0], id: rest[1] };
    }
  } catch {
    // An unreadable cursor is a wrong one.
  }
  return null;
}

/** A review note or deletion reason: trimmed, at most 2,000 characters; required where asked. */
export function checkNote(note: string | undefined, required: boolean, field = 'note'): string {
  const text = (note ?? '').trim();
  if (required && !text) validation([fieldError(field, 'required', field === 'reason' ? 'The reason' : 'The note')]);
  if ([...text].length > MAX_NOTE_LENGTH) validation([fieldError(field, 'too_long', field === 'reason' ? 'The reason' : 'The note', { max: MAX_NOTE_LENGTH })]);
  return text;
}

/** What an approver decides (plan §4). */
export interface ApprovalInput {
  securityLevel: number;
  releaseDate: string;
  categoryId: string;
  civilizationId: string | null;
  announce: boolean;
}

/** What an edit sends: the writer's fields, and for an approved article its level and Announce on Discord. */
export interface EditInput extends Record<string, unknown> {
  securityLevel?: number;
  announce?: boolean;
}

export type ListScope = 'mine' | 'queue' | 'deletions' | 'deleted' | 'all';

export class ArticleService {
  constructor(private readonly context: AppContext) {}

  private get db() {
    return this.context.db;
  }

  private situation(record: ArticleRecord) {
    const revision = record.status === 'published' ? repo.getOpenRevision(this.db, record.id) : null;
    const request = repo.latestDeletionRequest(this.db, record.id);
    return { revision, request, situation: { revision, deletionRequested: request?.status === 'open' } };
  }

  view(actor: ArticleActor, record: ArticleRecord): ManagedArticle {
    const { revision, request, situation } = this.situation(record);
    return {
      ...record,
      events: repo.listArticleEvents(this.db, record.id),
      revision: revision && isOpenRevision(revision) ? {
        id: revision.id, status: revision.status as 'submitted' | 'changes_requested', version: revision.version,
        authorName: revision.authorName, content: revision.content, createdAt: revision.createdAt, updatedAt: revision.updatedAt,
      } : null,
      deletionRequest: request,
      actions: allowedArticleActions(viewerOf(actor), record, situation),
    };
  }

  /** The article, if the actor may see it; `404` otherwise. */
  private load(actor: ArticleActor, id: string): ArticleRecord {
    const record = isUuidV4(id) ? repo.getArticleRecord(this.db, id.toLowerCase()) : null;
    if (!record || !canSeeArticle(viewerOf(actor), record)) throw notFound();
    return record;
  }

  /** Loads the article and checks the version and that the action is allowed now. */
  private loadFor(actor: ArticleActor, id: string, version: number, action: ArticleAction): ArticleRecord {
    const record = this.load(actor, id);
    if (record.version !== version) throw conflict();
    if (!allowedArticleActions(viewerOf(actor), record, this.situation(record).situation).includes(action)) throw forbidden();
    return record;
  }

  get(actor: ArticleActor, id: string): ManagedArticle {
    return this.view(actor, this.load(actor, id));
  }

  /**
   * The writing pages' lists (plan §6): the member's own, the review queue, deletion requests, the Deleted list, and
   * All articles (#42, Editors and Chief Editors), the only one that takes a status and answers the counts per status.
   */
  list(actor: ArticleActor & { kind: 'member' }, scope: ListScope, query: { limit?: number; cursor?: string; status?: ArticleStatus; sort?: ListSort | null }) {
    const viewer = viewerOf(actor);
    if ((scope === 'queue' || scope === 'all') && !isEditor(viewer)) throw forbidden();
    if ((scope === 'deletions' || scope === 'deleted') && !isChief(viewer)) throw forbidden();
    if (query.status !== undefined && scope !== 'all') throw new HttpError(400, 'invalid_request', 'Only the all scope takes a status.');
    const level = maxLevel(viewer);
    if (scope === 'all') {
      const authorId = actor.member.id;
      return {
        ...this.page(actor, { kind: 'all', authorId, maxLevel: level, status: query.status ?? null }, query),
        statuses: repo.allArticleStatusCounts(this.db, authorId, level),
      };
    }
    const repoScope: ArticleScope = scope === 'mine' ? { kind: 'mine', authorId: actor.member.id, maxLevel: level } : { kind: scope, maxLevel: level };
    return this.page(actor, repoScope, query);
  }

  /**
   * The article list (#55, plan §15.3): every article the member may see, and the published ones they can read,
   * filtered and sorted, with the total. Proposed edits are for Editors, deletion requests and deleted articles for
   * Chief Editors (`403` otherwise, like the scopes). A published article the member reads but may not see in the
   * writing pages (a Reporter's view of another member's) comes without its history, notes, revision, deletion request
   * and actions.
   */
  filteredList(actor: ArticleActor & { kind: 'member' }, query: {
    statuses: ListStatus[]; mine: boolean; filters: ArticleFilters; sort: ListSort; after: SortedPosition | null; limit: number;
  }) {
    const viewer = viewerOf(actor);
    for (const status of query.statuses) {
      if (status === 'proposed' && !isEditor(viewer)) throw forbidden();
      if ((status === 'deletion_requested' || status === 'deleted') && !isChief(viewer)) throw forbidden();
    }
    const page = repo.listArticleRecords(this.db, {
      memberId: actor.member.id, maxLevel: maxLevel(viewer), editor: isEditor(viewer), chief: isChief(viewer), ...query,
    });
    const items = page.items.map((record): ManagedArticle => (canSeeArticle(viewer, record)
      ? this.view(actor, record)
      : { ...record, events: [], revision: null, deletionRequest: null, actions: [] }));
    return { items, next: page.next, total: page.total };
  }

  /** The Admin's Articles tab (plan §3): every article but drafts, or the queue, the requests or the Deleted list. */
  listForAdmin(actor: ArticleActor & { kind: 'admin' }, filter: ArticleStatus | 'queue' | 'deletions' | 'deleted' | null, query: { limit?: number; cursor?: string }) {
    if (filter === 'draft') throw forbidden();
    const scope: ArticleScope = filter === 'queue' || filter === 'deletions' || filter === 'deleted'
      ? { kind: filter, maxLevel: 5 } : { kind: 'admin', status: filter };
    return { ...this.page(actor, scope, query), counts: this.adminCounts() };
  }

  private page(actor: ArticleActor, scope: ArticleScope, query: { limit?: number; cursor?: string; sort?: ListSort | null }) {
    const sort = query.sort ?? null;
    const after = query.cursor === undefined ? null : decodeManagedCursor(query.cursor, sort);
    if (query.cursor !== undefined && after === null) throw new HttpError(400, 'invalid_request', 'The cursor is not valid.');
    const page = repo.listManagedArticles(this.db, scope, { limit: query.limit ?? 25, after, sort });
    return { items: page.items.map((record) => this.view(actor, record)), nextCursor: page.next ? encodeManagedCursor(page.next, sort) : null };
  }

  /** The header counts (plan §4): only what the member may handle. */
  counts(member: AdminMember): ArticleCounts {
    const viewer = viewerOf({ kind: 'member', member });
    const level = maxLevel(viewer);
    return {
      changesRequested: repo.changesRequestedCount(this.db, member.id, level),
      review: isEditor(viewer) ? repo.countManagedArticles(this.db, { kind: 'queue', maxLevel: level }) : null,
      deletionRequests: isChief(viewer) ? repo.countManagedArticles(this.db, { kind: 'deletions', maxLevel: level }) : null,
    };
  }

  adminCounts(): { review: number; deletionRequests: number; statuses: Record<string, number> } {
    return {
      review: repo.countManagedArticles(this.db, { kind: 'queue', maxLevel: 5 }),
      deletionRequests: repo.countManagedArticles(this.db, { kind: 'deletions', maxLevel: 5 }),
      statuses: repo.adminArticleStatusCounts(this.db),
    };
  }

  // ------------------------------------------------------------------ checks

  /**
   * The writer's fields: the shared validator, then the checks that need the database and the writer (plan §3, §5):
   * the suggested level at most the writer's own, an active category and a selected civilization (an article keeps a
   * retired category or a cleared civilization it already has).
   */
  private checked(actor: ArticleActor, raw: Record<string, unknown>, draft: boolean, current?: ArticleRecord): ArticleInput {
    const result = validateArticleInput(raw, { draft });
    if (!result.ok) validation(result.errors);
    const input = result.value;
    const errors: FieldError[] = [];
    if (input.suggestedLevel > maxLevel(viewerOf(actor)) && input.suggestedLevel !== current?.suggestedLevel) {
      errors.push(fieldError('suggestedLevel', 'not_allowed', 'The security level'));
    }
    errors.push(...this.placeErrors(input.categoryId, input.civilizationId, current));
    if (errors.length) validation(errors);
    return input;
  }

  private placeErrors(categoryId: string, civilizationId: string | null, current?: ArticleRecord): FieldError[] {
    const errors: FieldError[] = [];
    const category = repo.getCategory(this.db, categoryId);
    if (!category || (!category.active && category.id !== current?.category.id)) errors.push(fieldError('categoryId', 'not_allowed', 'The category'));
    if (civilizationId) {
      const civilization = repo.getCivilization(this.db, civilizationId);
      if (!civilization || (!civilization.selected && civilization.id !== current?.civilization?.id)) {
        errors.push(fieldError('civilizationId', 'not_allowed', 'The civilization'));
      }
    }
    return errors;
  }

  /**
   * SEC-9 (stricter, as the spec allows): content may add a use only of an upload its writer uploaded. An upload the
   * stored content already names (`stored`: the article's body and cover, and an open revision's body) stays allowed,
   * so an Editor can edit an article that shows a Reporter's image. Anything else, a deleted or unknown upload
   * included, is `400 validation_failed` with `not_allowed` on the field that names it.
   */
  private checkReferences(actor: ArticleActor, content: ReferencingContent, stored: ReferencingContent[]): void {
    const known = new Set<string>();
    for (const item of stored) for (const id of [...uploadIdsInMarkdown(item.body), ...coverUploadIds(item)]) known.add(id);
    const added = (ids: string[]) => ids.filter((id) => !known.has(id));
    const body = added(uploadIdsInMarkdown(content.body));
    const cover = added(content.coverUploadId ? [content.coverUploadId] : []);
    const coverUrl = added(content.coverUrl ? uploadIdsInUrl(content.coverUrl) : []);
    if (body.length === 0 && cover.length === 0 && coverUrl.length === 0) return;
    const owned = actor.kind === 'member' ? repo.uploadsOwnedBy(this.db, [...body, ...cover, ...coverUrl], actor.member.id) : new Set<string>();
    const errors: FieldError[] = [];
    if (body.some((id) => !owned.has(id))) errors.push(fieldError('body', 'not_allowed', 'The body'));
    if (cover.some((id) => !owned.has(id))) errors.push(fieldError('coverUploadId', 'not_allowed', 'The cover image'));
    if (coverUrl.some((id) => !owned.has(id))) errors.push(fieldError('coverUrl', 'not_allowed', 'The cover image address'));
    if (errors.length) validation(errors);
  }

  /** Reporters may not submit a release date before today (UTC); Editors and the Admin set past dates (plan §4). */
  private checkSubmittedDate(actor: ArticleActor, releaseDate: string): void {
    if (actor.kind === 'member' && !roleAtLeast(actor.member.role, 'Editor') && releaseDate < utcToday()) {
      validation([fieldError('releaseDate', 'not_allowed', 'The release date')]);
    }
  }

  /** A complete article before it is submitted or approved; the level must still be within the writer's own. */
  private complete(actor: ArticleActor, record: ArticleRecord, overrides: Record<string, unknown> = {}): ArticleInput {
    const result = validateArticleInput({ ...inputOf(record), ...overrides });
    if (!result.ok) validation(result.errors);
    const errors = this.placeErrors(result.value.categoryId, result.value.civilizationId, record);
    if (result.value.suggestedLevel > maxLevel(viewerOf(actor))) errors.push(fieldError('suggestedLevel', 'not_allowed', 'The security level'));
    if (errors.length) validation(errors);
    return result.value;
  }

  /** Runs `work` in one transaction; a `false` from a versioned write there means someone else changed the article. */
  private write<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  private event(actor: ArticleActor | null, articleId: string, action: string, extra: { note?: string; details?: Record<string, unknown> } = {}) {
    repo.insertArticleEvent(this.db, articleId, { ...(actor ? eventActor(actor) : SYSTEM), action, ...extra });
  }

  private change(id: string, version: number, changes: ArticleChanges): void {
    if (!repo.updateArticle(this.db, id, version, changes)) throw conflict();
  }

  // ------------------------------------------------------------------ the author's article

  /** A new draft of the member's own (Reporters and above, `201`). */
  create(actor: ArticleActor & { kind: 'member' }, raw: Record<string, unknown>): ManagedArticle {
    if (!roleAtLeast(actor.member.role, 'Reporter')) throw forbidden();
    const input = this.checked(actor, raw, true);
    const id = this.write(() => {
      this.checkReferences(actor, input, []);
      const created = repo.insertArticle(this.db, {
        status: 'draft', authorId: actor.member.id, authorName: actor.member.displayName, ...input,
      });
      this.event(actor, created, 'created');
      return created;
    });
    return this.get(actor, id);
  }

  /**
   * Replaces an article's fields at `version` (plan §4): its author until approval (drafts are autosaved this way),
   * Chief Editors before approval, Editors once approved, in place ("Updated" on a published article). For an
   * approved article an Editor also sets the level and Announce on Discord: raising the level above 0 clears the flag
   * and unpins the article in the same write. While a Reporter's proposed edit is open, an Editor decides it first
   * (`409 revision_open`), so no proposed change is lost.
   */
  update(actor: ArticleActor, id: string, version: number, raw: EditInput): { article: ManagedArticle; changed: string[] } {
    const seen = this.load(actor, id);
    if (seen.status === 'published' && seen.version === version && isEditor(viewerOf(actor)) && repo.getOpenRevision(this.db, seen.id)) {
      throw new HttpError(409, 'revision_open', 'This article has a proposed edit. Accept or reject it before editing the article.');
    }
    const record = this.loadFor(actor, id, version, 'edit');
    const { securityLevel, announce, ...fields } = raw;
    const approved = APPROVED_STATUSES.includes(record.status);
    if (!approved && (securityLevel !== undefined || announce !== undefined)) {
      validation([fieldError(securityLevel !== undefined ? 'securityLevel' : 'announce', 'not_allowed', securityLevel !== undefined ? 'The security level' : 'Announce on Discord')]);
    }
    const input = this.checked(actor, fields, record.status === 'draft', record);
    const author = actor.kind === 'member' && record.author.id === actor.member.id;
    if (record.status === 'submitted' && author) this.checkSubmittedDate(actor, input.releaseDate);
    const changes: ArticleChanges = { ...input };
    const details: Record<string, unknown> = {};
    const followUps: string[] = [];
    if (approved) {
      const level = securityLevel ?? record.securityLevel ?? 0;
      if (level > maxLevel(viewerOf(actor)) && level !== record.securityLevel) validation([fieldError('securityLevel', 'not_allowed', 'The security level')]);
      if (record.status !== 'scheduled' && input.releaseDate > utcToday()) validation([fieldError('releaseDate', 'not_allowed', 'The release date')]);
      if (announce === true && level > 0) validation([fieldError('announce', 'not_allowed', 'Announce on Discord')]);
      changes.securityLevel = level;
      changes.announce = level > 0 ? false : announce ?? record.announce;
      if (level !== record.securityLevel) details.level = { from: record.securityLevel, to: level };
      if (record.announce && !changes.announce) followUps.push(level > 0 ? 'announce_cleared' : 'announce_off');
      if (!record.announce && changes.announce) followUps.push('announce_on');
      if (record.pinned && level > 0) {
        changes.pinned = false;
        followUps.push('unpinned');
      }
    }
    const changed: string[] = (Object.keys(input) as (keyof ArticleInput)[]).filter((key) => {
      const before = inputOf(record)[key];
      return input[key] !== before;
    });
    if (approved && details.level) changed.push('securityLevel');
    if (approved && changes.announce !== record.announce) changed.push('announce');
    if (changed.length === 0 && followUps.length === 0) return { article: this.view(actor, record), changed };
    // Only an edit of the writer's fields marks a published article "Updated", not a level or flag change.
    const contentChanged = changed.some((key) => key !== 'securityLevel' && key !== 'announce');
    if (contentChanged && (record.status === 'published' || record.status === 'unpublished')) changes.lastEditedAt = new Date().toISOString();
    this.write(() => {
      const open = repo.getOpenRevision(this.db, record.id);
      this.checkReferences(actor, input, [record, ...(open ? [open.content] : [])]);
      this.change(record.id, version, changes);
      if (!author || approved) this.event(actor, record.id, 'edited', { details: { changed, ...details } });
      for (const action of followUps) this.event(actor, record.id, action);
    });
    return { article: this.get(actor, record.id), changed };
  }

  /** Submits an article for review (its author): from a draft, or again after changes were requested. */
  submit(actor: ArticleActor, id: string, version: number): ManagedArticle {
    const record = this.loadFor(actor, id, version, 'submit');
    const input = this.complete(actor, record);
    this.checkSubmittedDate(actor, input.releaseDate);
    this.write(() => {
      this.change(record.id, version, { status: 'submitted', submittedAt: new Date().toISOString() });
      this.event(actor, record.id, record.submittedAt === null ? 'submitted' : 'resubmitted');
      queueStaffMessage(this.context, this.db, record.id, 'submitted');
    });
    return this.get(actor, record.id);
  }

  /** The author takes a submitted or changes-requested article back to a draft. */
  withdraw(actor: ArticleActor, id: string, version: number): ManagedArticle {
    return this.transition(actor, id, version, 'withdraw', { status: 'draft' }, 'withdrawn');
  }

  /** The author turns a rejected article into a draft to revise it. */
  redraft(actor: ArticleActor, id: string, version: number): ManagedArticle {
    return this.transition(actor, id, version, 'redraft', { status: 'draft' }, 'redrafted');
  }

  /**
   * The author deletes their own unapproved article for good (plan §4): with its history and revisions, without the
   * Deleted list, since it was never public.
   */
  discard(actor: ArticleActor, id: string, version: number): ArticleRecord {
    const record = this.loadFor(actor, id, version, 'discard');
    if (!repo.deleteArticlePermanently(this.db, record.id, version)) throw conflict();
    return record;
  }

  private transition(actor: ArticleActor, id: string, version: number, action: ArticleAction, changes: ArticleChanges, event: string,
    extra: { note?: string; details?: Record<string, unknown> } = {}): ManagedArticle {
    const record = this.loadFor(actor, id, version, action);
    this.write(() => {
      this.change(record.id, version, changes);
      this.event(actor, record.id, event, extra);
    });
    return this.get(actor, record.id);
  }

  // ------------------------------------------------------------------ review

  /**
   * Approves a submitted article, or an Editor's own draft (plan §4): the approver sets the final level (at most their
   * own; any for the Admin), the release date (a past one too), the category, the civilization and Announce on
   * Discord (level 0 only). A release date today or earlier publishes it at once; a later one schedules it.
   */
  approve(actor: ArticleActor, id: string, version: number, approval: ApprovalInput): ManagedArticle {
    const record = this.loadFor(actor, id, version, 'approve');
    const input = this.complete(actor, record, {
      releaseDate: approval.releaseDate, categoryId: approval.categoryId, civilizationId: approval.civilizationId,
      // The writer's suggestion is not the approver's to check against their own level.
      suggestedLevel: Math.min(record.suggestedLevel, maxLevel(viewerOf(actor))),
    });
    const errors: FieldError[] = [];
    if (approval.securityLevel > maxLevel(viewerOf(actor))) errors.push(fieldError('securityLevel', 'not_allowed', 'The security level'));
    if (approval.announce && approval.securityLevel > 0) errors.push(fieldError('announce', 'not_allowed', 'Announce on Discord'));
    if (errors.length) validation(errors);
    const scheduled = input.releaseDate > utcToday();
    const at = new Date().toISOString();
    this.write(() => {
      this.change(record.id, version, {
        status: scheduled ? 'scheduled' : 'published', securityLevel: approval.securityLevel, releaseDate: input.releaseDate,
        categoryId: input.categoryId, civilizationId: input.civilizationId, announce: approval.announce,
        submittedAt: record.submittedAt ?? at, publishedAt: scheduled ? record.publishedAt : record.publishedAt ?? at,
      });
      this.event(actor, record.id, 'approved', {
        details: { securityLevel: approval.securityLevel, releaseDate: input.releaseDate, status: scheduled ? 'scheduled' : 'published', announce: approval.announce },
      });
      // Announced when it first goes live (plan §7); a scheduled one when its date comes.
      if (!scheduled && record.publishedAt === null) {
        queueAnnouncement(this.context, this.db, { id: record.id, announce: approval.announce, securityLevel: approval.securityLevel });
      }
    });
    return this.get(actor, record.id);
  }

  requestChanges(actor: ArticleActor, id: string, version: number, note: string | undefined): ManagedArticle {
    const text = checkNote(note, true);
    return this.transition(actor, id, version, 'requestChanges', { status: 'changes_requested' }, 'changes_requested', { note: text });
  }

  reject(actor: ArticleActor, id: string, version: number, note: string | undefined): ManagedArticle {
    const text = checkNote(note, false);
    return this.transition(actor, id, version, 'reject', { status: 'rejected' }, 'rejected', { note: text });
  }

  /** Publishes a scheduled article now, with today as its release date. */
  publishNow(actor: ArticleActor, id: string, version: number): ManagedArticle {
    const record = this.loadFor(actor, id, version, 'publishNow');
    const today = utcToday();
    this.write(() => {
      this.change(record.id, version, { status: 'published', releaseDate: today, publishedAt: record.publishedAt ?? new Date().toISOString() });
      this.event(actor, record.id, 'published', { details: { releaseDate: { from: record.releaseDate, to: today } } });
      if (record.publishedAt === null) queueAnnouncement(this.context, this.db, record);
    });
    return this.get(actor, record.id);
  }

  /** Puts a scheduled article back in the review queue. */
  unschedule(actor: ArticleActor, id: string, version: number): ManagedArticle {
    return this.transition(actor, id, version, 'unschedule', { status: 'submitted', securityLevel: null, announce: false }, 'unscheduled');
  }

  /** Takes a published article down: it is unpinned, and a proposed edit is closed with it. */
  unpublish(actor: ArticleActor, id: string, version: number, note: string | undefined): ManagedArticle {
    const text = checkNote(note, false);
    const record = this.loadFor(actor, id, version, 'unpublish');
    this.write(() => {
      this.change(record.id, version, { status: 'unpublished', pinned: false });
      this.event(actor, record.id, 'unpublished', { note: text });
      if (record.pinned) this.event(actor, record.id, 'unpinned');
      const open = repo.getOpenRevision(this.db, record.id);
      if (open && repo.setRevisionStatus(this.db, open.id, open.version, 'rejected')) this.event(actor, record.id, 'revision_rejected');
    });
    return this.get(actor, record.id);
  }

  /** Publishes an unpublished article again; it keeps its first publication time and is never announced again. */
  republish(actor: ArticleActor, id: string, version: number): ManagedArticle {
    return this.transition(actor, id, version, 'republish', { status: 'published' }, 'republished');
  }

  /** Pins a published level-0 article to the top of the front page; the one pinned before is unpinned (plan §5.1). */
  pin(actor: ArticleActor, id: string, version: number): ManagedArticle {
    const record = this.loadFor(actor, id, version, 'pin');
    this.write(() => {
      const previous = repo.pinnedArticle(this.db);
      if (previous && previous.id !== record.id) {
        this.change(previous.id, previous.version, { pinned: false });
        this.event(actor, previous.id, 'unpinned');
      }
      this.change(record.id, version, { pinned: true });
      this.event(actor, record.id, 'pinned');
    });
    return this.get(actor, record.id);
  }

  unpin(actor: ArticleActor, id: string, version: number): ManagedArticle {
    return this.transition(actor, id, version, 'unpin', { pinned: false }, 'unpinned');
  }

  // ------------------------------------------------------------------ deletion (plan §4)

  /**
   * Deletes an article (Chief Editors and the Admin): it disappears for everyone at once and stays restorable from
   * the Deleted list for 30 days. An open deletion request is accepted with it.
   */
  delete(actor: ArticleActor, id: string, version: number, note: string | undefined): ManagedArticle {
    const text = checkNote(note, false);
    const record = this.loadFor(actor, id, version, 'delete');
    this.softDelete(actor, record, text);
    return this.get(actor, record.id);
  }

  private softDelete(actor: ArticleActor, record: ArticleRecord, note: string, request = false): void {
    this.write(() => {
      this.change(record.id, record.version, { deletedAt: new Date().toISOString(), pinned: false });
      if (repo.decideDeletionRequest(this.db, record.id, 'accepted', eventActor(actor).actorName)) {
        this.event(actor, record.id, 'deletion_accepted', request ? { note } : {});
      } else if (request) throw conflict();
      this.event(actor, record.id, 'deleted', request ? {} : { note });
      if (record.pinned) this.event(actor, record.id, 'unpinned');
    });
  }

  restore(actor: ArticleActor, id: string, version: number): ManagedArticle {
    return this.transition(actor, id, version, 'restore', { deletedAt: null }, 'restored');
  }

  /** The author asks Chief Editors and the Admin to delete their approved article, with an optional reason. */
  requestDeletion(actor: ArticleActor & { kind: 'member' }, id: string, version: number, reason: string | undefined): ManagedArticle {
    const text = checkNote(reason, false, 'reason');
    const record = this.loadFor(actor, id, version, 'requestDeletion');
    this.write(() => {
      this.change(record.id, version, {});
      repo.insertDeletionRequest(this.db, { articleId: record.id, requestedBy: actor.member.id, requestedByName: actor.member.displayName, reason: text });
      this.event(actor, record.id, 'deletion_requested', { note: text });
      queueStaffMessage(this.context, this.db, record.id, 'deletion_request');
    });
    return this.get(actor, record.id);
  }

  acceptDeletion(actor: ArticleActor, id: string, version: number, note: string | undefined): ManagedArticle {
    const text = checkNote(note, false);
    const record = this.loadFor(actor, id, version, 'acceptDeletion');
    this.softDelete(actor, record, text, true);
    return this.get(actor, record.id);
  }

  declineDeletion(actor: ArticleActor, id: string, version: number, note: string | undefined): ManagedArticle {
    const text = checkNote(note, false);
    const record = this.loadFor(actor, id, version, 'declineDeletion');
    this.write(() => {
      this.change(record.id, version, {});
      if (!repo.decideDeletionRequest(this.db, record.id, 'declined', eventActor(actor).actorName)) throw conflict();
      this.event(actor, record.id, 'deletion_declined', { note: text });
    });
    return this.get(actor, record.id);
  }

  // ------------------------------------------------------------------ proposed edits of published articles (plan §4)

  /**
   * A Reporter proposes an edit of their own published article, or replaces their open one (one per article;
   * changing it after changes were requested submits it again). The published text stays live until an Editor
   * accepts it. `revisionVersion` is required while one is open.
   */
  propose(actor: ArticleActor & { kind: 'member' }, id: string, version: number, revisionVersion: number | undefined, raw: Record<string, unknown>): { article: ManagedArticle; changed: string[] } {
    const record = this.loadFor(actor, id, version, 'propose');
    const unknown = Object.keys(raw).filter((key) => !(REVISION_FIELDS as readonly string[]).includes(key));
    if (unknown.length) validation(unknown.map((key) => fieldError(key, 'not_allowed', `The field ${key}`)));
    const input = this.complete(actor, record, raw);
    const content: RevisionContent = { title: input.title, summary: input.summary, body: input.body, location: input.location };
    const changed = REVISION_FIELDS.filter((key) => content[key] !== record[key]);
    const open = repo.getOpenRevision(this.db, record.id);
    this.write(() => {
      this.checkReferences(actor, content, [record, ...(open ? [open.content] : [])]);
      if (open) {
        if (open.version !== revisionVersion || !repo.updateRevisionContent(this.db, open.id, open.version, content, record.version)) throw conflict();
      } else {
        repo.insertRevision(this.db, { articleId: record.id, authorId: actor.member.id, authorName: actor.member.displayName, content, baseVersion: record.version });
      }
      this.event(actor, record.id, 'revision_submitted', { details: { changed } });
      // A new proposed edit, or one sent back after changes were requested; not every save of one still waiting.
      if (!open || open.status === 'changes_requested') queueStaffMessage(this.context, this.db, record.id, 'revision');
    });
    return { article: this.get(actor, record.id), changed };
  }

  /** The open revision at its `revisionVersion`, if the action on it is allowed now. */
  private loadRevision(actor: ArticleActor, id: string, revisionVersion: number, action: ArticleAction) {
    const record = this.load(actor, id);
    const revision = record.status === 'published' ? repo.getOpenRevision(this.db, record.id) : null;
    if (!revision) throw notFound();
    if (revision.version !== revisionVersion) throw conflict();
    if (!allowedArticleActions(viewerOf(actor), record, this.situation(record).situation).includes(action)) throw forbidden();
    return { record, revision };
  }

  /** An Editor applies the proposed edit to the published article, which shows "Updated". */
  acceptRevision(actor: ArticleActor, id: string, revisionVersion: number): ManagedArticle {
    const { record, revision } = this.loadRevision(actor, id, revisionVersion, 'acceptRevision');
    this.write(() => {
      this.change(record.id, record.version, { ...revision.content, lastEditedAt: new Date().toISOString() });
      if (!repo.setRevisionStatus(this.db, revision.id, revision.version, 'accepted')) throw conflict();
      this.event(actor, record.id, 'revision_accepted');
    });
    return this.get(actor, record.id);
  }

  requestRevisionChanges(actor: ArticleActor, id: string, revisionVersion: number, note: string | undefined): ManagedArticle {
    return this.closeRevision(actor, id, revisionVersion, 'requestRevisionChanges', 'changes_requested', 'revision_changes_requested', checkNote(note, true));
  }

  rejectRevision(actor: ArticleActor, id: string, revisionVersion: number, note: string | undefined): ManagedArticle {
    return this.closeRevision(actor, id, revisionVersion, 'rejectRevision', 'rejected', 'revision_rejected', checkNote(note, false));
  }

  withdrawRevision(actor: ArticleActor, id: string, revisionVersion: number): ManagedArticle {
    return this.closeRevision(actor, id, revisionVersion, 'withdrawRevision', 'withdrawn', 'revision_withdrawn', '');
  }

  private closeRevision(actor: ArticleActor, id: string, revisionVersion: number, action: ArticleAction,
    status: 'changes_requested' | 'rejected' | 'withdrawn', event: string, note: string): ManagedArticle {
    const { record, revision } = this.loadRevision(actor, id, revisionVersion, action);
    this.write(() => {
      if (!repo.setRevisionStatus(this.db, revision.id, revision.version, status)) throw conflict();
      this.event(actor, record.id, event, { note });
    });
    return this.get(actor, record.id);
  }

  // ------------------------------------------------------------------ jobs (BAK-8)

  /** Publishes the scheduled articles whose release date has come (plan §4). Returns how many. */
  publishDue(today = utcToday()): number {
    let published = 0;
    for (const due of repo.dueScheduledArticles(this.db, today)) {
      this.write(() => {
        const record = repo.getArticleRecord(this.db, due.id);
        if (!record || record.status !== 'scheduled') return;
        if (!repo.updateArticle(this.db, due.id, due.version, { status: 'published', publishedAt: record.publishedAt ?? new Date().toISOString() })) return;
        this.event(null, due.id, 'published');
        if (record.publishedAt === null) queueAnnouncement(this.context, this.db, record);
        published += 1;
      });
    }
    return published;
  }

  /** Removes deleted articles for good once their 30 days are over (plan §4). Returns how many. */
  purgeDeleted(now = new Date()): number {
    const before = new Date(now.getTime() - DELETED_DAYS * 24 * 60 * 60 * 1000).toISOString();
    let purged = 0;
    for (const id of repo.expiredDeletedArticles(this.db, before)) {
      if (repo.deleteArticlePermanently(this.db, id, null)) purged += 1;
    }
    return purged;
  }
}

export const ARTICLE_JOB = { name: 'articles', writesData: true } as const;
export const ARTICLE_JOB_INTERVAL_MS = 5 * 60 * 1000;

/** Runs both jobs once: publish what is due, purge what expired. Logged with source `articles`. */
export function runArticleJob(context: AppContext, log: FastifyBaseLogger): void {
  try {
    const service = new ArticleService(context);
    const published = service.publishDue();
    const purged = service.purgeDeleted();
    if (published > 0) log.info({ source: 'articles', published }, `Published ${published} scheduled article(s).`);
    if (purged > 0) log.info({ source: 'articles', purged }, `Removed ${purged} deleted article(s) for good after ${DELETED_DAYS} days.`);
  } catch (error) {
    log.error({ source: 'articles', err: error }, 'The article job failed.');
  }
}

/**
 * Runs the article job when the app is ready and then every five minutes, without keeping the process alive: a
 * scheduled article goes live within minutes of the start of its release day (UTC). It is a data write, counted by
 * the operation lock and skipped during a restore (BAK-8).
 */
export function scheduleArticleJob(app: FastifyInstance, context: AppContext): void {
  let timer: NodeJS.Timeout | null = null;
  const run = () => void context.operation.runJob(ARTICLE_JOB, () => runArticleJob(context, app.log));
  app.addHook('onReady', async () => {
    run();
    timer = setInterval(run, ARTICLE_JOB_INTERVAL_MS);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer);
  });
}
