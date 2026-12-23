// The page's speed, measured: how much React redraws for a state patch and for a new message,
// and how long the main thread is blocked, in a long conversation (120 turns of markdown, code
// and tables) and the inbox. A disposable host with one shell printing every 0.5 s, so a state
// patch arrives every second or two that changes nothing on the conversation's screen.
//
// Counts come from a stand-in React DevTools hook: each commit counts the components that did
// work in it. The page is built unminified (still React's production build) so components keep
// their names. BUDGET holds the ceilings; each run prints its numbers (AH_SPEED_OUT=<file>
// writes them as JSON), and AH_SPEED_PHONE=1 adds an iPhone at 4× CPU, reported, not budgeted.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { ownPageOnly } from './ownPage.ts';
import { chrome } from './reviewHost.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';

/**
 * What the page may not exceed: the web-speed stack's targets, with room for a shared CI runner
 * (each run prints the real numbers; the PRs quote those). Measured locally at the top of the
 * stack: 18 components per idle patch, 19 per inbox patch, 1 BlockView per message, no long task.
 */
const BUDGET = {
  /** Components one state patch redraws in the idle long conversation (none of its messages changed). */
  idlePatch: 25,
  /** BlockView renders for each message the agent adds. */
  blockViewsPerMessage: 1.2,
  /** Components a state patch redraws in the inbox, the median commit: one of the window's may be the
   *  shared clock's tick (web/clock.ts), which rightly redraws every row's age. */
  inboxPatch: 25,
  /** The longest main-thread task on desktop, in ms: none here, so a ceiling a busy CI runner's
   *  garbage collection stays under, still far below the 66–117 ms of every patch before. */
  longTask: 100,
  /** Writes of the conversation's encrypted copy while a message a second streams in for 10 s: at
   *  most 3 by design (one per 10 s period the window spans, and the copy pending from opening the
   *  page), one more for room; it was 5 and more when it wrote every second. */
  cacheWrites: 4,
};

let ah: Ah;
let browser: Browser;
let scratch: string;
let streamFlag: string;
let uid: string;
const results: Record<string, unknown>[] = [];

before(async () => {
  if (skip) return;
  ownPageOnly('it names the components that draw, so it builds its own page unminified');
  scratch = mkdtempSync(join(tmpdir(), 'ah-speed-'));
  streamFlag = join(scratch, 'stream-on');
  const dist = join(scratch, 'dist');
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--minify', 'false', '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const agent = join(root, 'test/fixtures/long-transcript-agent.js');
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 2, presets: [{ id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${agent} ${streamFlag}`, match: '^node$', feed: 'claude' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'idle-shell');
  for (let i = 1; i <= 8; i++) ah.tmux('new-window', '-t', 'it', '-n', `shell-${i}`);
  // A counter: a screen whose text stops changing reads as idle, and patches stop.
  ah.tmux('new-window', '-t', 'it', '-n', 'busy', "bash -c 'i=0; while true; do i=$((i+1)); echo tick $i; sleep 0.5; done'");
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: join(ah.dir, 'files'), label: 'Long conversation' } });
  assert.equal(made.status, 201, made.body);
  uid = made.json().uid;
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: { uid: string; harnessId?: string }) => w.uid === uid && w.harnessId), 30_000, 'the transcript');
  browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
  if (process.env.AH_SPEED_OUT && results.length) writeFileSync(process.env.AH_SPEED_OUT, JSON.stringify(results, null, 1));
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** Installed before the page's scripts: React finds it and reports every commit to it. */
const HOOK = () => {
  const w = window as unknown as Record<string, unknown>;
  const st = { armed: false, commits: 0, perCommit: [] as number[], byName: {} as Record<string, number>, longTasks: [] as number[], cacheWrites: 0 };
  w.__speed = st;
  // Function, class, forwardRef and simple memo components. Not memo(…, compare)'s own fiber:
  // the component it wraps is its child, counted on its own.
  const COMPONENT = new Set([0, 1, 11, 15]);
  const PERFORMED_WORK = 1;
  type Fiber = { tag: number; flags: number; type: unknown; child: Fiber | null; sibling: Fiber | null };
  const name = (f: Fiber) => {
    const t = f.type as { type?: unknown; render?: unknown; displayName?: string; name?: string } | null;
    const inner = (t?.type ?? t?.render ?? t) as { displayName?: string; name?: string } | null;
    return inner?.displayName || inner?.name || '?';
  };
  let previous = new WeakSet<Fiber>();
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id: number, fiberRoot: { current: Fiber }) {
      // A component rendered in this commit is a fiber the last commit didn't have, with work done.
      const seen = new WeakSet<Fiber>();
      const stack: (Fiber | null)[] = [fiberRoot.current];
      let rendered = 0;
      while (stack.length) {
        const f = stack.pop();
        if (!f) continue;
        seen.add(f);
        if (COMPONENT.has(f.tag) && !previous.has(f) && f.flags & PERFORMED_WORK) {
          rendered++;
          if (st.armed) st.byName[name(f)] = (st.byName[name(f)] ?? 0) + 1;
        }
        stack.push(f.child, f.sibling);
      }
      previous = seen;
      if (!st.armed) return;
      st.commits++;
      st.perCommit.push(rendered);
    },
  };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (st.armed) st.longTasks.push(Math.round(e.duration));
  }).observe({ type: 'longtask' });
  // Writes to this browser's encrypted copy of a conversation (gui/feedCache.ts): each one
  // stringifies and encrypts the newest page.
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    if (st.armed && this.name === 'feeds') st.cacheWrites++;
    return put.apply(this, args);
  };
};

type Run = {
  label: string;
  commits: number;
  medianPerCommit: number;
  maxPerCommit: number;
  maxLongTask: number;
  longTasks: number[];
  domMutations: number;
  added: number;
  cacheWrites: number;
  byName: Record<string, number>;
  top: string;
};

async function measure(label: string, options: BrowserContextOptions, hash: string, ready: string, { secs = 10, stream = false, cpu = 1 } = {}): Promise<Run> {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript(HOOK);
  await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const page = await ctx.newPage();
  if (cpu > 1) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'domcontentloaded' });
  await page.locator(ready).first().waitFor({ timeout: 60_000 });
  // The transcript draws its newest blocks first and the rest in the background: wait until it's all there.
  for (let last = -1, n = 0, end = Date.now() + 60_000; n !== last && Date.now() < end; ) {
    last = n;
    await page.waitForTimeout(1500);
    n = await page.locator('.msg').count();
  }
  await page.waitForTimeout(1000);
  // The agent's streamed messages, one item each in its turn.
  const items = () => page.locator('.turn > [data-seq]').filter({ hasText: 'Streaming update' }).count();
  const before = await items();
  await page.evaluate(() => ((window as unknown as { __speed: { armed: boolean } }).__speed.armed = true));
  if (stream) writeFileSync(streamFlag, '1');
  const domMutations = await page.evaluate(
    (ms) =>
      new Promise<number>((resolve) => {
        let n = 0;
        const mo = new MutationObserver((records) => (n += records.length));
        mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
        setTimeout(() => (mo.disconnect(), resolve(n)), ms);
      }),
    secs * 1000,
  );
  if (stream) rmSync(streamFlag, { force: true });
  const st = await page.evaluate(() => {
    const s = (window as unknown as { __speed: { armed: boolean; commits: number; perCommit: number[]; byName: Record<string, number>; longTasks: number[]; cacheWrites: number } }).__speed;
    s.armed = false;
    return { commits: s.commits, perCommit: s.perCommit, byName: s.byName, longTasks: s.longTasks, cacheWrites: s.cacheWrites };
  });
  const added = (await items()) - before;
  await ctx.close();
  const sorted = [...st.perCommit].sort((a, b) => a - b);
  const run: Run = {
    label,
    commits: st.commits,
    medianPerCommit: sorted[Math.floor(sorted.length / 2)] ?? 0,
    maxPerCommit: sorted.at(-1) ?? 0,
    maxLongTask: Math.max(0, ...st.longTasks),
    longTasks: st.longTasks,
    domMutations,
    added,
    cacheWrites: st.cacheWrites,
    byName: st.byName,
    top: Object.entries(st.byName).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k}×${v}`).join(' '),
  };
  results.push(run);
  console.log(`speed: ${label}: ${run.commits} commits, components per commit median ${run.medianPerCommit} max ${run.maxPerCommit}; long tasks [${run.longTasks.join(', ')}] ms; ${run.domMutations} DOM mutations; ${run.added} items added; ${run.cacheWrites} cache writes; ${run.top}`);
  return run;
}

const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } };
const PHONE = process.env.AH_SPEED_PHONE === '1';

test('desktop: a state patch in an idle long conversation redraws little and blocks nothing long', { skip, timeout: 180_000 }, async () => {
  const run = await measure('desktop conversation, idle', desktop, `#${uid}`, '.msg:visible');
  assert.ok(run.commits >= 3, `state patches arrived (${run.commits} commits)`);
  assert.ok(run.maxPerCommit <= BUDGET.idlePatch, `components per patch: ${run.maxPerCommit} > ${BUDGET.idlePatch} (${run.top})`);
  assert.ok(run.maxLongTask <= BUDGET.longTask, `longest task ${run.maxLongTask} ms > ${BUDGET.longTask} ms`);
});

test('desktop: each new message in a long conversation redraws itself, not the transcript', { skip, timeout: 180_000 }, async () => {
  const run = await measure('desktop conversation, a message a second', desktop, `#${uid}`, '.msg:visible', { stream: true });
  assert.ok(run.added >= 3, `the agent's messages arrived (${run.added})`);
  const perMessage = (run.byName.BlockViewImpl ?? 0) / run.added;
  console.log(`speed: BlockView renders per new message: ${perMessage.toFixed(1)}`);
  assert.ok(perMessage <= BUDGET.blockViewsPerMessage, `BlockView renders per message: ${perMessage.toFixed(1)} > ${BUDGET.blockViewsPerMessage}`);
  assert.ok(run.cacheWrites <= BUDGET.cacheWrites, `the conversation's copy was written ${run.cacheWrites} times in ${run.added} messages`);
  assert.ok(run.maxLongTask <= BUDGET.longTask, `longest task ${run.maxLongTask} ms > ${BUDGET.longTask} ms`);
});

test('desktop: a state patch in the inbox redraws only what changed', { skip, timeout: 180_000 }, async () => {
  const run = await measure('desktop inbox, idle', desktop, '', ':is(.side-session, .rows .row):visible');
  assert.ok(run.commits >= 3, `state patches arrived (${run.commits} commits)`);
  assert.ok(run.medianPerCommit <= BUDGET.inboxPatch, `components per patch: ${run.medianPerCommit} > ${BUDGET.inboxPatch} (${run.top})`);
  assert.ok(run.maxLongTask <= BUDGET.longTask, `longest task ${run.maxLongTask} ms > ${BUDGET.longTask} ms`);
});

test('phone, 4× CPU: the same conversation, idle and streaming (reported)', { skip: skip || (PHONE ? false : 'set AH_SPEED_PHONE=1'), timeout: 240_000 }, async () => {
  await measure('phone 4× CPU conversation, idle', phone, `#${uid}`, '.msg:visible', { cpu: 4 });
  const run = await measure('phone 4× CPU conversation, a message a second', phone, `#${uid}`, '.msg:visible', { cpu: 4, stream: true });
  if (run.added) console.log(`speed: phone BlockView renders per new message: ${((run.byName.BlockViewImpl ?? 0) / run.added).toFixed(1)}`);
});
