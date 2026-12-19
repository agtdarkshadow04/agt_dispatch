import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { buttonRowAlignment, buttonStyleOf } from '../lib/buttons';
import type { HastNode } from '../lib/buttons';
import { parseUploadUrl } from '../lib/uploads';
import { safeHttpUrl } from '../lib/validation';

/**
 * The one Markdown renderer (SEC-12), as the AGT Event Calendar's. Article bodies can never load or run scripts:
 *  - raw HTML is never turned into elements: `remarkHtmlAsText` turns every raw-HTML node into plain text, which
 *    React escapes (never add rehype-raw, never use dangerouslySetInnerHTML, SEC-11);
 *  - `urlTransform` keeps only absolute http(s) URLs (SEC-13), this app's exact upload paths `/uploads/<id>.<ext>`
 *    (#9) and same-page `#fragment` links (GFM footnotes), neutralising `javascript:`, `data:` and other relative ones;
 *  - links open in a new tab with `rel="noopener noreferrer"`;
 *  - a link titled `button:primary`, `button:secondary` or `button:subtle` is styled as a button (#34), still an `<a>`
 *    under the same rules; a paragraph of buttons only shows them as a row, aligned as its first button's title says
 *    (`:left`, `:center` or `:right`, #47; centred without one);
 *  - footnotes get the reader's own heading and back-link labels;
 *  - images load from their own hosts lazily, with no referrer, and a broken one shows its alt text (plan §5.2).
 */

interface MdNode { type: string; value?: string; children?: MdNode[] }

const PHRASING_PARENTS = new Set(['paragraph', 'heading', 'emphasis', 'strong', 'delete', 'link', 'linkReference', 'tableCell']);

export function remarkHtmlAsText() {
  const visit = (node: MdNode) => {
    if (!node.children) return;
    const phrasing = PHRASING_PARENTS.has(node.type);
    node.children = node.children.map((child) => {
      if (child.type !== 'html') {
        visit(child);
        return child;
      }
      const text: MdNode = { type: 'text', value: child.value ?? '' };
      return phrasing ? text : { type: 'paragraph', children: [text] };
    });
  };
  return (tree: MdNode) => visit(tree);
}

/**
 * A link within the article, such as GFM's footnote references and back-links: `#` and a fragment of letters, digits,
 * `_`, `-`, `.` and percent-encoded non-ASCII bytes (`%80`–`%FF`, a label such as `café`), nothing else. Encoded ASCII
 * such as `%22` (`"`) stays out.
 */
const isFragment = (value: string) => /^#(?:[\w.-]|%[89A-Fa-f][0-9A-Fa-f])+$/.test(value);

/** An absolute http(s) URL, or exactly one of this app's upload paths (#9); null for anything else. */
const safeUrl = (value: string): string | null => (parseUploadUrl(value) ? value : safeHttpUrl(value));

export const markdownUrlTransform = (value: string): string => isFragment(value) ? value : safeUrl(value) ?? '';

/**
 * An image from an article: one of this app's uploads or an absolute http(s) URL (anything else shows nothing), loaded
 * lazily with no referrer; a broken one shows its alt text in brackets (plan §5.2). Also the article's cover.
 */
export function SafeImage({ src, alt, fallbackAlt, className = 'markdown-image' }: { src?: string; alt?: string; fallbackAlt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const safe = typeof src === 'string' ? safeUrl(src) : null;
  if (!safe || failed) {
    return alt ? <span className="markdown-image-fallback">[{alt}]</span> : null;
  }
  return (
    <img
      className={className}
      src={safe}
      alt={alt || fallbackAlt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export interface MarkdownLabels {
  /** The alt text of an image without one. */
  image: string;
  /** The heading of the footnotes section. */
  footnotes: string;
  /** The accessible name of a footnote's link back to its reference. */
  footnoteBack: string;
}

export function Markdown({ children, labels }: { children: string; labels: MarkdownLabels }) {
  const components: Components = {
    a: ({ href, title, children: linkChildren, node: _node, ...rest }) => {
      // Footnotes stay on the page, with the attributes GFM gives them (their ids and ARIA labels).
      if (href && isFragment(href)) return <a href={href} {...rest}>{linkChildren}</a>;
      const safe = href ? safeUrl(href) : null;
      if (!safe) return <span>{linkChildren}</span>;
      const style = buttonStyleOf(title);
      const className = style === null ? undefined
        : style === 'subtle' ? 'markdown-button markdown-button-subtle' : `markdown-button button button-${style}`;
      return <a href={safe} className={className} target="_blank" rel="noopener noreferrer">{linkChildren}</a>;
    },
    p: ({ children: paragraphChildren, node }) => {
      const align = buttonRowAlignment(node as HastNode | undefined);
      const className = align === null ? undefined : align === 'center' ? 'markdown-button-row' : `markdown-button-row markdown-button-row-${align}`;
      return <p className={className}>{paragraphChildren}</p>;
    },
    img: ({ src, alt }) => <SafeImage src={typeof src === 'string' ? src : undefined} alt={alt} fallbackAlt={labels.image} />,
  };
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkHtmlAsText]}
        remarkRehypeOptions={{ footnoteLabel: labels.footnotes, footnoteBackLabel: labels.footnoteBack }}
        urlTransform={markdownUrlTransform}
        components={components}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
