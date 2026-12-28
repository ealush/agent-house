// What a project's setup may be, and when it holds (docs/spec/18-checkouts.md, CHK-7): one shell line and a
// few ignored files, for the copy of a project a session works in. The line may be somebody else's code: a
// person has to have seen it, all of it, as it will be typed. Pure.

import type { GateRead } from '../agentgate.ts';
import { quoteArg } from '../launch.ts';
import { settable } from './model.ts';

/** A line as it's drawn: what can be read as it is, and in its place what can't be seen, by name. */
export type Drawn = Array<{ text: string } | { mark: string }>;

/** What nobody sees in a line: control characters, line breaks, and what hides or turns the text around it. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
/** And what looks like a space and isn't one: a shell takes it for part of a word. */
const ODD_SPACE = /(?! )\p{Zs}/u;
const NAMED: Record<string, string> = { '\0': 'NUL', '\t': 'TAB', '\n': 'LF', '\r': 'CR', '\x1b': 'ESC', '\x7f': 'DEL', '\b': 'BS', '\x07': 'BEL' };
const nameOf = (c: string) => NAMED[c] ?? `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;

/** All of `line`, however long: nothing is cut, and nothing in it is out of sight. */
export function drawn(line: string): Drawn {
  const out: Drawn = [];
  for (const c of line) {
    const last = out.at(-1);
    if (UNSEEN.test(c) || ODD_SPACE.test(c)) out.push({ mark: nameOf(c) });
    else if (last && 'text' in last) last.text += c;
    else out.push({ text: c });
  }
  return out;
}

/** The longest line that's typed: more belongs in a script of the project's. */
export const LINE_MAX = 2000;

/** Why `line` can't be a setup, in words for the person who set it; null when it can. It's typed into a shell, where a control character is a key. */
export function refusedLine(line: string): string | null {
  if (!line.trim()) return 'the command is empty';
  if (/[\r\n\u2028\u2029]/.test(line)) return 'the command has a line break, and it’s typed as one line: put more than one in a script of the project’s';
  const hidden = [...line].find((c) => UNSEEN.test(c));
  if (hidden) return `the command has a character that can’t be seen (${nameOf(hidden)}): take it out, or put it in a script of the project’s`;
  // One that ends an unfinished line: what it says next is missing, and it would be a word of the command.
  if (/(^|[^\\])(\\\\)*\\$/.test(line)) return 'the command ends in a backslash, so there’s more of it: put all of it in this line';
  if (line.length > LINE_MAX) return `the command is longer than ${LINE_MAX} characters: put it in a script of the project’s`;
  return null;
}

/** What a project proposes in its `.ah/workspace.json`, to the letter. It does nothing by itself. */
export function proposedIn(json: string): string | null {
  try {
    const setup = (JSON.parse(json) as { setup?: unknown } | null)?.setup;
    return typeof setup === 'string' && setup.trim() ? setup : null;
  } catch {
    return null;
  }
}

/** Variables as they stand in a project's file, `${AH_…}` in them too, by name. */
export type Vars = Array<[name: string, value: string]>;
/**
 * What a project's `.ah/workspace.json` sets in the shell of its new checkouts, and so for the setup's line. That can have it
 * run another program with not a word of the line changed (npm_config_script_shell, MAKEFLAGS), so a yes is to both.
 */
export function varsIn(json: string): Vars {
  try {
    const env = (JSON.parse(json) as { env?: unknown } | null)?.env;
    if (!env || typeof env !== 'object' || Array.isArray(env)) return [];
    return Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string' && settable(e[0])).sort(([a], [b]) => (a < b ? -1 : 1));
  } catch {
    return [];
  }
}
export const sameVars = (a: Vars, b: Vars): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What a yes was to: the line, and the variables it runs with. */
export type Agreed = { command: string; env: Record<string, string> };
const byName = (env: Record<string, string>): Vars => Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1));
/** Whether that's the very same yes still. `now`: null once there's none. */
export const sameYes = (a: Agreed, now: Agreed | null): boolean => !!now && a.command === now.command && sameVars(byName(a.env), byName(now.env));

const INSTALLS: Array<[lockfiles: string[], line: string]> = [
  [['pnpm-lock.yaml'], 'pnpm install'],
  [['package-lock.json', 'npm-shrinkwrap.json'], 'npm ci'],
  [['yarn.lock'], 'yarn install'],
  [['bun.lock', 'bun.lockb'], 'bun install'],
  [['uv.lock'], 'uv sync'],
  [['poetry.lock'], 'poetry install'],
  [['Gemfile.lock'], 'bundle install'],
  [['composer.lock'], 'composer install'],
];
/** What the lockfiles at a project's top say installs it: only ever shown, and never run by itself. */
export function suggested(names: Iterable<string>): { command: string; from: string[] } | null {
  const there = new Set(names);
  const found = INSTALLS.flatMap(([files, line]) => files.filter((f) => there.has(f)).slice(0, 1).map((from) => ({ from, line })));
  // Two of one kind (a lockfile left from before) say nothing sure: the first counts.
  const kept = found.filter((f, i) => i === 0 || !JS.has(f.line) || !found.slice(0, i).some((x) => JS.has(x.line)));
  return kept.length ? { command: kept.map((f) => f.line).join(' && '), from: kept.map((f) => f.from) } : null;
}
const JS = new Set(['pnpm install', 'npm ci', 'yarn install', 'bun install']);

/** What a person answered for a project. No command and no files: they want none. `proposal` and `vars`: what the project proposed and set then, as they saw it; `vars` null for an answer from before those were shown. */
export type Answered = { command: string | null; files: string[]; secrets: string[]; proposal: string | null; vars: Vars | null; at: number; by: string | null };

/**
 * Where a project stands. `ask`: nobody has answered. `changed`: it proposes something else than what was
 * answered, or sets other variables for the line agreed to, one of your own too. Neither runs anything, not even what was
 * agreed to before. A proposal taken back asks nothing; a variable does, as the line runs without it then.
 */
export type SetupState = 'ask' | 'changed' | 'set' | 'none';
export function stateOf(answered: Answered | null, proposal: string | null, vars: Vars): SetupState {
  if (!answered) return 'ask';
  if (proposal !== null && proposal !== answered.proposal) return 'changed';
  if (answered.command !== null && !sameVars(vars, answered.vars ?? [])) return 'changed';
  return answered.command !== null || answered.files.length ? 'set' : 'none';
}

/** A path in one word, as every shell here reads it: no quotes, and a backslash before what could mean something. */
const word = (path: string) => path.replace(/[\s!-$&-*;<=>?[-^`{-~]/g, '\\$&');
const inFish = (text: string) => `'${text.replace(/[\\']/g, '\\$&')}'`;

/**
 * What was typed while the setup ran was for the setup. Left there, words stand in the agent's box (seen with Codex), and an Enter
 * could answer the first question of an agent that reads it (Codex, Claude Code and Copilot don't). So it's read away right
 * before the agent starts, unfinished lines too, wherever the terminal keeps it: Ctrl-C as well, a key like any other here.
 * `quiet`: until nothing has come for so many tenths of a second, or a key is held down: thirty times at most.
 */
const readAway = (quiet: number) =>
  `was=$(stty -g) && { stty -isig -icanon -echo min 0 time ${quiet}; n=0; while [ $n -lt 30 ] && [ $(dd bs=9999 count=1 2>/dev/null | wc -c) -gt 0 ]; do n=$((n + 1)); sleep 0.1; done; stty "$was"; }`;
/**
 * Waits for `next` in `$1`, which ah writes once it has heard of the setup's end. No Ctrl-C ends it: the one that stopped the
 * setup is seldom the last. After ten seconds it does, as ah may never come. Then until nobody has pressed anything for half a
 * second, so that the next one doesn't meet the agent's line on its way.
 */
const WAIT = `[ -s "$1/ended" ] || exit; trap "" INT; n=0; until [ -e "$1/next" ]; do [ -d "$1" ] || exit; [ $n -lt 50 ] || trap - INT; n=$((n + 1)); sleep 0.2; done; trap "" INT; ${readAway(5)}; [ -e "$1/next" ]`;
/** As `next` in `$1` is read. That it was is the last thing it says: cut short before, nothing was taken. */
const TAKE = `trap "" INT; ${readAway(0)}; mv "$1/next" "$1/got"`;
/** Behind the agent's line: that ran to its end, however soon. A shell that dropped it, at a Ctrl-C say, doesn't come here. */
const RAN = '[ ! -d "$1" ] || : >"$1/ran"';

/**
 * How a new window's shell comes to run a setup's line: the files in `dir`, a folder of this start alone, and what's typed
 * as the window opens, which names one of them and has no part of the setup in it. Nobody knows yet who reads that: a
 * .bashrc may hand over to fish. So each file is one chain on one line. It goes to `root` and takes `note` away, the file by
 * which the setup is still to come (copied.ts), and only what took it goes on; a shell it isn't written for runs none of it.
 *
 * Then it says the line, and a shell of its own reads that as it was shown: "!" is no earlier command, a quote left open is
 * an error and doesn't wait for what's typed next, `exit` leaves only that shell. What the line exports, and a folder it
 * goes to, end with it. Another one around that writes how it ended in `ended`, also after Ctrl-C, and ends its last line. In `cwd` it waits for
 * `next` (`agentLine`), if an `agent` is to start, and runs that: nothing more is typed. A shell ah doesn't know has `sh`
 * do all this. With a `uid`, all of it is for that session's own window alone: a person may enter the line too, and elsewhere
 * the agent would start where ah doesn't see it. Pure.
 */
export function setupFiles(shell: string, line: string, { note, dir, root, cwd, agent, uid }: { note: string; dir: string; root: string; cwd: string; agent: boolean; uid?: string }): { typed: string; files: Record<string, string> } {
  const at = word(dir);
  const own = uid ? [inIts(uid)] : [];
  const says = uid ? `${elsewhere(uid)}; ` : '';
  const sh = (cd: string, end: string) =>
    [
      ...own,
      `${cd} ${quoteArg(root)}`,
      // Not whatever `rm` is short for there: `rm -i` asks.
      `command rm ${quoteArg(note)}`,
      `printf '%s\\n' ${quoteArg(line)}`,
      // Where that can't be written it's no word of the setup's.
      `( trap : INT; (trap - INT; eval ${quoteArg(line)}); { echo $? >${at}/ended; } 2>/dev/null; echo )`,
      `${cd} ${quoteArg(cwd)}`,
      ...(agent ? [`command sh -c '${WAIT}' sh ${at}`, `. ${at}/next`] : []),
    ].join(' && ') + `; ${end}\n`;
  // Its own job control, off while it reads a file: without it Ctrl-C and Ctrl-Z go to fish as well.
  const fish =
    'status job-control full; ' +
    [
      ...own,
      `builtin cd ${inFish(root)}`,
      `command rm ${inFish(note)}`,
      `printf '%s\\n' ${inFish(line)}`,
      `command sh -c 'trap : INT; fish -c "$1"; { echo $? >"$2"; } 2>/dev/null; echo' sh ${inFish(line)} ${at}/ended`,
      `builtin cd ${inFish(cwd)}`,
      ...(agent ? [`command sh -c '${WAIT}' sh ${at}`, `source ${at}/next`] : []),
    ].join(' && ') +
    '; status job-control interactive; return\n';
  if (/^(ba|z|fi)sh$/.test(shell)) {
    // A backslash within single quotes is one to fish and two to the others. No variable is asked: after `set -u` an unset one is an error.
    const go = `${says}test '\\\\' = "\\\\" && source ${at}/fish; test '\\\\' = "\\\\" || source ${at}/sh; return\n`;
    return { typed: ` source ${at}/go`, files: { go, fish, sh: sh('builtin cd', 'return') } };
  }
  if (/^(da|a)?sh$/.test(shell)) return { typed: ` . ${at}/sh`, files: { sh: says + sh('command cd', 'return') } };
  // It reads that itself, so Ctrl-C meant for the setup mustn't end it either.
  return { typed: ` sh ${at}/sh`, files: { sh: `trap : INT; ${says}${sh('command cd', 'exit')}` } };
}

/** Whether this shell is in the session's own window: every window of ah's says whose it is (core.ts, `launch`). */
const inIts = (uid: string) => `test "$AH_SESSION_UID" = '${uid}'`;
const elsewhere = (uid: string) => `${inIts(uid)} || echo 'Nothing was run: enter this in the terminal of its own session in Agent House.'`;

/**
 * What `next` holds: the line that starts the agent of the session `uid`. It takes itself away as it's read, so that's told,
 * and it's read once. Read by a shell of its own (`sh`), which has nothing to return from, it ends that.
 */
export const agentLine = (dir: string, line: string, uid: string): string =>
  `${elsewhere(uid)}; ${inIts(uid)} && command sh -c '${TAKE}' sh ${word(dir)} || return 1 2>/dev/null || exit 1\n${line}\ncommand sh -c '${RAN}' sh ${word(dir)}\n`;
/** The line a person enters to have the agent started, where nothing waits for it any more. `typed`: what was typed for its setup. */
export const nextByHand = (dir: string, typed: string): string => `${typed.trim().split(' ')[0]} ${word(dir)}/next`;

/** What a setup that doesn't go on by itself waits for: words for the person, and the line to `enter` in its window, if one helps. Kept in `ah.setup`. */
export type Held = { text: string; enter: string | null };
/**
 * As the request it is, like any screen in front of an agent (agentgate.ts): "needs you" everywhere, its line there to copy,
 * and nobody's to answer but yours. An empty row before that line: a client takes two rows for one that a narrow window
 * broke. Null: it waits for nobody. Pure.
 */
export function setupGate(kept: unknown, since: number): GateRead | null {
  const held = since ? (kept as { held?: Held } | undefined)?.held : undefined;
  if (!held) return null;
  return held.enter ? { gate: { kind: 'setup', code: held.enter }, text: `${held.text}\n\n${held.enter}` } : { gate: { kind: 'setup' }, text: held.text };
}

/** How a session's checkout was set up, for its row (`WindowView.setup`). `exit`: how its command ended, null when there's none or it isn't known. `why`: why it started without one, or what one that's running waits for you to do. `again`: since when its command runs once more, in the session's terminal; its agent has started, and goes on. */
export type RowSetup = { state: 'running' | 'done' | 'failed' | 'unknown' | 'without'; at: number | null; command: string | null; exit: number | null; why: string | null; left: Array<{ path: string; why: string }>; again: number | null };

/** `kept`: the session's `ah.setup`; `since`: when its command was started, while it runs. Pure. */
export function rowSetup(kept: unknown, since: number): RowSetup | null {
  // By its window alone, too: nothing may be typed there meanwhile.
  if (!since && (!kept || typeof kept !== 'object')) return null;
  const k = (kept ?? {}) as { without?: string; command?: string; exit?: number | null; began?: number; ended?: number; held?: Held; left?: RowSetup['left'] };
  const said = { command: k.command ?? null, exit: k.exit ?? null, why: null, left: k.left ?? [], again: null };
  if (since) return { ...said, state: 'running', at: since, exit: null, why: k.held ? [k.held.text, k.held.enter].filter(Boolean).join(' ') : null };
  if (k.without) return { ...said, state: 'without', at: null, why: k.without };
  if (!k.command) return { ...said, state: 'done', at: null };
  return { ...said, state: k.exit === 0 ? 'done' : typeof k.exit === 'number' ? 'failed' : 'unknown', at: k.ended ?? k.began ?? null };
}

/** Which checkout a session's setup was for (`kept`: its `ah.setup`), as the checkouts ask for it. Pure. */
export function setupIn(kept: unknown): { setupRoot?: string; setupRootId?: string | null } {
  const k = (kept && typeof kept === 'object' ? kept : {}) as { root?: unknown; rootId?: unknown };
  return typeof k.root === 'string' ? { setupRoot: k.root, setupRootId: typeof k.rootId === 'string' ? k.rootId : null } : {};
}

/** What such a session does, in ah's own words: where others say the last line on their screen, this one has what its setup printed. Undefined: that went well. Pure. */
export function setupDetail(setup: RowSetup | null): string | undefined {
  if (setup?.state === 'running') return 'Setting up the checkout';
  if (setup?.state === 'failed') return `The setup of its checkout ${setup.exit === 130 ? 'was stopped' : 'failed'}`;
  return setup?.state === 'unknown' ? 'The setup of its checkout may be unfinished' : undefined;
}

/** Its setup runs in its window: its agent isn't started, and whatever is typed there goes to the setup. */
export const settingUp = (w: { setup?: RowSetup | null }): boolean => w.setup?.state === 'running';

/** Above what's kept of a setup's words, in bytes as they're kept. */
const SAID_MAX = 12_000;

/** The end of what a setup printed, as much as is kept: whole lines, but for one longer than that. `cut`: there was more. Pure. */
export function saidTail(printed: string): { text: string; cut: boolean } {
  let text = printed.trimEnd();
  const size = () => Buffer.byteLength(JSON.stringify(text));
  if (size() <= SAID_MAX) return { text, cut: false };
  while (size() > SAID_MAX) text = [...text].slice(Math.ceil(text.length / 10)).join('');
  const line = text.indexOf('\n');
  return { text: line < 0 ? text : text.slice(line + 1), cut: true };
}

/** What the agent is told of a setup that failed. Its line is the owner's and ran in its own terminal. */
export const setupFailedWords = (command: string, exit: number): string =>
  `This checkout's setup ${exit === 130 ? 'was stopped' : `failed (exit code ${exit})`}: \`${command}\`. What it installs or makes may be missing here. There's nothing to do about it now; if what you're asked next needs it, run it again and see why.`;

