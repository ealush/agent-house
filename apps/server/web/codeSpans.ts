// What an agent sets in `backticks` in a question, a permission or an answer: drawn as code (Coded.tsx),
// never with the ticks.
import { linkSpans } from './links.ts';

/** Where one is in the text, ticks included, and where its code is within that. */
type Span = { from: number; to: number; code: [number, number]; block: boolean };

/**
 * Every span, in order: lines between two fences, or a run of ticks up to the next run as long on its
 * line. A run without its pair is text. Read once from end to end, however long: no pattern that starts
 * over at every tick.
 */
function spans(text: string): Span[] {
  const lines: Array<[number, number]> = [];
  for (let at = 0; at <= text.length; ) {
    const end = text.indexOf('\n', at);
    lines.push([at, end < 0 ? text.length : end]);
    at = end < 0 ? text.length + 1 : end + 1;
  }
  const out: Span[] = [];
  // The shortest fence known to have no end further on: a longer one has none either.
  let unended = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const [from, to] = lines[i];
    const line = text.slice(from, to);
    const fence = /^ *(`{3,})[^`]*$/.exec(line)?.[1].length ?? 0;
    if (fence && fence < unended) {
      let end = i + 1;
      while (end < lines.length && (/^ *(`{3,})\s*$/.exec(text.slice(...lines[end]))?.[1].length ?? 0) < fence) end++;
      if (end < lines.length) {
        const code = Math.min(to + 1, lines[end][0]);
        // The line breaks round it go with it: a block stands on lines of its own.
        out.push({ from: Math.max(0, from - 1), to: Math.min(text.length, lines[end][1] + 1), code: [code, Math.max(code, lines[end][0] - 1)], block: true });
        i = end;
        continue;
      }
      unended = fence;
    }
    const runs = [...line.matchAll(/`+/g)].map((m) => ({ at: from + m.index, long: m[0].length }));
    const next = new Map<number, number>();
    const pair = runs.map(() => -1);
    for (let r = runs.length - 1; r >= 0; r--) {
      pair[r] = next.get(runs[r].long) ?? -1;
      next.set(runs[r].long, r);
    }
    for (let r = 0; r < runs.length; r++) {
      if (pair[r] < 0) continue;
      const [a, b] = [runs[r], runs[pair[r]]];
      out.push({ from: a.at, to: b.at + b.long, code: [a.at + a.long, b.at], block: false });
      r = pair[r];
    }
  }
  return out;
}

/** The text in order, as it reads and as code. */
export function codeSpans(text: string): Array<string | { code: string; block: boolean }> {
  const out: ReturnType<typeof codeSpans> = [];
  let at = 0;
  for (const s of spans(text)) {
    // Two blocks one after the other share the line break between them.
    if (s.from > at) out.push(text.slice(at, s.from));
    out.push({ code: text.slice(...s.code), block: s.block });
    at = s.to;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The same words where only text goes: read aloud, a line's summary. */
export const uncoded = (text: string) => codeSpans(text).map((p) => (typeof p === 'string' ? p : p.block ? `\n${p.code}\n` : p.code)).join('');

/** The first `max` characters. Never half a span, which would show its tick: it ends before one, or, when the text begins with it, inside it with its ticks put back. Nor half a link, which would lead elsewhere: before it, or after it when the text begins with it. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const all = spans(text);
  const inside = all.find((s) => s.from < max && s.to > max);
  if (!inside) {
    const start = all.findLast((s) => s.to <= max)?.to ?? 0;
    const words = text.slice(start, all.find((s) => s.from >= max)?.from);
    const link = linkSpans(words).find((l) => start + l.from < max && start + l.to > max);
    const end = !link ? max : start + link.from || link.to;
    return end < text.length ? `${text.slice(0, end)}…` : text;
  }
  if (inside.from > 0) return `${text.slice(0, inside.from)}…`;
  const [a, b] = inside.code;
  if (b <= max) return `${text.slice(0, inside.to).trimEnd()}…`;
  return `${text.slice(0, a)}${text.slice(a, Math.max(a, max)).replace(/`+$/, '')}…${text.slice(b, inside.to)}`;
}
