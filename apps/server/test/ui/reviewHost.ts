// A disposable host for Review's page tests: a real ah with this checkout's page, a stand-in
// GitHub (`gh` on PATH, pull requests in a JSON file, a real git remote) and a chain of three
// pull requests on it, main ← #1 base ← #2 feat ← #3 docs, made a stack in review.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContextOptions } from 'playwright-core';
import { startAh, cleanup, http, type Ah } from '../helpers.ts';
import { pr, putState, world } from '../reviewWorld.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
export const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));

export type GhPr = { number: number; state: string; isDraft: boolean; baseRefName: string };
export type ReviewHost = {
  ah: Ah;
  browser: Browser;
  stackId: string;
  /** The stand-in GitHub's pull requests, as they are now. */
  prs: () => GhPr[];
  /** What the stand-in GitHub has been asked, one call a line. */
  ghLog: () => string;
  /** What the stand-in agent has been typed (with `agent`). */
  agentInput: () => string;
  /** The stand-in agent's session (with `agent`). */
  agentUid: string | null;
  /** The reviews posted on the stand-in GitHub. */
  reviews: () => { n: number; body: string; comments: { path: string; line: number; body: string }[] }[];
  /** Change what the stand-in GitHub has (its threads, its PRs). */
  gh: (fn: (st: Record<string, any>) => void) => void;
  /** Push a commit to a layer's branch, as its agent would: GitHub's head moves, and the stack syncs. */
  push: (n: number, file: string, text: string) => Promise<void>;
  /** `by`: another browser than the host's own Chromium. */
  open: (options: BrowserContextOptions, hash: string, theme?: string, by?: Browser) => Promise<{ ctx: import('playwright-core').BrowserContext; page: import('playwright-core').Page; errors: string[] }>;
  stop: () => Promise<void>;
};

/**
 * `extra` changes each pull request as GitHub has it. `agent`: an agent session in the
 * checkout (a stand-in that writes what it's sent to `agentInput()`), for sends to go to.
 * `says`: what that agent has said (`asks`: to what), a Claude Code-shaped transcript of one answer; "{stack}" in it
 * is the review's id, "{origin}" the host's address, for an answer that links the review, and
 * "{self}" the agent's own session.
 * `args`: the browser's flags (a fake microphone, for dictation).
 */
export async function reviewHost(extra: (p: Record<string, unknown>) => Record<string, unknown> = (p) => p, opts: { agent?: boolean; says?: string; asks?: string; viewer?: string; args?: string[] } = {}): Promise<ReviewHost> {
  const scratch = mkdtempSync(join(tmpdir(), 'ah-review-ui-'));
  const heard = join(scratch, 'agent-input.txt');
  const agent = join(scratch, 'agent.mjs');
  // What it says, written once the review's id is known (the agent starts after it).
  const saysFile = join(scratch, 'says.txt');
  // Not an agent: it keeps what it's typed, the way a session would read it.
  const says = opts.says
    ? `const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
const id = randomUUID();
const write = (type, n, content) => appendFileSync(join(dir, id + '.jsonl'), JSON.stringify({ type, uuid: type + '-' + n, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content } }) + '\\n');
write('user', 1, ${JSON.stringify(opts.asks ?? 'Where is the fix?')});
write('assistant', 2, [{ type: 'text', text: readFileSync(${JSON.stringify(saysFile)}, 'utf8').replaceAll('{self}', process.env.AH_SESSION_UID ?? '') }]);
`
    : '';
  writeFileSync(agent, `import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';\nimport { join } from 'node:path';\nimport { randomUUID } from 'node:crypto';\n${says}process.stdin.on('data', (d) => appendFileSync(${JSON.stringify(heard)}, d));\nconsole.log('READY');\nsetInterval(() => {}, 1 << 30);\n`);
  const w = await world(scratch);
  w.g('checkout', '-q', '-b', 'base');
  await w.commit('b.ts', 'export const b = 1;\n', 'base');
  const h1 = w.publish('base', 1);
  w.g('checkout', '-q', '-b', 'feat');
  await w.commit('c.ts', 'export const c = () => 1;\n', 'feat');
  const h2 = w.publish('feat', 2);
  w.g('checkout', '-q', '-b', 'docs');
  await w.commit('README.md', '# c\n', 'docs');
  const h3 = w.publish('docs', 3);
  const prs = [pr(1, 'base', 'main', h1, { title: 'Add b' }), pr(2, 'feat', 'base', h2, { title: 'Add c' }), pr(3, 'docs', 'feat', h3, { title: 'Document c' })].map(extra);
  // Who gh is signed in as: the PRs' own author unless said (`viewer`), as reviewing your own work.
  writeFileSync(w.stateFile, JSON.stringify({ prs, threads: [], remote: w.remote, ...(opts.viewer ? { viewer: opts.viewer } : {}) }));

  // A build that's there already (AH_UI_DIST), as the other browser files take it, or its own.
  const dist = process.env.AH_UI_DIST || join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = { AH_DIST: process.env.AH_DIST, PATH: process.env.PATH, AH_GH_STATE: process.env.AH_GH_STATE };
  process.env.AH_DIST = dist;
  process.env.PATH = `${w.bin}:${saved.PATH}`;
  process.env.AH_GH_STATE = w.stateFile;
  let ah: Ah;
  try {
    ah = await startAh({ auth: { mode: 'off' }, projectRoots: [w.local], ...(opts.agent ? { idleAfter: 1, presets: [{ id: 'claude', name: 'Fixer', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude' }] } : {}) });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const made = await http(ah, 'POST', '/api/review/stacks', { body: { root: w.local, pr: 1 } });
  if (made.status !== 200) throw new Error(`stack: ${made.status} ${made.body}`);
  if (opts.says) writeFileSync(saysFile, opts.says.replaceAll('{stack}', made.json().id).replaceAll('{origin}', `http://localhost:${ah.port}`));
  let agentUid: string | null = null;
  if (opts.agent) {
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: w.local, label: 'Fixer' } });
    if (made.status !== 201) throw new Error(`agent: ${made.status} ${made.body}`);
    agentUid = made.json().uid;
  }
  const browser = withoutWorker(await chromium.launch({ executablePath: chrome, args: opts.args }));
  return {
    agentInput: () => (existsSync(heard) ? readFileSync(heard, 'utf8') : ''),
    ah,
    agentUid,
    browser,
    stackId: made.json().id,
    prs: () => JSON.parse(readFileSync(w.stateFile, 'utf8')).prs,
    reviews: () => JSON.parse(readFileSync(w.stateFile, 'utf8')).reviews ?? [],
    ghLog: () => (existsSync(`${w.stateFile}.log`) ? readFileSync(`${w.stateFile}.log`, 'utf8') : ''),
    gh: (fn) => {
      const st = JSON.parse(readFileSync(w.stateFile, 'utf8'));
      fn(st);
      putState(w.stateFile, st);
    },
    push: async (n, file, text) => {
      const st = JSON.parse(readFileSync(w.stateFile, 'utf8'));
      const p = st.prs.find((x: GhPr & { headRefName: string }) => x.number === n);
      w.g('checkout', '-q', p.headRefName);
      await w.commit(file, text, `change ${file}`);
      p.headRefOid = w.publish(p.headRefName, n);
      putState(w.stateFile, st);
      const synced = await http(ah, 'POST', `/api/review/stacks/${made.json().id}/sync`);
      if (synced.status !== 200) throw new Error(`sync: ${synced.status} ${synced.body}`);
    },
    open: async (options, hash, theme = 'light', by = browser) => {
      for (const previous of by.contexts()) await previous.close();
      const ctx = await by.newContext(options);
      const errors: string[] = [];
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript((t) => {
        localStorage.setItem('ah.view', 'gui');
        localStorage.setItem('ah.theme', t);
      }, theme);
      await page.goto(`http://localhost:${ah.port}/#${hash}`, { waitUntil: 'domcontentloaded' });
      return { ctx, page, errors };
    },
    stop: async () => {
      await browser.close();
      await cleanup(ah);
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}

/** Marks a layer reviewed at the head it's at, as its page does. */
export async function markReviewed(ah: Ah, stackId: string, pr: number): Promise<number> {
  const layers = (await http(ah, 'GET', `/api/review/stacks/${stackId}`)).json().layers as { pr: number; current: { headSha: string } | null }[];
  return (await http(ah, 'POST', `/api/review/stacks/${stackId}/layers/${pr}/approve`, { body: { head: layers.find((l) => l.pr === pr)?.current?.headSha } })).status;
}

export const shotsDir = (name: string) => {
  const dir = process.env[name];
  if (dir) mkdirSync(dir, { recursive: true });
  return dir;
};
