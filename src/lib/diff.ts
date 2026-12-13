/**
 * What a Reporter's proposed edit changes (#8, plan §4), as the HTF Operations Log's revisions show it: a line diff of
 * each changed field. Pure, no DOM.
 */
import { REVISION_FIELDS } from './articles';
import type { RevisionContent } from './articles';

export interface DiffLine { kind: 'same' | 'removed' | 'added'; text: string }

/**
 * The lines of `before` and `after` in order, each kept, removed or added, from their longest common subsequence.
 * An article is at most a few thousand lines, so the quadratic table stays small.
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const lengths = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lengths[i][j] = a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { lines.push({ kind: 'same', text: a[i] }); i += 1; j += 1; }
    else if (lengths[i + 1][j] >= lengths[i][j + 1]) { lines.push({ kind: 'removed', text: a[i] }); i += 1; }
    else { lines.push({ kind: 'added', text: b[j] }); j += 1; }
  }
  while (i < a.length) lines.push({ kind: 'removed', text: a[i++] });
  while (j < b.length) lines.push({ kind: 'added', text: b[j++] });
  return lines;
}

/** The fields whose text differs between the published article and the proposed edit, in the form's order. */
export function changedFields(published: RevisionContent, proposed: RevisionContent): (keyof RevisionContent)[] {
  return REVISION_FIELDS.filter((field) => published[field] !== proposed[field]);
}
