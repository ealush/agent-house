// What waits for an agent at work, in a session's box: one line, as high for one as for three; opened over your words, each can
// be moved, changed, sent now or taken out, and nothing but that button stops the turn. Real page → disposable host, a stand-in agent. No production state.
// AH_BOX_SHOTS=<dir> also writes the PR's pictures.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';
import { overHttp } from './overHttp.ts';
import { withoutWorker } from './withoutWorker.ts';
import { PAUSE_MS, SETTLE_MS } from '../../web/askGuard.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_BOX_SHOTS;
const agent = fileURLToPath(new URL('../fixtures/session-agent.js', import.meta.url));
const desktop: BrowserContextOptions = { viewport: { width: 1180, height: 760 } };
const phone: BrowserContextOptions = { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } };
const T = { skip, timeout: 90_000 };
let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-queue-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [{
        id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude', interruptKeys: ['Escape'],
        models: [{ id: 'opus', name: 'Opus 5.6', args: [], isDefault: true }, { id: 'sonnet', name: 'Sonnet 5.6', args: [] }], modelArgs: ['--model', '{model}'], effort: { args: ['--effort', '{level}'], levels: ['medium', 'high'] },
      }],
    });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = withoutWorker(await chromium.launch({ executablePath: chrome, args: ['--disable-lcd-text'] }));
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const windowOf = async (uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);

async function session(label: string): Promise<string> {
  const cwd = `${ah.dir}/files/${label.replace(/\W/g, '-')}`;
  mkdirSync(cwd, { recursive: true });
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd, label } });
  assert.equal(made.status, 201, made.body);
  const uid = made.json().uid;
  await until(async () => { const w = await windowOf(uid); return ['idle', 'attention'].includes(w?.status) && w.harnessId; }, 20_000, `${label} is up`);
  return uid;
}

async function open(options: BrowserContextOptions, uid: string, theme: 'light' | 'dark' = 'dark') {
  const ctx = await browser.newContext({ ...options, colorScheme: theme });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((theme) => {
    localStorage.setItem('ah.view', 'gui');
    localStorage.setItem('ah.theme', theme);
  }, theme);
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  const box = page.getByRole('form', { name: 'Message composer' });
  return { ctx, page, errors, box, words: box.getByRole('textbox', { name: 'Message', exact: true }) };
}
/** As long as a person takes to see that the rows have moved, or come: a pointer counts there from then on (still.ts). */
const noticed = (page: Page) => page.waitForTimeout(SETTLE_MS + 100);
const still = (l: Locator) => l.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))).then(() => {}));
const at = async (l: Locator) => (await l.boundingBox())!;
const shot = async (page: Page, name: string) => void (shots && (await page.waitForTimeout(350), await page.screenshot({ path: join(shots, `${name}.png`) })));
const say = (uid: string, text: string) => http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } });
const waits = async (uid: string) => ((await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json() as Array<{ text: string }>).map((q) => q.text);
const THREE = ['Then make the total stick to the top on phones, and keep it there while the list under it scrolls', 'Say what delivery costs', 'Write down what changed'];
async function works(uid: string) {
  await say(uid, 'SLOW 120000 refactor');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
}
/** What the page asked of the host that ends a turn. */
const stops = (page: Page) => { const seen: string[] = []; page.on('request', (r) => /\/(interrupt|send-now)$/.test(r.url()) && seen.push(r.url())); return seen; };

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: what waits is one line, as high for one as for three; open, it lies over the conversation, and the box and the chat stay`, T, async () => {
    const uid = await session(`Waits ${name}`);
    await works(uid);
    const { ctx, page, errors, box, words } = await open(options, uid);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    const line = box.locator('.queue-fold');
    await box.getByPlaceholder('Say what’s next').waitFor();
    assert.equal(await line.count(), 0, 'nothing waits: no line');
    await say(uid, THREE[0]);
    await line.waitFor();
    await still(box);
    const one = await at(box);
    // Two lines high it has a card's corners, the line inside them; a capsule's half circles cut off the line's own.
    const [corner, card] = await box.evaluate((el) => { const s = getComputedStyle(el); const rem = parseFloat(getComputedStyle(document.documentElement).fontSize); const c = s.getPropertyValue('--corner-composer').trim(); return [parseFloat(s.borderTopLeftRadius), parseFloat(c) * (c.endsWith('rem') ? rem : 1)]; });
    assert.ok(corner === card && corner * 2 < one.height, `corners of ${corner}, a card's are ${card}`);
    // Its place stands before its words are read.
    await line.getByText(THREE[0]).waitFor();
    assert.deepEqual(await at(box), one, 'no higher with them');
    assert.match((await line.innerText()).replace(/\s+/g, ' '), /^Next Then make the total stick/);
    await shot(page, `${name}-waits-one`);
    for (const text of THREE.slice(1)) await say(uid, text);
    await line.getByText('+2').waitFor();
    assert.deepEqual(await at(box), one, 'as high for three as for one');
    await shot(page, `${name}-waits`);
    const said = page.locator('.gui .msg').last();
    const [msg, foot] = [await at(said), await at(line)];
    await press(line);
    const list = box.getByRole('list', { name: 'Queued messages' });
    await list.waitFor();
    await still(box);
    assert.deepEqual(await list.locator('.queue-text').allInnerTexts(), THREE);
    assert.deepEqual([await at(said), await at(box), await at(line)], [msg, one, foot], 'the conversation, the box and what closes it stay');
    const open_ = await at(list);
    assert.ok(Math.abs(open_.y + open_.height - one.y) <= 1 && Math.abs(open_.width - one.width) <= 1, `it stands on the box: ${JSON.stringify({ open_, one })}`);
    assert.equal((await line.innerText()).trim(), 'One after each turn. Press one to change it');
    assert.equal(await list.getByRole('button', { name: 'Stop and send this now', exact: true }).count(), 3, 'what stops the turn says so');
    if (name === 'phone') for (const b of await list.getByRole('button').all()) { const r = await at(b); assert.ok(r.width >= 44 && r.height >= 44, `${await b.innerText()}: ${JSON.stringify(r)}`); }
    await shot(page, `${name}-waits-open`);
    // Another thing opened takes its place; Escape and what opened it close it; so does writing on.
    await press(line);
    await list.waitFor({ state: 'detached' });
    await press(line);
    await list.waitFor();
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'detached' });
    assert.equal((await windowOf(uid)).status, 'busy', 'Escape closed it, and stopped nothing');
    await press(line);
    await list.waitFor();
    await words.pressSequentially('And');
    await list.waitFor({ state: 'detached' });
    await press(line);
    await list.waitFor();
    await box.getByRole('button', { name: /^When it goes/ }).evaluate((el: HTMLElement) => el.click());
    await page.getByRole('menu', { name: 'When it goes' }).waitFor();
    assert.equal(await list.count(), 0, 'one thing at a time');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('desktop: by keys: a message is moved, taken out, put back by Undo, and changed; it goes back to its place', T, async () => {
  const uid = await session('Moves');
  await works(uid);
  for (const text of THREE) await say(uid, text);
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  const ended = stops(page);
  const line = box.locator('.queue-fold');
  await line.getByText('+2').waitFor();
  await line.focus();
  await page.keyboard.press('Enter');
  const list = box.getByRole('list', { name: 'Queued messages' });
  await list.waitFor();
  assert.ok(await line.evaluate((el) => el === document.activeElement), 'the keyboard stays on what opened it');
  await page.keyboard.press('Tab');
  assert.match(String(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))), /^Move “Then make the total/);
  await page.keyboard.press('ArrowDown');
  await until(async () => (await waits(uid)).join() === [THREE[1], THREE[0], THREE[2]].join(), 5000, 'one place down');
  await until(() => page.evaluate(() => /position 2 of 3$/.test(document.activeElement?.getAttribute('aria-label') ?? '')), 3000, 'the keyboard goes with it');
  // Out, and the keyboard is on Undo; pressed, the message is back in its place, and the keyboard with it.
  const second = list.locator('.queue-row').nth(1);
  await second.getByRole('button', { name: 'Remove' }).focus();
  await page.keyboard.press('Enter');
  await until(async () => (await waits(uid)).join() === [THREE[1], THREE[2]].join(), 5000, 'out');
  await until(() => page.evaluate(() => document.activeElement?.textContent === 'Undo'), 3000, 'the keyboard on Undo');
  await page.waitForTimeout(PAUSE_MS + 100);
  await page.keyboard.press('Enter');
  await until(async () => (await waits(uid)).join() === [THREE[1], THREE[0], THREE[2]].join(), 5000, 'back in its place');
  await until(async () => (await list.locator('.queue-row').count()) === 3, 5000, 'and the list still open');
  await until(() => second.getByRole('button', { name: 'Remove' }).evaluate((el) => el === document.activeElement), 3000, 'the keyboard on its row again');
  // Changed: in the box, the list closed, and queued again it goes back where it was.
  await noticed(page);
  await list.getByRole('button', { name: /^Change: Then make the total/ }).click();
  await until(async () => (await words.inputValue()) === THREE[0], 5000, 'in the box');
  await list.waitFor({ state: 'detached' });
  await until(() => words.evaluate((el) => el === document.activeElement), 3000, 'the keyboard in it');
  await page.keyboard.press('Control+a');
  await words.pressSequentially('Then make it stick');
  await page.keyboard.press('Enter');
  await until(async () => (await waits(uid)).join() === [THREE[1], 'Then make it stick', THREE[2]].join(), 8000, 'back where it was');
  assert.deepEqual(ended, [], 'none of it stopped the turn');
  // To send one now: it goes to the box, and you choose that there.
  await line.click();
  await noticed(page);
  await list.getByRole('button', { name: /^Change: Then make it stick/ }).click();
  await until(async () => (await words.inputValue()) === 'Then make it stick', 5000, 'in the box again');
  await box.getByRole('button', { name: /^When it goes/ }).click();
  await page.getByRole('menuitemradio', { name: /^Stop and send now/ }).click();
  // Right as it changes, a press on it does nothing yet (Composer.tsx).
  await page.waitForTimeout(500);
  await box.getByRole('button', { name: 'Stop and send', exact: true }).click();
  await until(() => ended.some((u) => u.endsWith('/send-now')), 10_000, 'it goes now');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Each is a moment that a slow computer or a slow line makes: the page draws its next frame late, or a list the host read before the move comes after it.
for (const late of ['the next frame', 'a list from before the move'])
  test(`desktop: ${late} comes late: a message moved by keys stays where it went, and Remove by key takes out that one`, T, async () => {
    const uid = await session(`Late ${late}`);
    await works(uid);
    for (const text of THREE) await say(uid, text);
    const { ctx, page, errors, box } = await open(desktop, uid);
    const line = box.locator('.queue-fold');
    await line.getByText('+2').waitFor();
    await line.focus();
    await page.keyboard.press('Enter');
    const list = box.getByRole('list', { name: 'Queued messages' });
    await list.waitFor();
    await page.keyboard.press('Tab');
    let comes = async () => {};
    if (late === 'the next frame') await page.evaluate(() => {
      const next = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (f) => next(() => setTimeout(() => f(performance.now()), 500));
    });
    else {
      const [asked, free, came, moved] = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
      let first = true;
      await page.route(/\/api\/sessions\/[^/]+\/queue(\?.*)?$/, async (route) => {
        if (route.request().method() !== 'GET' || !first) return route.continue();
        first = false;
        const response = await route.fetch();
        asked.resolve();
        await free.promise;
        await route.fulfill({ response });
        came.resolve();
      });
      await page.route(/\/queue\/[^/]+\/move$/, async (route) => {
        const response = await route.fetch();
        await moved.promise;
        await route.fulfill({ response });
      });
      await asked.promise;
      comes = async () => { free.resolve(); await came.promise; await page.waitForTimeout(200); };
      setTimeout(() => moved.resolve(), 3000);
    }
    await page.keyboard.press('ArrowDown');
    await until(async () => (await waits(uid)).join() === [THREE[1], THREE[0], THREE[2]].join(), 5000, 'one place down');
    await comes();
    assert.deepEqual(await list.locator('.queue-text').allInnerTexts(), [THREE[1], THREE[0], THREE[2]], 'it stays there');
    // Its handle, its words, Send now, Remove.
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    const on = () => page.evaluate(() => [document.activeElement?.getAttribute('aria-label'), document.activeElement?.closest('.queue-row')?.querySelector('.queue-text')?.textContent]);
    assert.deepEqual(await on(), ['Remove', THREE[0]]);
    await page.waitForTimeout(700);
    assert.deepEqual(await on(), ['Remove', THREE[0]], 'and the keyboard where you took it');
    await page.keyboard.press('Enter');
    await until(async () => (await waits(uid)).join() === [THREE[1], THREE[2]].join(), 5000, 'that one is out');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

// A slow line, or none for a while: the host has moved it, and the page hears of that only later.
test('desktop: while a move waits for its answer the list still says who is there: one you remove, one the agent has, one from elsewhere; the order stays yours', T, async () => {
  const uid = await session('A move held');
  await works(uid);
  for (const text of [...THREE, 'And the tax']) await say(uid, text);
  const { ctx, page, errors, box } = await open(desktop, uid);
  const line = box.locator('.queue-fold');
  await line.getByText('+3').waitFor();
  await line.click();
  const list = box.getByRole('list', { name: 'Queued messages' });
  const rows = list.getByRole('listitem');
  const shown = () => list.locator('.queue-text').allInnerTexts();
  await until(async () => (await rows.count()) === 4, 5000, 'all four');
  // The host hears of it only later: every list until then has the order from before.
  const free = Promise.withResolvers<void>();
  await page.route(/\/queue\/[^/]+\/move$/, async (route) => (await free.promise, route.continue()));
  await rows.nth(0).getByRole('button', { name: /^Move/ }).focus();
  await page.keyboard.press('ArrowDown');
  const moved = [THREE[1], THREE[0], THREE[2], 'And the tax'];
  assert.deepEqual(await shown(), moved);
  await noticed(page);
  const from = Date.now();
  await rows.nth(2).getByRole('button', { name: 'Remove' }).click();
  await until(async () => (await rows.count()) === 3, 2000, 'the one you removed is gone at once');
  assert.deepEqual(await shown(), [THREE[1], THREE[0], 'And the tax']);
  await say(uid, 'And one from the phone');
  await until(async () => (await rows.count()) === 4, 5000, 'one from another device');
  const tax = (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().find((q: { text: string }) => q.text === 'And the tax');
  await http(ah, 'DELETE', `/api/sessions/${uid}/queue/${tax.id}`);
  await until(async () => (await rows.count()) === 3, 5000, 'one taken elsewhere');
  assert.deepEqual(await shown(), [THREE[1], THREE[0], 'And one from the phone']);
  assert.deepEqual(await waits(uid), [THREE[0], THREE[1], 'And one from the phone'], 'and the host had heard nothing of the move');
  assert.ok(Date.now() - from < 20_000);
  free.resolve();
  await until(async () => (await waits(uid)).join() === [THREE[1], THREE[0], 'And one from the phone'].join(), 5000, 'the host has it');
  assert.deepEqual(await shown(), [THREE[1], THREE[0], 'And one from the phone']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: beside the chat too, a press where another one stood a moment ago takes nothing out, and the row you pressed says so', T, async () => {
  const uid = await session('Beside the chat');
  await works(uid);
  for (const text of THREE) await say(uid, text);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.addInitScript(() => (localStorage.setItem('ah.view', 'gui'), localStorage.setItem('ah.panel', 'queue')));
  await page.goto(`http://localhost:${ah.port}/#${uid}`);
  const rows = page.locator('.queue-dock .queue-rows > li');
  await until(async () => (await rows.count()) === 3, 15_000, 'all three');
  await page.waitForTimeout(800);
  const { x, y, width, height } = await at(rows.nth(0).getByRole('button', { name: 'Remove' }));
  const press = () => page.mouse.click(x + width / 2, y + height / 2);
  await press();
  await page.waitForFunction(() => document.querySelectorAll('.queue-dock .queue-rows > li').length === 2, null, { polling: 5, timeout: 10_000 });
  await page.waitForTimeout(60);
  await press();
  const said = await rows.evaluateAll((all) => all.map((li) => {
    const at = li.querySelector('.queue-text')!;
    const over = getComputedStyle(at, '::after');
    return [over.content.split(' / ')[0], getComputedStyle(at).color.replace(/^.*, /, ''), at.scrollWidth <= at.clientWidth];
  }));
  assert.deepEqual(said[0], ['"Not changed: the page had just moved."', '0)', true], 'in place of its words, whole');
  assert.equal(said[1][0], 'none');
  await page.getByRole('status').getByText('Not changed: the page had just moved.').waitFor({ state: 'attached', timeout: 2000 });
  await shot(page, 'not-changed-beside');
  await page.waitForTimeout(SETTLE_MS + 200);
  assert.deepEqual(await waits(uid), THREE.slice(1), 'nothing more is taken out');
  await press();
  await until(async () => (await waits(uid)).join() === THREE[2], 5000, 'once you can have seen it, the press counts');
  await ctx.close();
});

// Pressed at the very point where the middle one's Remove stood until the rows moved: by then it's another message's.
for (const what of ['another comes', 'the last goes'])
  test(`desktop: ${what} as you press Remove: the one that slid there stays, and it says so; once you can have seen it, a press counts`, T, async () => {
    const uid = await session(`Slides ${what}`);
    await works(uid);
    for (const text of THREE) await say(uid, text);
    const { ctx, page, errors, box } = await open(desktop, uid);
    const line = box.locator('.queue-fold');
    await line.getByText('+2').waitFor();
    await line.click();
    const rows = box.getByRole('list', { name: 'Queued messages' }).getByRole('listitem');
    await until(async () => (await rows.count()) === 3, 5000, 'all three');
    await page.waitForTimeout(600);
    const { x, y, width, height } = await at(rows.nth(1).getByRole('button', { name: 'Remove' }));
    const press = () => page.mouse.click(x + width / 2, y + height / 2);
    await page.mouse.move(x + width / 2, y + height / 2);
    const comes = what === 'another comes';
    if (comes) await say(uid, 'And one more');
    else await http(ah, 'DELETE', `/api/sessions/${uid}/queue/${(await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json()[2].id}`);
    await page.waitForFunction((n) => document.querySelectorAll('.queue-rows > li').length === n, comes ? 4 : 2, { polling: 5, timeout: 10_000 });
    const now = await waits(uid);
    await page.waitForTimeout(60);
    await press();
    assert.equal(await box.locator('.queue-line').evaluate((e) => getComputedStyle(e, '::after').content.split(' / ')[0]), '"Not changed: the page had just moved."');
    await shot(page, `not-changed-${comes ? 'comes' : 'goes'}`);
    await page.waitForTimeout(SETTLE_MS + 200);
    assert.deepEqual(await waits(uid), now, 'nothing is taken out');
    await press();
    const slid = THREE[comes ? 2 : 0];
    await until(async () => (await waits(uid)).join() === now.filter((t) => t !== slid).join(), 5000, 'the one that stands there now');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('desktop: Enter held, or pressed twice, does one thing to what waits: opens it, removes one, brings one back without sending it', T, async () => {
  const uid = await session('Held on what waits');
  await works(uid);
  for (const text of THREE) await say(uid, text);
  await until(async () => (await waits(uid)).length === 3, 10_000, 'three wait');
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  const seen = stops(page);
  page.on('request', (r) => r.method() === 'POST' && /\/send$/.test(r.url()) && seen.push(r.url()));
  const line = box.locator('.queue-fold');
  await line.waitFor();
  await page.waitForTimeout(600);
  const list = page.getByRole('list', { name: 'Queued messages' });
  const hold = async (repeats: number) => {
    await page.waitForTimeout(PAUSE_MS + 100);
    await page.keyboard.down('Enter');
    await page.waitForTimeout(300);
    for (let i = 0; i < repeats; i++) await page.keyboard.down('Enter').then(() => page.waitForTimeout(60));
    await page.keyboard.up('Enter');
    await page.waitForTimeout(500);
  };
  const twice = async () => {
    await page.waitForTimeout(PAUSE_MS + 100);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(700);
  };
  // An odd number of times and an even one: opened and closed again and again, one of them would end closed.
  for (const repeats of [7, 8]) {
    await line.focus();
    await hold(repeats);
    assert.equal(await list.count(), 1, `held for ${repeats} more: open`);
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'detached' });
  }
  await line.click();
  await list.getByRole('button', { name: 'Remove' }).first().focus();
  await hold(12);
  assert.deepEqual(await waits(uid), THREE.slice(1), 'Remove, held: that one, and it stays out');
  await list.getByRole('button', { name: 'Remove' }).first().focus();
  await twice();
  assert.deepEqual(await waits(uid), THREE.slice(2), 'and pressed twice');
  // Undo has the keyboard then: an Enter of its own is its.
  await page.waitForFunction(() => document.activeElement?.matches('.toast-undo'), null, { timeout: 3000 });
  await page.waitForTimeout(PAUSE_MS + 100);
  await page.keyboard.press('Enter');
  await until(async () => (await waits(uid)).length === 2 && (await list.getByRole('button', { name: 'Remove' }).count()) === 2, 5000, 'put back, and in the list');
  await noticed(page);
  await list.getByRole('button', { name: 'Remove' }).first().click();
  await until(async () => (await waits(uid)).length === 1 && (await list.getByRole('button', { name: 'Remove' }).count()) === 1, 5000, 'out again');
  await list.getByRole('button', { name: `Change: ${THREE[2]}` }).focus();
  await twice();
  await until(async () => (await words.inputValue()) === THREE[2], 5000, 'back in the box');
  assert.deepEqual([await waits(uid), seen], [[], []], 'and it stays there: nothing is sent or stopped');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone, light: one waits, open: it says so for one, a finger drags one of several, and a press beside it only closes it', T, async () => {
  const uid = await session('Drags');
  await works(uid);
  await say(uid, THREE[1]);
  const { ctx, page, errors, box } = await open(phone, uid, 'light');
  const line = box.locator('.queue-fold');
  await line.tap();
  const list = box.getByRole('list', { name: 'Queued messages' });
  await list.waitFor();
  assert.equal((await line.innerText()).trim(), 'After this turn. Press it to change it');
  assert.equal(await list.locator('.queue-grip').count(), 0, 'one alone has nowhere to go');
  for (const text of [THREE[0], THREE[2]]) await say(uid, text);
  await until(async () => (await list.locator('.queue-grip').count()) === 3, 8000, 'three to move');
  await shot(page, 'phone-light-waits-open');
  const grip = await at(list.locator('.queue-grip').first());
  const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
  const cdp = await ctx.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', dy = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + dy }] });
  await touch('touchStart');
  for (let i = 1; i <= 8; i++) await touch('touchMove', i * 20);
  await touch('touchEnd');
  await until(async () => (await waits(uid)).join() === [THREE[0], THREE[2], THREE[1]].join(), 5000, 'last now');
  await page.touchscreen.tap(195, 160);
  await list.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: any one that waits can be sent now from the list, whose button says that it stops the turn; the others wait on, in their order`, T, async () => {
    const uid = await session(`Now ${name}`);
    await works(uid);
    for (const text of THREE) await say(uid, text);
    const { ctx, page, errors, box } = await open(options, uid);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    const calls = stops(page);
    await box.getByText('+2').waitFor();
    await press(box.locator('button.queue-fold'));
    const list = box.getByRole('list', { name: 'Queued messages' });
    await list.waitFor();
    await still(list);
    const now = list.getByRole('button', { name: 'Stop and send this now', exact: true });
    assert.equal(await now.count(), 3, 'each has it');
    assert.equal(await list.getByRole('button', { name: 'Remove', exact: true }).count(), 3);
    const row = list.getByRole('listitem').filter({ hasText: THREE[1] });
    const [bolt, cross] = [await at(row.getByRole('button', { name: 'Stop and send this now' })), await at(row.getByRole('button', { name: 'Remove' }))];
    if (name === 'phone') assert.ok([bolt, cross].every((b) => b.width >= 44 && b.height >= 44) && cross.x - bolt.x - bolt.width >= 8, `a finger wide, and apart: ${JSON.stringify({ bolt, cross })}`);
    assert.deepEqual(calls, [], 'nothing stops the turn before that');
    await shot(page, `${name}-waits-open`);
    await press(row.getByRole('button', { name: 'Stop and send this now' }));
    await until(async () => (await waits(uid)).join() === [THREE[0], THREE[2]].join(), 15_000, 'the others wait on');
    await until(async () => (await page.locator('.gui .msg').allInnerTexts()).some((t) => t.includes(THREE[1])), 15_000, 'it is in the conversation');
    assert.equal(calls.filter((u) => u.endsWith('/send-now')).length, 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

/** From Enter on, frame by frame: do these words stand in sight somewhere outside the box you wrote them in? Ends `ms` after they left it. */
const watch = (page: Page, text: string, ms: number) => page.evaluate(({ text, ms }) => new Promise<{ frames: number; without: number[]; where: string[] }>((done) => {
  const area = document.querySelector<HTMLTextAreaElement>('.composer textarea')!;
  const where: string[] = [];
  const without: number[] = [];
  let [left, frames] = [0, 0];
  const look = () => {
    const now = performance.now();
    if (!left && !area.value) left = now;
    if (left) {
      frames++;
      const on = [...document.querySelectorAll<HTMLElement>('.gui .msg, .queue-fold, .queue-rows li')].find((e) => {
        const r = e.getBoundingClientRect();
        return e.innerText.includes(text) && r.height > 0 && r.top < innerHeight && r.bottom > 0 && getComputedStyle(e).visibility !== 'hidden';
      });
      const at = on ? (on.matches('.msg') ? 'chat' : 'line') : 'nowhere';
      if (where.at(-1) !== at) where.push(at);
      if (!on) without.push(Math.round(now - left));
      if (now - left > ms) return done({ frames, without, where });
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}), { text, ms });
const sideways: BrowserContextOptions = { ...phone, viewport: { width: 844, height: 390 } };
const YOURS = 'And one more, from me';
for (const [name, options, before] of [
  ['phone: others wait, folded', phone, async () => {}],
  ['desktop: others wait, folded', desktop, async () => {}],
  ['phone held sideways', sideways, async () => {}],
  ['phone: the connection is lost', phone, async (page: Page) => page.context().setOffline(true)],
] as const)
  test(`${name}: what you send stands in the line from the first frame, and then the next one does again`, T, async () => {
    const uid = await session(name);
    await works(uid);
    for (const text of THREE.slice(0, 2)) await say(uid, text);
    const { ctx, page, box, words } = await open(options, uid);
    const line = box.locator('.queue-fold');
    await box.getByText('+1').waitFor();
    await still(box);
    const high = (await at(line)).height;
    await words.fill(YOURS);
    await before(page);
    const seen = watch(page, YOURS, 3000);
    await box.getByRole('button', { name: 'Send after this turn' }).click();
    const { frames, without, where } = await seen;
    assert.ok(frames > 20, `${frames} frames`);
    assert.deepEqual([without, where], [[], ['line']], 'in sight all the time');
    assert.match((await line.innerText()).replace(/\s+/g, ' '), new RegExp(`^Queued ${YOURS}.*\\+2`));
    assert.equal((await at(line)).height, high, 'and the line is as high as before');
    await shot(page, `${name.replace(/\W+/g, '-')}-added`);
    await page.context().setOffline(false);
    await until(async () => /^Next Then make/.test((await line.innerText()).replace(/\s+/g, ' ')), 15_000, 'the next one again');
    assert.deepEqual(await waits(uid), [...THREE.slice(0, 2), YOURS], 'it waits last, once');
    await ctx.close();
  });

for (const [name, options, others] of [['phone', phone, 0], ['phone', phone, 2], ['desktop', desktop, 0], ['desktop', desktop, 2], ['phone, with less motion', { ...phone, reducedMotion: 'reduce' }, 1]] as const)
  test(`${name}, ${others || 'none'} waiting: your words come to the line from where you wrote them, once, and nothing else moves for it`, T, async () => {
    const uid = await session(`flies ${name} ${others}`);
    await works(uid);
    for (const text of THREE.slice(0, others)) await say(uid, text);
    const { ctx, page, box, words } = await open(options as BrowserContextOptions, uid);
    if (others) await box.locator('.queue-fold').waitFor();
    await words.fill(YOURS);
    await still(box);
    const wrote = await at(words);
    const seen = page.evaluate((text) => new Promise<Array<{ ms: number; x: number; y: number; label: number }>>((done) => {
      const out: Array<{ ms: number; x: number; y: number; label: number }> = [];
      let since = 0;
      const look = () => {
        const el = document.querySelector('.composer .queue-words');
        if (el?.textContent === text) {
          since ||= performance.now();
          const r = el.getBoundingClientRect();
          out.push({ ms: Math.round(performance.now() - since), x: Math.round(r.left), y: Math.round(r.top), label: Math.round(document.querySelector('.composer .queue-label')!.getBoundingClientRect().left) });
        }
        // Until "Queuing…" may stand under them, 600 ms on: a slow host's.
        if (since && performance.now() - since > 550) return done(out);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }), YOURS);
    await box.getByRole('button', { name: 'Send after this turn' }).click();
    const frames = await seen;
    const [first, last] = [frames[0], frames.at(-1)!];
    const how = JSON.stringify([wrote, frames.filter((f, i) => !i || f.y !== frames[i - 1].y || f.x !== frames[i - 1].x)]);
    if (name.endsWith('less motion')) assert.ok(frames.every((f) => f.y === last.y && f.x === last.x), how);
    else {
      assert.ok(first.y > last.y + 15 && first.y >= wrote.y && first.y < wrote.y + 14, `from the box: ${how}`);
      assert.ok(first.x < last.x - 10 && first.x >= wrote.x && first.x < wrote.x + 14, `and its left: ${how}`);
      assert.ok(frames.findLast((f) => f.y > last.y + 2)!.ms < 400, `there soon: ${how}`);
    }
    assert.equal(new Set(frames.map((f) => f.label)).size, 1, 'the word before them stands');
    // What the line says next (the one before yours, or yours again after a reload) is just there.
    if (others) await until(async () => /^Next Then make/.test((await box.locator('.queue-fold').innerText()).replace(/\s+/g, ' ')), 15_000, 'the next one again');
    assert.equal(await box.locator('.queue-words').evaluate((el) => el.getAnimations().length), 0);
    await ctx.close();
  });

test('phone: a message of several lines comes to the line without going over the conversation', T, async () => {
  const uid = await session('flies in lines');
  await works(uid);
  const { ctx, page, box, words } = await open(phone as BrowserContextOptions, uid);
  await words.fill(`One ${'more long word '.repeat(12)}\nand a line\nand another`);
  await still(box);
  const seen = page.evaluate(() => new Promise<number[][]>((done) => {
    const out: number[][] = [];
    const look = () => {
      const el = document.querySelector('.composer .queue-words');
      if (el?.textContent?.startsWith('One')) out.push([el.getBoundingClientRect().left, el.getBoundingClientRect().top, el.closest('.queue-fold')!.getBoundingClientRect().top].map(Math.round));
      out.length < 30 ? requestAnimationFrame(look) : done(out);
    };
    requestAnimationFrame(look);
  }));
  await box.getByRole('button', { name: 'Send after this turn' }).click();
  const frames = await seen;
  assert.ok(frames[0][0] < frames.at(-1)![0] - 10, `from the left: ${JSON.stringify(frames)}`);
  assert.ok(frames.every(([, top, line]) => top >= line), `never over its line: ${JSON.stringify(frames)}`);
  await ctx.close();
});

for (const others of [0, 1])
  test(`phone: the queue's own part is still on its way, ${others ? 'one waits' : 'nothing waits yet'}: what you send stands there all the same`, T, async () => {
    const uid = await session(`Late part ${others}`);
    await works(uid);
    if (others) await say(uid, THREE[0]);
    let come = () => {};
    const held = new Promise<void>((r) => (come = r));
    const ctx = await browser.newContext({ ...phone, colorScheme: 'dark' });
    await ctx.route(/\/QueueTray[^/]*\.js/, async (r) => (await held, r.continue()));
    const page = await ctx.newPage();
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
    const box = page.getByRole('form', { name: 'Message composer' });
    await box.getByRole('textbox', { name: 'Message', exact: true }).fill(YOURS);
    const seen = watch(page, YOURS, 2500);
    await box.getByRole('button', { name: 'Send after this turn' }).click();
    setTimeout(come, 1200);
    const { without, where } = await seen;
    assert.deepEqual([without, where], [[], ['line']], 'in sight all the time');
    assert.deepEqual((await waits(uid)).at(-1), YOURS);
    await ctx.close();
  });

/** The session list's news reaches the page `ms` later than it would. */
const newsLate = (page: Page, ms: number) => page.addInitScript((ms) => {
  const Real = window.EventSource;
  window.EventSource = class extends Real {
    override addEventListener(type: string, fn: any, o?: any) {
      super.addEventListener(type, (e: Event) => void setTimeout(() => (typeof fn === 'function' ? fn.call(this, e) : fn.handleEvent(e)), ms), o);
    }
  } as typeof EventSource;
}, ms);
/** What the line says, each time anything on the page changes, also between two frames: from now until `stop`. */
const everyWord = (page: Page) => page.evaluate(() => {
  const said: string[] = ((window as any).said = []);
  const look = () => {
    const now = document.querySelector<HTMLElement>('.queue-fold')?.innerText.replace(/\s+/g, ' ').trim() ?? 'nothing';
    if (said.at(-1) !== now) said.push(now);
  };
  look();
  new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
});

for (const others of [0, 1]) for (const late of ['the session list', 'the host’s answer'] as const)
  test(`phone: ${late} comes late, ${others ? 'one waits' : 'nothing waits yet'}: the line says the same all along, also as the queue's own part comes`, T, async () => {
    const uid = await session(`Late, ${late} ${others}`);
    await works(uid);
    if (others) await say(uid, THREE[0]);
    let come = () => {};
    const held = new Promise<void>((r) => (come = r));
    const ctx = await browser.newContext({ ...phone, colorScheme: 'dark' });
    await ctx.route(/\/QueueTray[^/]*\.js/, async (r) => (await held, r.continue()));
    const page = await ctx.newPage();
    await overHttp(page);
    if (late === 'the session list') await newsLate(page, 500);
    else await page.route('**/api/sessions/*/send', async (route) => {
      const response = await route.fetch();
      await new Promise((done) => setTimeout(done, 500));
      await route.fulfill({ response });
    });
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
    const box = page.getByRole('form', { name: 'Message composer' });
    await box.getByRole('textbox', { name: 'Message', exact: true }).fill(YOURS);
    if (others) await box.locator('.queue-fold').waitFor();
    await box.getByRole('button', { name: 'Send after this turn' }).click();
    await box.locator('.queue-fold').getByText(YOURS).waitFor();
    await everyWord(page);
    await until(async () => (await waits(uid)).at(-1) === YOURS, 10_000, 'the host has it');
    await page.waitForTimeout(1200);
    come();
    await box.locator('.queue-tray:not(.waiting)').waitFor({ timeout: 10_000 });
    await page.waitForTimeout(400);
    const said = await page.evaluate(() => (window as any).said as string[]);
    assert.deepEqual(said.map((t) => t.replace(/ more$/, '')), [others ? `Queued ${YOURS} +1` : `Next ${YOURS}`]);
    await ctx.close();
  });

const LONG = 'SLOW 30000 and the first of them';
for (const [what, before, after, says] of [
  ['one that waited goes in', [LONG], [YOURS], `Next ${YOURS}`],
  ['one that waited is removed', [THREE[0]], [YOURS], `Next ${YOURS}`],
  ['another device adds one', [THREE[0]], [THREE[0], THREE[1], YOURS], `Queued ${YOURS} +2`],
] as const)
  test(`phone: ${what} at the moment yours joins: the line counts right, before the queue's own part comes and after`, T, async () => {
    const uid = await session(what);
    if (what === 'one that waited goes in') {
      await say(uid, 'SLOW 7000 refactor');
      await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
    } else await works(uid);
    for (const text of before) await say(uid, text);
    let come = () => {};
    const held = new Promise<void>((r) => (come = r));
    const ctx = await browser.newContext({ ...phone, colorScheme: 'dark' });
    await ctx.route(/\/QueueTray[^/]*\.js/, async (r) => (await held, r.continue()));
    const page = await ctx.newPage();
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.route('**/api/sessions/*/send', async (route) => {
      const [first] = (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json() as Array<{ id: string }>;
      if (what === 'another device adds one') await say(uid, THREE[1]);
      else {
        if (what === 'one that waited is removed') await http(ah, 'DELETE', `/api/sessions/${uid}/queue/${first.id}`);
        await until(async () => !(await waits(uid)).length, 15_000, 'it left');
        // Its turn has begun: between the two it's nobody's, and yours would go in at once.
        if (what === 'one that waited goes in') {
          await page.locator('.gui .msg').filter({ hasText: LONG }).waitFor();
          await until(async () => { const w = await windowOf(uid); return w?.status === 'busy' && !w.delivering; }, 10_000, 'working on it');
        }
      }
      await route.continue();
    });
    await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
    const box = page.getByRole('form', { name: 'Message composer' });
    const line = box.locator('.queue-fold');
    await line.waitFor();
    await box.getByRole('textbox', { name: 'Message', exact: true }).fill(YOURS);
    await box.getByRole('button', { name: 'Send after this turn' }).click();
    await line.getByText(YOURS).waitFor();
    await everyWord(page);
    await until(async () => (await waits(uid)).join() === after.join(), 15_000, 'the host has it so');
    await page.waitForTimeout(1000);
    const now = async () => (await line.innerText()).replace(/\s+/g, ' ').replace(/ more$/, '').trim();
    assert.equal(await now(), says);
    come();
    await box.locator('.queue-tray:not(.waiting)').waitFor({ timeout: 10_000 });
    await page.waitForTimeout(400);
    assert.equal(await now(), says, 'and with its own part');
    const said = await page.evaluate(() => (window as any).said as string[]);
    assert.deepEqual(said.filter((t) => !t.includes(YOURS)), [], `yours all the time: ${said.join(' | ')}`);
    await ctx.close();
  });

test('phone: the queue lets one go before the session list says so: in the line, then in the conversation, never nowhere', T, async () => {
  const uid = await session('Goes in');
  await say(uid, 'SLOW 9000 refactor');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  await say(uid, YOURS);
  const ctx = await browser.newContext({ ...phone, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await overHttp(page);
  // Longer than the queue asks again by itself: it hears of it first.
  await newsLate(page, 3500);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('form', { name: 'Message composer' }).locator('.queue-fold').getByText(YOURS).waitFor({ timeout: 20_000 });
  await page.evaluate((text) => {
    const where: string[] = ((window as any).where = []);
    const look = () => {
      const now = ['.queue-fold', '.gui .msg'].filter((q) => [...document.querySelectorAll<HTMLElement>(q)].some((e) => e.innerText.includes(text))).map((q) => (q === '.gui .msg' ? 'chat' : 'line')).join(' and ') || 'nowhere';
      if (where.at(-1) !== now) where.push(now);
    };
    look();
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
  }, YOURS);
  assert.deepEqual(await waits(uid), [YOURS], 'it waits as the page opens');
  await until(async () => !(await waits(uid)).length, 20_000, 'it went in');
  await page.locator('.gui .msg').filter({ hasText: YOURS }).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(600);
  const where = await page.evaluate(() => (window as any).where as string[]);
  assert.deepEqual([where.includes('nowhere'), where.at(-1)], [false, 'chat'], where.join(', '));
  await ctx.close();
});

test('phone: the turn has ended and the page never heard: what you send stands in the line, then in the conversation, never nowhere', T, async () => {
  const uid = await session('Never heard');
  await say(uid, 'SLOW 6000 refactor');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  const ctx = await browser.newContext({ ...phone, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await overHttp(page);
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'gui');
    // A stream that has gone quiet: open, and nothing comes.
    const Real = window.EventSource;
    window.EventSource = class extends Real {
      override addEventListener(type: string, fn: any, o?: any) {
        super.addEventListener(type, (e: Event) => ((window as any).deaf ? undefined : typeof fn === 'function' ? fn.call(this, e) : fn.handleEvent(e)), o);
      }
    } as typeof EventSource;
  });
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const box = page.getByRole('form', { name: 'Message composer' });
  await box.getByPlaceholder('Say what’s next').waitFor();
  await page.evaluate(() => void ((window as any).deaf = true));
  // It would ask for itself, once the stream is quiet.
  await ctx.route(/\/api\/state/, (r) => r.abort());
  await until(async () => (await windowOf(uid))?.status !== 'busy', 20_000, 'its turn is over');
  await box.getByRole('textbox', { name: 'Message', exact: true }).fill(YOURS);
  const seen = watch(page, YOURS, 3000);
  await box.getByRole('button', { name: 'Send after this turn' }).click();
  const { without, where } = await seen;
  assert.deepEqual(without, [], `in sight all the time: ${where}`);
  assert.equal(where.at(-1), 'chat', String(where));
  await ctx.close();
});
