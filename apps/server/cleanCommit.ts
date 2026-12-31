/**
 * HEAD, when the checkout's tracked files are as committed and git can say so; else
 * nothing. Untracked files don't count: one is in a build only through a tracked file
 * that changed, and a host's checkout gathers stray ones that would otherwise keep the
 * page from ever naming its commit ("Copy details", web/copyDetails.ts).
 * `git` is passed in so this is tested by itself, with git's answers given.
 */
export function cleanCommit(git: (...args: string[]) => string): string | null {
  try {
    if (git('status', '--porcelain', '--untracked-files=no')) return null;
    const head = git('rev-parse', 'HEAD');
    return /^[0-9a-f]{40}$/.test(head) ? head : null;
  } catch {
    return null;
  }
}
