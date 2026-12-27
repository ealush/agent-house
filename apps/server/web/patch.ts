// ---------- unified diff → files / lines with real line numbers

export type Line = { kind: 'add' | 'del' | 'ctx' | 'hunk'; text: string; n: number | null };
/**
 * A file of a diff. `missing`: it's changed, by git's own list, and its lines aren't here: to be asked
 * for (`unread`), on their way (`busy`), or longer than this page reads (`long`, and `elsewhere` once
 * you opened it on GitHub). `was`: the name it had.
 */
export type FileDiff = { path: string; add: number; del: number; lines: Line[]; was?: string; binary?: boolean; missing?: 'unread' | 'busy' | 'long' | 'elsewhere' };
/** A file as the host lists it: git's own count of it, and whether its lines came with the text. */
export type PatchFile = { path: string; from?: string; additions: number; deletions: number; binary: boolean; shown: boolean };

/** Every file the diff changes, in git's order: with its lines where they came or were asked for since (`got`), named with its true size where they didn't. */
export function everyFile(patch: string, all: PatchFile[] | undefined, got: ReadonlyMap<string, FileDiff | NonNullable<FileDiff['missing']>> = new Map()): FileDiff[] {
  const read = parsePatch(patch);
  if (!all) return read;
  return all.map((f) => {
    const is = { path: f.path, add: f.additions, del: f.deletions, ...(f.from ? { was: f.from } : {}), ...(f.binary ? { binary: true } : {}) };
    const asked = got.get(f.path);
    if (typeof asked === 'object') return { ...is, lines: asked.lines };
    // A file that became a link comes as two: what went, and what came.
    const parts = f.shown ? read.filter((x) => x.path === f.path) : [];
    return parts.length ? { ...is, lines: parts.flatMap((x) => x.lines) } : { ...is, lines: [], missing: asked ?? 'unread' };
  });
}

export function parsePatch(patch: string): FileDiff[] {
  const files: FileDiff[] = [];
  let f: FileDiff | null = null;
  let oldN = 0;
  let newN = 0;
  // A file's header lines come before its first hunk: after it, "--- x" is the line "-- x", removed.
  let header = true;
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      // A name with a quote, a backslash or a tab in it comes in quotes, with those escaped.
      const quoted = raw.match(/ "b\/((?:[^"\\]|\\.)*)"$/)?.[1].replace(/\\(.)/g, (_, c: string) => ({ t: '\t', n: '\n' })[c] ?? c);
      f = { path: quoted ?? (raw.split(' b/').slice(1).join(' b/') || raw), add: 0, del: 0, lines: [] };
      files.push(f);
      header = true;
    } else if (!f || (header && !raw.startsWith('@@'))) {
      continue;
    } else if (raw.startsWith('@@')) {
      header = false;
      const m = raw.match(/@@ -(\d+)(?:,\d+)? \+(\d+)/);
      oldN = Number(m?.[1] ?? 0);
      newN = Number(m?.[2] ?? 0);
      // A hunk names the function it's in when git knows it, else where it starts. The first
      // hunk of a file that starts at its top says nothing the lines under it don't.
      const context = raw.replace(/^@@[^@]*@@\s?/, '').trim();
      if (context || f.lines.length > 0 || newN > 1) f.lines.push({ kind: 'hunk', text: context ? `… ${context}` : `Line ${newN}`, n: null });
    } else if (raw.startsWith('+')) {
      f.add++;
      f.lines.push({ kind: 'add', text: raw.slice(1), n: newN++ });
    } else if (raw.startsWith('-')) {
      f.del++;
      f.lines.push({ kind: 'del', text: raw.slice(1), n: oldN++ });
    } else if (raw.startsWith(' ')) {
      f.lines.push({ kind: 'ctx', text: raw.slice(1), n: newN++ });
      oldN++;
    }
  }
  return files;
}

/** Files asked for since the diff came, by path: their lines, or why not. Kept with the diff they're of. */
export type AskedFiles = { key: string; got: Map<string, FileDiff | NonNullable<FileDiff['missing']>> };
/** What became of a file asked for. Asking for one starts over for another diff; the answer to one for a diff you left changes nothing. */
export function askedFile(a: AskedFiles, key: string, path: string, what: FileDiff | NonNullable<FileDiff['missing']>): AskedFiles {
  if (a.key !== key && what !== 'busy') return a;
  return { key, got: new Map([...(a.key === key ? a.got : []), [path, what]]) };
}
