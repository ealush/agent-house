// The command of a project's setup, run in a new checkout before its agent starts (docs/spec/18-checkouts.md):
// in the session's own window, so its output is there to see, Ctrl-C stops it and what it asks can be answered. One line
// is typed for it, as the window opens, before anybody can have typed there: the name of a file (setupModel.ts). All the
// rest goes by files in a folder of that start alone: the command, how it ended, and the line that starts the agent, which
// the window's shell waits for. So ah never presses Enter where something of yours may stand half typed; where the shell
// doesn't go on by itself, the session says what to enter there. What that takes is kept with the window (tmux.ts,
// AfterSetup): the setup goes on while ah is stopped, and the next one takes it up from there.
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { agentLine, nextByHand, setupFiles, type Agreed, type Held } from './checkouts/setupModel.ts';
import { setupBack, setupBegan, setupGiven, setupLine, setupLineNote } from './copied.ts';
import { DomainError } from './errors.ts';
import { keepSetupSaid } from './setupSaid.ts';
import { procTree } from './procs.ts';
import { atShellPrompt, shellPromptCommand } from './sessions.ts';
import { takesCommand } from './terminalCommands.ts';
import * as t from './tmux.ts';

const LOOK_MS = 400;
/** A shell at its prompt this long after its line was typed hasn't read that as its line: it does so right away. */
const TAKEN_MS = 5000;
/** One that isn't at its prompt by then may be asking something as it starts. */
const STARTS_MS = 15_000;
/** Its agent's line was read this long ago, and there's no agent: a shell at its prompt has dropped it. */
const DROPPED_MS = 10_000;

type Window = { id: string; uid: string };
type Runtime = {
  withInput<T>(uid: string, fn: () => Promise<T>): Promise<T>;
  /** Whether that line, with those variables, is what a person has agreed to for the checkout at `root`, right now. */
  agreed(root: string, yes: Agreed): Promise<boolean>;
  /** Its agent's line is about to be there for its shell. */
  starting(w: Window, then: t.AfterSetup): Promise<void>;
  /** Whether its agent runs there by now; null: that's an agent ah can't tell. */
  runs(uid: string): Promise<boolean | null>;
  /** The setup is over: `exit` is how, null when that can't be told. */
  over(w: Window, exit: number | null): Promise<void>;
  /** What the session says a person has to do in its window; null: nothing any more. */
  held(w: Window, held: Held | null): void;
};

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a window has in front: its shell at its prompt, nothing running in it (`free`); a program; or neither, as far as can be told. Null: the window is gone. */
async function inFront(id: string): Promise<'free' | 'program' | 'shell' | null> {
  let said: string;
  try {
    said = await t.tmux('display-message', '-p', '-t', id, '#{window_id}\t#{pane_current_command}\t#{pane_pid}');
  } catch {
    // tmux too busy to say, or the window went.
    return (await t.windowExists(id)) ? 'shell' : null;
  }
  const [window, command = '', pid] = said.trim().split('\t');
  if (window !== id) return null;
  if (!shellPromptCommand(command) || !atShellPrompt(command, await procTree(), Number(pid), true)) return 'program';
  return (await takesCommand(id, basename(command).replace(/^-/, ''), '').catch(() => false)) ? 'free' : 'shell';
}

const isThere = (file: string) => lstat(file).then(() => true, () => false);

/** How the setup ended, as the shell around it wrote that down; null while it hasn't, or not all of it. */
async function endedIn(dir: string): Promise<number | null> {
  const text = await readFile(join(dir, 'ended'), 'utf8').catch(() => '');
  return /^\d+\s*\n$/.test(text) ? Number(text) : null;
}

export class SetupRuns {
  private readonly rt: Runtime;
  /** Where each start has a folder of its own. In ah's state, not where an agent's own sandbox may write. */
  private readonly folder: string;
  private readonly watched = new Set<string>();
  private stopped = false;

  constructor(folder: string, rt: Runtime) {
    this.folder = folder;
    this.rt = rt;
  }

  /** What the last ah left of starts that are over, or never came to their line. Not before tmux says which windows there are. */
  async sweep(): Promise<void> {
    const kept = await t.setupDirs();
    if (!kept) return;
    for (const name of await readdir(this.folder).catch(() => [])) if (!kept.has(join(this.folder, name))) await rm(join(this.folder, name), { recursive: true, force: true });
  }

  /** Puts what a setup needs there, before its window is opened: all that can go wrong goes wrong here. */
  async prepare(uid: string, line: string, { root, cwd, agent }: { root: string; cwd: string; agent: string }): Promise<t.AfterSetup> {
    // Another start's line, left somewhere, has no part in this one.
    const own = `${uid}-${randomBytes(4).toString('hex')}`;
    const note = await setupLineNote(root, own);
    if (!note) throw new Error(`${root} is no checkout of its own, and has no setup`);
    const dir = join(this.folder, own);
    const { typed, files } = setupFiles(await t.newShell(), line, { note, dir, root, cwd, agent: !!agent, uid });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text, { mode: 0o600 });
    return { line: agent, cwd, root, note, dir, typed };
  }

  /** Types its line in the window opened for it just now, and sees to the rest. The last step of a start: nothing may fail after it. */
  async begin(w: Window, then: t.AfterSetup, yes: Agreed): Promise<void> {
    if (!(await this.rt.agreed(then.root, yes))) throw new DomainError(409, 'This project’s setup was changed as the session started. Start it again.');
    if (!(await setupLine(then.root, then.note))) throw new Error('this checkout has had its setup');
    await t.sendSetupLine(w.id, then.typed);
    this.watch(w);
  }

  /** Its start came to nothing. */
  async drop(then: t.AfterSetup): Promise<void> {
    await rm(then.dir, { recursive: true, force: true }).catch((err) => console.error(`${then.dir}:`, err));
  }

  /** Sees a setup through to its end: called for each window that has one, at every pass. */
  watch(w: Window): void {
    if (this.watched.has(w.id) || this.stopped) return;
    this.watched.add(w.id);
    this.toItsEnd({ id: w.id, uid: w.uid })
      .catch((err) => console.error(`setup in ${w.id}:`, err))
      .finally(() => this.watched.delete(w.id));
  }

  /** ah is stopping: the setups run on, and the next ah takes them up. */
  stop(): void {
    this.stopped = true;
  }

  private async toItsEnd(w: Window): Promise<void> {
    const then = await t.afterSetupOf(w.id);
    if (!then) return;
    // One the last ah left running, too.
    await setupGiven(then.root);
    await this.followed(w, then);
    // While ah stops, it may be just about to run.
    if (this.stopped) return;
    // Its window gone before it ran: it's still to come.
    await setupBack(then.root).catch((err) => console.error(`the setup of ${then.root}:`, err));
    await this.drop(then);
  }

  /**
   * Its agent's line was read `ago`: whether an agent came of that, however soon it ended. `busy`: how often in a row a program was in
   * front. Null: that line is there again, and what's in front may be anything a person started. Only an agent ah knows is one then.
   */
  private async started(w: Window, then: t.AfterSetup, busy: number, ago: number | null): Promise<boolean> {
    if (await isThere(join(then.dir, 'ran'))) return true;
    const runs = await this.rt.runs(w.uid);
    return runs || (ago !== null && busy >= 2 && (runs === null || ago > DROPPED_MS));
  }

  /**
   * Until its agent has started, or its window is gone. However long that takes and whatever goes wrong, the session says
   * what it waits for: only a setup that still runs, in front in its window, is left to itself.
   */
  private async followed(w: Window, then: t.AfterSetup): Promise<void> {
    const [since, next, got] = [Date.now(), join(then.dir, 'next'), join(then.dir, 'got')];
    // What the last ah said is looked at once more, too. `took`: since when its agent's line counts as read.
    let [calm, busy, began, over, handed, took, wrong, says] = [0, 0, false, false, 0, 0, '', undefined as string | null | undefined];
    while (!this.stopped) {
      await pause(LOOK_MS);
      const front = await inFront(w.id);
      if (front === null) return;
      [calm, busy] = [front === 'free' ? calm + 1 : 0, front === 'program' ? busy + 1 : 0];
      try {
        // At rest before that, it only waited for its line: that says nothing about how the setup goes.
        if (!began && (began = await setupBegan(then.note))) calm = 0;
        if (began) {
          const exit = await endedIn(then.dir);
          // What was in front until then waited for that line, or read it.
          if (!took && (await isThere(got))) [took, busy] = [Date.now(), 0];
          // A shell's session has no agent to start: back at its prompt without a word of how it ended, nobody can say.
          if (!over && (exit !== null || took || (!then.line && calm >= 2))) {
            await this.rt.withInput(w.uid, () => this.rt.over(w, exit));
            over = true;
          }
          // A shell can be long in starting it, by a function of its own say: it comes after ah has said it didn't, and that's no longer so.
          const late = !took && handed > 0 && Date.now() - handed > STARTS_MS;
          if (over && !then.line) await keepSetupSaid(w.id);
          if ((over && !then.line) || ((took || late) && (await this.started(w, then, busy, late ? null : Date.now() - took)))) return void (await this.rt.withInput(w.uid, () => t.setupOver(w.id)));
          // Its shell read that line and dropped it, or nobody can say what it does: it's there again, for a person to enter.
          if (took && Date.now() - took > (calm >= 2 ? DROPPED_MS : STARTS_MS)) {
            if (await isThere(got)) await rename(got, next);
            [took, handed] = [0, since];
          }
          // Back at its prompt it waits for nothing, but a person can still have it read this.
          if ((exit !== null || calm >= 2) && !(await isThere(next)) && !took) {
            await this.rt.starting(w, then);
            // Before anything of the agent's stands there.
            await keepSetupSaid(w.id);
            // One that took ah's own folder away too.
            await mkdir(then.dir, { recursive: true, mode: 0o700 });
            await writeFile(`${next}.new`, agentLine(then.dir, then.line, w.uid), { mode: 0o600 });
            await rename(`${next}.new`, next);
            calm = 0;
          }
          if (exit !== null) handed ||= Date.now();
        }
        wrong = '';
      } catch (err) {
        // A full disk, say: tried again, for as long as it takes.
        if (!wrong) console.error(`setup in ${w.id}:`, err);
        wrong = (err as Error).message || String(err);
      }
      const waited = Date.now() - since;
      const rests = calm >= 2 && waited > TAKEN_MS;
      const text = wrong
        ? waited > TAKEN_MS ? `${NOT_HANDED} ${wrong}` : null
        : took ? null
        : !began ? (rests ? NOT_TAKEN : waited > STARTS_MS ? STARTS : null)
        : handed ? (rests || Date.now() - handed > STARTS_MS ? NOT_STARTED : null)
        : rests ? LEFT : null;
      if (text === says) continue;
      says = text;
      this.rt.held(w, text === null ? null : { text, enter: wrong ? null : began ? nextByHand(then.dir, then.typed) : then.typed.trim() });
    }
  }
}

/** Something its shell asked as it started took the line; or it never went in (tmux.ts, sendSetupLine). */
const NOT_TAKEN =
  'Nothing of this project’s setup has run: the line that starts it didn’t reach the window’s shell. Either something there took it as the shell started, or somebody had the window open already. To run it, enter this in the session’s terminal:';
const STARTS =
  'Nothing of this project’s setup has run yet: the window’s shell is still starting, or asks you something there. If it doesn’t go on once that’s done, enter this in the session’s terminal:';
const NOT_STARTED = 'The setup is over, but its shell no longer waits to start the agent. To start it, enter this in the session’s terminal:';
const LEFT =
  'ah hasn’t heard how the setup ended (Ctrl-Z leaves it before that, and a full disk can’t keep it), so the agent hasn’t started. To start it, enter this in the session’s terminal:';
/** Its files can't be written or read. */
const NOT_HANDED = 'The agent can’t start yet: ah can’t write the line for it. It goes on by itself once that works again. What went wrong:';
