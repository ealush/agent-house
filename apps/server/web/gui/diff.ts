// Diff shapes agents produce, normalized to numbered lines for DiffView.

export type DiffLine = { kind: 'add' | 'del' | 'ctx' | 'hunk' | 'file'; text: string; n: number | null };

/**
 * Unified diffs in the shapes agents produce: git patches, Codex's `*** Begin Patch`
 * format, or bare +/- hunks. Line numbers follow the new file where hunks carry them.
 *
 * A hunk's head says how many lines it has: until they're through, "--- x" is the line "-- x"
 * removed (a comment in SQL), not the next file's header. Codex's patches have no such headers.
 */
export function patchLines(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldN = 0;
  let newN = 0;
  /** Lines the hunk still has, in the old file and the new; no end to them where it doesn't say. */
  let left = { old: 0, new: 0 };
  let codex = false;
  const raws = patch.split('\n');
  /** A blank line there is one of the file's, its space trimmed: the hunk has more to come. */
  const goesOn = (i: number) => {
    if (left.old !== Infinity) return left.old > 0 && left.new > 0 && i < raws.length - 1;
    while (raws[i] === '') i++;
    return /^[ +-]/.test(raws[i] ?? '');
  };
  raws.forEach((text, i) => {
    const raw = text === '' && goesOn(i) ? ' ' : text;
    const codexFile = raw.match(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/);
    const inHunk = raw.startsWith('-') ? left.old > 0 : raw.startsWith('+') && left.new > 0;
    const file = codexFile ?? (inHunk ? null : raw.match(/^\+\+\+ (?:b\/)?(.+)$/));
    if (file) {
      codex = !!codexFile;
      left = codexFile ? { old: Infinity, new: Infinity } : { old: 0, new: 0 };
      oldN = newN = 0;
      out.push({ kind: 'file', text: file[1], n: null });
    } else if (!inHunk && /^(diff --git |index |--- |\*\*\* (Begin|End) Patch|new file|deleted file|\*\*\* Move to)/.test(raw)) {
      return;
    } else if (raw.startsWith('@@')) {
      const m = raw.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/);
      oldN = Number(m?.[1] ?? 0);
      newN = Number(m?.[3] ?? 0);
      left = m && !codex ? { old: Number(m[2] ?? 1), new: Number(m[4] ?? 1) } : { old: Infinity, new: Infinity };
      const label = raw.replace(/^@@[^@]*@@\s?/, '').replace(/^@@\s?/, '');
      out.push({ kind: 'hunk', text: label ? `… ${label}` : '…', n: null });
    } else if (raw.startsWith('+')) {
      out.push({ kind: 'add', text: raw.slice(1), n: newN ? newN++ : null });
      left.new--;
    } else if (raw.startsWith('-')) {
      out.push({ kind: 'del', text: raw.slice(1), n: oldN ? oldN++ : null });
      left.old--;
    } else if (raw.startsWith(' ')) {
      out.push({ kind: 'ctx', text: raw.slice(1), n: newN ? newN++ : null });
      if (oldN) oldN++;
      left.old--;
      left.new--;
    }
  });
  return out;
}

/** Claude's `structuredPatch`: hunks with start lines and +/-/space-prefixed lines. */
export function structuredLines(hunks: unknown): DiffLine[] | null {
  if (!Array.isArray(hunks) || !hunks.length) return null;
  const out: DiffLine[] = [];
  for (const h of hunks) {
    if (!Array.isArray(h?.lines)) return null;
    let n = Number(h.newStart) || 0;
    let o = Number(h.oldStart) || 0;
    out.push({ kind: 'hunk', text: '…', n: null });
    for (const l of h.lines as string[]) {
      if (l.startsWith('+')) out.push({ kind: 'add', text: l.slice(1), n: n++ });
      else if (l.startsWith('-')) out.push({ kind: 'del', text: l.slice(1), n: o++ });
      else {
        out.push({ kind: 'ctx', text: l.slice(1), n: n++ });
        o++;
      }
    }
  }
  return out;
}

/** What an LCS table may cost: past it, nothing says which lines are the same. */
export const TABLE = 250_000;

/** A text's lines: what ends the last one isn't another. */
export const linesOf = (text: string): string[] => {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

/**
 * An edit's old and new text as a line diff: unchanged lines are context, so a
 * one-line change inside a re-sent block reads as one line. With nothing there before, all of it is new.
 */
export const replaceLines = (before: string, after: string): DiffLine[] => (before ? diffLines(before.split('\n'), after.split('\n')) : diffLines([], linesOf(after)));

/** The same of lines. Where what's left between the first and last lines alike is past the table, all of it goes, then all comes. */
export function diffLines(a: string[], b: string[]): DiffLine[] {
  const line = (kind: DiffLine['kind']) => (text: string): DiffLine => ({ kind, text, n: null });
  const [ctx, del, add] = [line('ctx'), line('del'), line('add')];
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  let same = 0;
  while (same < a.length - from && same < b.length - from && a[a.length - 1 - same] === b[b.length - 1 - same]) same++;
  const [head, tail] = [a.slice(0, from).map(ctx), a.slice(a.length - same).map(ctx)];
  a = a.slice(from, a.length - same);
  b = b.slice(from, b.length - same);
  if (a.length * b.length > TABLE) return [...head, ...a.map(del), ...b.map(add), ...tail];
  // lcs[i][j]: common lines of a[i..] and b[j..].
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out = head;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push(ctx(a[i]));
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push(del(a[i++]));
    else out.push(add(b[j++]));
  }
  while (i < a.length) out.push(del(a[i++]));
  while (j < b.length) out.push(add(b[j++]));
  return [...out, ...tail];
}
