// A session's message box: your words over its bottom line, which stays where it is; what opens stands over the words;
// and while the agent works it says when they go, and Send says when it stops the turn. Real page → disposable host, a
// stand-in agent. No production state. AH_BOX_SHOTS=<dir> also writes the PR's pictures.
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
import { withoutWorker } from './withoutWorker.ts';
import { PAUSE_MS } from '../../web/askGuard.ts';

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
  scratch = mkdtempSync(join(tmpdir(), 'ah-box-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [{ id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude', interruptKeys: ['Escape'],
        models: [{ id: 'opus', name: 'Opus 5.6', args: [], isDefault: true }], modelArgs: ['--model', '{model}'], effort: { args: ['--effort', '{level}'], levels: ['medium', 'high'] } }],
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

/** A turn that runs until it's stopped. */
async function works(uid: string) {
  const sent = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 120000 refactor', enter: true } });
  assert.ok(sent.status < 300, sent.body);
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
}

async function open(options: BrowserContextOptions, uid: string, theme: 'light' | 'dark' = 'dark', prepare?: (page: Page) => Promise<void>) {
  const ctx = await browser.newContext({ ...options, colorScheme: theme });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((theme) => {
    localStorage.setItem('ah.view', 'gui');
    localStorage.setItem('ah.theme', theme);
  }, theme);
  await prepare?.(page);
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  const box = page.getByRole('form', { name: 'Message composer' });
  return { ctx, page, errors, box, words: box.getByRole('textbox', { name: 'Message', exact: true }) };
}
/** At rest: nothing in it moves, and no press holds it down. (Chromium draws a tapped button pressed for about 150 ms, 3 % smaller.) */
const still = async (l: Locator) => {
  await until(() => l.evaluate((el) => !el.matches(':active') && !el.querySelector(':active')), 3000, 'let go');
  await l.evaluate((el) => Promise.all((el.closest('.opens') ?? el).getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))).then(() => {}));
};
/** Words in it that don't fit where they stand. */
const cut = (l: Locator) => l.evaluate((el) => [...el.querySelectorAll('span')].filter((s) => s.scrollWidth > s.clientWidth).map((s) => `${s.textContent}: ${s.clientWidth} of ${s.scrollWidth}`));
const at = async (l: Locator) => (await l.boundingBox())!;
const shot = async (page: Page, name: string) => void (shots && (await page.waitForTimeout(350), await page.screenshot({ path: join(shots, `${name}.png`) })));

/** Its own words gone, for the next one that opens it. */
async function leave(ctx: { close: () => Promise<void> }, page: Page, words: Locator, errors: string[]) {
  await words.fill('');
  await page.waitForTimeout(700);
  assert.deepEqual(errors, []);
  await ctx.close();
}

test('desktop: your words are over its bottom line, which stays where it is as they grow', T, async () => {
  const uid = await session('Bottom line');
  for (const theme of ['dark', 'light'] as const) {
    const { ctx, page, errors, box, words } = await open(desktop, uid, theme);
    await box.getByPlaceholder(/^Message/).waitFor();
    const add = box.getByRole('button', { name: 'Add to message' });
    const model = box.getByRole('button', { name: 'Session settings' });
    assert.match(await model.innerText(), /^Opus 5\.6/, 'what your words go to');
    assert.deepEqual(await cut(model), [], 'all of it');
    const [rest, line, mic] = [await at(box), await at(add), await at(box.getByRole('button', { name: 'Dictate' }))];
    const field = await at(words);
    assert.ok(field.y + field.height <= line.y + 3, `over the line: ${JSON.stringify({ field, line })}`);
    assert.ok(field.width >= rest.width - 20, `as wide as the box: ${field.width} of ${rest.width}`);
    assert.ok(Math.abs(rest.x + rest.width - mic.x - mic.width - 8) <= 1, 'with nothing to send the microphone has the corner');
    await shot(page, `desktop-${theme}-rest`);
    await words.fill('Then make the total stick');
    const send = box.getByRole('button', { name: 'Send', exact: true });
    await still(send);
    const corner = await at(send);
    assert.deepEqual([await at(box), await at(add)], [rest, line], 'the first words move nothing');
    await shot(page, `desktop-${theme}-words`);
    await words.fill('One\nTwo\nThree\nFour');
    assert.deepEqual([await at(add), await at(send)], [line, corner], 'nor do more lines: the box grows upward');
    assert.ok((await at(box)).height > rest.height + 60);
    // What opens stands on the box, as wide as it, and moves neither it nor the conversation.
    const [before, said] = [await at(box), await at(page.locator('.gui .msg').last())];
    await add.click();
    const menu = page.getByRole('menu', { name: 'Add to message' });
    await menu.waitFor();
    await still(menu);
    const lid = await at(menu);
    assert.ok(Math.abs(lid.x - before.x) <= 1 && Math.abs(lid.width - before.width) <= 1 && Math.abs(lid.y + lid.height - before.y) <= 1, `one with the box: ${JSON.stringify({ lid, before })}`);
    assert.deepEqual([await at(box), await at(page.locator('.gui .msg').last())], [before, said]);
    await shot(page, `desktop-${theme}-add`);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await leave(ctx, page, words, errors);
  }
});

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: what the box opens can be pressed as it comes up, every row where it will stand`, T, async () => {
    const uid = await session(`At once ${name}`);
    const { ctx, page, errors, box } = await open(options, uid);
    await box.getByRole('button', { name: 'Add to message' }).waitFor();
    // What + holds is fetched once the page is up.
    await page.waitForTimeout(1500);
    const seen = await box.getByRole('button', { name: 'Add to message' }).evaluate(async (add: HTMLElement) => {
      add.click();
      let menu: HTMLElement | null = null;
      const until = performance.now() + 3000;
      while (!(menu = document.querySelector<HTMLElement>('[role=menu]:has([role=menuitem])')) && performance.now() < until) await new Promise(requestAnimationFrame);
      if (!menu) return null;
      const coming = (menu.closest('.opens') ?? menu).getAnimations().filter((a) => a.playState === 'running').length;
      const rows = [...menu.querySelectorAll<HTMLElement>('[role=menuitem]')];
      return { coming, rows: rows.length, missed: rows.filter((row) => { const r = row.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[role=menuitem]') !== row; }).map((row) => row.innerText) };
    });
    assert.ok(seen?.coming && seen.rows > 1, `looked at while it comes up: ${JSON.stringify(seen)}`);
    assert.deepEqual(seen.missed, []);
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('phone: one line until you are in it, then open; empty and left, one line again', T, async () => {
  const uid = await session('One line');
  for (const theme of ['dark', 'light'] as const) {
    const { ctx, page, errors, box, words } = await open(phone, uid, theme);
    await box.getByPlaceholder(/^Message/).waitFor();
    assert.equal((await at(box)).height, 56);
    const settings = box.getByRole('button', { name: /^Session settings: Opus 5\.6/ });
    assert.equal(await settings.innerText(), '', 'no room for what it goes to: the sign alone, and its name for a screen reader');
    await shot(page, `phone-${theme}-rest`);
    const foot = (await at(box)).y + (await at(box)).height;
    await words.tap();
    await until(async () => (await at(box)).height > 90, 3000, 'open');
    assert.match(await settings.innerText(), /^Opus 5\.6/, 'what it goes to');
    assert.deepEqual(await cut(settings), [], 'all of it');
    assert.equal(await box.evaluate((el) => getComputedStyle(el).borderEndStartRadius), '24px', 'a card now, not a pill');
    assert.ok(Math.abs((await at(box)).y + (await at(box)).height - foot) <= 1, 'it opens upward');
    await words.fill('Then make the total stick');
    const [open1, add1] = [await at(box), await at(box.getByRole('button', { name: 'Add to message' }))];
    await shot(page, `phone-${theme}-words`);
    await words.fill('Then make the total stick to the top of the page on phones, too, and say what delivery costs');
    assert.deepEqual(await at(box.getByRole('button', { name: 'Add to message' })), add1);
    assert.ok((await at(box)).height > open1.height);
    await words.blur();
    await page.waitForTimeout(700);
    assert.ok((await at(box)).height > open1.height, 'with words in it, it stays open');
    await words.fill('');
    await words.blur();
    await until(async () => (await at(box)).height === 56, 3000, 'one line again');
    await box.getByRole('button', { name: 'Add to message' }).tap();
    await page.getByRole('menu', { name: 'Add to message' }).waitFor();
    await shot(page, `phone-${theme}-add`);
    await page.keyboard.press('Escape');
    await leave(ctx, page, words, errors);
  }
});

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: while it works the box says your words go in after this turn; chosen, Send stops it and says so`, T, async () => {
    const uid = await session(`When ${name}`);
    await works(uid);
    const { ctx, page, errors, box, words } = await open(options, uid);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    const calls: string[] = [];
    page.on('request', (r) => r.method() === 'POST' && /\/(send|send-now|interrupt)$/.test(r.url()) && calls.push(r.url().split('/').at(-1)!));
    await box.getByPlaceholder('Say what’s next').waitFor();
    // Nothing written: Stop and the microphone, off from each other. With a pointer Stop has the corner, as Send does; a phone's microphone stays where it was.
    const [stop, mic, all] = [await at(box.getByRole('button', { name: 'Stop', exact: true })), await at(box.getByRole('button', { name: 'Dictate' })), await at(box)];
    const [left, corner] = name === 'phone' ? [stop, mic] : [mic, stop];
    assert.ok(Math.abs(all.x + all.width - corner.x - corner.width - 8) <= 7 && left.x + left.width <= corner.x - 7, `Stop is off from the microphone: ${JSON.stringify({ stop, mic, all })}`);
    await shot(page, `${name}-dark-stop`);
    // Its settings are one press away, whatever it's at and whatever is in the box.
    const settings = box.getByRole('button', { name: /^Session settings: Opus 5\.6/ });
    const sheet = page.getByRole('dialog', { name: 'Session settings', exact: true });
    const reached = async (why: string) => {
      const said = await settings.innerText();
      assert.ok(name === 'desktop' ? /^Opus 5\.6/.test(said) : said === '', `${why}: ${said}`);
      await still(settings);
      const r = await at(settings);
      if (name === 'phone') assert.ok(r.width >= 44 && r.height >= 44, `${why}: ${JSON.stringify(r)}`);
      await press(settings);
      await sheet.waitFor();
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'detached' });
    };
    await reached('at work, nothing written');
    await words.fill('Then make the total stick');
    const when = box.locator('.composer-when');
    await when.waitFor();
    await reached('at work, words in the box');
    assert.equal(await when.innerText(), 'After this turn');
    await box.getByRole('button', { name: 'Send after this turn', exact: true }).waitFor();
    await shot(page, `${name}-dark-after`);
    const [before, said] = [await at(box), await at(page.locator('.gui .msg').last())];
    await press(when);
    const menu = page.getByRole('menu', { name: 'When it goes' });
    const [after, now] = [menu.getByRole('menuitemradio', { name: /^After this turn/ }), menu.getByRole('menuitemradio', { name: /^Stop and send now/ })];
    await now.waitFor();
    assert.deepEqual([await after.getAttribute('aria-checked'), await now.getAttribute('aria-checked')], ['true', 'false']);
    assert.match(await after.innerText(), /It has been at it for \d+s/);
    assert.match(await now.innerText(), /It stops /);
    await still(menu);
    assert.deepEqual([await at(box), await at(page.locator('.gui .msg').last())], [before, said], 'nothing moves for it');
    await shot(page, `${name}-dark-when`);
    await press(now);
    await menu.waitFor({ state: 'detached' });
    const stops = box.getByRole('button', { name: 'Stop and send', exact: true });
    assert.equal(await stops.innerText(), 'Stop and send', 'it says what it does');
    assert.equal(await when.innerText(), name === 'phone' ? '' : 'Now', 'a phone has no room to say it twice');
    assert.equal(await when.getAttribute('aria-label'), 'When it goes: now');
    assert.deepEqual(calls, [], 'choosing sends nothing');
    await shot(page, `${name}-dark-stops`);
    if (name === 'phone')
      for (const width of [320, 344, 360, 375, 390, 430]) {
        for (const now of [true, false]) {
          await page.setViewportSize({ width, height: 844 });
          if ((await stops.count() === 1) !== now) {
            await press(when);
            await press(now ? menu.getByRole('menuitemradio', { name: /^Stop and send now/ }) : after);
          }
          for (const b of [settings, when, box.locator('.send-btn')]) await still(b);
          const [form, ...line] = await Promise.all([box, box.locator('.composer-add'), settings, when, box.getByRole('button', { name: 'Dictate' }), box.locator('.send-btn')].map(at));
          const fits = line.every((r, i) => r.width >= 44 && r.height >= 44 && r.y === line[0].y && (!i || r.x >= line[i - 1].x + line[i - 1].width) && r.x + r.width <= form.x + form.width);
          assert.ok(fits, `${width}${now ? ', now' : ''}: one line, each a finger wide: ${JSON.stringify({ form, line })}`);
          assert.deepEqual(await cut(when), [], `${width}: nothing cut`);
        }
      }
    // Taken back, and chosen again.
    if (await stops.count()) {
      await press(when);
      await press(after);
    }
    await box.getByRole('button', { name: 'Send after this turn', exact: true }).waitFor();
    // A press right behind the change was meant for what stood there: the button does nothing yet.
    await press(when);
    await now.evaluate((el: HTMLElement) => {
      el.click();
      const early = () => {
        const send = document.querySelector<HTMLElement>('.message-box .send-btn.stops');
        if (!send) return void requestAnimationFrame(early);
        send.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
        send.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
        send.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        document.documentElement.dataset.early = '1';
      };
      early();
    });
    await page.locator('html[data-early]').waitFor({ state: 'attached' });
    await page.waitForTimeout(600);
    assert.deepEqual(calls, [], 'nothing stopped, nothing sent');
    assert.equal(await words.inputValue(), 'Then make the total stick');
    await press(stops);
    await until(() => calls.includes('send-now'), 15_000, `it goes in now: ${calls}`);
    await page.locator('.gui-feed .msg.user', { hasText: 'Then make the total stick' }).waitFor({ timeout: 20_000 });
    await leave(ctx, page, words, errors);
  });

// Safari's keyboard stands over the page and tells the visual viewport: there the box has the keyboard as the finger lifts
// (keyboardRide.ts), with the tap's click still to come.
test('phone: a tap on your words opens the box and nothing that comes up under the finger', T, async () => {
  const uid = await session('Tapped');
  const { ctx, page, errors, box, words } = await open(phone, uid, 'dark', (page) => page.addInitScript(() => {
    const vv = new EventTarget();
    const is = { height: () => innerHeight, width: () => innerWidth, offsetTop: () => 0, offsetLeft: () => 0, pageTop: () => scrollY, scale: () => 1 };
    Object.defineProperties(vv, Object.fromEntries(Object.entries(is).map(([k, get]) => [k, { get }])));
    Object.defineProperty(window, 'visualViewport', { value: vv });
  }));
  await page.locator('html[data-keyboard-ride-on]').waitFor({ state: 'attached', timeout: 10_000 });
  const isIn = () => words.evaluate((el) => el === document.activeElement);
  const middle = async (l: Locator) => { const r = await at(l); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
  await words.tap();
  assert.ok(await isIn(), 'the keyboard is in it');
  await page.waitForSelector('.message-box[data-open]', { timeout: 3000 });
  await page.waitForTimeout(500);
  assert.ok(await isIn(), 'and stays');
  const under = [await middle(box.getByRole('button', { name: 'Session settings' })), await middle(words)];
  for (const { x, y } of [{ x: under[0].x, y: under[0].y }, { x: under[1].x, y: under[0].y }]) {
    await words.blur();
    await page.waitForSelector('.message-box:not([data-open])', { timeout: 3000 });
    await page.touchscreen.tap(x, y);
    await page.waitForSelector('.message-box[data-open]', { timeout: 3000 });
    await page.waitForTimeout(500);
    assert.ok(await isIn(), `tapped at ${x}, ${y}: the keyboard is in it`);
    assert.equal(await page.getByRole('dialog').count(), 0, 'and nothing else opened');
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: when it goes by keys; Enter does what Send says; the choice is for one message', T, async () => {
  const uid = await session('When by keys');
  await works(uid);
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  const calls: string[] = [];
  page.on('request', (r) => r.method() === 'POST' && /\/(send|send-now|interrupt)$/.test(r.url()) && calls.push(r.url().split('/').at(-1)!));
  await box.getByPlaceholder('Say what’s next').waitFor();
  // Typed, as a person does: an Enter right behind another in a box you've written nothing in doesn't send (askGuard.ts).
  await words.pressSequentially('Keep the old page');
  const when = box.locator('.composer-when');
  await when.focus();
  await page.keyboard.press('Enter');
  // The menu's line, not the button, which says the same: a menu's code can still be on its way.
  const on = () => page.evaluate(() => (document.activeElement?.matches('[role=menuitemradio]') && document.activeElement.textContent) || '');
  await until(async () => (await on()).startsWith('After this turn'), 3000, 'it opens on what is chosen');
  await page.keyboard.press('ArrowUp');
  assert.match(await on(), /^Stop and send now/);
  await page.keyboard.press('Escape');
  await page.getByRole('menu', { name: 'When it goes' }).waitFor({ state: 'detached' });
  assert.equal(await when.innerText(), 'After this turn', 'Escape chooses nothing');
  assert.deepEqual(calls, [], 'and stops nothing');
  await words.focus();
  // An Enter right behind the keys that brought you there isn't the message's (askGuard.ts): one after a pause is.
  await page.waitForTimeout(PAUSE_MS + 100);
  await page.keyboard.press('Enter');
  await until(() => calls.length === 1, 5000, 'sent');
  await page.locator('.composer .queue-words').waitFor();
  assert.deepEqual(calls, ['send'], 'it waits its turn');
  await words.fill('Now, please');
  await when.click();
  await page.getByRole('menuitemradio', { name: /^Stop and send now/ }).click();
  await until(() => words.evaluate((el) => el === document.activeElement), 3000, 'back in your words');
  // Emptied, it's another message.
  await words.fill('');
  await words.fill('Now, please');
  assert.equal(await when.innerText(), 'After this turn');
  await when.click();
  await page.getByRole('menuitemradio', { name: /^Stop and send now/ }).click();
  await until(() => words.evaluate((el) => el === document.activeElement), 3000, 'back in your words');
  await page.keyboard.press('Enter');
  await until(() => calls.includes('send-now'), 15_000, `Enter stops and sends: ${calls}`);
  await until(async () => (await windowOf(uid))?.status !== 'busy' || (await words.inputValue()) === '', 10_000, 'gone in');
  await leave(ctx, page, words, errors);
});

test('desktop: when it goes, asked before its menu’s code is here: it says so, then has the keys on what is chosen', T, async () => {
  const uid = await session('When comes late');
  await works(uid);
  let come!: () => void;
  const here = new Promise<void>((r) => (come = r));
  const { ctx, page, errors, box, words } = await open(desktop, uid, 'dark', (page) => page.route('**/assets/WhenMenu-*.js', async (route) => (await here, route.continue())));
  await words.pressSequentially('Keep the old page');
  await box.locator('.composer-when').focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'When it goes' });
  await menu.getByText('Loading…').waitFor({ timeout: 5000 });
  assert.equal(await menu.getByRole('menuitemradio').count(), 0, 'its lines aren’t here yet');
  come();
  await page.waitForFunction(() => document.activeElement?.matches('[role=menuitemradio]') && document.activeElement.textContent?.startsWith('After this turn'), null, { timeout: 5000 });
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await words.inputValue(), 'Keep the old page');
  await leave(ctx, page, words, errors);
});

/** What ends a turn or sends, as the page asks it of the host. */
function asked(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (r) => r.method() === 'POST' && /\/(send|send-now|interrupt)$/.test(r.url()) && calls.push(r.url().split('/').at(-1)!));
  return calls;
}

/** The host's news can be held back, and all of it let in at once. */
type News = { hold: () => void; release: () => void };
const holdsNews = (page: Page) => page.addInitScript(() => {
  const Socket = window.WebSocket;
  let held: (() => void)[] | null = null;
  Object.assign(window, { hold: () => void (held = []), release: () => { const all = held ?? []; held = null; for (const f of all) f(); } });
  window.WebSocket = class extends Socket {
    override set onmessage(f: ((this: WebSocket, e: MessageEvent) => unknown) | null) { super.onmessage = f && ((e) => void (held ? held.push(() => f.call(this, e)) : f.call(this, e))); }
    override get onmessage() { return super.onmessage; }
  };
});

/** At work on a turn that ends by itself, with another message waiting to begin the next one. */
async function twoTurns(uid: string, ms: number) {
  const say = async (text: string) => { const r = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text, enter: true } }); assert.ok(r.status < 300, r.body); };
  await say(`SLOW ${ms} the first turn`);
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'the first turn');
  await say('SLOW 120000 the next turn');
  const { turnSince } = await windowOf(uid);
  return () => until(async () => { const w = await windowOf(uid); return w?.status === 'busy' && w.turnSince !== turnSince; }, 30_000, 'the next turn');
}

test('desktop: now, chosen in one turn, is not the next one’s: a page that saw no pause between them stops nothing', T, async () => {
  const uid = await session('Next turn');
  const next = await twoTurns(uid, 6000);
  const { ctx, page, errors, box, words } = await open(desktop, uid, 'dark', holdsNews);
  const calls = asked(page);
  await words.fill('Then the tests');
  await box.locator('.composer-when').click();
  await page.getByRole('menuitemradio', { name: /^Stop and send now/ }).click();
  await box.getByRole('button', { name: 'Stop and send', exact: true }).waitFor();
  // As on a slow connection: it hears of the end and the beginning in one go.
  await page.evaluate(() => (window as unknown as News).hold());
  await next();
  await page.waitForTimeout(300);
  // From the first moment on: the host doesn't say at once when the next one began.
  const said = await page.evaluate(async () => {
    (window as unknown as News).release();
    await new Promise(requestAnimationFrame);
    const seen = new Set<string>();
    for (const until = performance.now() + 2500; performance.now() < until; await new Promise(requestAnimationFrame)) seen.add(document.querySelector('.composer-when')?.textContent ?? 'gone');
    return [...seen];
  });
  assert.deepEqual(said, ['After this turn']);
  await words.focus();
  await page.keyboard.press('Enter');
  await until(() => calls.length > 0, 5000, 'sent');
  await page.waitForTimeout(700);
  assert.deepEqual(calls, ['send'], 'it waits its turn');
  assert.equal((await windowOf(uid)).queued, 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: now, chosen before the host has said when the turn began, stays chosen as it does', T, async () => {
  const uid = await session('Just begun');
  const { ctx, page, errors, box, words } = await open(desktop, uid, 'dark', holdsNews);
  await page.evaluate(() => (window as unknown as News).hold());
  await words.fill('SLOW 120000 refactor');
  await box.getByRole('button', { name: 'Send', exact: true }).click();
  await words.fill('Then the tests');
  await box.locator('.composer-when').click();
  await page.getByRole('menuitemradio', { name: /^Stop and send now/ }).click();
  const send = box.getByRole('button', { name: 'Stop and send', exact: true });
  await send.waitFor();
  await until(async () => (await windowOf(uid))?.status === 'busy', 4000, 'working');
  await page.waitForTimeout(300);
  await page.evaluate(() => (window as unknown as News).release());
  await page.waitForTimeout(700);
  assert.ok(await send.isVisible(), 'it stops this turn still');
  assert.equal(await box.locator('.composer-when').innerText(), 'Now');
  await leave(ctx, page, words, errors);
});

test('desktop: the turn over while Stop and send is on its way, the next one goes on and your words wait', T, async () => {
  const uid = await session('On its way');
  const next = await twoTurns(uid, 8000);
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  const calls = asked(page);
  // The host has it at once; its answer is slow to come back.
  await page.route('**/api/sessions/*/send', async (route) => {
    const response = await route.fetch();
    await next();
    await page.waitForTimeout(700);
    await route.fulfill({ response });
  });
  await words.fill('Then the tests');
  await box.locator('.composer-when').click();
  await page.getByRole('menuitemradio', { name: /^Stop and send now/ }).click();
  await words.focus();
  await page.waitForTimeout(PAUSE_MS + 100);
  const answered = page.waitForResponse('**/api/sessions/*/send');
  await page.keyboard.press('Enter');
  await answered;
  await page.waitForTimeout(1000);
  assert.deepEqual(calls, ['send'], 'nothing is stopped');
  const w = await windowOf(uid);
  assert.deepEqual([w.status, w.queued], ['busy', 1], 'the next turn goes on, your words wait');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: when it goes closed without choosing, what you type next is in your words', T, async () => {
  const uid = await session('When closed');
  await works(uid);
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  const calls = asked(page);
  await box.getByPlaceholder('Say what’s next').waitFor();
  const when = box.locator('.composer-when');
  const menu = page.getByRole('menu', { name: 'When it goes' });
  const lost: string[] = [];
  for (const way of ['Escape', 'a press on your words', 'its button again']) {
    await words.click();
    await words.fill('Keep');
    await when.click();
    await page.waitForFunction(() => document.activeElement?.matches('[role=menuitemradio]'), null, { timeout: 5000 });
    if (way === 'Escape') await page.keyboard.press('Escape');
    else if (way === 'its button again') await when.click();
    else await words.click({ position: { x: (await at(words)).width - 6, y: (await at(words)).height / 2 } });
    await menu.waitFor({ state: 'detached' });
    await page.waitForTimeout(100);
    await page.keyboard.type(' it so');
    await page.waitForTimeout(100);
    const [has, open] = [await words.inputValue(), await menu.count()];
    if (has !== 'Keep it so' || open) lost.push(`${way}: "${has}", ${open} open`);
    await page.keyboard.press('Escape');
  }
  assert.deepEqual([lost, calls], [[], []]);
  await leave(ctx, page, words, errors);
});

test('desktop: Enter held, or pressed twice, on when it goes only chooses: the turn goes on', T, async () => {
  const uid = await session('Held on a choice');
  await works(uid);
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  const calls = asked(page);
  await box.getByPlaceholder('Say what’s next').waitFor();
  const when = box.locator('.composer-when');
  const on = (says: string) => page.waitForFunction((says) => document.activeElement?.matches('[role=menuitemradio]') && document.activeElement.textContent?.startsWith(says), says, { timeout: 5000 });
  /** Held as a keyboard holds it: down, and down again some thirty times a second. */
  const hold = async (ms: number) => {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(300);
    for (const until = Date.now() + ms; Date.now() < until; await page.waitForTimeout(33)) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
  };
  const sent: string[] = [];
  for (const way of ['held', 'twice', 'held on its button']) {
    // Emptied, it's another message: after this turn again.
    await words.fill('');
    await words.fill('Now, please');
    await when.focus();
    await page.waitForTimeout(PAUSE_MS + 100);
    if (way === 'held on its button') await hold(700);
    else {
      await page.keyboard.press('Enter');
      await on('After this turn');
      await page.keyboard.press('ArrowUp');
      await on('Stop and send now');
      await page.waitForTimeout(PAUSE_MS + 100);
      if (way === 'held') await hold(700);
      else {
        await page.keyboard.press('Enter');
        await page.waitForTimeout(150);
        await page.keyboard.press('Enter');
      }
      await until(async () => (await when.innerText()) === 'Now', 3000, `${way}: chosen`);
    }
    await page.waitForTimeout(400);
    if (calls.length || (await words.inputValue()) !== 'Now, please') sent.push(`${way}: ${calls.splice(0)}, "${await words.inputValue()}"`);
    await page.keyboard.press('Escape');
    if ((await windowOf(uid))?.status !== 'busy') await works(uid);
  }
  assert.deepEqual(sent, []);
  // An Enter of its own, after a pause, is Send's.
  await words.focus();
  await page.waitForTimeout(PAUSE_MS + 100);
  await page.keyboard.press('Enter');
  await until(() => calls.length === 1, 5000, 'sent');
  await leave(ctx, page, words, errors);
});

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  for (const at_ of ['idle', 'at work'] as const)
    test(`${name}, ${at_}: Send pressed twice sends once, and is neither the microphone’s nor Stop’s`, T, async () => {
      const uid = await session(`Twice ${name} ${at_}`);
      if (at_ === 'at work') await works(uid);
      // The browser that would write down what you say, only counted.
      const { ctx, page, errors, box, words } = await open(options, uid, 'dark', (page) => page.addInitScript(() => {
        const it = window as unknown as Record<string, unknown> & { heard: number };
        it.heard = 0;
        it.SpeechRecognition = it.webkitSpeechRecognition = class { start() { it.heard++; } stop() {} abort() {} };
      }));
      const heard = () => page.evaluate(() => (window as unknown as { heard: number }).heard);
      const calls = asked(page);
      const press = (x: number, y: number) => (name === 'phone' ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
      const wrong: string[] = [];
      for (const gap of [90, 200, 350, 500]) {
        if (at_ === 'idle') await until(async () => (await windowOf(uid))?.status !== 'busy', 20_000, 'idle');
        await box.getByPlaceholder(at_ === 'idle' ? /^Message/ : 'Say what’s next').waitFor({ timeout: 20_000 });
        await words.fill(`Once, ${gap}`);
        const send = box.getByRole('button', { name: at_ === 'idle' ? 'Send' : 'Send after this turn', exact: true });
        await still(send);
        const { x, y, width, height } = await at(send);
        await press(x + width / 2, y + height / 2);
        await page.waitForTimeout(gap);
        await press(x + width / 2, y + height / 2);
        await until(() => calls.length > 0, 5000, `${gap}: sent`);
        await page.waitForTimeout(900);
        const [asks, mic] = [calls.splice(0), await heard()];
        if (asks.join() !== 'send' || mic) {
          wrong.push(`${gap} ms: ${asks}, microphone ${mic}`);
          break;
        }
      }
      assert.deepEqual(wrong, []);
      // Pressed by itself, the microphone is what it was.
      const mic = await at(box.getByRole('button', { name: 'Dictate' }));
      await press(mic.x + mic.width / 2, mic.y + mic.height / 2);
      await until(async () => (await heard()) === 1, 5000, 'it listens');
      assert.deepEqual(errors, []);
      await ctx.close();
    });

for (const [name, options, what] of [['desktop', desktop, 'Stop'], ['phone', phone, 'Stop'], ['phone', phone, 'the microphone']] as const)
  test(`${name}: after Send, pressed on and on, ${what} is had within a second and a half`, T, async () => {
    const uid = await session(`Impatient ${name} ${what}`);
    await works(uid);
    const { ctx, page, errors, box, words } = await open(options, uid, 'dark', (page) => page.addInitScript(() => {
      const it = window as unknown as Record<string, unknown> & { heard: number };
      it.heard = 0;
      it.SpeechRecognition = it.webkitSpeechRecognition = class { start() { it.heard ||= performance.now(); } stop() {} abort() {} };
    }));
    const button = box.getByRole('button', what === 'Stop' ? { name: /^Stop/ } : { name: 'Dictate' });
    const place = await (async () => { await button.waitFor(); await still(button); const b = await at(button); return [b.x + b.width / 2, b.y + b.height / 2] as const; })();
    const press = () => (name === 'phone' ? page.touchscreen.tap(...place) : page.mouse.click(...place));
    // (Once the microphone listens, it does.)
    for (const gap of what === 'Stop' ? [300, 400, 500] : [400]) {
      if ((await windowOf(uid))?.status !== 'busy') await works(uid);
      await box.getByPlaceholder('Say what’s next').waitFor({ timeout: 20_000 });
      await words.fill(`Then ${gap}`);
      const send = box.getByRole('button', { name: 'Send after this turn', exact: true });
      await still(send);
      await page.evaluate(() => void ((window as unknown as { heard: number }).heard = 0));
      let stopped = 0;
      const on = (r: { url(): string }) => void (/\/interrupt$/.test(r.url()) && (stopped ||= Date.now()));
      page.on('request', on);
      await (name === 'phone' ? send.tap() : send.click());
      const sent = Date.now();
      const had = async () => stopped || (await page.evaluate(() => (window as unknown as { heard: number }).heard));
      while (!(await had()) && Date.now() - sent < 4000) { await page.waitForTimeout(gap); await press(); }
      const took = (stopped || Date.now()) - sent;
      page.off('request', on);
      assert.ok(await had(), `every ${gap} ms: never, in ${took} ms`);
      assert.ok(took >= 650 && took < 2000, `every ${gap} ms: ${took} ms`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: Send held, let go beside it and the turn over, the next press on Send sends`, T, async () => {
    const uid = await session(`Let go beside ${name}`);
    await works(uid);
    const { ctx, page, errors, box, words } = await open(options, uid);
    const calls = asked(page);
    await box.getByPlaceholder('Say what’s next').waitFor();
    await words.fill('And the header');
    const send = box.getByRole('button', { name: 'Send after this turn', exact: true });
    await still(send);
    const { x, y, width, height } = await at(send);
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.getByRole('menu', { name: 'When it goes' }).waitFor({ timeout: 3000 });
    await page.mouse.move(x - 120, y - 200, { steps: 4 });
    await page.mouse.up();
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/interrupt`, { body: {} })).status, 200);
    const now = box.getByRole('button', { name: 'Send', exact: true });
    await now.waitFor({ timeout: 20_000 });
    await still(now);
    await (name === 'phone' ? now.tap() : now.click());
    await until(() => calls.length === 1, 3000, 'one press sends it');
    assert.deepEqual(calls, ['send']);
    await leave(ctx, page, words, errors);
  });

test('desktop: gone on to your words as a menu closes, the keyboard stays with you', T, async () => {
  const uid = await session('Goes on');
  await works(uid);
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  await box.getByPlaceholder('Say what’s next').waitFor();
  await words.fill('Keep it');
  const when = box.locator('.composer-when');
  await when.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menu', { name: 'When it goes' }).waitFor();
  // The page draws nothing for a moment, as on a machine at its limit: the menu's own way back comes after yours.
  await page.evaluate(() => {
    const later = window.requestAnimationFrame;
    window.requestAnimationFrame = (f) => later(() => setTimeout(() => f(performance.now()), 250));
  });
  await page.keyboard.press('Escape');
  await page.getByRole('menu', { name: 'When it goes' }).waitFor({ state: 'detached' });
  await words.focus();
  await page.waitForTimeout(700);
  assert.equal(await words.evaluate((el) => el === document.activeElement), true);
  await leave(ctx, page, words, errors);
});

test('phone: Send held asks when it goes and sends nothing; pressed, it sends', T, async () => {
  const uid = await session('Held');
  await works(uid);
  const { ctx, page, errors, box, words } = await open(phone, uid);
  const calls: string[] = [];
  page.on('request', (r) => r.method() === 'POST' && /\/(send|send-now|interrupt)$/.test(r.url()) && calls.push(r.url().split('/').at(-1)!));
  await box.getByPlaceholder('Say what’s next').waitFor();
  await words.fill('After that, the footer');
  const send = box.getByRole('button', { name: 'Send after this turn', exact: true });
  await still(send);
  const { x, y, width, height } = await at(send);
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.getByRole('menu', { name: 'When it goes' }).waitFor({ timeout: 3000 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.deepEqual(calls, [], 'held, it sends nothing');
  assert.equal(await page.getByRole('menu', { name: 'When it goes' }).count(), 1, 'and what it asks stays');
  await page.getByRole('menuitemradio', { name: /^After this turn/ }).tap();
  await send.tap();
  await until(() => calls.length === 1, 5000, 'pressed, it sends');
  assert.deepEqual(calls, ['send']);
  // What opens is over the messages that wait, every row of it under your finger.
  await page.locator('.composer .queue-words').waitFor();
  await words.fill('And the fonts');
  for (const [from, name] of [[box.locator('.composer-when'), 'When it goes'], [box.getByRole('button', { name: 'Add to message' }), 'Add to message']] as const) {
    await from.tap();
    const menu = page.getByRole('menu', { name });
    await menu.getByRole('button').or(menu.getByRole('menuitem')).or(menu.getByRole('menuitemradio')).first().waitFor();
    await still(menu);
    const covered = await menu.evaluate((el) => [...el.querySelectorAll('button')].filter((b) => {
      const r = b.getBoundingClientRect();
      return !b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }).map((b) => b.textContent));
    assert.deepEqual(covered, [], `${name}: nothing over its rows`);
    await shot(page, `phone-dark-over-queue-${name.split(' ')[0].toLowerCase()}`);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
  }
  await leave(ctx, page, words, errors);
});

test('desktop: the turn over, Send is Send again, whatever was chosen', T, async () => {
  const uid = await session('Turn over');
  await works(uid);
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  await box.getByPlaceholder('Say what’s next').waitFor();
  await words.fill('And the header');
  await box.locator('.composer-when').click();
  await page.getByRole('menuitemradio', { name: /^Stop and send now/ }).click();
  await box.getByRole('button', { name: 'Stop and send', exact: true }).waitFor();
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/interrupt`, { body: {} })).status, 200);
  await box.getByRole('button', { name: 'Send', exact: true }).waitFor({ timeout: 20_000 });
  assert.equal(await box.locator('.composer-when').count(), 0);
  assert.equal(await words.inputValue(), 'And the header');
  await leave(ctx, page, words, errors);
});
