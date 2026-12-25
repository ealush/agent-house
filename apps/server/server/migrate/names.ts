// Which names a checkout can't have, on one disk or another. Paths are strings of their bytes, as in
// workGit.ts. Pure.
import { shown } from './workGit.ts';

/** Characters a Mac's disk doesn't see in a name, as UTF-8. */
const UNSEEN = /\u200c|\u200d|\u200e|\u200f|[\u202a-\u202e]|[\u206a-\u206f]|\ufeff/g;

/** Whether `path` could name something outside the checkout, or git's own folder, on any disk. Pure. */
export function badPath(path: string): boolean {
  if (!path || path.includes('\0') || path.length > 4096) return true;
  return path.split('/').some((part) => {
    if (part === '' || part === '.' || part === '..') return true;
    // `.GIT`, `.git.`, `.git::$INDEX_ALLOCATION`, `GIT~1` and `.g<unseen>it` are all git's folder somewhere.
    const seen = shown(part).replace(UNSEEN, '').toLowerCase().split(/[:\\]/)[0].replace(/[. ]+$/, '');
    return seen === '.git' || seen === 'git~1';
  });
}

/** Pairs of `paths` (or folders of theirs) that are one and the same on a disk that reads `A` as `a`, and `é` in either spelling: a Mac's. Pure. */
export function clashes(paths: string[]): Array<[string, string]> {
  const seen = new Map<string, string>();
  const out = new Map<string, [string, string]>();
  for (const path of paths) {
    for (let i = path.indexOf('/'); ; i = path.indexOf('/', i + 1)) {
      const part = i < 0 ? path : path.slice(0, i);
      const key = shown(part).normalize('NFC').toLowerCase();
      const other = seen.get(key);
      if (other === undefined) seen.set(key, part);
      else if (other !== part && !out.has(`${other}\0${part}`)) out.set(`${other}\0${part}`, [shown(other), shown(part)]);
      if (i < 0) break;
    }
  }
  return [...out.values()];
}
