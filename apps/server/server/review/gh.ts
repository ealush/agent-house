// GitHub through the `gh` CLI, for stack review. Reads degrade to null or [];
// the few writes (merge, retarget, ready, resolve) throw GhError with gh's own
// words, and only ever run from an explicit action in the page — never from
// the reviewer model.
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { githubLimit, refusalOf, refusedForLimit } from '../githubLimit.ts';

const exec = promisify(execFile);
const GH_TIMEOUT_MS = 30_000;

export class GhError extends Error {}
/** Not asked: GitHub has this host slowed down (server/githubLimit.ts). Says nothing of what was asked about. */
export class GhSlowed extends GhError {}
/** Asked, and no answer came to what was asked. Says nothing of it either. */
export class GhUnread extends GhError {}

const opts = (root: string, timeout: number) => ({
  cwd: root,
  maxBuffer: 32 * 1024 * 1024,
  timeout,
  env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1' },
});
const lastWords = (text: string) => (text.trim().split('\n').filter(Boolean).pop() ?? 'gh failed').replace(/^(?:error|X|!)\s*[:]?\s*/i, '');

/** GitHub's own trouble (a 5xx): it says nothing about the request, and usually passes. */
const serverTrouble = (words: string) => /\bHTTP 5\d\d\b|\b50[234] (?:Bad Gateway|Service Unavailable|Gateway Timeout)\b/i.test(words);
/** Whether running it again can't change anything on GitHub: what's read, never what's written. */
export function isRead(args: string[]): boolean {
  const [cmd, sub] = args;
  if (cmd === 'api') {
    const i = args.findIndex((a) => a === '-X' || a === '--method');
    if (i >= 0 && args[i + 1]?.toUpperCase() !== 'GET') return false;
    if (args[1] === 'graphql') return !args.some((a) => /^query=\s*mutation\b/.test(a));
    return !args.some((a) => a === '-f' || a === '-F' || a === '--field' || a === '--raw-field' || a === '--input');
  }
  if (cmd === 'pr') return ['list', 'view', 'diff', 'checks'].includes(sub);
  if (cmd === 'run') return ['view', 'list'].includes(sub);
  return cmd === 'repo' && sub === 'view';
}
/** How long a read waits before its one more try, after GitHub's own trouble. */
export const ghRetry = { delayMs: 1_500 };

/** A read while GitHub has asked this host to slow down isn't made (server/githubLimit.ts): it says why instead. */
function unlessSlowed(args: string[]): void {
  if (isRead(args) && githubLimit.waiting()) throw new GhSlowed(githubLimit.words()!);
}

/** `synced`: whether a sync makes this read again by itself, which a failure then says. */
async function gh(root: string, args: string[], timeout = GH_TIMEOUT_MS, synced = true): Promise<string> {
  unlessSlowed(args);
  for (let attempt = 0; ; attempt++) {
    try {
      const { stdout } = await exec('gh', args, opts(root, timeout));
      if (isRead(args)) githubLimit.answered();
      return stdout;
    } catch (err) {
      const e = err as { stderr?: string; stdout?: string; message: string; code?: string };
      if (e.code === 'ENOENT') throw new GhError('gh is not installed on this host');
      const words = lastWords(e.stderr || e.stdout || e.message);
      // Refused for a limit: nothing asks again until it may, and this says so rather than "HTTP 403".
      // By its stderr only: what it printed of the repository may name a check "rate limit".
      if (refusedForLimit(e.stderr || e.message)) {
        githubLimit.refused();
        if (isRead(args)) throw new GhSlowed(githubLimit.words()!);
        throw new GhError(`${words} (GitHub's rate limit: check on GitHub whether it went through)`);
      }
      if (!serverTrouble(words)) throw new GhError(words);
      // A read is tried once more; a write isn't, since it may have landed.
      if (attempt === 0 && isRead(args)) {
        await new Promise((r) => setTimeout(r, ghRetry.delayMs));
        continue;
      }
      const code = /\b(5\d\d)\b/.exec(words)?.[1];
      const next = !isRead(args) ? '; check on GitHub whether it went through' : synced ? '; it is asked again at the next sync' : '';
      throw new GhError(`GitHub had trouble answering${code ? ` (HTTP ${code})` : ''}${next}`);
    }
  }
}

/**
 * `gh api` with the HTTP status. The stack endpoints say things with it: 404
 * when stacks are off in a repo, 409 with the merge that's already running.
 */
async function ghApi(root: string, args: string[]): Promise<{ status: number; body: Record<string, unknown> | unknown[] | null }> {
  unlessSlowed(['api', ...args]);
  let out: string;
  try {
    out = (await exec('gh', ['api', '--include', ...args], opts(root, GH_TIMEOUT_MS))).stdout;
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message: string; code?: string };
    if (e.code === 'ENOENT') throw new GhError('gh is not installed on this host');
    if (!e.stdout?.startsWith('HTTP/')) throw new GhError(lastWords(e.stderr || e.stdout || e.message));
    out = e.stdout;
  }
  const status = Number(out.match(/^HTTP\/[\d.]+ (\d{3})/)?.[1] ?? 0);
  const at = out.search(/\r?\n\r?\n/);
  // With its headers, the refusal names its own time.
  const refusal = refusalOf(status, at < 0 ? out : out.slice(0, at), Date.now(), at < 0 ? '' : out.slice(at));
  if (refusal) {
    githubLimit.refused(refusal);
    if (isRead(['api', ...args])) throw new GhSlowed(githubLimit.words()!);
  }
  const text = at < 0 ? '' : out.slice(at).trim();
  let body: Record<string, unknown> | unknown[] | null = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {}
  return { status, body };
}

async function ghJson<T>(root: string, args: string[], synced = true): Promise<T> {
  const out = await gh(root, args, GH_TIMEOUT_MS, synced);
  try {
    return JSON.parse(out) as T;
  } catch {
    throw new GhError('gh returned something that is not JSON');
  }
}

export type MergeMethod = 'merge' | 'squash' | 'rebase';
export type RepoInfo = { repo: string; trunk: string; methods: MergeMethod[] };

export async function repoInfo(root: string): Promise<RepoInfo> {
  const v = await ghJson<{ nameWithOwner?: string; defaultBranchRef?: { name?: string }; mergeCommitAllowed?: boolean; squashMergeAllowed?: boolean; rebaseMergeAllowed?: boolean }>(root, [
    'repo',
    'view',
    '--json',
    'nameWithOwner,defaultBranchRef,mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed',
  ]);
  if (!v.nameWithOwner) throw new GhError('not a GitHub repository');
  const methods: MergeMethod[] = [];
  if (v.mergeCommitAllowed !== false) methods.push('merge');
  if (v.squashMergeAllowed) methods.push('squash');
  if (v.rebaseMergeAllowed) methods.push('rebase');
  return { repo: v.nameWithOwner, trunk: v.defaultBranchRef?.name || 'main', methods };
}

export type Checks = { pass: number; fail: number; pending: number; failing: string[] };
export type CheckRun = { id: number; name: string; status: string; conclusion: string | null; url: string | null; runId: number | null };
export type GhPr = {
  number: number;
  title: string;
  url: string;
  body: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  /** Its branch. A fork's is written as GitHub writes it, `contributor:main`: no branch here can have that name, so it's never taken for one of ours. */
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  baseRefOid: string;
  crossRepo: boolean;
  mergeable: string | null;
  mergeState: string | null;
  author: string;
  checks: Checks;
  additions: number;
  deletions: number;
  updatedAt: string;
  mergedAt: string;
};

const FIELDS = 'number,title,url,body,state,isDraft,headRefName,baseRefName,headRefOid,baseRefOid,isCrossRepository,headRepositoryOwner,mergeable,mergeStateStatus,author,statusCheckRollup,additions,deletions,updatedAt,mergedAt';

/** Check rollup as GitHub reports it: check runs (status + conclusion) and commit statuses (state). */
export function rollup(items: unknown): Checks {
  const c: Checks = { pass: 0, fail: 0, pending: 0, failing: [] };
  if (!Array.isArray(items)) return c;
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const x = it as { name?: string; context?: string; status?: string; conclusion?: string; state?: string };
    const name = x.name || x.context || 'check';
    const verdict = x.conclusion || (x.status && x.status !== 'COMPLETED' ? 'PENDING' : x.state) || 'PENDING';
    if (['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(verdict)) c.pass++;
    else if (['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(verdict)) {
      c.fail++;
      if (c.failing.length < 10) c.failing.push(name);
    } else c.pending++;
  }
  return c;
}

function toPr(v: Record<string, unknown>): GhPr | null {
  if (typeof v.number !== 'number') return null;
  const s = (k: string) => (typeof v[k] === 'string' ? (v[k] as string) : '');
  const state = s('state').toUpperCase();
  const login = (k: string) => String((v[k] as { login?: unknown } | null | undefined)?.login ?? '');
  // One GitHub doesn't say is from here counts as a stranger's.
  const fork = v.isCrossRepository !== false;
  return {
    number: v.number,
    title: s('title'),
    url: s('url'),
    body: s('body'),
    state: state === 'MERGED' ? 'MERGED' : state === 'CLOSED' ? 'CLOSED' : 'OPEN',
    isDraft: v.isDraft === true,
    // A fork that's gone has no owner any more: then its author's name.
    headRefName: fork ? `${login('headRepositoryOwner') || login('author') || 'fork'}:${s('headRefName')}` : s('headRefName'),
    baseRefName: s('baseRefName'),
    headRefOid: s('headRefOid'),
    baseRefOid: s('baseRefOid'),
    crossRepo: fork,
    mergeable: s('mergeable') || null,
    mergeState: s('mergeStateStatus') || null,
    author: login('author'),
    checks: rollup(v.statusCheckRollup),
    additions: typeof v.additions === 'number' ? v.additions : 0,
    deletions: typeof v.deletions === 'number' ? v.deletions : 0,
    updatedAt: s('updatedAt'),
    mergedAt: s('mergedAt'),
  };
}

/** Pull requests in the repo, newest first. */
export async function listPrs(root: string, state: 'open' | 'all' = 'open', limit = 100): Promise<GhPr[]> {
  const raw = await ghJson<unknown[]>(root, ['pr', 'list', '--state', state, '--limit', String(limit), '--json', FIELDS]);
  return (Array.isArray(raw) ? raw : []).map((v) => (v && typeof v === 'object' ? toPr(v as Record<string, unknown>) : null)).filter((p): p is GhPr => !!p);
}

/** One pull request; null when GitHub says that number is none. Throws when it can't say. */
export async function viewPr(root: string, n: number): Promise<GhPr | null> {
  try {
    return toPr(await ghJson<Record<string, unknown>>(root, ['pr', 'view', String(n), '--json', FIELDS], false));
  } catch (err) {
    if (err instanceof GhError && /Could not resolve to a PullRequest|no pull requests found/i.test(err.message)) return null;
    throw err;
  }
}

/**
 * Open a pull request. The head must already be on the remote: this does not
 * push, and it does not prompt. Prints nothing but the URL.
 */
export async function createPr(root: string, head: string, base: string, title: string, body: string): Promise<{ number: number; url: string }> {
  if (!/^[\w./-]{1,200}$/.test(head) || !/^[\w./-]{1,200}$/.test(base) || head.startsWith('-') || base.startsWith('-')) throw new GhError('invalid branch');
  const out = await gh(root, ['pr', 'create', '--head', head, '--base', base, '--title', title.slice(0, 256), '--body', body.slice(0, 60_000)]);
  const url = out.trim().split('\n').filter(Boolean).pop() ?? '';
  const n = Number(/\/pull\/(\d+)\s*$/.exec(url)?.[1]);
  if (!Number.isInteger(n) || n <= 0) throw new GhError('GitHub did not return the pull request');
  return { number: n, url };
}

/**
 * Merge one PR, refusing unless its head is still `headSha`. GitHub checks
 * that at merge time, so a push that lands after the review fails the merge
 * instead of merging code nobody looked at. Never deletes the branch: layers
 * above may still target it until they're retargeted.
 */
export async function mergePr(root: string, n: number, method: MergeMethod, headSha: string): Promise<void> {
  if (!/^[0-9a-f]{40}$/i.test(headSha)) throw new GhError('merge needs the full head commit');
  await gh(root, ['pr', 'merge', String(n), `--${method}`, '--match-head-commit', headSha], 120_000);
}

/** Close a PR on GitHub with an optional comment. Leaves the remote branch intact so nothing is silently lost. */
export async function closePr(root: string, n: number, comment?: string): Promise<void> {
  const args = ['pr', 'close', String(n)];
  if (comment?.trim()) args.push('--comment', comment.trim());
  await gh(root, args, 60_000);
}

// GitHub's own stacks (gh stack, or Stack in the PR page): a line of PRs, each
// on the one below, that GitHub merges bottom-up, retargets and rebases itself.
// Reference: https://github.github.com/gh-stack/reference/rest-api/

export type NativePr = { number: number; open: boolean; merged: boolean; draft: boolean; headRef: string; headSha: string };
/** A stack on GitHub, its PRs bottom to top. `number` is the one GitHub shows. */
export type NativeStack = { number: number; base: string; open: boolean; prs: NativePr[] };

function toStack(v: unknown): NativeStack | null {
  if (!v || typeof v !== 'object') return null;
  const x = v as { number?: unknown; base?: { ref?: unknown }; open?: unknown; pull_requests?: unknown };
  if (typeof x.number !== 'number' || !Array.isArray(x.pull_requests)) return null;
  const prs = x.pull_requests.flatMap((p): NativePr[] => {
    if (!p || typeof p !== 'object') return [];
    const y = p as { number?: unknown; state?: unknown; draft?: unknown; merged_at?: unknown; head?: { ref?: unknown; sha?: unknown } };
    if (typeof y.number !== 'number') return [];
    return [{ number: y.number, open: y.state === 'open', merged: typeof y.merged_at === 'string' && !!y.merged_at, draft: y.draft === true, headRef: String(y.head?.ref ?? ''), headSha: String(y.head?.sha ?? '') }];
  });
  return { number: x.number, base: String(x.base?.ref ?? ''), open: x.open !== false, prs };
}

/** The repo's stacks on GitHub. [] when stacks are off there; null when gh can't say. */
export async function listStacks(root: string, repo: string): Promise<NativeStack[] | null> {
  const out: NativeStack[] = [];
  try {
    for (let page = 1; page <= 5; page++) {
      const r = await ghApi(root, [`repos/${repo}/stacks?per_page=100&page=${page}`]);
      if (r.status === 404) return [];
      if (r.status !== 200 || !Array.isArray(r.body)) return null;
      out.push(...r.body.map(toStack).filter((x): x is NativeStack => !!x));
      if (r.body.length < 100) break;
    }
  } catch {
    return null;
  }
  return out;
}

/**
 * Make a stack on GitHub of PRs, bottom to top, each based on the one before;
 * or put them on top of stack `onto`. GitHub checks the chain.
 */
export async function linkStack(root: string, repo: string, prs: number[], onto: number | null): Promise<NativeStack> {
  const r = await ghApi(root, ['--method', 'POST', onto === null ? `repos/${repo}/stacks` : `repos/${repo}/stacks/${onto}/add`, ...prs.flatMap((n) => ['-F', `pull_requests[]=${n}`])]);
  const b = (r.body && typeof r.body === 'object' && !Array.isArray(r.body) ? r.body : {}) as { message?: unknown; errors?: { message?: unknown }[] };
  if (r.status === 404) throw new GhError(onto === null ? `stacked pull requests are off in ${repo}` : `${repo} has no stack #${onto}`);
  if (r.status >= 400) throw new GhError(String(b.errors?.[0]?.message ?? b.message ?? `GitHub refused the stack (${r.status})`));
  const st = toStack(r.body);
  if (!st) throw new GhError('GitHub answered without the stack');
  return st;
}

export type MergeRequest = { status: 'merged' | 'enqueued' | 'pending'; uuid: string | null; message: string };

function mergeReply(r: { status: number; body: unknown }, what: string): MergeRequest {
  const b = (r.body && typeof r.body === 'object' && !Array.isArray(r.body) ? r.body : {}) as { status?: unknown; message?: unknown; details?: { message?: unknown; uuid?: unknown } };
  const message = String(b.details?.message ?? b.message ?? '');
  if (r.status === 404) throw new GhError(`GitHub has no stack merge for ${what}`);
  if (b.status === 'failed' || (r.status >= 400 && r.status !== 409)) throw new GhError(message || `GitHub refused the merge (${r.status})`);
  const status = b.status === 'merged' || b.status === 'enqueued' ? b.status : 'pending';
  return { status, uuid: typeof b.details?.uuid === 'string' ? b.details.uuid : null, message };
}

/**
 * Ask GitHub to merge a PR of a stack, and with it every unmerged PR under
 * it, all or nothing. GitHub refuses unless the PR's head is still `headSha`.
 * The legacy merge endpoint (gh pr merge) can't merge a stacked PR at all.
 */
export async function requestMerge(root: string, repo: string, n: number, method: MergeMethod, headSha: string): Promise<MergeRequest> {
  if (!/^[0-9a-f]{40}$/i.test(headSha)) throw new GhError('merge needs the full head commit');
  const r = await ghApi(root, ['--method', 'PUT', `repos/${repo}/pulls/${n}/merge-async`, '-f', `merge_method=${method}`, '-f', `sha=${headSha}`]);
  // 409: a merge of this PR is already running, maybe asked for at another head.
  const running = r.status === 409 && r.body && !Array.isArray(r.body) ? (r.body as { details?: { expected_head_sha?: unknown } }).details?.expected_head_sha : null;
  if (typeof running === 'string' && running && running !== headSha) throw new GhError(`a merge of #${n} at ${running.slice(0, 7)} is already running on GitHub`);
  return mergeReply(r, `#${n}`);
}

/**
 * Where a merge request stands; null once GitHub forgot it (after a day). Throws GitHub's reason
 * when it says the merge failed, and GhUnread (or GhSlowed) when it said nothing of it: a merge
 * goes on whether or not its status can be read.
 */
export async function mergeStatus(root: string, repo: string, n: number, uuid: string): Promise<MergeRequest | null> {
  if (!/^[\w-]{8,64}$/.test(uuid)) throw new GhError('invalid merge request id');
  const r = await ghApi(root, [`repos/${repo}/pulls/${n}/merge-async/${uuid}`]).catch((err) => {
    throw err instanceof GhSlowed || !(err instanceof GhError) ? err : new GhUnread(err.message);
  });
  if (r.status === 404) return null;
  const said = r.body && !Array.isArray(r.body) ? r.body : {};
  if (said.status !== 'failed' && (r.status < 200 || r.status >= 300))
    throw new GhUnread(r.status >= 500 || typeof said.message !== 'string' ? `GitHub had trouble answering (HTTP ${r.status})` : said.message);
  return mergeReply(r, `#${n}`);
}

/** Whether a PR waits in its base branch's merge queue; null when gh can't say. */
export async function inMergeQueue(root: string, repo: string, n: number): Promise<boolean | null> {
  const [owner, name] = repo.split('/');
  try {
    const v = await ghJson<{ data?: { repository?: { pullRequest?: { isInMergeQueue?: boolean } } } }>(root, [
      'api',
      'graphql',
      '-f',
      'query=query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){isInMergeQueue}}}',
      '-F',
      `owner=${owner}`,
      '-F',
      `name=${name}`,
      '-F',
      `n=${n}`,
    ]);
    const q = v.data?.repository?.pullRequest?.isInMergeQueue;
    return typeof q === 'boolean' ? q : null;
  } catch {
    return null;
  }
}

/** Whether the gh stack extension is installed here, so agents can be told to use it. */
export async function hasGhStack(root: string): Promise<boolean> {
  try {
    await gh(root, ['stack', '--version'], 10_000);
    return true;
  } catch {
    return false;
  }
}

/** Point a PR at another base branch. */
export async function retarget(root: string, n: number, base: string): Promise<void> {
  await gh(root, ['pr', 'edit', String(n), '--base', base]);
}

/** Take a PR out of draft. */
export async function markReady(root: string, n: number): Promise<void> {
  await gh(root, ['pr', 'ready', String(n)]);
}

/** Detailed check runs on a commit, with workflow run IDs parsed from their Actions URLs. Throws when GitHub can't say: none is an answer of its own. */
export async function checkRuns(root: string, repo: string, sha: string): Promise<CheckRun[]> {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) return [];
  const r = await ghApi(root, [`repos/${repo}/commits/${sha}/check-runs?per_page=100`]);
  const answer = (r.body && !Array.isArray(r.body) ? r.body : {}) as { check_runs?: unknown; message?: unknown };
  if (r.status !== 200) throw new GhError(r.status >= 400 && r.status < 500 && typeof answer.message === 'string' ? answer.message : `GitHub had trouble answering (HTTP ${r.status})`);
  const raw = answer.check_runs;
  if (!Array.isArray(raw)) throw new GhError('GitHub answered without the checks');
  return raw.flatMap((it): CheckRun[] => {
    if (!it || typeof it !== 'object') return [];
    const x = it as { id?: unknown; name?: unknown; status?: unknown; conclusion?: unknown; html_url?: unknown; details_url?: unknown };
    if (typeof x.id !== 'number' || typeof x.name !== 'string') return [];
    const url = typeof x.html_url === 'string' ? x.html_url : typeof x.details_url === 'string' ? x.details_url : null;
    const m = url?.match(/\/actions\/runs\/(\d+)/);
    return [{
      id: x.id,
      name: x.name,
      status: typeof x.status === 'string' ? x.status : 'queued',
      conclusion: typeof x.conclusion === 'string' ? x.conclusion : null,
      url,
      runId: m ? Number(m[1]) : null,
    }];
  });
}

/** Failed log lines for one job, falling back to its workflow run; empty string when unavailable. */
export async function failedRunLog(root: string, runId: number | null, jobId?: number): Promise<string> {
  if (jobId !== undefined && Number.isInteger(jobId) && jobId > 0) {
    try {
      return await gh(root, ['run', 'view', '--job', String(jobId), '--log-failed'], 30_000);
    } catch {}
  }
  if (runId === null) return '';
  if (!Number.isInteger(runId) || runId <= 0) return '';
  try {
    return await gh(root, ['run', 'view', String(runId), '--log-failed'], 30_000);
  } catch {
    return '';
  }
}

/** Rerun only the failed jobs of a GitHub Actions workflow run. */
export async function rerunFailed(root: string, runId: number): Promise<void> {
  if (!Number.isInteger(runId) || runId <= 0) throw new GhError('invalid workflow run');
  await gh(root, ['run', 'rerun', String(runId), '--failed'], 30_000);
}

const KNOWN_FLAKE_PATTERNS = [
  /activities survive a host restart/i,
  /a hook stuck on waiting/i,
  /mobile: real conversation scrolls behind glass/i,
  /timed out waiting for (three active|its transcript|the sign-in)/i,
  /vapid\.json/i,
  /Disk quota exceeded/i,
  /\b(ETIMEDOUT|ECONNRESET|EAI_AGAIN)\b/,
];

/** Pull failing test names, a concise log excerpt, and known-flake signals from `gh run view --log-failed`. */
export function parseFailedLog(raw: string): { tests: string[]; excerpt: string; flaky: boolean } {
  const clean = raw
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .split('\n')
    .map((line) => line.replace(/^[^\t]+\t[^\t]+\t\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, '').trimEnd())
    .filter(Boolean);
  const tests: string[] = [];
  const seen = new Set<string>();
  const add = (t: string) => {
    const s = t.trim().slice(0, 160);
    if (s && !/^failing tests:$/i.test(s) && !seen.has(s) && tests.length < 10) {
      seen.add(s);
      tests.push(s);
    }
  };
  for (const l of clean) {
    const m =
      l.match(/^\s*[✖✗×]\s+(.+?)(?:\s+\([\d.]+m?s\))?$/) ??
      l.match(/^\s*FAIL\s+(.+)$/) ??
      l.match(/Test Case ['"]([^'"]+)['"] failed/i) ??
      l.match(/^\s*not ok \d+\s*-\s*(.+)$/);
    if (m?.[1]) add(m[1]);
  }
  // Prefer lines around failure markers, falling back to the tail of the log.
  const hitIndices: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    if (/[✖✗×]|^\s*FAIL\b|AssertionError|Error:|Test Case .+ failed|^\s*not ok \d+/i.test(clean[i])) hitIndices.push(i);
  }
  let picked: string[];
  if (hitIndices.length) {
    const take = new Set<number>();
    for (const idx of hitIndices.slice(-8)) {
      for (let j = Math.max(0, idx - 1); j <= Math.min(clean.length - 1, idx + 3); j++) take.add(j);
    }
    picked = [...take].sort((a, b) => a - b).map((i) => clean[i]).slice(-40);
  } else {
    picked = clean.slice(-30);
  }
  const excerpt = picked.join('\n').slice(0, 3500);
  const flaky = KNOWN_FLAKE_PATTERNS.some((re) => re.test(excerpt) || tests.some((t) => re.test(t)));
  return { tests, excerpt, flaky };
}

export type ThreadComment = { author: string; body: string; url: string; at: string; bot?: boolean };
export type ReviewThread = { id: string; resolved: boolean; outdated: boolean; path: string | null; line: number | null; startLine: number | null; comments: ThreadComment[] };

const THREADS = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved isOutdated path line startLine comments(first:30){nodes{author{login} body url createdAt}}}}}}}`;

/** Review threads on a PR (people and bots), oldest first. Throws when GitHub can't say: none is an answer of its own. */
export async function reviewThreads(root: string, repo: string, n: number): Promise<ReviewThread[]> {
  const [owner, name] = repo.split('/');
  if (!owner || !name) return [];
  const v = await ghJson<{ data?: { repository?: { pullRequest?: { reviewThreads?: { nodes?: unknown[] } } | null } | null } }>(root, ['api', 'graphql', '-f', `query=${THREADS}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `n=${n}`], false);
  const nodes = v.data?.repository?.pullRequest?.reviewThreads?.nodes;
  if (!nodes) throw new GhError(`GitHub answered without #${n}'s threads`);
  return nodes.flatMap((t) => toThread(t) ?? []);
}

function toThread(t: unknown): ReviewThread | null {
  if (!t || typeof t !== 'object') return null;
  const x = t as { id?: string; isResolved?: boolean; isOutdated?: boolean; path?: string; line?: number; startLine?: number; comments?: { nodes?: unknown[] } };
  if (!x.id) return null;
  const comments = (x.comments?.nodes ?? []).flatMap((c) => {
    if (!c || typeof c !== 'object') return [];
    const y = c as { author?: { login?: string; __typename?: string }; body?: string; url?: string; createdAt?: string };
    return [{ author: y.author?.login ?? 'ghost', body: y.body ?? '', url: y.url ?? '', at: y.createdAt ?? '', ...(y.author?.__typename === 'Bot' ? { bot: true } : {}) }];
  });
  return { id: x.id, resolved: !!x.isResolved, outdated: !!x.isOutdated, path: x.path ?? null, line: x.line ?? null, startLine: x.startLine ?? null, comments };
}

/** An issue or pull request a PR points at: one it closes, or one its description names. */
export type PrRef = { number: number; title: string; url: string; state: string; kind: 'issue' | 'pr'; closes: boolean };
/** One thing that happened on a PR, as GitHub's timeline has it, oldest first. */
export type PrEvent = {
  at: string;
  kind: 'comment' | 'review' | 'commit' | 'force-push' | 'ready' | 'draft' | 'base' | 'merged' | 'closed' | 'reopened' | 'renamed' | 'mention';
  who: string | null;
  bot: boolean;
  text: string;
  body: string;
  url: string | null;
  state: string | null;
  ref: PrRef | null;
};
/** What GitHub knows about a PR beyond its diff: who, when, why, and what was said. */
export type PrContext = {
  title: string;
  url: string;
  body: string;
  draft: boolean;
  state: string;
  author: { login: string; avatar: string | null; bot: boolean };
  createdAt: string;
  updatedAt: string;
  labels: { name: string; color: string }[];
  refs: PrRef[];
  decision: string | null;
  reviews: { who: string; state: string; at: string }[];
  commits: number;
  comments: number;
  threads: { total: number; open: number };
  /** The review threads on its lines, people's and bots', oldest first. */
  discussions: ReviewThread[];
  events: PrEvent[];
  /** Events GitHub had beyond the last 100 it gave. */
  earlier: number;
};

const CONTEXT = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){
number title url body isDraft state createdAt updatedAt reviewDecision
author{__typename login avatarUrl(size:64)}
labels(first:20){nodes{name color}}
closingIssuesReferences(first:10){nodes{number title state url}}
latestReviews(first:20){nodes{author{login} state submittedAt}}
commits{totalCount} comments{totalCount}
reviewThreads(first:100){totalCount nodes{id isResolved isOutdated path line startLine comments(first:20){nodes{author{__typename login} body url createdAt}}}}
timelineItems(last:100,itemTypes:[ISSUE_COMMENT,PULL_REQUEST_REVIEW,PULL_REQUEST_COMMIT,HEAD_REF_FORCE_PUSHED_EVENT,READY_FOR_REVIEW_EVENT,CONVERT_TO_DRAFT_EVENT,BASE_REF_CHANGED_EVENT,MERGED_EVENT,CLOSED_EVENT,REOPENED_EVENT,CROSS_REFERENCED_EVENT,RENAMED_TITLE_EVENT]){totalCount nodes{__typename
... on IssueComment{author{__typename login} body createdAt url}
... on PullRequestReview{author{__typename login} state body submittedAt url}
... on PullRequestCommit{commit{oid messageHeadline committedDate author{name user{login}}}}
... on HeadRefForcePushedEvent{actor{login} createdAt beforeCommit{oid} afterCommit{oid}}
... on ReadyForReviewEvent{actor{login} createdAt}
... on ConvertToDraftEvent{actor{login} createdAt}
... on BaseRefChangedEvent{actor{login} createdAt previousRefName currentRefName}
... on MergedEvent{actor{login} createdAt}
... on ClosedEvent{actor{login} createdAt}
... on ReopenedEvent{actor{login} createdAt}
... on RenamedTitleEvent{actor{login} createdAt previousTitle currentTitle}
... on CrossReferencedEvent{actor{login} createdAt source{__typename ... on PullRequest{number title url state} ... on Issue{number title url state}}}
}}}}}`;

/** Issues and PRs a description names in this repository (#12, or a link to one), in the order it names them. */
export function namedRefs(body: string, repo: string, self: number): number[] {
  const out: number[] = [];
  const esc = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:https://github\\.com/${esc}/(?:issues|pull)/(\\d+))|(?:(?<![\\w/&])(?:${esc})?#(\\d+)\\b)`, 'gi');
  // Code doesn't name issues: skip fenced blocks and inline code.
  const prose = body.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  for (const m of prose.matchAll(re)) {
    const n = Number(m[1] ?? m[2]);
    if (n && n !== self && !out.includes(n)) out.push(n);
  }
  return out;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const login = (v: unknown) => (v && typeof v === 'object' ? str((v as { login?: unknown }).login) : '') || null;
const isBot = (v: unknown) => !!v && typeof v === 'object' && (v as { __typename?: unknown }).__typename === 'Bot';
const short = (sha: unknown) => str(sha).slice(0, 7);

function toRef(v: unknown, closes: boolean): PrRef | null {
  if (!v || typeof v !== 'object') return null;
  const x = v as { __typename?: unknown; number?: unknown; title?: unknown; url?: unknown; state?: unknown };
  if (typeof x.number !== 'number') return null;
  const kind = x.__typename === 'PullRequest' || /\/pull\/\d+$/.test(str(x.url)) ? 'pr' : 'issue';
  return { number: x.number, title: str(x.title), url: str(x.url), state: str(x.state), kind, closes };
}

function toEvent(v: unknown): PrEvent | null {
  if (!v || typeof v !== 'object') return null;
  const x = v as Record<string, unknown>;
  const base = { who: login(x.actor) ?? login(x.author), bot: isBot(x.author), body: '', url: null, state: null, ref: null };
  switch (x.__typename) {
    case 'IssueComment':
      return { ...base, at: str(x.createdAt), kind: 'comment', text: 'commented', body: str(x.body), url: str(x.url) || null };
    case 'PullRequestReview': {
      const state = str(x.state);
      const text = state === 'APPROVED' ? 'approved' : state === 'CHANGES_REQUESTED' ? 'requested changes' : state === 'DISMISSED' ? 'review dismissed' : 'reviewed';
      return { ...base, at: str(x.submittedAt), kind: 'review', text, body: str(x.body), url: str(x.url) || null, state };
    }
    case 'PullRequestCommit': {
      const c = (x.commit ?? {}) as { oid?: unknown; messageHeadline?: unknown; committedDate?: unknown; author?: { name?: unknown; user?: unknown } };
      return { ...base, who: login(c.author?.user) ?? (str(c.author?.name) || null), at: str(c.committedDate), kind: 'commit', text: `committed “${str(c.messageHeadline)}”`, state: short(c.oid) };
    }
    case 'HeadRefForcePushedEvent':
      return { ...base, at: str(x.createdAt), kind: 'force-push', text: `force-pushed ${short((x.beforeCommit as { oid?: unknown })?.oid)} → ${short((x.afterCommit as { oid?: unknown })?.oid)}` };
    case 'ReadyForReviewEvent':
      return { ...base, at: str(x.createdAt), kind: 'ready', text: 'marked it ready for review' };
    case 'ConvertToDraftEvent':
      return { ...base, at: str(x.createdAt), kind: 'draft', text: 'turned it back into a draft' };
    case 'BaseRefChangedEvent':
      return { ...base, at: str(x.createdAt), kind: 'base', text: `changed the base from ${str(x.previousRefName)} to ${str(x.currentRefName)}` };
    case 'MergedEvent':
      return { ...base, at: str(x.createdAt), kind: 'merged', text: 'merged it' };
    case 'ClosedEvent':
      return { ...base, at: str(x.createdAt), kind: 'closed', text: 'closed it' };
    case 'ReopenedEvent':
      return { ...base, at: str(x.createdAt), kind: 'reopened', text: 'reopened it' };
    case 'RenamedTitleEvent':
      return { ...base, at: str(x.createdAt), kind: 'renamed', text: `renamed it from “${str(x.previousTitle)}”` };
    case 'CrossReferencedEvent': {
      const ref = toRef(x.source, false);
      return ref ? { ...base, at: str(x.createdAt), kind: 'mention', text: `mentioned it in #${ref.number}`, ref, url: ref.url } : null;
    }
    default:
      return null;
  }
}

/** A PR's context from GitHub in two reads: the PR with its timeline, then what its description names. null when gh can't say. */
/** A PR's context on GitHub; null when GitHub has no such PR. GitHub failing to answer throws (GhError), so it isn't taken for "nothing to say". */
export async function prContext(root: string, repo: string, n: number): Promise<PrContext | null> {
  const [owner, name] = repo.split('/');
  if (!owner || !name) return null;
  const v = await ghJson<{ data?: { repository?: { pullRequest?: Record<string, unknown> } } }>(root, ['api', 'graphql', '-f', `query=${CONTEXT}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `n=${n}`]);
  const p = v.data?.repository?.pullRequest;
  if (!p) return null;
  const nodes = (k: string) => ((p[k] as { nodes?: unknown[] } | undefined)?.nodes ?? []).filter(Boolean);
  const total = (k: string) => Number((p[k] as { totalCount?: unknown } | undefined)?.totalCount ?? 0);
  const body = str(p.body);
  const refs = nodes('closingIssuesReferences').flatMap((r) => toRef({ ...(r as object), __typename: 'Issue' }, true) ?? []);
  // What the description names besides what it closes: one aliased read for their titles.
  const named = namedRefs(body, repo, n).filter((x) => !refs.some((r) => r.number === x)).slice(0, 12);
  if (named.length) {
    const q = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${named.map((x) => `n${x}:issueOrPullRequest(number:${x}){__typename ... on Issue{number title url state} ... on PullRequest{number title url state}}`).join(' ')}}}`;
    try {
      const v = await ghJson<{ data?: { repository?: Record<string, unknown> } }>(root, ['api', 'graphql', '-f', `query=${q}`, '-F', `owner=${owner}`, '-F', `name=${name}`]);
      for (const x of named) {
        const r = toRef(v.data?.repository?.[`n${x}`], false);
        if (r) refs.push(r);
      }
    } catch {
      // Titles are a nicety: the description still reads without them.
    }
  }
  const author = p.author as { login?: unknown; avatarUrl?: unknown } | undefined;
  const discussions = nodes('reviewThreads').flatMap((t) => toThread(t) ?? []);
  const timeline = nodes('timelineItems');
  const events = timeline
    .flatMap((e) => toEvent(e) ?? [])
    .filter((e) => e.at)
    .sort((a, b) => a.at.localeCompare(b.at));
  return {
    title: str(p.title),
    url: str(p.url),
    body,
    draft: p.isDraft === true,
    state: str(p.state),
    author: { login: str(author?.login) || 'ghost', avatar: str(author?.avatarUrl) || null, bot: isBot(p.author) },
    createdAt: str(p.createdAt),
    updatedAt: str(p.updatedAt),
    labels: nodes('labels').map((l) => ({ name: str((l as { name?: unknown }).name), color: str((l as { color?: unknown }).color) })),
    refs,
    decision: str(p.reviewDecision) || null,
    reviews: nodes('latestReviews').map((r) => ({ who: login((r as { author?: unknown }).author) ?? 'ghost', state: str((r as { state?: unknown }).state), at: str((r as { submittedAt?: unknown }).submittedAt) })),
    commits: total('commits'),
    comments: total('comments'),
    threads: { total: total('reviewThreads'), open: discussions.filter((t) => !t.resolved).length },
    discussions,
    events,
    earlier: Math.max(0, total('timelineItems') - timeline.length),
  };
}

/** The most numbers one read asks GitHub about (an alias each). */
export const KNOWN_PULLS_MAX = 50;

/**
 * Which of `numbers` are pull requests in `repo` (any state): one aliased read. GitHub answers a
 * number that's neither a PR nor an issue with NOT_FOUND beside the rest, and gh then exits 1 with
 * the answer still on stdout, so that's read too. One GitHub refused isn't in it; null when it
 * can't say at all (another error).
 */
export async function pullNumbers(root: string, repo: string, numbers: number[]): Promise<Map<number, boolean> | null> {
  const said = await byNumber<{ __typename?: string }>(root, repo, numbers, 'k', 'issueOrPullRequest', '__typename');
  return said && new Map([...said].map(([n, { value }]) => [n, value?.__typename === 'PullRequest']));
}

/** How a pull request stands now, as a session's words name one. `checks`: null when it has none, 'unknown' when GitHub won't say (a token that may not read them). */
export type PullState = { number: number; title: string; url: string; state: 'open' | 'draft' | 'merged' | 'closed'; checks: 'pass' | 'fail' | 'pending' | 'unknown' | null };

/** GitHub's own verdict over a commit's checks, in the words of the lists (server/scm.ts). */
const VERDICT: Record<string, PullState['checks']> = { SUCCESS: 'pass', FAILURE: 'fail', ERROR: 'fail', PENDING: 'pending', EXPECTED: 'pending' };

/** How `numbers` stand in `repo`, in one read: null for one that's no pull request; one GitHub gave no word on isn't in it. null when it can't say at all. */
export async function pullStates(root: string, repo: string, numbers: number[]): Promise<Map<number, PullState | null> | null> {
  type Said = { title?: string; url?: string; state?: string; isDraft?: boolean; commits?: { nodes?: { commit?: { statusCheckRollup?: { state?: string } | null } }[] } };
  const said = await byNumber<Said>(root, repo, numbers, 'p', 'pullRequest', 'title url state isDraft commits(last:1){nodes{commit{statusCheckRollup{state}}}}');
  if (!said) return null;
  const out = new Map<number, PullState | null>();
  for (const [n, { value: v, partly }] of said) {
    const state = v?.state === 'MERGED' ? 'merged' : v?.state === 'CLOSED' ? 'closed' : v?.isDraft ? 'draft' : 'open';
    const checks = VERDICT[v?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? ''] ?? (partly ? 'unknown' : null);
    out.set(n, v && { number: n, title: v.title ?? '', url: v.url ?? '', state, checks });
  }
  return out;
}

/**
 * One aliased read of `field(number: n) { what }` for each number: null for one that isn't there, `partly`
 * when GitHub refused something of it, and no entry when it refused all of it. null when it can't say at all.
 */
async function byNumber<T>(root: string, repo: string, numbers: number[], alias: string, field: string, what: string): Promise<Map<number, { value: T | null; partly: boolean }> | null> {
  const [owner, name] = repo.split('/');
  const ns = [...new Set(numbers)].filter((n) => Number.isInteger(n) && n > 0 && n < 10_000_000).slice(0, KNOWN_PULLS_MAX);
  if (!owner || !name || !ns.length) return ns.length ? null : new Map();
  const q = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${ns.map((n) => `${alias}${n}:${field}(number:${n}){${what}}`).join(' ')}}}`;
  if (githubLimit.waiting()) return null;
  let out: string;
  try {
    out = (await exec('gh', ['api', 'graphql', '-f', `query=${q}`, '-F', `owner=${owner}`, '-F', `name=${name}`], opts(root, GH_TIMEOUT_MS))).stdout;
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    out = e.stdout ?? '';
    // In words, or as GraphQL says it: `errors: [{ type: "RATE_LIMITED" }]`.
    if (refusedForLimit(e.stderr ?? '') || /"type":\s*"RATE_LIMITED"/.test(out)) githubLimit.refused();
  }
  let v: { data?: { repository?: Record<string, T | null> | null }; errors?: { type?: string; path?: (string | number)[] }[] };
  try {
    v = JSON.parse(out);
  } catch {
    return null;
  }
  const repoData = v.data?.repository;
  // A refusal says which answer it's about; one that doesn't is about them all.
  const refused = (v.errors ?? []).filter((e) => e.type !== 'NOT_FOUND').map((e) => e.path?.[1]);
  if (!repoData || refused.includes(undefined)) return null;
  const said = new Map<number, { value: T | null; partly: boolean }>();
  for (const n of ns) {
    const value = repoData[`${alias}${n}`] ?? null;
    const partly = refused.includes(`${alias}${n}`);
    if (value || !partly) said.set(n, { value, partly });
  }
  return said;
}

export type ReviewComment = { path: string; line: number; startLine: number | null; body: string };

const viewers = new Map<string, string | null>();
/** Who gh is signed in as on this host, asked once: a review on your own PR can only comment. */
export async function ghViewer(root: string): Promise<string | null> {
  if (viewers.has(root)) return viewers.get(root)!;
  const login = await gh(root, ['api', 'user', '--jq', '.login']).then((s) => s.trim() || null, () => null);
  if (login) viewers.set(root, login);
  return login;
}

/**
 * Which of a repository's pull requests a session here may call its own: one from this repository, or from a fork of
 * the account gh is signed in with, which is how you work on somebody else's project. Nobody else's, whatever its
 * branch is called. Only for what's shown of a session: in Review's orders a fork is a fork, yours too.
 */
export async function yours(root: string, prs: unknown[]): Promise<(pr: unknown) => boolean> {
  type Pr = { isCrossRepository?: unknown; headRepositoryOwner?: { login?: unknown } | null } | null;
  const here = (p: unknown) => (p as Pr)?.isCrossRepository === false;
  const owner = (p: unknown) => String((p as Pr)?.headRepositoryOwner?.login ?? '').toLowerCase();
  const login = prs.some((p) => !here(p) && owner(p)) ? (await ghViewer(root))?.toLowerCase() : null;
  return (p) => here(p) || (!!login && owner(p) === login);
}

/** A posted review: where it reads on GitHub. `refused` when GitHub wouldn't place its line comments (they're not in its diff). */
export type PostedReview = { url: string | null } | { refused: string };

/**
 * Post a review on a PR at `commitId`, its comments on their lines. Always a comment
 * review: GitHub refuses "request changes" on a PR of your own, which these mostly are.
 * Throws GhError when GitHub refuses the review itself.
 */
/** What a review says of the PR as a whole: GitHub refuses the last two on your own PR. */
export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';

export async function postReview(root: string, repo: string, n: number, review: { commitId: string; body: string; comments: ReviewComment[]; event?: ReviewEvent }): Promise<PostedReview> {
  if (!/^[0-9a-f]{40}$/i.test(review.commitId)) throw new GhError('a review needs the full commit');
  const payload = {
    commit_id: review.commitId,
    event: review.event ?? 'COMMENT',
    body: review.body,
    comments: review.comments.map((c) => ({ path: c.path, line: c.line, side: 'RIGHT', ...(c.startLine && c.startLine < c.line ? { start_line: c.startLine, start_side: 'RIGHT' } : {}), body: c.body })),
  };
  // The comments are an array of objects, which gh's -f flags can't say: the body goes as a file.
  const dir = await mkdtemp(join(tmpdir(), 'ah-review-post-'));
  try {
    const file = join(dir, 'review.json');
    await writeFile(file, JSON.stringify(payload));
    const r = await ghApi(root, ['--method', 'POST', `repos/${repo}/pulls/${n}/reviews`, '--input', file]);
    const b = (r.body && !Array.isArray(r.body) ? r.body : {}) as { html_url?: unknown; message?: unknown; errors?: unknown };
    const words = [typeof b.message === 'string' ? b.message : '', ...(Array.isArray(b.errors) ? b.errors.map((e) => (typeof e === 'string' ? e : String((e as { message?: unknown })?.message ?? ''))) : [])].filter(Boolean).join(': ');
    if (r.status === 422 && payload.comments.length) return { refused: words || 'GitHub could not place the line comments' };
    if (r.status < 200 || r.status >= 300) throw new GhError(words || `GitHub refused the review (${r.status})`);
    return { url: typeof b.html_url === 'string' ? b.html_url : null };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Reply to a review thread (when there's something to say), then resolve it. */
export async function replyAndResolve(root: string, threadId: string, body: string): Promise<void> {
  if (!/^[\w=-]{4,200}$/.test(threadId)) throw new GhError('invalid thread id');
  if (body.trim()) {
    await gh(root, [
      'api',
      'graphql',
      '-f',
      'query=mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}',
      '-f',
      `id=${threadId}`,
      '-f',
      `body=${body.trim()}`,
    ]);
  }
  await gh(root, ['api', 'graphql', '-f', 'query=mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}', '-f', `id=${threadId}`]);
}

// ---------- images in GitHub's markdown

export type GhImage = { type: string; body: Buffer };
export type ImageSource = { kind: 'file'; repo: string; parts: string[] } | { kind: 'upload'; url: string };

const IMAGE_MAX = 10 * 1024 * 1024;
const EXT_TYPE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml' };
const NAME = /^[\w.-]{1,100}$/;

/**
 * Where an image in a PR description or review comment lives on GitHub: a file
 * in a repo (`github.com/o/r/blob/<ref>/<path>?raw=true`, `/raw/`, or
 * raw.githubusercontent.com), or an upload (user-attachments, user-images).
 * Anything else isn't GitHub's, and ah doesn't fetch it.
 */
export function imageSource(src: string): ImageSource | null {
  let u: URL;
  try {
    u = new URL(src);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const seg = u.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  if (seg.some((s) => s === '..' || s === '.' || /[/\\\0]/.test(s))) return null;
  if (u.hostname === 'github.com') {
    if (seg[0] === 'user-attachments' && seg[1] === 'assets' && seg.length === 3) return { kind: 'upload', url: u.href };
    if (seg.length >= 5 && NAME.test(seg[0]) && NAME.test(seg[1]) && seg[2] === 'assets') return { kind: 'upload', url: u.href };
    if (seg.length >= 5 && NAME.test(seg[0]) && NAME.test(seg[1]) && (seg[2] === 'blob' || seg[2] === 'raw')) return { kind: 'file', repo: `${seg[0]}/${seg[1]}`, parts: seg.slice(3) };
    return null;
  }
  if (u.hostname === 'raw.githubusercontent.com' && seg.length >= 4 && NAME.test(seg[0]) && NAME.test(seg[1])) {
    const rest = seg.slice(2);
    return { kind: 'file', repo: `${seg[0]}/${seg[1]}`, parts: rest[0] === 'refs' && rest[1] === 'heads' ? rest.slice(2) : rest };
  }
  if (u.hostname === 'user-images.githubusercontent.com' || u.hostname === 'private-user-images.githubusercontent.com') return { kind: 'upload', url: u.href };
  return null;
}

function imageType(name: string, body: Buffer): string | null {
  const ext = EXT_TYPE[name.split('.').pop()?.toLowerCase() ?? ''];
  if (ext) return ext;
  if (body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (body[0] === 0xff && body[1] === 0xd8) return 'image/jpeg';
  if (body.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (body.subarray(0, 4).toString('latin1') === 'RIFF' && body.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

let token: { value: string; at: number } | null = null;
async function ghToken(root: string): Promise<string | null> {
  if (token && Date.now() - token.at < 10 * 60_000) return token.value;
  const value = (await gh(root, ['auth', 'token']).catch(() => '')).trim();
  token = value ? { value, at: Date.now() } : null;
  return value || null;
}

/**
 * An image from GitHub's markdown, read with this host's `gh` login, for a page
 * that only loads images from ah. A file comes through the contents API (a ref
 * with slashes is tried a segment at a time); an upload is fetched with gh's
 * token, which isn't sent on past GitHub (fetch drops it on a cross-origin
 * redirect). Null when it isn't GitHub's, isn't an image, or can't be read.
 */
export async function ghImage(root: string, src: string): Promise<GhImage | null> {
  const where = imageSource(src);
  if (!where) return null;
  // A picture is read by the host itself as the page draws: not while GitHub has it slowed down.
  if (githubLimit.waiting()) return null;
  if (where.kind === 'file') {
    for (let i = 1; i < Math.min(where.parts.length, 5); i++) {
      const ref = where.parts.slice(0, i).join('/');
      const path = where.parts.slice(i).map(encodeURIComponent).join('/');
      try {
        const { stdout } = await exec('gh', ['api', '-H', 'Accept: application/vnd.github.raw', `repos/${where.repo}/contents/${path}?ref=${encodeURIComponent(ref)}`], { ...opts(root, GH_TIMEOUT_MS), encoding: 'buffer', maxBuffer: IMAGE_MAX });
        const type = imageType(where.parts.at(-1)!, stdout);
        return type ? { type, body: stdout } : null;
      } catch (err) {
        if ((err as { code?: string }).code === 'ENOENT') throw new GhError('gh is not installed on this host');
        if (refusedForLimit(String((err as { stderr?: unknown }).stderr ?? ''))) {
          githubLimit.refused();
          return null;
        }
      }
    }
    return null;
  }
  const t = await ghToken(root);
  try {
    const r = await fetch(where.url, { headers: t ? { authorization: `token ${t}` } : {}, signal: AbortSignal.timeout(GH_TIMEOUT_MS) });
    const refusal = refusalOf(r.status, [...r.headers].map(([k, v]) => `${k}: ${v}`).join('\n'), Date.now());
    if (refusal) githubLimit.refused(refusal);
    const type = (r.headers.get('content-type') ?? '').split(';')[0].trim();
    if (!r.ok || !/^image\//.test(type) || Number(r.headers.get('content-length') ?? 0) > IMAGE_MAX) return null;
    const body = Buffer.from(await r.arrayBuffer());
    return body.length > IMAGE_MAX ? null : { type, body };
  } catch {
    return null;
  }
}
