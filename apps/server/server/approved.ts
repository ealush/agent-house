// What another session approved in your place, as the asking session keeps it (`ah.approved`): its conversation says who
// and what (Core.saidIn). The command stays there, where the agent wrote it itself; the audit log has only how it was judged.
import type { Told } from './permission.ts';
import type { Ask } from './sessions.ts';
import { isTold } from './supervision.ts';

export type Approval = { at: number; /** Who, by its title then. */ by: string; what: string };
const KEEP = 50;
const LONGEST = 300;

export function approvals(meta: Record<string, unknown> | undefined): Approval[] {
  const all = meta?.['ah.approved'];
  return Array.isArray(all) ? all.filter((a): a is Approval => typeof a?.at === 'number' && typeof a.by === 'string' && typeof a.what === 'string') : [];
}
/** With one more: the newest `KEEP`. */
export const withApproval = (meta: Record<string, unknown> | undefined, a: Approval): Approval[] => [...approvals(meta), a].slice(-KEEP);
/** It says that it was a session, always: the title is that session's own words, and could read as you. */
export const approvedLine = (a: Approval): string => `Approved by another session${a.by ? `, “${a.by}”` : ''}: ${a.what}`;

/** In one row, without signs that show as nothing, turn the writing round, or end a quote. */
const flat = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
export const byName = (title: string | null | undefined): string => flat((title ?? '').replace(/["“”„‟«»‹›‘’‚‛'`″＂]/g, '')).slice(0, 80).trim();

const HEADING = /^(?:bash command(?:\s+·\s+from\s.*)?|would you like to (?:run the following command|make the following edits)\?)$/i;
/** What was approved, in one line: the very command the proof is of (the last its hook told may be another agent's), else all its screen showed. */
export function approvedWhat(ask: Ask | null | undefined, told: Told | null): string {
  const rows = (ask?.text ?? '').split('\n').map((l) => l.trim());
  const line = flat((told?.proven && provenIn(rows, told)) || rows.filter((l) => l && !HEADING.test(l) && !/^do you want to\b/i.test(l)).join(' '));
  return line.length > LONGEST ? `${line.slice(0, LONGEST - 1).trimEnd()}…` : line || 'its request';
}

/** That command: as told, or as drawn between what the agent says around it. */
function provenIn(rows: string[], { command, entry }: Told): string | null {
  if (isTold(command, entry)) return command;
  const length = Number(entry?.split(':')[1]);
  for (let from = 0; from < Math.min(rows.length, 6); from++) {
    let size = 0;
    for (let to = from; to < rows.length && size < length; to++) {
      size += rows[to]!.replace(/[ \t]+/g, '').length;
      const drawn = size === length ? rows.slice(from, to + 1).join('\n') : null;
      if (isTold(drawn, entry, true)) return drawn;
    }
  }
  return null;
}
