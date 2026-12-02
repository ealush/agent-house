// How a layer changes the system, read from its own diff at the head it's pinned to: the
// components it touches, its entry points and interfaces, the dependencies it adds or drops,
// what one changed file now uses from another, where it reaches outside the program, and
// which tests move with it. No model writes any of it: every claim names the lines it comes
// from, and says whether the diff shows it outright or it's a reading of names and paths.
// A port of the app's ArchitectureOverview (apps/ios/Sources/Review/ArchitectureOverview.swift).
import type { FileDiff } from '../patch.ts';

/** A line of the diff a claim stands on: its file, its number there, and whether it was added, removed or is context. */
export type Evidence = { path: string; index: number; number: number | null; side: 'added' | 'removed' | 'context'; text: string };
/** inDiff: the diff shows it (both ends of a use, a line that registers a route). likely: a reading of names and paths, worth checking. */
export type Certainty = 'inDiff' | 'likely';
export type ClaimKind = 'entryPoint' | 'interfaceAdded' | 'interfaceRemoved' | 'uses' | 'staleUse' | 'boundary' | 'testsChanged' | 'untested';
export type Claim = { kind: ClaimKind; text: string; certainty: Certainty; evidence: Evidence[] };
export type Role = 'source' | 'tests' | 'docs' | 'config' | 'migrations' | 'assets';
/** A folder as the repository names it ("src/routes"), with the files it changes there. */
export type Component = { id: string; role: Role; files: string[]; additions: number; deletions: number };
/** A changed file's path, or `module:<name>` for what one imports from outside the layer. */
export type Node = { id: string; label: string; component: string; changed: boolean };
export type Edge = { from: string; to: string; change: 'added' | 'removed' | 'kept'; evidence: Evidence[] };
export type Overview = {
  /** The head it was read at (the diff's `to`): it describes that revision and no other. */
  head: string | null;
  components: Component[];
  nodes: Node[];
  edges: Edge[];
  claims: Claim[];
  /** Files the diff doesn't carry line by line (binary, truncated): counted, not read. */
  unread: number;
  /** Files the layer adds (every line added). */
  newFiles: Set<string>;
};

export const MAX_NODES = 40;
export const MAX_EVIDENCE = 6;

const ext = (path: string) => {
  const name = baseOf(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};
const baseOf = (path: string) => path.split('/').pop() ?? path;
const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
/** Its extension off, as NSString's deletingPathExtension does (".env" keeps its dot). */
const dropExt = (path: string) => {
  const dot = path.lastIndexOf('.');
  return dot > path.lastIndexOf('/') + 1 ? path.slice(0, dot) : path;
};
const JS = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts'];

export const claimsOf = (o: Overview, ...kinds: ClaimKind[]) => o.claims.filter((c) => kinds.includes(c.kind));

/** The graph before the layer (what it removes, and what it leaves) or after it. */
export function graph(o: Overview, after: boolean): { nodes: Node[]; edges: Edge[] } {
  const edges = o.edges.filter((e) => (after ? e.change !== 'removed' : e.change !== 'added'));
  const used = new Set(edges.flatMap((e) => [e.from, e.to]));
  return { nodes: o.nodes.filter((n) => used.has(n.id) || (n.changed && (after || !o.newFiles.has(n.id)))), edges };
}

const evidenceAt = (f: FileDiff, index: number): Evidence => {
  const l = f.lines[index];
  return { path: f.path, index, number: l.n, side: l.kind === 'add' ? 'added' : l.kind === 'del' ? 'removed' : 'context', text: l.text.trim() };
};

export function read(files: FileDiff[], head: string | null): Overview {
  const components = new Map<string, { role: Role; files: string[]; add: number; del: number }>();
  const nodes = new Map<string, Node>();
  const edges = new Map<string, { from: string; to: string; added: Evidence[]; removed: Evidence[]; kept: Evidence[] }>();
  const claims: Claim[] = [];
  const newFiles = new Set<string>();
  let unread = 0;
  const byModule = new Map<string, string>();
  for (const f of files) if (!byModule.has(stem(f.path))) byModule.set(stem(f.path), f.path);
  const defined = new Map<string, { path: string; evidence: Evidence }>();
  const dropped = new Map<string, { path: string; evidence: Evidence }>();
  const boundaries = new Map<string, Evidence[]>();

  for (const file of files) {
    const body = file.lines.filter((l) => l.kind !== 'hunk');
    if (!body.length) unread++;
    if (body.length && body.every((l) => l.kind === 'add')) newFiles.add(file.path);
    const dir = folder(file.path);
    const c = components.get(dir) ?? { role: role(file.path), files: [], add: 0, del: 0 };
    c.files.push(file.path);
    c.add += file.add;
    c.del += file.del;
    components.set(dir, c);
    if (isGenerated(file.path)) continue;
    nodes.set(file.path, { id: file.path, label: baseOf(file.path), component: dir, changed: true });

    file.lines.forEach((line, index) => {
      if (line.kind === 'hunk') return;
      const evidence = evidenceAt(file, index);
      const spec = importSpec(line.text, file.path);
      if (spec) {
        const target = resolve(spec, file.path, byModule);
        if (!nodes.has(target.id)) nodes.set(target.id, target);
        const key = `${file.path}→${target.id}`;
        const e = edges.get(key) ?? { from: file.path, to: target.id, added: [], removed: [], kept: [] };
        (evidence.side === 'added' ? e.added : evidence.side === 'removed' ? e.removed : e.kept).push(evidence);
        edges.set(key, e);
      }
      if (evidence.side === 'context') return;
      const name = definition(line.text, file.path);
      if (name) (evidence.side === 'added' ? defined : dropped).set(name, { path: file.path, evidence });
      if (evidence.side === 'added') {
        const route = entryPoint(line.text);
        if (route) claims.push({ kind: 'entryPoint', text: route, certainty: 'inDiff', evidence: [evidence] });
        const reach = boundary(line.text);
        if (reach) boundaries.set(reach, [...(boundaries.get(reach) ?? []), evidence]);
      }
    });
  }

  const sorted = <T,>(m: Map<string, T>) => [...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // An interface both added and removed in the same layer moved or changed shape.
  for (const [name, def] of sorted(defined)) if (dropped.get(name)?.path !== def.path) claims.push({ kind: 'interfaceAdded', text: `${name} is new in ${baseOf(def.path)}`, certainty: 'inDiff', evidence: [def.evidence] });
  for (const [name, gone] of sorted(dropped)) if (!defined.has(name)) claims.push({ kind: 'interfaceRemoved', text: `${name} is gone from ${baseOf(gone.path)}`, certainty: 'inDiff', evidence: [gone.evidence] });
  // Across files: a changed file's new lines using a name another changed file defines now.
  for (const [name, def] of sorted(defined)) {
    for (const file of files) {
      if (file.path === def.path) continue;
      const uses = file.lines.map((l, i) => [l, i] as const).filter(([l]) => l.kind === 'add' && mentions(l.text, name));
      if (!uses.length) continue;
      claims.push({ kind: 'uses', text: `${baseOf(file.path)} uses ${name} from ${baseOf(def.path)}`, certainty: 'inDiff', evidence: [def.evidence, ...uses.slice(0, MAX_EVIDENCE - 1).map(([, i]) => evidenceAt(file, i))] });
    }
  }
  // A removed name still mentioned elsewhere in what the diff shows: likely left behind.
  for (const [name, gone] of sorted(dropped)) {
    if (defined.has(name)) continue;
    for (const file of files) {
      if (file.path === gone.path) continue;
      const still = file.lines.map((l, i) => [l, i] as const).filter(([l]) => (l.kind === 'add' || l.kind === 'ctx') && mentions(l.text, name));
      if (!still.length) continue;
      claims.push({ kind: 'staleUse', text: `${baseOf(file.path)} still mentions ${name}, which ${baseOf(gone.path)} no longer has`, certainty: 'likely', evidence: [gone.evidence, ...still.slice(0, MAX_EVIDENCE - 1).map(([, i]) => evidenceAt(file, i))] });
    }
  }
  for (const [reach, ev] of sorted(boundaries)) claims.push({ kind: 'boundary', text: `${reach} (${ev.length} new line${ev.length === 1 ? '' : 's'})`, certainty: 'likely', evidence: ev.slice(0, MAX_EVIDENCE) });
  // Tests: the ones that change, and changed source with no test of its own name in the layer.
  const tests = files.filter((f) => role(f.path) === 'tests');
  const firstChange = (f: FileDiff) => {
    const i = f.lines.findIndex((l) => l.kind === 'add' || l.kind === 'del');
    return i < 0 ? [] : [evidenceAt(f, i)];
  };
  for (const t of tests) claims.push({ kind: 'testsChanged', text: `${baseOf(t.path)}: ${t.add} added, ${t.del} removed`, certainty: 'inDiff', evidence: firstChange(t) });
  const testNames = new Set(tests.map((t) => baseName(t.path)));
  for (const f of files) {
    if (role(f.path) !== 'source' || isGenerated(f.path) || f.add + f.del === 0 || testNames.has(baseName(f.path))) continue;
    claims.push({ kind: 'untested', text: `No test named for ${baseOf(f.path)} changes in this layer`, certainty: 'likely', evidence: firstChange(f) });
  }

  const built: Edge[] = [...edges.values()]
    .map((e) => ({ from: e.from, to: e.to, change: (e.kept.length || (e.added.length && e.removed.length) ? 'kept' : e.added.length ? 'added' : 'removed') as Edge['change'], evidence: [...e.added, ...e.removed, ...e.kept].slice(0, MAX_EVIDENCE) }))
    .sort((a, b) => (a.from === b.from ? (a.to < b.to ? -1 : 1) : a.from < b.from ? -1 : 1));
  // A big layer keeps the graph to the files it changes and what most of them use.
  const kept = [...nodes.values()].sort((a, b) => (a.changed === b.changed ? (a.id < b.id ? -1 : 1) : a.changed ? -1 : 1)).slice(0, MAX_NODES);
  const ids = new Set(kept.map((n) => n.id));
  return {
    head,
    components: [...components]
      .map(([id, c]) => ({ id, role: c.role, files: c.files, additions: c.add, deletions: c.del }))
      .sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions) || (a.id < b.id ? -1 : 1)),
    nodes: kept,
    edges: built.filter((e) => ids.has(e.from) && ids.has(e.to)),
    claims,
    unread,
    newFiles,
  };
}

// ---------- reading lines

const first = (text: string, re: RegExp) => re.exec(text)?.[1] ?? null;

/** What an import line brings in: a module name, or a relative path. */
export function importSpec(text: string, path: string): string | null {
  const t = text.trim();
  const e = ext(path);
  if (JS.includes(e)) return first(t, /^(?:import|export)\b.*?\bfrom\s+['"]([^'"]+)['"]/) ?? first(t, /^import\s+['"]([^'"]+)['"]/) ?? first(t, /\brequire\(\s*['"]([^'"]+)['"]\s*\)/);
  if (e === 'swift') return first(t, /^(?:@testable\s+)?import\s+(?:(?:struct|class|enum|protocol|func|typealias)\s+)?([A-Za-z_][\w.]*)/);
  if (e === 'py') return first(t, /^from\s+([\w.]+)\s+import\b/) ?? first(t, /^import\s+([\w.]+)/);
  if (e === 'go') return first(t, /^import\s+"([^"]+)"/) ?? first(t, /^(?:\w+\s+)?"([\w./-]+\/[\w./-]+)"$/);
  if (e === 'rs') return first(t, /^(?:pub\s+)?use\s+([\w:]+)/);
  return null;
}

/** A relative import as the changed file it names, else the module itself. */
export function resolve(spec: string, from: string, modules: Map<string, string>): Node {
  if (spec.startsWith('.')) {
    const stemmed = stem(normalize(`${dirOf(from)}/${spec}`));
    const changed = modules.get(stemmed) ?? modules.get(`${stemmed}/index`);
    if (changed) return { id: changed, label: baseOf(changed), component: folder(changed), changed: true };
    return { id: `module:${stemmed}`, label: baseOf(stemmed), component: folder(stemmed), changed: false };
  }
  return { id: `module:${spec}`, label: spec, component: 'dependencies', changed: false };
}

/** The name a line defines at the top level, as other files would use it. */
export function definition(text: string, path: string): string | null {
  const e = ext(path);
  if (JS.includes(e)) return first(text, /^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|abstract\s+class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/);
  // Top level (no indentation): what the module's other files see.
  if (e === 'swift') return first(text, /^(?:@\w+\s+)*(?:public\s+|open\s+|internal\s+|package\s+)?(?:final\s+)?(?:func|struct|class|enum|protocol|actor|typealias)\s+([A-Za-z_]\w*)/);
  if (e === 'py') return first(text, /^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/);
  if (e === 'go') return first(text, /^func\s+(?:\([^)]*\)\s+)?([A-Z]\w*)/) ?? first(text, /^type\s+([A-Z]\w*)/);
  if (e === 'rs') return first(text, /^pub\s+(?:async\s+)?(?:fn|struct|enum|trait|type)\s+([A-Za-z_]\w*)/);
  return null;
}

/** A line that adds a way in: a route, a command, a program's start. */
export function entryPoint(text: string): string | null {
  // `<router>.post('/path', …)`: a path that starts with "/" (not `map.get('key')`).
  let m = /\b[A-Za-z_$][\w$]*\.(get|post|put|patch|delete|all)\(\s*['"`](\/[^'"`]*)/.exec(text);
  if (m) return `Route ${m[1].toUpperCase()} ${m[2]}`;
  // ah's own `route('POST', /^\/api\/…$/)`.
  m = /\broute\(\s*['"](GET|POST|PUT|PATCH|DELETE)['"]\s*,\s*\/\^?(.+?)\$?\/\s*\)/.exec(text);
  if (m) return `Route ${m[1]} ${m[2].replaceAll('\\/', '/')}`;
  m = /@(Get|Post|Put|Patch|Delete)\(\s*['"]?([^'")]*)/.exec(text);
  if (m) return `Route ${m[1].toUpperCase()} ${m[2]}`;
  m = /\.command\(\s*['"]([\w:-]+)/.exec(text);
  if (m) return `Command ${m[1]}`;
  if (/^\s*(?:public\s+)?(?:static\s+)?func\s+main\s*\(/.test(text) || /^\s*if\s+__name__\s*==\s*['"]__main__['"]/.test(text) || /^\s*@main\b/.test(text)) return 'Program entry';
  return null;
}

const REACHES: [string, RegExp][] = [
  ['Reaches the network', /\b(?:fetch|axios|URLSession|XMLHttpRequest|http\.request|https\.request|requests\.(?:get|post)|WebSocket)\b/],
  ['Reaches a database', /\b(?:prisma\.\w+\.|db\.(?:query|run|exec|prepare|get|all)|SELECT\s|INSERT\s|UPDATE\s+\w+\s+SET|DELETE\s+FROM|\.execute\(|GRDB|sqlite)/],
  ['Reaches the file system', /\b(?:readFile|writeFile|readFileSync|writeFileSync|createWriteStream|FileManager\.default|open\(|rmSync|unlink)\b/],
  ['Starts other processes', /\b(?:execFile|execFileSync|spawn|exec\(|Process\(\)|subprocess\.)/],
];

/** Where a new line reaches outside the program. */
export function boundary(text: string): string | null {
  return REACHES.find(([, re]) => re.test(text))?.[0] ?? null;
}

// ---------- paths

export function folder(path: string): string {
  const parts = dirOf(path).split('/').filter(Boolean);
  return parts.length ? parts.slice(0, 2).join('/') : '(root)';
}

/** Lockfiles, generated outputs, snapshots and baseline files: not hand-authored source code. */
export function isGenerated(path: string): boolean {
  const p = path.toLowerCase();
  const name = baseOf(p);
  if (['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'cargo.lock', 'package.resolved', 'gemfile.lock', 'poetry.lock', 'go.sum', 'llms.txt', 'llms-full.txt'].includes(name)) return true;
  if (name.includes('bundle-size.baseline') || ['.snap', '.min.js', '.min.css', '.pb.go', '.g.dart', '.d.ts'].some((s) => name.endsWith(s)) || name.includes('.generated.')) return true;
  return p.startsWith('dist/') || p.includes('/dist/') || p.startsWith('generated/') || p.includes('/generated/');
}

export function role(path: string): Role {
  const p = path.toLowerCase();
  const name = baseOf(p);
  const e = ext(p);
  if (p.includes('/test/') || p.includes('/tests/') || p.startsWith('test/') || p.startsWith('tests/') || p.includes('__tests__') || name.includes('.test.') || name.includes('.spec.') || name.endsWith('tests.swift') || name.endsWith('_test.go') || name.startsWith('test_')) return 'tests';
  if (p.includes('migration') || p.endsWith('.sql') || name === 'schema.prisma') return 'migrations';
  if (['md', 'mdx', 'txt', 'rst'].includes(e) || p.startsWith('docs/') || name === 'license' || name.startsWith('changelog')) return 'docs';
  if (['json', 'yml', 'yaml', 'toml', 'plist', 'xcconfig', 'lock', 'resolved', 'ini', 'env', 'sum'].includes(e) || name.startsWith('.') || name === 'package.json' || name === 'dockerfile' || name.includes('bundle-size.baseline')) return 'config';
  if (['png', 'jpg', 'jpeg', 'svg', 'gif', 'webp', 'ico', 'pdf', 'woff', 'woff2', 'ttf', 'snap'].includes(e) || isGenerated(path)) return 'assets';
  return 'source';
}

/** A path without its extension (and a test's `.test`/`.spec`), for matching imports and tests. */
export function stem(path: string): string {
  let p = dropExt(path);
  for (const s of ['.test', '.spec', '.d']) if (p.endsWith(s)) p = p.slice(0, -s.length);
  return p;
}

/** A file's name without extension or test markers: users.ts, users.test.ts, UsersTests.swift → users. */
export function baseName(path: string): string {
  let name = baseOf(stem(path)).toLowerCase();
  for (const s of ['tests', 'test', '_test', 'spec']) if (name.endsWith(s) && name.length > s.length) name = name.slice(0, -s.length);
  if (name.startsWith('test_')) name = name.slice(5);
  return name.replace(/^[_.-]+|[_.-]+$/g, '');
}

export function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && out.length) out.pop();
    else out.push(part);
  }
  return out.join('/');
}

export function mentions(text: string, name: string): boolean {
  if (name.length < 3) return false;
  return new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`).test(text);
}

/**
 * Where each node of a dependency graph sits: columns from what nothing here depends on (the
 * entry side) to what everything depends on, rows in each column in a stable order.
 */
export function layout(nodes: string[], edges: { from: string; to: string }[]): Map<string, { column: number; row: number }> {
  const depth = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const e of edges) out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
  // Longest path from the importing side, cycles cut at a node already on the path.
  const visit = (node: string, d: number, path: Set<string>) => {
    if (path.has(node) || d <= (depth.get(node) ?? -1)) return;
    depth.set(node, d);
    for (const next of out.get(node) ?? []) visit(next, d + 1, new Set([...path, node]));
  };
  const imported = new Set(edges.map((e) => e.to));
  for (const n of nodes) if (!imported.has(n)) visit(n, 0, new Set());
  for (const n of nodes) if (!depth.has(n)) visit(n, 0, new Set());
  const spots = new Map<string, { column: number; row: number }>();
  const columns = new Map<number, string[]>();
  for (const n of nodes) columns.set(depth.get(n) ?? 0, [...(columns.get(depth.get(n) ?? 0) ?? []), n]);
  for (const [column, members] of columns) members.sort().forEach((n, row) => spots.set(n, { column, row }));
  return spots;
}
