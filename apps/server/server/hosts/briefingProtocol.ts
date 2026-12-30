// Finished rows on the control link. The hub supplies the host id separately.
import type { BriefingTurn } from '../briefing.ts';
import { INT32 } from './window.ts';

export const BRIEFING_PAGE_SIZE = 500;
export const BRIEFING_EXCERPT_MAX = 120;
export const BRIEFING_PROJECT_MAX = 255;
const ID = /^[\w-]{1,40}$/;

export type BriefingPageRequest = { cursor: number; after: number };
export type BriefingRow = BriefingTurn & { uid: string; project: string };
export type BriefingPage = { source: string; high: number; next: number; now: number; rows: BriefingRow[] };

const int = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= INT32;
const object = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;

export function parseBriefingRequest(v: unknown): BriefingPageRequest | null {
  const asked = object(v);
  return asked && int(asked.cursor) && int(asked.after) ? { cursor: asked.cursor, after: asked.after } : null;
}

function parseRow(v: unknown, next: number): BriefingRow | null {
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

/** Keep valid rows from a damaged page, without acknowledging the gap in it. */
export function parseBriefingPage(v: unknown): (BriefingPage & { clean: boolean }) | null {
  const page = object(v);
  if (!page) return null;
  const { source, high, next, now } = page;
  if (typeof source !== 'string' || !ID.test(source) || !int(high) || !int(next) || next > high || !int(now, 1)) return null;
  if (!Array.isArray(page.rows) || page.rows.length > BRIEFING_PAGE_SIZE) return null;
  const rows: BriefingRow[] = [];
  const ids = new Set<number>();
  const keys = new Set<string>();
  for (const value of page.rows) {
    const row = parseRow(value, next);
    if (!row) continue;
    const key = `${row.uid}/${row.turn}`;
    if (ids.has(row.id) || keys.has(key)) continue;
    ids.add(row.id);
    keys.add(key);
    rows.push(row);
  }
  return { source, high, next, now, rows, clean: rows.length === page.rows.length };
}
