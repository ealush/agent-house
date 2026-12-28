// What a project's setup may be, and when it holds (docs/spec/18-checkouts.md, CHK-7): one shell line and a
// few ignored files, for the copy of a project a session works in. The line may be somebody else's code: a
// person has to have seen it, all of it, as it will be typed. Pure.

import { quoteArg } from '../launch.ts';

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

/** What a person answered for a project. No command and no files: they want none. `proposal`: what the project proposed then, as they saw it. */
export type Answered = { command: string | null; files: string[]; secrets: string[]; proposal: string | null; at: number; by: string | null };

/**
 * Where a project stands. `ask`: nobody has answered. `changed`: it proposes something else than what was
 * answered. Neither runs anything, not even what was agreed to before. A proposal taken back asks nothing.
 */
export type SetupState = 'ask' | 'changed' | 'set' | 'none';
export function stateOf(answered: Answered | null, proposal: string | null): SetupState {
  if (!answered) return 'ask';
  if (proposal !== null && proposal !== answered.proposal) return 'changed';
  return answered.command !== null || answered.files.length ? 'set' : 'none';
}

const POSIX = /^(ba|z|da|k|mk)?sh$/;

/**
 * A setup's line as it's typed at the prompt of `shell`: its words quoted, to be read by a shell of its own beside that
 * one. So they mean what they say: "!" is no earlier command, a quote left open is an error and doesn't wait for what's
 * typed next, `exit` leaves only that shell. What the line exports, and a folder it goes to, end with it. Null: ah
 * doesn't know the quotes of that shell. Pure.
 */
export function typedLine(shell: string, line: string): string | null {
  if (POSIX.test(shell)) return ` (eval '${line.replace(/'/g, `'\\''`)}')`;
  if (shell === 'fish') return ` fish -c '${line.replace(/[\\']/g, '\\$&')}'`;
  return null;
}

/** How a shell writes how its last command ended in `file`. Null: ah doesn't know its words. */
const endIn = (shell: string, file: string): string | null =>
  POSIX.test(shell) ? `echo $? >${quoteArg(file)}` : /^(fish|t?csh)$/.test(shell) ? `echo $status >${quoteArg(file)}` : shell === 'nu' ? `$env.LAST_EXIT_CODE | save -f ${quoteArg(file)}` : null;

/** The line that has a shell at its prompt write how its last command ended in `file`, and go to `cwd`. `says`: whether it will; only the second, in a shell ah doesn't know the words of. Pure. */
export function endedLine(shell: string, file: string | null, cwd: string): { line: string; says: boolean } {
  const there = `cd ${quoteArg(cwd)}`;
  const how = file && endIn(shell, file);
  return { line: how ? ` ${how}; ${there}` : ` ${there}`, says: !!how };
}

/**
 * All that's typed for a setup. `note`: the file by which it's still to come (copied.ts). The line takes that away first,
 * and only one that did runs the command and writes how that ended, on the same line, so nothing else that's run there is
 * taken for it. `script`: a file of `sh`'s, for a shell whose quotes ah doesn't know; with `text`, what's to be in it. Pure.
 */
export function setupTyped(shell: string, line: string, { note, file, cwd }: { note?: string; file: string | null; cwd: string }, script: string): { typed: string; text?: string } {
  const ended = endedLine(shell, file, cwd);
  const run = typedLine(shell, line);
  const there = endedLine(shell, null, cwd).line;
  // Not whatever `rm` is short for there: `rm -i` asks.
  const take = note && `command rm ${quoteArg(note)}`;
  if (!run) {
    const text = [take && `${take} || exit`, `printf '%s\\n' ${quoteArg(line)}`, typedLine('sh', line)!.trim(), file && endIn('sh', file)];
    return { typed: ` sh ${quoteArg(script)};${there}`, text: `${text.filter(Boolean).join('\n')}\n` };
  }
  if (!take) return { typed: `${run};${ended.line}` };
  const how = file ? `; ${endIn(shell, file)}` : '';
  return { typed: shell === 'fish' ? ` ${take}; and begin;${run}${how}; end;${there}` : ` ${take} && {${run}${how}; };${there}` };
}

/** How a session's checkout was set up, for its row (`WindowView.setup`). `exit`: how its command ended, null when there's none or it isn't known. `why`: why it started without one. */
export type RowSetup = { state: 'running' | 'done' | 'failed' | 'unknown' | 'without'; at: number | null; command: string | null; exit: number | null; why: string | null; left: Array<{ path: string; why: string }> };

/** `kept`: the session's `ah.setup`; `since`: when its command was started, while it runs. Pure. */
export function rowSetup(kept: unknown, since: number): RowSetup | null {
  // By its window alone, too: nothing may be typed there meanwhile.
  if (!since && (!kept || typeof kept !== 'object')) return null;
  const k = (kept ?? {}) as { without?: string; command?: string; exit?: number | null; ended?: number; left?: RowSetup['left'] };
  const said = { command: k.command ?? null, exit: k.exit ?? null, why: null, left: k.left ?? [] };
  if (since) return { ...said, state: 'running', at: since, exit: null };
  if (k.without) return { ...said, state: 'without', at: null, why: k.without };
  if (!k.command) return { ...said, state: 'done', at: null };
  return { ...said, state: k.exit === 0 ? 'done' : typeof k.exit === 'number' ? 'failed' : 'unknown', at: k.ended ?? null };
}

/** Its setup runs in its window: its agent isn't started, and whatever is typed there goes to the setup. */
export const settingUp = (w: { setup?: RowSetup | null }): boolean => w.setup?.state === 'running';

/** What the agent is told of a setup that failed. Its line is the owner's and ran in its own terminal. */
export const setupFailedWords = (command: string, exit: number): string =>
  `This checkout's setup ${exit === 130 ? 'was stopped' : `failed (exit code ${exit})`}: \`${command}\`. What it installs or makes may be missing here. There's nothing to do about it now; if what you're asked next needs it, run it again and see why.`;

