import { canonicalProjectPath } from './inboxProject.ts';

/** Where the last session on `host` was started from this device: the default when nothing nearer is open. */
export function lastCwd(host: string): string {
  try {
    const saved = localStorage.getItem(`ah.lastCwd.${host}`);
    return saved ? canonicalProjectPath(saved) : '~';
  } catch {
    return '~';
  }
}
