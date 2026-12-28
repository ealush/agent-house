// A line typed into a shell that stands in a window, with its Enter: only at a free prompt. The Enter ends and runs whatever
// stands there, and that can be somebody's half typed `rm -rf build` as well as nothing. No shell says whether it waits for
// the rest of a command (a trailing backslash, `&&`, an open quote or loop), and how it shows that is the theme's: "> ",
// "… quote ❯", or its prompt once more. So a row that looks like the prompt isn't enough. What tells is all that stands below
// the last line ah typed there itself, which is known to be over: whoever typed anything since did so behind a prompt. Free is
// the prompt that stands there once, at the cursor. Whatever else is there, or can't be read, is not.
// Never by a key that clears: Ctrl+C ends a script that tmux calls "bash" too, and Ctrl+U leaves what was entered before.
import { basename } from 'node:path';
import { descendants, procTree, withArgv } from './procs.ts';
import { shellPromptCommand } from './sessions.ts';
import { editsLine, OURS, PROMPT, readyForLine, tmux } from './tmux.ts';

export type NotFree = {
  /** `program`: something else is in front. `unclear`: more than the prompt stands there, or ah can't tell. `mixed`: ah's line stands there, not entered, as it wasn't seen alone behind the prompt. */
  why: 'program' | 'unclear' | 'mixed';
  /** For the person: what's the matter and what to do. */
  text: string;
};

/** Shells that may read their line without an editor of their own: the terminal keeps it, and shows it. */
const PLAIN_SHELL = /^-?(sh|dash|ksh|mksh)$/;
/** What changes in a prompt while nothing is typed: a clock's digits, a weekday, a git state's marks that no keyboard types, its branch. */
const steady = (row: string) =>
  row
    .replace(/git:\([^()\s]*\)/g, 'git:()')
    .replace(/(^|\s)[✗✘✖✕✔✓●✚✱✹✭⚡⚙…↑↓⇡⇣⇕≡]+(?=\s|$)/gu, '')
    .replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/g, 'Day')
    .replace(/\d/g, '0')
    .replace(/\s+/g, ' ')
    .trim();

/** What zsh, fish and starship show on the right of a prompt stands on its row too, at the window's edge. */
const RIGHT = /^(.*?\S)( {4,}\S.*)$/;
const withoutRight = (row: string, width: number) => {
  const [, left, right] = RIGHT.exec(row) ?? [];
  return right && Math.abs(width - row.length) <= 2 ? left : row;
};

/** Rows as one, by what's on them: a shell that breaks a long line itself leaves rows tmux can't join, and blanks at their ends say nothing. */
const text = (...rows: string[]) => steady(rows.join('')).replace(/\s/g, '');

export type Screen = {
  /** The rows down to the cursor's, the text above the screen too. */
  rows: string[];
  /** The cursor's column, and the screen's width. */
  x: number;
  width: number;
};

/** The last of `rows` when they are this line behind this prompt, however many rows it takes: the index of its first row. */
function lineEndingAt(rows: string[], end: number, prompt: string, line: string): number | null {
  const whole = text(`${prompt} `, line);
  for (let i = end; i >= 0; i--) {
    const got = text(...rows.slice(i, end + 1));
    if (got === whole) return i;
    if (got.length >= whole.length) return null;
  }
  return null;
}

/** Whether a shell with this prompt has it at the cursor, free. `ours`: the last line ah typed there, whole. */
export function isFree({ rows, x, width }: Screen, prompt: string | undefined, ours: string | undefined): boolean {
  const all = rows.map((r) => withoutRight(r.trimEnd(), width));
  const at = all.length - 1;
  if (!prompt || !steady(prompt) || !ours || steady(all[at] ?? '') !== steady(prompt)) return false;
  // Right behind the prompt, on its last row if it takes more, not somewhere before what's on the right.
  if ((((x - all[at].length) % width) + width) % width > 2) return false;
  const was = steady(prompt);
  for (let i = at - 1; i >= 0; i--) {
    if (lineEndingAt(all, i, prompt, ours) !== null) return true;
    // Entered there, by anyone, or by the shell as it asks for more. Within a row too: something new can stand in front.
    if (`${steady(all[i])} `.startsWith(`${was} `) || steady(all[i]).includes(` ${was} `)) return false;
  }
  return false;
}

/** What this whole line was typed behind: by the last such row, as a shell still starting shows what's typed ahead once raw ("Loading… claude") and again behind its prompt. */
export function promptBefore(rows: string[], line: string, width: number): string | undefined {
  const all = rows.map((r) => withoutRight(r.trimEnd(), width));
  const bare = (t: string) => t.replace(/\s/g, '');
  const whole = bare(line);
  for (let end = all.length - 1; end >= 0; end--) {
    // Behind a blank on the prompt's row, and the rest of a long one on the rows below.
    let rest = '';
    for (let i = end; i >= 0 && bare(rest).length < whole.length; rest = all[i--] + rest) {
      for (const { index } of all[i].matchAll(/\s(?=\S)/g)) if (bare(all[i].slice(index) + rest) === whole && all[i].slice(0, index).trim()) return all[i].slice(0, index).trimEnd();
    }
  }
}

const F = ['pane_pid', 'pane_current_command', 'alternate_on', 'pane_width', 'cursor_x', 'cursor_y', PROMPT, OURS];
/** The place a look was taken at: tmux types only while it's the same. */
const PLACE = '#{cursor_x}.#{cursor_y}.#{history_size}.#{alternate_on}.#{pane_current_command}';

/**
 * Whether the shell in front reads what's typed: it, or one started in it (`nix develop`, a plain `bash`), and not one that
 * runs a script, which tmux names "bash" as well. Without a process table (not Linux) its line editor alone tells.
 */
function shellInFront(procs: Awaited<ReturnType<typeof procTree>>, panePid: number): boolean {
  const all = descendants(procs, panePid, true);
  if (!all.length || all.every((p) => p.fg === undefined)) return true;
  const front = all.filter((p) => p.fg);
  return front.length > 0 && front.every((p) => shellPromptCommand(basename(p.argv[0] ?? '')) && !runsScript(p.argv.slice(1)));
}
const runsScript = (args: string[]) => args.some((a, i) => /^-\w*c\w*$/.test(a) || (!/^[-+]/.test(a) && !/^--(rcfile|init-file)$|^[-+][oO]$/.test(args[i - 1] ?? '')));

const joinedTo = async (target: string, y: string) => (await tmux('capture-pane', '-p', '-J', '-t', target, '-S', '-', '-E', y)).replace(/\n$/, '').split('\n');

type Look = { place: string; prompt: string };

async function look(target: string): Promise<Look | NotFree['why']> {
  const out = await tmux('display-message', '-p', '-t', target, `${PLACE}\n${F.map((f) => `#{${f}}`).join('\n')}`, ';', 'capture-pane', '-p', '-t', target);
  const [place, pid, command, alternate, w, cx, y, kept, ours, ...rest] = out.split('\n');
  const [x, width] = [Number(cx), Number(w)];
  if (alternate === '1' || !shellPromptCommand(command)) return 'program';
  if (!shellInFront(await withArgv(await procTree(), [Number(pid)]), Number(pid))) return 'program';
  if ((await editsLine(target)) === false && !PLAIN_SHELL.test(command)) return 'program';
  // The cursor's row is the last with anything on it.
  if (!rest[Number(y)]?.trim() || rest.slice(Number(y) + 1).some((r) => r.trim())) return 'unclear';
  const rows = await joinedTo(target, y);
  if (kept && ours && lineEndingAt(rows, rows.length - 1, kept, ours) !== null) return 'mixed';
  return isFree({ rows, x, width }, kept, ours) ? { place, prompt: withoutRight(rows[rows.length - 1].trimEnd(), width) } : 'unclear';
}

/** Quoted for a command tmux reads itself. */
const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
/** Commands, in one step of tmux's, only while the cursor is where a look found it. Whether they ran. */
async function whileAt(target: string, place: string, ...commands: string[][]): Promise<boolean> {
  const same = `#{==:${PLACE},${place.replace(/[#,}]/g, '#$&')}}`;
  const run = [...commands, ['display-message', '-p', 'done']].map((c) => c.map(q).join(' ')).join(' ; ');
  return (await tmux('if-shell', '-F', '-t', target, same, run, 'display-message -p moved')).trim() === 'done';
}

/** The place where exactly this line stands behind the prompt a look found, and nothing between: null if it doesn't until then. */
async function shownBehind(target: string, prompt: string, line: string, until: number): Promise<string | null> {
  for (; ; await new Promise((r) => setTimeout(r, 20))) {
    const [place, x, y] = (await tmux('display-message', '-p', '-t', target, `${PLACE}\n#{cursor_x}\n#{cursor_y}`)).split('\n');
    const rows = (await tmux('capture-pane', '-p', '-t', target, '-S', '-200', '-E', y)).replace(/\n$/, '').split('\n');
    // Up to the cursor: a suggestion in gray goes on behind it, where words of somebody's would have moved it.
    const upTo = [...rows.slice(0, -1), [...rows[rows.length - 1]].slice(0, Number(x)).join('')];
    if ([upTo, rows].some((r) => lineEndingAt(r, r.length - 1, prompt, line) !== null)) return place;
    if (Date.now() >= until) return null;
  }
}

/**
 * Types a line and its Enter into the window's shell, if its prompt is free: null. Otherwise why not, with nothing typed;
 * only `mixed` leaves ah's line there, without its Enter, and once it stands there no other is typed. The Enter follows once
 * the line is seen standing behind the prompt, alone: a paste the shell hadn't shown yet would run with it.
 * `then`: tmux commands for the step the Enter goes in; `again`: what to press once the window is free, for the words.
 */
export async function typeAtFreePrompt(target: string, line: string, { then = [], again = 'try again' }: { then?: string[][]; again?: string } = {}): Promise<NotFree | null> {
  const held = (why: NotFree['why']): NotFree => ({
    why,
    text: {
      program: `Something else is running in its terminal, so nothing was typed into it. End that first, then ${again}, or type this there yourself: ${line}`,
      unclear: `Something may be half typed in its terminal, so nothing was typed behind it. Clear that line, then ${again}, or type this there yourself: ${line}`,
      mixed: "ah's line to start it stands in its terminal, but not entered: ah didn't see it there alone, as it typed it. Look at that line, then press Enter there if it's right, or clear it.",
    }[why],
  });
  await readyForLine(target, line);
  // A theme that works out its git state beside the shell draws its prompt again at any moment: then the look was in vain, not wrong.
  let at = await look(target);
  for (let i = 0; typeof at !== 'string'; i++) {
    if (await whileAt(target, at.place, ['if-shell', '-F', '-t', target, '#{pane_in_mode}', `send-keys -t ${q(target)} -X cancel`], ['send-keys', '-t', target, '-l', '--', line], ['set-option', '-w', '-t', target, OURS, line])) break;
    at = i < 3 ? await look(target) : 'unclear';
  }
  if (typeof at === 'string') return held(at);
  const until = Date.now() + 5000;
  for (let place; Date.now() < until && (place = await shownBehind(target, at.prompt, line, until)); ) if (await whileAt(target, place, ['send-keys', '-t', target, 'Enter'], ...then)) return null;
  return held('mixed');
}

/** Keeps what stands before ah's line, just typed into a window it opened, as that window's prompt: once the shell took it. */
export async function keepPrompt(target: string, line: string): Promise<void> {
  await tmux('set-option', '-w', '-t', target, OURS, line);
  let prompt: string | undefined;
  for (const wait of [100, 200, 400, 800, 1600, 3000, 5000, 5000]) {
    await new Promise((r) => setTimeout(r, wait).unref());
    const [command, width, ...rows] = (await tmux('display-message', '-p', '-t', target, '#{pane_current_command}\n#{pane_width}', ';', 'capture-pane', '-p', '-J', '-t', target, '-S', '-')).split('\n');
    prompt = promptBefore(rows, line, Number(width)) ?? prompt;
    // Something else in front: its shell has read the line, and shown it where it stays.
    if (prompt && !shellPromptCommand(command)) break;
  }
  if (prompt) await tmux('set-option', '-w', '-t', target, PROMPT, prompt);
}
