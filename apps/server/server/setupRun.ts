// The command of a project's setup, run in a new checkout before its agent starts (docs/spec/18-checkouts.md):
// in the session's own window, so its output is there to see, Ctrl-C stops it and what it asks can be answered. It's
// typed there quoted, for a shell of its own to read to the byte as it was agreed to (typedLine). In front of it, on the
// same line, that it takes the note away by which it's still to come (copied.ts): entered twice, or left standing and
// entered later, it runs once or not at all. Behind it, that the window's shell notes how it ended. When that's back at
// its prompt the agent's line goes in, however it did. What that takes is kept with the window (tmux.ts, AfterSetup):
// the setup goes on while ah is stopped, and the next one takes it up from there.
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { endedLine, setupTyped, typedLine } from './checkouts/setupModel.ts';
import { setupBack, setupBegan, setupGiven, setupLine } from './copied.ts';
import { DomainError } from './errors.ts';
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
/** Typed this often and never begun, something there takes whatever is typed: the agent starts, and the next start in this checkout has the setup. */
const TYPES = 3;

type Window = { id: string; uid: string };
type Runtime = {
  withInput<T>(uid: string, fn: () => Promise<T>): Promise<T>;
  /** The command of that session's setup. */
  command(uid: string): string | null;
  /** Whether `line` is what a person has agreed to for the checkout at `root`, right now. */
  agreed(root: string, line: string): Promise<boolean>;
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

const isThere = (file: string) => lstat(file).then(() => true, () => false);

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
  async begin(w: Window, line: string): Promise<void> {
    const until = Date.now() + READY_MS;
    let at = await look(w.id, line);
    while (at && !at.free && Date.now() < until) {
      await pause(100);
      at = await look(w.id, line);
    }
    if (at) this.from.set(w.id, at.at);
    const then = await t.afterSetupOf(w.id);
    if (!then) throw new Error('the window of this setup is gone');
    // One left by an earlier setup of this checkout would answer for this one.
    if (then.file) await rm(then.file, { force: true });
    // Its shell may have taken a while.
    if (!(await this.rt.agreed(then.root, line))) throw new DomainError(409, 'This project’s setup was changed as the session started. Start it again.');
    if (!(await this.type(w, then, at?.shell ?? '', line))) throw new Error('this checkout has had its setup');
    this.watch(w);
  }

  /** False: there's no note that the setup is still to come, and nothing is typed. */
  private async type(w: Window, then: t.AfterSetup, shell: string, line: string): Promise<boolean> {
    if (then.note && !(await setupLine(then.root, then.note))) return false;
    const script = then.file ? `${then.file}-line` : typedLine(shell, line) ? '' : join(await mkdtemp(join(tmpdir(), 'ah-setup-')), 'line');
    const { typed, text } = setupTyped(shell, line, then, script);
    if (text) await writeFile(script, text, { mode: 0o600 });
    await t.sendSetupLine(w.id, typed);
    return true;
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
    // One the last ah left running, too.
    if (then.note) await setupGiven(then.root);
    try {
      await this.followed(w, then, from);
    } finally {
      // Its window gone before it ran, or whatever stood there took it: it's still to come. While ah stops, it may be just about to run.
      if (then.note && !this.stopped) await setupBack(then.root).catch((err) => console.error(`the setup of ${then.root}:`, err));
    }
  }

  private async followed(w: Window, then: t.AfterSetup, from?: string): Promise<void> {
    const begun = Date.now();
    let [calm, asks, asked, types, typed] = [0, 0, 0, 1, begun];
    while (!this.stopped) {
      await pause(LOOK_MS);
      const now = await look(w.id, then.line);
      if (!now) return void this.from.delete(w.id);
      // Its Enter not taken yet, the prompt it was typed at still looks free.
      const taken = now.at !== from || Date.now() - begun > READY_MS;
      calm = now.free && taken ? calm + 1 : 0;
      if (calm < 2) continue;
      // At its prompt, and its line hasn't run: something else took that (a question of the shell's own start).
      const waits = !!then.note && (await isThere(then.note));
      const line = waits && types < TYPES ? this.rt.command(w.uid) : null;
      if (line !== null && (await this.rt.agreed(then.root, line))) {
        if (Date.now() - typed < AGAIN_MS) continue;
        types++;
        typed = Date.now();
        await this.rt.withInput(w.uid, () => this.type(w, then, now.shell, line));
        calm = 0;
        continue;
      }
      // Stopped with Ctrl-C a shell leaves the rest of its line: then it's asked how that ended. Only for one that ran, as
      // it answers for whatever was last there.
      const ran = !then.note || (!waits && (await setupBegan(then.root)));
      const exit = ran ? await saidIn(then.file) : null;
      const ask = endedLine(now.shell, then.file, then.cwd);
      if (ran && exit === null && asks < (ask.says ? ASKS : 1)) {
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
      if (then.file) await rm(then.file, { force: true }).catch(() => {});
      return void this.from.delete(w.id);
    }
  }
}
