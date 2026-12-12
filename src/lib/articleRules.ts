/**
 * Who may do what with an article (#8, docs/PLAN.md §3, §4). The server enforces these rules; the UI uses them only to
 * offer the allowed actions (hiding a control is never access control, MEM-1). Ported from the HTF Operations Log's
 * `logRules.ts`, with Dispatch's roles, security levels and deletion rules.
 */
import type { MemberRole } from './api';
import { roleAtLeast } from './api';
import type { ArticleStatus } from './articles';

export const ARTICLE_ACTIONS = [
  // The author's own article before approval.
  'edit', 'submit', 'withdraw', 'redraft', 'discard',
  // Review and what follows approval.
  'approve', 'requestChanges', 'reject', 'publishNow', 'unschedule', 'unpublish', 'republish', 'pin', 'unpin',
  // Deletion (Chief Editors and the Admin) and deletion requests (authors).
  'delete', 'restore', 'requestDeletion', 'acceptDeletion', 'declineDeletion',
  // A Reporter's edit of their own published article, and its review.
  'propose', 'withdrawRevision', 'acceptRevision', 'requestRevisionChanges', 'rejectRevision',
] as const;
export type ArticleAction = (typeof ARTICLE_ACTIONS)[number];

/** Who is looking: a member with their role and security level, or the installation Admin (plan §3). */
export type ArticleViewer = { kind: 'member'; id: string; role: MemberRole; level: number } | { kind: 'admin' };

/** A revision's status: open while `submitted` or `changes_requested`. */
export type RevisionStatus = 'submitted' | 'changes_requested' | 'accepted' | 'rejected' | 'withdrawn';

/** What the rules need to know about an article. */
export interface ArticleRef {
  status: ArticleStatus;
  author: { id: string | null };
  suggestedLevel: number;
  securityLevel: number | null;
  pinned: boolean;
  deletedAt: string | null;
}

/** What the rules need to know besides the article: its open revision and whether a deletion request is open. */
export interface ArticleSituation {
  revision: { status: RevisionStatus } | null;
  deletionRequested: boolean;
}

/** The statuses an article has once approved. */
export const APPROVED_STATUSES: readonly ArticleStatus[] = ['scheduled', 'published', 'unpublished'];

/** The longest review note or deletion reason, in code points. */
export const MAX_NOTE_LENGTH = 2000;

/** How long a deleted article can be restored before the daily job removes it for good (plan §4). */
export const DELETED_DAYS = 30;

/** The level that decides who may see and moderate an article: the final level once set, else the suggested one. */
export const articleLevel = (article: Pick<ArticleRef, 'securityLevel' | 'suggestedLevel'>): number =>
  article.securityLevel ?? article.suggestedLevel;

/** The highest level a viewer may set or moderate: their own, or any for the Admin (plan §3). */
export const maxLevel = (viewer: ArticleViewer): number => (viewer.kind === 'admin' ? 5 : viewer.level);

const member = (viewer: ArticleViewer, minimum: MemberRole) => viewer.kind === 'member' && roleAtLeast(viewer.role, minimum);

/** Editors and Chief Editors: the review queue, approval, editing published articles. */
export const isEditor = (viewer: ArticleViewer): boolean => member(viewer, 'Editor');
/** Editors, Chief Editors and the Admin, who moderate (the Admin never edits content). */
export const isModerator = (viewer: ArticleViewer): boolean => viewer.kind === 'admin' || isEditor(viewer);
/** Chief Editors and the Admin: deletion, restore, deletion requests and pinning. */
export const isChief = (viewer: ArticleViewer): boolean => viewer.kind === 'admin' || member(viewer, 'Chief Editor');
/** A writer (Reporter or above) and the article's author. A member demoted to Reader keeps no author powers. */
export const isAuthor = (viewer: ArticleViewer, article: Pick<ArticleRef, 'author'>): boolean =>
  member(viewer, 'Reporter') && viewer.kind === 'member' && article.author.id === viewer.id;

/** Whether the article's level is within what the viewer may see and moderate (plan §3). */
const inScope = (viewer: ArticleViewer, article: ArticleRef) => articleLevel(article) <= maxLevel(viewer);

/**
 * Whether the viewer sees the article in the writing and review pages. Always within the viewer's level; a draft only
 * by its author; a deleted article only by Chief Editors and the Admin (the Deleted list). Anyone else gets `404`.
 */
export function canSeeArticle(viewer: ArticleViewer, article: ArticleRef): boolean {
  if (!inScope(viewer, article)) return false;
  if (article.deletedAt !== null) return isChief(viewer);
  if (isAuthor(viewer, article)) return true;
  if (article.status === 'draft') return false;
  return isModerator(viewer);
}

/** Whether a revision is open: submitted, or sent back to its author. */
export const isOpenRevision = (revision: { status: RevisionStatus } | null | undefined): boolean =>
  revision?.status === 'submitted' || revision?.status === 'changes_requested';

/**
 * The actions a viewer may take on an article in its current status (plan §3, §4):
 * - its author edits it until it is approved, submits it, withdraws it to a draft, redrafts a rejected one, and
 *   discards (deletes for good) a draft, a changes-requested or a rejected article; once approved, they request its
 *   deletion, and a Reporter proposes edits to it while it is published;
 * - Editors approve (their own drafts too), request changes, reject, edit scheduled, published and unpublished
 *   articles in place, publish a scheduled article now, unschedule, unpublish, publish again, and decide revisions;
 * - Chief Editors also edit any article but other members' drafts, delete and restore, decide deletion requests,
 *   and pin;
 * - the Admin does every moderation action but never edits content or decides revisions (plan §3).
 */
export function allowedArticleActions(viewer: ArticleViewer, article: ArticleRef, situation: ArticleSituation): ArticleAction[] {
  if (!canSeeArticle(viewer, article)) return [];
  const allowed = new Set<ArticleAction>();
  if (article.deletedAt !== null) {
    if (isChief(viewer)) allowed.add('restore');
    return ARTICLE_ACTIONS.filter((action) => allowed.has(action));
  }
  const author = isAuthor(viewer, article);
  const editor = isEditor(viewer);
  const moderator = isModerator(viewer);
  const chief = isChief(viewer);
  const chiefMember = chief && viewer.kind === 'member';
  const openRevision = isOpenRevision(situation.revision);
  switch (article.status) {
    case 'draft':
      if (author) allowed.add('edit').add('submit').add('discard');
      if (author && editor) allowed.add('approve');
      break;
    case 'submitted':
      if (author || chiefMember) allowed.add('edit');
      if (author) allowed.add('withdraw');
      if (moderator) allowed.add('approve').add('requestChanges').add('reject');
      break;
    case 'changes_requested':
      if (author || chiefMember) allowed.add('edit');
      if (author) allowed.add('submit').add('withdraw').add('discard');
      break;
    case 'rejected':
      if (chiefMember) allowed.add('edit');
      if (author) allowed.add('redraft').add('discard');
      break;
    case 'scheduled':
      if (editor) allowed.add('edit');
      if (moderator) allowed.add('publishNow').add('unschedule');
      break;
    case 'published':
      if (editor && !openRevision) allowed.add('edit');
      if (moderator) allowed.add('unpublish');
      if (chief && !article.pinned && article.securityLevel === 0) allowed.add('pin');
      if (chief && article.pinned) allowed.add('unpin');
      if (author && !editor) allowed.add('propose');
      if (author && openRevision) allowed.add('withdrawRevision');
      if (editor && situation.revision?.status === 'submitted') allowed.add('acceptRevision').add('requestRevisionChanges');
      if (editor && openRevision) allowed.add('rejectRevision');
      break;
    case 'unpublished':
      if (editor) allowed.add('edit');
      if (moderator) allowed.add('republish');
      break;
  }
  if (chief && article.status !== 'draft') allowed.add('delete');
  if (author && APPROVED_STATUSES.includes(article.status) && !situation.deletionRequested) allowed.add('requestDeletion');
  if (chief && situation.deletionRequested) allowed.add('acceptDeletion').add('declineDeletion');
  return ARTICLE_ACTIONS.filter((action) => allowed.has(action));
}
