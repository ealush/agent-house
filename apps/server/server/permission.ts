// What a permission prompt asks, read off the screen it is drawn on. Claude's hooks say that
// something needs permission, never what or whose (its Notification carries a session and a
// message, no agent and no call): a background subagent's prompt came after the main agent's turn
// had ended, was shown as that agent's last command, and a yes to `date; ls` ran the subagent's
// `rm -rf`. So the screen says what is asked. The hook's call is used only where it is the same
// command to the letter, for its line breaks (the screen has the window's); where the screen can't
// be read whole, that is what's said, never another command.
import { createHash } from 'node:crypto';
import { plain, WHOLE_MAX } from './askLine.ts';
import { CUT_NOTE } from './askWords.ts';
import { asksOverBox, inputBoxUp, pickerLast } from './agentgate.ts';
import { approveRow, leftOut, parsePicker, type Begins } from './choices.ts';
import type { Ask } from './sessions.ts';
import { noticeSteady } from './steady.ts';

/** As CUT_NOTE, where nothing shows which part is missing, or whether one is. */
export const PART_NOTE = '(Part of this may be missing: read it in the terminal before you answer.)';
export const UNREAD = "Needs your permission, for something ah can't read on its screen: look in the terminal before you answer.";

/** The rules Claude Code draws over and under what a yes would run ("╌╌╌"): never a "───", which may be the command's own. */
const RULE = /^\s*[╌╍┄┅┈┉]{3,}\s*$/;
const QUESTION = /^\s*(?:do|would) you (?:want|like) to\b/i;
/** Its other half, set at the window's right edge: "ctrl+x r to report unwanted prompt". */
export const REPORT = /\s{2,}ctrl\+x r to report\b.*$/;
/** Which of several requests that wait at once it is, at the same edge: "1 of 2". */
const WHICH = /\s{2,}\d+ of (\d+)$/;

/** The heading of a command to the letter, as far as Claude Code is known to draw one: nothing more in it. */
const TITLE = /^ Bash command(?: · from the ([\w-]{1,30}) agent)?(?:\s{2,}ctrl\+x r to report(?: unwanted prompt)?)?$/;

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
 * Whether `rows` have the letters of `said`: each row to the letter, with nothing but space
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

const words = (command: string) => command.replace(/^[ \t\n]+|[ \t\n]+$/g, '');
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
/** A command's digest as its hook tells it (bin/ah-hook.js): half of it is of its letters, half of the command to the letter. */
export const digestOf = (command: string): string => digest(bare(words(command))).slice(0, 32) + digest(words(command)).slice(0, 32);

/** The cells a terminal draws it in: two for the wide letters of Chinese, Japanese and Korean and for pictures, none for a mark on the letter before. */
export const cellsIn = (t: string) => [...t].reduce((n, c) => n + (/[\p{M}\u200d]/u.test(c) ? 0 : /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}|[\u{20000}-\u{3fffd}]/u.test(c) ? 2 : 1), 0);

/** How many cells of its window each of the command's rows fills, by the screen they stand on; null where they aren't found there. */
function filled(tail: string[], rows: string[]): number[] | null {
  // Rows with nothing in them, but for the bar, aren't among the command's.
  const seen = tail.slice(0, Math.max(0, tail.findLastIndex((l) => QUESTION.test(l)))).map((l) => l.trimEnd()).filter((l) => !/^[\s│]*$/.test(l));
  for (let i = seen.length - rows.length; i >= 0; i--) if (rows.every((r, n) => seen[i + n]!.endsWith(r.trim()))) return rows.map((_, n) => cellsIn(seen[i + n]!));
  return null;
}

/**
 * Whether `said` is what `rows` show, its spaces and line breaks too: `drawnAs`, and nothing speaks against any row's end. "# tidy up",
 * then "rm -rf ~/work" on a row of its own, isn't "# tidy up rm -rf ~/work". Claude Code (2.1.358) leaves the window's last cell free: it
 * ends a row at a space only where the next word had no room, and within a word only where the row is full. A line break of the
 * command's own where the next word had no room looks the same as a space: then it takes `known`, that its hook told of these very words.
 */
function endsAs(rows: string[], said: string, cells: number[] | null, width: number, known: boolean): boolean {
  if (!drawnAs(rows, said)) return false;
  if (rows.length < 2) return true;
  if (!cells || !width) return false;
  let at = 0;
  let last = -1;
  return rows.every((row, i) => {
    // An empty row is a line of its own, and counts with the break before the next one.
    if (!row.trim()) return last >= 0;
    const gap = /^\s*/.exec(said.slice(at))![0];
    const next = /^\S*/.exec(said.slice(at + gap.length))![0];
    const [before, breaks] = [last, gap.split('\n').length - 1];
    at += gap.length + row.trim().length;
    last = i;
    if (before < 0) return true;
    const room = width - 1 - cells[before]!;
    if (!breaks) return i - before === 1 && (gap ? gap.length + cellsIn(next) > room : room <= (cellsIn(next.slice(0, 1)) > 1 ? 1 : 0));
    return known || (breaks === i - before && gap.endsWith(`\n${/^\s*/.exec(row)![0]}`) && 1 + cellsIn(next) <= room);
  });
}

export type Permission = {
  ask: Ask;
  /** The command a yes runs, when the screen shows it whole: the session's `detail` while it waits ("$ …"). */
  command: string | null;
  /** `ask.text` with its countdown stopped: what the request is known by. */
  still: string;
  /** No request is on the screen that ah can read: nothing to answer from outside the terminal. */
  unread?: true;
};

/**
 * Whether Claude Code's screen has a request for leave: its question right over its answers, drawn last (it stays in sight however
 * short the window is); one over words in the box; or its own word that one waits under the view that lies over it.
 */
export function leaveStands(tail: string[]): boolean {
  const lines = tail.filter((l) => l.trim());
  if (asksOverBox(lines) || /^\s*dialog waiting\b/.test(lines.at(-1) ?? '')) return true;
  return pickerLast(lines) && !inputBoxUp(lines) && !!parsePicker(lines)?.context.trimEnd().split('\n').slice(-4).some((l) => QUESTION.test(l));
}

/**
 * The line an alert may put Approve beside: it says all that a yes runs. A short list of what is proven,
 * never a guess less one more exception; anything else is null, and a tap opens the session. As Claude
 * Code draws a command of one row: at the left edge, alone between two rules as wide as the window, its
 * question right under them and the answers under that. More rows, wrapped or not, hang on a bar ("│"),
 * so none of them can pass for this. The hook's own word for it must be the same to the letter, and say it cut nothing off (`exact`). Another
 * agent's says so in the line, or isn't said whole; nor is one under a heading not known here.
 */
function proven(tail: string[], lines: string[], said: string | null): string | null {
  const at = tail.findLastIndex((l) => QUESTION.test(l));
  const [top, row, foot] = tail.slice(Math.max(0, at - 3), Math.max(0, at));
  if (!said || !foot || !/^╌{20,}$/.test(foot) || top !== foot || row !== ` ${said}`) return null;
  // Its question is the last thing said, and no row that reads as one stands anywhere else.
  if (lines.findIndex((l) => QUESTION.test(l)) !== lines.length - 1) return null;
  const title = TITLE.exec(lines[0]);
  // Between it and the rule, one row at most, what the agent says of it: prose, set in by one. A second may be
  // Claude Code's own warning; so may the only one, which no screen seen has (the hook would have to say which).
  const about = lines.slice(1, -4);
  if (!title || about.length > 1 || !about.every((l) => /^(?: \S+)+$/.test(l) && !/·|^ from the .*\bagent$/i.test(l))) return null;
  const line = `${title[1] ? `The ${title[1]} agent wants` : 'Wants'} to run ${said}`;
  return line.length <= WHOLE_MAX && plain(line) ? line : null;
}

/**
 * What's known of the command a request asks about: on no wire, and never shown as what is asked. `command`: the main agent's last
 * one, as its hook told it. `tells`: this agent's hooks say what it asks. `headed`: Claude Code's own rule stands over its heading, so that is one, and no row of a command. `proven`: they
 * told this one alone, and all of that very command stands on the screen. `shown`: that, or all of another that waits does.
 */
export type Told = { command: string; tells: boolean; headed: boolean; proven: boolean; shown: boolean; /** What was told, and the one that's drawn: forgotten when it's answered. */ said: string; entry?: string };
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
const overRequest = (row: string, width: number) => row.length === width && /^(?:[─━]+|▔+)$|^╭[─━]+╮$/.test(row);
/** And the two of dashes round its command. What the agent says of it is set in, dashes too. */
const roundCommand = (row: string, width: number) => row.length === width && RULE.test(row) && !row.startsWith(' ');
const topOf = (rows: string[], width: number) => rows.findLastIndex((l, i) => overRequest(l, width) && i < rows.findLastIndex((q) => QUESTION.test(q)));
const bare = (text: string) => text.replace(/[ \t\n]+/g, '');
/** A command's heading, of whatever tool ("Bash command"). */
const RUNS = /\bcommand\b/i;
const CALL = /^(?:main|Main|MAIN|(?:sub|Sub|SUB)(?:-[0-9a-f]{8})?):(?:\d+|x):[0-9a-f]{64}:\d+$/;
/** The longest a command of Claude Code's runs, in seconds: one that begun before that was ended without a word. */
const LONGEST = 600;
/** Asked, and the same agent went on since: whether it's over nobody told (a no in the terminal), so it may still wait, for as long as you like. */
const BEFORE = /^(?:MAIN|SUB)/;
/** Taken for over, by what was drawn next or by its answer (`markOver`, tmux.ts): it waits no longer and is drawn nowhere, but that's a guess, so it still speaks against a twin. */
const isOver = (t: string) => t.endsWith(':0');
/** Told with a capital, and may still be drawn. */
const open = (t: string) => (BEFORE.test(t) && !isOver(t)) || (/^[MS]/.test(t) && Date.now() / 1000 - Number(t.split(':')[3]) < LONGEST);
/** Whether anything told may be a request that waits, or one was cut off its end (bin/ah-hook.js). */
export const someAsked = (said: string) => / (?:main|sub|MAIN|SUB)/.test(said) || said.startsWith('tells full');
/** The one request that was told and may wait, or null where there are more. */
export const onlyAsked = (said: string) => {
  const waits = said.split(' ').filter((t) => CALL.test(t) && !isOver(t) && (/^[ms]/.test(t) || BEFORE.test(t)));
  return waits.length === 1 && !said.startsWith('tells full') ? waits[0]!.toLowerCase() : null;
};
/**
 * Whether another one that may wait differs from `entry` in spaces and line breaks alone. Both are found on a screen that draws either, so which of
 * them was drawn, and is over, isn't known: neither is taken for it, or the one left would pass for the other (`toldHere`).
 */
export const hasTwin = (said: string, entry: string): boolean => {
  const [, length, digest = ''] = entry.split(':');
  return said.split(' ').some((t) => CALL.test(t) && !isOver(t) && t.split(':')[1] === length && t.split(':')[2] !== digest && t.split(':')[2]!.startsWith(digest.slice(0, 32)));
};
/** What stays told once nothing is asked on the screen: the commands that have begun and may ask yet. */
export const onlyBegun = (said: string) => ['tells', ...said.split(' ').filter((t) => CALL.test(t) && !/^[ms]/.test(t) && !BEFORE.test(t) && open(t))].join(' ');
/** The most requests that wait at once that ah tells apart. */
const MOST = 4;

/**
 * The command drawn between Claude Code's own rule over a request and its question, without spaces and line breaks, and whether a
 * subagent asks. From one to the other nothing may be missing. `signed`: it has words that may stand for lines left out. `count`: how many it says wait ("2 of 3", at the heading's edge); 0
 * where it says nothing of it though there's no room for that, 1 where there is.
 */
function drawnCommand(rows: string[], width: number): { text: string; sub: boolean; signed: boolean; count: number } | null {
  const question = rows.findLastIndex((l) => QUESTION.test(l));
  const top = topOf(rows, width);
  const head = top < 0 ? null : heading(rows.slice(top + 1));
  if (!head) return null;
  const body = rows.slice(top + 1 + head.rows, question);
  let drawn = body.slice(body.findIndex((l) => roundCommand(l, width)) + 1, Math.max(0, body.findLastIndex((l) => roundCommand(l, width))));
  // A bar down its side, where it runs over several rows.
  if (drawn.every((l) => /^\s*│/.test(l))) drawn = drawn.map((l) => l.replace(/^\s*│/, ''));
  const first = rows[top + 1]!.trimEnd();
  const says = WHICH.exec(first)?.[1];
  return { text: bare(drawn.join('\n')), sub: !!head.from, signed: leftOut(drawn.join('\n')), count: says ? Number(says) : head.rows > 1 || first.length + '  1 of 2'.length > width ? 0 : 1 };
}

/**
 * Whether what's drawn may be a command that has only begun, or one that asked before (told with a capital). Lines left out make one shorter, so not one that is no longer than what's
 * drawn, unless a sign for them stands there: that has letters too. Nor one of the main agent's where the heading names a subagent; one that names nobody
 * may be anyone's. "x" for its length: it isn't known.
 */
const mayBe = (t: string, drawn: { text: string; sub: boolean; signed: boolean }) => {
  const [whose, length] = t.split(':');
  return open(t) && (drawn.signed || length === 'x' || (Number(length) > drawn.text.length && !(drawn.sub && /^main$/i.test(whose!))));
};

/** Of the command that's drawn: which of those told it is (`entry`), and whether that was told alone, so all of it stands there (`alone`). Two that differ in
 *  spaces and line breaks alone may be drawn alike, so with another such one told, asking or only begun, it isn't. */
function toldHere(rows: string[], width: number, said: string): { told: string[]; text: string; entry?: string; alone: boolean; /** Of all told with these letters, the one digest of their spaces and line breaks. */ exact?: string; /** More than one: they differ in those alone. */ twins?: true; /** Another one was, and is taken for over. */ was?: true } {
  const all = said.split(' ').filter((t) => CALL.test(t));
  const told = all.filter((t) => /^[ms]/.test(t)).slice(0, MOST);
  // One that asked before may be the one that's drawn: with more than one waiting, or as long as nothing asked since.
  const waits = all.filter((t) => /^[ms]/.test(t) || (BEFORE.test(t) && !isOver(t))).slice(0, MOST);
  const drawn = all.length ? drawnCommand(rows, width) : null;
  if (!drawn?.text) return { told, text: '', alone: false };
  const letters = digest(drawn.text);
  const is = `:${drawn.text.length}:${letters.slice(0, 32)}`;
  const spacedOf = (of: (t: string) => boolean) => new Set(all.filter((t) => t.includes(is) && of(t)).map((t) => t.split(':')[2]!)
    // Told by the hook as it was before an update, all of it is of the letters: nothing is known of its spaces.
    .filter((d) => d !== letters).map((d) => d.slice(32)));
  const spaced = spacedOf((t) => /^[ms]/.test(t) || open(t));
  const [exact] = spaced;
  const twins = spaced.size > 1;
  // One taken for over may be the one that's drawn after all: that takes the proof away, and warns the owner of nothing.
  const was = spacedOf((t) => /^[ms]/.test(t) || open(t) || isOver(t)).size > spaced.size;
  const entry = waits.slice(0, drawn.count || MOST).find((t) => t.toLowerCase().startsWith(drawn.sub ? 'sub' : 'main') && t.includes(is))?.toLowerCase();
  return { told, text: drawn.text, entry, ...(twins ? { twins } : exact && !said.startsWith('tells full') ? { exact } : {}), ...(was ? { was } : {}), alone: !twins && !was && !said.startsWith('tells full') && told.length === 1 && entry === told[0] && drawn.count < 2 && !all.some((t) => mayBe(t, drawn)) };
}

/** Whether all of the command that's asked about stands on the screen, as its hook told it: then no words of its own stand for lines left out. */
export const drawnWhole = (rows: string[], width: number, said: string): boolean => toldHere(rows, width, said).alone;

/** A call as its hook told it: whose it is, and whether `command` is it, to the letter. */
export type ToldCall = { digest: string; sub: string | null; is: (command: string) => boolean };
const toldCall = (entry: string): ToldCall => {
  const [whose, , digest] = entry.split(':');
  return { digest: digest!, sub: /^sub-(.+)$/i.exec(whose!)?.[1]?.toLowerCase() ?? null, is: (command) => digestOf(command) === digest };
};

/**
 * Where a command's end is all of it that's in sight: the one request that waits, as it was told, and those `beside` it that may be the one that's
 * drawn: one that asked before, or has begun and may ask yet. `ends`: whether what's drawn is the end of a command. Null where that can't be told.
 */
export function toldEnd(rows: string[], width: number, said: string): { asked: ToldCall; beside: ToldCall[]; ends: (command: string) => boolean } | null {
  const all = said.split(' ').filter((t) => CALL.test(t) && (/^[ms]/.test(t) || open(t)));
  const [asked, ...more] = all.filter((t) => /^[ms]/.test(t));
  // One with a hidden sign has no digest of its letters: it may be anything.
  if (!asked || more.length || said.startsWith('tells full') || all.some((t) => t.split(':')[1] === 'x')) return null;
  const question = rows.findLastIndex((l) => QUESTION.test(l));
  const foot = rows.findLastIndex((l, i) => i < question && roundCommand(l, width));
  const top = rows.findLastIndex((l, i) => i < foot && roundCommand(l, width));
  const drawn = bare(rows.slice(top + 1, Math.max(0, foot)).map((l) => l.replace(/^\s*│/, '')).join('\n'));
  return drawn ? { asked: toldCall(asked), beside: all.filter((t) => t !== asked).map(toldCall), ends: (command) => bare(words(command)).endsWith(drawn) } : null;
}

/**
 * A request seen in part, said with all of its command: `command`, proven to be this one's (`toldEnd`), over what stands under it on
 * the screen. `unseen` stays: the screen doesn't show it whole, so there's still no Approve, nor a yes from anyone but you. Only such a one is
 * `unseen` and not `cut`: the page says no more that part is missing, and an alert says what it said (askLine.ts).
 */
export function saidWhole(ask: Ask, rows: string[], width: number, { command, about, sub }: { command: string; about: string | null; sub: boolean }): Ask {
  const question = rows.findLastIndex((l) => QUESTION.test(l));
  const foot = rows.findLastIndex((l, i) => i < question && roundCommand(l, width));
  const text = ['Bash command', ...command.split('\n').map((l) => `  ${l}`), ...(about ? [`  ${about}`] : []), ...(sub ? ['  From a subagent'] : []),
    ...rows.slice(foot + 1, question + 1).filter((l) => l.trim()).map((l) => l.trimEnd())].join('\n');
  return stillTold(ask, { ...ask, kind: 'command', text, cut: false });
}

/**
 * Keeps with `ask` what its agent's hooks told of it, and gives it back with a warning where part of it may be out of sight.
 * `hook`: the last call. `said` (`RawWindow.told`, bin/ah-hook.js): "tells" once this agent's hooks told anything, then the requests that wait,
 * the last one first: whose each is, how long its command is without spaces, that command's digest, and when. All in capitals, one that asked before the
 * same agent went on. With a capital, a command that has begun and may ask yet: Claude Code draws before its hook has told, so what's drawn may be that (`mayBe`). What's judged is `ask`'s text, so the command has to stand in it.
 *
 * Several may wait at once. They're drawn one after another, not always as they were told, so then the last one told may not be the
 * one that's drawn: nobody but the owner may say yes, and for the owner any that waits counts, where no sign for lines left out stands there.
 * So too while "full" says that more was told than is kept.
 */
export function tellOf(ask: Ask, rows: string[], width: number, hook: Ask | null, said: string): Ask {
  const command = hook?.kind === 'command' ? hook.text.trim() : '';
  const tells = said.startsWith('tells');
  if (!command && !tells) return ask;
  const text = ask.text ?? '';
  const all = said.split(' ').filter((t) => CALL.test(t));
  const { told, text: drawn, alone, exact, ...here } = toldHere(rows, width, said);
  // Nor may what's drawn be another of the same letters, one that only its spaces and line breaks tell from this one: among those told, or the
  // hook's last call, which nothing was told of before this agent's first request.
  const twins = here.twins || (!!exact && bare(command) === drawn && exact !== digest(words(command)).slice(0, 32));
  const entry = here.entry && bare(text).includes(drawn) ? here.entry : undefined;
  const proven = alone && !twins && !!entry;
  const heading = bare(text.split('\n')[0]!);
  // A command with a hidden sign may have drawn any heading, and the very rows of one without it.
  const forged = all.some((t) => t.split(':')[1] === 'x' && (/^[ms]/.test(t) || open(t)));
  const shown = proven || (!!entry && !forged && !leftOut(text));
  const top = topOf(rows, width);
  const headed = !!heading && !forged && top >= 0 && bare(rows[top + 1] ?? '') === heading;
  // Not to be found there, though these hooks tell. Another tool's request has a heading of its own; a command that lost its top may have such a row too.
  const warn = tells && !ask.cut && (twins || !shown && (RUNS.test(text.split('\n')[0]!) || (!headed && (told.length > 0 || asksLeave(hook)))));
  const { whole: _, ...rest } = ask;
  const now: Ask = warn ? { ...rest, kind: ask.kind === 'command' ? 'tool' : ask.kind, text: `${PART_NOTE}\n${text}`, cut: true } : ask;
  records.set(now, { command, tells, headed, proven, shown, said, ...(entry ? { entry } : {}) });
  return now;
}

/** A request for permission a hook reported: a dialog, answered by its rows and never by text. */
export const asksLeave = (ask: Ask | null) => ask?.kind === 'command' || ask?.kind === 'tool';

export const isUnread = (ask: Ask | null) => ask?.text === UNREAD;

/**
 * `hook`: the call the hook had open as the prompt came (bin/ah-hook.js), which may be another
 * agent's. A command is given first, then what the agent and Claude Code say about it: the order
 * every client reads one in. `on`: the window's width, and what its hooks told (`tellOf`).
 */
export function readPermission(tail: string[], hook: Ask | null, begins?: Begins, on: { width?: number; said?: string } = {}): Permission {
  const { width = 0, said: tells = '' } = on;
  const { alone: told, exact, was } = tells ? toldHere(tail, width, tells) : { alone: false, exact: undefined, was: undefined };
  const picker = parsePicker(tail, 8, begins);
  // Over a box with words in it, a key would go into them, whatever its rows say.
  if (!picker || !picker.context.trim() || asksOverBox(tail)) return { ask: { kind: 'tool', text: UNREAD, cut: true }, still: UNREAD, command: null, unread: true };
  // Some of the rows only, the others a scroll away: none is offered, Approve and Deny answer it.
  const options = picker.clipped ? {} : { options: picker.options };
  const lines = picker.context.split('\n');
  const steadied = noticeSteady(lines);
  // With its top edge in sight it's the agent itself that says lines are left out: not the beginning, and in those words.
  if (picker.cut && !(told && picker.from !== undefined)) return { ask: { kind: 'tool', text: picker.from !== undefined && leftOut(picker.context) ? picker.context : `${CUT_NOTE}\n${picker.context}`, cut: true, ...options }, still: steadied.join('\n'), command: null };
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
  let ended = true;
  if (foot > top + 1) {
    rows = unhang(dedent(body.slice(top + 1, foot)));
    rest = [...body.slice(0, top).map((l) => `  ${l.trim()}`), ...from];
    under = head.rows + foot + 1;
  } else {
    // Before it drew rules: the command, then the agent's line about it, and nothing between them.
    // Only the hook's own words can say where one ends; else all of it is what a yes runs.
    const all = dedent(body);
    const end = said === null ? -1 : all.findIndex((_, i) => drawnAs(all.slice(0, i + 1), said));
    // And they may be another agent's, of a command this one only begins like.
    ended = end < 0 || end === all.length - 1;
    rows = end >= 0 ? all.slice(0, end + 1) : all;
    rest = [...(end >= 0 ? all.slice(end + 1).map((l) => `  ${l}`) : []), ...from];
  }
  // The hook's last call may be another one with the same letters. Where these hooks tell, it has to be the one they told of, to the letter.
  const known = said !== null && !!exact && !was && exact === digest(words(said)).slice(0, 32);
  const command = said !== null && (known || !tells) && endsAs(rows, said, filled(tail, rows), width, known) ? said : rows.join('\n');
  const text = (drawn: string[]) => ['Bash command', ...rows.map((l) => `  ${l}`), ...rest, ...drawn.slice(under)].join('\n');
  // `cut` stays unsaid where the screen doesn't show the command's end: nobody may take it for all of it.
  const whole = ended && !picker.clipped && hook?.exact && approveRow(picker, ['Enter'])?.plain ? proven(tail, lines, hook.text) : null;
  return { ask: { kind: 'command', text: text(lines), ...(whole ? { whole } : {}), ...(ended ? { cut: false } : {}), ...options }, still: text(steadied), command: command || null };
}
