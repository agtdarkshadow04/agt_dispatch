import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { safeHttpUrl } from '../lib/validation';

/**
 * The one Markdown renderer (SEC-12), as the AGT Event Calendar's. Article bodies can never load or run scripts:
 *  - raw HTML is never turned into elements: `remarkHtmlAsText` turns every raw-HTML node into plain text, which
 *    React escapes (never add rehype-raw, never use dangerouslySetInnerHTML, SEC-11);
 *  - `urlTransform` keeps only absolute http(s) URLs (SEC-13) and same-page `#fragment` links (GFM footnotes),
 *    neutralising `javascript:`, `data:` and relative ones;
 *  - links open in a new tab with `rel="noopener noreferrer"`;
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

/** A link within the article, such as GFM's footnote references and back-links: `#` and a fragment, nothing else. */
const isFragment = (value: string) => /^#[\w-]+$/.test(value);

export const markdownUrlTransform = (value: string): string => isFragment(value) ? value : safeHttpUrl(value) ?? '';

function ExternalImage({ src, alt, fallbackAlt }: { src?: string; alt?: string; fallbackAlt: string }) {
  const [failed, setFailed] = useState(false);
  const safe = typeof src === 'string' ? safeHttpUrl(src) : null;
  if (!safe || failed) {
    return alt ? <span className="markdown-image-fallback">[{alt}]</span> : null;
  }
  return (
    <img
      className="markdown-image"
      src={safe}
      alt={alt || fallbackAlt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export function Markdown({ children, imageAlt }: { children: string; imageAlt: string }) {
  const components: Components = {
    a: ({ href, children: linkChildren, node: _node, ...rest }) => {
      // Footnotes stay on the page, with the attributes GFM gives them (their ids and ARIA labels).
      if (href && isFragment(href)) return <a href={href} {...rest}>{linkChildren}</a>;
      const safe = href ? safeHttpUrl(href) : null;
      return safe ? (
        <a href={safe} target="_blank" rel="noopener noreferrer">{linkChildren}</a>
      ) : (
        <span>{linkChildren}</span>
      );
    },
    img: ({ src, alt }) => <ExternalImage src={typeof src === 'string' ? src : undefined} alt={alt} fallbackAlt={imageAlt} />,
  };
  return (
    <div className="markdown-body">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkHtmlAsText]} urlTransform={markdownUrlTransform} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
