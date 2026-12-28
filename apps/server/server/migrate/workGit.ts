// git for packing and unpacking a session's unfinished work (pack.ts, unpack.ts): with nothing the
// repository or its owner set up run or written for it, and never a file's name in what it throws.
//
// A path here is a string of its bytes (latin1), as git has it: a name needn't be UTF-8, and a Mac
// spells some differently. `shown` is how a person reads it.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { DomainError } from '../errors.ts';

/** Why work can't go, or didn't: `code` for whoever drives the move, the names beside the message and never in it, since a message is logged. */
export class WorkError extends DomainError {
  constructor(code: string, message: string, paths: string[] = [], more: Record<string, unknown> = {}) {
    super(409, message, code, paths.length ? { paths: paths.slice(0, 50).map(shown), count: paths.length, ...more } : undefined);
  }
}

export const shown = (path: string): string => Buffer.from(path, 'latin1').toString('utf8');
/** The other way: a name as it's read, as git has it here. */
export const asBytes = (path: string): string => Buffer.from(path).toString('latin1');
/** Where `path` is in `root`, as bytes. */
export const at = (root: string, path: string): Buffer => Buffer.concat([Buffer.from(`${root}/`), Buffer.from(path, 'latin1')]);

const QUIET = {
  // A Mac's git reads names back in another form than the disk has.
  'core.precomposeunicode': 'false',
  // Programs a repository's settings would run, and files they'd have git write beside the index.
  'core.hooksPath': '/dev/null',
  'core.fsmonitor': 'false',
  'core.untrackedCache': 'false',
  'core.splitIndex': 'false',
  'submodule.recurse': 'false',
  'gc.auto': '0',
  'maintenance.auto': 'false',
  // Only what's named is reached, and only on this disk.
  'protocol.allow': 'never',
  'protocol.file.allow': 'always',
};
const SETTINGS = Object.entries(QUIET).flatMap(([k, v]) => ['-c', `${k}=${v}`]);
/** What would point git at another repository than the one it's told. */
const ELSEWHERE = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX'];

export type Run = { cwd: string; env?: Record<string, string>; input?: string | Buffer | { file: Buffer }; /** Its output, straight into a file. */ out?: number; /** Only so much of its output: it's stopped there. */ most?: number; ms?: number; /** Exit codes that aren't failures. */ ok?: number[] };

/** Runs git and gives what it wrote, byte for byte. */
export function run(o: Run, ...args: string[]): Promise<Buffer> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ELSEWHERE) delete env[k];
  return new Promise((done, fail) => {
    const p = spawn('git', [...SETTINGS, ...args], {
      cwd: o.cwd,
      env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', ...o.env },
      stdio: ['pipe', o.out ?? 'pipe', 'ignore'],
    });
    const parts: Buffer[] = [];
    const timer = setTimeout(() => p.kill('SIGKILL'), o.ms ?? 5 * 60_000);
    const end = (err: Error | null) => {
      clearTimeout(timer);
      if (err) fail(err);
      else done(o.most === undefined ? Buffer.concat(parts) : Buffer.concat(parts).subarray(0, o.most));
    };
    // What git complains of names files: which command failed is all that's said.
    const failed = (how: string) => new Error(`git ${args.find((a) => !a.startsWith('-'))} ${how}`);
    let size = 0;
    let enough = false;
    p.stdout?.on('data', (d: Buffer) => {
      if (enough) return;
      parts.push(d);
      size += d.length;
      if (o.most === undefined || size < o.most) return;
      enough = true;
      p.kill('SIGKILL');
    });
    p.on('error', () => end(failed("didn't start")));
    p.on('close', (code, signal) => end(enough || code === 0 || (code !== null && o.ok?.includes(code)) ? null : signal === 'SIGXFSZ' ? Object.assign(failed('had no room to write'), { code: 'EFBIG' }) : failed(signal ? `was stopped (${signal})` : `failed (${code})`)));
    p.stdin!.on('error', () => {});
    if (o.input !== undefined && typeof o.input === 'object' && 'file' in o.input) {
      createReadStream(o.input.file)
        .on('error', () => p.kill('SIGKILL'))
        .pipe(p.stdin!);
    } else p.stdin!.end(typeof o.input === 'string' ? Buffer.from(o.input, 'latin1') : o.input);
  });
}

export const text = async (o: Run, ...args: string[]): Promise<string> => (await run(o, ...args)).toString('latin1');
export const line = async (o: Run, ...args: string[]): Promise<string> => (await text(o, ...args)).trim();
export const list = async (o: Run, ...args: string[]): Promise<string[]> => (await text(o, ...args)).split('\0').filter(Boolean);

export async function sha256(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** One file of a tree. */
export type Entry = { mode: string; id: string; path: string; size: number };

export async function entriesOf(o: Run, tree: string): Promise<Entry[]> {
  return (await list(o, 'ls-tree', '-r', '-l', '-z', tree)).map((e) => {
    const tab = e.indexOf('\t');
    const [mode, , id, size] = e.slice(0, tab).split(/ +/);
    return { mode, id, size: Number(size) || 0, path: e.slice(tab + 1) };
  });
}
