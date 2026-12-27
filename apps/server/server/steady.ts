/**
 * What moves by itself on an agent's screen, blanked out: a spinner's glyph, the time and tokens in a progress row's
 * bracket, the m:ss of Claude's countdown. Only for rows that stand outside what is asked: a line of a command can be
 * written to look like any of these, so nothing between a request's edges is ever blanked, and one never passes for another.
 */

/** Stand where something moved. No screen has them: tmux draws no control characters. */
const GLYPH = '\u0002';
const COUNT = '\u0003';

/** A spinner's glyphs: any braille frame (Antigravity's ⣟, the ⠋ dots), Claude's ✻, the turning circles. */
const SPINNER = String.raw`[\u2800-\u28FF·✢✳✶✻✽◐◓◑◒◴◵◶◷]`;
/** An agent at work: its glyph, its words, and a bracket with its time or the key that stops it. */
export const PROGRESS_ROW = new RegExp(String.raw`^\s*${SPINNER}\s+.*(?:…|\.\.\.)\s*\((?=[^)]*(?:\d+(?:\.\d+)?[hms]\b|esc to interrupt\b))[^)]*\)\s*$`, 'u');
/** A spinner's frame alone at the start of a line ("⣟  Signing in..."): it turns with each redraw. */
const SPINNER_FRAME = new RegExp(String.raw`^([\s│]*)${SPINNER}(?=\s|$)`, 'u');
/** One standing alone anywhere in a row: beside a sign-in's field, or in front of the words behind it ("code > ⠋ Checking"). */
const SPINNER_ALONE = new RegExp(String.raw`(?<=^|[\s│])${SPINNER}(?=[\s│]|$)`, 'gmu');
/** In a progress row's bracket: "1m 2s", "3.1k tokens", and the arrow beside them, which turns round. */
const COUNTS = /\d+(?:\.\d+)?[hms]\b(?:\s+\d+(?:\.\d+)?[hms]\b)*|\d[\d.,]*k?(?= tokens?\b)/g;
const ARROW = /[↑↓](?= )/g;

/**
 * Claude's auto-deny notice up to its countdown, however a narrow pane wraps it ("⚠ Claude Code will automatically deny
 * this" / "request in 1:09, to avoid blocking progress on"). Claude Code 2.1.353 says "block" for "deny" ("… automatically
 * block this request in 1:32, to avoid holding up an unattended session"): both are it. Only from a line's start: a
 * command that quotes it keeps its numbers.
 */
const COUNTDOWN = /^([ \t│]*(?:⚠[ \t]*)?Claude[\s│]+Code[\s│]+will[\s│]+automatically[\s│]+(?:deny|block)[\s│]+this[\s│]+request[\s│]+in[\s│]+)\d+:\d{2}\b/gmu;

/** Line for line, as many as went in. */
export function steady(text: string): string {
  return text.replace(COUNTDOWN, `$1${COUNT}`).split('\n').map((line) => {
    const open = PROGRESS_ROW.test(line.replace(/│/g, ' ')) ? line.lastIndexOf('(') : -1;
    const row = open < 0 ? line : line.slice(0, open) + line.slice(open).replace(COUNTS, COUNT).replace(ARROW, GLYPH);
    return row.replace(SPINNER_FRAME, `$1${GLYPH}`);
  }).join('\n');
}

/** A sign-in's words: nothing there is approved, so a spinner stands still wherever it turns, and any time in a bracket of its own ("Waiting for you (12s)"). */
export const steadyGate = (text: string): string => steady(text).replace(SPINNER_ALONE, GLYPH).replace(/\((?:\d+(?:\.\d+)?[hms]\b ?)+\)/g, `(${COUNT})`);

/** Whether a row is only an agent at work, or the first of its countdown's notice. */
export const moves = (row: string): boolean => SPINNER_FRAME.test(row) || steady(row) !== row;

/** The rules Claude Code draws over and under what a yes would run ("╌╌╌"), at the screen's edge: its command stands further in. */
const FOOT = /^[╌╍┄┅┈┉]{3,}\s*$/;
/**
 * A dialog's rows with its countdown stopped: the notice stands under the rule that ends the command, so nothing there is
 * the command's: so it stands still under a request that is cut off too, where a Deny would never go in otherwise. With no such rule nothing shows where the command ends, and every number stays.
 */
export function noticeSteady(rows: string[]): string[] {
  const foot = rows.findLastIndex((l) => FOOT.test(l));
  return foot < 0 ? rows : [...rows.slice(0, foot + 1), ...rows.slice(foot + 1).join('\n').replace(COUNTDOWN, `$1${COUNT}`).split('\n')];
}
