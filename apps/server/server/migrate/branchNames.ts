// Which names a branch can have, on any machine and beside the branches a repository has. Pure.

/** Whether git, on any machine, could take this for a branch: its own rules (git-check-ref-format), no longer than a file's name may be, and nothing in it that isn't seen. */
export function badBranch(name: string): boolean {
  return !name || Buffer.byteLength(name) > 200 || name === 'HEAD' || name === '@' || name.startsWith('-') || name.endsWith('.') || /[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{/.test(name) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) || name.split('/').some((p) => !p || p.startsWith('.') || p.endsWith('.lock'));
}

/** Those of `names` that can't be made beside the branches `there`, each made beside the ones before it. Pure. */
export function branchesTaken(names: string[], there: string[], folds: boolean): string[] {
  const all = [...there];
  return names.filter((n) => branchTaken(n, all, folds) || (all.push(n), false));
}

/** Whether a branch `name` can't be made beside `there`: one is there already, or stands where its folder would be. `folds`: on a disk where capitals are the same letters. */
function branchTaken(name: string, there: string[], folds: boolean): boolean {
  const as = (s: string) => (folds ? s.normalize('NFC').toLowerCase() : s);
  const n = as(name);
  return there.map(as).some((t) => t === n || t.startsWith(`${n}/`) || n.startsWith(`${t}/`));
}
