// What tells whether a Codex session is in a turn. Codex runs its `notify` program (ah's hook)
// as a turn ends, and at no other time: nothing says when the next one starts, or that it asks
// for something. So its "done" holds only while its screen shows neither (sessions.ts), and ah
// forgets it as it types a message in (Core.typeInto).

/** Agents whose hook reports only a turn's end. Claude Code's says every step. */
const ONLY_ENDS = new Set(['codex']);
export const hookOnlyEnds = (agent: string | null | undefined): boolean => !!agent && ONLY_ENDS.has(agent);

/**
 * The row Codex keeps over its prompt box for as long as a turn runs, whatever it's at (thinking,
 * a command, a wait on one, its subagents), its seconds counting: "• Working (1m 02s • esc to
 * interrupt) · 1 background terminal running". A narrow pane cuts it from the right.
 */
const TURN_ROW = /^\s*[•◦] \S.{0,120}? \((?:\d+[hms] ?)+ • esc\b/;

/**
 * Whether the screen shows a turn running. The row counts up every second, so one that has held
 * still (`stillFor`, seconds since the screen's text last changed) is a quotation of it in the
 * conversation, not a turn.
 */
export function turnRowShows(tail: string[], stillFor: number): boolean {
  return stillFor < 10 && tail.slice(-25).some((l) => TURN_ROW.test(l));
}
