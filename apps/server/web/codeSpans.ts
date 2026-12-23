// What an agent sets in `backticks` in a question, a permission or an answer: drawn as code (Coded.tsx),
// never with the ticks.

/** A fenced block of lines, or a span on its line, however many ticks it's in. */
const SPAN = /\n?^ *```[^`\n]*\n([^]*?)\n? *```[ \t]*$\n?|(`+)([^`\n](?:[^\n]*?[^`\n])?)\2(?!`)/gm;

/** The text in order, as it reads and as code. */
export function codeSpans(text: string): Array<string | { code: string; block: boolean }> {
  const out: ReturnType<typeof codeSpans> = [];
  let at = 0;
  for (const m of text.matchAll(SPAN)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push({ code: m[1] ?? m[3], block: m[1] !== undefined });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The same words where only text goes: read aloud, a line's summary. */
export const uncoded = (text: string) => codeSpans(text).map((p) => (typeof p === 'string' ? p : p.block ? `\n${p.code}\n` : p.code)).join('');

/** The first `max` characters, never cut inside a span: half of one would show its tick. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const inside = [...text.matchAll(SPAN)].find((m) => m.index < max && m.index + m[0].length > max);
  return `${text.slice(0, inside?.index || max)}…`;
}
