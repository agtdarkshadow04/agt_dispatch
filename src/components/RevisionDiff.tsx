import type { ManagedArticle, RevisionContent } from '../lib/articles';
import { changedFields, lineDiff } from '../lib/diff';
import type { Translations } from '../translations';

/** A proposed edit beside the published article (#8, plan §4): each changed field as a line diff. */
export function RevisionDiff({ article, proposed, translations: t }: { article: ManagedArticle; proposed: RevisionContent; translations: Translations }) {
  const published: RevisionContent = { title: article.title, summary: article.summary, body: article.body, location: article.location };
  const fields = changedFields(published, proposed);
  const label: Record<keyof RevisionContent, string> = { title: t.fieldTitle, summary: t.fieldSummary, body: t.fieldBody, location: t.columnLocation };
  if (fields.length === 0) return <p className="field-help">{t.revisionNoChanges}</p>;
  return (
    <div className="revision-diff">
      <p className="field-help">{t.revisionDiffLegend}</p>
      {fields.map((field) => (
        <section key={field} className="revision-field">
          <h3>{label[field]}</h3>
          <pre className="diff-lines">
            {lineDiff(published[field], proposed[field]).map((line, index) => (
              <span key={index} className={`diff-${line.kind}`}>
                {line.kind === 'removed' ? <del><span className="sr-only">{t.diffRemoved} </span>{line.text || ' '}</del>
                  : line.kind === 'added' ? <ins><span className="sr-only">{t.diffAdded} </span>{line.text || ' '}</ins>
                    : line.text || ' '}
                {'\n'}
              </span>
            ))}
          </pre>
        </section>
      ))}
    </div>
  );
}
