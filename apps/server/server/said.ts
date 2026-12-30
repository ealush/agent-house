// What counts as words somebody here said, and how a preview flattens them.
// Kept free of Node imports so both server/replies.ts and the web's late-loaded
// session preview apply the exact same rules.
import type { Entry } from './feed/schema.ts';

const MAX_CHARS = 300;

/** Harness wrappers around a typed command or its output, which nobody said. */
export const WRAPPER = /^<(command-|local-command-|system-reminder|bash-|user-memory-input)/;

/** Plain words for a one- or two-line preview: no Markdown marks, no runs of whitespace. */
export function plain(text: string): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > MAX_CHARS ? flat.slice(0, MAX_CHARS - 1).trimEnd() + '…' : flat;
}

/** The words of a message somebody here said (not a tool, not one from another session, not a harness wrapper), or null. */
export function wordsOf(e: Entry): string | null {
  if ((e.role !== 'assistant' && e.role !== 'user') || e.from || !Array.isArray(e.parts)) return null;
  const words = e.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n').trim();
  return !words || WRAPPER.test(words) ? null : words;
}
