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
  writeFileSync(join(bin, 'claude'), "#!/bin/bash\nsleep 4\nprintf ' Bash command\\n\\n   rm -rf build\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'\nsleep 600\n");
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
  browser = await chromium.launch({ executablePath: CHROME });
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
  const ctx = await browser.newContext(options);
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

test('× puts a nudge away with Undo, and a nudge goes once its session does', { skip, timeout: 90_000 }, async () => {
  const { ctx, page } = await open('', devices['iPhone 15 Pro']);
  try {
    const { name } = await asking();
    const card = nudge(page, name);
    await card.waitFor({ timeout: 30_000 });
    await shot(page, 'nudge-phone.png');
    await card.getByRole('button', { name: 'Dismiss' }).tap();
    await card.waitFor({ state: 'detached' });
    await page.locator('.toast', { hasText: `Dismissed ${name}` }).getByRole('button', { name: 'Undo' }).tap();
    await card.waitFor();
    ah.tmux('kill-window', '-t', `it:${name}`);
    await card.waitFor({ state: 'detached', timeout: 15_000 });
  } finally {
    await ctx.close();
  }
});

test('opening a session takes its alerts down, needing you included', { skip, timeout: 90_000 }, async () => {
  const { name, uid } = await asking();
  await until(async () => (await statusOf(uid)) === 'waiting', 30_000, 'asking');
  // The device's list of alerts, as the browser hands it to the page (a headless one keeps none).
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript((uid) => {
    const closed: string[] = ((window as any).closedTags = []);
    const n = (tag: string, data: object) => ({ tag, data, close: () => closed.push(tag) });
    const list = [n(uid, { event: 'waiting', uid, ask: 'ask-1' }), n('other', { event: 'done', uid: 'someone-else' })];
    navigator.serviceWorker.getRegistration = async () => ({ getNotifications: async () => list.filter((x) => !closed.includes(x.tag)) }) as any;
    localStorage.setItem('ah.view', 'gui');
  }, uid);
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.locator('.side-session', { hasText: name }).first().waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1000);
    assert.deepEqual(await page.evaluate(() => (window as any).closedTags), [], 'still needing you, and not on screen: it stays');
    await page.evaluate((uid) => (location.hash = uid), uid);
    await page.getByRole('form', { name: 'Message composer' }).waitFor();
    await until(async () => (await page.evaluate(() => (window as any).closedTags.join())) === uid, 10_000, 'its needs-you alert closed once it was opened');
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
    const reg = g.registration;
    const real = reg.showNotification.bind(reg);
    reg.showNotification = async (title: string, o: any = {}) => {
      g.shownLog.push({ title, tag: o.tag ?? '', silent: !!o.silent });
      await real(title, o);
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
