// A checkout that's being made this moment, by anybody: git writes its folder under .git/worktrees file by file, and every
// git command that looks at all checkouts (listing, making or removing one, a branch, a fetch) gives up on one whose
// `commondir` is there and still empty: "fatal: failed to read .git/worktrees/<it>/commondir: Success". It's over in a moment,
// so it's asked again, but only where nothing can happen twice: a project's hook may meet one too, and say the very same.
import { execFile } from 'node:child_process';
import { access, constants, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';

/** Between the tries, in ms: a crowded computer may leave whoever makes it standing for a while. One that stays so is said, in git's words. */
const WAITS = [20, 40, 80, 160, 320, 640];
/** A power cut leaves one so for good: nobody waits for that, each time ah looks. */
const BROKEN_MS = 10_000;

/** The file it couldn't read, as git names it (from the checkout's top). The words round it may be translated. */
const named = (said: unknown) => /((?:\/[^\n]*|\.git)[\\/]worktrees[\\/][^\\/\n]+[\\/]commondir)/.exec(String(said ?? ''))?.[1];

async function beingMade(cwd: string, said: unknown): Promise<boolean> {
  const file = named(said);
  if (!file) return false;
  const is = await stat(resolve(cwd, file)).catch(() => null);
  return !is?.isFile() || is.size > 0 || Date.now() - is.mtimeMs < BROKEN_MS;
}

/** Whether git gave up on one, by its words. */
export const metHalfMade = (err: unknown) => !!named((err as { stderr?: unknown }).stderr);

/** Commands that meet one before they've done anything, and run no hook of the project's at all. */
const runsNoHook = ([command, what]: string[]) => command === 'rev-list' || (command === 'worktree' && ['list', 'lock', 'unlock', 'remove', 'prune'].includes(what!));

/** Whether the project may have a hook on refs, in its folder or its config: one that refuses leaves no trace of having run. */
async function hookOnRefs(cwd: string): Promise<boolean> {
  const ask = (...args: string[]) => promisify(execFile)('git', ['-C', cwd, ...args]).then((r) => r.stdout.trim());
  const file = await ask('rev-parse', '--git-path', 'hooks/reference-transaction').catch(() => '');
  if (!file || (await access(resolve(cwd, file), constants.X_OK).then(() => true, () => false))) return true;
  // It ends with 1 when there's none.
  return ask('config', '--get-regexp', '^hook\\.').then(() => true, (err) => err.code !== 1);
}

/**
 * Runs git (`run`, with `args`, in `cwd`), and again while it meets one. Rejected as git's own (`stderr`). `undone`: whether
 * it has done nothing yet, for a command where that isn't sure: asked each time, before it's run again.
 */
export async function pastHalfMade<T>(cwd: string, args: string[], run: () => Promise<T>, undone?: () => Promise<boolean>): Promise<T> {
  const bare = args[0] === '-c' ? args.slice(2) : args;
  const again = async () => runsNoHook(bare) || ((undone ? await undone() : ['branch', 'fetch'].includes(bare[0]!)) && !(await hookOnRefs(cwd)));
  for (const wait of WAITS) {
    try {
      return await run();
    } catch (err) {
      if (!(await beingMade(cwd, (err as { stderr?: unknown }).stderr)) || !(await again())) throw err;
    }
    await pause(wait);
  }
  return run();
}
