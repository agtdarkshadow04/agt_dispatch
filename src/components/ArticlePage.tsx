import { useEffect, useRef, useState } from 'react';
import { agtDate, formatDay, formatReleaseDate } from '../lib/articles';
import type { Article } from '../lib/articles';
import { getArticle } from '../lib/articleApi';
import { ApiError } from '../lib/client';
import { downloadArticleMarkdown } from '../lib/download';
import { errorText } from '../lib/errors';
import { writeHref } from '../lib/pages';
import { getManagedArticle } from '../lib/writingApi';
import { formatTranslation } from '../translations';
import type { Translations } from '../translations';
import { Byline } from './ArticleTable';
import { Markdown, SafeImage } from './Markdown';
import { NavLink } from './NavLink';
import { ShareLinks } from './ShareLinks';

interface ArticlePageProps {
  id: string;
  readerKey: string;
  translations: Translations;
  locale: string;
  /** The reader's UTC offset, for the day an article was updated. */
  offsetMinutes: number;
  showLevel: boolean;
  onHome: () => void;
  onOpenAuthor: (id: string) => void;
  /** `site.publicUrl`, for the share links' address (#10). */
  publicUrl: string | null;
  /** Whether the reader writes (Reporter or above): only then does the page ask which edits they may make (#42). */
  writer: boolean;
  /** Opens the write page of this article. */
  onEdit: (id: string) => void;
}

/** What the signed-in writer may do to the article on its page (#42): edit it, propose an edit, or neither. */
type EditOffer = { kind: 'edit' } | { kind: 'propose'; open: boolean } | null;

/**
 * One article (`?article=<id>`, plan §6): its cover image (#9), title, byline with the civilization, both dates, location, category, the
 * body through the one Markdown renderer (SEC-12), "Updated" once an Editor has edited it, and the share links (#10). An article the reader
 * may not read looks exactly like one that does not exist (`404`).
 */
export function ArticlePage({
  id, readerKey, translations, locale, offsetMinutes, showLevel, onHome, onOpenAuthor, publicUrl, writer, onEdit,
}: ArticlePageProps) {
  const [article, setArticle] = useState<Article | null>(null);
  const [offer, setOffer] = useState<EditOffer>(null);
  const [error, setError] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setArticle(null);
    setError('');
    getArticle(id, controller.signal).then(setArticle).catch((caught: unknown) => {
      if (controller.signal.aborted) return;
      setError(caught instanceof ApiError && caught.status === 404 ? translations.articleUnavailable : errorText(caught, translations));
    });
    return () => controller.abort();
  }, [id, readerKey]);

  // Edit or Propose an edit, as on the writing lists' cards, for a writer whose actions allow it (#42). The server
  // decides: an article the writer may not handle answers `404` or no such action, and the page shows no button.
  useEffect(() => {
    setOffer(null);
    if (!writer || !article) return;
    const controller = new AbortController();
    getManagedArticle(article.id, controller.signal).then((managed) => {
      if (managed.actions.includes('edit')) setOffer({ kind: 'edit' });
      else if (managed.actions.includes('propose')) setOffer({ kind: 'propose', open: managed.revision !== null });
    }).catch(() => undefined);
    return () => controller.abort();
  }, [article, writer]);

  // Focus moves to the article's heading once it is shown (A11Y-3).
  useEffect(() => {
    if (article || error) headingRef.current?.focus();
  }, [article, error]);

  const back = (
    <NavLink href="/" onNavigate={onHome} className="back-link">{translations.backToFrontPage}</NavLink>
  );

  if (error) {
    return (
      <section className="state-panel article-missing" aria-labelledby="article-heading">
        <h1 id="article-heading" ref={headingRef} tabIndex={-1}>{translations.articleUnavailableHeading}</h1>
        <p role="alert">{error}</p>
        <p>{back}</p>
      </section>
    );
  }
  if (!article) return <p className="loading-note" role="status">{translations.loadingArticles}</p>;

  return (
    <article className="article-page" aria-labelledby="article-heading">
      <p>{back}</p>
      <header className="article-header">
        <p className="eyebrow">{article.category.name}</p>
        <h1 id="article-heading" ref={headingRef} tabIndex={-1}>{article.title}</h1>
        <p className="article-byline"><Byline article={article} translations={translations} onOpenAuthor={onOpenAuthor} /></p>
        <dl className="article-facts">
          <div>
            <dt>{translations.earthDate}</dt>
            <dd><time dateTime={article.releaseDate}>{formatReleaseDate(article.releaseDate, locale)}</time></dd>
          </div>
          <div>
            <dt>{translations.agtDate}</dt>
            <dd>{agtDate(article.releaseDate)}</dd>
          </div>
          {article.location && (
            <div>
              <dt>{translations.columnLocation}</dt>
              <dd>{article.location}</dd>
            </div>
          )}
          {showLevel && (
            <div>
              <dt>{translations.columnLevel}</dt>
              <dd>{article.securityLevel}</dd>
            </div>
          )}
        </dl>
        {article.lastEditedAt && (
          <p className="article-updated">
            {formatTranslation(translations.updatedOn, { date: formatDay(article.lastEditedAt, locale, offsetMinutes) })}
          </p>
        )}
      </header>
      {article.cover && (
        <figure className="article-cover">
          <SafeImage className="cover-image" src={article.cover.url} alt={article.cover.alt} fallbackAlt={translations.coverImage} />
        </figure>
      )}
      <Markdown
        labels={{
          image: translations.markdownImage,
          footnotes: translations.markdownFootnotes,
          footnoteBack: translations.markdownFootnoteBack,
        }}
      >{article.body}</Markdown>
      <ShareLinks article={article} translations={translations} publicUrl={publicUrl} />
      <p className="article-download">
        {offer && (
          <NavLink className="button button-secondary" href={writeHref(article.id)} onNavigate={() => onEdit(article.id)}>
            {offer.kind === 'edit' ? translations.edit : offer.open ? translations.editRevision : translations.proposeEdit}
          </NavLink>
        )}
        <button type="button" className="button button-secondary"
          onClick={() => void downloadArticleMarkdown({ ...article, level: article.securityLevel }, publicUrl)}>
          {translations.downloadMarkdown}
        </button>
      </p>
    </article>
  );
}
