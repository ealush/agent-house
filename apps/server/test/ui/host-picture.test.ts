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
import { crc32, deflateSync } from 'node:zlib';
import { chromium, devices, type Browser, type Page, type Route } from 'playwright-core';
import { cleanup, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_PICTURE_SHOTS;
/** A 64×48 teal picture: one that can be seen, so that drawn and not drawn are told apart. */
const TEAL = [86, 193, 207];
const PNG = (() => {
  const row = 64 * 3 + 1;
  const raw = Buffer.alloc(row * 48);
  for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) raw.set(TEAL, y * row + 1 + x * 3);
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(64, 0);
  head.writeUInt32BE(48, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
})();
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
async function open(files: (route: Route, nth: number) => unknown, theme: 'light' | 'dark' = 'light', said?: () => object) {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 700 }, colorScheme: theme });
  await ctx.addInitScript((t) => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', t); }, theme);
  const now = Math.floor(Date.now() / 1000);
  const base = await (await fetch(`http://localhost:${ah.port}/api/state`)).json();
  const state = { ...base, windows: [{ uid: 'pictures-1', id: '@9', name: 'Harbor', label: 'Harbor', title: 'Harbor', preset: 'claude', agent: 'claude', launch: 'claude', feed: 'claude', harness: 'claude', harnessId: 'pictures-1', cwd: '/home/studio/atlas', status: 'idle', alive: true, unread: false, pinned: false, queued: 0, activityAt: now }] };
  await ctx.routeWebSocket('**/ws/live**', (ws) => ws.close());
  await ctx.route('**/api/state**', (route) => route.fulfill({ json: state }));
  await ctx.route('**/api/events**', (route) => route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: state\ndata: ${JSON.stringify(state)}\n\n` }));
  await ctx.route('**/api/sessions/*/feed/stream**', (route) => {
    const feed = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: [said ? { at: now * 1000, ...said() } : { id: 'a1', seq: 1, step: 'message', role: 'assistant', at: now * 1000, parts: [{ type: 'text', text: `Here is the phone:\n\n\`${PICTURE}\`` }] }] };
    return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: snapshot\ndata: ${JSON.stringify(feed)}\n\n` });
  });
  const asked = { count: 0 };
  await ctx.route(/\/api\/fs\/(file|media)\?/, (route) => files(route, route.request().resourceType() === 'image' ? ++asked.count : asked.count));
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#pictures-1`);
  return { ctx, page, asked };
}
const whole = (route: Route) => route.fulfill({ body: PNG, contentType: 'image/png' });
/** Loaded, and its middle painted on the screen in its own color. */
async function drawn(page: Page, picture = 'img.md-picture') {
  await until(async () => await page.locator(picture).evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth === 64).catch(() => false), 15_000);
  const box = (await page.locator(picture).boundingBox())!;
  const shot = await page.screenshot({ clip: { x: box.x + box.width / 2, y: box.y + box.height / 2, width: 1, height: 1 } });
  const pixel = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    canvas.drawImage(image, 0, 0);
    return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, shot.toString('base64'));
  assert.ok(pixel.every((v, i) => Math.abs(v - TEAL[i]) < 12), `painted ${pixel}, not ${TEAL}`);
}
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

for (const look of ['stack', 'grid'] as const) {
  test(`a picture that takes another’s place in a message starts afresh, in a ${look}`, { skip, timeout: 60_000 }, async () => {
    const upload = (name: string) => `/home/studio/.cache/ah/uploads/2026-11-25T23-19-17-958Z-${name}.png`;
    let pictures = [upload('gone'), upload('other')];
    const { ctx, page } = await open(
      (route) => (new URL(route.request().url()).searchParams.get('path') === upload('gone') ? route.fulfill({ status: 404, json: { error: 'no such file' } }) : whole(route)),
      'light',
      () => ({ id: 'u1', seq: 1, step: 'message', role: 'user', parts: [{ type: 'text', text: `Look:\n${pictures.join('\n')}` }] }),
    );
    await page.evaluate((value) => localStorage.setItem('ah.pictures', value), look);
    await page.reload();
    await page.getByText('Picture not found').waitFor({ timeout: 15_000 });
    pictures = [upload('here'), upload('gone')];
    // The new one itself, not a neighbour that was loaded before it took another's place.
    await drawn(page, `${look === 'stack' ? '.pic-pile .top' : 'a.pic'} img[src*="-here.png"]`);
    // The one that is gone is under the pile's top, or has its own place in the grid.
    assert.equal(await page.getByText('Picture not found').count(), look === 'stack' ? 0 : 1);
    await ctx.close();
  });
}
