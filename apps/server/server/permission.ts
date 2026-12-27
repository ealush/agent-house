// What a permission prompt asks, read off the screen it is drawn on. Claude's hooks say that
// something needs permission, never what or whose (its Notification carries a session and a
// message, no agent and no call): a background subagent's prompt came after the main agent's turn
// had ended, was shown as that agent's last command, and a yes to `date; ls` ran the subagent's
// `rm -rf`. So the screen says what is asked. The hook's call is used only where it is the same
// command to the letter, for its line breaks (the screen has the window's); where the screen can't
// be read whole, that is what's said, never another command.
import { createHash } from 'node:crypto';
import { plain, WHOLE_MAX } from './askLine.ts';
import { asksOverBox } from './agentgate.ts';
import { approveRow, leftOut, parsePicker, type Begins } from './choices.ts';
import type { Ask } from './sessions.ts';
import { noticeSteady } from './steady.ts';

/** Installed apps know no `cut`: the words themselves say it. The web client says it its own way, and leaves this line out. */
export const CUT_NOTE = '(The beginning has scrolled off: read it in the terminal before you answer.)';
/** The same where nothing shows which part is missing, or whether one is. */
export const PART_NOTE = '(Part of this may be missing: read it in the terminal before you answer.)';
export const UNREAD = "Needs your permission, for something ah can't read on its screen: look in the terminal before you answer.";

/** The rules Claude Code draws over and under what a yes would run ("╌╌╌"): never a "───", which may be the command's own. */
const RULE = /^\s*[╌╍┄┅┈┉]{3,}\s*$/;
const QUESTION = /^\s*(?:do|would) you (?:want|like) to\b/i;
/** Its other half, set at the window's right edge: "ctrl+x r to report unwanted prompt". */
const REPORT = /\s{2,}ctrl\+x r to report\b.*$/;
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
  /** `ask.text` with its countdown stopped: what the request is known by. */
  still: string;
  /** No request is on the screen that ah can read: nothing to answer from outside the terminal. */
  unread?: true;
};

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
/** Told with a capital, and may still be drawn. */
const open = (t: string) => BEFORE.test(t) || (/^[MS]/.test(t) && Date.now() / 1000 - Number(t.split(':')[3]) < LONGEST);
/** Whether anything told may be a request that waits, or one was cut off its end (bin/ah-hook.js). */
export const someAsked = (said: string) => / (?:main|sub|MAIN|SUB)/.test(said) || said.startsWith('tells full');
/** The one request that was told and may wait, or null where there are more. */
export const onlyAsked = (said: string) => {
  const waits = said.split(' ').filter((t) => CALL.test(t) && (/^[ms]/.test(t) || BEFORE.test(t)));
  return waits.length === 1 && !said.startsWith('tells full') ? waits[0]!.toLowerCase() : null;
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

/** Of the command that's drawn: which of those told it is (`entry`), and whether that was told alone, so all of it stands there (`alone`). */
function toldHere(rows: string[], width: number, said: string): { told: string[]; text: string; entry?: string; alone: boolean } {
  const all = said.split(' ').filter((t) => CALL.test(t));
  const told = all.filter((t) => /^[ms]/.test(t)).slice(0, MOST);
  // One that asked before may be the one that's drawn: with more than one waiting, or as long as nothing asked since.
  const waits = all.filter((t) => /^[ms]/.test(t) || BEFORE.test(t)).slice(0, MOST);
  const drawn = waits.length ? drawnCommand(rows, width) : null;
  if (!drawn?.text) return { told, text: '', alone: false };
  const is = `:${drawn.text.length}:${createHash('sha256').update(drawn.text).digest('hex')}:`;
  const entry = waits.slice(0, drawn.count || MOST).find((t) => t.toLowerCase().startsWith(drawn.sub ? 'sub' : 'main') && t.includes(is))?.toLowerCase();
  return { told, text: drawn.text, entry, alone: !said.startsWith('tells full') && told.length === 1 && entry === told[0] && drawn.count < 2 && !all.some((t) => mayBe(t, drawn)) };
}

/** Whether all of the command that's asked about stands on the screen, as its hook told it: then no words of its own stand for lines left out. */
export const drawnWhole = (rows: string[], width: number, said: string): boolean => toldHere(rows, width, said).alone;

/**
 * The one request that waits, as it was told, where a command's end is all of it that's in sight: null with another told that waits,
 * may wait still or may ask yet, for then it could be that one's end. `ends`: whether what's drawn is the end of a command.
 */
export function toldEnd(rows: string[], width: number, said: string): { sub: string | null; is: (command: string) => boolean } | null {
  const all = said.split(' ').filter((t) => CALL.test(t));
  const [entry, ...more] = all.filter((t) => /^[ms]/.test(t) || BEFORE.test(t) || open(t));
  if (!entry || more.length || !/^[ms]/.test(entry) || said.startsWith('tells full')) return null;
  const [whose, length, digest] = entry.split(':');
  const question = rows.findLastIndex((l) => QUESTION.test(l));
  const foot = rows.findLastIndex((l, i) => i < question && roundCommand(l, width));
  const top = rows.findLastIndex((l, i) => i < foot && roundCommand(l, width));
  const drawn = bare(rows.slice(top + 1, Math.max(0, foot)).map((l) => l.replace(/^\s*│/, '')).join('\n'));
  if (!drawn || !Number(length)) return null;
  return { sub: /^sub-(.+)$/.exec(whose!)?.[1] ?? null, is: (command) => {
    const whole = bare(command.replace(/\r\n/g, '\n'));
    return whole.length === Number(length) && whole.endsWith(drawn) && createHash('sha256').update(whole).digest('hex') === digest;
  } };
}

/**
 * A request seen in part, said with all of its command: `command`, proven to be this one's (`toldEnd`), over what stands under it on
 * the screen. `unseen` stays: the screen doesn't show it whole, so there's still no Approve, nor a yes from anyone but you.
 */
export function saidWhole(ask: Ask, rows: string[], width: number, { command, about, sub }: { command: string; about: string | null; sub: boolean }): Ask {
  const question = rows.findLastIndex((l) => QUESTION.test(l));
  const foot = rows.findLastIndex((l, i) => i < question && roundCommand(l, width));
  const text = ['Bash command', ...command.split(/\r?\n/).map((l) => `  ${l}`), ...(about ? [`  ${about}`] : []), ...(sub ? ['  From a subagent'] : []),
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
  const { told, text: drawn, alone, ...here } = toldHere(rows, width, said);
  const entry = here.entry && bare(text).includes(drawn) ? here.entry : undefined;
  const proven = alone && !!entry;
  const shown = proven || (!!entry && !leftOut(text));
  const heading = bare(text.split('\n')[0]!);
  // A command with a hidden sign may have drawn any heading.
  const forged = all.some((t) => t.split(':')[1] === 'x' && (/^[ms]/.test(t) || open(t)));
  const top = topOf(rows, width);
  const headed = !!heading && !forged && top >= 0 && bare(rows[top + 1] ?? '') === heading;
  // Not to be found there, though these hooks tell. Another tool's request has a heading of its own; a command that lost its top may have such a row too.
  const warn = tells && !shown && !ask.cut && (RUNS.test(text.split('\n')[0]!) || (!headed && (told.length > 0 || asksLeave(hook))));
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
 * every client reads one in.
 */
export function readPermission(tail: string[], hook: Ask | null, begins?: Begins, told = false): Permission {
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
  const command = said !== null && drawnAs(rows, said) ? said : rows.join('\n');
  const text = (drawn: string[]) => ['Bash command', ...rows.map((l) => `  ${l}`), ...rest, ...drawn.slice(under)].join('\n');
  // `cut` stays unsaid where the screen doesn't show the command's end: nobody may take it for all of it.
  const whole = ended && !picker.clipped && hook?.exact && approveRow(picker, ['Enter'])?.plain ? proven(tail, lines, hook.text) : null;
  return { ask: { kind: 'command', text: text(lines), ...(whole ? { whole } : {}), ...(ended ? { cut: false } : {}), ...options }, still: text(steadied), command: command || null };
}
