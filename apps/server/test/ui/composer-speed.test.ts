// The composer's speed, measured (web parity stack 4: "as snappy as the app's"): in a long
// conversation (120 turns of markdown, code and tables), how long from a key to the next painted
// frame, and from a paste, a chip, an @ or / list, an attached file, to its frame; which components
// draw per keystroke (never the feed or the session); no long task while typing. Desktop is held
// to BUDGET; a phone at 4× CPU is held to PHONE_BUDGET.
//
// A key's latency is its event's timeStamp to the first task after the next frame (a
// requestAnimationFrame, then a message): the event's handlers, React's render and commit, style,
// layout and paint, as a person sees it. That includes the wait for the frame clock: a key just
// after a frame waits up to 16.7 ms with the page idle, however quick the page is, and a busy runner
// has more such keys. So the 95th percentile is judged on the key's work, that wait left out; the
// whole time is judged at its median (work put off into the wait shows there) and its slowest. The words
// are typed three times, and a pause of the runner is told from the page's work (keyRounds.ts). Component counts come from a stand-in React DevTools hook
// on an unminified build (React's production build still), as test/ui/speed.test.ts does.
// 4× CPU is a slower phone on a slower runner: over GitHub's a plain key took 7 to 26 ms there, and a new
// line 22 to 68. So a new line is judged by what it would take on the usual one (newLineScale.ts, which
// says what that catches). A change that slows keys and lines alike doesn't show in it: the keys' own
// limits are for that.
// AH_COMPOSER_SPEED_OUT=<file> writes the numbers as JSON.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { ownPageOnly } from './ownPage.ts';
import { keysOver, ownLongTask, type KeyReading } from './keyRounds.ts';
import { newLineThere, PHONE_NEW_LINE } from './newLineScale.ts';
import { chrome } from './reviewHost.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';

/** Ceilings, ms (and components), with room for a shared CI runner; each run prints the real numbers. */
const BUDGET = {
  /** A key's work (its events handled, its frame drawn), the 95th percentile; and a key to its painted frame, the median. Room left in a 60 Hz frame. */
  key: 12,
  /** The slowest key of all; and the most of the processor's time the page may use at any one. */
  keyMax: 33,
  /** Components one keystroke draws: the box (and the send button when it turns on), not its tray, chips, tiles or settings. */
  componentsPerKey: 3,
  /** An @ or / to its list on screen (a list from the host: a round trip to it). The @'s is the median of FILES: one alone is at the mercy of a pause, of the page or of the host. */
  suggest: 100,
  /** A chip added from elsewhere (a message's menu) to its frame, the median of CHIPS: one alone is at the mercy of whatever else a shared runner does in its moment (CI's are mostly 25–35 ms, now and then past 50). */
  chip: 50,
  /** 5,000 pasted characters to their frame (a chip). */
  paste: 50,
  /** A picked file to its tile. */
  attach: 100,
  /** A line more in the box to its frame, the median of seven: two frames (measured 8–10 ms; a busy runner doubles it). */
  grow: 33,
  /** The longest main-thread task while typing. */
  longTask: 50,
};
/** A phone at 4× CPU: what a mid-range phone feels. */
const PHONE_BUDGET = { key: 50, keyMax: 100, componentsPerKey: 3, suggest: 200, chip: 120, paste: 120, attach: 250, grow: PHONE_NEW_LINE, longTask: 100 };
/** What is typed, and how often: an odd number (keyRounds.ts). */
const WORDS = 'Please refactor the ranking so the inbox stays quick while typing';
const ROUNDS = 3;
/** Chips timed, each its own quote (the same one twice is one chip). */
const CHIPS = 5;
/** What's looked for with @, each once: the page keeps an answer for half a minute, and that one wouldn't ask the host. */
const FILES = ['src/', 'READ', 'pack', 'feed', 'comp'];
/** Never drawn by a keystroke: the conversation and the screen around the box. */
const NOT_PER_KEY = ['GuiSurface', 'BlockViewImpl', 'Session', 'App', 'Workspace', 'MessageRail', 'Sidebar', 'ItemView', 'Markdown'];

let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;
const results: Record<string, unknown>[] = [];

before(async () => {
  if (skip) return;
  ownPageOnly('it names the components a key draws, so it builds its own page unminified');
  scratch = mkdtempSync(join(tmpdir(), 'ah-cspeed-'));
  const dist = join(scratch, 'dist');
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--minify', 'false', '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const agent = join(root, 'test/fixtures/long-transcript-agent.js');
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 2, presets: [{ id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  // Files for @ to find.
  const files = join(ah.dir, 'files', 'project');
  mkdirSync(join(files, 'src'), { recursive: true });
  for (const name of ['README.md', 'package.json', 'src/main.ts', 'src/composer.ts', 'src/feed.ts']) writeFileSync(join(files, name), `// ${name}\n`);
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: files, label: 'Long conversation' } });
  assert.equal(made.status, 201, made.body);
  uid = made.json().uid;
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: { uid: string; harnessId?: string; status: string }) => w.uid === uid && w.harnessId && w.status !== 'busy'), 30_000, 'the transcript');
  browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
  if (process.env.AH_COMPOSER_SPEED_OUT && results.length) writeFileSync(process.env.AH_COMPOSER_SPEED_OUT, JSON.stringify(results, null, 1));
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** Before the page's scripts: commits and the components in each (speed.test.ts's hook), long tasks, and frames after events. */
const HOOK = (count: boolean) => {
  const w = window as unknown as Record<string, unknown>;
  const st = { armed: false, perCommit: [] as number[], byName: {} as Record<string, number>, longTasks: [] as number[], told: 0 };
  w.__cspeed = st;
  const COMPONENT = new Set([0, 1, 11, 15]);
  type Fiber = { tag: number; flags: number; type: unknown; child: Fiber | null; sibling: Fiber | null };
  const name = (f: Fiber) => {
    const t = f.type as { type?: unknown; render?: unknown; displayName?: string; name?: string } | null;
    const inner = (t?.type ?? t?.render ?? t) as { displayName?: string; name?: string } | null;
    return inner?.displayName || inner?.name || '?';
  };
  let previous = new WeakSet<Fiber>();
  // Counting walks the whole tree each commit, which is slow itself: only on the page that counts, never the one timed.
  if (count) w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id: number, fiberRoot: { current: Fiber }) {
      const seen = new WeakSet<Fiber>();
      const stack: (Fiber | null)[] = [fiberRoot.current];
      let rendered = 0;
      while (stack.length) {
        const f = stack.pop();
        if (!f) continue;
        seen.add(f);
        if (COMPONENT.has(f.tag) && !previous.has(f) && f.flags & 1) {
          rendered++;
          if (st.armed) st.byName[name(f)] = (st.byName[name(f)] ?? 0) + 1;
        }
        stack.push(f.child, f.sibling);
      }
      previous = seen;
      if (st.armed) st.perCommit.push(rendered);
    },
  };
  // What the host tells of its own accord (a session at work, its count of checkouts) draws the page, and isn't the key's doing.
  const Source = window.EventSource;
  if (count) window.EventSource = class extends Source {
    constructor(url: string | URL, init?: EventSourceInit) {
      super(url, init);
      for (const t of ['state', 'patch']) super.addEventListener(t, () => { if (st.armed) st.told++; });
    }
  };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (st.armed) st.longTasks.push(Math.round(e.duration));
  }).observe({ type: 'longtask' });
  /** Resolves with ms from `since` to the first task after the next frame is painted. */
  w.__afterFrame = (since: number) =>
    new Promise<number>((resolve) =>
      requestAnimationFrame(() => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => resolve(performance.now() - since);
        ch.port2.postMessage(0);
      }),
    );
  // Every key's latency, from its event (the platform's timestamp) to its frame, and how much of it was work.
  const keys: Key[] = [];
  w.__keys = keys;
  addEventListener(
    'keydown',
    (e) => {
      // Shift is no key of its own: Shift+Enter is one line, not two.
      if (!st.armed || e.key === 'Shift') return;
      // Handled once React has committed, in a microtask of the input event (its listener is below the window's).
      let handled = 0;
      let frame = 0;
      addEventListener('input', () => queueMicrotask(() => (handled = performance.now())), { once: true });
      requestAnimationFrame(() => (frame = performance.now()));
      void (w.__afterFrame as (s: number) => Promise<number>)(e.timeStamp).then((ms) => keys.push({ ms, work: ms - (handled ? Math.max(0, frame - handled) : 0) }));
    },
    true,
  );
};

/** A key: ms to its painted frame, and the work in it (without the wait for the frame). */
type Key = { ms: number; work: number };
type Speed = { __cspeed: { armed: boolean; perCommit: number[]; byName: Record<string, number>; longTasks: number[]; told: number }; __keys: Key[]; __afterFrame: (since: number) => Promise<number> };

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((s.length * p) / 100))] : 0;
};
const r1 = (n: number) => Math.round(n * 10) / 10;

async function openLong(options: BrowserContextOptions, cpu: number, count = false) {
  const ctx = await browser.newContext(options);
  // It counts what the host says at the page's EventSource.
  if (count) await overHttp(ctx);
  await ctx.addInitScript(HOOK, count);
  await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '' } });
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.msg:visible').first().waitFor({ timeout: 60_000 });
  // All of the transcript drawn (the newest first, the rest in the background).
  for (let last = -1, n = 0, end = Date.now() + 60_000; n !== last && Date.now() < end; ) {
    last = n;
    await page.waitForTimeout(1500);
    n = await page.locator('.msg').count();
  }
  if (cpu > 1) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: cpu });
  await page.waitForTimeout(1000);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.click();
  return { ctx, page, box, errors };
}

const arm = (page: Page) => page.evaluate(() => {
  const w = window as unknown as Speed;
  Object.assign(w.__cspeed, { armed: true, perCommit: [], byName: {}, longTasks: [], told: 0 });
  w.__keys.length = 0;
});
const disarm = (page: Page) => page.evaluate(() => {
  const w = window as unknown as Speed;
  w.__cspeed.armed = false;
  return { ...w.__cspeed, keys: [...w.__keys] };
});

/** The processor's time the page's main thread has used since the last call, ms. What stops the page from outside isn't in it. */
async function processorTime(page: Page): Promise<() => Promise<number>> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
  let was = 0;
  return async () => {
    const now = (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')!.value * 1000;
    const used = now - was;
    was = now;
    return used;
  };
}

type Action = 'at' | 'slash' | 'chip' | 'paste';

/** From an action in the page to the frame that shows its result, ms. `what`: the file looked for (at), the session (chip). (The page's CSP allows no eval: each is named here.) */
async function timed(page: Page, action: Action, what: string, n = 0): Promise<number> {
  return page.evaluate(
    ([action, what, n]) =>
      new Promise<number>((resolve, reject) => {
        const w = window as unknown as Speed;
        const el = document.querySelector<HTMLTextAreaElement>('textarea[aria-label=Message]')!;
        const type = (text: string) => {
          el.focus();
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
          el.setSelectionRange(text.length, text.length);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const quotes = document.querySelectorAll('.snippet.quote').length;
        const ready = {
          at: () => !!document.querySelector('[role=listbox] [role=option]'),
          slash: () => !!document.querySelector('[role=listbox] [role=option]'),
          chip: () => document.querySelectorAll('.snippet.quote').length > quotes,
          paste: () => !!document.querySelector('.snippet.tile'),
        }[action];
        const t0 = performance.now();
        if (action === 'at') type(`Read @${what}`);
        else if (action === 'slash') type('/');
        else if (action === 'chip') window.dispatchEvent(new CustomEvent('ah:snippet', { detail: { uid: what, kind: 'quote', body: `Step ${n + 3} is done.` } }));
        else {
          const d = new DataTransfer();
          d.setData('text/plain', `${'x'.repeat(4990)}\nthe end`);
          el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
        }
        const poll = () => {
          if (ready()) return void w.__afterFrame(t0).then(resolve);
          if (performance.now() - t0 > 5000) return reject(new Error(`never: ${action}`));
          requestAnimationFrame(poll);
        };
        poll();
      }),
    [action, what, n] as const,
  );
}

async function run(label: string, options: BrowserContextOptions, cpu: number, budget: typeof BUDGET) {
  // What a keystroke draws, counted on a page of its own.
  const counted = await openLong(options, cpu, true);
  // In a stretch the host said nothing in. Typing that made it say something would have it in every one, and fail.
  let counts!: Awaited<ReturnType<typeof disarm>>;
  for (let n = 0; n < 5; n++) {
    if (n > 0) {
      await counted.box.fill('');
      await counted.page.waitForTimeout(3000);
    }
    await arm(counted.page);
    await counted.page.keyboard.type('Please refactor the ranking', { delay: 60 });
    await counted.page.waitForTimeout(500);
    counts = await disarm(counted.page);
    if (!counts.told) break;
  }
  await counted.ctx.close();
  assert.deepEqual(counted.errors, []);
  const { ctx, page, box, errors } = await openLong(options, cpu);
  const used = await processorTime(page);
  // Typing: a sentence, a key every 60 ms as a quick typist, and again.
  const rounds: KeyReading[][] = [];
  const typingLong: number[] = [];
  for (let n = 0; n < ROUNDS; n++) {
    await box.fill('');
    await page.waitForTimeout(300);
    await arm(page);
    const cpu: number[] = [];
    await used();
    for (const key of WORDS) {
      await page.keyboard.type(key);
      await page.waitForTimeout(60);
      cpu.push(await used());
    }
    await page.waitForTimeout(500);
    const typed = await disarm(page);
    assert.equal(typed.keys.length, WORDS.length, 'every key timed once');
    rounds.push(typed.keys.map((k, i) => ({ ...k, cpu: cpu[i] })));
    typingLong.push(...typed.longTasks);
  }
  const { ms: keys, work, cpuMax } = keysOver(rounds);
  const perKey = counts.perCommit.length ? pct(counts.perCommit, 95) : 0;
  const drawn = Object.keys(counts.byName);
  // The box growing a line at a time: Shift+Enter, then a word.
  await box.fill('');
  await arm(page);
  const lineCpu: number[] = [];
  await used();
  // Each a line more until the box's ceiling (eight lines, as the app's).
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('Shift+Enter');
    await page.waitForTimeout(150);
    lineCpu.push(await used());
  }
  await page.waitForTimeout(300);
  const growing = await disarm(page);
  const grew = growing.keys.map((k) => k.ms);
  assert.equal(grew.length, 7, 'seven lines, each timed once');
  await box.fill('');
  // @ and / lists.
  const lists: number[] = [];
  const listCpu: number[] = [];
  for (const file of FILES) {
    await used();
    lists.push(await timed(page, 'at', file).catch(() => NaN));
    listCpu.push(await used());
    // Emptied, not Escape: that keeps the list away from the same place.
    await box.fill('');
    await page.waitForTimeout(300);
  }
  const at = lists.some(Number.isNaN) ? NaN : pct(lists, 50);
  const slash = await timed(page, 'slash', uid).catch(() => NaN);
  await page.keyboard.press('Escape');
  await box.fill('');
  const chips: number[] = [];
  for (let i = 0; i < CHIPS; i++) {
    chips.push(await timed(page, 'chip', uid, i).catch(() => NaN));
    await page.waitForTimeout(100);
  }
  const chip = chips.some(Number.isNaN) ? NaN : pct(chips, 50);
  const pasted = await timed(page, 'paste', uid).catch(() => NaN);
  // A file picked.
  const t0 = await page.evaluate(() => performance.now());
  await page.locator('.composer input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  const attach = await page.evaluate(
    (t0) =>
      new Promise<number>((resolve) => {
        const poll = () => (document.querySelector('.composer-file') ? (window as unknown as Speed).__afterFrame(t0).then(resolve) : requestAnimationFrame(poll));
        poll();
      }),
    t0,
  );
  const numbers = {
    label,
    keyP50: r1(pct(keys, 50)),
    keyP95: r1(pct(keys, 95)),
    keyMax: r1(Math.max(0, ...keys)),
    workP50: r1(pct(work, 50)),
    workP95: r1(pct(work, 95)),
    keyCpuMax: r1(cpuMax),
    /** Each round's slowest key as it was, pauses too: which key, its ms, and the page's own of them. */
    slowest: rounds.map((round) => round.reduce((most, k, i) => (k.ms > most[1] ? [i, r1(k.ms), r1(k.cpu)] : most), [0, 0, 0])),
    keys: keys.length,
    componentsPerKeyP95: perKey,
    commits: counts.perCommit.length,
    drawn: Object.entries(counts.byName).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}×${v}`).join(' '),
    longTasks: typingLong,
    growP50: r1(pct(grew, 50)),
    growMax: r1(Math.max(0, ...grew)),
    ...(cpu > 1 ? { growUsual: r1(newLineThere(pct(grew, 50), pct(keys, 50))) } : {}),
    growLongTasks: growing.longTasks,
    at: r1(at),
    ats: lists.map(r1),
    // Printed, not judged: the first opening is the slowest, and no median shows it.
    atsCpu: listCpu.map(r1),
    slash: r1(slash),
    chip: r1(chip),
    chips: chips.map(r1),
    paste: r1(pasted),
    attach: r1(attach),
  };
  results.push(numbers);
  console.log(`composer speed: ${JSON.stringify(numbers)}`);
  await page.getByRole('button', { name: /^Remove/ }).first().click().catch(() => {});
  await ctx.close();
  assert.deepEqual(errors, []);
  assert.ok(numbers.workP95 <= budget.key, `${label}: a key's work, p95 ${numbers.workP95} ms > ${budget.key}`);
  assert.ok(numbers.keyP50 <= budget.key, `${label}: a key to its frame, median ${numbers.keyP50} ms > ${budget.key}`);
  assert.ok(numbers.keyMax <= budget.keyMax, `${label}: the slowest key ${numbers.keyMax} ms > ${budget.keyMax}`);
  assert.ok(numbers.keyCpuMax <= budget.keyMax, `${label}: one key took the page ${numbers.keyCpuMax} ms of the processor's time > ${budget.keyMax}`);
  assert.ok(perKey <= budget.componentsPerKey, `${label}: ${perKey} components per keystroke > ${budget.componentsPerKey} (${numbers.drawn})`);
  const wrong = drawn.filter((n) => NOT_PER_KEY.includes(n));
  assert.deepEqual(wrong, [], `${label}: typing drew ${wrong.join(', ')}`);
  const long = Math.max(ownLongTask(typingLong, cpuMax), ownLongTask(growing.longTasks, Math.max(...lineCpu)));
  assert.ok(long <= budget.longTask, `${label}: a long task while typing: ${r1(long)} ms of the page's own (${[...typingLong, ...growing.longTasks]})`);
  const grow = numbers.growUsual ?? numbers.growP50;
  assert.ok(grow <= budget.grow, `${label}: a new line to its frame, median ${grow} ms > ${budget.grow} (${numbers.growP50} ms here, where a key takes ${numbers.keyP50})`);
  assert.ok(numbers.at <= budget.suggest && numbers.slash <= budget.suggest, `${label}: lists took @ ${numbers.at} / ${numbers.slash} ms > ${budget.suggest} (@ the median of ${numbers.ats.join(', ')})`);
  assert.ok(numbers.chip <= budget.chip, `${label}: a chip took ${numbers.chip} ms > ${budget.chip} (the median of ${numbers.chips.join(', ')})`);
  assert.ok(numbers.paste <= budget.paste, `${label}: 5,000 pasted characters took ${numbers.paste} ms > ${budget.paste}`);
  assert.ok(numbers.attach <= budget.attach, `${label}: a file's tile took ${numbers.attach} ms > ${budget.attach}`);
}

test('desktop: typing in a long conversation paints each key within a frame and draws only the composer', { skip, timeout: 240_000 }, async () => {
  await run('desktop', { viewport: { width: 1440, height: 900 } }, 1, BUDGET);
});

test('phone at 4× CPU: the same, within what a mid-range phone feels', { skip, timeout: 300_000 }, async () => {
  await run('phone 4× CPU', { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }, 4, PHONE_BUDGET);
});

// Why a key and a new line are quick, however slow the machine: neither has the conversation's styles
// looked at again. React's copy of the text as a node in the page did, on every key; the scroller's
// scroll-padding did, on every line.
test("phone: a key adds nothing to the page, and a new line leaves the scroller's scroll-padding until the box is still", { skip, timeout: 120_000 }, async () => {
  const { ctx, page, box, errors } = await openLong({ ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }, 1);
  const padding = () => page.evaluate(() => [document.querySelector<HTMLElement>('.gui-scroll')!.style.scrollPaddingBottom, document.querySelector<HTMLElement>('.gui-feed')!.style.paddingBottom]);
  // Opened by the press, the box is higher: it rests once the scroller has heard of that too.
  await until(async () => { const [pad, feed] = await padding(); return pad === feed; }, 5000, 'the same room, at rest');
  const [, room] = await padding();
  await page.evaluate(() => {
    const w = window as unknown as { nodes: number; early: number };
    const scroller = document.querySelector<HTMLElement>('.gui-scroll')!;
    w.nodes = w.early = 0;
    new MutationObserver((l) => (w.nodes += l.length)).observe(document.querySelector('textarea[aria-label=Message]')!, { childList: true });
    let grew = 0;
    let pad = scroller.style.scrollPaddingBottom;
    new MutationObserver(() => (grew = performance.now())).observe(document.querySelector('.gui-feed')!, { attributes: true, attributeFilter: ['style'] });
    new MutationObserver(() => {
      if (scroller.style.scrollPaddingBottom !== pad && performance.now() - grew < 200) w.early++;
      pad = scroller.style.scrollPaddingBottom;
    }).observe(scroller, { attributes: true, attributeFilter: ['style'] });
  });
  await page.keyboard.type('Two lines');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Enter');
  await until(async () => { const [pad, feed] = await padding(); return pad === feed && feed !== room; }, 5000, 'the scroller given its room once the box is still');
  assert.deepEqual(await page.evaluate(() => { const w = window as unknown as { nodes: number; early: number }; return [w.nodes, w.early]; }), [0, 0], 'nodes added by keys, scroll-paddings written with a line');
  assert.equal(await box.inputValue(), 'Two lines\n\n\n');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// One rule's words can have the browser style all of a page again (`:has(…)` before a `::placeholder` did), seen only in
// the few keys that change the box: the first, the one that empties it, a list's. Counted, so no machine is too quick for it.
test('the first key, the last one gone and a list opened or closed have the box styled again, not the conversation', { skip, timeout: 180_000 }, async () => {
  for (const options of [{ viewport: { width: 1440, height: 900 } }, { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }]) {
    const { ctx, page, errors } = await openLong(options, 1);
    const cdp = await ctx.newCDPSession(page);
    const events: Array<{ name: string; args?: { elementCount?: number } }> = [];
    cdp.on('Tracing.dataCollected', (e) => events.push(...(e.value as unknown as typeof events)));
    const styled = async (key: string) => {
      events.length = 0;
      await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline'] } });
      await page.keyboard.press(key);
      await page.waitForTimeout(400);
      const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
      await cdp.send('Tracing.end');
      await done;
      return Math.max(0, ...events.filter((e) => e.name === 'UpdateLayoutTree').map((e) => e.args?.elementCount ?? 0));
    };
    const all = await page.locator('.gui-feed *').count();
    assert.ok(all > 4000, `a long conversation: ${all} elements`);
    for (const key of ['a', 'Backspace', '@', 'Backspace', '/', 'Backspace']) {
      const n = await styled(key);
      assert.ok(n > 0 && n < 1000, `${options.viewport.width} wide, ${key}: ${n} elements styled again, of ${all} in the conversation`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});
