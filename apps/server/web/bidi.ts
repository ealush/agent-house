// Right-to-left text (Hebrew, Arabic, Persian, Urdu, Syriac, Thaana, N'Ko …) reads as it's written.
// Each block takes its direction from its first strong letter, as HTML's dir="auto" (Unicode's P2
// and P3) and every chat app do: a Hebrew paragraph is right-aligned with its list markers and its
// quote's bar on the right, an English one under it stays left. The page's own chrome keeps its
// direction; only what people and agents wrote turns. The app does the same (TextDirection.swift).
//
// Code is left-to-right, whatever language its strings and comments are in: a fence stays LTR
// unless it's plain text (no language) that starts in an RTL script. Inline code and links are
// isolated runs inside their sentence, each in its own direction, and don't decide the sentence's:
// "`npm test` מריץ את הבדיקות" is a Hebrew sentence that starts with code.

export type Direction = 'ltr' | 'rtl';

// The blocks Unicode gives to the scripts written right to left (their letters are bidi class R or
// AL): Hebrew, Arabic (its tatweel too), Syriac, Thaana, N'Ko, Samaritan, Mandaic, their presentation
// forms, and the historic and newer ones (Old Hungarian, Old Turkic, Adlam, Hanifi Rohingya, Yezidi …).
// A letter in one is strong RTL; any other letter strong LTR. The same ranges as the app's
// TextDirection.swift.
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
const LETTER = /\p{L}/u;

/** The direction of `text`'s first strong letter; null when it has none (digits, punctuation, emoji). */
export function firstStrong(text: string): Direction | null {
  for (const ch of text) {
    if (ch === '‏' || ch === '؜') return 'rtl'; // RLM, ALM
    if (ch === '‎') return 'ltr'; // LRM
    if (LETTER.test(ch)) return RTL.test(ch) ? 'rtl' : 'ltr';
  }
  return null;
}

/** Whether `text` has a letter of a right-to-left script anywhere. */
export const hasRtl = (text: string) => RTL.test(text);

// ---------- Markdown (rehype): a direction on every block, isolates on every inline run.

type HastNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };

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

function text(node: HastNode): string {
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
