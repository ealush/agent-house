// Quotes in a text box. The box stays a native textarea (caret, undo, dictation, autocorrect, input
// methods), so a quote stands in its text as a few short lines, its face, begun with a mark nobody
// types; its whole body is kept here, found again by those lines wherever they come back (an undo, the
// session opened again). MentionLayer.tsx draws the quote's card over them. What the message says and
// where a quote goes is message.ts's; here only: the box's text to a message, and back.
import { attachmentChips, withAttachments } from './attachmentText.ts';
import type { Attachment } from './attachments.tsx';
import { fromText, readAt, toText, words, type Caret, type Message } from './message.ts';
import { quoted } from './snippetWords.ts';

/** An invisible separator: begins a face, so "> " lines of your own are never taken for one. */
const MARK = '\u2063';
const bodies = new Map<string, string>();
/** Signed out: no quote is left for whoever signs in next. */
export const forgetQuotes = () => bodies.clear();

export type Spot = { start: number; end: number; body: string };

/** Characters of a card's line on a phone, and of a face's: so short that it never wraps. */
const CARD_LINE = 40;
const FACE_LINE = 22;

/** The lines a quote takes in the box: two, or three for one that needs them. The first says its words, for a screen reader. */
function face(body: string): string {
  const shown = quoted(body) || body;
  const rows = shown.split('\n').reduce((n, l) => n + Math.ceil(l.length / CARD_LINE), 0);
  const one = shown.replace(/\s+/g, ' ');
  const said = one.length > FACE_LINE ? `${one.slice(0, FACE_LINE - 1).trimEnd()}…` : one;
  for (let mark = MARK; ; mark += MARK) {
    const f = `${mark}> ${said}${`\n>`.repeat(rows > 2 ? 2 : 1)}`;
    if ((bodies.get(f) ?? body) !== body) continue;
    bodies.set(f, body);
    return f;
  }
}

/** Where the box's text has quotes. What's typed right after a face, before it's put on a line of its own, isn't the face's. */
export function spots(text: string): Spot[] {
  const out: Spot[] = [];
  for (const f of text.matchAll(/\u2063+> [^\n]*\n>(?:\n>)?/g)) {
    // One of two lines, with a ">" of yours under it, isn't one of three.
    const all = [f[0], f[0].replace(/\n>$/, '')].find((x) => bodies.has(x));
    if (all) out.push({ start: f.index, end: f.index + all.length, body: bodies.get(all)! });
  }
  return out;
}

/** The box's text as the message it is. */
export function asMessage(text: string): Message {
  const m: Message = [];
  let at = 0;
  for (const s of spots(text)) {
    m.push(text.slice(at, s.start).replace(/\n$/, ''), { quote: s.body });
    at = s.end + (text[s.end] === '\n' ? 1 : 0);
  }
  m.push(text.slice(at));
  return m;
}

/** A message as the box's text: a face for each quote. An empty stretch before the first has no line. */
export const show = (m: Message): string => m.map((x, i) => (typeof x === 'string' ? x : `${i > 1 || m[0] ? '\n' : ''}${face(x.quote)}\n`)).join('');

/** What the box's text says: each quote whole. */
export const full = (text: string): string => (text.includes(MARK) ? toText(asMessage(text)).replaceAll(MARK, '') : text);
/** A text put in the box: its quotes as faces. `full` of it is that text again. */
export const shown = (text: string): string => show(fromText(text));

/** The caret in the box's text as one in its message, and back. */
export function caretIn(text: string, at: number): Caret {
  const before = spots(text).filter((s) => s.end < at || (s.end === at && s.end === text.length));
  const last = before.at(-1);
  return [before.length * 2, Math.max(0, at - (last ? last.end + 1 : 0))];
}
export function caretAt(m: Message, [p, at]: Caret): number {
  return show([...m.slice(0, p), '']).length + Math.min(at, words(m, p).length);
}

/** A box whose quotes are words still, with them as faces and the caret where it was (`ours`: readAt). */
export function asCards(text: string, at: number, ours: boolean): { text: string; caret: number } {
  const w = readAt(text, at, ours);
  return { text: show(w.message), caret: caretAt(w.message, w.caret) };
}

/** `withAttachments` for a box with quotes: each file's path where its chip is, the others in front of your first words, never in a quote. */
export function withFiles(files: Attachment[], text: string): string {
  if (!text.includes(MARK)) return withAttachments(files, text);
  let left = files;
  const m = asMessage(text).map((x) => {
    if (typeof x !== 'string') return x;
    const mine = attachmentChips(left, x).map((c) => c.file);
    left = left.filter((f) => !mine.includes(f));
    return mine.length ? withAttachments(mine, x) : x;
  });
  if (left.length) m[0] = withAttachments(left, words(m, 0));
  return toText(m).replaceAll(MARK, '');
}

/** Where a caret or a selection may stand: never in a quote, which is picked whole. `down`: it was moving on. */
export function outside(text: string, from: number, to: number, backward: boolean, down: boolean): [number, number] | null {
  let [a, z] = [from, to];
  for (const s of spots(text)) {
    // Over a quote that begins the message, its very start is the line over it.
    const over = Math.max(0, s.start - 1);
    const below = Math.min(s.end + 1, text.length);
    if (a === z) {
      // Right before one that has no line of its own yet (it begins the message, or you're typing over it) is yours.
      const yours = a === s.start && text[a - 1] !== '\n';
      if (a >= s.start && a <= s.end && !yours) return down ? [below, below] : [over, over];
    } else {
      if (a > s.start && a <= s.end) a = backward && down ? below : s.start;
      if (z >= s.start && z < s.end && z > a) z = !backward && !down ? over : s.end;
    }
  }
  return a === from && z === to ? null : [Math.min(a, z), Math.max(a, z)];
}

/**
 * A change the browser made to the box's text (typing, a drop, a correction), with its quotes whole
 * again: one cut into goes altogether, what was put inside one goes under it, and each keeps a line of its own.
 */
export function mend(was: string, now: string, caret: number): { text: string; caret: number } {
  if (!was.includes(MARK) && !now.includes(MARK)) return { text: now, caret };
  let text = now;
  let at = caret;
  // What changed: all between the start and the end the two have in common, the caret being where it ended.
  const most = Math.min(was.length, now.length);
  let tail = 0;
  while (tail < Math.min(most, now.length - caret) && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  let head = 0;
  while (head < most - tail && was[head] === now[head]) head++;
  let [a, z] = [head, was.length - tail];
  const put = now.slice(head, now.length - tail);
  let cut = false;
  for (const s of spots(was)) {
    if (a === z ? a > s.start && a < s.end : a < s.end && z > s.start && (a > s.start || z < s.end)) {
      cut = true;
      if (a === z) a = z = s.end;
      else [a, z] = [Math.min(a, s.start), Math.max(z, s.end)];
    }
  }
  if (cut) {
    text = was.slice(0, a) + put + was.slice(z);
    at = a + put.length;
  }
  let moved = 0;
  for (const s of spots(text)) {
    const [start, end] = [s.start + moved, s.end + moved];
    if (start > 0 && text[start - 1] !== '\n') {
      text = `${text.slice(0, start)}\n${text.slice(start)}`;
      if (at > start) at++;
      moved++;
    }
    const to = end + (text[start] === '\n' ? 1 : 0);
    if (text[to] !== '\n') {
      text = `${text.slice(0, to)}\n${text.slice(to)}`;
      if (at >= to) at++;
      moved++;
    }
  }
  return { text, caret: at };
}
