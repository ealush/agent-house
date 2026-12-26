// The direction of each block of Markdown, for a reader of Hebrew or Arabic: loaded with what draws it.
import { type Direction, firstStrong, type HastNode } from './bidi.ts';

/** Blocks that take their own direction from their own words. */
const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'table', 'th', 'td', 'dt', 'dd', 'summary', 'figcaption']);

/** Inline runs drawn apart from their sentence: they never decide its direction. */
const RUNS = new Set(['code', 'a', 'kbd', 'samp']);

/** A fence in one of these is prose, and reads in its own direction. */
const PLAIN = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'markdown', 'md']);

/** A block's first strong letter, not counting its code or links (runs of their own) or code
 *  blocks: each piece of text is read once, up to the first that decides. */
function firstWords(node: HastNode, top = true): Direction | null {
  if (node.type === 'text') return firstStrong(node.value ?? '');
  if (node.type !== 'element' && node.type !== 'root') return null;
  if (!top && node.tagName && (RUNS.has(node.tagName) || node.tagName === 'pre')) return null;
  for (const child of node.children ?? []) {
    const dir = firstWords(child, false);
    if (dir) return dir;
  }
  return null;
}

/** The direction of a block's words: its own text first, then (all of it code or links) theirs. */
function blockDirection(node: HastNode): Direction | null {
  return firstWords(node) ?? firstStrong(text(node));
}

export function text(node: HastNode): string {
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(text).join('');
}

function language(pre: HastNode): string {
  const code = pre.children?.find((c) => c.type === 'element' && c.tagName === 'code');
  const names = code?.properties?.className;
  const list = Array.isArray(names) ? names.map(String) : typeof names === 'string' ? names.split(/\s+/) : [];
  return list.find((c) => c.startsWith('language-'))?.slice('language-'.length).toLowerCase() ?? '';
}

/** A fence's direction: code reads left to right; plain text that starts in an RTL script, right to left. */
export function fenceDirection(lang: string, body: string): Direction {
  return PLAIN.has(lang.toLowerCase()) && firstStrong(body) === 'rtl' ? 'rtl' : 'ltr';
}

function visit(node: HastNode, parent: HastNode | null) {
  if (node.type === 'element' && node.tagName) {
    const props = (node.properties ??= {});
    if (props.dir === undefined) {
      if (node.tagName === 'pre') props.dir = fenceDirection(language(node), text(node));
      else if (BLOCKS.has(node.tagName)) {
        const dir = blockDirection(node);
        if (dir) props.dir = dir;
      }
      // Its own direction, isolated (HTML gives [dir] unicode-bidi: isolate): a path's dots and
      // slashes stay where they are in a Hebrew sentence, and a Hebrew link in an English one.
      else if (RUNS.has(node.tagName) && !(node.tagName === 'code' && parent?.tagName === 'pre')) props.dir = 'auto';
    }
  }
  for (const child of node.children ?? []) visit(child, node);
}

/** A rehype plugin: every block of the message in its own direction. */
export function rehypeDirection() {
  return (tree: HastNode) => visit(tree, null);
}
