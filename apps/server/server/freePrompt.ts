// Resume in the window an agent left its shell in. The Enter that starts it again would run whatever stands half typed there,
// and no row says for certain that nothing does: a shell may ask for the rest of a command with its very prompt, and what was
// entered may stand behind the agent's last word. So ah never enters anything in that shell. Where the window looks free, its
// shell is replaced by a fresh one in the same window, and ah's line goes into that. A wrong "free" then costs a line somebody
// had half typed, and never runs one. "Looks free" is told by all that stands below the last line ah typed there itself: the
// prompt stands there once, at the cursor. Whatever else is there, or can't be read, is not free, and the session goes on in a
// new window, the old one left as it stands.
import { basename } from 'node:path';
import { cellsIn } from './permission.ts';
import { descendants, procTree, withArgv, type Proc } from './procs.ts';
import { shellPromptCommand } from './sessions.ts';
import { editsLine, OURS, PROMPT, RENEWING, renewCutShort, tmux, tmuxPrivately } from './tmux.ts';

export type NotFree = {
  /** `program`: something else is in front. `unclear`: more than the prompt stands there, something still runs under its shell, or ah can't tell. `mixed`: ah's line stands in its fresh shell, not entered, as it wasn't seen alone behind the prompt. */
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

/** Whether the cursor stands right behind this prompt, on its last row if it takes more, not somewhere before what's on the right. */
function atPrompt({ rows, x, width }: Screen, prompt: string): boolean {
  const row = withoutRight((rows.at(-1) ?? '').trimEnd(), width);
  return steady(row) === steady(prompt) && (((x - row.length) % width) + width) % width <= 2;
}

/** Rows, with ah's line ending one: where it ends right at the window's edge, tmux joins what comes next to it, the agent's first words. */
const apart = (rows: string[], line: string, width: number): string[] =>
  rows.flatMap((r) => {
    let [cells, upTo] = [0, ''];
    for (const c of r) {
      const next = cellsIn(c);
      // An edge: a wide letter that no longer fits goes to the next row whole.
      if (next && upTo && (cells === width || cells + next > width)) {
        if (text(upTo).endsWith(text(line))) return [upTo, r.slice(upTo.length)];
        cells = 0;
      }
      [cells, upTo] = [cells + next, upTo + c];
    }
    return [r];
  });

/** Whether a shell with this prompt has it at the cursor, free. `ours`: the last line ah typed there, whole. */
export function isFree({ rows, x, width }: Screen, prompt: string | undefined, ours: string | undefined): boolean {
  if (!prompt || !steady(prompt) || !ours || !atPrompt({ rows, x, width }, prompt)) return false;
  // Not taken `apart`: behind a line that ends at the edge, words of somebody's who fetched it back look as the agent's first do.
  const all = rows.map((r) => withoutRight(r.trimEnd(), width));
  const at = all.length - 1;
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
  const all = apart(rows, line, width).map((r) => withoutRight(r.trimEnd(), width));
  const bare = (t: string) => t.replace(/\s/g, '');
  const whole = bare(line);
  for (let end = all.length - 1; end >= 0; end--) {
    // Behind a blank on the prompt's row, and the rest of a long one on the rows below.
    let rest = '';
    for (let i = end; i >= 0 && bare(rest).length < whole.length; rest = all[i--] + rest) {
      for (const { index } of all[i].matchAll(/\s(?=\S)/g)) {
        const before = all[i].slice(0, index).trimEnd();
        // Never one with ah's own line in it (a single word can be the folder's name): that one is no shell's prompt.
        if (bare(all[i].slice(index) + rest) === whole && before.trim() && !(/[\s/]/.test(line) && bare(before).includes(whole))) return before;
      }
    }
  }
}

const F = ['pane_pid', 'pane_current_command', 'alternate_on', 'window_panes', 'pane_width', 'cursor_x', 'cursor_y', PROMPT, OURS, 'pane_start_command', 'default-command'];
/** The place a look was taken at: tmux goes on only while it's the same. */
const PLACE = '#{pane_pid}.#{cursor_x}.#{cursor_y}.#{history_size}.#{alternate_on}.#{pane_current_command}';

/**
 * Whether the shell in front reads what's typed: it, or one started in it (`nix develop`, a plain `bash`), and not one that
 * runs a script, which tmux names "bash" as well. `reads`: a line editor reads the terminal: then what else is in its group is
 * a job its start file left there. Without a process table its line editor alone tells.
 */
function shellInFront(all: Proc[], reads: boolean): boolean {
  if (!all.length || all.every((p) => p.fg === undefined)) return true;
  const front = all.filter((p) => p.fg);
  const isShell = (p: Proc) => shellPromptCommand(basename(p.argv[0] ?? '')) && !runsScript(p.argv.slice(1));
  return front.length > 0 && (reads ? front.some(isShell) : front.every(isShell));
}
const runsScript = (args: string[]) => args.some((a, i) => /^-\w*c\w*$/.test(a) || (!/^[-+]/.test(a) && !/^--(rcfile|init-file)$|^[-+][oO]$/.test(args[i - 1] ?? '')));


type Look = { place: string; pid: string; prompt: string };

async function look(target: string): Promise<Look | 'program' | 'unclear'> {
  const out = await tmux('display-message', '-p', '-t', target, `${PLACE}\n${F.map((f) => `#{${f}}`).join('\n')}`, ';', 'capture-pane', '-p', '-t', target);
  const [place, pid, command, alternate, panes, w, cx, cy, kept, ours, started, usual, ...rest] = out.split('\n');
  const [x, y, width] = [Number(cx), Number(cy), Number(w)];
  if (alternate === '1' || !shellPromptCommand(command)) return 'program';
  const under = descendants(await withArgv(await procTree(), [Number(pid)]), Number(pid), true);
  const reads = await editsLine(target);
  if (!shellInFront(under, reads === true)) return 'program';
  if (reads === false && !PLAIN_SHELL.test(command)) return 'program';
  // Another pane may be the one in front, a window opened for a command would run that again, and what runs under the shell would lose it.
  const bare = (command: string) => command.replace(/[\\'"]/g, '');
  if (panes !== '1' || (started && bare(started) !== bare(usual)) || under.length !== 1) return 'unclear';
  // The cursor's row is the last with anything on it.
  if (!rest[y]?.trim() || rest.slice(y + 1).some((r) => r.trim())) return 'unclear';
  const rows = (await tmux('capture-pane', '-p', '-J', '-t', target, '-S', '-', '-E', cy)).replace(/\n$/, '').split('\n');
  // ah's own line, left there without its Enter, is nobody's words.
  const free = isFree({ rows, x, width }, kept, ours) || (!!kept && !!ours && lineEndingAt(rows, rows.length - 1, kept, ours) !== null);
  return free ? { place, pid, prompt: kept } : 'unclear';
}

/** Why a window's shell can't be replaced; null where it can. */
export async function notFree(target: string, line: string): Promise<NotFree | null> {
  const at = await look(target);
  return typeof at === 'string' ? { why: at, text: words(at, line) } : null;
}

/** Quoted for a command tmux reads itself. */
const q = (s: string) => `'${s.replaceAll("'", `'\\''`).replaceAll('\n', `'"\\n"'`)}'`;
/** Commands, in one step of tmux's, only while the cursor is where a look found it. Whether they ran. */
async function whileAt(target: string, place: string, commands: string[][], run = tmux): Promise<boolean> {
  const same = `#{==:${PLACE},${place.replace(/[#,}]/g, '#$&')}}`;
  const all = [...commands, ['display-message', '-p', 'done']].map((c) => c.map(q).join(' ')).join(' ; ');
  return (await run('if-shell', '-F', '-t', target, same, all, 'display-message -p moved')).trim() === 'done';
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

const words = (why: NotFree['why'], line: string) =>
  ({
    program: `Something else is running in its terminal, so nothing was typed into it. End that first, then press Resume, or type this there yourself: ${line}`,
    unclear: `Something may be half typed in its terminal, or still run there, so nothing was typed behind it. Clear that line, then press Resume, or type this there yourself: ${line}`,
    mixed: "ah's line to start it stands in its terminal, but not entered: ah didn't see it there alone, as it typed it. Look at that line, then press Enter there if it's right, or clear it.",
  })[why];

/**
 * Replaces the shell of a window that looks free by a fresh one, in the same pane: with this environment and these options, as
 * a window just opened has them, in one step with the look. What stood on the screen goes up into its history, moved by tmux
 * itself: written into the terminal it would wait for as long as somebody holds that with Ctrl+S. The old shell is killed, not
 * hung up: one that heals from a hangup would run what it still holds, or its last words. From the look on no key gets into the
 * window, till ah's line is entered (`typeAlone`, which has to follow): behind somebody's `touch x &&` that Enter would run it.
 * Answers its prompt; or why not, with nothing done.
 */
export async function freshShell(target: string, line: string, { cwd, env, options }: { cwd: string; env: Record<string, string>; options: Record<string, string> }): Promise<{ prompt: string } | NotFree> {
  // Kept on till ah's line is entered: its shell is dead for a moment, and the fresh one may end by itself. The window, with all
  // that stands in it, would go with either.
  const [scrolls, stays = ''] = (await tmux('display-message', '-p', '-t', target, '#{scroll-on-clear}', ';', 'show-options', '-w', '-q', '-v', '-t', target, 'remain-on-exit')).trim().split('\n');
  for (let i = 0; i < 3; i++) {
    const at = await look(target);
    if (typeof at === 'string') return { why: at, text: words(at, line) };
    const set = (name: string, value?: string) => ['set-option', '-w', ...(value ? [] : ['-q', '-u']), '-t', target, name, ...(value ? [value] : [])];
    const scroll = (on: string) => (scrolls === '0' ? [['set-option', '-p', '-t', target, 'scroll-on-clear', on]] : []);
    const step = [
      ['select-pane', '-d', '-t', target],
      set(RENEWING, `was:${stays}`),
      set('remain-on-exit', 'on'),
      ...scroll('on'),
      ['send-keys', '-R', '-t', target],
      ...scroll('off'),
      ['run-shell', `kill -9 ${at.pid}`],
      ['respawn-pane', '-k', '-t', target, '-c', cwd, ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`])],
      set(OURS),
      ...Object.entries(options).map(([k, v]) => set(k, v)),
    ];
    // With values in them, never on a command line.
    if (await whileAt(target, at.place, step, tmuxPrivately).catch(async (err) => { await renewCutShort(target); throw err; })) return { prompt: at.prompt };
  }
  return { why: 'unclear', text: words('unclear', line) };
}

/** How long a fresh shell may take to its prompt; and how long another than the one that was kept stands there till it's taken for it. */
const PROMPT_MS = 15_000;
const OTHER_MS = 3000;
/**
 * Types ah's line into a fresh shell, behind its prompt, and enters it once it's seen standing there alone. Keys get in again
 * with that Enter, or with the answer why not. Null: it's entered. `still` is asked once the shell is ready: when it throws, nothing is typed.
 */
export async function typeAlone(target: string, line: string, kept: string, still?: () => Promise<void>): Promise<NotFree | null> {
  try {
    // In the one step ah's own keys go in, no other does.
    const keys = (...args: string[]) => [['select-pane', '-e', '-t', target], ['send-keys', '-t', target, ...args], ['select-pane', '-d', '-t', target]];
    let prompt = kept;
    let [seen, since] = ['', Date.now()];
    for (const until = Date.now() + PROMPT_MS; ; await new Promise((r) => setTimeout(r, 50))) {
      const [place, w, cx, y, command, dead] = (await tmux('display-message', '-p', '-t', target, `${PLACE}\n#{pane_width}\n#{cursor_x}\n#{cursor_y}\n#{pane_current_command}\n#{pane_dead}`)).split('\n');
      if (dead === '1') return { why: 'unclear', text: words('unclear', line) };
      const rows = (await tmux('capture-pane', '-p', '-J', '-t', target, '-S', '-', '-E', y)).replace(/\n$/, '').split('\n');
      const row = (rows.at(-1) ?? '').trimEnd();
      const reads = PLAIN_SHELL.test(command) || (await editsLine(target)) !== false;
      if (row !== seen || !row || !reads) [seen, since] = [row, Date.now()];
      // The branch in it is another by now, say: nobody's words can stand in this shell.
      if (Date.now() - since > OTHER_MS) prompt = withoutRight(row, Number(w));
      const there = reads && atPrompt({ rows, x: Number(cx), width: Number(w) }, prompt);
      if (there) await still?.();
      if (there && (await whileAt(target, place, [['if-shell', '-F', '-t', target, '#{pane_in_mode}', `send-keys -t ${q(target)} -X cancel`], ...keys('-l', '--', line), ['set-option', '-w', '-t', target, OURS, line], ['set-option', '-w', '-t', target, PROMPT, prompt]]))) break;
      if (Date.now() >= until) return { why: 'unclear', text: words('unclear', line) };
    }
    const until = Date.now() + 5000;
    for (let place; Date.now() < until && (place = await shownBehind(target, prompt, line, until)); ) if (await whileAt(target, place, keys('Enter'))) return null;
    return { why: 'mixed', text: words('mixed', line) };
  } finally {
    await renewCutShort(target);
  }
}

/** Keeps what stands at the cursor of a terminal just opened as its prompt, its shell being at it and nobody in front of it. */
export async function keepShownPrompt(target: string): Promise<void> {
  const [y, width] = (await tmux('display-message', '-p', '-t', target, '#{cursor_y} #{pane_width}')).trim().split(' ');
  const rows = (await tmux('capture-pane', '-p', '-J', '-t', target, '-S', '-', '-E', y)).replace(/\n$/, '').split('\n');
  const prompt = withoutRight(rows.at(-1)!.trimEnd(), Number(width));
  if (prompt.trim()) await tmux('set-option', '-w', '-t', target, PROMPT, prompt);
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
