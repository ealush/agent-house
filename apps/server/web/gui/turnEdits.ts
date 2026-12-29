import type { Item } from './reducer.ts';
import type { ToolCall, ToolResult } from '../../server/feed/schema.ts';
import { diffLines, linesOf, patchLines, replaceLines, structuredLines, TABLE, type DiffLine } from './diff.ts';

// What an agent edited in one turn, from its own calls: the files, and the lines it put in and took out. It's
// there as the turn ends (the host's snapshots tell of a turn only once the next begins), and it's this agent's
// alone, whoever else works in the folder. What a command changed isn't in it: nothing here says what that was.
//
// A number is exact, or it isn't there: `whole` says whether every line is known.

export type Edited = { path: string; lines: DiffLine[]; added: number; removed: number; whole: boolean };
export type EditKind = 'edit' | 'write' | 'patch';

type Hunk = { oldStart: number; lines: string[] };
/** One edit of a file: at its place there (`hunks`), as the whole of a new one (`fresh`), or as lines whose place isn't said. */
type Placed = { hunks: Hunk[] } | { fresh: string[] };
/** `words`: from the words before and after alone, which may be amid a line another edit touches too. */
type Step = Placed | { lines: DiffLine[]; whole: boolean; words?: boolean };

const s = (...of: unknown[]) => of.find((v): v is string => typeof v === 'string') ?? '';
/** The host cuts very long arguments in the middle, and says so there (server/feed/parts.ts `clip`). */
const CUT = /\n… \d+ characters not shown …\n/;

const count = (lines: DiffLine[], kind: DiffLine['kind']) => lines.filter((l) => l.kind === kind).length;
/** Past the table `diffLines` doesn't look for what stayed. */
const looked = (lines: DiffLine[]) => count(lines, 'add') * count(lines, 'del') <= TABLE;
const gap: DiffLine = { kind: 'hunk', text: '…', n: null };

function read(kind: EditKind, { args }: ToolCall, { data }: ToolResult): [path: string, step: Step, to?: string][] {
  if (kind === 'patch') {
    const text = s(args.input, args.patch, args.patchText);
    const files: { name: string; hunks: DiffLine[][] }[] = [];
    for (const l of patchLines(text)) {
      if (l.kind === 'file') files.push({ name: l.text, hunks: [[]] });
      else if (l.kind === 'hunk') files.at(-1)?.hunks.push([]);
      else files.at(-1)?.hunks.at(-1)!.push(l);
    }
    const moved = new Map([...text.matchAll(/^\*\*\* Update File: (.+)\n\*\*\* Move to: (.+)$/gm)].map((m) => [m[1], m[2]]));
    return files.map(({ name, hunks }) => {
      // Its lines are whole ones, but it may take one out and put the same in again.
      const lines = hunks.filter((h) => h.length).map((h) => diffLines(h.filter((l) => l.kind !== 'add').map((l) => l.text), h.filter((l) => l.kind !== 'del').map((l) => l.text)));
      // One taken away whole: the patch names it, and has none of its lines.
      return [name, { lines: lines.flatMap((h) => [gap, ...h]), whole: lines.length > 0 && lines.every(looked) && !CUT.test(text) }, moved.get(name)];
    });
  }
  const path = s(args.file_path, args.path, args.filePath, args.notebook_path);
  // Goose reads with the tool it edits with.
  if (!path || args.command === 'view') return [];
  const hunks = data?.structuredPatch;
  if (Array.isArray(hunks) && hunks.length && hunks.every((h) => Array.isArray(h?.lines))) return [[path, { hunks }]];
  if (kind === 'write') {
    // New, all of it is. Over one that was there, nothing says which of its lines are.
    const content = s(args.content);
    return [[path, data?.type === 'create' && !CUT.test(content) ? { fresh: linesOf(content) } : { lines: replaceLines('', content), whole: false }]];
  }
  const [was, is] = [s(args.old_string, args.oldString, args.old_str), s(args.new_string, args.newString, args.new_str)];
  const lines = was || is ? replaceLines(was, is) : [];
  // The words before and after, and no patch. They may begin and end amid a line, so they tell of whole lines only
  // where the first and the last stay, or where one line is all there is. And in how many places, only they know.
  const stays = lines.length > 1 && lines[0].kind === 'ctx' && lines.at(-1)!.kind === 'ctx';
  const one = !!was && !!is && !(was + is).includes('\n');
  const many = args.replace_all || args.replaceAll || args.AllowMultiple || args.allow_multiple || Number(args.expected_replacements) > 1;
  return [[path, { words: true, lines, whole: (stays || one) && !many && looked(lines) && !CUT.test(was + is) }]];
}

/**
 * A file's edits as one: what it is now against what it was before the first. A line put in and taken out again, or
 * written twice, is no change. Null where they don't fit onto each other: something else wrote there in between.
 */
function laid(steps: Placed[]): DiffLine[] | null {
  /** The file as it stands: a line that was there by its number, one put in by its words. As long as anything is known of it. */
  let now: (number | string)[] = [];
  let next = 1;
  /** What those that were there say, where an edit showed it. */
  const said = new Map<number, string>();
  for (const [i, step] of steps.entries()) {
    if ('fresh' in step) {
      if (i) return null;
      now = step.fresh;
      next = 0;
      continue;
    }
    // From the last one up: the numbers are the file's before this edit.
    for (const { oldStart, lines } of [...step.hunks].sort((a, b) => b.oldStart - a.oldStart)) {
      const at = Math.max(0, (Number(oldStart) || 0) - 1);
      if (at > 1_000_000) return null;
      const put: typeof now = [];
      let to = at;
      while (next && now.length < at) now.push(next++);
      for (const line of lines) {
        const [sign, text] = [line[0], line.slice(1)];
        if (sign === '\\') continue;
        if (sign === '+') {
          put.push(text);
          continue;
        }
        if (to === now.length) {
          if (!next) return null;
          now.push(next++);
        }
        const it = now[to++];
        if ((typeof it === 'string' ? it : (said.get(it) ?? text)) !== text) return null;
        if (typeof it === 'number') said.set(it, text);
        if (sign !== '-') put.push(it);
      }
      now = [...now.slice(0, at), ...put, ...now.slice(to)];
    }
  }
  // Each stretch whose lines are all known, as it was and as it is.
  const out: DiffLine[] = [];
  let was = 1;
  let is: string[] = [];
  const settle = (until: number, end: number) => {
    let [o, n] = [was, end - is.length];
    for (const l of diffLines(Array.from({ length: until - was }, (_, i) => said.get(was + i)!), is)) out.push({ ...l, n: l.kind === 'del' ? o++ : (l.kind === 'ctx' && o++, n++) });
    is = [];
  };
  now.forEach((it, i) => {
    const text = typeof it === 'string' ? it : said.get(it);
    if (text !== undefined) return void is.push(text);
    settle(it as number, i + 1);
    was = (it as number) + 1;
    if (out.at(-1)?.kind !== 'hunk') out.push(gap);
  });
  settle(next || 1, now.length + 1);
  return out;
}

function summed(path: string, steps: Step[], known: boolean): Edited {
  const placed = steps.filter((step): step is Placed => !('whole' in step));
  const one = placed.length === steps.length ? laid(placed) : null;
  const all = one ? [one] : steps.map((step) => ('whole' in step ? step.lines : 'fresh' in step ? diffLines([], step.fresh) : (structuredLines(step.hunks) ?? [])));
  const lines = all.flat();
  // Their places aren't said. Whole lines (a patch's) add up while none takes out what another put in, or puts back what
  // one took; words don't.
  const apart = () => {
    if (steps.length > 1 && steps.some((step) => 'words' in step)) return false;
    const [added, removed] = (['add', 'del'] as const).map((kind) => all.map((of) => new Set(of.filter((l) => l.kind === kind).map((l) => l.text))));
    return !added.some((of, i) => removed.some((its, j) => i !== j && [...of].some((text) => its.has(text))));
  };
  return { path, lines, added: count(lines, 'add'), removed: count(lines, 'del'), whole: known && (one ? looked(one) : steps.every((step) => 'whole' in step && step.whole) && apart()) };
}

const kept = new WeakMap<ToolCall, { result: ToolResult; files: ReturnType<typeof read> }>();

/** The files a turn's calls edited, in the order each first came. `kindOf` tells an edit by its tool's name; `known`: all
 *  of the turn is here. What failed, was refused or never ended isn't there. */
export function turnEdits(items: Item[], results: Record<string, ToolResult>, kindOf: (name: string) => EditKind | null, nameOf: (path: string) => string = (p) => p, known = true): Edited[] {
  const files = new Map<string, Step[]>();
  for (const item of items) {
    if (item.kind !== 'tools') continue;
    for (const call of item.calls) {
      const [kind, result] = [kindOf(call.name), results[call.id]];
      if (!kind || !result || result.running || result.isError || result.refused) continue;
      let its = kept.get(call);
      if (its?.result !== result) kept.set(call, (its = { result, files: read(kind, call, result) }));
      for (const [path, step, to] of its!.files) {
        const steps = [...(files.get(nameOf(path)) ?? []), step];
        // Moved, it's the same file under its new name. What stood there is gone, and nothing says how long it was.
        if (to) files.delete(nameOf(path));
        const name = nameOf(to ?? path);
        files.set(name, to && files.has(name) ? [...files.get(name)!, ...steps, { lines: [], whole: false }] : steps);
      }
    }
  }
  // One that is again what it was hasn't changed.
  return [...files].flatMap(([path, steps]) => {
    const f = summed(path, steps, known);
    return f.whole && !f.added && !f.removed && !steps.some((step) => 'fresh' in step) ? [] : [f];
  });
}

/** "+24 −6", or nothing where not every line is known. */
export const lineCount = (files: Edited[]): string => {
  if (files.some((f) => !f.whole)) return '';
  const [added, removed] = [files.reduce((n, f) => n + f.added, 0), files.reduce((n, f) => n + f.removed, 0)];
  return [added && `+${added}`, removed && `−${removed}`].filter(Boolean).join(' ');
};
