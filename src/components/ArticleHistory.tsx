import type { ArticleEvent } from '../lib/articles';
import { formatTimestamp } from '../lib/articles';
import type { Translations } from '../translations';

/** The steps of an article's history (plan §4), as `article_events` records them. */
export const EVENT_ACTIONS = [
  'created', 'submitted', 'resubmitted', 'withdrawn', 'redrafted', 'changes_requested', 'rejected', 'approved', 'published',
  'unscheduled', 'unpublished', 'republished', 'pinned', 'unpinned', 'edited', 'announce_on', 'announce_off', 'announce_cleared',
  'deleted', 'restored', 'deletion_requested', 'deletion_accepted', 'deletion_declined', 'revision_submitted', 'revision_accepted',
  'revision_changes_requested', 'revision_rejected', 'revision_withdrawn',
] as const;

/** An article's history (#8), oldest first, for its author, Editors and the Admin. */
export function ArticleHistory({ events, translations: t, locale, offsetMinutes, headingLevel = 2 }: {
  events: ArticleEvent[];
  translations: Translations;
  locale: string;
  offsetMinutes: number;
  headingLevel?: 2 | 3 | 4;
}) {
  if (events.length === 0) return null;
  const Heading = (['h2', 'h3', 'h4'] as const)[headingLevel - 2];
  return (
    <section className="article-history">
      <Heading>{t.history}</Heading>
      <ol>
        {events.map((event) => (
          <li key={event.id}>
            <p>
              <strong>{(t as Record<string, string>)[`event.${event.action}`] ?? event.action}</strong>
              {' · '}{event.actorName}
              {' · '}<time dateTime={event.createdAt}>{formatTimestamp(event.createdAt, locale, offsetMinutes)}</time>
            </p>
            {event.note && <p className="article-history-note">{event.note}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}

const NOTED = ['changes_requested', 'rejected', 'unpublished', 'deletion_declined', 'revision_changes_requested', 'revision_rejected'];
const CLEARS = ['submitted', 'resubmitted', 'approved', 'published', 'republished', 'revision_submitted', 'revision_accepted', 'revision_withdrawn'];

/**
 * The latest note for the author: why their article or (with `revision`) their proposed edit was sent back, rejected or
 * taken down, until they act on it.
 */
export function latestNote(events: ArticleEvent[], revision = false): ArticleEvent | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (revision !== event.action.startsWith('revision_') && event.action !== 'unpublished') continue;
    if (NOTED.includes(event.action) && event.note) return event;
    if (CLEARS.includes(event.action)) return null;
  }
  return null;
}
