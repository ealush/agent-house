// Send to…: whose summary it starts with, and the words it writes in the box. The app works both out the
// same way (apps/ios/Sources/Models/SendToWords.swift); both are held to packages/protocol/send-to-cases.json.
import type { Subscription } from './api.ts';
import { handoffText } from './gui/reducer.ts';

/** "No summary", among what was used (the host's `summaryUsed`). */
export const NO_SUMMARY = 'none';
const TITLE_MAX = 80;
const HEADING = 'Session summary:';

/** A session's name on one line, between quotes: no line breaks, nothing that turns the text's direction, cut when it's long. */
function named(title: string): string {
  const line = title.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\s\p{Cc}]+/gu, ' ').trim().replace(/"/g, "'");
  const all = [...line];
  return all.length > TITLE_MAX ? `${all.slice(0, TITLE_MAX - 1).join('').trimEnd()}…` : line;
}

/** The message's first line: whom it's from. By `uid` it's a link, drawn with the session's name; by its name where that session isn't known (null). */
export function fromLine(title: string, uid: string | null): string {
  const name = uid ? `#${uid}` : named(title) && `"${named(title)}"`;
  return name && `From ${name}`;
}

/** Whether the message still begins with `line`: you didn't take it out. */
export const begins = (text: string, line: string): boolean => !!line && (text === line || text.startsWith(`${line}\n`));

/** The message with another first line: only where the one put in still stands. `was` '': none was. */
export function aimed(text: string, was: string, now: string): string {
  if (was === now) return text;
  if (!was) return text.trim() ? `${now}\n\n${text}` : now;
  if (!begins(text, was)) return text;
  const rest = text.slice(was.length);
  return now ? now + rest : rest.replace(/^\n+/, '');
}

/** Where `part` stands in `text` as paragraphs of its own, or -1. */
function standsAt(text: string, part: string): number {
  for (let at = part ? text.indexOf(part) : -1; at >= 0; at = text.indexOf(part, at + 1)) {
    const end = at + part.length;
    if ((at === 0 || text.slice(0, at).endsWith('\n\n')) && (end === text.length || text.startsWith('\n\n', end) || !text.slice(end).trim())) return at;
  }
  return -1;
}

/** `part`, found at `at`, taken out for `now`. */
function swapped(text: string, at: number, part: string, now: string): string {
  const after = text.slice(at + part.length);
  return now ? text.slice(0, at) + now + after : (text.slice(0, at) + after.replace(/^\n+/, '')).trimEnd();
}

/**
 * The message with another summary in it: `was` is the one put in before ('': none), `latest` the reply under it, `line` its
 * first line. What you wrote stays, wherever it stands; null when the summary itself is yours by now, so no other goes in.
 */
export function withSummary(text: string, line: string, was: string, now: string, latest: string): string | null {
  const [before, after] = [handoffText(was, latest), handoffText(now, latest)];
  const at = standsAt(text, before);
  if (at >= 0) return swapped(text, at, before, after);
  const top = begins(text, line) ? line : '';
  const own = text.slice(top.length).trim();
  if (!own) return [top, after].filter(Boolean).join('\n\n');
  const [old, next] = [handoffText(was, ''), handoffText(now, '')];
  const oldAt = standsAt(text, old);
  if (oldAt >= 0) return swapped(text, oldAt, old, next);
  if (text.split('\n').includes(HEADING)) return null;
  return next ? [top, next, own].filter(Boolean).join('\n\n') : text;
}

/** What it starts with: what you used last, else the one that answers wherever nothing is picked. '' with none connected. */
export function firstPick(subs: Subscription[], used: string[]): string {
  if (!subs.length) return '';
  return used.find((id) => id === NO_SUMMARY || subs.some((s) => s.id === id)) ?? (subs.find((s) => s.isDefault) ?? subs[0]!).id;
}

/** The one asked, once, when the one it started with fails: the next you've had a summary from. */
export const nextPick = (subs: Subscription[], used: string[], failed: string): Subscription | undefined =>
  used.filter((id) => id !== failed).map((id) => subs.find((s) => s.id === id)).find(Boolean);

/** Why there's no summary from it, in one line: the provider's words, or its bare number when it has none. */
export const couldnt = (name: string, why: string): string => `${name} couldn’t: ${why.trim().replace(/^chat provider(?:: (?:\d{3} (?=\S))?| )/, '').replace(/[.\s]+$/, '')}.`;
/** …and whose is there instead. */
export const fellBack = (name: string, why: string, other: string): string => `${couldnt(name, why)} Summary by ${other}.`;
