// A companion shell's commands, as they were run: the line each one was typed on, kept
// when its Return reaches the shell at its prompt (from any viewer, or a snippet ah ran),
// so the last command and what it printed can be read back out of tmux's scrollback and
// handed to the chat. tmux keeps the text; this only remembers where commands began, on
// disk too: the shell outlives ah, and a command that restarts ah (a deploy) is still the
// last one once it's back.
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { cellsIn } from './permission.ts';
import { shellPromptCommand } from './sessions.ts';
import { editsLine, tmux, UNREAD_LINE } from './tmux.ts';

/**
 * The line a command was typed on, prompt and all, as tmux joins it (`-J`), and how many lines it
 * took. `prompt`: what stood before it, when ah typed the command itself and so can tell. `under`: the row over it filled the
 * window, this many cells: it may begin there, its shell having broken it (`wholeFrom`). `edge`: it ended right at the
 * window's edge, so wide then, where such a shell leaves an empty row behind it.
 */
type Mark = { line: string; lines: number; prompt?: string; under?: number; edge?: number };

const KEPT = 20;
const SCROLLBACK = 5000;
const MAX_LINES = 400;
const MAX_CHARS = 60_000;

/** Where the marks are kept between runs (beside hidden.json). */
const marksFile = () => join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'terminal-commands.json');

/** windowId → its commands' lines, newest last; read from disk the first time it's asked. */
let loaded: Map<string, Mark[]> | null = null;
function marks(): Map<string, Mark[]> {
  if (loaded) return loaded;
  loaded = new Map();
  try {
    const file = marksFile();
    if (existsSync(file)) {
      for (const [id, kept] of Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, Mark[]>)) {
        if (Array.isArray(kept)) loaded.set(id, kept.filter((m) => typeof m?.line === 'string').map((m) => ({ line: m.line, lines: Math.max(1, Number(m.lines) || 1), ...(typeof m.prompt === 'string' && m.prompt ? { prompt: m.prompt } : {}), ...(Number(m.under) > 0 ? { under: Number(m.under) } : {}), ...(Number(m.edge) > 0 ? { edge: Number(m.edge) } : {}) })));
      }
    }
  } catch {
    // Unreadable: start over; the prompt's own line still finds the last command.
  }
  return loaded;
}

/** One write at a time, the newest marks last; a failed write only costs memory across a restart. */
let saving: Promise<void> = Promise.resolve();
function save(): void {
  const body = JSON.stringify(Object.fromEntries(marks()));
  saving = saving.then(async () => {
    try {
      await mkdir(dirname(marksFile()), { recursive: true });
      await writeFile(marksFile(), body);
    } catch {}
  });
}

export type LastCommand = {
  /** What was typed, less the prompt when it can be told apart. */
  command: string;
  /** The line it was typed on, as the terminal shows it (the prompt included). */
  line: string;
  /** What it printed, up to the next prompt or, while it runs, so far. */
  output: string;
  /** Still running: the output is what it printed so far. */
  running: boolean;
  /** Longer than was kept: these are its last lines. */
  truncated: boolean;
};

/** Where the window's cursor is, and whether a shell has its prompt there (not a program, copy mode or a full-screen app). */
async function cursor(windowId: string): Promise<{ y: number; width: number; atPrompt: boolean; path: string }> {
  const [y, width, alternate, mode, command, path] = (await tmux('display-message', '-p', '-t', windowId, '#{cursor_y}\t#{pane_width}\t#{alternate_on}\t#{pane_in_mode}\t#{pane_current_command}\t#{pane_current_path}')).trim().split('\t');
  return { y: Number(y) || 0, width: Number(width) || 0, atPrompt: alternate !== '1' && mode !== '1' && shellPromptCommand(command ?? ''), path: path ?? '' };
}

/**
 * Where a command's line ended in the row's last column: tmux marked that row wrapped, so
 * its joined line goes on with the command's first line of output. Newest first, as
 * `lastIndexOf`; -1 when the line doesn't fill whole rows.
 */
function gluedAt(lines: string[], line: string, from: number, width: number): number {
  if (width <= 0 || [...line].length % width !== 0) return -1;
  for (let i = from; i >= 0; i--) if (lines[i].length > line.length && lines[i].startsWith(line)) return i;
  return -1;
}

/**
 * Where words nothing else says stand last: their first line, their last, and where in that they end. On more than one where a
 * shell breaks a line itself (zsh, wherever it's longer than the window is wide): tmux joins only what it broke. The blanks at a
 * line's end are gone by then, so none counts.
 */
function lastPlaceOf(lines: string[], words: string): { first: number; last: number; to: number } | null {
  let all = '';
  const from = lines.map((l) => ((all += l.replace(/\s/g, '')), all.length));
  const wanted = words.replace(/\s/g, '');
  const at = wanted ? all.lastIndexOf(wanted) : -1;
  if (at < 0) return null;
  const end = at + wanted.length;
  const last = from.findIndex((n) => n >= end);
  let [left, to] = [end - (from[last - 1] ?? 0), 0];
  for (; left; to++) if (/\S/.test(lines[last][to])) left--;
  return { first: from.findIndex((n) => n > at), last, to };
}

/** The window's lines as tmux joins them, from `from` (negative: in its history) to the cursor's. */
async function linesTo(windowId: string, from: number, y: number): Promise<string[]> {
  return (await rowsTo(windowId, from, y)).map((l) => l.trimEnd());
}
/** The same with the blanks at their ends: a shell that breaks a command at one leaves it there. */
async function rowsTo(windowId: string, from: number, y: number): Promise<string[]> {
  return (await tmux('capture-pane', '-p', '-J', '-t', windowId, '-S', String(from), '-E', String(y))).replace(/\n$/, '').split('\n');
}

/** Whether this row fills a window so wide, `next` coming under it: a letter two cells wide that didn't fit is there, one cell left free. */
const fills = (row: string | undefined, next: string, width: number): boolean => {
  const free = width - cellsIn(row ?? '');
  return !!row && (free === 0 || (free === 1 && cellsIn([...next][0] ?? '') === 2));
};

/**
 * Where a command begins that its shell broke itself, the last of it on row `at`: up over rows that fill the window to the one
 * a prompt begins. What a command printed can fill it too, and so can the upper row of a prompt: null without a prompt to be seen.
 */
function wholeFrom(rows: string[], at: number, width: number, begins: (row: string) => boolean): number | null {
  for (let i = at; i >= 0; i--) {
    if (begins(rows[i])) return i;
    if (!fills(rows[i - 1], rows[i], width)) break;
  }
  return null;
}

/**
 * Notes the command about to run: called just before a Return reaches a companion shell.
 * At its prompt the cursor's line is the command as typed; anywhere else (a program
 * reading input, vim, a REPL) the Return isn't a shell command and nothing is kept.
 * `typed`: the command, when ah typed it (a snippet's, of one line or more, the cursor on its last).
 */
export async function markCommand(windowId: string, typed?: string): Promise<void> {
  try {
    const at = await cursor(windowId);
    if (!at.atPrompt) return;
    const rows = await rowsTo(windowId, at.y - 30, at.y);
    const edge = !rows.at(-1)?.trim() && fills(rows.at(-2), '', at.width);
    if (edge) rows.pop();
    const line = rows.at(-1)?.trimEnd() ?? '';
    if (!line.trim()) return;
    const kept = marks().get(windowId) ?? [];
    const words = typed?.trimEnd();
    let lines = words ? words.split('\n').length : 1;
    let first = line;
    if (words && lines === 1 && !line.endsWith(words)) {
      const place = lastPlaceOf(rows, words);
      if (place?.last === rows.length - 1) [first, lines] = [rows.slice(place.first).join('').trimEnd(), rows.length - place.first];
    }
    const prompt = words && first.endsWith(words) ? first.slice(0, -words.length).trimEnd() : '';
    const under = !words?.includes('\n') && fills(rows.at(-2), line, at.width);
    kept.push({ line, lines, ...(prompt ? { prompt } : {}), ...(under ? { under: at.width } : {}), ...(edge ? { edge: at.width } : {}) });
    marks().set(windowId, kept.slice(-KEPT));
    save();
  } catch {
    // A window that went away, or tmux busy: this command just isn't remembered.
  }
}

/**
 * Whether a shell that just started shows its prompt: something at the cursor, where a shell
 * is in the foreground, and the same a moment later. Not busy isn't that: a shell still reading
 * its profile has nothing else running, and what's typed meanwhile is shown before its prompt.
 */
export async function promptShown(windowId: string): Promise<boolean> {
  const look = async () => {
    const at = await cursor(windowId);
    const x = Number((await tmux('display-message', '-p', '-t', windowId, '#{cursor_x}')).trim()) || 0;
    const line = (await linesTo(windowId, at.y, at.y)).pop() ?? '';
    return at.atPrompt && x > 0 && line.trim() ? `${at.y}:${x}:${line}` : null;
  };
  const first = await look();
  if (!first) return false;
  await new Promise((r) => setTimeout(r, 100));
  return (await look()) === first;
}

/** Shells that may have no line editor at their prompt: the terminal keeps their line, and cuts a long one. */
const PLAIN_SHELL = /^-?(sh|dash|ksh|mksh)$/;
/** A line that asks for a yes or a no, which no prompt ends in. */
const ASKS = /[([]\s*y(es)?\s*\/\s*no?\s*[)\]]\s*[:?]?$/i;

/**
 * Whether the shell in front (`shell`) would take these words as a command, whole. One still starting
 * would find them later, a long line cut to what a terminal keeps unread; a question its profile asks
 * would take them for its answer.
 */
export async function takesCommand(windowId: string, shell: string, words: string): Promise<boolean> {
  const { y } = await cursor(windowId);
  if (ASKS.test((await linesTo(windowId, y, y)).pop() ?? '')) return false;
  const edits = await editsLine(windowId);
  if (edits) return true;
  if (edits === false && !PLAIN_SHELL.test(shell)) return false;
  return words.split('\n').every((l) => Buffer.byteLength(l) <= UNREAD_LINE) && (await promptShown(windowId));
}

/** The window's visible screen, as tmux joins its lines, less the blank rows under the last. */
export async function screenText(windowId: string): Promise<string> {
  const text = await tmux('capture-pane', '-p', '-J', '-t', windowId);
  return text.split('\n').map((l) => l.trimEnd()).join('\n').replace(/\n+$/, '');
}

export function forgetCommands(windowId: string): void {
  if (marks().delete(windowId)) save();
}

/** The prompt's line read as `first word … final symbol`, as `shellDetail` matches a prompt that changed (a new git state, a clock). */
function samePrompt(line: string, prompt: string): boolean {
  const a = line.trim().split(/\s+/);
  const b = prompt.trim().split(/\s+/);
  return a.length > 0 && a[0] === b[0] && a[a.length - 1] === b[b.length - 1];
}

/**
 * What was typed on a command's line, less the prompt: the current prompt's text, or what
 * follows its final symbol when about as many words come before it (the folder or the git
 * state in it changed since: "ah-native main ❯ cd ~/code/ah" under "ah main ? ❯").
 */
function typedOn(line: string, prompt: string | null): string {
  if (prompt) {
    const p = prompt.trimEnd();
    if (p && line.startsWith(p)) return line.slice(p.length).trim();
    const words = p.split(/\s+/);
    const symbol = words[words.length - 1];
    if (symbol && words.length > 1) {
      const at = line.indexOf(` ${symbol} `);
      const before = at > 0 ? line.slice(0, at).trim().split(/\s+/).length : -1;
      if (before > 0 && Math.abs(before - (words.length - 1)) <= 2) return line.slice(at + symbol.length + 2).trim();
    }
  }
  return line.trim();
}

/**
 * The prompt two command lines share, up to the space after its final symbol ("$ ", "❯ ",
 * "% "): while a command runs there's no fresh prompt to read it from.
 */
export function sharedPrompt(line: string, other: string): string | null {
  let n = 0;
  while (n < line.length && n < other.length && line[n] === other[n]) n++;
  const cut = line.slice(0, n).search(/[^\p{L}\p{N}\s]\s+(?=\S*$)/u);
  if (cut < 0) return null;
  const prompt = line.slice(0, n).slice(0, cut + 1);
  return prompt.trim() ? prompt : null;
}

/**
 * The prompt on the cursor's line, less what's typed there and not run yet, where a command ah
 * typed showed which part is the prompt; else the whole line.
 */
function promptOn(line: string, kept: Mark[]): string {
  return kept.findLast((m) => m.prompt && (line === m.prompt || line.startsWith(`${m.prompt} `)))?.prompt ?? line;
}

/**
 * The newest command run in the window and its output. From the commands ah saw run
 * (newest first, skipping a bare Return at an empty prompt, kept across restarts); without
 * any (typed while ah wasn't watching), at the prompt, the last earlier line that starts
 * with the same prompt. `typedIn`: that command and no other, by words
 * nothing else says; where its line is there no more (scrolled out of the history, or cleared) all there is, as the last part of
 * what it printed.
 */
export async function lastCommand(windowId: string, typedIn?: string): Promise<LastCommand | null> {
  const at = await cursor(windowId);
  const rows = await rowsTo(windowId, -SCROLLBACK, at.y);
  const lines = rows.map((l) => l.trimEnd());
  // At the prompt the cursor's line is the next command's, not output; while a command
  // runs, everything to the cursor is what it has printed.
  const kept = marks().get(windowId) ?? [];
  const here = at.atPrompt ? lines[lines.length - 1] : null;
  const prompt = here === null ? null : promptOn(here, kept);
  let end = at.atPrompt ? lines.length - 1 : lines.length;
  let found: { index: number; lines: number; mark?: Mark } | null = null;
  let before = end;
  // Those a shell broke end in the middle of a command: no prompt is to be told by them.
  const others = kept.filter((m) => !m.under).map((m) => m.line);
  const prompts = [prompt, ...kept.map((m) => m.prompt)].filter((p) => p?.trim()).map((p) => `${p!.trimEnd()} `);
  const begins = (row: string) => prompts.some((p) => row.startsWith(p)) || others.some((l) => l !== row.trimEnd() && sharedPrompt(row, l) !== null);
  if (typedIn) {
    // The last that holds it: typed before its shell was at its prompt, the terminal showed it once before.
    const place = lastPlaceOf(lines.slice(0, end), typedIn);
    if (place && place.to % at.width === 0 && lines[place.last].length > place.to) {
      lines.splice(place.last, 1, lines[place.last].slice(0, place.to), lines[place.last].slice(place.to));
      end++;
    }
    found = place ? { index: place.last, lines: place.last - place.first + 1 } : { index: -1, lines: 1 };
  }
  for (const mark of found ? [] : [...kept].reverse()) {
    const index = Math.max(lines.lastIndexOf(mark.line, before - 1), gluedAt(lines, mark.line, before - 1, at.width));
    if (index < 0) break; // scrolled out of the history, or cleared: older ones are too
    if (lines[index] !== mark.line) {
      // Split the command from the output tmux joined onto its line.
      lines.splice(index, 1, mark.line, lines[index].slice(mark.line.length));
      end++;
    }
    // A Return under something that fills the window, and no command.
    if (mark.edge && wholeFrom(rows, index, mark.edge, begins) === null) continue;
    // Nothing typed and nothing printed: the next line is the next prompt.
    const bare = prompt !== null && before === index + 1 && typedOn(mark.line, prompt) === '';
    if (!bare) {
      found = { index, lines: mark.lines, mark };
      break;
    }
    before = index;
  }
  if (!found && prompt?.trim()) {
    for (let i = end - 1; i >= 0; i--) {
      const line = lines[i];
      if (line !== prompt && (line.startsWith(`${prompt.trimEnd()} `) || (prompt.includes(' ') && samePrompt(line, prompt) && line.length > prompt.length))) {
        if (typedOn(line, prompt)) found = { index: i, lines: 1 };
        break;
      }
    }
  }
  if (!found) return null;
  let first = Math.max(0, found.index - found.lines + 1);
  let typed = found.index < 0 ? [typedIn!] : lines.slice(first, found.index + 1);
  const { mark } = found;
  if (mark?.under) {
    const from = wholeFrom(rows, first, mark.under, begins) ?? first;
    if (from < first || (found.lines > 1 && mark.prompt)) [first, typed] = [from, [[...rows.slice(from, found.index), mark.line].join('')]];
  }
  let out = lines.slice(found.index + (mark?.edge && !lines[found.index + 1] ? 2 : 1), end);
  // A prompt of two lines (a status line naming the folder, then the symbol): its first
  // line is above the next prompt's too, and isn't output. Output that only happens to end
  // as the line above the command did (the same command run twice) names no folder.
  const folder = at.path.split('/').filter(Boolean).pop() ?? '~';
  const status = (line: string) => line.includes(folder) || /(^|\s)~/.test(line);
  if (prompt && out.length && first > 0 && status(lines[first - 1]) && (out[out.length - 1] === lines[first - 1] || samePrompt(out[out.length - 1], lines[first - 1]))) out.pop();
  while (out.length && !out[out.length - 1].trim()) out.pop();
  let truncated = found.index < 0;
  if (out.length > MAX_LINES) {
    out = out.slice(-MAX_LINES);
    truncated = true;
  }
  let output = out.join('\n');
  if (output.length > MAX_CHARS) {
    output = output.slice(-MAX_CHARS);
    truncated = true;
  }
  // The shortest prompt shared with another command's line: two commands that start
  // alike ("git commit …") share more than the prompt, and the prompt is in every one.
  const shared = [...others, ...(here ? [here] : [])].filter((l) => l !== typed[0]).map((l) => sharedPrompt(typed[0], l)).filter((p): p is string => p !== null);
  // The cursor's line may be more than the prompt: something typed there, not run. The same command
  // again would leave this one no name, and another one wouldn't come off it.
  const named = [prompt, shared.sort((a, b) => a.length - b.length)[0]].map((p) => typedOn(typed[0], p ?? null)).find((c) => c && c !== typed[0].trim());
  const command = [named ?? typed[0].trim(), ...typed.slice(1)].join('\n').trim();
  return { command, line: typed.join('\n'), output, running: !at.atPrompt, truncated };
}
