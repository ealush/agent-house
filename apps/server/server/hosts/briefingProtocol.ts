// Finished rows on the control link. The hub supplies the host id separately:
// a frame or a row naming a host is never believed about which host it is.
import type { BriefingTurn } from '../briefing.ts';
import { INT32 } from './window.ts';

export const BRIEFING_PAGE_SIZE = 500;
export const BRIEFING_EXCERPT_MAX = 120;
export const BRIEFING_PROJECT_MAX = 255;
const ID = /^[\w-]{1,40}$/;

export type BriefingPageRequest = { cursor: number; after: number };
export type BriefingRow = BriefingTurn & { uid: string; project: string };
export type BriefingPage = { source: string; high: number; next: number; now: number; rows: BriefingRow[] };
/**
 * One capture, pushed as it happens: the new turn's finished row and the
 * previous turn's, whose change counts that capture has just made known.
 * Either may be absent when it has no words to show, so one or two rows.
 * Additive on the control link: a hub too old to know it ignores the frame.
 */
export type BriefingPush = { t: 'briefing'; source: string; now: number; rows: BriefingRow[] };

const int = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= INT32;
const object = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;

export function parseBriefingRequest(v: unknown): BriefingPageRequest | null {
  const asked = object(v);
  return asked && int(asked.cursor) && int(asked.after) ? { cursor: asked.cursor, after: asked.after } : null;
}

function parseRow(v: unknown, next = INT32): BriefingRow | null {
  const r = object(v);
  if (!r) return null;
  const { uid, id, turn, createdAt, promptExcerpt, project } = r;
  if (typeof uid !== 'string' || !ID.test(uid) || !int(id, 1) || id > next || !int(turn, 1) || !int(createdAt)) return null;
  if (typeof promptExcerpt !== 'string' || promptExcerpt.length > BRIEFING_EXCERPT_MAX || !promptExcerpt.trim() || /\0/.test(promptExcerpt)) return null;
  if (typeof project !== 'string' || project.length > BRIEFING_PROJECT_MAX || /[/\\\0]/.test(project) || project === '.' || project === '..') return null;
  let changes: BriefingTurn['changes'] = null;
  if (r.changes !== null) {
    const c = object(r.changes);
    if (!c || !int(c.files, 1) || !int(c.insertions) || !int(c.deletions)) return null;
    changes = { files: c.files, insertions: c.insertions, deletions: c.deletions };
  }
  return { uid, id, turn, createdAt, promptExcerpt, project, changes };
}

/** Valid rows only, one of each snapshot and of each turn. */
function parseRows(values: unknown[], next = INT32): BriefingRow[] {
  const rows: BriefingRow[] = [];
  const ids = new Set<number>();
  const keys = new Set<string>();
  for (const value of values) {
    const row = parseRow(value, next);
    if (!row) continue;
    const key = `${row.uid}/${row.turn}`;
    if (ids.has(row.id) || keys.has(key)) continue;
    ids.add(row.id);
    keys.add(key);
    rows.push(row);
  }
  return rows;
}

/** Keep valid rows from a damaged page, without acknowledging the gap in it. */
export function parseBriefingPage(v: unknown): (BriefingPage & { clean: boolean }) | null {
  const page = object(v);
  if (!page) return null;
  const { source, high, next, now } = page;
  if (typeof source !== 'string' || !ID.test(source) || !int(high) || !int(next) || next > high || !int(now, 1)) return null;
  if (!Array.isArray(page.rows) || page.rows.length > BRIEFING_PAGE_SIZE) return null;
  const rows = parseRows(page.rows, next);
  return { source, high, next, now, rows, clean: rows.length === page.rows.length };
}

/**
 * A pushed capture, checked and bounded as a backfill page is. Null when the
 * envelope isn't one, or its rows aren't one session's capture; a malformed
 * row among valid ones is dropped and the rest still land.
 */
export function parseBriefingPush(v: unknown): Omit<BriefingPush, 't'> | null {
  const frame = object(v);
  if (!frame || frame.t !== 'briefing') return null;
  const { source, now } = frame;
  if (typeof source !== 'string' || !ID.test(source) || !int(now, 1)) return null;
  if (!Array.isArray(frame.rows) || frame.rows.length < 1 || frame.rows.length > 2) return null;
  const rows = parseRows(frame.rows);
  if (!rows.length || rows.some((row) => row.uid !== rows[0].uid)) return null;
  return { source, now, rows };
}
