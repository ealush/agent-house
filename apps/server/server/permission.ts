// What a permission prompt asks, read off the screen it is drawn on. Claude's hooks say that
// something needs permission, never what or whose (its Notification carries a session and a
// message, no agent and no call): a background subagent's prompt came after the main agent's turn
// had ended, was shown as that agent's last command, and a yes to `date; ls` ran the subagent's
// `rm -rf`. So the screen says what is asked. The hook's call is used only where it is the same
// command to the letter, for its line breaks (the screen has the window's); where the screen can't
// be read whole, that is what's said, never another command.
import { createHash } from 'node:crypto';
import { leftOut, parsePicker, type Begins } from './choices.ts';
import type { Ask } from './sessions.ts';
import { noticeSteady } from './steady.ts';

/** Installed apps know no `cut`: the words themselves say it. The web client says it its own way, and leaves this line out. */
export const CUT_NOTE = '(The beginning has scrolled off: read it in the terminal before you answer.)';
export const UNREAD = "Needs your permission, for something ah can't read on its screen: look in the terminal before you answer.";

/** The rules Claude Code draws over and under what a yes would run ("╌╌╌"): never a "───", which may be the command's own. */
const RULE = /^\s*[╌╍┄┅┈┉]{3,}\s*$/;
const QUESTION = /^\s*(?:do|would) you (?:want|like) to\b/i;
/** Its other half, set at the window's right edge: "ctrl+x r to report unwanted prompt". */
const REPORT = /\s{2,}ctrl\+x r to report\b.*$/;
/** Which of several requests that wait at once it is, at the same edge: "1 of 2". */
const WHICH = /\s{2,}\d+ of (\d+)$/;

type Heading = { command: boolean; from: string; rows: number };

/** "Bash command · from the general-purpose agent", in two columns where the window is narrow. */
function heading(lines: string[]): Heading | null {
  const first = (lines[0] ?? '').trimEnd().replace(REPORT, '').replace(WHICH, '');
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
  /** The subagent that asks, as it names it; '' for the main one. Missing where it can't be told. */
  from?: string;
  /** `ask.text` with its countdown stopped: what the request is known by. */
  still: string;
  /** No request is on the screen that ah can read: nothing to answer from outside the terminal. */
  unread?: true;
};

/**
 * What's known of the command a request asks about, for the guard alone (`guarded`): on no wire, and never shown as what is asked.
 * `command`: the main agent's last one, as its hook told it. `named`: its hook said which command this request is for. `proven`: all of the very command that's asked about stands on the screen. `missing`: a hook told it, and it doesn't: nobody
 * can have read there what a yes is for, the owner neither.
 */
export type Told = { command: string; named: boolean; proven: boolean; missing: boolean };
const records = new WeakMap<Ask, Told>();
/** By the request as it was read, so what was told of one before it never speaks for this one. */
export const toldOf = (ask: Ask | null | undefined): Told | null => (ask && records.get(ask)) || null;

/** `now` is the same request, said otherwise. */
export const stillTold = (was: Ask, now: Ask): Ask => {
  const said = records.get(was);
  if (said) records.set(now, said);
  return now;
};

/** The rule Claude Code draws over a request: at the screen's edge and as wide as the window. A command's own rows are always set in. */
const overRequest = (row: string, width: number) => row.length === width && /^[─━]+$|^╭[─━]+╮$/.test(row);
const bare = (text: string) => text.replace(/[ \t\n]+/g, '');

/** The most requests that wait at once that ah tells apart. */
const MOST = 4;

/**
 * The command drawn between Claude Code's own rule over a request and its question, without spaces and line breaks, and whether a
 * subagent asks. `waits`: how many of those told last it may be one of. They're drawn one after another, not always as they were
 * told, and the count at the heading's edge ("2 of 3") is left out where there's no room for it.
 */
function drawnCommand(rows: string[], width: number): { text: string; sub: boolean; waits: number } | null {
  const question = rows.findLastIndex((l) => QUESTION.test(l));
  const top = rows.findLastIndex((l, i) => i < question && overRequest(l, width));
  const head = top < 0 ? null : heading(rows.slice(top + 1));
  if (!head) return null;
  const body = rows.slice(top + 1 + head.rows, question);
  let drawn = body.slice(body.findIndex((l) => RULE.test(l)) + 1, Math.max(0, body.findLastIndex((l) => RULE.test(l))));
  // A bar down its side, where it runs over several rows.
  if (drawn.every((l) => /^\s*│/.test(l))) drawn = drawn.map((l) => l.replace(/^\s*│/, ''));
  const first = rows[top + 1]!.trimEnd();
  const count = Number(WHICH.exec(first)?.[1]);
  return { text: bare(drawn.join('\n')), sub: !!head.from, waits: Math.min(MOST, count || (head.rows > 1 || first.length + '  1 of 2'.length > width ? MOST : 1)) };
}

/**
 * What `said` (`RawWindow.told`; bin/ah-hook.js: the last requests, the newest first, whose each is, how long its command is without
 * spaces, and that command's digest) says of the command drawn here. `text`: it, all of it on the screen as one of them was told.
 * `last`: as the last one was. `other`: it's none of those it may be.
 */
function toldHere(rows: string[], width: number, said: string): { text: string | null; named: boolean; last: boolean; other: boolean } {
  const told = said.split(' ').filter(Boolean).map((t) => t.split(':')).slice(0, MOST);
  const drawn = told.length ? drawnCommand(rows, width) : null;
  const digest = drawn && createHash('sha256').update(drawn.text).digest('hex');
  const is = ([whose, length, of]: string[]) => !!of && of === digest && Number(length) === drawn!.text.length && drawn!.sub === (whose === 'sub');
  const known = ([, , of]: string[]) => !!of;
  const may = told.slice(0, drawn?.waits ?? MOST);
  const found = may.some(is);
  return { text: found ? drawn!.text : null, named: !!told[0] && known(told[0]), last: !!told[0] && is(told[0]), other: !found && may.length > 0 && may.every(known) };
}

/** Whether all of the command that's asked about stands on the screen, as its hook told it: then no words of its own stand for lines left out. */
export const drawnWhole = (rows: string[], width: number, said: string): boolean => toldHere(rows, width, said).text !== null;

/**
 * Keeps with `ask` what its agent's hooks told of it: `hook`, the last call; `said`, the last requests (`toldHere`). `from`: the
 * subagent that asks. What's judged is `ask`'s text, so the command has to stand in it. For anyone but the owner only the last one told counts.
 */
export function tellOf(ask: Ask, rows: string[], width: number, hook: Ask | null, said: string, from = ''): void {
  const command = hook?.kind === 'command' ? hook.text.trim() : '';
  if (!command && !said) return;
  const text = ask.text ?? '';
  const here = toldHere(rows, width, said);
  const whole = here.text !== null && bare(text).includes(here.text);
  // Where no hook names the request, only the last call is known, as far as it was told: it's what a main agent asks about.
  const unlike = !!command && !from && !bare(text).includes(bare(command.replace(/…$/, '')));
  const missing = !whole && /\bcommand\b/i.test(text.split('\n')[0]!) && (here.other || here.text !== null || unlike);
  records.set(ask, { command, named: here.named, proven: whole && here.last, missing });
}

/** A request for permission a hook reported: a dialog, answered by its rows and never by text. */
export const asksLeave = (ask: Ask | null) => ask?.kind === 'command' || ask?.kind === 'tool';

export const isUnread = (ask: Ask | null) => ask?.text === UNREAD;

/**
 * `hook`: the call the hook had open as the prompt came (bin/ah-hook.js), which may be another
 * agent's. A command is given first, then what the agent and Claude Code say about it: the order
 * every client reads one in.
 */
export function readPermission(tail: string[], hook: Ask | null, begins?: Begins, whole = false): Permission {
  const picker = parsePicker(tail, 8, begins);
  if (!picker || !picker.context.trim()) return { ask: { kind: 'tool', text: UNREAD, cut: true }, still: UNREAD, command: null, unread: true };
  // Some of the rows only, the others a scroll away: none is offered, Approve and Deny answer it.
  const options = picker.clipped ? {} : { options: picker.options };
  const lines = picker.context.split('\n');
  const steadied = noticeSteady(lines);
  // With its top edge in sight it's the agent itself that says lines are left out: not the beginning, and in those words.
  if (picker.cut && !(whole && picker.from !== undefined)) return { ask: { kind: 'tool', text: picker.from !== undefined && leftOut(picker.context) ? picker.context : `${CUT_NOTE}\n${picker.context}`, cut: true, ...options }, still: steadied.join('\n'), command: null };
  const head = heading(lines);
  if (!head) return { ask: { kind: 'tool', text: picker.context, cut: false, ...options }, still: steadied.join('\n'), command: null };
  // A command may hold such a line itself ("… from the general-purpose agent"): its own top isn't in sight then.
  if (head.from && hook?.kind === 'command' && bare(hook.text).includes(bare(lines.slice(0, head.rows).map((l) => l.replace(REPORT, '')).join('')))) return { ask: { kind: 'tool', text: `${CUT_NOTE}\n${picker.context}`, cut: true, ...options }, still: steadied.join('\n'), command: null };

  const said = hook?.kind === 'command' && !hook.text.endsWith('…') ? hook.text.trim() : null;
  const asked = lines.findLastIndex((l) => QUESTION.test(l));
  const body = lines.slice(head.rows, asked < 0 ? undefined : asked);
  const from = head.from ? [`  ${head.from[0].toUpperCase()}${head.from.slice(1)}`] : [];
  const [top, foot] = [body.findIndex((l) => RULE.test(l)), body.findLastIndex((l) => RULE.test(l))];
  let rows: string[];
  let rest: string[];
  /** From here on the rows are said as they're drawn: what stands under the command, and the question. */
  let under = asked < 0 ? lines.length : asked;
  if (foot > top + 1) {
    rows = unhang(dedent(body.slice(top + 1, foot)));
    rest = [...body.slice(0, top).map((l) => `  ${l.trim()}`), ...from];
    under = head.rows + foot + 1;
  } else {
    // Before it drew rules: the command, then the agent's line about it, and nothing between them.
    // Only the hook's own words can say where one ends; else all of it is what a yes runs.
    const all = dedent(body);
    const end = said === null ? -1 : all.findIndex((_, i) => drawnAs(all.slice(0, i + 1), said));
    rows = end >= 0 ? all.slice(0, end + 1) : all;
    rest = [...(end >= 0 ? all.slice(end + 1).map((l) => `  ${l}`) : []), ...from];
  }
  const command = said !== null && drawnAs(rows, said) ? said : rows.join('\n');
  const text = (drawn: string[]) => ['Bash command', ...rows.map((l) => `  ${l}`), ...rest, ...drawn.slice(under)].join('\n');
  return { ask: { kind: 'command', text: text(lines), cut: false, ...options }, still: text(steadied), command: command || null, from: head.from };
}
