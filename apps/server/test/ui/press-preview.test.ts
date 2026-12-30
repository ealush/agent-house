// A finger held on a phone's session row grows the row into a fixed-size preview card over the
// blurred page, with the row's menu below it (docs/spec/10-platforms.md, PLT-3). History rows
// keep the lifted row. Tested over a mocked host in Chromium, WebKit and Firefox.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core';
import { build } from 'vite';
import { overHttp } from './overHttp.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', file + '.json'), 'utf8'));
const ENGINES = [
  ['Chromium', chromium, chrome],
  ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()],
  ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()],
] as const;
const browsers = new Map<string, Promise<Browser>>();
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
let made = '';

before(async () => {
  if (dist) return;
  dist = made = mkdtempSync(join(tmpdir(), 'ah-press-preview-'));
  await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
});
after(async () => {
  for (const b of browsers.values()) await (await b).close();
  if (made) rmSync(made, { recursive: true, force: true });
});

// Fixed clock: 9:41 local time so every timestamp ("9:28", "9:29", "12m") is deterministic.
const AT_941 = new Date(2026, 11, 30, 9, 41, 0).getTime();
const NOW_S = AT_941 / 1000;
const minsAgo = (m: number) => AT_941 - m * 60_000;

const base = fixture('state');
type W = Record<string, any>;
type FeedEntry = { seq: number; id: string; role: 'user' | 'assistant'; step: 'message' | 'llm_call'; at: number; parts: Array<{ type: 'text'; text: string }> };

const entry = (seq: number, role: 'user' | 'assistant', at: number, text: string): FeedEntry => ({
  seq,
  id: `e-${seq}`,
  role,
  step: role === 'user' ? 'message' : 'llm_call',
  at,
  parts: [{ type: 'text', text }],
});

const session = (n: number, title: string, status: string, more: W = {}): W => ({
  ...base.windows[0],
  uid: `prvw${1000 + n}`,
  id: `@${200 + n}`,
  name: title,
  title,
  agent: 'claude',
  launch: 'claude',
  feed: 'claude',
  harnessId: `prvw${1000 + n}`,
  status,
  space: 'Atlas',
  project: 'atlas',
  cwd: '/atlas',
  projectPath: '/atlas',
  activity: NOW_S - 60 * (n + 1),
  createdAt: NOW_S - 86400 + n,
  ask: null,
  detail: null,
  queued: 0,
  reply: null,
  ...more,
});

const NEEDS_YOU = session(1, 'Atlas checks', 'waiting', {
  activity: NOW_S - 12 * 60,
  waitingSince: NOW_S - 12 * 60,
  detail: '$ pnpm test --filter atlas',
  ask: {
    kind: 'command',
    text: 'Bash command\npnpm test --filter atlas\nDo you want to proceed?',
    options: [
      { key: '1', label: 'Yes' },
      { key: '2', label: 'No' },
    ],
  },
  reply: {
    role: 'assistant',
    text: 'The suite needs the test database first. I will start it, then run the Atlas checks.',
    at: minsAgo(12),
    userAt: minsAgo(13),
  },
});

const WORKING = session(2, 'Orbit layout', 'busy', {
  activity: NOW_S - 2 * 60,
  busySince: NOW_S - 2 * 60,
  reply: {
    role: 'assistant',
    text: 'Moving the yearly plan rows into the new Orbit table.',
    at: minsAgo(2),
    userAt: minsAgo(4),
  },
});

const FINISHED = session(3, 'Beacon links', 'attention', {
  activity: NOW_S - 6 * 60,
  reply: {
    role: 'assistant',
    text: 'All fourteen broken links are updated and verified against the sitemap.',
    at: minsAgo(6),
    userAt: minsAgo(9),
  },
});

const SHELL = session(4, 'Orbit server', 'idle', {
  agent: null,
  launch: 'shell',
  feed: null,
  harnessId: null,
  activity: NOW_S - 10,
});

const LONG_ONE = session(5, 'Atlas migration for yearly pricing, team seats and every regional catalog table', 'waiting', {
  activity: NOW_S - 3 * 60,
  waitingSince: NOW_S - 3 * 60,
  queued: 2,
  detail: '$ psql "$ATLAS_DB" --single-transaction --set ON_ERROR_STOP=1 --file migrations/atlas_yearly_pricing_and_regional_catalog.sql --file migrations/atlas_verify_all_rows.sql && pnpm run atlas:verify --strict',
  ask: {
    kind: 'command',
    text: 'psql "$ATLAS_DB" --single-transaction --set ON_ERROR_STOP=1 --file migrations/atlas_yearly_pricing_and_regional_catalog.sql --file migrations/atlas_verify_all_rows.sql && pnpm run atlas:verify --strict',
    options: [
      { key: '1', label: 'Yes' },
      { key: '2', label: 'No' },
    ],
  },
  reply: {
    role: 'assistant',
    text: 'The backup copy is done and the yearly and team rows are in. For the regional catalog I need to update the live table in one transaction so nobody reads half a catalog while switching plans.',
    at: minsAgo(3),
    userAt: minsAgo(39),
  },
});

const EMPTY = session(6, 'Harbor scratch', 'idle', {
  activity: NOW_S - 30,
  reply: null,
});

const CASES = [NEEDS_YOU, WORKING, FINISHED, SHELL, LONG_ONE, EMPTY];

const FEEDS: Record<string, FeedEntry[]> = {
  [NEEDS_YOU.uid]: [
    entry(1, 'user', minsAgo(13), 'Run the Atlas checks against the new Orbit prices and tell me what breaks.'),
    entry(2, 'assistant', minsAgo(12), 'The suite needs the test database first. I will start it, then run the Atlas checks.'),
  ],
  [WORKING.uid]: [
    entry(1, 'user', minsAgo(4), 'Move the yearly rows into the Orbit table and keep the totals aligned.'),
    entry(2, 'assistant', minsAgo(2), 'Moving the yearly plan rows into the new Orbit table.'),
  ],
  [FINISHED.uid]: [
    entry(1, 'user', minsAgo(9), 'Check every link in the Beacon handbook and fix any stale targets.'),
    entry(2, 'assistant', minsAgo(6), 'All fourteen broken links are updated and verified against the sitemap.'),
  ],
  [LONG_ONE.uid]: [
    entry(1, 'user', minsAgo(39), 'Before you touch anything in the Atlas database make a copy of the prices table, and show me the exact command first so I can read every flag. Then apply the yearly rows, then team seats, and leave the regional catalog for last.'),
    entry(2, 'assistant', minsAgo(3), 'The backup copy is done and the yearly and team rows are in. For the regional catalog I need to update the live table in one transaction so nobody reads half a catalog while switching plans.'),
  ],
  [EMPTY.uid]: [],
};

const SHELL_CAPTURE = [
  'LINE_TOP_01 starting orbit workspace',
  'LINE_TOP_02 checking ports',
  'LINE_TOP_03 loading config',
  'LINE_TOP_04 compiling routes',
  'LINE_TOP_05 ready',
  '$ pnpm dev',
  '',
  '  VITE v7.3.1  ready in 412 ms',
  '',
  '  ➜  Local:   http://localhost:5173/',
  '  ➜  press h + enter to show help',
  '',
  '9:38:02 [vite] page reload index.html',
  '9:39:47 [vite] hmr update /src/Atlas.tsx',
  '9:40:12 [vite] hmr update /src/Orbit.tsx',
  '9:40:31 [vite] hmr update /src/Table.tsx',
  '9:40:58 [vite] hmr update /src/Atlas.tsx',
  '9:41:00 [vite] ready on 5173',
].join('\n');

const HISTORY_ITEM = {
  ref: 'hist-orbit-1',
  host: '',
  kind: 'ended',
  harness: 'claude',
  title: 'Orbit archive',
  project: 'orbit',
  cwd: '/orbit',
  at: NOW_S - 3600,
  reply: { role: 'assistant', text: 'Archived the previous Orbit draft.', at: minsAgo(60) },
};

type OpenOpts = {
  width?: number;
  height?: number;
  reducedMotion?: 'reduce' | 'no-preference';
  scheme?: 'dark' | 'light';
  holdFeed?: boolean;
  failFeed?: boolean;
  history?: unknown[];
};

/** Real held finger: CDP touchStart/touchEnd on Chromium, touch PointerEvents held past HOLD_MS on WebKit/Firefox. */
async function holdRow(engineName: string, ctx: BrowserContext, page: Page, row: Locator, align: 'center' | 'none' = 'center') {
  if (align !== 'none') await row.evaluate((el, block) => el.scrollIntoView({ block, inline: 'nearest' }), align);
  const b = (await row.boundingBox())!;
  const x = b.x + Math.min(100, b.width / 2);
  const y = b.y + b.height / 2;
  if (engineName === 'Chromium') {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    await page.locator('.press-menu').waitFor({ timeout: 5_000 });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach().catch(() => {});
  } else {
    await row.evaluate((el, { x, y }) => {
      el.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1 }));
    }, { x, y });
    await page.locator('.press-menu').waitFor({ timeout: 5_000 });
    await row.evaluate((el, { x, y }) => {
      el.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1 }));
    }, { x, y });
  }
}

async function open([name, type, path]: (typeof ENGINES)[number], ws: W[], opts: OpenOpts = {}) {
  const { width = 393, height = 852, reducedMotion = 'reduce', scheme = 'dark', holdFeed = false, failFeed = false, history = [] } = opts;
  if (!browsers.has(name)) browsers.set(name, type.launch({ executablePath: path }).then(withoutWorker));
  const ctx = await (await browsers.get(name)!).newContext({
    viewport: { width, height },
    hasTouch: true,
    ...(name === 'Firefox' ? {} : { isMobile: true }),
    reducedMotion,
    colorScheme: scheme,
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const state = { ...base, hostname: 'atlas-host', windows: ws, history, jobs: null, interruptions: null, review: null };
  let releaseFeed: (() => void) | null = null;
  let feedGate = holdFeed ? new Promise<void>((r) => (releaseFeed = r)) : Promise.resolve();
  let feedCalls = 0;

  await overHttp(page);
  await page.addInitScript(({ first, nowMs, holdFlag }) => {
    // Freeze Date.now() at 9:41 while leaving timers untouched.
    const RealDate = Date;
    class FixedDate extends RealDate {
      constructor(...args: unknown[]) {
        super(...((args.length ? args : [nowMs]) as []));
      }
      static now() {
        return nowMs;
      }
    }
    (window as unknown as { Date: typeof Date }).Date = FixedDate as unknown as typeof Date;
    (window as unknown as { __holdPeekFeed?: boolean }).__holdPeekFeed = holdFlag;
    localStorage.setItem('ah.view', 'gui');
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const transcript = url.includes('/feed/');
        setTimeout(() => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(
            new MessageEvent(transcript ? 'snapshot' : 'state', {
              data: JSON.stringify(transcript ? { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: [] } : first),
            }),
          );
        }, 10);
      }
      close() {
        this.readyState = 2;
      }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, { first: state, nowMs: AT_941, holdFlag: holdFeed });

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const file = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(file)) return route.fulfill({ path: file });
    const api = url.pathname;
    const feedMatch = /^\/api\/sessions\/([^/]+)\/feed$/.exec(api);
    if (feedMatch) {
      feedCalls++;
      await feedGate;
      if (failFeed) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'feed unavailable' }) }).catch(() => {});
      const uid = decodeURIComponent(feedMatch[1]);
      return route.fulfill({ json: { entries: FEEDS[uid] ?? [], hasOlder: false, harness: 'claude' } }).catch(() => {});
    }
    const capMatch = /^\/api\/sessions\/([^/]+)\/capture$/.exec(api);
    if (capMatch) {
      await feedGate;
      if (failFeed) return route.fulfill({ status: 500, contentType: 'text/plain', body: 'capture unavailable' }).catch(() => {});
      return route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: SHELL_CAPTURE }).catch(() => {});
    }
    const json =
      api.endsWith('/queue') ? [] :
      api.endsWith('/state') ? state :
      api.endsWith('/auth/status') ? fixture('auth-status') :
      api.endsWith('/capabilities') ? fixture('capabilities') :
      api === '/api/prompts' ? [] :
      api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } :
      api.endsWith('/jobs') ? { jobs: [] } :
      api.startsWith('/api/search') ? { results: [], notes: [] } :
      { commits: [], prompts: [], snapshots: [], tasks: [], notes: [] };
    return route.fulfill({ json }).catch(() => {});
  });

  await page.goto('https://ah.test/');
  await page.locator('.inbox-lists a.row').first().waitFor();
  return {
    page,
    ctx,
    errors,
    feedCalls: () => feedCalls,
    release: () => {
      releaseFeed?.();
      feedGate = Promise.resolve();
    },
    end: async () => {
      assert.deepEqual(errors, []);
      await ctx.close();
    },
  };
}

const rowFor = (page: Page, title: string) => page.locator('.inbox-lists a.row').filter({ has: page.locator('.name', { hasText: title }) }).first();
const closeOverlay = async (page: Page) => {
  await page.keyboard.press('Escape');
  await page.locator('.press-menu').waitFor({ state: 'detached' });
};

for (const engine of ENGINES) {
  describe(`${engine[0]}: held-finger session preview`, { skip: !engine[2] || !existsSync(engine[2]) ? `no ${engine[0]}` : false, timeout: 90_000 }, () => {
    test('each case: needs you, working, finished, shell, long content + queued, nothing said yet', async () => {
      const { page, ctx, end } = await open(engine, CASES);

      // 1. Needs you: head, You, Claude, accent request box, NO answer buttons, fixed 365x348 box.
      await holdRow(engine[0], ctx, page, rowFor(page, 'Atlas checks'));
      const card = page.locator('.press-peek');
      await card.locator('.press-peek-words.you').waitFor();
      const box = (await card.boundingBox())!;
      assert.equal(Math.round(box.width), 393 - 28);
      assert.equal(Math.round(box.height), 348);
      assert.match(await card.innerText(), /Atlas checks/);
      assert.match(await card.innerText(), /You · /);
      assert.match(await card.innerText(), /Run the Atlas checks/);
      assert.match(await card.innerText(), /Claude · /);
      assert.match(await card.innerText(), /Wants to run a command/);
      assert.match(await card.locator('.press-peek-wants code').innerText(), /pnpm test --filter atlas/);
      assert.equal(await card.locator('button').count(), 0, 'never an answer button in the preview');
      assert.doesNotMatch(await card.innerText(), /\bApprove\b|\bDeny\b|\b\d+\s+new\b/i);
      await closeOverlay(page);

      // 2. Working
      await holdRow(engine[0], ctx, page, rowFor(page, 'Orbit layout'));
      await card.locator('.press-peek-words.you').waitFor();
      assert.equal(await card.locator('.session-disc').getAttribute('data-is'), 'works');
      assert.match(await card.innerText(), /Orbit layout/);
      assert.match(await card.innerText(), /Move the yearly rows/);
      assert.match(await card.innerText(), /Moving the yearly plan rows/);
      assert.equal(await card.locator('.press-peek-wants').count(), 0);
      await closeOverlay(page);

      // 3. Finished
      await holdRow(engine[0], ctx, page, rowFor(page, 'Beacon links'));
      await card.locator('.press-peek-words.you').waitFor();
      assert.match(await card.innerText(), /Beacon links/);
      assert.match(await card.innerText(), /Check every link/);
      assert.match(await card.innerText(), /All fourteen broken links/);
      assert.equal(await card.locator('.press-peek-wants').count(), 0);
      await closeOverlay(page);

      // 4. Shell: capture in mono from the bottom up.
      await holdRow(engine[0], ctx, page, rowFor(page, 'Orbit server'));
      const pre = card.locator('.press-peek-shell pre');
      await pre.waitFor();
      assert.match(await pre.innerText(), /9:41:00 \[vite\] ready on 5173/);
      const shellCheck = await card.evaluate((c) => {
        const shell = c.querySelector<HTMLElement>('.press-peek-shell')!;
        const p = c.querySelector<HTMLElement>('.press-peek-shell pre')!;
        const cr = c.getBoundingClientRect(), pr = p.getBoundingClientRect(), sr = shell.getBoundingClientRect();
        return { bottomAligned: Math.abs(pr.bottom - sr.bottom) <= 2, withinCard: sr.bottom <= cr.bottom + 1, mono: getComputedStyle(p).fontFamily };
      });
      assert.equal(shellCheck.bottomAligned, true, `bottom lines stay at the bottom: ${JSON.stringify(shellCheck)}`);
      assert.equal(shellCheck.withinCard, true);
      await closeOverlay(page);

      // 5. Long name + long messages + long command + queued foot: fixed size, foot in sight, nothing overflows.
      await holdRow(engine[0], ctx, page, rowFor(page, 'Atlas migration'));
      await card.locator('.press-peek-words.you').waitFor();
      const longBox = (await card.boundingBox())!;
      assert.equal(Math.round(longBox.width), 393 - 28);
      assert.equal(Math.round(longBox.height), 348);
      const foot = card.locator('.press-peek-foot');
      assert.equal(await foot.innerText(), '2 messages wait to be sent');
      const footBox = (await foot.boundingBox())!;
      assert.ok(footBox.y + footBox.height <= longBox.y + longBox.height + 1, 'queued foot stays inside the card');
      const titleOneLine = await card.locator('.press-peek-title').evaluate((e) => e.scrollWidth > e.clientWidth && e.getBoundingClientRect().height < 32);
      assert.equal(titleOneLine, true, 'long title truncates on one line');
      await closeOverlay(page);

      // 6. Nothing said yet: skeleton goes away, quiet empty text shown, fixed size.
      await holdRow(engine[0], ctx, page, rowFor(page, 'Harbor scratch'));
      await card.locator('.press-peek-empty').waitFor();
      assert.equal(await card.locator('.press-peek-bone').count(), 0);
      assert.equal(await card.locator('.press-peek-empty').innerText(), 'Nothing said yet');
      const emptyBox = (await card.boundingBox())!;
      assert.equal(Math.round(emptyBox.height), 348);
      await closeOverlay(page);

      await end();
    });

    test('the card box is identical before and after the feed answers', async () => {
      const { page, ctx, release, end } = await open(engine, [LONG_ONE], { holdFeed: true });
      assert.equal(await page.evaluate(() => (window as unknown as { __holdPeekFeed?: boolean }).__holdPeekFeed), true);
      await holdRow(engine[0], ctx, page, rowFor(page, 'Atlas migration'));
      const card = page.locator('.press-peek');
      await card.waitFor();

      // First moment: 3 grey lines for your message, agent words, request and queued count already up.
      assert.equal(await card.locator('.press-peek-bone').count(), 3);
      assert.match(await card.innerText(), /The backup copy is done/);
      assert.match(await card.innerText(), /Wants to run a command/);
      assert.match(await card.innerText(), /2 messages wait to be sent/);
      const before = await card.evaluate((e) => {
        const r = e.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      });

      release();
      await card.locator('.press-peek-words.you').waitFor();
      assert.equal(await card.locator('.press-peek-bone').count(), 0);
      assert.match(await card.innerText(), /Before you touch anything/);
      const after = await card.evaluate((e) => {
        const r = e.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      });
      assert.deepEqual(after, before, 'card box never moves or resizes when feed answers');
      await closeOverlay(page);
      await end();
    });

    test('a feed that fails leaves the card as is with no error words; a late answer after close draws and throws nothing', async () => {
      // Failing feed
      const failed = await open(engine, [NEEDS_YOU], { failFeed: true });
      await holdRow(engine[0], failed.ctx, failed.page, rowFor(failed.page, 'Atlas checks'));
      const card = failed.page.locator('.press-peek');
      await card.waitFor();
      await failed.page.waitForTimeout(250);
      assert.equal(failed.feedCalls() >= 1, true);
      assert.equal(await card.locator('.press-peek-bone').count(), 3, 'card stays in its first-moment shape');
      assert.match(await card.innerText(), /The suite needs the test database first/);
      assert.doesNotMatch(await card.innerText(), /error|failed|unavailable|500|retry/i);
      await closeOverlay(failed.page);
      await failed.end();

      // Feed answers after card closed
      const late = await open(engine, [NEEDS_YOU], { holdFeed: true });
      await holdRow(engine[0], late.ctx, late.page, rowFor(late.page, 'Atlas checks'));
      await late.page.locator('.press-peek').waitFor();
      await closeOverlay(late.page);
      late.release();
      await late.page.waitForTimeout(250);
      assert.equal(await late.page.locator('.press-menu').count(), 0);
      assert.equal(await late.page.locator('.press-peek').count(), 0);
      await late.end();
    });

    test('a row near the bottom and a short landscape screen keep card and menu in sight, card never under 200', async () => {
      // Row near bottom on portrait phone
      const many = Array.from({ length: 14 }, (_, i) =>
        session(50 + i, `Orbit task ${i + 1}`, 'idle', {
          activity: NOW_S - 60 * (i + 1),
          reply: { role: 'assistant', text: `Orbit task ${i + 1} finished.`, at: minsAgo(i + 1) },
        }),
      );
      const tall = await open(engine, many, { width: 393, height: 852 });
      await tall.page.locator('.mission-inbox').evaluate((e) => { e.scrollTop = e.scrollHeight; });
      const last = rowFor(tall.page, 'Orbit task 14');
      await holdRow(engine[0], tall.ctx, tall.page, last, 'none');
      const tCard = (await tall.page.locator('.press-peek').boundingBox())!;
      const tMenu = (await tall.page.locator('.press-list').boundingBox())!;
      assert.equal(Math.round(tCard.height), 348);
      assert.ok(tCard.y >= 0 && tMenu.y >= tCard.y + tCard.height && tMenu.y + tMenu.height <= 852 + 1, JSON.stringify({ tCard, tMenu }));
      await closeOverlay(tall.page);
      await tall.end();

      // Short screen (phone on its side: 844x390)
      const short = await open(engine, [NEEDS_YOU], { width: 844, height: 390 });
      await holdRow(engine[0], short.ctx, short.page, rowFor(short.page, 'Atlas checks'));
      const sCard = (await short.page.locator('.press-peek').boundingBox())!;
      const sMenu = (await short.page.locator('.press-list').boundingBox())!;
      assert.ok(sCard.height >= 200, `card height ${sCard.height} must not be under 200`);
      assert.equal(Math.round(sCard.width), 844 - 28);
      assert.ok(sCard.y >= 0 && sMenu.y >= sCard.y + sCard.height && sMenu.y + sMenu.height <= 390 + 1, JSON.stringify({ sCard, sMenu }));
      await closeOverlay(short.page);
      await short.end();
    });

    test('pressing the card opens the session; holding a History row gives today’s lift', async () => {
      const { page, ctx, end } = await open(engine, [NEEDS_YOU, WORKING], { history: [HISTORY_ITEM] });

      // Pressing the preview card opens the session.
      await holdRow(engine[0], ctx, page, rowFor(page, 'Atlas checks'));
      const card = page.locator('.press-peek');
      await card.waitFor();
      await card.click();
      await page.locator('.press-menu').waitFor({ state: 'detached' });
      await page.waitForFunction((uid) => location.hash.includes(uid), NEEDS_YOU.uid);

      // Go back to Inbox, open Search, hold a History row -> lifted row (.press-lift), NOT .press-peek.
      await page.evaluate(() => { location.hash = '#sessions'; });
      await page.locator('.inbox-lists a.row').first().waitFor();
      await page.locator('button[aria-label="Search"], .tab-search').first().click();
      const histRow = page.locator('.history-row').first();
      await histRow.waitFor();
      await holdRow(engine[0], ctx, page, histRow);
      assert.equal(await page.locator('.press-lift').count(), 1);
      assert.equal(await page.locator('.press-peek').count(), 0, 'History keeps today’s lift');
      assert.ok(await page.locator('.press-list').getByRole('menuitem', { name: 'Resume' }).isVisible());
      await closeOverlay(page);
      await end();
    });

    test('reduced motion disables the card animation', async () => {
      const { page, ctx, end } = await open(engine, [WORKING], { reducedMotion: 'reduce' });
      await holdRow(engine[0], ctx, page, rowFor(page, 'Orbit layout'));
      const anim = await page.locator('.press-peek').evaluate((e) => getComputedStyle(e).animationName);
      assert.equal(anim, 'none');
      await closeOverlay(page);
      await end();
    });
  });
}
