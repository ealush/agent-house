// A session's companion shell. tmux owns its lifetime across viewers and daemon restarts;
// its private session name binds it to a stable registry uid without creating history rows.
import { expandHome } from './config.ts';
import { HttpError } from './http.ts';
import { procTree, withArgv } from './procs.ts';
import type { Registry } from './registry.ts';
import { terminalView, type AttachedTerminal } from './sessions.ts';
import { forgetCommands, lastCommand, markCommand, promptShown, screenText, takesCommand, type LastCommand } from './terminalCommands.ts';
import * as t from './tmux.ts';

/** How long a command waits for its shell to take it. */
const READY_MS = 10_000;

export class AttachedTerminals {
  private pending = new Map<string, Promise<unknown>>();

  private registry: Registry;
  private env: () => Promise<Record<string, string>>;

  constructor(registry: Registry, env: () => Promise<Record<string, string>>) {
    this.registry = registry;
    this.env = env;
  }

  private serial<T>(uid: string, fn: () => Promise<T>): Promise<T> {
    const task = (this.pending.get(uid) ?? Promise.resolve()).catch(() => {}).then(fn);
    this.pending.set(uid, task);
    return task.finally(() => { if (this.pending.get(uid) === task) this.pending.delete(uid); });
  }

  async get(uid: string): Promise<AttachedTerminal | null> {
    if (!this.registry.get(uid)) throw new HttpError(404, 'session not found');
    const raw = (await t.listWindows()).find((w) => w.session === t.TERMINAL_PREFIX + uid);
    if (!raw) return null;
    const procs = await withArgv(await procTree(), [raw.panePid]);
    return terminalView(raw, procs);
  }

  /** Its text for the chat: the newest command and what that printed (`terminalCommands.ts`), and the screen. */
  async text(uid: string): Promise<{ terminal: AttachedTerminal | null; last: LastCommand | null; screen: string | null }> {
    const terminal = await this.get(uid);
    if (!terminal) return { terminal, last: null, screen: null };
    const [last, screen] = await Promise.all([lastCommand(terminal.id), screenText(terminal.id)]);
    return { terminal, last, screen };
  }

  /** `run: false` types the command without pressing Enter, to look at or change first. */
  open(uid: string, command?: string, run = true): Promise<AttachedTerminal> {
    return this.serial(uid, async () => {
      const owner = this.registry.get(uid);
      if (!owner) throw new HttpError(404, 'session not found');
      let terminal = await this.get(uid);
      let fresh = false;
      if (!terminal) {
        // Ended sessions can still own a shell (for inspecting results after an agent exits).
        const cwd = owner.tmux ? (await t.listWindows()).find((w) => w.windowId === owner.tmux!.windowId)?.path : undefined;
        await t.createWindow({ session: t.TERMINAL_PREFIX + uid, cwd: cwd ?? expandHome(owner.cwd), name: 'terminal', env: await this.env() });
        fresh = true;
      }
      // A shell's startup may run profile commands in the foreground, take a while in the shell itself,
      // or ask something. A command waits for the prompt, and isn't typed without one: shown before the
      // prompt it was never found as the last command, and a long one was cut and run all the same.
      let ready = false;
      const until = Date.now() + (command === undefined ? 5000 : READY_MS);
      while (fresh || command !== undefined) {
        if (fresh) await new Promise((r) => setTimeout(r, 100));
        terminal = await this.get(uid);
        if (!terminal || (terminal.busy && !fresh)) break;
        ready = !terminal.busy && (command === undefined || (await takesCommand(terminal.id, terminal.command, command)));
        if ((ready && (!fresh || (await promptShown(terminal.id)))) || Date.now() >= until) break;
        if (!fresh) await new Promise((r) => setTimeout(r, 100));
      }
      if (!terminal) throw new HttpError(409, 'the terminal exited; open it again');
      if (command !== undefined) {
        if (terminal.busy) {
          throw new HttpError(409, 'The attached terminal is running a command. Stop it or wait for it to finish.', 'terminal_busy');
        }
        if (!ready) {
          throw new HttpError(409, "The terminal isn't at its prompt: its shell is still starting, or asks something. Nothing was typed; look at it, then try again.", 'terminal_not_ready');
        }
        await t.pasteText(terminal.id, command, false);
        if (run) {
          // The shell shows the paste, its line is noted as this command's, then Enter.
          await new Promise((r) => setTimeout(r, 150));
          await markCommand(terminal.id, command);
          await t.sendKeys(terminal.id, 'Enter');
          // Let the shell consume Enter before releasing the submission lock. A following
          // request checks the resulting foreground process, including for quiet servers.
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      return terminal;
    });
  }

  close(uid: string): Promise<void> {
    return this.serial(uid, async () => {
      const raw = (await t.listWindows()).find((w) => w.session === t.TERMINAL_PREFIX + uid);
      // Kill the shared window, not just its original session: each connected viewer
      // has a grouped session linking it, which would otherwise keep the process alive.
      if (raw) {
        await t.killWindow(raw.windowId);
        forgetCommands(raw.windowId);
      }
    });
  }
}
