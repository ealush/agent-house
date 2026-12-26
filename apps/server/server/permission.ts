// What a permission prompt asks, read off the screen it is drawn on. Claude's hooks say that
// something needs permission, never what or whose (its Notification carries a session and a
// message, no agent and no call): a background subagent's prompt came after the main agent's turn
// had ended, was shown as that agent's last command, and a yes to `date; ls` ran the subagent's
// `rm -rf`. So the screen says what is asked. The hook's call is used only where it is the same
// command to the letter, for its line breaks (the screen has the window's); where the screen can't
// be read whole, that is what's said, never another command.
import { leftOut, parsePicker } from './choices.ts';
import type { Ask } from './sessions.ts';

/** Installed apps know no `cut`: the words themselves say it. The web client says it its own way, and leaves this line out. */
export const CUT_NOTE = '(The beginning has scrolled off: read it in the terminal before you answer.)';
export const UNREAD = "Needs your permission, for something ah can't read on its screen: look in the terminal before you answer.";

/** The rules Claude Code draws over and under what a yes would run ("╌╌╌"): never a "───", which may be the command's own. */
const RULE = /^\s*[╌╍┄┅┈┉]{3,}\s*$/;
const QUESTION = /^\s*(?:do|would) you (?:want|like) to\b/i;
/** Its other half, set at the window's right edge: "ctrl+x r to report unwanted prompt". */
const REPORT = /\s{2,}ctrl\+x r to report\b.*$/;

type Heading = { command: boolean; from: string; rows: number };

/** "Bash command · from the general-purpose agent", in two columns where the window is narrow. */
function heading(lines: string[]): Heading | null {
  const first = (lines[0] ?? '').replace(REPORT, '');
  const flat = /^\s*bash command(?:\s+·\s+(\S.*))?$/i.exec(first);
  if (flat) return { command: true, from: flat[1]?.trim() ?? '', rows: 1 };
  const [left, more] = [/^\s*bash\s+·\s+(\S.*)$/i.exec(first), /^\s*command\b\s*(.*)$/i.exec(lines[1] ?? '')];
  if (!left || !more) return null;
  const from = [left[1], more[1]];
  let rows = 2;
  // The right column goes on under the left one, which has no more words.
  while (/^\s{6,}\S/.test(lines[rows] ?? '')) from.push(lines[rows++].trim());
  return { command: true, from: from.map((s) => s.trim()).filter(Boolean).join(' '), rows };
}

/** The least any of them is set in; Infinity with no words in them. */
const indentOf = (lines: string[]) => Math.min(...lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));

function dedent(lines: string[]): string[] {
  const indent = indentOf(lines);
  return lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0).trimEnd());
}

/**
 * A command's rows without the one space Claude Code hangs every row after the first by (2.1.358),
 * which is no part of it. Only a hang of exactly one: rows further in, or one at the edge, are the
 * command's own indents. The app takes it away the same (AskReading.swift).
 */
function unhang(rows: string[]): string[] {
  return indentOf(rows.slice(1)) === 1 ? rows.map((l, i) => (i ? l.slice(1) : l)) : rows;
}

/**
 * Whether `rows` are `said` as the window broke it: each row to the letter, with nothing but space
 * where one ends. Spaces within a row count: `rm -rf / tmp/x` isn't `rm -rf /tmp/x`.
 */
function drawnAs(rows: string[], said: string): boolean {
  let at = 0;
  for (const row of rows.map((r) => r.trim())) {
    while (/\s/.test(said[at] ?? '')) at++;
    if (!said.startsWith(row, at)) return false;
    at += row.length;
  }
  return !said.slice(at).trim();
}

export type Permission = {
  ask: Ask;
  /** The command a yes runs, when the screen shows it whole: the session's `detail` while it waits ("$ …"). */
  command: string | null;
  /** No request is on the screen that ah can read: nothing to answer from outside the terminal. */
  unread?: true;
};

/**
 * Whether `said`, a command the hook reported, is the request whose beginning is off the screen: whole, and
 * ending as the rows still in sight do. The hook's open call may be another agent's, so words that
 * nothing on the screen bears out count for nothing.
 */
export function toldWhole(context: string, hook: Ask | null): string | null {
  const said = hook?.kind === 'command' && !hook.text.endsWith('…') ? hook.text.trim() : '';
  if (!said) return null;
  const bare = (rows: string[]) => rows.join('').replace(/[│\s]+/g, '');
  const lines = context.split('\n').filter((l) => l !== CUT_NOTE);
  const asked = lines.findLastIndex((l) => QUESTION.test(l));
  const body = asked < 0 ? lines : lines.slice(0, asked);
  const foot = body.findLastIndex((l) => RULE.test(l));
  const ends = (rows: string[]) => !!bare(rows) && bare([said]).endsWith(bare(rows));
  // Between Claude's rules it's the command and nothing else; before it drew them, a line about it follows.
  if (foot >= 0) return ends(body.slice(body.slice(0, foot).findLastIndex((l) => RULE.test(l)) + 1, foot)) ? said : null;
  return body.some((_, i) => ends(body.slice(0, i + 1))) ? said : null;
}

/** A request for permission a hook reported: a dialog, answered by its rows and never by text. */
export const asksLeave = (ask: Ask | null) => ask?.kind === 'command' || ask?.kind === 'tool';

export const isUnread = (ask: Ask | null) => ask?.text === UNREAD;

/**
 * `hook`: the call the hook had open as the prompt came (bin/ah-hook.js), which may be another
 * agent's. A command is given first, then what the agent and Claude Code say about it: the order
 * every client reads one in.
 */
export function readPermission(tail: string[], hook: Ask | null): Permission {
  const picker = parsePicker(tail);
  if (!picker || !picker.context.trim()) return { ask: { kind: 'tool', text: UNREAD, cut: true }, command: null, unread: true };
  // Some of the rows only, the others a scroll away: none is offered, Approve and Deny answer it.
  const options = picker.clipped ? {} : { options: picker.options };
  const lines = picker.context.split('\n');
  // Where the agent itself says that lines are left out, those are the words, and it may not be the beginning.
  if (picker.cut) return { ask: { kind: 'tool', text: leftOut(picker.context) ? picker.context : `${CUT_NOTE}\n${picker.context}`, cut: true, ...options }, command: null };
  const head = heading(lines);
  if (!head) return { ask: { kind: 'tool', text: picker.context, cut: false, ...options }, command: null };

  const said = hook?.kind === 'command' && !hook.text.endsWith('…') ? hook.text.trim() : null;
  const asked = lines.findLastIndex((l) => QUESTION.test(l));
  const question = asked < 0 ? [] : lines.slice(asked);
  const body = lines.slice(head.rows, asked < 0 ? undefined : asked);
  const from = head.from ? [`  ${head.from[0].toUpperCase()}${head.from.slice(1)}`] : [];
  const [top, foot] = [body.findIndex((l) => RULE.test(l)), body.findLastIndex((l) => RULE.test(l))];
  let rows: string[];
  let rest: string[];
  if (foot > top + 1) {
    rows = unhang(dedent(body.slice(top + 1, foot)));
    rest = [...body.slice(0, top).map((l) => `  ${l.trim()}`), ...from, ...body.slice(foot + 1)];
  } else {
    // Before it drew rules: the command, then the agent's line about it, and nothing between them.
    // Only the hook's own words can say where one ends; else all of it is what a yes runs.
    const all = dedent(body);
    const end = said === null ? -1 : all.findIndex((_, i) => drawnAs(all.slice(0, i + 1), said));
    rows = end >= 0 ? all.slice(0, end + 1) : all;
    rest = [...(end >= 0 ? all.slice(end + 1).map((l) => `  ${l}`) : []), ...from];
  }
  const command = said !== null && drawnAs(rows, said) ? said : rows.join('\n');
  const text = ['Bash command', ...rows.map((l) => `  ${l}`), ...rest, ...question].join('\n');
  return { ask: { kind: 'command', text, cut: false, ...options }, command: command || null };
}
