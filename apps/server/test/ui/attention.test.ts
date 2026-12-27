// Attention, as the app has it (SceneModel.notice, AlertRules): a session you aren't looking at
// that starts needing you nudges the page in front, with a way to it; the page makes no
// notification beside its nudge, none at all for the session on screen, and alerts about a
// session go once it's on screen. A throwaway ah; a stand-in `claude` asks for permission a
// moment in. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright-core';
import { STOPPED, testAlert } from '../../server/push.ts';
import { ASKS } from './asks.ts';
import { withoutWorker } from './withoutWorker.ts';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

let ah: Ah;
let browser: Browser;
let scratch: string;
let url: string;
let n = 0;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-att-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  // A stand-in agent, named `claude` so ah detects it: a moment in, it asks for permission.
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), `#!/bin/bash\nsleep 4\n${ASKS}draw() { printf '\\033[2J\\033[H'; edge; printf ' Bash command\\n\\n   rm -rf build\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'; }\nwhile true; do ask; done\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved.dist;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'zz-idle');
  url = `http://localhost:${ah.port}/`;
  // Alerts come through the worker, so every context here asks for it (`allow`).
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const uidOf = async (name: string) => {
  let uid = '';
  await until(async () => (uid = (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.title === name || w.name === name)?.uid ?? ''), 20_000, name);
  return uid;
};
const statusOf = async (uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid)?.status;

/** A new session that asks for permission a few seconds in. */
async function asking() {
  const name = `zz-asks-${++n}`;
  ah.tmux('new-window', '-d', '-t', 'it', '-n', name, 'claude');
  return { name, uid: await uidOf(name) };
}

/**
 * The page, with notifications allowed and every one the page makes recorded (`made`) and
 * closed (`closed`): a headless browser keeps none to look at.
 */
async function open(hash = '', options: BrowserContextOptions = { viewport: { width: 1280, height: 900 } }) {
  const ctx = await browser.newContext({ serviceWorkers: 'allow', ...options });
  await ctx.addInitScript(() => {
    const made: string[] = ((window as any).made = []);
    const closed: string[] = ((window as any).closed = []);
    class PageNotification {
      static permission = 'granted';
      static requestPermission = async () => 'granted';
      onclick: (() => void) | null = null;
      title: string;
      constructor(title: string) {
        this.title = title;
        made.push(title);
      }
      close() {
        closed.push(this.title);
      }
    }
    (window as any).Notification = PageNotification;
    localStorage.setItem('ah.view', 'gui');
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url + hash, { waitUntil: 'domcontentloaded' });
  await page.getByText('zz-idle').first().waitFor({ state: 'attached', timeout: 20_000 });
  return { ctx, page, errors };
}

const made = (page: Page) => page.evaluate(() => (window as any).made as string[]);
const nudge = (page: Page, name: string) => page.locator('.nudge', { hasText: name });

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, name) });
}

test('another session that starts needing you nudges the page in front, and Open goes to it; no notification beside it', { skip, timeout: 90_000 }, async () => {
  const idle = await uidOf('zz-idle');
  const { ctx, page, errors } = await open(`#${idle}`);
  try {
    const { name, uid } = await asking();
    const card = nudge(page, name);
    await card.waitFor({ timeout: 30_000 });
    assert.match(await card.innerText(), /Needs you/);
    await shot(page, 'nudge-desktop.png');
    // In the bottom corner, with a toast above it, neither over the other.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('ah:toast', { detail: 'Copied the link' })));
    await page.locator('.toast', { hasText: 'Copied the link' }).waitFor();
    const [low, high] = [(await page.locator('.nudge-stack').boundingBox())!, (await page.locator('.toast-stack').boundingBox())!];
    assert.ok(low.y > 450, 'the nudge is in the bottom corner');
    assert.ok(high.y + high.height <= low.y, 'the toast is above it');
    await page.waitForTimeout(500);
    assert.deepEqual(await made(page), [], 'the nudge says it: no notification beside it');
    await card.getByRole('button', { name: 'Open' }).click();
    await page.waitForURL(new RegExp(`#${uid}$`));
    await card.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test('phone: a toast on the Inbox is never put over a nudge, nor over a waiting request', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await open('', { viewport: { width: 390, height: 420 }, isMobile: true, hasTouch: true });
  try {
    const { name } = await asking();
    const requests = page.locator('.requests');
    await requests.getByText(name).first().waitFor({ timeout: 30_000 });
    const say = async (text: string) => {
      await page.evaluate((t) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: t })), text);
      const toast = page.locator('.toast', { hasText: text });
      await toast.waitFor();
      await toast.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      const box = (await toast.boundingBox())!;
      await shot(page, `toast-request-${text.toLowerCase()}.png`);
      await toast.waitFor({ state: 'detached', timeout: 10_000 });
      return box;
    };
    // Its nudge stands right under the title: a toast is above it.
    const card = nudge(page, name);
    await card.waitFor({ timeout: 30_000 });
    const over = await say('Nudged');
    assert.ok(over.y + over.height <= (await card.boundingBox())!.y, 'above the nudge');
    await page.locator('.nudge').first().getByRole('button', { name: /^Dismiss/ }).tap();
    await page.locator('.nudge-stack').waitFor({ state: 'detached' });
    const first = await say('Top');
    assert.ok(first.y + first.height <= (await requests.boundingBox())!.y, 'above the request');
    // Scrolled so the request is right under the bar the title settles into: the toast stays off it.
    const moved = await requests.evaluate((el) => {
      const scroller = el.closest<HTMLElement>('.page')!;
      scroller.scrollTop += el.getBoundingClientRect().top - 55;
      return Math.round(el.getBoundingClientRect().top);
    });
    assert.ok(moved < 90, `scrolled: the request is at ${moved}`);
    assert.equal(Math.round((await say('Scrolled')).y), 14, 'at the very top, as before');
  } finally {
    await ctx.close();
  }
});

test('phone: a toast in a session is below its nudges, off their buttons, unless the session’s own request is there', { skip, timeout: 90_000 }, async () => {
  const idle = await uidOf('zz-idle');
  const { ctx, page, errors } = await open(`#${idle}`, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const { name } = await asking();
    const card = nudge(page, name);
    await card.waitFor({ timeout: 30_000 });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('ah:toast', { detail: 'Copied the link' })));
    const toast = page.locator('.toast', { hasText: 'Copied the link' });
    await toast.waitFor();
    await toast.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await shot(page, 'nudge-toast-phone.png');
    const [cards, said] = [(await page.locator('.nudge-stack').boundingBox())!, (await toast.boundingBox())!];
    assert.ok(cards.y < 100, `the nudges stay under the header: ${cards.y}`);
    assert.ok(said.y >= cards.y + cards.height, `the toast is below them: ${said.y}, they end at ${cards.y + cards.height}`);
    await toast.waitFor({ state: 'detached', timeout: 10_000 });
    // A session that asks itself, its request up against the nudges (a keyboard up): its answers stay free.
    const mine = await asking();
    await page.evaluate((uid) => { location.hash = `#${uid}?view=gui`; }, mine.uid);
    const request = page.locator('.approval');
    await request.waitFor({ timeout: 30_000 });
    await card.waitFor();
    const end = cards.y + cards.height;
    await request.evaluate((el, y) => { (el as HTMLElement).style.cssText += `;position:fixed;left:16px;right:16px;top:${y}px`; }, end + 20);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('ah:toast', { detail: 'Copied the link' })));
    await toast.waitFor();
    await toast.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const [free, there] = [(await request.boundingBox())!, (await toast.boundingBox())!];
    assert.ok(Math.abs(free.y - end - 20) < 2, `the request is there: ${free.y}`);
    assert.ok(there.y + there.height <= free.y, `the toast is off the request: ${there.y + there.height}, it starts at ${free.y}`);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test('the session on screen nudges nothing and makes no notification', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await open();
  try {
    const { uid } = await asking();
    await page.evaluate((uid) => (location.hash = uid), uid);
    await page.getByRole('form', { name: 'Message composer' }).waitFor();
    await until(async () => (await statusOf(uid)) === 'waiting', 30_000, 'asking');
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('.nudge').count(), 0);
    assert.deepEqual(await made(page), []);
  } finally {
    await ctx.close();
  }
});

test('a page in the background notifies instead, and back in front shows no nudge for what it told', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await open();
  const visibility = (state: 'visible' | 'hidden') =>
    page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  try {
    await page.waitForTimeout(1000);
    await visibility('hidden');
    const { name } = await asking();
    await until(async () => (await made(page)).some((t) => t.startsWith(name)), 30_000, 'the notification');
    assert.equal(await page.locator('.nudge').count(), 0);
    await visibility('visible');
    await page.waitForTimeout(800);
    assert.equal(await page.locator('.nudge').count(), 0, 'the notification told it already');
  } finally {
    await ctx.close();
  }
});

test('× puts a nudge away and says nothing, and a nudge goes once its session does', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await open('', devices['iPhone 15 Pro']);
  try {
    const first = nudge(page, (await asking()).name);
    await first.waitFor({ timeout: 30_000 });
    await shot(page, 'nudge-phone.png');
    await first.getByRole('button', { name: /^Dismiss/ }).tap();
    await first.waitFor({ state: 'detached' });
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.toast').count(), 0, 'no toast: you see it go');
    const { name } = await asking();
    const card = nudge(page, name);
    await card.waitFor({ timeout: 30_000 });
    ah.tmux('kill-window', '-t', `it:${name}`);
    await card.waitFor({ state: 'detached', timeout: 15_000 });
  } finally {
    await ctx.close();
  }
});

test('phone: with the nudges fanned out, a tap on a Yes under them only folds them; the next one answers', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await open('', { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  try {
    const answers: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/sessions\/[^/]+\/(answer|choose|keys?|send)$/.test(r.url())) answers.push(r.url()); });
    const two = [await asking(), await asking()];
    for (const { name } of two) await nudge(page, name).waitFor({ timeout: 30_000 });
    // The first request stands open, the other is a line. Drawn, and stood long enough to take a press by its own rule (askGuard.ts).
    const yes = page.locator('.requests').getByRole('button', { name: /Yes|Approve/ });
    await yes.first().waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    await page.locator('.nudge').first().locator('.nudge-title').tap();
    await page.locator('.nudge-stack[data-fan]').waitFor();
    await page.waitForTimeout(700);
    // One the cards leave free: a finger there reaches it.
    const at = await yes.evaluateAll((all) => {
      for (const el of all) {
        const r = el.getBoundingClientRect();
        const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
        if (el.contains(document.elementFromPoint(x, y))) return { x, y };
      }
      return null;
    });
    assert.ok(at, 'a Yes the cards leave free');
    const hash = await page.evaluate(() => location.hash);
    await page.touchscreen.tap(at.x, at.y);
    await page.locator('.nudge-stack:not([data-fan])').waitFor({ timeout: 3000 });
    await page.waitForTimeout(700);
    assert.deepEqual(answers, [], 'it only folded them');
    assert.equal(await page.evaluate(() => location.hash), hash, 'and opened nothing');
    await page.touchscreen.tap(at.x, at.y);
    await until(() => answers.length === 1, 5000, 'the next one answers');
  } finally {
    await ctx.close();
  }
});

test('opening a session takes its alerts down, needing you included', { skip, timeout: 90_000 }, async () => {
  const { name, uid } = await asking();
  await until(async () => (await statusOf(uid)) === 'waiting', 30_000, 'asking');
  // The device's list of alerts, as the browser hands it to the page (a headless one keeps none).
  const ctx = await browser.newContext({ serviceWorkers: 'allow', viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript((uid) => {
    const closed: string[] = ((window as any).closedTags = []);
    const n = (tag: string, data: object) => ({ tag, data, close: () => closed.push(tag) });
    const list = [n(uid, { event: 'waiting', uid, ask: 'ask-1' }), n('other', { event: 'done', uid: 'someone-else' }), n('was', { event: 'resolved', uid: 'answered-elsewhere' })];
    navigator.serviceWorker.getRegistration = async () => ({ getNotifications: async () => list.filter((x) => !closed.includes(x.tag)) }) as any;
    localStorage.setItem('ah.view', 'gui');
  }, uid);
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.locator('.side-session', { hasText: name }).first().waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1000);
    // One that said a session no longer needs you has done its job once you're back.
    await until(async () => (await page.evaluate(() => (window as any).closedTags.join())) === 'was', 10_000, 'the resolved alert closed');
    assert.deepEqual(await page.evaluate(() => (window as any).closedTags), ['was'], 'still needing you, and not on screen: it stays');
    await page.evaluate((uid) => (location.hash = uid), uid);
    await page.getByRole('form', { name: 'Message composer' }).waitFor();
    await until(async () => (await page.evaluate(() => (window as any).closedTags.join())) === `was,${uid}`, 10_000, 'its needs-you alert closed once it was opened');
  } finally {
    await ctx.close();
  }
});

/** The page's service worker in charge, with what it shows recorded (headless Chromium keeps no notifications). */
async function withWorker(hash: string) {
  const { ctx, page } = await open(hash);
  await ctx.grantPermissions(['notifications']);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  await sw.evaluate(() => {
    const g = self as any;
    g.shownLog = [];
    g.kept = {};
    const reg = g.registration;
    const real = reg.showNotification.bind(reg);
    reg.showNotification = async (title: string, o: any = {}) => {
      await real(title, o);
      // A headless browser drops an alert on its own within a moment, now and then before it's read back.
      let [n] = await reg.getNotifications({ tag: o.tag });
      for (let i = 0; !n && o.tag && i < 20; i++) {
        await real(title, o);
        [n] = await reg.getNotifications({ tag: o.tag });
      }
      if (n) g.kept[o.tag] = n;
      g.shownLog.push({ title, tag: o.tag ?? '', silent: !!o.silent });
      g.options = { ...(g.options ?? {}), [o.tag]: { requireInteraction: !!o.requireInteraction, timestamp: o.timestamp ?? null } };
    };
  });
  return { ctx, page, sw };
}
const pushed = (sw: import('playwright-core').Worker, data: Record<string, unknown>) =>
  sw.evaluate((d) => void self.dispatchEvent(new (self as any).PushEvent('push', { data: JSON.stringify(d) })), data);
const shownBy = (sw: import('playwright-core').Worker) => sw.evaluate(() => (self as any).shownLog as Array<{ title: string; tag: string; silent: boolean }>);

test('a push about the session on screen shows no banner; one about another shows quietly while the page is in front', { skip, timeout: 90_000 }, async () => {
  const idle = await uidOf('zz-idle');
  const { ctx, page, sw } = await withWorker(`#${idle}`);
  try {
    // The page has to be up to answer the worker's question (attention loads just after the page).
    await page.waitForTimeout(2000);
    await pushed(sw, { title: 'zz-idle needs you', body: '', tag: idle, url: `/#${idle}`, event: 'waiting', badge: '1' });
    await page.waitForTimeout(1500);
    assert.deepEqual(await shownBy(sw), [], 'you are looking at it (a page in front needs no notification)');
    await pushed(sw, { title: 'elsewhere needs you', body: '', tag: 'someone-else', url: '/#someone-else', event: 'waiting', badge: '1' });
    await until(async () => (await shownBy(sw)).length === 1, 5000, 'the alert');
    assert.deepEqual(await shownBy(sw), [{ title: 'elsewhere needs you', tag: 'someone-else', silent: true }], 'quiet: the page nudges it');
  } finally {
    await ctx.close();
  }
});

test('a test alert shows, and sounds, with the page that asked for it in front', { skip, timeout: 60_000 }, async () => {
  const { ctx, sw } = await withWorker('#settings/notifications');
  try {
    await pushed(sw, testAlert());
    await until(async () => (await shownBy(sw)).length === 1, 5000, 'the alert');
    const [shown] = await shownBy(sw);
    assert.deepEqual([shown.title, shown.silent], ['Alerts get here', false]);
  } finally {
    await ctx.close();
  }
});

test('a needs-you alert stays until it’s seen, and says when it happened; finished goes as alerts do', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, sw } = await withWorker('');
  try {
    // No page of ah in front (one in front makes alerts quiet: it nudges instead).
    await page.goto('about:blank');
    await pushed(sw, { title: 'a needs you', body: '', tag: 'n-1', url: '/', event: 'waiting', at: 1_700_000_000_000 });
    await pushed(sw, { title: 'b finished', body: '', tag: 'n-2', url: '/', event: 'done', at: 1_700_000_100_000 });
    await until(async () => (await shownBy(sw)).length === 2, 5000, 'both alerts');
    assert.deepEqual(await sw.evaluate(() => (self as any).options), {
      'n-1': { requireInteraction: true, timestamp: 1_700_000_000_000 },
      'n-2': { requireInteraction: false, timestamp: 1_700_000_100_000 },
    });
  } finally {
    await ctx.close();
  }
});

const toggle = (page: Page, name: string) => page.locator('label.check', { hasText: new RegExp(`^${name}`) }).locator('input');

/** Settings → Notifications, with the browser's push stood in for (a headless one can't subscribe). */
async function notifications(o: { permission?: NotificationPermission; chosen?: object; subscribes?: boolean } = {}, standIns?: (ctx: BrowserContext) => Promise<unknown>) {
  const ctx = await browser.newContext({ serviceWorkers: 'allow', viewport: { width: 1280, height: 900 } });
  if (o.permission !== 'denied') await ctx.grantPermissions(['notifications']);
  const endpoint = `https://push.example/settings-${++n}`;
  await ctx.addInitScript(
    ({ endpoint, o }) => {
      if (o.permission) Object.defineProperty(Notification, 'permission', { get: () => o.permission, configurable: true });
      if (o.chosen) localStorage.setItem('ah.pushEvents', JSON.stringify(o.chosen));
      const w = window as any;
      w.canSubscribe = o.subscribes !== false;
      w.subscribed = null;
      const sub = { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: async () => (w.subscribed?.endpoint === endpoint && (w.subscribed = null), true) };
      PushManager.prototype.getSubscription = async () => w.subscribed;
      PushManager.prototype.subscribe = async () => {
        if (!w.canSubscribe) throw new DOMException('push service unavailable', 'AbortError');
        return (w.subscribed = sub) as any;
      };
    },
    { endpoint, o },
  );
  // Before the page opens, or the worker may take it past them (withoutWorker.ts).
  await standIns?.(ctx);
  const page = await ctx.newPage();
  await page.goto(`${url}#settings/notifications`, { waitUntil: 'domcontentloaded' });
  await toggle(page, 'Needs you').waitFor();
  const host = async () => (await http(ah, 'POST', '/api/push/status', { body: { endpoint } })).json();
  return { ctx, page, endpoint, host };
}

test('Settings says when the browser blocks ah’s notifications, and the switches wait for it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await notifications({ permission: 'denied' });
  try {
    await page.locator('.notify-off', { hasText: 'blocked for ah in this browser' }).waitFor();
    assert.equal(await toggle(page, 'Needs you').isDisabled(), true);
    await shot(page, 'notify-blocked.png');
  } finally {
    await ctx.close();
  }
});

test('a browser that can’t turn its notifications back on keeps the page it opened', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await notifications({ chosen: { waiting: true, done: true, preview: 'private' }, subscribes: false });
  try {
    await page.locator('.notify-off', { hasText: 'subscription was lost' }).waitFor();
    // ah tries once the page is idle, a moment after it opens, and is told no.
    await page.waitForTimeout(3000);
    assert.equal(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type), 'navigate', 'not loaded again');
  } finally {
    await ctx.close();
  }
});

test('a subscription lost says so; Turn On Again subscribes with what was chosen, its contents hidden too', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, endpoint, host } = await notifications({ chosen: { waiting: true, done: true, preview: 'private' }, subscribes: false });
  try {
    const off = page.locator('.notify-off', { hasText: 'subscription was lost' });
    await off.waitFor();
    await shot(page, 'notify-lost.png');
    await page.evaluate(() => ((window as any).canSubscribe = true));
    await off.getByRole('button', { name: 'Turn On Again' }).click();
    await off.waitFor({ state: 'detached' });
    assert.deepEqual(await host(), { events: { waiting: true, done: true }, preview: 'private' });
    await toggle(page, 'Hide what they say').click();
    await until(async () => (await host()).preview === 'full', 5000, 'shown again');
    // The switch follows the host's answer.
    await until(async () => !(await toggle(page, 'Hide what they say').isChecked()), 5000, 'the switch off');
  } finally {
    await http(ah, 'POST', '/api/push/unsubscribe', { body: { endpoint } });
    await ctx.close();
  }
});

test('Settings says when the last alert didn’t get here, and why; Send a Test asks for one here alone, and says how it went', { skip, timeout: 60_000 }, async () => {
  const asked: object[] = [];
  let events: object | null = { waiting: true, done: false };
  let fails: { at: number; status: number | null } | undefined = { at: Date.now() - 12 * 60_000, status: null };
  let sent = false;
  let answer = () => {};
  const { ctx, page, endpoint } = await notifications({ chosen: { waiting: true, done: false, preview: 'full' }, subscribes: true }, async (ctx) => {
    await ctx.route('**/api/push/status', (r) => r.fulfill({ json: events ? { events, preview: 'full', ...(fails ? { failed: fails } : {}) } : { events } }));
    await ctx.route('**/api/push/test', async (r) => (asked.push(r.request().postDataJSON()), await new Promise<void>((go) => (answer = go)), r.fulfill({ json: { sent } })));
  });
  try {
    await page.evaluate((endpoint) => ((window as any).subscribed = { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: async () => true }), endpoint);
    const again = async () => { await page.evaluate(() => (location.hash = '#settings/appearance')); await toggle(page, 'Needs you').waitFor({ state: 'detached' }); await page.evaluate(() => (location.hash = '#settings/notifications')); await toggle(page, 'Needs you').waitFor(); };
    await again();
    const last = page.locator('.notify-off', { hasText: 'The last alert' });
    // No answer in time: it may be here all the same.
    assert.equal(await last.innerText(), "The last alert may not have got here, 12m ago: this browser's push service didn't answer in time.");
    await shot(page, 'notify-failed.png');
    // Not sent: said again, with what the push service said now.
    fails = { at: Date.now(), status: 403 };
    await page.getByRole('button', { name: 'Send a Test' }).click();
    // On its way, which may take a while, it says so.
    const how = page.locator('.notify-test [role=status]');
    await how.getByText('Sending…').waitFor();
    const left = async () => (await how.boundingBox())!.x - (await page.getByRole('button', { name: 'Send a Test' }).boundingBox())!.x;
    const beside = await left();
    assert.ok(beside > 50, 'beside the button');
    await shot(page, 'notify-test-sending.png');
    answer();
    await page.getByText("The last alert didn't get here, just now: this browser's push service turned it down (403).").waitFor();
    assert.equal(await how.innerText(), '');
    await shot(page, 'notify-refused.png');
    // Sent, by the keyboard, which stays on the button: that line goes.
    sent = true;
    fails = undefined;
    await page.getByRole('button', { name: 'Send a Test' }).focus();
    await page.keyboard.press('Enter');
    await how.getByText('Sending…').waitFor();
    answer();
    await how.getByText("Sent. It should show here in a moment. If it doesn't, this device may be holding back the browser's notifications.").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Send a Test');
    await last.waitFor({ state: 'detached' });
    assert.equal(await left(), beside, 'where Sending… was');
    await shot(page, 'notify-test-sent.png');
    assert.deepEqual(asked, [{ endpoint }, { endpoint }]);
    // Nothing to try where alerts are off.
    events = null;
    await again();
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole('button', { name: 'Send a Test' }).count(), 0);
  } finally {
    await ctx.close();
  }
});

for (const [what, name, ends] of [
  ['hide what they say', 'Hide what they say', { events: { waiting: true, done: false }, preview: 'private' }],
  ['no alerts', 'Needs you', { events: null }],
] as const)
test(`a choice said just as the push service moves this browser holds at its new address: ${what}`, { skip, timeout: 40_000 }, async () => {
  const { ctx, page, endpoint, host } = await notifications({ chosen: { waiting: true, done: false, preview: 'full' }, subscribes: true });
  const moved = `${endpoint}-moved`;
  const said = async () => (await http(ah, 'POST', '/api/push/status', { body: { endpoint: moved } })).json();
  try {
    // The page turns them on again by itself; Settings as it's opened after that.
    await until(async () => !!(await host()).events, 10_000, 'on');
    await page.evaluate(() => (location.hash = '#settings/appearance'));
    await toggle(page, 'Needs you').waitFor({ state: 'detached' });
    await page.evaluate(() => (location.hash = '#settings/notifications'));
    await until(async () => await toggle(page, 'Needs you').isChecked(), 10_000, 'shown on');
    // The next word to the host is overtaken by the worker's, that this browser has another address.
    await page.evaluate((moved) => {
      const real = window.fetch;
      window.fetch = async (...a) => {
        if (/\/api\/push\/(un)?subscribe$/.test(String(a[0]))) {
          window.fetch = real;
          const w = window as any;
          const old = w.subscribed.endpoint;
          const toJSON = () => ({ endpoint: moved, keys: { p256dh: 'p', auth: 'a' } });
          w.subscribed = { endpoint: moved, toJSON, unsubscribe: async () => ((w.subscribed = null), true) };
          await real('/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json', 'x-ah': '1' }, body: JSON.stringify({ subscription: toJSON(), replaces: old }) });
          // The browser ends the one it was asked to, which is no more.
          w.overtaken = true;
        }
        return real(...a);
      };
    }, moved);
    await toggle(page, name).click();
    await page.waitForFunction(() => (window as any).overtaken);
    let last: any;
    await until(async () => JSON.stringify((last = await said()).events) === JSON.stringify(ends.events) && ('preview' in ends ? last.preview === ends.preview : true), 5000, 'said there').catch((e) => assert.fail(`${e.message}: ${JSON.stringify(last)}`));
  } finally {
    for (const e of [endpoint, moved]) await http(ah, 'POST', '/api/push/unsubscribe', { body: { endpoint: e } });
    await ctx.close();
  }
});

test('the page’s own notification keeps what it says off the lock screen when that was chosen', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await open();
  try {
    await page.evaluate(() => {
      localStorage.setItem('ah.pushEvents', JSON.stringify({ waiting: true, done: false, preview: 'private' }));
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await asking();
    await until(async () => (await made(page)).length > 0, 30_000, 'the notification');
    assert.deepEqual(await made(page), ['A session needs you']);
  } finally {
    await ctx.close();
  }
});

test('a needs-you alert answered elsewhere is replaced in place, quietly; one already swiped away comes back for no time; the badge follows', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, sw } = await withWorker('');
  try {
    // No page of ah in front: the alert is what the device has.
    await page.goto('about:blank');
    // The device's tray, as a phone keeps it (a headless browser drops alerts on its own).
    await sw.evaluate(() => {
      const g = self as any;
      g.closedLog = [];
      g.badges = [];
      const reg = g.registration;
      const tray = new Map<string, object>();
      const show = reg.showNotification;
      reg.showNotification = async (title: string, o: any = {}) => {
        await show(title, o);
        tray.set(o.tag, { tag: o.tag, title, data: o.data, close: () => (tray.delete(o.tag), g.closedLog.push(o.tag)) });
      };
      reg.getNotifications = async ({ tag }: { tag?: string } = {}) => [...tray.values()].filter((n: any) => !tag || n.tag === tag);
      Object.defineProperty(self.navigator, 'setAppBadge', { value: async (n: number) => void g.badges.push(n), configurable: true });
      Object.defineProperty(self.navigator, 'clearAppBadge', { value: async () => void g.badges.push(0), configurable: true });
    });
    await pushed(sw, { title: 'Rename the tables needs you', body: 'p · Wants to run psql', tag: 'r-1', url: '/#r-1', event: 'waiting', badge: '2' });
    await until(async () => (await shownBy(sw)).length === 1, 5000, 'the alert');
    // The same one again (its push service was late to say it had it), and then another request.
    for (const [i, [asks, at]] of ([['psql', 1000], ['psql', 1000], ['ls', 2000]] as const).entries()) {
      await pushed(sw, { title: 'Rename the tables needs you', body: `p · Wants to run ${asks}`, tag: 'r-1', url: '/#r-1', event: 'waiting', badge: '2', at });
      await until(async () => (await shownBy(sw)).length === i + 2, 5000, `alert ${i + 2}`);
    }
    assert.deepEqual((await shownBy(sw)).splice(1).map((x) => x.silent), [false, true, false], 'the same alert rings once, another one rings');
    await sw.evaluate(() => ((self as any).shownLog.splice(1), (self as any).badges.splice(1)));
    await pushed(sw, { title: 'Rename the tables · answered elsewhere', body: '', tag: 'r-1', url: '/#r-1', event: 'resolved', badge: '1' });
    await until(async () => (await shownBy(sw)).length === 2, 5000, 'the replacement');
    assert.deepEqual(
      (await shownBy(sw)).map((x) => [x.title, x.tag, x.silent]),
      [
        ['Rename the tables needs you', 'r-1', false],
        ['Rename the tables · answered elsewhere', 'r-1', true],
      ],
    );
    assert.deepEqual(await sw.evaluate(() => (self as any).closedLog), [], 'replaced in place, and kept');
    // Nothing of it left in the tray: shown (every push has to) and gone at once.
    await pushed(sw, { title: 'Bump the deps · ended', body: '', tag: 'r-2', url: '/#r-2', event: 'resolved', badge: '0' });
    await until(async () => (await sw.evaluate(() => (self as any).closedLog)).includes('r-2'), 5000, 'taken down');
    assert.deepEqual(await sw.evaluate(() => (self as any).badges), [2, 1, 0]);
  } finally {
    await ctx.close();
  }
});

/** Every navigate() and openWindow() the worker makes, recorded (they still run). */
const watchMoves = (sw: import('playwright-core').Worker) =>
  sw.evaluate(() => {
    const g = self as any;
    g.moves = [];
    const navigate = WindowClient.prototype.navigate;
    WindowClient.prototype.navigate = function (this: WindowClient, url: string) {
      g.moves.push(`navigate ${new URL(url).hash}`);
      return navigate.call(this, url);
    };
    const open = g.clients.openWindow.bind(g.clients);
    g.clients.openWindow = (url: string) => (g.moves.push(`open ${new URL(url, location.href).hash}`), open(url));
  });
const tap = (sw: import('playwright-core').Worker, tag: string) =>
  sw.evaluate((tag) => void self.dispatchEvent(new (self as any).NotificationEvent('notificationclick', { notification: (self as any).kept[tag] })), tag);

test('a tapped alert has the open page go there itself, as a tap in it would: the worker moves no window', { skip, timeout: 90_000 }, async () => {
  const idle = await uidOf('zz-idle');
  const { ctx, page, sw } = await withWorker(`#${idle}`);
  try {
    await page.waitForTimeout(2000);
    await page.evaluate(() => ((window as any).stillHere = true));
    await watchMoves(sw);
    const other = await asking();
    await pushed(sw, { title: `${other.name} needs you`, body: '', tag: other.uid, url: `/#${other.uid}`, event: 'waiting', badge: '1' });
    await until(async () => (await shownBy(sw)).length === 1, 5000, 'the alert');
    await tap(sw, other.uid);
    await page.waitForURL(new RegExp(`#${other.uid}$`), { timeout: 10_000 });
    await page.waitForTimeout(800);
    assert.deepEqual(await sw.evaluate(() => (self as any).moves), [], 'the page went there itself');
    assert.equal(await page.evaluate(() => (window as any).stillHere), true, 'the same page');
    // As a tap in the page: Back returns to the session you were in.
    await page.goBack();
    await page.waitForURL(new RegExp(`#${idle}$`), { timeout: 5000 });
  } finally {
    await ctx.close();
  }
});

// An open page from before the update would go to ah's own address in place, and its alerts stay stopped (server/push.ts STOPPED).
test('a tap on "Open ah to keep alerts here" loads a page anew that knows nothing of asking again', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, sw } = await withWorker('#settings/notifications');
  try {
    await page.waitForTimeout(2000);
    await page.evaluate(() => {
      (window as any).stillHere = true;
      // What such a page answers: this address isn't its own, so it's the worker's to open.
      const add = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (this: MessagePort, m: any, ...rest: any[]) {
        return add.call(this, m && 'ok' in m ? { ok: false } : m, ...(rest as []));
      };
    });
    await watchMoves(sw);
    await pushed(sw, { ...STOPPED });
    await until(async () => (await shownBy(sw)).length === 1, 5000, 'the notice');
    await tap(sw, STOPPED.tag);
    await until(() => page.evaluate(() => !(window as any).stillHere).catch(() => false), 10_000, 'loaded anew');
    // The whole Inbox, at ah's own address.
    await page.waitForURL((u) => u.pathname === '/' && !u.hash, { timeout: 10_000 });
    await page.locator('.nav-item.on', { hasText: 'Inbox' }).waitFor({ timeout: 10_000 });
  } finally {
    await ctx.close();
  }
});

test('a tapped alert still moves the window when no page answers', { skip, timeout: 90_000 }, async () => {
  const idle = await uidOf('zz-idle');
  const { ctx, page, sw } = await withWorker(`#${idle}`);
  try {
    await page.waitForTimeout(2000);
    // A page that can't answer (say, still loading the part that does).
    await page.evaluate(() => {
      const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (this: MessagePort, m: any, ...rest: any[]) {
        if (m && 'ok' in m) return;
        return (post as any).call(this, m, ...rest);
      };
    });
    await watchMoves(sw);
    await pushed(sw, { title: 'elsewhere needs you', body: '', tag: 'el', url: '/#el', event: 'waiting', badge: '1' });
    await until(async () => (await shownBy(sw)).length === 1, 5000, 'the alert');
    await tap(sw, 'el');
    await until(async () => (await sw.evaluate(() => (self as any).moves)).length > 0, 5000, 'the window moved');
    assert.deepEqual(await sw.evaluate(() => (self as any).moves), ['navigate #el']);
    await page.waitForURL(/#el$/, { timeout: 10_000 });
    // The worker's navigate() settles before the page goes.
    await page.waitForTimeout(1500);
    // None open: a new one.
    await page.goto('about:blank');
    // Once the worker no longer counts it as one of its windows (that can lag the page leaving).
    await until(async () => (await sw.evaluate(async () => (await (self as any).clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c: any) => new URL(c.url).origin === location.origin).length)) === 0, 10_000, 'no ah window left');
    await sw.evaluate(() => ((self as any).moves = []));
    await tap(sw, 'el');
    await until(async () => (await sw.evaluate(() => (self as any).moves)).length > 0, 5000, 'a window opened');
    assert.deepEqual(await sw.evaluate(() => (self as any).moves), ['open #el']);
  } finally {
    await ctx.close();
  }
});
