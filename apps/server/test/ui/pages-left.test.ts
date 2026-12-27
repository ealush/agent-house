// A tab stays open for days: the page you leave has to go. The menus' library (React Aria) keeps a list of the elements
// with a CSS transition running, and lost count of those whose page went meanwhile: each stayed, with its whole page
// (react-aria 3.53.1, some 900 elements and 280 listeners a session). Here those of the rail beside the messages are slow
// and running as each page is left, and what's left behind is counted after a forced collection.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';

let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
let browser: Browser;
before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-left-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const NAMES = ['orbit', 'atlas', 'studio'];
const uid = (i: number) => `bbe9002${i}`;
const now = Math.floor(Date.now() / 1000);
function stateOf() {
  const state = fixture('state');
  const one = state.windows[0];
  return {
    ...state, review: null, interruptions: null, history: [], jobs: null, notices: null,
    windows: NAMES.map((name, i) => ({
      ...one, uid: uid(i), id: `@2${i}`, name, title: name, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: uid(i), status: 'attention', limit: null,
      queued: 0, unsent: 0, draft: null, supervision: null, pinned: false, lastActive: now - 60 * (i + 1), busySince: null, turnSince: null, askId: null, answerable: false, ask: null,
    })),
  };
}
// Enough turns for the rail beside them to be a window that slides (gui/MessageRail.tsx).
const FEED = {
  type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false,
  entries: Array.from({ length: 60 }, (_, i) => ({ seq: i + 1, id: String(i + 1), role: i % 2 ? 'assistant' : 'user', step: 'message', at: now - 700 + i, parts: [{ type: 'text', text: `Turn ${i + 1}, a line of words.` }] })),
};

async function open(phone: boolean) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30_000);
  await overHttp(page);
  await page.addInitScript((feed) => {
    localStorage.setItem('ah.view', 'gui');
    localStorage.setItem('ah.inbox.quiet', 'open');
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const talk = url.includes('/feed/');
        setTimeout(async () => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent(talk ? 'snapshot' : 'state', { data: talk ? JSON.stringify(feed) : await (await fetch('/api/state')).text() }));
        }, 10);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, FEED);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    return route.fulfill({
      json: api.endsWith('/state') ? stateOf() : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
        : api.endsWith('/draft') ? { text: '', device: null, rev: 1, at: now } : /\/(projects|commands|files|chats|worktrees|complete|subscriptions|queue)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {},
    });
  });
  const menus = page.waitForResponse(/AhMenuView/);
  await page.goto('https://ah.test/');
  await menus; // the library, fetched once the page is idle
  await page.addStyleTag({ content: '.gui .gui-rail-ticks, .gui .gui-rail-tick::before { transition-duration: 3s !important; }' });
  await page.locator('.row', { hasText: NAMES[0] }).first().waitFor();
  return { ctx, page, cdp: await ctx.newCDPSession(page) };
}

/** What the page still has after a collection: elements in no page, and listeners. */
async function kept(cdp: CDPSession) {
  for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('Performance.enable');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const { result } = await cdp.send('Runtime.evaluate', { expression: 'Element.prototype', objectGroup: 'kept' });
  const { objects } = await cdp.send('Runtime.queryObjects', { prototypeObjectId: result.objectId!, objectGroup: 'kept' });
  const count = await cdp.send('Runtime.callFunctionOn', {
    objectId: objects.objectId!, returnByValue: true,
    functionDeclaration: 'function () { let left = 0; for (const e of this) { try { if (!e.isConnected) left++; } catch {} } return { left, page: document.getElementsByTagName("*").length }; }',
  });
  await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'kept' });
  return { ...(count.result.value as { left: number; page: number }), listeners: metrics.find((m) => m.name === 'JSEventListeners')!.value };
}

const shown = async (page: Page, i: number) => {
  await page.locator('.session-title .name', { hasText: NAMES[i] }).first().waitFor();
  await page.locator('.surface.gui:not(.hidden) .msg').first().waitFor({ state: 'attached' });
  await page.waitForTimeout(80);
  // You read back a little: the rail beside the messages moves along, and its ticks light up. Still moving as you go on.
  // One scroll at a time, each given a second to show: on a slow machine a quicker to and fro moves nothing at all.
  const moving = await page.evaluate(async () => {
    const rail = () => document.getAnimations().some((a) => (a.effect as KeyframeEffect).target?.matches('.gui-rail-ticks'));
    const until = performance.now() + 20_000;
    for (let n = 0; !rail() && performance.now() < until; n++) {
      let e = document.querySelector('.surface.gui:not(.hidden) .msg')?.parentElement;
      while (e && !(e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement;
      if (e) e.scrollTop = n % 2 ? e.scrollHeight : 0;
      for (let t = 0; t < 20 && !rail(); t++) await new Promise((r) => setTimeout(r, 50));
    }
    return rail();
  });
  assert.ok(moving, 'the rail is moving as its page is left');
};
/** At its middle, by a bare press: nothing of the test's own in the page. */
const press = async (page: Page, css: string, name: string, phone = false) => {
  const row = page.locator(css, { hasText: name }).first();
  await row.click({ trial: true }); // it has come to rest
  const r = (await row.boundingBox())!;
  const at = [r.x + Math.min(60, r.width / 2), r.y + r.height / 2] as const;
  await (phone ? page.touchscreen.tap(...at) : page.mouse.click(...at));
};
const inbox = async (page: Page) => {
  await page.keyboard.press('Control+Shift+Digit1');
  await page.locator('.row').first().waitFor();
};

const WAYS: Array<[name: string, phone: boolean, go: (page: Page, i: number) => Promise<void>]> = [
  ['the sidebar', false, async (page, i) => { await press(page, '.side-session', NAMES[i]); await shown(page, i); }],
  ['Go to in the palette', false, async (page, i) => {
    await page.keyboard.press('Control+Shift+P');
    await page.locator('.palette-tree input').waitFor();
    await page.keyboard.type('Go to');
    await page.locator('.palette-tree .cmd-row.on', { hasText: 'Go to' }).first().waitFor();
    await page.keyboard.press('Enter');
    await page.locator('.palette-tree .cmd-row', { hasText: NAMES[2] }).first().waitFor();
    await page.keyboard.type(NAMES[i]);
    await page.locator('.palette-tree .cmd-row.on', { hasText: NAMES[i] }).first().waitFor();
    await page.keyboard.press('Enter');
    await shown(page, i);
  }],
  ['the Inbox', false, async (page, i) => { await inbox(page); await press(page, '.row', NAMES[i]); await shown(page, i); }],
  ['Back', false, async (page, i) => {
    await page.evaluate((u) => void (location.hash = `#${u}`), uid(i));
    await shown(page, i);
    await page.goBack();
    await page.waitForTimeout(150);
  }],
  ['the list, on a phone', true, async (page, i) => { await press(page, '.row', NAMES[i], true); await shown(page, i); await page.locator('[data-back]').first().tap(); await page.locator('.row').first().waitFor(); await page.waitForTimeout(400); }],
  ['the browser’s Back, on a phone', true, async (page, i) => { await press(page, '.row', NAMES[i], true); await shown(page, i); await page.goBack(); await page.locator('.row').first().waitFor(); await page.waitForTimeout(400); }],
];
const CHANGES = 20;
for (const [name, phone, go] of WAYS)
  test(`by ${name}: ${CHANGES} sessions later, the pages you left are gone`, { skip, timeout: 240_000 }, async () => {
    const { ctx, page, cdp } = await open(phone);
    for (let n = 0; n < 3; n++) await go(page, n % 3);
    const first = await kept(cdp);
    for (let n = 0; n < CHANGES; n++) await go(page, n % 3);
    const last = await kept(cdp);
    await ctx.close();
    console.log(`${name}: ${first.left} elements left, then ${last.left}; ${first.listeners} listeners, then ${last.listeners}`);
    // One page (about 900 elements) may still be held by the next: React keeps the one before. Not twenty.
    assert.ok(last.left < first.left + 1000, `elements left behind: ${last.left}, ${first.left} before`);
    assert.ok(last.listeners < first.listeners + 300, `listeners: ${first.listeners}, then ${last.listeners}`);
  });
