import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { uploadIdsIn } from '../src/lib/uploads';

/** A Markdown syntax tree node, as far as this module reads it. */
interface MarkdownNode {
  type: string;
  url?: string;
  children?: MarkdownNode[];
}

const parser = unified().use(remarkParse).use(remarkGfm);
const BASE = 'http://local.invalid/';

/**
 * The uploads a URL can reach on this app, whatever its host (UPL-2, SEC-9): the path the browser and the server
 * would see, after dot segments, backslashes and percent-encoding are resolved. `https://host/uploads/./<id>.png`,
 * `/uploads\<id>.png` and `/upload%73/<id>.png` all name `<id>`.
 */
export function uploadIdsInUrl(url: string): string[] {
  let pathname: string;
  try {
    pathname = new URL(url.trim(), BASE).pathname;
  } catch {
    return [];
  }
  const ids = new Set<string>();
  for (let step = 0; step < 3; step += 1) {
    for (const id of uploadIdsIn(pathname.toLowerCase())) ids.add(id);
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      break;
    }
    if (decoded === pathname) break;
    // A decoded path can hold new dot segments or backslashes (`%2e%2e`, `%5c`): resolve it again.
    try {
      pathname = new URL(decoded.replace(/^[/\\]*/, '/'), BASE).pathname;
    } catch {
      pathname = decoded;
    }
  }
  return [...ids];
}

/**
 * The uploads an article's Markdown names (UPL-2): every link, image and reference definition URL as the renderer
 * reads it (entities and backslash escapes decoded by the same parser `react-markdown` uses), resolved by
 * `uploadIdsInUrl()`, together with any `/uploads/<id>.<ext>` the raw text holds. Errs on the side of finding more:
 * a use found here is only checked and recorded, never shown.
 */
export function uploadIdsInMarkdown(body: string): string[] {
  const ids = new Set(uploadIdsIn(body.toLowerCase()));
  const visit = (node: MarkdownNode) => {
    if (typeof node.url === 'string') for (const id of uploadIdsInUrl(node.url)) ids.add(id);
    for (const child of node.children ?? []) visit(child);
  };
  visit(parser.parse(body) as MarkdownNode);
  return [...ids];
}
