/**
 * Sanitized markdown -> HTML pipeline.
 *
 * Security contract (see AGENTS.md and the adventure-log plan):
 *
 *   Raw HTML and <script> in the source MUST NEVER reach the DOM as
 *   markup. This pipeline:
 *
 *     1. Parses markdown (CommonMark via remark-parse + GFM tables /
 *        task lists / strikethrough via remark-gfm). Raw HTML in the
 *        source is captured as `html` mdast nodes — NOT executed.
 *     2. remark-rehype with `allowDangerousHtml: true` forwards those
 *        raw spans to the hast tree as `raw` nodes (still inert —
 *        hast `raw` is an opaque string, never parsed as elements).
 *     3. `rehypeEscapeRaw` (below) rewrites every `raw` node into a
 *        plain `text` node carrying the original literal characters.
 *        rehype-stringify HTML-escapes text node values, so
 *        `<script>alert(1)</script>` serializes to
 *        `&lt;script&gt;alert(1)&lt;/script&gt;` — the user sees their
 *        literal text, the browser never parses it.
 *     4. Public shares replace images with text and wrap tables.
 *     5. rehype-sanitize with a policy-specific schema strips/neutralizes
 *        anything that slipped through as defense-in-depth (e.g.
 *        `javascript:` link URLs, disallowed attributes). With raw
 *        nodes already converted to text this is belt-and-suspenders,
 *        but it stays so the pipeline remains safe even if a future
 *        plugin reintroduces element nodes.
 *
 * Nothing here executes or interprets HTML. The output is a sanitized
 * HTML string safe to inject via `dangerouslySetInnerHTML`.
 *
 * Each policy has a reusable pipeline. Only the app uses the render LRU.
 */

import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

/** A hast `raw` node (carries literal HTML characters as `value`). */
interface RawNode {
  type: 'raw';
  value: string;
}

interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

/**
 * Rewrite every `raw` hast node into a `text` node carrying the same
 * literal characters. rehype-stringify HTML-escapes text values on
 * serialization, so the original markup is shown verbatim to the user
 * without the browser ever interpreting it.
 *
 * Walking manually (rather than via `unist-util-visit`) keeps the
 * dependency surface small and the traversal order obvious.
 */
function rehypeEscapeRaw() {
  return (tree: Node) => walk(tree);
  function walk(node: Node): void {
    if (!node.children) return;
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      if (!child) continue;
      if (child.type === 'raw') {
        const raw = child as unknown as RawNode;
        node.children[i] = { type: 'text', value: raw.value } as Node;
      } else {
        walk(child);
      }
    }
  }
}

/**
 * URI schemes are case-insensitive, but rehype-sanitize's allowlist check
 * expects canonical lower-case schemes. Normalize only the scheme token so
 * HTTPS/HTTP/MAILTO URLs retain the same path, query, fragment and case while
 * the existing sanitizer still decides which protocols are allowed.
 */
function rehypeNormalizeUrlScheme() {
  return (tree: Node) => walk(tree);
  function walk(node: Node): void {
    if (node.type === 'element' && node.properties) {
      for (const property of ['href', 'src']) {
        const value = node.properties[property];
        if (typeof value !== 'string') continue;
        node.properties[property] = value.replace(
          /^([A-Za-z][A-Za-z0-9+.-]*):/,
          (_match, scheme: string) => `${scheme.toLowerCase()}:`,
        );
      }
    }
    node.children?.forEach(walk);
  }
}

/**
 * Shares must not request images. Keep alt text in text context (even when it
 * looks like HTML), and let wide tables scroll within their own wrapper.
 */
function rehypePublicShare() {
  return (tree: Node) => walk(tree);
  function walk(node: Node): void {
    if (!node.children) return;
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      if (child?.type !== 'element') continue;
      if (child.tagName === 'img') {
        const alt = child.properties?.alt;
        node.children[i] = { type: 'text', value: typeof alt === 'string' ? alt : '' };
        continue;
      }
      walk(child);
      if (child.tagName === 'table') {
        node.children[i] = {
          type: 'element',
          tagName: 'div',
          properties: { className: ['prose-table'] },
          children: [child],
        };
      }
    }
  }
}

const base = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeEscapeRaw)
  .use(rehypeNormalizeUrlScheme);

const processor = base().use(rehypeSanitize, defaultSchema).use(rehypeStringify);
const publicShareProcessor = base()
  .use(rehypePublicShare)
  .use(rehypeSanitize, {
    ...defaultSchema,
    tagNames: defaultSchema.tagNames?.filter((tag) => tag !== 'img'),
    attributes: {
      ...defaultSchema.attributes,
      div: [['className', 'prose-table']],
    },
  })
  .use(rehypeStringify);

const markdownParser = unified().use(remarkParse).use(remarkGfm);

/**
 * Whether a Markdown document contains GFM tables, which tiptap-markdown
 * cannot round-trip. Keep those documents in source mode so loading or
 * switching editor surfaces never rewrites their table syntax.
 */
export function containsGfmTableSyntax(src: string): boolean {
  if (!src) return false;
  const root = markdownParser.parse(src) as Node;
  return hasTable(root);

  function hasTable(node: Node): boolean {
    return node.type === 'table' || !!node.children?.some(hasTable);
  }
}

/**
 * Bounded LRU of rendered output keyed by source. Long lists (the campaign
 * library, the adventure log) remount the same descriptions on every filter,
 * tab switch and refetch; the pipeline is by far the most expensive part of
 * those renders, so identical input is served from here synchronously.
 */
const RENDER_CACHE_LIMIT = 500;
const renderCache = new Map<string, string>();

function remember(src: string, html: string): void {
  renderCache.delete(src);
  renderCache.set(src, html);
  if (renderCache.size > RENDER_CACHE_LIMIT) {
    const oldest = renderCache.keys().next().value;
    if (oldest !== undefined) renderCache.delete(oldest);
  }
}

/** Sanitized HTML for `src` if it was rendered recently, without re-running the pipeline. */
export function peekRenderedMarkdown(src: string): string | undefined {
  if (!src) return '';
  const html = renderCache.get(src);
  if (html !== undefined) remember(src, html);
  return html;
}

/**
 * Render a markdown source string to a sanitized HTML string.
 *
 * Never throws on malformed input; an empty/failed render yields ''.
 */
export async function renderMarkdown(
  src: string,
  policy: 'app' | 'public-share' = 'app',
): Promise<string> {
  if (!src) return '';
  try {
    // Shares already deduplicate sources per sheet. Never read or populate the app LRU.
    if (policy === 'public-share') return String(await publicShareProcessor.process(src));
    const cached = peekRenderedMarkdown(src);
    if (cached !== undefined) return cached;
    const html = String(await processor.process(src));
    remember(src, html);
    return html;
  } catch {
    return '';
  }
}

export { RENDER_CACHE_LIMIT, rehypeEscapeRaw };
export type { RawNode };
