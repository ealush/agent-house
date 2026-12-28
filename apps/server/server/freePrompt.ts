// A line typed into a shell that stands in a window, with its Enter: only at a free prompt. The Enter ends and runs whatever
// stands there, and that can be somebody's half typed `rm -rf build` as well as nothing. A shell doesn't say whether it waits
// for the rest of a command (a trailing backslash, `&&`, an open quote or loop), so its row is compared with the prompt as it
// stood in this window before ah's own line. Never by a key that clears: Ctrl+C ends a script that tmux calls "bash" too, and
// Ctrl+U leaves what was entered on the row before.
import { basename } from 'node:path';
import { descendants, procTree, withArgv } from './procs.ts';
import { shellPromptCommand } from './sessions.ts';
import { editsLine, readyForLine, tmux } from './tmux.ts';

export type NotFree = {
  /** `program`: something else is in front. `half-typed`: more than the prompt stands there. `unsure`: this window's prompt isn't known. */
  why: 'program' | 'half-typed' | 'unsure';
  /** For the person: what's the matter and what to do. */
  text: string;
};

const NOT_FREE: Record<NotFree['why'], string> = {
  program: 'Something else is running in its terminal, so nothing was typed into it. End that first',
  'half-typed': 'Something may be half typed in its terminal, so nothing was typed behind it. Clear that line there',
  unsure: "ah can't tell whether something is half typed in its terminal, so it typed nothing.",
};
const not = (why: NotFree['why']) => ({ why });

/** The window's prompt, as it stood before ah's first line: on the window, so an ah that starts later has it too. */
const PROMPT = '@ah-prompt';
/** Shells that may read their line without an editor of their own: the terminal keeps it, and shows it. */
const PLAIN_SHELL = /^-?(sh|dash|ksh|mksh)$/;
/** What a shell shows as it asks for the rest of a command: "> ", "quote> ", "for while> ". A prompt that looks like that can't be told from it. */
const ASKS_FOR_MORE = /^[a-z ]*>$/;

/** What changes in a prompt while nothing is typed: a clock's digits, a git state's marks that no keyboard types (named: a theme's "◀" is how it asks for more), its branch. */
const steady = (row: string) =>
  row
    .replace(/git:\([^()\s]*\)/g, 'git:()')
    .replace(/\s[✗✘✖✕✔✓●✚✱✹✭⚡…↑↓⇡⇣⇕≡]+(?=\s|$)/gu, '')
    .replace(/\d+/g, '0')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Whether a shell's row is this prompt with nothing behind it. One that changed since is told by its own last sign: the
 * row ends in it, and holds it as often as before, so nothing can stand behind it, not even words that end in the same sign.
 */
export function onlyPrompt(row: string, prompt: string): boolean {
  const [is, was] = [row.trimEnd(), prompt.trimEnd()];
  if (!was.trim() || ASKS_FOR_MORE.test(is.trim())) return false;
  if (is === was || steady(is) === steady(was)) return true;
  const sign = [...was].pop()!;
  if (/[\p{L}\p{N}\s'"`\\|&()[\]{}]/u.test(sign) || !is.endsWith(sign)) return false;
  const often = (s: string) => s.split(sign).length - 1;
  const [a, b] = [steady(is), steady(was)];
  // Shrunk to its sign once its line was entered (a transient prompt): only by a sign no keyboard types.
  if (b === sign && /[^\x00-\x7f]/.test(sign)) return often(is) === 1 && !/^[a-z ]*>/.test(a);
  // ">" also ends what a shell asks for more with: only behind the prompt's own first word (fish's "me@studio ~/app [130]>").
  if (sign === '>' && (b.split(' ').length < 2 || a.split(' ')[0] !== b.split(' ')[0])) return false;
  return a[0] === b[0] && often(is) === often(was) && Math.abs(a.split(' ').length - b.split(' ').length) <= 2;
}

/** What a command goes on behind, and no prompt ends in: `cd app && claude`, typed by hand, says nothing about the prompt. */
const GOES_ON = /[;&|\\({'"`]$/;

/** What stood before `line` where it was first typed at a prompt in `rows`: ah's own, in a window ah opened. What an agent or a person wrote about it comes later. */
export function promptBefore(rows: string[], line: string): string | undefined {
  for (const row of rows)
    for (let at = row.indexOf(line); at >= 0; at = row.indexOf(line, at + 1)) {
      const before = row.slice(0, at);
      if (/\S\s+$/.test(before) && /^(\s|$)/.test(row.slice(at + line.length))) return GOES_ON.test(before.trimEnd()) ? undefined : before.trimEnd();
    }
}

const F = ['pane_tty', 'pane_pid', 'pane_current_command', 'alternate_on', 'pane_in_mode', 'pane_width', 'cursor_x', 'cursor_y', 'history_size', PROMPT];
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

type Look = { place: string } | Pick<NotFree, 'why'>;

/** `known`: how lines began that ah typed in this window (its agent's command), to find the prompt of one opened before it was kept. */
async function look(target: string, known: string[]): Promise<Look> {
  const out = await tmux('display-message', '-p', '-t', target, `${PLACE}\n${F.map((f) => `#{${f}}`).join('\n')}`, ';', 'capture-pane', '-p', '-t', target);
  const [place, , pid, command, alternate, , width, x, y, , kept, ...rest] = out.split('\n');
  const rows = rest.map((r) => r.trimEnd());
  if (alternate === '1' || !shellPromptCommand(command)) return not('program');
  if (!shellInFront(await withArgv(await procTree(), [Number(pid)]), Number(pid))) return not('program');
  if ((await editsLine(target)) === false && !PLAIN_SHELL.test(command)) return not('program');
  // The cursor's row is the last with anything on it, and it isn't the rest of a longer one.
  if (!rows[Number(y)] || rows.slice(Number(y) + 1).some(Boolean)) return not('half-typed');
  const joined = (await tmux('capture-pane', '-p', '-J', '-t', target, '-S', '-', '-E', y)).replace(/\n$/, '').split('\n').map((r) => r.trimEnd());
  const row = joined[joined.length - 1];
  const prompts = [...new Set([kept, ...known.map((line) => promptBefore(joined.slice(0, -1), line))])].filter((p) => !!p?.trim()) as string[];
  const left = withoutRight(row, Number(x), Number(width));
  if (prompts.some((p) => onlyPrompt(left, p))) return { place };
  // None known, or one that looks as the shell does when it asks for more: finishing or clearing the line wouldn't help.
  return not(prompts.every((p) => ASKS_FOR_MORE.test(p.trim())) ? 'unsure' : 'half-typed');
}

/** What zsh, fish and starship show on the right of a prompt stands on its row too: at the window's edge, the cursor still right behind the left part. */
export function withoutRight(row: string, x: number, width: number): string {
  const [, left, right] = /^(.*?\S)( {4,}\S.*)$/.exec(row) ?? [];
  return right && x >= left.length && x <= left.length + 2 && Math.abs(width - row.length) <= 2 ? left : row;
}

/** Quoted for a command tmux reads itself. */
const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * Types a line and its Enter into the window's shell, if its prompt stands there with nothing behind it: null. Otherwise
 * nothing was typed, and why. tmux looks once more in the step it types in, so a key pressed meanwhile holds it too.
 * `known`: how a line ah typed here earlier begins; `then`: tmux commands for that same step; `again`: what to press
 * once the window is free, for the words.
 */
export async function typeAtFreePrompt(target: string, line: string, { known = [], then = [], again = 'try again' }: { known?: string[]; then?: string[][]; again?: string } = {}): Promise<NotFree | null> {
  await readyForLine(target, line);
  const held = (why: NotFree['why']): NotFree => ({ why, text: why === 'unsure' ? NOT_FREE.unsure : `${NOT_FREE[why]}, then ${again}.` });
  const at = await look(target, known);
  if ('why' in at) return held(at.why);
  const type = [
    ['if-shell', '-F', '-t', target, '#{pane_in_mode}', `send-keys -t ${q(target)} -X cancel`],
    ['send-keys', '-t', target, '-l', '--', line],
    ['send-keys', '-t', target, 'Enter'],
    ...then,
    ['display-message', '-p', 'typed'],
  ];
  const same = `#{==:${PLACE},${at.place.replace(/[#,}]/g, '#$&')}}`;
  const out = await tmux('if-shell', '-F', '-t', target, same, type.map((c) => c.map(q).join(' ')).join(' ; '), 'display-message -p held');
  return out.trim() === 'typed' ? null : held('half-typed');
}

/** Keeps what stands before ah's line, just typed into a window it opened, as that window's prompt. The shell may take a moment to show it. */
export async function keepPrompt(target: string, line: string): Promise<void> {
  for (const wait of [100, 200, 400, 800, 1600, 3000, 5000]) {
    await new Promise((r) => setTimeout(r, wait).unref());
    const rows = (await tmux('capture-pane', '-p', '-J', '-t', target, '-S', '-')).split('\n');
    const prompt = promptBefore(rows, line);
    if (prompt) return void (await tmux('set-option', '-w', '-t', target, PROMPT, prompt));
  }
}
