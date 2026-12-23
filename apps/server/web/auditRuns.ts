import type { Overview } from './auth.ts';

export type AuditEntry = Overview['audit'][number];

/** Who or what an entry of the security log is about. */
export const whose = (a: AuditEntry) => [a.device, a.label, a.via, a.reason, a.from, a.by].filter(Boolean).join(' · ');

/** The log with the same thing over and over as one line: its newest time, and how often in a row. */
export function inARow(audit: AuditEntry[]): Array<{ a: AuditEntry; n: number }> {
  const runs: Array<{ a: AuditEntry; n: number }> = [];
  for (const a of audit) {
    const last = runs.at(-1);
    if (last && last.a.event === a.event && whose(last.a) === whose(a)) last.n++;
    else runs.push({ a, n: 1 });
  }
  return runs;
}
