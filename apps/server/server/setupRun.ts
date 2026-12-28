// The command of a project's setup, run in a new checkout before its agent starts (docs/spec/18-checkouts.md):
// in the session's own window, so its output is there to see, Ctrl-C stops it and what it asks can be answered. It's
// typed there quoted, for a shell of its own to read to the byte as it was agreed to (typedLine), and behind it, on the
// same line, that the window's shell notes how it ended. When that's back at its prompt the agent's line goes in,
// however it did. What that takes is kept with the window (tmux.ts, AfterSetup): the
// setup goes on while ah is stopped, and the next one takes it up from there.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { endedLine, typedLine } from './checkouts/setupModel.ts';
import { setupHad } from './copied.ts';
import { quoteArg } from './launch.ts';
import { procTree } from './procs.ts';
import { atShellPrompt, shellPromptCommand } from './sessions.ts';
import { takesCommand } from './terminalCommands.ts';
import * as t from './tmux.ts';

const LOOK_MS = 400;
/** How long a shell that starts is waited for, before its first line is typed all the same. */
const READY_MS = 10_000;
/** No answer this long after asking: something else took the words (a question at the end of the setup). */
const AGAIN_MS = 5000;
/** Asked this often for nothing, its shell can't say (no room on the disk): the agent starts, and how the setup ended isn't known. */
const ASKS = 4;

type Window = { id: string; uid: string };
type Runtime = {
  withInput<T>(uid: string, fn: () => Promise<T>): Promise<T>;
  /** Starts its agent, the setup over: `exit` is how, null when that can't be told. */
  over(w: Window, then: t.AfterSetup, exit: number | null): Promise<void>;
};

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const shellOf = (command: string): string => basename(command).replace(/^-/, '');

/** The shell of a window, `free` when it's at its prompt and would take `line` as a command; and where its cursor is, from the top of its history. Null: the window is gone. */
async function look(id: string, line: string): Promise<{ shell: string; free: boolean; at: string } | null> {
  let said: string;
  try {
    said = await t.tmux('display-message', '-p', '-t', id, '#{window_id}\t#{pane_current_command}\t#{pane_pid}\t#{history_size}\t#{cursor_y}');
  } catch {
    // tmux too busy to say, or the window went.
    return (await t.windowExists(id)) ? { shell: '', free: false, at: '' } : null;
  }
  const [window, command, pid, history, y] = said.trim().split('\t');
  if (window !== id) return null;
  const at = `${history}:${y}`;
  const shell = shellOf(command ?? '');
  const free = shellPromptCommand(command ?? '') && atShellPrompt(command ?? '', await procTree(), Number(pid), true) && (await takesCommand(id, shell, line).catch(() => false));
  return { shell, free, at };
}

/** For a shell whose quotes ah doesn't know: `sh` takes the line from a file, and says it before it runs it. */
async function fromFile(line: string, beside: string | null): Promise<string> {
  const file = `${beside ?? join(await mkdtemp(join(tmpdir(), 'ah-setup-')), 'setup')}-line`;
  await writeFile(file, `${line}\n`, { mode: 0o600 });
  return ` sh -v ${quoteArg(file)}`;
}

/** What the shell said of its last command; null while it hasn't, or not all of it. */
async function saidIn(file: string | null): Promise<number | null> {
  const text = file ? await readFile(file, 'utf8').catch(() => '') : '';
  return /^\d+\s*\n$/.test(text) ? Number(text) : null;
}

export class SetupRuns {
  private readonly rt: Runtime;
  private readonly watched = new Set<string>();
  /** Where the cursor stood as each one's line was typed, by window. */
  private readonly from = new Map<string, string>();
  private stopped = false;

  constructor(rt: Runtime) {
    this.rt = rt;
  }

  /** Types the setup's line in a window opened for it, its shell ready, and sees to the rest. */
  async begin(w: Window, line: string, { file, cwd }: Pick<t.AfterSetup, 'file' | 'cwd'>): Promise<void> {
    // One left by an earlier setup of this checkout would answer for this one.
    if (file) await rm(file, { force: true });
    const until = Date.now() + READY_MS;
    let at = await look(w.id, line);
    while (at && !at.free && Date.now() < until) {
      await pause(100);
      at = await look(w.id, line);
    }
    if (at) this.from.set(w.id, at.at);
    const shell = at?.shell ?? '';
    const then = await t.afterSetupOf(w.id);
    if (!then) throw new Error('the window of this setup is gone');
    // How it ended is noted on the same line, so nothing else that's run there is taken for it. Stopped with Ctrl-C
    // a shell leaves the rest of its line: then it's asked. This checkout has had its setup from just before the Enter:
    // cut off in between, it never ran and says so (`unknown`). The other way round it could run twice.
    await t.sendSetupLine(w.id, `${typedLine(shell, line) ?? (await fromFile(line, file))};${endedLine(shell, file, cwd).line}`, () => setupHad(then.root));
    this.watch(w);
  }

  /** Sees a setup through to its end: called for each window that has one, at every pass. */
  watch(w: Window): void {
    if (this.watched.has(w.id) || this.stopped) return;
    this.watched.add(w.id);
    this.toItsEnd({ id: w.id, uid: w.uid }, this.from.get(w.id))
      .catch((err) => console.error(`setup in ${w.id}:`, err))
      .finally(() => this.watched.delete(w.id));
  }

  /** ah is stopping: the setups run on, and the next ah takes them up. */
  stop(): void {
    this.stopped = true;
  }

  private async toItsEnd(w: Window, from?: string): Promise<void> {
    const then = await t.afterSetupOf(w.id);
    if (!then) return;
    const begun = Date.now();
    let [calm, asks, asked] = [0, 0, 0];
    while (!this.stopped) {
      await pause(LOOK_MS);
      const now = await look(w.id, then.line);
      if (!now) return void this.from.delete(w.id);
      // Its Enter not taken yet, the prompt it was typed at still looks free.
      const taken = now.at !== from || Date.now() - begun > READY_MS;
      calm = now.free && taken ? calm + 1 : 0;
      if (calm < 2) continue;
      const exit = await saidIn(then.file);
      const ask = endedLine(now.shell, then.file, then.cwd);
      if (exit === null && asks < (ask.says ? ASKS : 1)) {
        if (Date.now() - asked < AGAIN_MS) continue;
        asks++;
        asked = Date.now();
        await this.rt.withInput(w.uid, async () => {
          // Twice for nothing: something there takes whatever is typed.
          if (asks > 2) await t.sendKeys(w.id, 'C-c');
          await t.sendShellLine(w.id, ask.line);
        });
        calm = 0;
        continue;
      }
      if (this.stopped) return;
      await this.rt.withInput(w.uid, () => this.rt.over(w, then, exit));
      return void this.from.delete(w.id);
    }
  }
}
