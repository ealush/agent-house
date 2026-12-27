// What lands on the trunk, or lets it: a push, a merge, an approval, as a shell command writes them.
// Turned round for a push: it's ordinary only when every branch it names isn't the trunk, or when it
// names none; whatever can't be read as that is the owner's. The command is only read, never run, so
// a script, an alias, or a plain `git push` while on the trunk gets by (SECURITY.md).
// So is a folder removed outside the session's own. Split into words once and walked: a pattern over the whole text can take minutes on a crafted one.

import { posix } from 'node:path';

export type Landing = 'force_push' | 'push_trunk' | 'merge' | 'approve';

const TRUNK = /^(?:main|master|trunk)$/i;
/** Options whose value is the next word: of git itself, of `git push`, and of gh and glab. */
const OF_GIT = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix', '--attr-source']);
const OF_PUSH = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
const OF_HUB = new Set(['-R', '--repo', '--hostname']);
/** Options that push what isn't named, and those that take a branch away. */
const WIDE = /^--(?:all|branches|tags)$/;
const TAKES = /^--(?:mirror|delete|prune)$|^-[a-z]*d/i;
/** One command of a text: its words as written, and what stood between it and the one before. */
type Command = { raw: string[]; after: string; depth: number };
const bare = (word: string) => word.replace(/["'\\]/g, '');

/** The commands of a text. `quoted`: quotes and escapes hold spaces and `;` together; else they're only dropped, for a command inside another's quotes. */
function commands(text: string, quoted: boolean): Command[] {
  const line = text.replace(/\\\r?\n/g, ' ').replace(/\$\(git (?:branch --show-current|rev-parse --abbrev-ref HEAD)\)/g, 'HEAD');
  const all: Command[] = [{ raw: [], after: '', depth: 0 }];
  let depth = 0;
  for (const [part, sep] of line.matchAll(quoted ? /\d*[<>]&\d*-?|&>+|([\n;&|()])|(?:"[^"\n]*"|'[^'\n]*'|\\[^\n]|[^\s;&|()])+/g : /\d*[<>]&\d*-?|&>+|([\n;&|()])|[^\s;&|()]+/g)) {
    const last = all.at(-1)!;
    if (!sep) last.raw.push(part);
    else {
      if (sep === '(') depth++;
      else if (sep === ')') depth = Math.max(0, depth - 1);
      if (last.raw.length) all.push({ raw: [], after: sep, depth });
      else (last.after += sep), (last.depth = depth);
    }
  }
  // What's behind a # is said, not run.
  for (const c of all) { const said = c.raw.findIndex((w) => w.startsWith('#')); if (said >= 0) c.raw = c.raw.slice(0, said); }
  return all.filter((c) => c.raw.length);
}

/** Where the first word that's no option stands, from `at` on. */
function past(words: string[], at: number, valued: ReadonlySet<string>): number {
  while (words[at]?.startsWith('-')) at += valued.has(words[at]!) ? 2 : 1;
  return at;
}

/** What the words of a command from each place on hold, found once for them all: a text may name git a thousand times. */
type After = { force: boolean; wide: boolean; named: boolean; trunk: boolean; head: boolean; files: boolean; approves: boolean };
const NOTHING: After = { force: false, wide: false, named: false, trunk: false, head: false, files: false, approves: false };

/** What one word of a push says. */
function ofWord(w: string, next: After): After {
  if (w.startsWith('-'))
    return { ...next, force: next.force || /^--force\b|^-[a-z]*f/i.test(w) || TAKES.test(w), wide: next.wide || WIDE.test(w), files: next.files || (w === '--' && next.named), approves: next.approves || /^(?:--approve|-[b-z]*a[a-z]*)(?:=|$)/.test(w) };
  if (/^\d*[<>]/.test(w)) return next;
  const branch = w.slice(w.lastIndexOf(':') + 1).replace(/^(?:refs\/)?heads\//i, '');
  const odd = w.startsWith(':') || !branch || /[*$`{}]|^refs\//i.test(branch) || TRUNK.test(branch);
  return { ...next, named: true, force: next.force || w.startsWith('+'), trunk: next.trunk || odd, head: next.head || /^(?:HEAD|@)$/i.test(branch) };
}

/** What a push does, by its words from `at` on; null when it's ordinary. `on`: the branch a `git checkout` before it went to. */
function pushes(words: string[], after: After[], at: number, on: string | null): Landing | null {
  const all = after[at] ?? NOTHING;
  if (all.force) return 'force_push';
  if (all.wide) return 'push_trunk';
  // The first is the remote; a trunk's name there too is read as one.
  const remote = past(words, at, OF_PUSH);
  const refs = TRUNK.test(words[remote] ?? '') || /[$`{}]/.test(words[remote] ?? '') ? all : (after[remote + 1] ?? NOTHING);
  return refs.trunk || ((!refs.named || refs.head) && on && TRUNK.test(on)) ? 'push_trunk' : null;
}

/** Where a `git checkout` or `git switch` goes: its new branch, or the one it names; null for files. */
function goesTo(words: string[], after: After[], at: number): string | null {
  if (after[at]?.files) return null;
  const its = words.slice(at, at + 20);
  const made = its.findIndex((w) => /^-[bBcC]|^--(?:create|force-create|orphan)$/.test(w));
  return (made >= 0 ? its[made]!.replace(/^-[bBcC]|^--.*/, '') || its[made + 1] : its.find((w) => !w.startsWith('-'))) ?? null;
}

/** Paths of GitHub's and GitLab's APIs that merge or write a branch, however they begin. */
const WRITES = /(?:^|\/)(?:repos|repositories|projects)\/(?:[^\s?]*\/)?(?:merges|git\/refs|contents|pulls\/[^/\s]+\/merge|merge_requests\/[^/\s]+\/(?:merge|approve)|repository\/(?:commits|files|branches))(?:[/?]|$)/i;
const REVIEWS = /(?:^|\/)pulls\/[^/\s]+\/reviews(?:[/?]|$)/i;

/** A call to such a path that isn't only a read. */
function apiWrites(words: string[]): boolean {
  let method: string | null = null;
  let [sends, path, reviews, approves] = [false, false, false, false];
  for (const [i, w] of words.entries()) {
    const given = /^(?:-X|--method=|--request=)(\w+)$/.exec(w)?.[1] ?? (/^(?:-X|--method|--request)$/.test(w) ? words[i + 1] : /^(?:GET|POST|PUT|PATCH|DELETE)$/.test(w) ? w : undefined);
    if (given) method = given.toUpperCase();
    sends ||= /^(?:-[fFdT]|-[fF][^\s=]+(?==)|-d\S+|--(?:raw-)?field|--input|--data(?:-\w+)?|--json|--upload-file|--post-data)(?:=|$)/.test(w);
    path ||= WRITES.test(w);
    reviews ||= REVIEWS.test(w);
    approves ||= /APPROVE/i.test(w);
  }
  return (path || (reviews && approves)) && (method ? method !== 'GET' && method !== 'HEAD' : sends);
}

/** What `gh pr` and its like do, by the words from `at` on. */
function hub(words: string[], after: After[], at: number): Landing | null {
  if (words[at] === 'repo' && words[past(words, at + 1, OF_HUB)] === 'sync') {
    // With no branch named, it's the default one it brings up to date.
    const its = words.slice(at, at + 20);
    const b = its.findIndex((w) => /^(?:-b|--branch(?:=|$))/.test(w));
    const branch = b < 0 ? '' : its[b]!.replace(/^-b=?|^--branch=?/, '') || its[b + 1] || '';
    return !branch || TRUNK.test(branch) || /[$`{}]/.test(branch) ? 'push_trunk' : null;
  }
  if (!/^(?:pr|mr|stack)$/.test(words[at] ?? '')) return null;
  const verb = past(words, at + 1, OF_HUB);
  if (words[verb] === 'merge') return 'merge';
  return words[verb] === 'approve' || (words[verb] === 'review' && after[verb + 1]?.approves) ? 'approve' : null;
}

/** An MCP tool or a GraphQL mutation that merges, or writes a branch. */
const NAMED = /(?<![a-z])(?:merge_?pull_?request|enqueue_?pull_?request|enable_?pull_?request_?auto_?merge|merge_?merge_?request|merge_?branch|create_?commit_?on_?branch|(?:create|update|delete)_?refs?)(?![a-z])/i;
/** Asked with no method, GitHub's own only answers whether it's merged: still the owner's, as it was. */
const MERGE_PATH = /\/(?:pulls|merge_requests)\/[^\s"'/]+\/merge\b/i;

function read(all: string[][]): Landing | null {
  let on: string | null = null;
  for (const words of all) {
    const names = words.map((w) => w.slice(w.lastIndexOf('/') + 1));
    if (!names.some((n) => /^(?:git|gh|glab|curl|wget|https?)$/.test(n))) continue;
    const after: After[] = [];
    for (let i = words.length - 1; i >= 0; i--) after[i] = ofWord(words[i]!, after[i + 1] ?? NOTHING);
    let called = false;
    for (const [i, name] of names.entries()) {
      let found: Landing | null = null;
      if (name === 'git') {
        let at = past(words, i + 1, OF_GIT);
        if (words[at] === 'subtree') at++;
        if (words[at] === 'push' || words[at] === 'send-pack') found = pushes(words, after, at + 1, on);
        else if (words[at] === 'checkout' || words[at] === 'switch') on = goesTo(words, after, at + 1) ?? on;
      } else if (/^(?:gh|glab|curl|wget|https?)$/.test(name)) {
        const at = name === 'gh' || name === 'glab' ? past(words, i + 1, OF_HUB) : -1;
        if (at >= 0 && words[at] !== 'api') found = hub(words, after, at);
        // The first call in a command reads all that follows it.
        else if (!called) (called = true), (found = apiWrites(words.slice(i + 1)) ? 'merge' : null);
      }
      if (found) return found;
    }
  }
  return null;
}

/** This machine's own folders, handed in: your home, and the temporary one. */
export interface Places {
  home: string;
  temp: string;
  /** Whether a project's own packages, from `dir` up, have a program by this name. */
  has?: (dir: string, name: string) => boolean;
}
/** With neither told, `~` is a folder outside every session's, and only the usual temporary ones count. */
export const NO_PLACES: Places = { home: '/~', temp: '/tmp' };

/** The system's own folders for what may go at any time. */
const TEMP = ['/tmp', '/var/tmp', '/private/tmp', '/private/var/tmp', '/var/folders', '/private/var/folders'];
const within = (path: string, dir: string) => path.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

/** Words that may leave what follows them not run, or run more than once: a variable set after one isn't surely set. */
const MAYBE = /^(?:if|then|elif|else|while|until|for|select|case|do|function|\{|!)$/;
/** A value that is one word wherever it's put: a plain path, or options. */
const PLAIN = /^(?:-[a-z]+|~?[\w.+@%/][\w.+@%/-]*)$/i;
type Vars = Map<string, string>;
/** What `mktemp -d` answers, for a variable set to that alone. Told only by its bare name: where mktemp fails it's empty, and `$T/etc` is /etc. */
const MADE = '/tmp/made-by-mktemp';
/** `text` with that in place of `NAME=$(mktemp -d)`, with no place of its own named; as it was when mktemp may be something else. */
export function madeFolders(text: string): string {
  let n = 0;
  const read = text.replace(/(?<![\w$])(\w+)=("?)\$\(mktemp -d(?: -t [\w.-]+)?\)\2(?=[\s;&]|$)/g, (_, name) => (n++, `${name}=${MADE}`));
  return n && n === (text.match(/mktemp/g) ?? []).length && !text.includes(MADE) ? read : text;
}

/** What a word says once the shell has read it; null when that can't be told here. */
function said(raw: string, vars: Vars, quoted: boolean, whole: boolean): string | null {
  if (!/[\\'"`${}~*?[]/.test(raw)) return raw;
  // A quote that never closes: in a sentence drawn after the command it's an apostrophe.
  if (quoted && whole && /["']/.test(raw.replace(/"[^"\n]*"|'[^'\n]*'|\\./g, ''))) return null;
  let told = true;
  const word = (quoted ? raw.replace(/"([^"\n]*)"|'([^'\n]*)'|\\(.)/g, (_, a, b, c) => a ?? b ?? c) : bare(raw)).replace(/\$(?:(\w+)|\{(\w+)\})/g, (_, a, b) => vars.get(a ?? b) ?? ((told = false), ''));
  if (word.includes(MADE) && word !== MADE) return null;
  return !told || /[$`{}\\]/.test(word) || /^~[^/]/.test(word) || /(?:^|\/)\.[*?[]/.test(word) ? null : word;
}

/**
 * It removes a folder and all in it, outside the session's own (`cwd`) and the system's temporary ones: `rm -r` of
 * an absolute path, of one under ~, or of any after a `cd` there. What can't be read is outside too: a variable
 * (but $TMPDIR, and one surely set to a plain path before it), a command's answer, braces, what xargs hands on.
 * `set`: what the rows as drawn set, for where they're read as one line; filled in by the first reading.
 */
function removesIn(all: Command[], text: string, cwd: string | null, whole: boolean, quoted: boolean, set: Vars, places: Places): boolean {
  // Named once without its $: set there, and nowhere read, looped over, added to or taken back.
  let named: Map<string, number> | null = null;
  const once = (name: string) => {
    if (!named) for (const [w] of ((named = new Map()), text.matchAll(/(?<![\w$]|\$\{)[a-z_]\w*/gi))) named.set(w, (named.get(w) ?? 0) + 1);
    return named.get(name) === 1;
  };
  const vars: Vars = new Map(set);
  if (!vars.has('HOME')) vars.set('HOME', '~');
  if (!/(?<![\w$]|\$\{)TMPDIR(?!\w)/.test(text)) vars.set('TMPDIR', '/tmp');
  let at = cwd;
  /** After a `cd` that can't be read, a path is only told when it's absolute. */
  let lost = false;
  let sure = !/\bIFS\b/.test(text);
  const outside = (word: string): boolean => {
    const full = word.replace(/^~(?=\/|$)/, places.home);
    if (!full.startsWith('/') && (lost || at === null)) return lost || /(?:^|\/)\.\.(?:\/|$)/.test(full);
    const path = (full.startsWith('/') ? posix.normalize(full) : posix.join(at!, full)).replace(/(?<=.)\/$/, '');
    return !(cwd !== null && (within(path, cwd) || (!whole && path === cwd))) && ![...TEMP, places.temp].some((dir) => within(path, dir));
  };
  for (const [n, { raw, after, depth }] of all.entries()) {
    sure &&= !raw.some((w) => MAYBE.test(w));
    const sets = /^(?:export|readonly|local|declare)$/.test(raw[0]!) ? raw.slice(1) : raw;
    if (sets.length && sets.every((w) => /^\w+=/.test(w))) {
      for (const w of sets) {
        const name = w.slice(0, w.indexOf('='));
        const value = said(w.slice(name.length + 1), vars, quoted, true);
        // On its own, not only if something else went well, nor in a shell beside this one.
        const runs = sure && depth === 0 && /^[\n;)]*$/.test(after) && !/^(?:&(?!&)|\|(?!\|))/.test(all[n + 1]?.after ?? '');
        if (runs && value && PLAIN.test(value) && once(name)) vars.set(name, value);
        else vars.delete(name);
        if (whole) vars.has(name) ? set.set(name, vars.get(name)!) : set.delete(name);
      }
      continue;
    }
    const first = raw.findIndex((w) => !MAYBE.test(w) && !/^(?:builtin|command)$/.test(w));
    if (/^(?:cd|pushd)$/.test(bare(raw[first] ?? ''))) {
      const to = raw.slice(first + 1).find((w) => !/^-./.test(w));
      const path = to === undefined ? '~' : to === '-' ? null : said(to, vars, quoted, whole);
      if (path === null || path === MADE) lost = true;
      else {
        const full = path.replace(/^~(?=\/|$)/, places.home);
        if (full.startsWith('/')) (at = posix.normalize(full)), (lost = false);
        else if (at !== null) at = posix.join(at, full);
        else lost ||= /(?:^|\/)\.\.(?:\/|$)/.test(full);
      }
    }
    const i = raw.findIndex((w) => /(?:^|[/`])rm$/.test(bare(w)));
    if (i < 0) continue;
    const words = raw.slice(i + 1).map((w) => said(w, vars, quoted, whole));
    if (!words.some((w, k) => (w === null ? /\{[^}]*-/.test(raw[i + 1 + k]!) : /^(?:--recursive|-[a-z]*r[a-z]*)$/i.test(w)))) continue;
    if (raw.slice(0, i).some((w) => /(?:^|\/)(?:xargs|parallel)$/.test(bare(w)))) return true;
    for (const [k, word] of words.entries()) {
      const written = raw[i + 1 + k]!;
      if (/^\d*[<>]/.test(written) || /^\d*[<>]+$/.test(raw[i + k]!)) continue;
      if (word === null) return true;
      if (!word || word.startsWith('-') || (at === cwd && !lost && !/[/~.]/.test(word))) continue;
      if (outside(word)) return true;
    }
  }
  return false;
}
/**
 * The rule a command breaks when it removes what isn't the session's, lands on the trunk, or says yes to what does;
 * null when it does none of it. `whole`: these are the rows as drawn, where the session's own folder is named to be
 * removed, not in a sentence after it. `set`: what they set (`removesIn`).
 */
export function breaks(text: string, cwd: string | null, whole: boolean, set: Vars, places: Places): Landing | 'destructive_rm' | null {
  if (NAMED.test(text) || MERGE_PATH.test(text)) return 'merge';
  const rm = /\brm\b/.test(bare(text));
  if (!rm && !/\b(?:git|gh|glab|curl|wget|https?)\b/.test(bare(text))) return null;
  for (const quoted of [true, false]) {
    // With nothing quoted, both readings are the same one.
    if (!quoted && !/["'\\]/.test(text)) break;
    const all = commands(text, quoted);
    const found = rm && removesIn(all, text, cwd, whole, quoted, set, places) ? 'destructive_rm' : read(all.map((c) => c.raw.map(bare)));
    if (found) return found;
  }
  return null;
}
