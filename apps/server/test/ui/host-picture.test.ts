// A picture in a reply over a connection that drops: asked for again by itself, then a box a
// press tries again, which also asks again when the network is back. One that isn't there says so.
// The real page over a disposable host, its transcript and files answered by the test.
// AH_PICTURE_SHOTS writes pictures of each state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page, type Route } from 'playwright-core';
import { cleanup, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_PICTURE_SHOTS;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAT0lEQVR42u3PQQ0AAAgEoNN29jWEDzcoQCe5jRbVFxYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhb+tgyvbwFf2AoqOQAAAABJRU5ErkJggg==', 'base64');
const PICTURE = '/home/studio/atlas/shot.png';
let ah: Ah;
let browser: Browser;

before(async () => {
  if (skip) return;
  const dist = process.env.AH_UI_DIST;
  if (!dist) execFileSync(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  if (dist) process.env.AH_DIST = dist;
  try { ah = await startAh({ auth: { mode: 'off' } }, undefined, { tmux: false }); }
  finally {
    if (saved === undefined) delete process.env.AH_DIST; else process.env.AH_DIST = saved;
  }
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  if (shots) mkdirSync(shots, { recursive: true });
});
after(async () => { await browser?.close(); if (ah) await cleanup(ah); });

/** A reply naming a picture, its file answered by `files`; `asked`: how often the picture itself was. */
async function open(files: (route: Route, nth: number) => unknown, theme: 'light' | 'dark' = 'light') {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 700 }, colorScheme: theme });
  await ctx.addInitScript((t) => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', t); }, theme);
  const now = Math.floor(Date.now() / 1000);
  const base = await (await fetch(`http://localhost:${ah.port}/api/state`)).json();
  const state = { ...base, windows: [{ uid: 'pictures-1', id: '@9', name: 'Harbor', label: 'Harbor', title: 'Harbor', preset: 'claude', agent: 'claude', launch: 'claude', feed: 'claude', harness: 'claude', harnessId: 'pictures-1', cwd: '/home/studio/atlas', status: 'idle', alive: true, unread: false, pinned: false, queued: 0, activityAt: now }] };
  await ctx.routeWebSocket('**/ws/live**', (ws) => ws.close());
  await ctx.route('**/api/state**', (route) => route.fulfill({ json: state }));
  await ctx.route('**/api/events**', (route) => route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: state\ndata: ${JSON.stringify(state)}\n\n` }));
  await ctx.route('**/api/sessions/*/feed/stream**', (route) => {
    const feed = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: [{ id: 'a1', seq: 1, step: 'message', role: 'assistant', at: now * 1000, parts: [{ type: 'text', text: `Here is the phone:\n\n\`${PICTURE}\`` }] }] };
    return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: snapshot\ndata: ${JSON.stringify(feed)}\n\n` });
  });
  const asked = { count: 0 };
  await ctx.route(/\/api\/fs\/(file|media)\?/, (route) => files(route, route.request().resourceType() === 'image' ? ++asked.count : asked.count));
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#pictures-1`);
  return { ctx, page, asked };
}
const whole = (route: Route) => route.fulfill({ body: PNG, contentType: 'image/png' });
const drawn = (page: Page) => until(async () => await page.locator('img.md-picture').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth === 64).catch(() => false), 15_000);
const shot = (page: Page, name: string) => (shots ? page.screenshot({ path: join(shots, `images-retry-web-${name}.png`) }) : undefined);

test('a picture whose connection dropped is asked for again by itself', { skip, timeout: 60_000 }, async () => {
  let down = true;
  const { ctx, page, asked } = await open((route, nth) => {
    down = nth < 3;
    return down ? route.abort('connectionreset') : whole(route);
  });
  await drawn(page);
  assert.equal(asked.count, 3);
  await ctx.close();
});

for (const theme of ['light', 'dark'] as const) for (const how of ['a press', 'the network back'] as const) {
  test(`${theme}: one that could not come says so, and ${how} asks again`, { skip, timeout: 90_000 }, async () => {
    let up = false;
    const { ctx, page, asked } = await open((route) => (up ? whole(route) : route.abort('connectionreset')), theme);
    await page.getByText('Trying again…').waitFor({ timeout: 10_000 });
    await shot(page, `trying-${theme}`);
    const again = page.getByRole('button', { name: /Couldn’t load the picture/ });
    await again.waitFor({ timeout: 30_000 });
    await shot(page, `could-not-${theme}`);
    assert.equal(asked.count, 4, 'the first asking and three more');
    up = true;
    if (how === 'a press') await again.tap();
    else await page.evaluate(() => dispatchEvent(new Event('online')));
    await drawn(page);
    assert.equal(asked.count, 5);
    await shot(page, `loaded-${theme}`);
    await ctx.close();
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: one that is not there says that, and is not asked for again`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, asked } = await open((route) => route.fulfill({ status: 404, json: { error: 'no such file' } }), theme);
    await page.getByText('Picture not found').waitFor({ timeout: 15_000 });
    await shot(page, `not-there-${theme}`);
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await page.waitForTimeout(2500);
    assert.equal(asked.count, 1);
    await ctx.close();
  });
}
