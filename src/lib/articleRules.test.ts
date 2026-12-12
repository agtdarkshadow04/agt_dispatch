import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MemberRole } from './api';
import { allowedArticleActions, articleLevel, canSeeArticle } from './articleRules';
import type { ArticleRef, ArticleViewer } from './articleRules';

// Who may do what with an article (#8, docs/PLAN.md §3, §4). The server's tests cover the routes; these the rules.

const member = (role: MemberRole, level = 5, id = 'someone'): ArticleViewer => ({ kind: 'member', id, role, level });
const ADMIN: ArticleViewer = { kind: 'admin' };
const article = (extra: Partial<ArticleRef> = {}): ArticleRef => ({
  status: 'submitted', author: { id: 'author' }, suggestedLevel: 0, securityLevel: null, pinned: false, deletedAt: null, ...extra,
});
const none = { revision: null, deletionRequested: false };

describe('canSeeArticle (plan §3)', () => {
  it('shows drafts to their author only, never the Admin', () => {
    const draft = article({ status: 'draft' });
    assert.equal(canSeeArticle(member('Reporter', 0, 'author'), draft), true);
    for (const viewer of [member('Chief Editor'), ADMIN]) assert.equal(canSeeArticle(viewer, draft), false);
  });

  it('keeps everyone, authors included, to their own level; the Admin sees every level', () => {
    const high = article({ suggestedLevel: 3 });
    assert.equal(articleLevel(high), 3);
    assert.equal(canSeeArticle(member('Editor', 2), high), false);
    assert.equal(canSeeArticle(member('Editor', 3), high), true);
    assert.equal(canSeeArticle(member('Reporter', 2, 'author'), high), false);
    const approvedAbove = article({ status: 'published', suggestedLevel: 1, securityLevel: 3 });
    assert.equal(canSeeArticle(member('Reporter', 1, 'author'), approvedAbove), false, 'approved above its author: invisible to them too');
    assert.equal(canSeeArticle(ADMIN, article({ securityLevel: 5 })), true);
    assert.equal(articleLevel(article({ suggestedLevel: 4, securityLevel: 1 })), 1, 'the final level wins once set');
  });

  it('shows deleted articles to Chief Editors and the Admin only, and other articles to Readers never', () => {
    const deleted = article({ status: 'published', securityLevel: 0, deletedAt: '2026-01-01T00:00:00.000Z' });
    assert.equal(canSeeArticle(member('Editor'), deleted), false);
    assert.equal(canSeeArticle(member('Reporter', 5, 'author'), deleted), false);
    assert.equal(canSeeArticle(member('Chief Editor'), deleted), true);
    assert.equal(canSeeArticle(member('Reader'), article()), false);
    assert.equal(canSeeArticle(member('Reader', 5, 'author'), article()), false, 'a writer demoted to Reader');
  });
});

describe('allowedArticleActions (plan §4)', () => {
  it('follows the workflow for authors and moderators', () => {
    const author = member('Reporter', 5, 'author');
    assert.deepEqual(allowedArticleActions(author, article(), none), ['edit', 'withdraw']);
    assert.deepEqual(allowedArticleActions(member('Editor'), article(), none), ['approve', 'requestChanges', 'reject']);
    assert.deepEqual(allowedArticleActions(member('Chief Editor'), article(), none), ['edit', 'approve', 'requestChanges', 'reject', 'delete']);
    assert.deepEqual(allowedArticleActions(ADMIN, article(), none), ['approve', 'requestChanges', 'reject', 'delete']);
    assert.deepEqual(allowedArticleActions(author, article({ status: 'changes_requested' }), none), ['edit', 'submit', 'withdraw', 'discard']);
  });

  it('turns the author to proposed edits and deletion requests once published; the Admin never edits', () => {
    const live = article({ status: 'published', securityLevel: 0 });
    assert.deepEqual(allowedArticleActions(member('Reporter', 5, 'author'), live, none), ['requestDeletion', 'propose']);
    assert.deepEqual(allowedArticleActions(member('Editor', 5, 'author'), live, none), ['edit', 'unpublish', 'requestDeletion']);
    assert.deepEqual(allowedArticleActions(ADMIN, live, none), ['unpublish', 'pin', 'delete']);
    const proposed = { revision: { status: 'submitted' as const }, deletionRequested: true };
    assert.deepEqual(allowedArticleActions(member('Editor'), live, proposed), ['unpublish', 'acceptRevision', 'requestRevisionChanges', 'rejectRevision']);
    assert.deepEqual(allowedArticleActions(ADMIN, live, proposed), ['unpublish', 'pin', 'delete', 'acceptDeletion', 'declineDeletion']);
    assert.equal(allowedArticleActions(member('Chief Editor'), article({ status: 'published', securityLevel: 1 }), none).includes('pin'), false, 'level 0 only');
  });
});
