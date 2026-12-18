import { articleFileName, articleToMarkdown, exportBase } from './articleMarkdown';
import type { ExportableArticle } from './articleMarkdown';

/** Saves `blob` as a file named `fileName` through a temporary link. */
export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoking right after click() can cancel a large download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * **Download as Markdown** (#33): one article as a `.md` file, built in the browser from what the reader already has,
 * with upload links absolute on `site.publicUrl` or this page's origin, as the bulk export writes them.
 */
export function downloadArticleMarkdown(article: ExportableArticle, publicUrl: string | null) {
  const text = articleToMarkdown(article, exportBase(publicUrl, window.location.origin));
  downloadBlob(new Blob([text], { type: 'text/markdown;charset=utf-8' }), articleFileName(article));
}
