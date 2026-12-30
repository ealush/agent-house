// The sidebar line under a Chief, shut: one worker waiting is named, two or more are counted,
// none or open says what they do (docs/spec/03-attention.md ATT-1).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', file + '.json'), 'utf8'));
const ENGINES = [
  ['Chromium', chromium, [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p))],
  ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()],
  ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()],
] as const;

async function start(t: TestContext, engine: typeof chromium, path: string) {
  const dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : mkdtempSync(join(tmpdir(), 'ah-side-needs-'));
  if (!process.env.AH_UI_DIST) {
    t.after(() => rmSync(dist, { recursive: true, force: true }));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  const browser: Browser = withoutWorker(await engine.launch({ executablePath: path }));
  t.after(() => browser.close());
  return { dist, browser };
}

type Worker = { title: string; status: string };
function stateOf(workers: Worker[]) {
  const state = fixture('state');
  const chief = { ...state.windows[0], uid: 'bbe90020', id: '@20', name: 'Payments lead', title: 'Payments lead', agent: 'claude', launch: 'claude',
    feed: 'claude', harnessId: 'bbe90020', key: 'bbe90020', status: 'idle', queued: 0, pinned: false, supervision: { role: 'chief' } };
  state.windows = [chief, ...workers.map((w, i) => ({ ...chief, uid: `bbe9003${i}`, id: `@${30 + i}`, name: w.title, title: w.title,
    harnessId: `bbe9003${i}`, key: `bbe9003${i}`, status: w.status, pinned: false, supervision: { role: 'worker', managedBy: chief.uid } }))];
  state.jobs = null;
  return state;
}

/** The page over a host that isn't there; `push` sends a new state, as the host would. */
async function stand(page: Page, dist: string, state: unknown) {
  await overHttp(page);
  const feed = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: [] };
  await page.addInitScript(({ state, feed }) => {
    localStorage.setItem('ah.view', 'gui');
    const w = window as unknown as { push: (s: unknown) => void; feeds: EventTarget[] };
    w.feeds = [];
    w.push = (s) => w.feeds.forEach((f) => f.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(s) })));
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const transcript = url.includes('/feed/');
        if (!transcript) w.feeds.push(this);
        setTimeout(() => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent(transcript ? 'snapshot' : 'state', { data: JSON.stringify(transcript ? feed : state) }));
        }, 30);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, { state, feed });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    const json = api.endsWith('/queue') ? [] : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/state') ? state :
      api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') :
      api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } :
      api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } :
      api.endsWith('/jobs') ? { jobs: [] } : api.endsWith('/tasks') ? { tasks: [] } : api.endsWith('/notes') ? { notes: [] } : {};
    return route.fulfill({ json });
  });
  await page.goto('https://ah.test/');
  await page.waitForFunction(() => document.body.textContent?.includes('Payments lead'));
  // Too narrow for a sidebar beside the page (an iPad upright): it slides over, opened by its button.
  const show = page.getByRole('button', { name: 'Show sidebar' });
  if (await show.isVisible().catch(() => false)) await show.click();
  await page.locator('.side-more').waitFor({ state: 'attached', timeout: 3000 }).catch(() => {});
}

const FOUR: Worker[] = [
  { title: 'Checkout tests', status: 'waiting' },
  { title: 'Refund flow', status: 'busy' },
  { title: 'Receipts', status: 'idle' },
  { title: 'Card checks', status: 'attention' },
];
const LONG = 'Checkout tests for the new payment page and its receipts';
const HEBREW = 'בדיקות תשלום';

for (const [name, engine, path] of ENGINES) {
  test(`${name}: the sidebar names the one worker that needs you, and counts two`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 180_000 }, async (t) => {
    const { dist, browser } = await start(t, engine, path!);
    for (const [where, options] of [
      ['computer', { viewport: { width: 1440, height: 900 } }],
      ['iPad upright, a finger', { viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }],
      ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }],
      ['phone 320', { viewport: { width: 320, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }],
    ] as const) {
      const ctx = await browser.newContext(options);
      const page = await ctx.newPage();
      page.setDefaultTimeout(8000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const more = page.locator('.side-more');
      const says = async () => (await more.innerText()).replace(/\s+/g, ' ').trim();
      const push = (workers: Worker[]) => page.evaluate((s) => (window as unknown as { push: (x: unknown) => void }).push(s), stateOf(workers));
      try {
        await stand(page, dist, stateOf(FOUR));
        if (where.startsWith('phone')) {
          // A phone has no sidebar: the tab bar is its way around, and no line names anyone there.
          assert.equal(await more.isVisible(), false, `${where}: no sidebar line on a phone`);
          assert.deepEqual(errors, []);
          continue;
        }
        await more.waitFor();
        assert.equal(await says(), 'Checkout tests needs you', `${where}: one waits, named`);
        assert.equal(await page.getByRole('button', { name: 'Checkout tests needs you', exact: true }).count(), 1, `${where}: a screen reader hears the name whole`);
        const lineBox = (await more.boundingBox())!;
        const arrow = (await more.locator('svg').first().boundingBox())!;
        assert.equal(Math.round(arrow.width), 12, `${where}: the arrow keeps its 12 px`);

        // Two wait: today's words. None waits: what they do.
        await push(FOUR.map((w, i) => (i === 1 ? { ...w, status: 'waiting' } : w)));
        await page.waitForFunction(() => document.querySelector('.side-more')?.textContent?.includes('2 need you'));
        assert.equal(await says(), '4 workers · 2 need you', `${where}: two wait, counted`);
        await push(FOUR.map((w) => ({ ...w, status: w.status === 'waiting' ? 'idle' : w.status })));
        await page.waitForFunction(() => !document.querySelector('.side-more')?.textContent?.includes('need'));
        assert.match(await says(), /^4 workers · /, `${where}: none waits, what they do`);

        // A long name is cut; "needs you" ends inside the sidebar, and the row under it keeps its place.
        await push([{ title: LONG, status: 'waiting' }, ...FOUR.slice(1)]);
        await page.waitForFunction(() => document.querySelector('.side-more')?.textContent?.includes('needs you'));
        const cut = await more.evaluate((el) => {
          const name = el.querySelector('.one-name')!;
          const side = el.closest('.sidebar')!.getBoundingClientRect();
          const b = el.querySelector('.one')!.getBoundingClientRect();
          return { clipped: name.scrollWidth > name.clientWidth, inside: b.right <= side.right + 1, height: el.getBoundingClientRect().height };
        });
        assert.ok(cut.clipped, `${where}: the long name is cut`);
        assert.ok(cut.inside, `${where}: "needs you" ends inside the sidebar`);
        assert.equal(cut.height, lineBox.height, `${where}: one line, as before`);

        // The reader's text at 150%: the long name is still cut, "needs you" still whole.
        const big = await more.evaluate((el) => {
          document.documentElement.style.fontSize = '150%';
          const name = el.querySelector('.one-name')!;
          const needs = el.querySelector('.one-needs')!;
          const side = el.closest('.sidebar')!.getBoundingClientRect();
          const out = { clipped: name.scrollWidth > name.clientWidth,
            whole: needs.scrollWidth <= needs.clientWidth && needs.getBoundingClientRect().right <= side.right + 1 };
          document.documentElement.style.fontSize = '';
          return out;
        });
        assert.ok(big.clipped, `${where}: at 150% text the long name is cut`);
        assert.ok(big.whole, `${where}: at 150% text "needs you" is whole`);

        // A Hebrew name reads right to left, and "needs you" still stands whole.
        await push([{ title: HEBREW, status: 'waiting' }, ...FOUR.slice(1)]);
        await page.waitForFunction((h) => document.querySelector('.side-more')?.textContent?.includes(h), HEBREW);
        assert.equal(await says(), `${HEBREW} needs you`, `${where}: Hebrew name, whole`);
        const dir = await more.locator('.one-name').evaluate((el) => getComputedStyle(el).direction);
        assert.equal(dir, 'rtl', `${where}: the name reads right to left`);

        // Answered: back to today's words, in place; opened: today's words too.
        const before = (await more.boundingBox())!;
        await push(FOUR.map((w) => ({ ...w, status: w.status === 'waiting' ? 'idle' : w.status })));
        await page.waitForFunction(() => !document.querySelector('.side-more')?.textContent?.includes('need'));
        assert.equal((await more.boundingBox())!.y, before.y, `${where}: the line changes in place`);
        await push(FOUR);
        await page.waitForFunction(() => document.querySelector('.side-more')?.textContent?.includes('Checkout tests needs you'));
        await more.click();
        await page.waitForFunction(() => document.querySelector('.side-more')?.textContent?.trim() === '4 workers');
        assert.equal(await says(), '4 workers', `${where}: open, their rows say what they do`);
        assert.deepEqual(errors, []);
      } finally { await ctx.close(); }
    }
  });
}
