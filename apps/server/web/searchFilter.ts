import type { HistoryItem, Win } from './api.ts';
import type { Note } from './notes.ts';
import { lastActive } from './sessionOrder.ts';

// Search's chips, as the app has them (apps/ios InboxView's filter chips, #213): where the
// sessions stand (any of several), where the words are looked for, who said them, since when,
// and on which host. The status narrows the lists alone (what was said has no status); since
// when and the host narrow the lists and what was said; look-in and who said it, what was said.

/** Where a session stands: running ones as the Inbox sorts them, past ones cut off (to restore) or ended. */
export type StatusPick = 'needsYou' | 'working' | 'idle' | 'interrupted' | 'ended';
export const STATUS_PICKS: Array<[StatusPick, string]> = [
  ['needsYou', 'Needs you'],
  ['working', 'Working'],
  ['idle', 'Idle'],
  ['interrupted', 'Interrupted'],
  ['ended', 'Ended'],
];

/** Since when: the app's presets, or a custom range of days (the web's From and To). */
export type Since = 'any' | 'day' | 'week' | 'month' | 'custom';
export const SINCE: Array<[Exclude<Since, 'custom'>, string]> = [
  ['any', 'Any time'],
  ['day', 'Past day'],
  ['week', 'Past week'],
  ['month', 'Past month'],
];
const DAYS: Record<Since, number> = { any: 0, day: 1, week: 7, month: 30, custom: 0 };

export type SearchFilters = {
  statuses: StatusPick[];
  scope: 'all' | 'transcripts' | 'chats';
  role: '' | 'user' | 'agent';
  since: Since;
  /** A custom range's first and last days (YYYY-MM-DD, as a date field has them); either may be ''. */
  from: string;
  to: string;
  /** One host's sessions and words; null for every host. */
  host: string | null;
};
export const NO_FILTERS: SearchFilters = { statuses: [], scope: 'all', role: '', since: 'any', from: '', to: '', host: null };

/** How many chips narrow anything. */
export const filtersOn = (f: SearchFilters) => [f.statuses.length > 0, f.scope !== 'all', !!f.role, f.since !== 'any', !!f.host].filter(Boolean).length;

/** The chip's words: what's picked, or how many. */
export function statusLabel(picked: readonly StatusPick[]): string {
  const named = STATUS_PICKS.filter(([s]) => picked.includes(s)).map(([, label]) => label);
  if (!named.length) return 'Any status';
  return named.length <= 2 ? named.join(', ') : `${named.length} statuses`;
}

export const liveStatus = (w: Pick<Win, 'status'>): StatusPick => (w.status === 'waiting' ? 'needsYou' : w.status === 'busy' ? 'working' : 'idle');
export const pastStatus = (h: Pick<HistoryItem, 'interrupted'>): StatusPick => (h.interrupted ? 'interrupted' : 'ended');

/** When a preset starts, in ms; null for any time (and for a custom range: rangeOf). */
export const sinceFrom = (since: Since, now = Date.now()): number | null => (since === 'any' || since === 'custom' ? null : now - DAYS[since] * 86_400_000);

/**
 * The time the When chip keeps, in ms, either end open (null): a preset's start, or a custom
 * range from the start of its first day through the end of its last (UTC days, as the web's date
 * fields have always been sent).
 */
export function rangeOf(f: Pick<SearchFilters, 'since' | 'from' | 'to'>, now = Date.now()): { from: number | null; to: number | null } {
  if (f.since !== 'custom') return { from: sinceFrom(f.since, now), to: null };
  const day = (d: string, time: string) => (d ? Date.parse(`${d}T${time}Z`) : NaN);
  const from = day(f.from, '00:00:00');
  const to = day(f.to, '23:59:59.999');
  return { from: Number.isNaN(from) ? null : from, to: Number.isNaN(to) ? null : to };
}
const within = (ms: number, r: { from: number | null; to: number | null }) => (r.from === null || ms >= r.from) && (r.to === null || ms <= r.to);

/** The live sessions the chips keep (the words are matched apart). */
export function filterLive<T extends Pick<Win, 'status' | 'host' | 'activity' | 'reply' | 'createdAt' | 'waitingSince'>>(rows: T[], f: SearchFilters, now = Date.now()): T[] {
  const r = rangeOf(f, now);
  return rows.filter((w) => (!f.statuses.length || f.statuses.includes(liveStatus(w))) && (!f.host || w.host === f.host) && within(Math.max(lastActive(w), w.createdAt) * 1000, r));
}

/** The past conversations the chips keep. */
export function filterPast<T extends Pick<HistoryItem, 'interrupted' | 'host' | 'at'>>(rows: T[], f: SearchFilters, now = Date.now()): T[] {
  const r = rangeOf(f, now);
  return rows.filter((h) => (!f.statuses.length || f.statuses.includes(pastStatus(h))) && (!f.host || h.host === f.host) && within(h.at * 1000, r));
}

/**
 * This device's notes with every word in their title, text or Space (the app's NotesModel.search):
 * those with more of the words in the title first, then the newest. Nothing typed, nothing found.
 */
export function searchNotes<T extends Pick<Note, 'title' | 'markdown' | 'project' | 'createdAt'>>(notes: T[], query: string, limit = 8): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: Array<[T, number]> = [];
  for (const n of notes) {
    const title = n.title.toLowerCase();
    const body = n.markdown.toLowerCase();
    const space = n.project?.path.split('/').pop()?.toLowerCase() ?? '';
    if (!words.every((w) => title.includes(w) || body.includes(w) || space.includes(w))) continue;
    scored.push([n, words.filter((w) => title.includes(w)).length]);
  }
  return scored
    .sort((a, b) => b[1] - a[1] || b[0].createdAt - a[0].createdAt)
    .slice(0, limit)
    .map(([n]) => n);
}

// Kept for this window with the query (Inbox.tsx keepSearch), as the app keeps its scene's search:
// a reload comes back to the same chips, until Cancel.
export const FILTERS_KEY = 'ah.search.filters';

export function keptFilters(): SearchFilters {
  try {
    return { ...NO_FILTERS, ...(JSON.parse(sessionStorage.getItem(FILTERS_KEY) ?? 'null') ?? {}) };
  } catch {
    return NO_FILTERS;
  }
}

export function keepFilters(f: SearchFilters) {
  try {
    if (filtersOn(f)) sessionStorage.setItem(FILTERS_KEY, JSON.stringify(f));
    else sessionStorage.removeItem(FILTERS_KEY);
  } catch {}
}
