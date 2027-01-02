// The session screen's feel, as the app's (web parity stack 4): the real page against a
// disposable host and a Claude-shaped stand-in (test/fixtures/session-agent.js). No production
// state. AH_SESSION_SHOTS=<dir> also writes the PR's screenshots (390, 820, 1180, 1440; light, dark).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';
import { readPixels } from './paint.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_SESSION_SHOTS;
const agent = fileURLToPath(new URL('../fixtures/session-agent.js', import.meta.url));
let ah: Ah;
let browser: Browser;
let scratch: string;

export const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
export const phone: BrowserContextOptions = { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } };
export const ipad: BrowserContextOptions = { ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } };
/** The widths a PR's screenshots are taken at. */
const WIDTHS: Array<[string, BrowserContextOptions]> = [
  ['390', phone],
  ['820', ipad],
  ['1180', { viewport: { width: 1180, height: 820 } }],
  ['1440', desktop],
];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-session-'));
  // AH_UI_DIST: a page already built (another commit's, to compare), not built again here.
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [
        {
          id: 'claude', name: 'Session test', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude',
          waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['Escape'], interruptKeys: ['Escape'],
        },
        // A conversation that hasn't begun: nothing behind it yet.
        { id: 'fresh', name: 'Fresh', command: `FAKE_TURNS=0 exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude' },
        // Slow to be at its prompt, its screen moving meanwhile.
        { id: 'slow-start', name: 'Slow', command: `FAKE_TURNS=0 FAKE_START=8000 exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude' },
        // The one New session's tests start.
        { id: 'starter', name: 'Starter', command: `${process.execPath} ${agent}`, match: '^node$', feed: 'claude' },
      ],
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

const state = async () => (await http(ah, 'GET', '/api/state')).json();
const windowOf = async (uid: string) => (await state()).windows.find((w: { uid: string }) => w.uid === uid);

/** A new session with the stand-in's long conversation behind it, ready. */
async function session(label: string, preset = 'claude'): Promise<string> {
  // A folder each: the stand-in's transcripts are found by folder, and each session must read its own.
  const cwd = `${ah.dir}/files/${label.replace(/\W/g, '-')}`;
  mkdirSync(cwd, { recursive: true });
  const created = await http(ah, 'POST', '/api/windows', { body: { preset, cwd, label } });
  assert.equal(created.status, 201, created.body);
  const uid = created.json().uid;
  await until(async () => ['idle', 'attention'].includes((await windowOf(uid))?.status) && (await windowOf(uid))?.harnessId, 20_000, `${label} ready`);
  return uid;
}

async function say(uid: string, text: string) {
  const sent = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text, enter: true } });
  assert.ok(sent.status < 300, sent.body);
}

async function open(options: BrowserContextOptions, uid: string, theme: 'light' | 'dark' = 'light') {
  for (const previous of browser.contexts()) await previous.close();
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
  return { ctx, page, errors };
}

/** The part of the feed a reader sees: the scroller less the glass bars over it on a phone. */
async function room(page: Page) {
  return page.locator('.gui-scroll').evaluate((el) => {
    const cs = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return { top: box.top + (parseFloat(cs.scrollPaddingTop) || 0), bottom: box.bottom - (parseFloat(cs.scrollPaddingBottom) || 0) };
  });
}

/** To the top of the conversation, as a reader scrolls (a wheel's turn first: a script's scroll alone keeps the feed on its end),
 *  and there still a moment later: on a slow machine the rest of the history may still be coming in under the first message. */
async function toTop(page: Page) {
  const scroller = page.locator('.gui-scroll');
  await until(async () => {
    await scroller.evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
      el.scrollTo({ top: 0, behavior: 'instant' });
    });
    await page.waitForTimeout(300);
    return scroller.evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollTop < 2);
  }, 10_000, 'the feed at its top, and staying there');
}

let waitingUid = '';
async function waiting() {
  if (waitingUid) return waitingUid;
  waitingUid = await session('Asks');
  await say(waitingUid, 'ASK');
  await until(async () => (await windowOf(waitingUid))?.status === 'waiting', 20_000, 'the agent asks');
  return waitingUid;
}

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const) {
  test(`${name}: scrolled up from a question, Latest says so and jumps to it`, { skip, timeout: 90_000 }, async () => {
    const uid = await waiting();
    const { ctx, page, errors } = await open(options, uid);
    const ask = page.locator('.approval .ask-panel');
    await ask.waitFor({ timeout: 20_000 });
    await toTop(page);
    // Away from a question waiting below, the one button says where it goes.
    const jump = page.getByRole('button', { name: "Jump to the agent's pending question" });
    await jump.waitFor({ timeout: 5000 });
    assert.equal(await page.getByRole('button', { name: /^Jump to the newest message/ }).count(), 0, 'one button, never two');
    await jump.click();
    // The question is in the room to read, its top first.
    await until(async () => {
      const r = await room(page);
      const a = (await ask.boundingBox())!;
      return a.y >= r.top - 1 && a.y < r.bottom - 24;
    }, 5000, 'the question in view');
    await until(async () => (await jump.count()) === 0, 5000, 'the button leaves once the question is seen');
    if (name === 'desktop') assert.ok(await ask.evaluate((el) => el === document.activeElement), 'the keyboard is on the question (nothing picked)');
    else assert.ok(!(await page.evaluate(() => !!document.activeElement?.closest('.ask-panel button'))), 'no choice is picked');
    // Away from the end with nothing asked, it's Latest again.
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('desktop: with nothing asked, scrolling up shows Latest, not the question', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Quiet');
  const { ctx, page, errors } = await open(desktop, uid);
  await toTop(page);
  // (With ", new output" when the new session's conversation is still coming in.)
  await page.getByRole('button', { name: /^Jump to the newest message/ }).waitFor({ timeout: 5000 });
  assert.equal(await page.getByRole('button', { name: "Jump to the agent's pending question" }).count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('screenshots for the PR: Jump to the question', { skip: skip || (!shots && 'set AH_SESSION_SHOTS'), timeout: 180_000 }, async () => {
  const uid = await waiting();
  for (const theme of ['light', 'dark'] as const)
    for (const [w, options] of WIDTHS) {
      const { ctx, page } = await open(options, uid, theme);
      await page.locator('.approval .ask-panel').waitFor({ timeout: 20_000 });
      await toTop(page);
      await page.locator('.gui-latest').waitFor({ timeout: 5000 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(shots!, `question-${w}-${theme}.png`) });
      await ctx.close();
    }
});

/** A finger on the screen through CDP: down at the first point, along the rest, up. */
async function touchPath(page: Page, path: Array<{ x: number; y: number }>, apart = 30, hold?: () => Promise<void>) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [path[0]] });
  for (const p of path.slice(1)) {
    await page.waitForTimeout(apart);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [p] });
  }
  await hold?.();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** The message nearest the top of the room, and how far below that top it sits. */
async function reading(page: Page) {
  return page.locator('.gui-scroll').evaluate((el) => {
    const cs = getComputedStyle(el);
    const top = el.getBoundingClientRect().top + (parseFloat(cs.scrollPaddingTop) || 0);
    const msg = [...el.querySelectorAll<HTMLElement>('.gui-feed > .msg[data-seq]')].find((m) => m.getBoundingClientRect().bottom > top + 1)!;
    return { seq: msg.dataset.seq!, at: Math.round(msg.getBoundingClientRect().top - top) };
  });
}

let quietUid = '';
async function quiet() {
  quietUid ||= await session('Reads');
  return quietUid;
}

test('phone: the message rail is there; a finger slides along it, a bubble above the finger says which, and the message it lands on lights up', { skip, timeout: 90_000 }, async () => {
  const uid = await quiet();
  const { ctx, page, errors } = await open(phone, uid);
  const rail = page.getByRole('navigation', { name: 'Your messages' });
  await rail.waitFor({ timeout: 10_000 });
  const ticks = rail.locator('.gui-rail-tick');
  const box = (await ticks.first().boundingBox())!;
  assert.ok(box.width >= 26, `a tick is a finger's column, ${box.width} px wide`);
  const win = (await rail.locator('.gui-rail-window').boundingBox())!;
  const x = win.x + 12;
  // Out of the way until the conversation moves under a finger.
  const seen = () => rail.evaluate((el) => Number(getComputedStyle(el).opacity));
  assert.equal(await seen(), 0, 'no marks at rest');
  const feed = (await page.locator('.gui-scroll').boundingBox())!;
  const swipe = { x: feed.x + feed.width / 2, y: feed.y + feed.height / 2 };
  await touchPath(page, [swipe, { x: swipe.x, y: swipe.y + 30 }, { x: swipe.x, y: swipe.y + 60 }]);
  await until(async () => (await seen()) > 0.9, 1000, 'the rail comes with the scroll');
  // Down near the top of the rail, then slide down a few ticks: the bubble rides above the finger.
  let tip: { y: number; height: number; text: string } | null = null;
  const from = { x, y: win.y + 8 };
  const to = { x, y: win.y + 8 + 12 * 4 };
  await touchPath(page, [from, { x, y: from.y + 20 }, { x, y: from.y + 36 }, to], 40, async () => {
    const t = page.locator('.gui-rail-tip');
    await t.waitFor({ timeout: 2000 });
    tip = { ...(await t.boundingBox())!, text: await t.innerText() };
  });
  assert.ok(tip, 'a bubble while scrubbing');
  assert.ok(tip!.y + tip!.height <= to.y - 16, `the bubble is above the finger (bottom ${tip!.y + tip!.height}, finger ${to.y})`);
  // Which of them, then its words.
  const said = /^\d+ of \d+\s*(Please do step \d+\.)/.exec(tip!.text)?.[1];
  assert.ok(said, `where you are and what it says: ${tip!.text}`);
  // Let go: that message comes to the top of the room, lit.
  const lit = page.locator('.gui-feed .jump-mark');
  await lit.waitFor({ timeout: 5000 });
  assert.match(await lit.innerText(), new RegExp(said!.replace(/[.]/g, '\\.')));
  // The jump scrolls smoothly, and a slow runner lays out late: give it time, and say where it stopped if it doesn't.
  await until(async () => Math.abs((await reading(page)).at - 12) <= 4, 10_000, 'the message 12 px under the bar').catch(async (e) => {
    throw new Error(`${e.message}; it sits at ${JSON.stringify(await reading(page))}`);
  });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a rail jump lights the message in the accent, in two beats; a search jump lights it deeper; Reduce Motion keeps it still', { skip, timeout: 90_000 }, async () => {
  const uid = await quiet();
  for (const motion of ['no-preference', 'reduce'] as const) {
    const { ctx, page, errors } = await open(desktop, uid);
    await page.emulateMedia({ reducedMotion: motion });
    const rail = page.getByRole('navigation', { name: 'Your messages' });
    await rail.waitFor({ timeout: 10_000 });
    // The keyboard on the rail: Home, then Enter takes you to the first message.
    await rail.locator('.gui-rail-tick[tabindex="0"]').focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    const lit = page.locator('.gui-feed .jump-mark');
    await lit.waitFor({ timeout: 5000 });
    const look = await lit.evaluate((el) => {
      const a = el.getAnimations().map((x) => (x as CSSAnimation).animationName);
      const [bar, wash] = [getComputedStyle(el, '::before'), getComputedStyle(el, '::after')];
      const words = document.createRange();
      words.selectNodeContents(el);
      const [box, said] = [el.getBoundingClientRect(), words.getBoundingClientRect()];
      const feed = el.closest('.gui-scroll')!.getBoundingClientRect();
      return {
        a, bg: wash.backgroundColor, bar: bar.content !== 'none' && bar.width, corner: wash.borderRadius,
        // From the bar's far side to the first of the words, and what's left beside the wash.
        clear: said.left - (box.left + parseFloat(bar.left) + parseFloat(bar.width)),
        room: [box.left + parseFloat(wash.left) - feed.left, feed.right - (box.right - parseFloat(wash.right))],
        feed: [...el.parentElement!.children].map((x) => Math.round(x.getBoundingClientRect().top - box.top)).join(),
      };
    });
    if (motion === 'reduce') {
      assert.deepEqual(look.a, [], 'nothing moves');
      assert.notEqual(look.bg, 'rgba(0, 0, 0, 0)', 'a still wash');
    } else assert.ok(look.a.some((n) => /jump-mark/.test(n)), `two beats: ${look.a}`);
    assert.ok(look.bar, 'a bar at its leading edge');
    // A share of its size would make a tall reply an oval, off its own words.
    assert.equal(look.corner, '12px', 'the same corner on a message of any height');
    assert.doesNotMatch(look.bg, /245, 181, 68/, 'not the old amber');
    assert.ok(look.clear >= 6, `the bar stands beside the words, not in them: ${look.clear} px`);
    assert.ok(look.room.every((x) => x >= 0), `all of it is on the page: ${look.room}`);
    const was = await lit.elementHandle();
    await lit.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await was!.evaluate((el) => [...el.parentElement!.children].map((x) => Math.round(x.getBoundingClientRect().top - el.getBoundingClientRect().top)).join()), look.feed, 'nothing moves as it goes');
    // A link to a message (the app's Copy Link: #<session>?m=<seq>), as a search result, lights deeper.
    const seq = Number(await page.locator('.gui-feed > .msg.user').nth(3).getAttribute('data-seq'));
    await page.evaluate(([uid, seq]) => (location.hash = `#${uid}?m=${seq}`), [uid, seq] as const);
    await page.locator('.gui-feed .jump-mark.deep').waitFor({ timeout: 5000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('desktop: each session keeps where you were reading, across a switch and a reload', { skip, timeout: 120_000 }, async () => {
  const uid = await quiet();
  const other = await waiting();
  const { ctx, page, errors } = await open(desktop, uid);
  await page.locator('.gui-scroll').evaluate((el) => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    el.scrollTo({ top: el.scrollHeight * 0.4, behavior: 'instant' });
  });
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(800);
  const was = await reading(page);
  await page.evaluate((u) => (location.hash = `#${u}`), other);
  await page.locator('.approval .ask-panel').waitFor({ timeout: 15_000 });
  await page.evaluate((u) => (location.hash = `#${u}`), uid);
  await until(async () => JSON.stringify(await reading(page).catch(() => null)) === JSON.stringify(was), 8000, `back at ${JSON.stringify(was)}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  await until(async () => JSON.stringify(await reading(page).catch(() => null)) === JSON.stringify(was), 8000, `after a reload, at ${JSON.stringify(was)}`);
  // A tab closed and the session opened in a new one (a PWA opened again): the app's relaunch keeps the place too.
  await page.close();
  const again = await ctx.newPage();
  await again.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await again.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  await until(async () => JSON.stringify(await reading(again).catch(() => null)) === JSON.stringify(was), 8000, `in a new tab, at ${JSON.stringify(was)}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: output arriving while you read above tints Latest and says so', { skip, timeout: 90_000 }, async () => {
  const uid = await quiet();
  const { ctx, page, errors } = await open(desktop, uid);
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -2000);
  const latest = page.getByRole('button', { name: 'Jump to the newest message' });
  await latest.waitFor({ timeout: 5000 });
  await say(uid, 'More output please');
  const fresh = page.getByRole('button', { name: 'Jump to the newest message, new output' });
  await fresh.waitFor({ timeout: 15_000 });
  assert.match(String(await fresh.getAttribute('class')), /\bunseen\b/);
  await fresh.click();
  await page.getByRole('button', { name: /^Jump to the newest message/ }).waitFor({ state: 'detached', timeout: 5000 });
  await page.mouse.wheel(0, -600);
  await page.getByRole('button', { name: 'Jump to the newest message' }).waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the wheel scrolls the feed with the pointer on Latest, also when output brings it back under it', { skip, timeout: 60_000 }, async () => {
  const uid = await quiet();
  const { ctx, page, errors } = await open(desktop, uid);
  const scroller = page.locator('.gui-scroll');
  const end = () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  const latest = page.getByRole('button', { name: /^Jump to the newest message/ });
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -600);
  await latest.waitFor({ timeout: 5000 });
  await until(async () => (await end()) > 590, 5000, 'scrolled up');
  await latest.hover();
  const was = await end();
  await page.mouse.wheel(0, -300);
  await until(async () => Math.abs((await end()) - was - 300) < 4, 5000, 'up by the wheel');
  await page.mouse.wheel(0, 200);
  await until(async () => Math.abs((await end()) - was - 100) < 4, 5000, 'and down');
  // Pressed, and gone near the end; more output than fits under it brings it back under the pointer.
  await scroller.evaluate((el) => {
    new MutationObserver((_, seen) => {
      if (document.querySelector('.gui-latest')) return;
      seen.disconnect();
      [...el.querySelectorAll<HTMLElement>('.gui-feed > .msg')].at(-1)!.style.paddingBottom = '4000px';
    }).observe(el.parentElement!, { childList: true });
  });
  await latest.click();
  await scroller.evaluate((el) => new Promise<void>((done) => {
    const look = () => (el.scrollHeight > 4000 && document.querySelector('.gui-latest') ? done() : requestAnimationFrame(look));
    look();
  }));
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(700);
  assert.ok((await end()) > 500, `your scroll went through (${Math.round(await end())} px off the end)`);
  await latest.waitFor({ timeout: 2000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: your scroll up goes through while output keeps arriving', { skip, timeout: 60_000 }, async () => {
  const uid = await quiet();
  const { ctx, page, errors } = await open(desktop, uid);
  const scroller = page.locator('.gui-scroll');
  const end = () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await until(async () => (await end()) < 4, 5000, 'on the end');
  // A reply being written: the feed grows on every frame, and is followed.
  await scroller.evaluate((el) => {
    const last = [...el.querySelectorAll<HTMLElement>('.gui-feed > .msg')].at(-1)!;
    let grown = 0;
    const write = () => {
      last.style.paddingBottom = `${(grown += 2)}px`;
      if (grown < 1200) requestAnimationFrame(write);
    };
    write();
  });
  await page.waitForTimeout(300);
  assert.ok((await end()) < 80, 'followed while you leave it be');
  await page.mouse.move(700, 400);
  // A trackpad's scroll: many small steps, the first of them still by the end.
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, -12);
    await page.waitForTimeout(10);
  }
  const off = await end();
  assert.ok(off > 400, `the scroll up went through (${Math.round(off)} px off the end)`);
  await page.getByRole('button', { name: /^Jump to the newest message/ }).waitFor({ timeout: 2000 });
  // Back down, it follows again.
  await page.getByRole('button', { name: /^Jump to the newest message/ }).click();
  await until(async () => (await end()) < 80, 5000, 'back on the end');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a scroll up before Latest has quite reached the end is yours', { skip, timeout: 60_000 }, async () => {
  const uid = await quiet();
  const { ctx, page, errors } = await open(desktop, uid);
  const scroller = page.locator('.gui-scroll');
  const end = () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  const latest = page.getByRole('button', { name: /^Jump to the newest message/ });
  await until(async () => (await end()) < 4, 5000, 'on the end');
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -900);
  await latest.waitFor({ timeout: 5000 });
  // The button goes 80 px from the end, while the feed still moves: the wheel turns in that moment.
  await scroller.evaluate((el) => {
    const w = window as unknown as { near: Promise<void> };
    w.near = new Promise((done) => {
      const look = () => {
        const left = el.scrollHeight - el.scrollTop - el.clientHeight;
        return left < 80 && left > 1 ? done() : void requestAnimationFrame(look);
      };
      look();
    });
  });
  await latest.click();
  await page.evaluate(() => (window as unknown as { near: Promise<void> }).near);
  await page.mouse.wheel(0, -600);
  await latest.waitFor({ timeout: 3000 });
  await page.waitForTimeout(500);
  assert.ok((await end()) > 400, `still where you scrolled to (${Math.round(await end())} px off the end)`);
  // Left alone, it gets there.
  await latest.click();
  await until(async () => (await end()) < 4, 3000, 'on the end again');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: only you scroll the feed off its end; the message you read holds still as one above it grows', { skip, timeout: 90_000 }, async () => {
  const uid = await quiet();
  const { ctx, page, errors } = await open(desktop, uid);
  const scroller = page.locator('.gui-scroll');
  await page.waitForTimeout(1000);
  // A scroll nobody made (a script, a focus): the feed still follows the end.
  await scroller.evaluate((el) => (el.scrollTop -= 300));
  await page.waitForTimeout(300);
  await say(uid, 'Follow me');
  await page.locator('.gui-feed .msg.agent', { hasText: 'Got it: Follow me' }).waitFor({ timeout: 15_000 });
  await until(async () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 4), 5000, 'still at the end');
  // Your wheel takes it off the end; a turn above the one you read grows: yours stays where it was.
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(600);
  const was = await reading(page);
  await scroller.evaluate((el, seq) => {
    const above = [...el.querySelectorAll<HTMLElement>('.gui-feed > .msg[data-seq]')].filter((m) => Number(m.dataset.seq) < Number(seq)).at(-2)!;
    above.style.paddingTop = '240px';
  }, was.seq);
  await page.waitForTimeout(400);
  assert.deepEqual(await reading(page), was);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('screenshots for the PR: a jump lit, the rail on every width', { skip: skip || (!shots && 'set AH_SESSION_SHOTS'), timeout: 240_000 }, async () => {
  const uid = await quiet();
  for (const theme of ['light', 'dark'] as const)
    for (const [w, options] of WIDTHS) {
      const { ctx, page } = await open(options, uid, theme);
      await page.waitForTimeout(1500);
      const seq = await page.locator('.gui-feed > .msg.user').nth(5).getAttribute('data-seq');
      await page.evaluate(([uid, seq]) => (location.hash = `#${uid}?m=${seq}`), [uid, seq] as const);
      // At the jump's first peak.
      await page.waitForTimeout(260);
      await page.screenshot({ path: join(shots!, `jump-${w}-${theme}.png`) });
      await ctx.close();
    }
});

/** A paste of `text` into the message box, as the clipboard gives it. */
async function paste(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

/** The next send's body, as the host gets it. */
function nextSend(page: Page) {
  return page.waitForRequest((r) => r.method() === 'POST' && /\/send$/.test(r.url()), { timeout: 15_000 }).then((r) => r.postDataJSON() as { text: string });
}

const LONG = Array.from({ length: 12 }, (_, i) => `line ${i + 1} of the log: everything is fine here`).join('\n');

test('desktop: a long paste is a tile, not a wall in the box; it goes first in what is sent, and its words can be had to change them', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Pastes');
  const { ctx, page, errors } = await open(desktop, uid);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.click();
  // Short text pastes as text.
  await paste(page, 'just a few words');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.snippet').count(), 0);
  await box.fill('');
  await paste(page, LONG);
  const lines = LONG.trimEnd().split('\n').length;
  const tile = page.getByRole('button', { name: new RegExp(`^Pasted, ${lines > 1 ? `${lines} lines` : `${LONG.length} letters`}: line 1 of the log`) });
  await tile.waitFor({ timeout: 5000 });
  assert.equal(await box.inputValue(), '', 'the box keeps its room');
  // Sent: the paste, a blank line, the words.
  await box.fill('What does this mean?');
  const first = nextSend(page);
  await box.press('Enter');
  assert.equal((await first).text, `${LONG.trim()}\n\nWhat does this mean?`);
  await page.locator('.snippet').waitFor({ state: 'detached' });
  await until(async () => (await windowOf(uid))?.status !== 'busy', 20_000, 'answered');
  // Its words in the message, changed there, sent.
  await paste(page, LONG);
  await tile.click();
  await page.locator('.snippet').waitFor({ state: 'detached' });
  assert.equal(await box.inputValue(), LONG);
  await box.fill('only the error line');
  const sent = nextSend(page);
  await box.press('Enter');
  assert.equal((await sent).text, 'only the error line');
  await page.locator('.snippet').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: quotes are cards in the text, the same one twice in a row once, sent as quoted lines; a draft keeps them and its chips across a reload', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Quotes');
  const { ctx, page, errors } = await open(desktop, uid);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  const quote = (body: string, kind = 'quote') => page.evaluate(([uid, body, kind]) => window.dispatchEvent(new CustomEvent('ah:snippet', { detail: { uid, kind, body } })), [uid, body, kind]);
  await quote('Step 3 is done.\n\n- Memoized the selector');
  await quote('Step 3 is done.\n\n- Memoized the selector');
  await quote('Please do step 2.', 'reuse');
  await page.locator('.snippet.quote').waitFor();
  assert.equal(await page.locator('.snippet.quote').count(), 1, 'the same quote is one');
  assert.equal(await page.locator('.snippet.quote').innerText(), 'Step 3 is done.\n• Memoized the selector');
  await box.pressSequentially('Why?');
  // Saved with its chips (draftParts) and its quote in the text, and back after a reload.
  const saved = page.waitForRequest((r) => r.method() === 'PUT' && /\/draft$/.test(r.url()) && !!r.postDataJSON()?.parts, { timeout: 10_000 });
  const body = (await saved).postDataJSON();
  assert.equal(body.text, 'Please do step 2.\n\n> Step 3 is done.\n>\n> - Memoized the selector\n\nWhy?');
  assert.deepEqual(body.parts, [{ kind: 'reuse', body: 'Please do step 2.' }, { kind: 'quote', body: 'Step 3 is done.\n\n- Memoized the selector' }]);
  await page.waitForTimeout(500);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.snippet.quote').waitFor({ timeout: 15_000 });
  await page.locator('.snippet.pill[data-kind="reuse"]').waitFor();
  assert.match(await box.inputValue(), /\nWhy\?$/, 'your words under the quote');
  const sent = nextSend(page);
  await box.press('Enter');
  assert.equal((await sent).text, body.text);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a draft the app left with chips opens with them; changed elsewhere into plain words, it's words", { skip, timeout: 90_000 }, async () => {
  const uid = await session('From the app');
  const text = '> Use the second plan\n\nGo ahead.';
  await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text, device: 'iPhone', client: 'app-1', parts: [{ kind: 'quote', body: 'Use the second plan' }] } });
  let { ctx, page, errors } = await open(desktop, uid);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await page.locator('.snippet.quote', { hasText: 'Use the second plan' }).waitFor({ timeout: 15_000 });
  assert.match(await box.inputValue(), /\nGo ahead\.$/, 'your words under the quote');
  assert.deepEqual(errors, []);
  await ctx.close();
  // Its text no longer starts with what the chip sends: all of it is words.
  await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: 'Something else entirely', device: 'iPhone', client: 'app-1', parts: [{ kind: 'quote', body: 'Use the second plan' }] } });
  ({ ctx, page, errors } = await open(desktop, uid));
  await until(async () => (await page.getByRole('textbox', { name: 'Message', exact: true }).inputValue()) === 'Something else entirely', 15_000, 'words');
  assert.equal(await page.locator('.snippet').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Send while a file uploads: the message shows at once with its progress, and goes with the file once it is up', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Uploads');
  const { ctx, page, errors } = await open(desktop, uid);
  // A slow line up to the host: 600 KB at 200 KB/s.
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: 5_000_000, uploadThroughput: 200_000 });
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await page.locator('.composer input[type=file]').setInputFiles({ name: 'big.log', mimeType: 'text/plain', buffer: Buffer.alloc(600_000, 'x') });
  await page.locator('.composer-file.uploading').waitFor();
  await box.fill('Read this log');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  assert.ok(await send.isEnabled(), 'Send is there while the file uploads');
  const sent = nextSend(page);
  await send.click();
  // At once: the box is free again, and the message is in the feed saying how far its file is.
  assert.equal(await box.inputValue(), '');
  const bar = page.locator('.msg.user.pending .msg-upload');
  await bar.waitFor({ timeout: 3000 });
  assert.match(await bar.innerText(), /^Uploading the attachment · \d+%$/);
  // Then it goes, the file's path where its chip was.
  const body = (await sent).text;
  assert.match(body, /\/ah\/uploads\/\S*big\.log Read this log$/);
  await bar.waitFor({ state: 'detached', timeout: 10_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a file that doesn't upload brings the message back to the box", { skip, timeout: 90_000 }, async () => {
  const uid = await session('Upload fails');
  const { ctx, page, errors } = await open(desktop, uid);
  // The upload fails once Send has been pressed, so the message is waiting on it. A fixed delay
  // ran out first on a slow machine: the file failed alone and the words went without it.
  let pressed!: () => void;
  const sendPressed = new Promise<void>((r) => (pressed = r));
  await page.route('**/api/upload?**', async (route) => {
    await sendPressed;
    await route.fulfill({ status: 507, contentType: 'application/json', body: JSON.stringify({ error: 'The disk is full' }) });
  });
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await page.locator('.composer input[type=file]').setInputFiles({ name: 'big.log', mimeType: 'text/plain', buffer: Buffer.alloc(1000, 'x') });
  await page.locator('.composer-file.uploading').waitFor();
  await box.fill('Read this log');
  let sends = 0;
  page.on('request', (r) => r.method() === 'POST' && /\/send$/.test(r.url()) && sends++);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  pressed();
  await page.locator('.toast', { hasText: "Couldn't send" }).waitFor({ timeout: 10_000 });
  await until(async () => (await box.inputValue()).includes('Read this log'), 5000, 'the words back in the box');
  assert.equal(sends, 0, 'nothing was sent');
  assert.equal(await page.locator('.msg.user.pending').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Ctrl+Enter sends now while the agent works, and Send’s tooltip says so', { skip, timeout: 120_000 }, async () => {
  const uid = await session('Send now');
  const { ctx, page, errors } = await open(desktop, uid);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await say(uid, 'SLOW 120000 refactor');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  await until(async () => (await box.getAttribute('placeholder')) === 'Say what’s next', 10_000, `what Send will do, and no keys (${await box.getAttribute('placeholder')})`);
  await box.fill('Stop that and do this instead');
  assert.match((await page.getByRole('button', { name: 'Send after this turn', exact: true }).getAttribute('title')) ?? '', /Ctrl\+↵ stops it and sends now/);
  const now = page.waitForRequest((r) => r.method() === 'POST' && /\/queue\/[^/]+\/send-now$/.test(r.url()), { timeout: 15_000 });
  await box.press('Control+Enter');
  await now;
  await page.locator('.gui-feed .msg.user', { hasText: 'Stop that and do this instead' }).waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('.toast.error').count(), 0, (await page.locator('.toast').allInnerTexts()).join(' | '));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a long draft has all the height there is, in place, fades where more lies, and sends from there', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Long draft');
  const { ctx, page, errors } = await open(desktop, uid);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  const expand = page.getByRole('button', { name: 'All the height for your message' });
  await box.fill('A short one');
  assert.equal(await expand.count(), 0);
  const long = Array.from({ length: 24 }, (_, i) => `Point ${i + 1}: keep the ranking quick.`).join('\n');
  await box.fill(long);
  assert.match(String(await box.getAttribute('class')), /fade-bottom/, 'faded where more text lies below');
  await expand.click();
  await page.locator('.composer[data-whole]').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0, 'no other window: the same box');
  await until(async () => !/fade/.test(String(await box.getAttribute('class'))) || (await box.evaluate((el) => el.scrollHeight > el.clientHeight)), 3000, 'all of it in sight, or faded where it is not');
  await box.press('Control+End');
  await box.pressSequentially(' Done.');
  const sent = nextSend(page);
  await box.press('Enter');
  assert.equal((await sent).text, `${long} Done.`);
  await page.locator('.composer:not([data-whole])').waitFor();
  assert.equal(await box.inputValue(), '');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a tile opens its file; ✕ takes it out and says so; the chosen suggestion shows ↵', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Tiles');
  const { ctx, page, errors } = await open(desktop, uid);
  await page.locator('.composer input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('the notes') });
  await page.locator('.composer-file:not(.uploading)').waitFor();
  await page.locator('.composer-file').getByRole('button', { name: 'Open notes.txt' }).click();
  await page.getByRole('dialog', { name: /notes\.txt/ }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: /notes\.txt/ }).waitFor({ state: 'detached' });
  await page.locator('.composer-file').getByRole('button', { name: 'Remove notes.txt' }).click();
  await page.locator('.toast', { hasText: 'Removed notes.txt' }).waitFor();
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.fill('/');
  await page.locator('[role=option][aria-selected=true] .suggest-enter').waitFor({ timeout: 10_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: what waits says what is next and how many are behind it, shows all five when opened, and the next one goes now by Enter in an empty box', { skip, timeout: 120_000 }, async () => {
  const uid = await session('Queue');
  await say(uid, 'SLOW 120000 long job');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  for (let i = 1; i <= 5; i++) await say(uid, `Queued thing ${i}`);
  const { ctx, page, errors } = await open(desktop, uid);
  const line = page.locator('.composer .queue-fold');
  await line.getByText('+4').waitFor({ timeout: 15_000 });
  assert.equal(await line.locator('.queue-words').innerText(), 'Queued thing 1');
  assert.equal(await page.locator('.queue-row').count(), 0, 'the rest are behind it');
  await line.click();
  const tray = page.getByRole('list', { name: 'Queued messages' });
  await until(async () => (await tray.locator('.queue-row').count()) === 5, 5000, 'all five');
  await line.click();
  await tray.waitFor({ state: 'detached' });
  // An empty box steers the next one, at once.
  const now = page.waitForRequest((r) => r.method() === 'POST' && /\/queue\/[^/]+\/send-now$/.test(r.url()), { timeout: 10_000 });
  await page.getByRole('textbox', { name: 'Message', exact: true }).focus();
  await page.waitForTimeout(800);
  await page.keyboard.press('Enter');
  await now;
  await line.getByText('+3').waitFor({ timeout: 20_000 });
  assert.equal(await line.locator('.queue-words').innerText(), 'Queued thing 2');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a message on its way is the size it stays once it is there: a reaction with its quote, lines, a list and code; the reaction on a phone too', { skip, timeout: 60_000 }, async () => {
  const uid = await session('Sent as it stays');
  for (const [name, options] of [['computer', desktop], ['phone', phone]] as const) {
    const { ctx, page, errors } = await open(options, uid);
    // On its way for as long as it's looked at.
    await page.route('**/send', () => {});
    for (const [what, text] of [
      ['a reaction', '> Three tabs are open, and the page waits for a connection that never comes.\n\n👍 Agree'],
      ['lines', 'Lines, first of them\nthe second\n\nand one apart'],
      ['a list', 'A list of two:\n\n- the tests\n- the docs\n\nThen stop.'],
      ['code', 'Code like this:\n\n```\nconst a = 1;\nconst b = 2;\n```\n\nDone'],
    ].slice(0, name === 'phone' ? 1 : undefined)) {
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      const going = page.locator('.gui-feed > .msg.user.pending', { hasText: text.split('\n').at(-1)! }).last();
      await going.waitFor();
      if (shots && what === 'a reaction') {
        // In its place, not on its flight from the box.
        await going.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
        await page.screenshot({ path: join(shots, `${name}-on-its-way.png`) });
      }
      // Both are drawn by UserText: what tells one on its way from one that's there is how it's styled.
      const [on, there] = await going.evaluate((el) => {
        const size = () => [el.querySelector<HTMLElement>('.bubble')!.offsetWidth, el.querySelector<HTMLElement>('.bubble')!.offsetHeight];
        const on = size();
        el.classList.remove('pending');
        const there = size();
        el.classList.add('pending');
        return [on, there];
      });
      assert.deepEqual(on, there, `${name}, ${what}: as wide and as high on its way as once it's there`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('desktop: two queued messages of two lines each stand apart, and one of one line is no taller for it', { skip, timeout: 60_000 }, async () => {
  const uid = await session('Queue apart');
  await say(uid, 'SLOW 60000');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  const long = 'When that is done, run the whole test suite again and tell me which of the tests are slow, and why, one line each, slowest first';
  for (const text of [long, `And then again: ${long}`, 'ok']) await say(uid, text);
  await until(async () => (await windowOf(uid))?.queued === 3, 10_000, 'three waiting');
  const { ctx, page, errors } = await open(desktop, uid);
  const tray = page.getByRole('list', { name: 'Queued messages' });
  await page.locator('button.queue-fold').click();
  await tray.getByText('ok', { exact: true }).waitFor();
  const rows = await tray.locator('.queue-row').evaluateAll((els) => els.map((el) => {
    const words = el.querySelector('.queue-text')!;
    const [r, w] = [el.getBoundingClientRect(), words.getBoundingClientRect()];
    return { high: r.height, top: w.top, bottom: w.bottom, line: parseFloat(getComputedStyle(words).lineHeight), buttons: el.querySelector('.queue-acts')!.getBoundingClientRect().height };
  }));
  const [first, second, ok] = rows;
  assert.ok(first.bottom - first.top > first.line * 1.5, `two lines: ${JSON.stringify(first)}`);
  assert.ok(second.top - first.bottom >= 8, `the next message is not the third line of the first: ${JSON.stringify(rows)}`);
  assert.equal(ok.high, 44, `one line: ${JSON.stringify(ok)}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Return with nothing to send shakes the box, goes red and says why; Reduce Motion keeps it still', { skip, timeout: 90_000 }, async () => {
  const uid = await quiet();
  for (const motion of ['no-preference', 'reduce'] as const) {
    const { ctx, page, errors } = await open(desktop, uid);
    await page.emulateMedia({ reducedMotion: motion });
    let sends = 0;
    page.on('request', (r) => r.method() === 'POST' && /\/send$/.test(r.url()) && sends++);
    // Send is folded away while there's nothing to send (the app's); Return is still pressed.
    assert.equal(await page.locator('.composer .send-btn').count(), 0, 'no Send with nothing to send');
    const box = page.locator('form.composer');
    const input = page.getByRole('textbox', { name: 'Message', exact: true });
    await input.focus();
    // Red for less than half a second: noted in the page as it happens, not looked for from here afterwards.
    await box.evaluate((el) => {
      const seen: boolean[] = ((window as unknown as { red: boolean[] }).red = []);
      new MutationObserver(() => {
        if (el.classList.contains('refused')) seen.push(el.getAnimations().some((a) => a instanceof Animation && !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)));
      }).observe(el, { attributes: true, attributeFilter: ['class'] });
    });
    await input.press('Enter');
    const red = () => page.evaluate(() => (window as unknown as { red: boolean[] }).red);
    await page.waitForFunction(() => (window as unknown as { red: boolean[] }).red.length > 0, undefined, { timeout: 10_000 });
    assert.deepEqual(await red(), [motion === 'no-preference'], motion === 'reduce' ? 'red for a moment, no shake under Reduce Motion' : 'red for a moment, with a shake');
    await page.waitForFunction(() => !document.querySelector('form.composer')!.classList.contains('refused'));
    await page.locator('.toast.error', { hasText: 'Nothing to send yet' }).waitFor();
    assert.equal(sends, 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test("desktop: a reply's menu quotes it into the box; yours quotes, sends again, edits and sends again, and copies a link to it", { skip, timeout: 120_000 }, async () => {
  const uid = await session('Menus');
  for (const theme of ['light'] as const) {
    const { ctx, page, errors } = await open(desktop, uid, theme);
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    const reply = page.locator('.gui-feed > .msg.agent').last();
    await reply.hover();
    await reply.getByRole('button', { name: 'More for this message' }).click();
    const menu = page.getByRole('menu', { name: 'The agent’s message' });
    await menu.waitFor();
    assert.deepEqual((await menu.getByRole('menuitem').allInnerTexts()).map((t) => t.trim()).filter((t) => !/^Share/.test(t)), ['Copy', 'Quote in Reply', 'Read Aloud', 'Copy Link']);
    await menu.getByRole('menuitem', { name: 'Quote in Reply' }).click();
    await page.locator('.snippet.quote', { hasText: 'Step 30 is done.' }).waitFor();
    assert.ok(await page.getByRole('textbox', { name: 'Message', exact: true }).evaluate((el) => el === document.activeElement), 'the box takes the keyboard');
    await page.locator('.snippet.quote').getByRole('button', { name: /^Remove/ }).click();
    // Yours: right-click opens it too.
    const mine = page.locator('.gui-feed > .msg.user').last();
    const seq = await mine.getAttribute('data-seq');
    await mine.locator('.bubble').click({ button: 'right' });
    const yours = page.getByRole('menu', { name: 'Your message' });
    await yours.waitFor();
    await yours.getByRole('menuitem', { name: 'Copy Link' }).click();
    await page.locator('.toast', { hasText: 'Copied a link to the message' }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `http://localhost:${ah.port}/#${uid}?m=${seq}`);
    await mine.locator('.bubble').click({ button: 'right' });
    await yours.waitFor();
    assert.deepEqual((await yours.getByRole('menuitem').allInnerTexts()).map((t) => t.trim()).filter((t) => !/^Share/.test(t)), ['Copy', 'Quote in Reply', 'Edit & Send Again', 'Send Again', 'Copy Link'], 'Quote in Reply beside Edit & Send Again, which stays');
    await yours.getByRole('menuitem', { name: 'Quote in Reply' }).click();
    await page.locator('.snippet.quote', { hasText: 'Please do step 30.' }).waitFor();
    assert.equal(await page.locator('.snippet.pill[data-kind="reuse"]').count(), 0, 'quoted, never bare as a reused prompt');
    await page.locator('.snippet.quote').getByRole('button', { name: /^Remove/ }).click();
    await mine.locator('.bubble').click({ button: 'right' });
    await yours.getByRole('menuitem', { name: 'Edit & Send Again' }).click();
    await page.locator('.snippet.pill[data-kind="reuse"]', { hasText: 'Please do step 30.' }).waitFor();
    await page.locator('.snippet.pill').getByRole('button', { name: /^Remove/ }).click();
    await mine.locator('.bubble').click({ button: 'right' });
    const sent = nextSend(page);
    await yours.getByRole('menuitem', { name: 'Send Again', exact: true }).click();
    assert.equal((await sent).text, 'Please do step 30.');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('phone: a tap on a reply opens its menu; words selected in it are quoted by the pill under them', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Taps');
  const { ctx, page, errors } = await open(phone, uid);
  const reply = page.locator('.gui-feed > .msg.agent').last();
  await reply.locator('p').first().tap();
  const menu = page.getByRole('menu', { name: 'The agent’s message' });
  await menu.waitFor();
  await menu.getByRole('menuitem', { name: 'Copy', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  // Select "moved the sort" in the reply.
  await reply.locator('p').first().evaluate((p) => {
    const text = p.firstChild!;
    const at = text.textContent!.indexOf('moved the sort');
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + 'moved the sort'.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  const pill = page.getByRole('button', { name: 'Quote', exact: true });
  await pill.waitFor();
  await pill.tap();
  await page.locator('.snippet.quote', { hasText: 'moved the sort' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [width, height] of [[1024, 1366], [1366, 1024]] as const) {
  test(`iPad ${width}x${height}: the header is the title and one quiet line under it, as the app's; with a pointer too, slimmer`, { skip, timeout: 90_000 }, async () => {
    // In a git folder, so its line has a chip (its own worktree's branch): an idle session has no word for its state.
    const folder = `${ah.dir}/files/iPad-header`;
    mkdirSync(folder, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'quiet-line', folder]);
    execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'start']);
    const uid = await session('iPad header');
    // Just finished, and it stays so: its reply is on the page, so the header has no "Done" to add.
    const { id } = await windowOf(uid);
    ah.tmux('set-option', '-w', '-t', id, '@ah-harness', 'claude');
    ah.tmux('set-option', '-w', '-t', id, '@ah-state', 'done');
    ah.tmux('set-option', '-w', '-t', id, '@ah-state-at', String(Math.floor(Date.now() / 1000) + 3600));
    await until(async () => (await windowOf(uid))?.status === 'attention', 10_000, 'just finished');
    const geometry = () =>
      page.evaluate(() => {
        const box = (sel: string) => document.querySelector(sel)?.getBoundingClientRect();
        const head = box('.session-head')!;
        const title = box('.session-title .name')!;
        const meta = box('.session-head .session-meta')!;
        const nav = box('.session-head .nav-group')!;
        const pill = document.querySelector('.session-meta .pill');
        const style = pill && getComputedStyle(pill);
        return {
          head: head.height,
          below: meta.top >= title.bottom - 1,
          clear: meta.right <= nav.left + 1,
          pillBackground: style ? style.backgroundColor : null,
          pillBorder: style ? style.borderTopWidth : null,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
    const { ctx, page, errors } = await open({ viewport: { width, height }, hasTouch: true, isMobile: true }, uid);
    await page.locator('.session-head .session-meta .pill.mono', { hasText: /quiet-line|ipad-header/ }).waitFor();
    assert.equal(await page.locator('.session-meta .state-label').count(), 0, 'idle says nothing');
    const tablet = await geometry();
    assert.equal(tablet.below, true, 'the quiet line is under the title');
    assert.equal(tablet.clear, true, 'and clear of the controls');
    assert.equal(tablet.pillBackground, 'rgba(0, 0, 0, 0)', 'chips are words');
    assert.equal(tablet.pillBorder, '0px');
    assert.equal(tablet.overflow, false);
    assert.ok(tablet.head < 100, `a two-line header, ${tablet.head}px`);
    assert.deepEqual(errors, []);
    await ctx.close();
    // A pointer has the same two lines, at a pointer's size.
    const desk = await open({ viewport: { width, height } }, uid);
    await desk.page.locator('.session-head .session-meta').waitFor();
    const mouse = await desk.page.evaluate(() => {
      const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      return { below: box('.session-head .session-meta').top >= box('.session-title .name').bottom - 1, head: box('.session-head').height, idle: /\bidle\b/.test(document.querySelector('.session-head')!.textContent!) };
    });
    assert.equal(mouse.below, true, 'the quiet line is under the title');
    assert.ok(mouse.head <= 60, `a slim header, ${mouse.head}px`);
    assert.equal(mouse.idle, false, 'idle says nothing');
    await desk.ctx.close();
  });
}

test('the header line shares its width: a long Space, project and branch are each cut with …, a short project and branch are whole', { skip, timeout: 90_000 }, async () => {
  const repo = (name: string, branch: string) => {
    const folder = `${ah.dir}/files/${name}`;
    mkdirSync(folder, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', branch, folder]);
    execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'start']);
    // Something not committed, for the mark after the branch.
    writeFileSync(join(folder, 'new.txt'), 'new');
    return folder;
  };
  const long = repo('benachrichtigungseinstellungen-synchronisationsdienst', 'feature/PLAT-18472-benachrichtigungseinstellungen-vereinheitlichen');
  const short = repo('api', 'main');
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: 'Benachrichtigungseinstellungssynchronisationsdienstkonfiguration', projects: [long, short] } })).status, 201);
  const opened = async (cwd: string, label: string) => {
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd, label, worktree: false } });
    assert.equal(made.status, 201, made.body);
    return made.json().uid as string;
  };
  const uids = { long: await opened(long, 'Long names'), short: await opened(short, 'Short names') };
  for (const width of [820, 1440]) {
    for (const [which, uid] of Object.entries(uids)) {
      const { ctx, page, errors } = await open({ viewport: { width, height: 800 } }, uid);
      await page.locator('.session-meta .dirty-marker').waitFor({ timeout: 15_000 });
      const line = await page.evaluate(() => {
        const right = (el: Element) => el.getBoundingClientRect().right;
        const names = [...document.querySelectorAll('.session-meta .place-name, .session-meta .branch-name')].map((el) => ({ says: el.textContent, wide: el.getBoundingClientRect().width, cut: el.scrollWidth > el.clientWidth, dots: getComputedStyle(el).textOverflow === 'ellipsis' }));
        const pressed = [...document.querySelectorAll('.session-meta .pill, .session-meta .dirty-marker')].map(right);
        return { names, end: Math.max(...pressed), controls: document.querySelector('.session-head .nav-group')!.getBoundingClientRect().left };
      });
      const at = `${which} names at ${width}: ${JSON.stringify(line)}`;
      assert.ok(line.end <= line.controls, `the branch and its mark end before the controls. ${at}`);
      assert.equal(line.names.length, 3, at);
      for (const name of line.names) assert.ok(name.wide > 12 && (!name.cut || name.dots), `each shows, with … where it's cut. ${at}`);
      if (which === 'short') assert.deepEqual(line.names.slice(1).map((n) => [n.says, n.cut]), [['api', false], ['main', false]], at);
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  }
});

/** Presses it, and says whether `shows` is on the page in the first frame drawn after. */
const inFirstFrame = (page: Page, press: string, shows: string) =>
  page.evaluate(async ([press, shows]) => {
    document.querySelector<HTMLElement>(press)!.click();
    await new Promise((r) => requestAnimationFrame(r));
    return !!document.querySelector(shows);
  }, [press, shows]);

test('desktop: the branch list, the changes and the worktrees are fetched while the page is idle: opening one asks for nothing and waits for nothing', { skip, timeout: 90_000 }, async () => {
  const folder = `${ah.dir}/files/ahead`;
  mkdirSync(folder, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', folder]);
  execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'start']);
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: folder, label: 'Fetched ahead', worktree: false } });
  assert.equal(made.status, 201, made.body);
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 800 } }, made.json().uid);
  const git = () => page.evaluate(() => performance.getEntriesByType('resource').find((r) => /\/assets\/Git-[^/]+\.js$/.test(r.name))?.name ?? '');
  await until(async () => !!(await git()), 20_000, 'their code, with nothing opened');
  await page.evaluate((url) => import(url), await git());
  // From here on that file can't be had. Only that one: the page may still be fetching others.
  const asked: string[] = [];
  await page.route('**/assets/Git-*.js', (route) => {
    asked.push(route.request().url());
    return route.abort();
  });
  assert.ok(await inFirstFrame(page, '.session-meta button.pill[aria-label^="Switch branch"]', '.branch-search input'), 'the branch list is there in the first frame');
  assert.ok(await page.locator('.branch-search input').evaluate((el) => el === document.activeElement), 'and typing goes to its search');
  await page.locator('.branch-rows .branch-name', { hasText: 'main' }).waitFor();
  await page.keyboard.press('Escape');
  const command = async (words: string, name: string) => {
    await page.keyboard.press('Control+Shift+P');
    await page.locator('.palette-tree input:focus').waitFor({ timeout: 10_000 });
    await page.keyboard.type(words);
    await page.locator('.palette-tree').getByText(name, { exact: true }).first().waitFor({ timeout: 10_000 });
    await page.keyboard.press('Enter');
  };
  await command('Diff', 'Diff');
  await page.getByText('Working tree clean on main.').waitFor({ timeout: 10_000 });
  await command('worktrees', 'Worktrees');
  await page.locator('dialog.worktrees-dialog[open]').waitFor({ timeout: 10_000 });
  assert.deepEqual(asked, []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a table wider than the screen fades at the edge it can scroll to, and one that fits does not', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Wide tables');
  const { ctx, page, errors } = await open(phone, uid);
  await page.locator('.gui-feed .msg').first().waitFor();
  const fades = await page.evaluate(async () => {
    const make = (cells: number) => {
      const host = document.createElement('div');
      host.className = 'gui';
      host.style.cssText = 'position:fixed;left:0;top:0;width:300px;z-index:99';
      host.innerHTML = `<div class="md-table"><table><tr>${'<td>a long cell of words</td>'.repeat(cells)}</tr></table></div>`;
      document.body.append(host);
      return host.querySelector<HTMLElement>('.md-table')!;
    };
    const read = (el: HTMLElement) => ({ start: getComputedStyle(el).getPropertyValue('--table-fade-start'), end: getComputedStyle(el).getPropertyValue('--table-fade-end') });
    const wide = make(8);
    const fits = make(1);
    await new Promise((r) => setTimeout(r, 200));
    const atStart = read(wide);
    wide.scrollLeft = wide.scrollWidth;
    await new Promise((r) => setTimeout(r, 200));
    return { atStart, atEnd: read(wide), fits: read(fits) };
  });
  assert.deepEqual(fades.atStart, { start: '0px', end: '28px' }, 'more to the right at the start');
  assert.deepEqual(fades.atEnd, { start: '28px', end: '0px' }, 'more to the left at the end');
  assert.deepEqual(fades.fits, { start: '0px', end: '0px' }, 'nothing to scroll, nothing faded');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a message has no row of buttons under it (the app has none); a tap opens its menu, with Copy in it', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Touch menus');
  const { ctx, page, errors } = await open(phone, uid);
  const reply = page.locator('.gui-feed > .msg.agent').last();
  await reply.waitFor();
  // Unseen and out of a finger's way, but still there for a screen reader.
  for (const name of ['Copy message', 'More for this message']) {
    const button = reply.getByRole('button', { name });
    assert.equal(await button.evaluate((el) => { let o = 1; for (let n: Element | null = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o; }), 0, `${name} is not drawn`);
    assert.equal(await button.evaluate((el) => getComputedStyle(el).pointerEvents), 'none', `${name} is not a target`);
  }
  await reply.locator('p').first().tap();
  const menu = page.getByRole('menu', { name: 'The agent’s message' });
  await menu.waitFor();
  await menu.getByRole('menuitem', { name: 'Copy', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a finger swiping a reply’s paragraph to the right quotes that paragraph; your message swiped is quoted; diagonal, short or from the edge, nothing', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Swipes');
  const { ctx, page, errors } = await open(phone, uid);
  const swipe = async (el: import('playwright-core').Locator, dx: number, fromX?: number) => {
    const b = (await el.boundingBox())!;
    const x = fromX ?? b.x + 40;
    const y = b.y + Math.min(b.height / 2, 12);
    await touchPath(page, Array.from({ length: 9 }, (_, i) => ({ x: x + (dx * i) / 8, y })), 16);
    await page.waitForTimeout(400);
  };
  const reply = page.locator('.gui-feed > .msg.agent').last();
  const para = reply.locator('.md p').last();
  await para.scrollIntoViewIfNeeded();
  // Short: back it goes.
  await swipe(para, 30);
  assert.equal(await page.locator('.snippet').count(), 0, 'a short swipe does nothing');
  // From the screen's edge: that's Back's.
  await swipe(para, 90, 8);
  assert.equal(await page.locator('.snippet').count(), 0, 'an edge swipe is Back’s');
  await swipe(para, 90);
  const card = page.locator('.snippet.quote');
  await card.waitFor({ timeout: 3000 });
  assert.match(await card.innerText(), /^Lorem ipsum dolor sit amet/, 'that paragraph alone');
  assert.equal(await para.evaluate((el) => el.style.transform), '', 'it slides back');
  const mine = page.locator('.gui-feed > .msg.user .bubble').last();
  await mine.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  // Diagonal: sideways far enough to arm, then more down than sideways. It lets go, and
  // letting go commits nothing: no quote, no reused prompt, the bubble back where it was.
  const mb = (await mine.boundingBox())!;
  const [mx, my] = [mb.x + 40, mb.y + Math.min(mb.height / 2, 12)];
  await touchPath(page, [
    { x: mx, y: my },
    ...Array.from({ length: 9 }, (_, i) => ({ x: mx + (90 * (i + 1)) / 9, y: my })),
    ...Array.from({ length: 6 }, (_, i) => ({ x: mx + 90, y: my + (120 * (i + 1)) / 6 })),
  ], 16);
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.snippet.quote', { hasText: 'Please do step 30.' }).count(), 0, 'a diagonal drag quotes nothing');
  assert.equal(await page.locator('.snippet.pill[data-kind="reuse"]').count(), 0, 'and reuses nothing');
  await mine.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await swipe(mine, 90);
  await page.locator('.snippet.quote', { hasText: 'Please do step 30.' }).waitFor({ timeout: 3000 });
  assert.equal(await page.locator('.snippet.pill[data-kind="reuse"]').count(), 0, 'your message quoted, never bare');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('pictures: your own message quoted, its menu beside Edit & Send Again, phone and computer, light and dark', { skip: skip || (shots ? false : 'no AH_SESSION_SHOTS'), timeout: 180_000 }, async () => {
  const uid = await session('Render path sort');
  for (const [size, options] of [['phone', phone], ['computer', { viewport: { width: 1180, height: 820 } }]] as const)
    for (const theme of ['light', 'dark'] as const) {
      // Each picture starts from an empty box: the draft is the session's, not the page's.
      await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '', device: 'pictures', client: 'pictures' } });
      const { ctx, page } = await open({ ...options, deviceScaleFactor: 2 }, uid, theme);
      // No clock in the pictures: the times a message carries are hidden for these alone.
      await page.addStyleTag({ content: '.msg-time, .turn-at { visibility: hidden !important; } .menu-section-label { display: none !important; }' });
      const mine = page.locator('.gui-feed > .msg.user').last();
      await mine.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await mine.locator('.bubble').click({ button: 'right' });
      const menu = page.getByRole('menu', { name: 'Your message' });
      await menu.waitFor();
      await menu.getByRole('menuitem', { name: 'Quote in Reply' }).click();
      await page.locator('.snippet.quote', { hasText: 'Please do step 30.' }).waitFor();
      await page.keyboard.type('again, please');
      await mine.locator('.bubble').click({ button: 'right' });
      await menu.waitFor();
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(shots!, `own-quote-${size}-${theme}.png`) });
      await ctx.close();
    }
});

test('desktop: Quote and React stay while a hand gets to them, on words and on code, and go once it leaves', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Reaching');
  const { ctx, page, errors } = await open(desktop, uid);
  const acts = page.locator('.block-acts');
  const reply = page.locator('.gui-feed > .msg.agent .md');
  /** As a hand does: onto the block, across to the button, and a moment there before the press. */
  const reach = async (block: import('playwright-core').Locator, name: string) => {
    await block.scrollIntoViewIfNeeded();
    await block.hover({ position: { x: 20, y: 6 } });
    await acts.waitFor({ timeout: 3000 });
    const to = (await acts.getByRole('button', { name }).boundingBox())!;
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await page.waitForTimeout(700);
    assert.equal(await acts.count(), 1, `${name}: still there under the pointer`);
    // The conversation may still have been settling: a hand sees them move, and goes after them.
    const now = (await acts.getByRole('button', { name }).boundingBox())!;
    await page.mouse.move(now.x + now.width / 2, now.y + now.height / 2, { steps: 3 });
  };
  await reach(reply.locator('p').last(), 'Quote in Reply');
  await page.mouse.down();
  await page.mouse.up();
  await page.locator('.snippet.quote').waitFor({ timeout: 3000 });
  await page.locator('.snippet.quote').getByRole('button', { name: /^Remove/ }).click();
  await reach(reply.locator('pre').last(), 'React');
  await page.mouse.down();
  await page.mouse.up();
  const bar = page.getByRole('toolbar', { name: 'React' });
  await bar.waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  await bar.waitFor({ state: 'detached' });
  // Away from them, onto what's no block: they go.
  await reach(reply.locator('p').last(), 'React');
  await page.mouse.move(5, 5);
  await acts.waitFor({ state: 'detached', timeout: 3000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the conversation goes on under a hand: Quote stays where it is, and quotes what it stood beside', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Moving on');
  const { ctx, page, errors } = await open(desktop, uid);
  const acts = page.locator('.block-acts');
  const words = page.locator('.gui-feed > .msg.agent .md').locator('p').last();
  await words.scrollIntoViewIfNeeded();
  const [said, was] = [await words.innerText(), (await words.elementHandle())!];
  await words.hover({ position: { x: 20, y: 6 } });
  await acts.waitFor({ timeout: 3000 });
  const quote = acts.getByRole('button', { name: 'Quote in Reply' });
  const at = (await quote.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 12 });
  const top = async () => (await was.boundingBox())!.y;
  const before = await top();
  await say(uid, 'and the next step');
  await until(async () => (await top()) < before - 40, 10_000, 'the conversation moved up');
  await page.waitForTimeout(700);
  assert.equal(await acts.count(), 1, 'still there under the pointer');
  const now = (await quote.boundingBox())!;
  assert.ok(Math.abs(now.x - at.x) < 1 && Math.abs(now.y - at.y) < 1, `where it was (${at.x},${at.y} → ${now.x},${now.y})`);
  await page.mouse.down();
  await page.mouse.up();
  const card = page.locator('.snippet.quote');
  await card.waitFor({ timeout: 3000 });
  assert.ok((await card.innerText()).includes(said.slice(0, 24)), 'the words it was shown for');
  // React the same, and the reactions wait over it while the hand goes on to them.
  const next = page.locator('.gui-feed > .msg.agent .md').filter({ hasText: 'and the next step' }).locator('p').last();
  await next.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);
  const later = (await next.elementHandle())!;
  await next.hover({ position: { x: 20, y: 6 } });
  await acts.waitFor({ timeout: 3000 });
  const react = (await acts.getByRole('button', { name: 'React' }).boundingBox())!;
  await page.mouse.move(react.x + react.width / 2, react.y + react.height / 2, { steps: 12 });
  const stood = (await later.boundingBox())!.y;
  await say(uid, 'and the last one');
  await until(async () => (await later.boundingBox())!.y < stood - 40, 10_000, 'the conversation moved up again');
  await page.waitForTimeout(1200);
  await page.mouse.down();
  await page.mouse.up();
  const bar = page.getByRole('toolbar', { name: 'React' });
  await bar.waitFor({ timeout: 3000 });
  // Where it's set, not its box: it grows in.
  const place = () => bar.evaluate((el) => `${el.style.left} ${el.style.top}`);
  const opened = await place();
  const lit = (await later.boundingBox())!.y;
  await say(uid, 'and one more');
  await until(async () => (await later.boundingBox())!.y < lit - 40, 10_000, 'the conversation moved up with the reactions open');
  await page.waitForTimeout(600);
  assert.equal(await bar.count(), 1, 'the reactions still there');
  const over = (await bar.boundingBox())!;
  await page.mouse.move(over.x + over.width / 2, over.y + over.height / 2, { steps: 12 });
  await page.waitForTimeout(400);
  assert.equal(await place(), opened, 'the reactions where they opened');
  // Your own scroll puts them away.
  await page.mouse.move(700, 300);
  await page.mouse.wheel(0, -60);
  await bar.waitFor({ state: 'detached', timeout: 3000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the conversation moves under a pointer at rest: Quote and React go along with its words, or come for the ones it is on now', { skip, timeout: 90_000 }, async () => {
  const uid = await session('At rest');
  const { ctx, page, errors } = await open(desktop, uid);
  const acts = page.locator('.block-acts');
  const words = page.locator('.gui-feed > .msg.agent .md > p');
  await words.last().scrollIntoViewIfNeeded();
  await words.last().hover({ position: { x: 20, y: 18 } });
  await acts.waitFor({ timeout: 3000 });
  const scroller = page.locator('.gui-scroll');
  /** The feed up by `by`, as a reader's wheel would; and how the buttons stand to a paragraph's last line. */
  const up = (by: number) =>
    scroller.evaluate((el, by) => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -by }));
      el.scrollBy({ top: -by, behavior: 'instant' });
    }, by);
  const beside = (i: number) =>
    until(
      () =>
        page.evaluate((i) => {
          const a = document.querySelector('.block-acts')?.getBoundingClientRect();
          const p = [...document.querySelectorAll('.gui-feed > .msg.agent .md > p')].at(i)!;
          const r = document.createRange();
          r.selectNodeContents(p);
          const line = [...r.getClientRects()].at(-1)!;
          return !!a && Math.abs((a.top + a.bottom) / 2 - (line.top + line.bottom) / 2) < 3;
        }, i),
      3000,
      `the buttons beside paragraph ${i}`,
    );
  await beside(-1);
  // A little: it's still on the same words.
  await up(12);
  await beside(-1);
  // Further, until the words before stand where these did.
  const far = (await words.last().boundingBox())!.y - (await words.nth(-2).boundingBox())!.y;
  await up(far);
  await beside(-2);
  // Words being selected: none comes for a pointer that's pressed.
  await up(-far);
  await page.mouse.down();
  const on = (await words.last().boundingBox())!;
  await page.mouse.move(on.x + 60, on.y + on.height / 2, { steps: 4 });
  await page.waitForTimeout(700);
  assert.equal(await acts.count(), 0, 'nothing while you select');
  await page.mouse.up();
  await page.mouse.move(on.x + 66, on.y + on.height / 2);
  await acts.waitFor({ timeout: 3000 });
  // Off the words: they go, and stay away.
  await page.mouse.move(5, 5);
  await acts.waitFor({ state: 'detached', timeout: 3000 });
  await up(12);
  await page.waitForTimeout(700);
  assert.equal(await acts.count(), 0, 'nothing under the pointer');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a pointer on a reply’s paragraph shows Quote and React at its end; a reaction sends that paragraph quoted, the box left as it was', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Reactions');
  const { ctx, page, errors } = await open(desktop, uid);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.fill('Half a thought');
  const para = page.locator('.gui-feed > .msg.agent').last().locator('.md p').first();
  await para.scrollIntoViewIfNeeded();
  await para.hover({ position: { x: 20, y: 6 } });
  const acts = page.locator('.block-acts');
  await acts.waitFor({ timeout: 3000 });
  // At the paragraph's end: beside its last line, not over its words.
  const [p, a] = [(await para.boundingBox())!, (await acts.boundingBox())!];
  assert.ok(a.y + a.height / 2 > p.y && a.y + a.height / 2 < p.y + p.height, 'level with the paragraph');
  const end = await para.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return [...r.getClientRects()].at(-1)!.right;
  });
  assert.ok(a.x >= end, `after its last word (${a.x} ≥ ${end})`);
  if (shots) await page.screenshot({ path: join(shots, 'reactions-hover-1440-light.png') });
  // Quote: into the box as a card, the words typed staying.
  await acts.getByRole('button', { name: 'Quote in Reply' }).click();
  await page.locator('.snippet.quote', { hasText: 'Step 30 is done.' }).waitFor();
  await page.locator('.snippet.quote').getByRole('button', { name: /^Remove/ }).click();
  // React: the five over the paragraph, which lights; Esc puts them away.
  await para.hover({ position: { x: 20, y: 6 } });
  await acts.getByRole('button', { name: 'React' }).click();
  const bar = page.getByRole('toolbar', { name: 'React' });
  await bar.waitFor();
  assert.deepEqual(await bar.getByRole('button').evaluateAll((b) => b.map((el) => el.getAttribute('aria-label'))), ['👍 Agree', '👎 Disagree', '❓ Explain', '✅ Do it', '🚢 Ship it']);
  assert.ok(await para.evaluate((el) => el.classList.contains('reacting')), 'the paragraph is lit');
  // Where it lands, once it has popped in.
  await bar.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  // Right over React, which stays under them: a hand that pressed it is there, not at the paragraph's start.
  const smile = acts.getByRole('button', { name: 'React' });
  const [b, s] = [(await bar.boundingBox())!, (await smile.boundingBox())!];
  const gap = s.y - (b.y + b.height);
  assert.ok(gap >= 0 && gap <= 12, `right over the button (${gap} px)`);
  assert.ok(Math.abs(b.x + b.width / 2 - (s.x + s.width / 2)) <= 1, 'its middle over the button');
  if (shots) await page.screenshot({ path: join(shots, 'reactions-bar-1440-light.png') });
  // React again puts them away and opens them; a hand going up from it finds them there.
  await smile.click();
  await bar.waitFor({ state: 'detached' });
  await smile.click();
  await bar.waitFor();
  await page.mouse.move(s.x + s.width / 2, b.y + b.height / 2, { steps: 8 });
  await page.waitForTimeout(400);
  assert.ok(await bar.getByRole('button', { name: '❓ Explain' }).evaluate((el) => el.matches(':hover')), 'the middle one is straight up');
  assert.equal(await acts.count(), 1, 'the button they came from stays');
  await page.keyboard.press('Escape');
  await bar.waitFor({ state: 'detached' });
  assert.ok(await para.evaluate((el) => !el.classList.contains('reacting')));
  // Older messages filled in above scroll the feed under a paragraph that stays put: its buttons
  // and the reactions stay. Once its words are out of view, they go.
  const fillIn = () => para.evaluate(async (p) => {
    const el = p.closest('.gui-scroll')!;
    const was = p.getBoundingClientRect().top;
    const older = document.createElement('div');
    older.style.height = '600px';
    const top = el.scrollTop;
    el.querySelector('.gui-feed')!.prepend(older);
    el.scrollTop += p.getBoundingClientRect().top - was;
    if (el.scrollTop < top + 600) throw new Error('nothing scrolled');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 100))));
  });
  await para.hover({ position: { x: 20, y: 6 } });
  await acts.waitFor();
  await fillIn();
  assert.equal(await acts.count(), 1, 'the buttons stay by a paragraph that stays');
  await acts.getByRole('button', { name: 'React' }).click();
  await bar.waitFor();
  await fillIn();
  assert.equal(await bar.count(), 1, 'the reactions stay over a paragraph that stays');
  await page.locator('.gui-scroll').evaluate((el) => el.scrollBy(0, -el.clientHeight));
  await bar.waitFor({ state: 'detached' });
  await para.scrollIntoViewIfNeeded();
  // A reaction: sent at once, the paragraph quoted over it.
  await para.hover({ position: { x: 20, y: 6 } });
  await acts.getByRole('button', { name: 'React' }).click();
  const sent = nextSend(page);
  await bar.getByRole('button', { name: '👍 Agree' }).click();
  assert.equal((await sent).text, '> Step 30 is done. I read the module and moved the sort out of the render path.\n\n👍 Agree');
  await bar.waitFor({ state: 'detached' });
  assert.equal(await box.inputValue(), 'Half a thought', 'the box keeps what was in it');
  await page.locator('.gui-feed > .msg.user', { hasText: '👍 Agree' }).first().waitFor({ timeout: 10_000 });
  // Not on your own message, nor on a step.
  await page.locator('.gui-feed > .msg.user .bubble').first().hover();
  await page.waitForTimeout(300);
  assert.equal(await acts.count(), 0, 'your bubble has no reactions');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a finger swiping a reply’s paragraph to the left puts the reactions over it; one tapped sends it; a short swipe or a tap elsewhere, nothing', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Swipe reactions');
  const { ctx, page, errors } = await open(phone, uid);
  const swipe = async (el: import('playwright-core').Locator, dx: number) => {
    const b = (await el.boundingBox())!;
    const x = b.x + b.width - 40;
    const y = b.y + Math.min(b.height / 2, 12);
    await touchPath(page, Array.from({ length: 9 }, (_, i) => ({ x: x + (dx * i) / 8, y })), 16);
    await page.waitForTimeout(400);
  };
  const para = page.locator('.gui-feed > .msg.agent').last().locator('.md p').last();
  await para.scrollIntoViewIfNeeded();
  const bar = page.getByRole('toolbar', { name: 'React' });
  await swipe(para, -30);
  assert.equal(await bar.count(), 0, 'a short swipe does nothing');
  await swipe(para, -90);
  await bar.waitFor({ timeout: 3000 });
  assert.equal(await para.evaluate((el) => el.style.transform), '', 'it slides back');
  assert.equal(await page.locator('.snippet').count(), 0, 'nothing goes into the box');
  if (shots) await page.screenshot({ path: join(shots, 'reactions-swipe-390-light.png') });
  // A tap elsewhere puts them away.
  await page.locator('.gui-feed > .msg.user .bubble').last().tap();
  await bar.waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  // Right under the header, they come under the paragraph: never over the header, which lies on the feed.
  const high = page.locator('.gui-feed > .msg.agent').nth(-3).locator('.md p').first();
  const header = (await page.locator('.session-head').boundingBox())!;
  await high.evaluate((el, top) => (el.closest('.gui-scroll')!.scrollTop += el.getBoundingClientRect().top - top), header.y + header.height + 16);
  await page.waitForTimeout(300);
  await swipe(high, -90);
  await bar.waitFor({ timeout: 3000 });
  await bar.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  assert.ok((await bar.boundingBox())!.y >= header.y + header.height, 'clear of the header');
  await page.keyboard.press('Escape');
  await bar.waitFor({ state: 'detached' });
  await para.scrollIntoViewIfNeeded();
  await swipe(para, -90);
  await bar.waitFor({ timeout: 3000 });
  const sent = nextSend(page);
  await bar.getByRole('button', { name: '❓ Explain' }).tap();
  assert.match((await sent).text, /^> Lorem ipsum dolor sit amet[^\n]*\n\n❓ Explain$/);
  // Your own message swiped left: nothing.
  const mine = page.locator('.gui-feed > .msg.user .bubble').first();
  await mine.scrollIntoViewIfNeeded();
  await swipe(mine, -90);
  assert.equal(await bar.count(), 0, 'your bubble has no reactions');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a finger swiping down on the box puts the keyboard away', { skip, timeout: 60_000 }, async () => {
  const uid = await quiet();
  const { ctx, page, errors } = await open(phone, uid);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.tap();
  assert.ok(await box.evaluate((el) => el === document.activeElement));
  const b = (await box.boundingBox())!;
  await touchPath(page, [0, 6, 12, 18, 24, 30].map((d) => ({ x: b.x + 40, y: b.y + 10 + d })), 16);
  await until(() => box.evaluate((el) => el !== document.activeElement), 3000, 'the box let go of the keyboard');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: New session is who and where, then the box; the first message is in place while it starts', { skip, timeout: 90_000 }, async () => {
  const uid = await quiet();
  const { ctx, page, errors } = await open(desktop, uid);
  await page.keyboard.press('Control+Shift+Enter');
  const screen = page.getByRole('region', { name: 'New session' });
  await screen.locator('.ns-tile', { hasText: 'Starter' }).click();
  const box = screen.locator('.ns-dock textarea#ns-prompt');
  await box.waitFor();
  // Who and where, the line that says Send starts it, then the box. "is ready" is not that line.
  const lead = screen.locator('.ns-lead');
  assert.match((await lead.textContent()) ?? '', /^Send starts it/);
  assert.equal(await screen.getByText(/is ready/).count(), 0);
  const where = (await screen.locator('.ns-where').boundingBox())!;
  const said = (await lead.boundingBox())!;
  assert.ok(said.y >= where.y + where.height - 1, 'Send starts it is under where');
  assert.ok((await box.boundingBox())!.y >= said.y + said.height - 1, 'the box is under who and where');
  // Held a moment on its way, to see it in place.
  await page.route('**/api/windows', async (route) => {
    if (route.request().method() === 'POST') await new Promise((r) => setTimeout(r, 1500));
    await route.fallback();
  });
  await box.fill('Hello there, start with the tests');
  await screen.getByRole('button', { name: /^Start Starter/ }).click();
  await screen.locator('.ns-first', { hasText: 'Hello there, start with the tests' }).waitFor({ timeout: 3000 });
  await screen.locator('.ns-stage').getByText('Starting Starter…').waitFor();
  await page.locator('.gui-feed .msg.user', { hasText: 'Hello there, start with the tests' }).waitFor({ timeout: 30_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Slow, its screen moves till it's at its prompt; quick, it stands there idle for the moment ah still gives it.
for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const) {
  for (const [start, preset] of [['slow', 'slow-start'], ['quick', 'fresh']] as const) {
    test(`${name}: a first message sent at a ${start} start waits for the agent, not for a turn, and no other is offered`, { skip, timeout: 60_000 }, async () => {
      const uid = await quiet();
      const { ctx, page, errors } = await open(options, uid);
      // What the queue's line said, and whether starters stood there with it, at every change from here on.
      await page.evaluate(() => {
        const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
        new MutationObserver(() => {
          const line = document.querySelector('.queue-tray .queue-line')?.textContent;
          const now = line && line + (document.querySelector('.gui-starters') ? ' + starters' : '');
          if (now && seen.at(-1) !== now) seen.push(now);
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      const cwd = `${ah.dir}/files/start-${start}-${name}`;
      mkdirSync(cwd, { recursive: true });
      const created = await http(ah, 'POST', '/api/windows', { body: { preset, cwd, label: `Start ${start} ${name}` } });
      assert.equal(created.status, 201, created.body);
      const fresh = created.json().uid;
      await say(fresh, 'Say what this project does');
      await page.evaluate((id) => (location.hash = id), fresh);
      if (start === 'slow') await page.locator('.queue-tray .queue-line').waitFor({ timeout: 5000 });
      await page.locator('.gui-feed .msg.user', { hasText: 'Say what this project does' }).waitFor({ timeout: 30_000 });
      const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
      // A quick one can be at its prompt before the message gets to ah: then it's typed in at once, and nothing waits.
      if (start === 'slow' || seen.length) assert.deepEqual(seen, ['Sent once its agent has started']);
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
}

test("New session's words sit inside their box, clear of its edge and level with Send, on a phone and a desktop", { skip, timeout: 90_000 }, async () => {
  const uid = await quiet();
  for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const) {
    const { ctx, page, errors } = await open(options, uid);
    if (name === 'phone') {
      await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /New session/ }).first().tap();
    } else await page.keyboard.press('Control+Shift+Enter');
    const words = page.locator('.ns-dock #ns-prompt');
    await words.waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => document.querySelector('.ns-screen')?.getAnimations({ subtree: true }).every((a) => a.playState !== 'running'));
    const at = await words.evaluate((el) => {
      const box = el.closest('.ns-prompt')!.getBoundingClientRect();
      const send = el.closest('.ns-prompt')!.querySelector('.send-btn')!.getBoundingClientRect();
      const area = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        before: area.left + parseFloat(style.paddingLeft) - box.left,
        above: send.top - box.top,
        below: box.bottom - send.bottom,
        line: area.top + area.height / 2 - (box.top + box.height / 2),
      };
    });
    assert.ok(at.before >= 14, `${name}: the words start ${at.before}px into the box`);
    assert.ok(Math.abs(at.above - at.below) <= 1, `${name}: Send is level in the box: ${at.above}px over it, ${at.below}px under`);
    assert.ok(Math.abs(at.line) <= 1, `${name}: the line is level in the box, off by ${at.line}px`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('screenshots: New session as it is', { skip: skip || (!shots && 'set AH_SESSION_SHOTS'), timeout: 120_000 }, async () => {
  const uid = await quiet();
  for (const [w, options] of [['390', phone], ['1440', desktop]] as const) {
    const { ctx, page } = await open(options, uid);
    if (w === '390') {
      await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /New session/ }).first().tap();
    } else await page.keyboard.press('Control+Shift+Enter');
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(shots!, `new-${w}.png`) });
    await ctx.close();
  }
});

test('desktop: a fresh conversation offers three ways to start, each into the box, never sent', { skip, timeout: 90_000 }, async () => {
  // Nothing written yet, so no harness id: ready once it's idle.
  const cwd = `${ah.dir}/files/Fresh-start`;
  mkdirSync(cwd, { recursive: true });
  const uid = (await http(ah, 'POST', '/api/windows', { body: { preset: 'fresh', cwd, label: 'Fresh start' } })).json().uid;
  await until(async () => ['idle', 'attention'].includes((await windowOf(uid))?.status), 20_000, 'fresh session idle');
  for (const previous of browser.contexts()) await previous.close();
  const ctx = await browser.newContext(desktop);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const starters = page.getByRole('list', { name: 'Ways to start' });
  await starters.waitFor({ timeout: 20_000 });
  assert.deepEqual(await starters.getByRole('button').allInnerTexts(), ['Explain how this project fits together', 'Run the tests and fix what fails', 'Find TODOs worth doing next']);
  let sends = 0;
  page.on('request', (r) => r.method() === 'POST' && /\/send$/.test(r.url()) && sends++);
  await starters.getByRole('button', { name: 'Run the tests and fix what fails' }).click();
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await until(async () => (await box.inputValue()) === 'Run the tests and fix what fails', 5000, 'in the box');
  await until(() => box.evaluate((el) => el === document.activeElement), 3000, 'the box takes the keyboard');
  assert.equal(sends, 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a blip in the connection says nothing; a drop that lasts says it's reconnecting", { skip, timeout: 90_000 }, async () => {
  const uid = await quiet();
  for (const previous of browser.contexts()) await previous.close();
  const ctx = await browser.newContext(desktop);
  await overHttp(ctx);
  // The conversation's stream, to drop it by hand.
  await ctx.addInitScript(() => {
    const Real = window.EventSource;
    const all: EventSource[] = [];
    (window as unknown as { __streams: EventSource[] }).__streams = all;
    window.EventSource = class extends Real {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        if (String(url).includes('/feed')) all.push(this);
      }
    } as typeof EventSource;
    localStorage.setItem('ah.view', 'gui');
  });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1000);
  const drop = (back: number | null) =>
    page.evaluate((back) => {
      const es = (window as unknown as { __streams: EventSource[] }).__streams.at(-1)!;
      es.onerror?.(new Event('error'));
      if (back !== null) setTimeout(() => es.dispatchEvent(new MessageEvent('append', { data: JSON.stringify({ type: 'append', entries: [] }) })), back);
    }, back);
  const seen: string[] = [];
  await page.exposeFunction('__said', (t: string) => seen.push(t));
  await page.evaluate(() => new MutationObserver(() => document.querySelector('.gui-conn') && (window as unknown as { __said: (t: string) => void }).__said('shown')).observe(document.body, { subtree: true, childList: true }));
  // Back in 300 ms: nothing said.
  await drop(300);
  await page.waitForTimeout(1500);
  assert.deepEqual(seen, [], 'a blip shows nothing');
  // Gone for good: said after a beat.
  await drop(null);
  await page.locator('.gui-conn', { hasText: 'Reconnecting…' }).waitFor({ timeout: 5000 });
  await ctx.close();
});

test('desktop: a turn that ended says how long it took; a failed step is an ×; reasoning folds to its first words', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Turns');
  await say(uid, 'ERR');
  await say(uid, 'THINK');
  await say(uid, 'Time this');
  const { ctx, page, errors } = await open(desktop, uid);
  const last = page.locator('.gui-feed > .msg.agent', { hasText: 'Got it: Time this' });
  await last.waitFor({ timeout: 15_000 });
  const footer = last.locator('.turn-footer');
  await footer.waitFor();
  assert.match(await footer.locator('.turn-at').innerText(), /^\d+:\d\d/);
  assert.doesNotMatch(await footer.innerText(), /Done|\ds\b/, 'a time is enough: how long it took is in the menu');
  assert.match(String(await footer.getAttribute('aria-label')), /^The agent took \d+s, finished at /);
  const failed = page.locator('.tool-dot.error').first();
  await failed.waitFor();
  assert.match(await failed.evaluate((el) => getComputedStyle(el).backgroundImage), /linear-gradient/, 'an ×, not a red dot');
  assert.equal(await failed.getAttribute('aria-label'), 'Failed');
  const peek = page.locator('.reasoning-peek').last();
  await peek.waitFor();
  assert.equal(await peek.innerText(), 'The ranking runs on every patch, so memoize the selector first.');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: while the agent works, Working shows what it is at, and the box keeps still', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Works');
  await say(uid, 'SLOW 120000 long job');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  for (const motion of ['no-preference', 'reduce'] as const) {
    const { ctx, page, errors } = await open(desktop, uid);
    await page.emulateMedia({ reducedMotion: motion });
    const box = page.locator('form.composer.thinking');
    await box.waitFor({ timeout: 10_000 });
    assert.equal(await box.evaluate((el) => getComputedStyle(el, '::after').content), 'none', 'one working mark, not a second round the box');
    await page.locator('.working .activity.generic').waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('a queue that loads late hardly moves the conversation, and not at all once this device has seen it; no hole stays over it; one that can’t be read says so in its place', { skip, timeout: 120_000 }, async () => {
  const uid = await session('Queue');
  // Enough of a conversation to scroll in a low window: its end is what the queue used to push up.
  for (const text of ['One', 'Two', 'Three', 'Four']) {
    await say(uid, text);
    await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/feed`)).body.includes(`Got it: ${text}`), 20_000, `${text} answered`);
  }
  await say(uid, 'SLOW 120000');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  // Three as low as a row is: the furthest from what its place takes them for.
  for (const text of ['ok', 'yes', 'go on']) await say(uid, text);
  await until(async () => (await windowOf(uid))?.queued === 3, 10_000, 'three waiting');
  for (const [name, options, first] of [['phone', { ...devices['iPhone 15 Pro'], viewport: { width: 393, height: 600 } }, 1], ['desktop', { ...desktop, viewport: { width: 1280, height: 600 } }, 1]] as const) {
    const ctx = await browser.newContext(options);
    const page = await ctx.newPage();
    // The queue's messages, and the code that shows them, come well after the conversation.
    const late = async (route: import('playwright-core').Route) => { await new Promise((r) => setTimeout(r, 700)); await route.continue(); };
    await page.route('**/queue?unsent=1', late);
    await page.route(/QueueTray-[^/]*\.js/, late);
    // Where the last message ends, on every frame from the first that has the queue's place or its messages.
    await page.addInitScript(() => {
      const w = window as unknown as { __ends: number[] };
      w.__ends = [];
      const look = () => {
        const last = [...document.querySelectorAll('.gui-feed > .msg')].at(-1);
        if (last && document.querySelector('.working')) w.__ends.push(Math.round(last.getBoundingClientRect().bottom));
        requestAnimationFrame(look);
      };
      look();
    });
    const opened = async () => {
      await page.locator('.queue-tray:not(.waiting) .queue-behind', { hasText: '+2' }).waitFor();
      await page.waitForTimeout(500);
      const ends = await page.evaluate(() => (window as unknown as { __ends: number[] }).__ends);
      return { moved: Math.max(...ends) - Math.min(...ends), jump: Math.max(...ends.slice(1).map((y, i) => Math.abs(y - ends[i]))), hole: await page.evaluate(() => { const box = document.querySelector('form.composer')!; const dock = box.closest('.mobile-composer-dock'); return dock ? box.getBoundingClientRect().top - dock.getBoundingClientRect().top - parseFloat(getComputedStyle(dock).paddingTop) : 0; }) };
    };
    await page.goto(`http://localhost:${ah.port}/#${uid}?view=gui`);
    const one = await opened();
    if (shots) await page.screenshot({ path: join(shots, `${name}-queue-late.png`) });
    // Its line is as high before its messages are here, the first time too.
    assert.ok(one.moved <= first, `${name}: the first time: ${JSON.stringify(one)}`);
    assert.ok(one.hole <= 1, `${name}: nothing empty is left over it: ${JSON.stringify(one)}`);
    await page.reload();
    const again = await opened();
    // A pixel of rounding, as the page's last line settles.
    assert.ok(again.moved <= 1 && again.hole <= 1, `${name}: seen before: ${JSON.stringify(again)}`);
    assert.equal((await windowOf(uid)).queued, 3, 'the same three, all along');
    // Left and opened again, it's there before the host answers.
    await page.unroute('**/queue?unsent=1');
    await page.route('**/queue?unsent=1', () => {});
    await page.evaluate(() => { location.hash = '#settings/appearance'; });
    await page.locator('.queue-tray').waitFor({ state: 'detached' });
    await page.evaluate((uid) => { location.hash = `#${uid}?view=gui`; }, uid);
    await page.locator('.queue-tray:not(.waiting) .queue-behind', { hasText: '+2' }).waitFor({ timeout: 8000 });
    await ctx.close();
  }
  const { ctx, page } = await open(desktop, uid);
  await page.route('**/queue?unsent=1', (route) => route.abort('internetdisconnected'));
  await page.reload();
  await page.locator('.queue-tray.waiting').getByRole('button', { name: /Couldn’t load the queue/ }).waitFor();
  if (shots) await page.screenshot({ path: join(shots, 'desktop-queue-unread.png') });
  await page.unroute('**/queue?unsent=1');
  await page.getByRole('button', { name: /Couldn’t load the queue/ }).click();
  await page.locator('.queue-tray:not(.waiting) .queue-behind', { hasText: '+2' }).waitFor();
  await ctx.close();
});

/** Each of your messages on its way in: where it ends and how clear it is, on every frame from its first. */
const watchPending = () => {
  const w = window as unknown as { __pending: Array<{ text: string; y: number; clear: number }> };
  w.__pending = [];
  const look = () => {
    for (const el of document.querySelectorAll<HTMLElement>('.gui-feed > .msg.user.pending')) w.__pending.push({ text: el.querySelector('.bubble')!.textContent!, y: Math.round(new DOMMatrix(getComputedStyle(el).transform).f * 10) / 10, clear: Number(getComputedStyle(el).opacity) });
    requestAnimationFrame(look);
  };
  look();
};
test('a message on its way in as you open its conversation stands still, like all that was there; one that comes while you look rises in', { skip, timeout: 60_000 }, async () => {
  const uid = await session('On its way');
  const words = 'SLOW 40000 UNWRITTEN';
  await say(uid, words);
  await until(async () => (await windowOf(uid))?.delivering?.text === words, 10_000, 'typed in, not in the conversation yet');
  const ctx = await browser.newContext({ ...phone, reducedMotion: 'no-preference' });
  const page = await ctx.newPage();
  await page.addInitScript(watchPending);
  const seen = async () => {
    await page.locator('.msg.user.pending').waitFor();
    await page.waitForTimeout(400);
    return page.evaluate(() => (window as unknown as { __pending: Array<{ text: string; y: number; clear: number }> }).__pending);
  };
  const still = (all: Awaited<ReturnType<typeof seen>>, when: string) => assert.deepEqual([...new Set(all.map((f) => `${f.y} ${f.clear}`))], ['0 1'], when);
  await page.goto(`http://localhost:${ah.port}/#${uid}?view=gui`);
  still(await seen(), 'opened');
  await page.reload();
  still(await seen(), 'loaded again');
  // Left and come back to: this page knows it by now.
  await page.evaluate(() => { location.hash = '#settings/appearance'; });
  await page.locator('.msg.user.pending').waitFor({ state: 'detached' });
  await page.evaluate(() => { (window as unknown as { __pending: unknown[] }).__pending = []; });
  await page.evaluate((uid) => { location.hash = `#${uid}?view=gui`; }, uid);
  still(await seen(), 'opened once more');

  const other = await session('Looked at');
  await page.evaluate((uid) => { location.hash = `#${uid}?view=gui`; }, other);
  await page.locator('.msg.agent').first().waitFor();
  await page.locator('.msg.user.pending').waitFor({ state: 'detached' });
  await page.evaluate(() => { (window as unknown as { __pending: unknown[] }).__pending = []; });
  await say(other, words);
  const rises = await seen();
  assert.ok(rises[0].y > 3 && rises[0].clear < 0.7 && rises.at(-1)!.y === 0 && rises.at(-1)!.clear === 1, `from below, as before: ${JSON.stringify(rises.slice(0, 4))}`);
  await ctx.close();
});

test('phone: a queued message has two lines for its words, its button beside them for a finger; a short one is no taller than that; a drag past rows of another height lands where it shows', { skip, timeout: 60_000 }, async () => {
  const uid = await session('Queue rows');
  await say(uid, 'SLOW 60000');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  const long = 'When that is done, run the whole test suite again and tell me which of the tests are slow, and why, one line each';
  for (const text of [long, 'ok', 'Then the docs, all of them']) await say(uid, text);
  await until(async () => (await windowOf(uid))?.queued === 3, 10_000, 'three waiting');
  const { ctx, page, errors } = await open(phone, uid);
  const tray = page.getByRole('list', { name: 'Queued messages' });
  await page.locator('button.queue-fold').tap();
  await tray.getByText('ok', { exact: true }).waitFor();
  await tray.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))));
  const rows = () => tray.locator('.queue-row').evaluateAll((els) => els.map((el) => {
    const [row, words, bin] = [el, ...['.queue-text', '[aria-label=Remove]'].map((s) => el.querySelector<HTMLElement>(s)!)].map((e) => e.getBoundingClientRect());
    return { text: el.querySelector('.queue-text')!.textContent, share: words.width / row.width, lines: Math.round(words.height / parseFloat(getComputedStyle(el.querySelector('.queue-text')!).lineHeight)), beside: bin.left >= words.right && Math.abs(bin.top + bin.height / 2 - row.top - row.height / 2) < 2, high: row.height, out: bin.right > row.right + 1, tap: Math.min(bin.height, bin.width, el.querySelector('.queue-take')!.getBoundingClientRect().height) };
  }));
  const [first, ok, last] = await rows();
  if (shots) await page.screenshot({ path: join(shots, 'phone-queue-rows.png') });
  assert.ok(first.share > 0.6 && first.lines === 2 && first.high < 68, `the long one: ${JSON.stringify(first)}`);
  assert.equal(ok.high, 44, `the short one: ${JSON.stringify(ok)}`);
  for (const row of [first, ok, last]) assert.ok(row.beside && !row.out && row.tap >= 44, `its button is in it, and its words, for a finger: ${JSON.stringify(row)}`);
  // What stops the turn stands off from what takes the message out.
  const off = await tray.locator('.queue-row').evaluateAll((els) => els.map((el) => el.querySelector('[aria-label=Remove]')!.getBoundingClientRect().left - el.querySelector('.queue-steer')!.getBoundingClientRect().right));
  assert.deepEqual(off, [8, 8, 8], 'room between Send this now and Remove');
  // Its handle answers a finger across 44 px, though it's drawn smaller.
  const handle = await tray.locator('.queue-grip').first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    const on = (dx: number, dy: number) => el.contains(document.elementFromPoint(r.x + r.width / 2 + dx, r.y + r.height / 2 + dy));
    return [on(-21, 0), on(21, 0), on(0, -21), on(0, 21)];
  });
  assert.deepEqual(handle, [true, true, true, true], 'left, right, over, under');
  // The long one down by a little more than half of 'ok': past that, and not past the last.
  const grip = (await tray.locator('.queue-grip').first().boundingBox())!;
  const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + ok.high / 2 + 8, { steps: 4 });
  await page.mouse.up();
  await until(async () => (await (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json()).map((q: { text: string }) => q.text.slice(0, 4)).join() === 'ok,When,Then', 5000, 'one place down');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a message you queue moves the conversation once, for the first, and no more for the next: on a phone, beside an iPad’s panel and on a desktop', { skip, timeout: 90_000 }, async () => {
  for (const [name, options] of [['phone', phone], ['ipad', ipad], ['desktop', desktop]] as const) {
    const uid = await session(`Once ${name}`);
    await say(uid, 'SLOW 60000');
    await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
    const { ctx, page, errors } = await open(options, uid);
    if (name === 'ipad') {
      await page.getByRole('button', { name: 'Toggle panel' }).tap();
      await page.locator('.side-panel').waitFor();
    }
    // The host answers late enough that the line says so (it doesn't for a wait under 600 ms).
    await page.route('**/send', async (route) => {
      await new Promise((done) => setTimeout(done, 1000));
      await route.continue();
    });
    const queued = ['First: run the tests of the invoices package', 'And tell me in two or three sentences which of the retries still go out twice, and why the lock does not hold them', 'ok'];
    for (const [i, text] of queued.entries()) {
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
      await page.evaluate(() => {
        const seen: number[] = [];
        (window as unknown as { seen: typeof seen }).seen = seen;
        const look = () => {
          const tray = document.querySelector('.queue-tray');
          if (tray) seen.push(Math.round(tray.getBoundingClientRect().height));
          requestAnimationFrame(look);
        };
        look();
      });
      await page.getByRole('button', { name: 'Send after this turn', exact: true }).click();
      if (i === 0) await page.locator('.queue-line', { hasText: 'Queuing…' }).waitFor();
      else await page.locator('.queue-behind', { hasText: `+${i}` }).waitFor();
      if (shots && i === 0) await page.screenshot({ path: join(shots, `${name}-queuing.png`) });
      await until(async () => (await windowOf(uid))?.queued === i + 1, 10_000, `${name}: queued`);
      await until(async () => (await page.locator('.queue-line').count()) === 0, 10_000, `${name}: said`);
      await page.waitForTimeout(300);
      const seen = [...new Set(await page.evaluate(() => (window as unknown as { seen: number[] }).seen))];
      assert.deepEqual(seen, [52], `${name}, message ${i + 1}: one height, on its way and there`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('what waits is in the message box, one that may not have arrived over it: a phone, an iPad and a computer, light and dark', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Queue card');
  await say(uid, 'SLOW 60000');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  for (const text of ['Then the tests, all of them', 'Then the docs']) await say(uid, text);
  await until(async () => (await windowOf(uid))?.queued === 2, 10_000, 'two waiting');
  const pad = { ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } };
  for (const [name, options, theme] of [['phone', phone, 'dark'], ['iPad', pad, 'light'], ['computer', desktop, 'light'], ['computer', desktop, 'dark']] as const) {
    const { ctx, page, errors } = await open(options, uid, theme);
    for (const queued of [1, 2]) {
      await page.unrouteAll();
      await page.route(/\/queue(\?|$)/, async (route) => {
        const items = await (await route.fetch()).json();
        await route.fulfill({ json: [{ ...items[0], id: 'maybe', text: 'Read it and say whether it can go in', unsent: true }, ...items.slice(0, queued)] });
      });
      await page.reload({ waitUntil: 'networkidle' });
      const box = page.getByRole('form', { name: 'Message composer' });
      const [maybe, line] = [box.locator('.queue-tray:not(.waiting) .queue-row.unsent'), box.locator('.queue-tray:not(.waiting) .queue-fold')];
      await maybe.waitFor();
      await line.waitFor();
      const [b, m, l, w] = [(await box.boundingBox())!, (await maybe.boundingBox())!, (await line.boundingBox())!, (await box.locator('textarea').boundingBox())!];
      assert.ok(b.y < m.y && m.y + m.height <= l.y && l.y + l.height <= w.y + 1, `${name}: what may not have arrived, what waits, your words: ${JSON.stringify([b, m, l, w])}`);
      assert.ok(m.x === l.x && m.width === l.width && l.x >= b.x + 6 && l.x + l.width <= b.x + b.width - 6, `${name}: in the box, on one edge`);
      const [row, box_] = await readPixels(page, [{ x: l.x + l.width / 2, y: l.y + 3 }, { x: b.x + b.width / 2, y: b.y + 3 }]);
      assert.notDeepEqual(row, box_, `${name} ${theme}: seen on the box`);
      await line.click();
      const list = page.getByRole('list', { name: 'Queued messages' });
      await list.waitFor();
      assert.equal(await list.locator('.queue-grip').count(), queued === 2 ? 2 : 0, 'one alone has nowhere to go');
    }
    assert.deepEqual(errors, []);
    await page.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  }
});

test('phone and iPad: the conversation ends over the box with what waits in it, none of it at its corners', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Under the queue');
  await say(uid, 'SLOW 60000');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  for (const text of ['Then the tests', 'Then the docs']) await say(uid, text);
  await until(async () => (await windowOf(uid))?.queued === 2, 10_000, 'two waiting');
  const pad = { ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } };
  for (const [name, options, theme] of [['phone', phone, 'light'], ['phone', phone, 'dark'], ['iPad', pad, 'light'], ['iPad', pad, 'dark']] as const) {
    const { ctx, page, errors } = await open(options, uid, theme);
    const tray = page.locator('.queue-tray:not(.waiting)');
    await tray.locator('.queue-behind', { hasText: '+1' }).waitFor();
    const column = (await page.locator('.gui-feed').boundingBox())!;
    const [ground] = await readPixels(page, [{ x: column.x - 4, y: 500 }]);
    // Where the conversation is, told by its colour: down behind both and past their sides, as when a wide line of it has scrolled there.
    await page.addStyleTag({ content: '.gui-feed { background: rgb(255 0 0) !important; box-shadow: -12px 0 rgb(255 0 0), 12px 0 rgb(255 0 0); padding-bottom: 80vh !important; }' });
    // Read back a little; a page still going to the end as it opens would take it there again.
    await until(async () => {
      await page.locator('.gui-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 0.4 * innerHeight; });
      await page.waitForTimeout(200);
      return page.locator('.gui-latest').isVisible();
    }, 10_000, `${name}: read back`);
    if (shots) await page.screenshot({ path: join(shots, `${name}-${theme}-under-queue.png`) });
    const box = (await page.getByRole('form', { name: 'Message composer' }).boundingBox())!;
    const [right, middle] = [box.x + box.width, box.x + box.width / 2];
    assert.ok(await page.locator('.gui-feed').evaluate((el, y) => el.getBoundingClientRect().bottom > y, box.y + box.height), `${name}: it is behind it`);
    const [left, wide, under] = await readPixels(page, [{ x: box.x + 1, y: box.y - 130 }, { x: right - 2, y: box.y - 130 }, { x: middle, y: box.y + box.height + 3 }]);
    for (const conversation of [left, wide]) assert.deepEqual(conversation.slice(0, 3), [255, 0, 0], `${name} ${theme}: the conversation, over its corners`);
    assert.notDeepEqual(under.slice(0, 3), [255, 0, 0], `${name} ${theme}: and none of it under the box`);
    assert.ok(ground, 'the page’s ground was read');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('iPad: beside an open panel a queued message has the column’s width for two lines of its words, its buttons under them', { skip, timeout: 60_000 }, async () => {
  const uid = await session('Panel');
  await say(uid, 'SLOW 60000');
  await until(async () => (await windowOf(uid))?.status === 'busy', 20_000, 'working');
  const long = 'When that is done, run the whole test suite again and tell me which of the tests are slow, and why';
  for (const text of [long, `Again: ${long}`, 'ok', 'Then the docs']) await say(uid, text);
  await until(async () => (await windowOf(uid))?.queued === 4, 10_000, 'four waiting');
  const { ctx, page, errors } = await open(ipad, uid);
  await page.locator('.queue-behind', { hasText: '+3' }).waitFor();
  await page.getByRole('button', { name: 'Toggle panel' }).tap();
  await page.locator('.side-panel').waitFor();
  await page.locator('button.queue-fold').tap();
  const tray = page.getByRole('list', { name: 'Queued messages' });
  await tray.waitFor();
  await tray.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))));
  const rows = await tray.locator('.queue-row').evaluateAll((els) => els.map((el) => {
    const [row, words, steer, bin] = [el, el.querySelector('.queue-text')!, el.querySelector('.queue-steer')!, el.querySelector('[aria-label=Remove]')!].map((e) => e.getBoundingClientRect());
    return { share: words.width / row.width, wide: words.width, under: steer.top >= words.bottom - 1, in: bin.right <= row.right + 1 && bin.bottom <= row.bottom + 1, tap: Math.min(steer.width, steer.height, bin.width, bin.height) };
  }));
  if (shots) await page.screenshot({ path: join(shots, 'ipad-panel-queue.png') });
  assert.equal(rows.length, 4, 'all of them');
  for (const row of rows.slice(0, 2)) assert.ok(row.share > 0.75 && row.wide >= 248 && row.under, `its words have the width: ${JSON.stringify(row)}`);
  for (const row of rows) assert.ok(row.in && row.tap >= 44, `its buttons are in it, for a finger: ${JSON.stringify(row)}`);
  // All of it in sight, over the box.
  const [shown, box] = [(await tray.boundingBox())!, (await page.locator('form.composer').boundingBox())!];
  assert.ok(shown.y >= 0 && shown.y + shown.height <= box.y + 1, JSON.stringify({ shown, box }));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Files opens with its bar as it stays: the path has its width before the host has answered', { skip, timeout: 60_000 }, async () => {
  const uid = await session('Files bar');
  for (const [name, options] of [['desktop', desktop], ['iPad', ipad]] as const) {
    const { ctx, page, errors } = await open(options, uid);
    let answer = () => {};
    const asked = new Promise<void>((done) => { answer = done; });
    await page.route('**/api/fs/list?*', async (route) => {
      await asked;
      await route.continue();
    });
    await page.getByRole('button', { name: 'Toggle panel' }).click();
    await page.locator('.side-panel').getByRole('tab', { name: 'Files', exact: true }).click();
    const path = page.locator('.side-panel').getByRole('navigation', { name: 'Path' });
    await path.waitFor();
    await page.waitForTimeout(400);
    const before = (await path.boundingBox())!;
    assert.equal(await page.getByRole('button', { name: 'Go to…' }).count(), 0, 'nothing to press yet');
    answer();
    await page.getByRole('button', { name: 'Go to…' }).waitFor();
    const after = (await path.boundingBox())!;
    assert.deepEqual([after.x, after.width], [before.x, before.width], `${name}: the path stands where it stood`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('iPad: a file opened in the panel says its name whole, its folder cut before it', { skip, timeout: 60_000 }, async () => {
  const uid = await session('A folder with quite a long name of its own');
  const { cwd } = await windowOf(uid);
  writeFileSync(join(cwd, 'package.json'), '{ "name": "orbit" }');
  const { ctx, page, errors } = await open(ipad, uid);
  await page.getByRole('button', { name: 'Toggle panel' }).tap();
  await page.locator('.side-panel').getByRole('tab', { name: 'Files' }).tap();
  await page.locator('.side-panel').getByRole('button', { name: /package\.json/ }).first().tap();
  const card = page.locator('.fs-preview-card');
  await card.getByText('"orbit"').waitFor();
  if (shots) await page.screenshot({ path: join(shots, 'ipad-panel-file.png') });
  const name = card.getByText('package.json');
  assert.equal(await name.count(), 1, 'said once');
  const said = await name.evaluate((el) => {
    const range = document.createRange();
    const words = el.firstChild!;
    range.setStart(words, words.textContent!.indexOf('package.json'));
    range.setEnd(words, words.textContent!.length);
    const [at, head] = [range.getBoundingClientRect(), el.closest('h2')!.getBoundingClientRect()];
    return { shown: el.scrollWidth <= el.clientWidth, over: Math.round(at.right - head.right) };
  });
  assert.deepEqual({ shown: said.shown, over: said.over <= 0 }, { shown: true, over: true }, JSON.stringify(said));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("a session whose folder was deleted says so in its message box, on a phone and a desktop, until the folder is there again", { skip, timeout: 60_000 }, async () => {
  const uid = await session('Folder');
  const folder = `${ah.dir}/files/Folder`;
  assert.equal((await windowOf(uid)).cwdGone, undefined, 'nothing is said of one that is there');
  const said = 'Its folder is gone. It can answer, not read or change files';
  for (const [name, options] of [['phone', phone], ['desktop', desktop]] as const) {
    const { ctx, page, errors } = await open(options, uid);
    const box = page.getByRole('form', { name: 'Message composer' });
    await box.waitFor();
    const note = box.locator('.folder-gone');
    assert.equal(await note.count(), 0);
    rmSync(folder, { recursive: true });
    await note.waitFor({ timeout: 15_000 });
    assert.equal((await note.textContent())!.trim(), said);
    const [line, form, words] = [(await note.boundingBox())!, (await box.boundingBox())!, (await box.getByRole('textbox').boundingBox())!];
    assert.ok(line.y > form.y && line.y + line.height <= words.y + 1 && line.x > form.x && line.x + line.width < form.x + form.width, `${name}: in the box, over your words`);
    if (shots) await page.screenshot({ path: join(shots, `${name}-folder-gone.png`) });
    // You can still write to it: the agent may be told where to go on.
    await box.getByRole('textbox').fill('Go on in the main checkout');
    assert.ok(await box.getByRole('button', { name: 'Send', exact: true }).isEnabled());
    await box.getByRole('textbox').fill('');
    mkdirSync(folder, { recursive: true });
    await note.waitFor({ state: 'detached', timeout: 15_000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('iPad: beside an open panel the empty message box stays one line high, and grows with what you write', { skip, timeout: 60_000 }, async () => {
  const uid = await session('Narrow box');
  const { ctx, page, errors } = await open(ipad, uid);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.waitFor();
  const high = async () => (await box.boundingBox())!.height;
  const wide = await high();
  await page.getByRole('button', { name: 'Toggle panel' }).tap();
  await page.locator('.side-panel').waitFor();
  // The panel as wide as it goes: no room for the whole hint.
  const divider = page.getByRole('separator', { name: 'Resize side panel' });
  await divider.focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(400);
  if (shots) await page.screenshot({ path: join(shots, 'ipad-panel-box.png') });
  assert.ok((await box.boundingBox())!.width < 175, 'a narrow one');
  assert.equal(await high(), wide, 'its hint on one line');
  await box.fill('Run the tests of the invoices package and tell me what fails');
  assert.ok((await high()) > wide + 10, `your own words wrap: ${await high()}`);
  await box.fill('');
  assert.equal(await high(), wide, 'emptied, one line again');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('iPad: a panel beside the conversation starts under the header, its tabs there to press', { skip, timeout: 60_000 }, async () => {
  const uid = await session('Panel');
  const { ctx, page, errors } = await open(ipad, uid);
  await page.getByRole('button', { name: 'Toggle panel' }).tap();
  const panel = page.locator('.side-panel');
  await panel.getByRole('tab', { name: 'Terminal' }).tap({ timeout: 10_000 });
  await panel.getByRole('tab', { name: 'Terminal', selected: true }).waitFor();
  const [head, tabs] = [(await page.locator('.session-head').boundingBox())!, (await panel.getByRole('tablist').boundingBox())!];
  assert.ok(tabs.y >= head.y + head.height - 1, `under the header: ${JSON.stringify({ head, tabs })}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the time under the last answer stays as your next message goes in, and the message doesn’t move', { skip, timeout: 60_000 }, async () => {
  const uid = await session('Stays');
  await say(uid, 'First');
  const { ctx, page, errors } = await open(desktop, uid);
  const footer = page.locator('.gui-feed > .msg.agent', { hasText: 'Got it: First' }).locator('.turn-footer');
  await footer.waitFor();
  // Held on its way for a second.
  await page.route(`**/api/sessions/${uid}/send`, async (route) => {
    await new Promise((r) => setTimeout(r, 1000));
    await route.continue();
  });
  // Where your message stands, and whether the line over it is there, on every frame from the send.
  await page.evaluate(() => {
    const w = window as unknown as { __seen: Set<string> };
    w.__seen = new Set();
    const look = () => {
      const m = [...document.querySelectorAll<HTMLElement>('.gui-feed > .msg.user')].find((e) => e.textContent?.includes('Second'));
      const first = [...document.querySelectorAll('.gui-feed > .msg.agent')].find((e) => e.textContent?.includes('Got it: First'));
      if (m) w.__seen.add(`${m.offsetTop} ${first?.querySelector('.turn-footer') ? 'done' : 'no line'}`);
      requestAnimationFrame(look);
    };
    look();
  });
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.fill('Second');
  await box.press('Enter');
  await page.locator('.gui-feed > .msg.agent', { hasText: 'Got it: Second' }).waitFor({ timeout: 20_000 });
  const seen = await page.evaluate(() => [...(window as unknown as { __seen: Set<string> }).__seen]);
  assert.equal(seen.length, 1, `one place, the line over it all along: ${seen.join(', ')}`);
  assert.match(seen[0], / done$/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a short message flies from the box to its place, and the host’s copy lands there without moving; Reduce Motion: no flight', { skip, timeout: 90_000 }, async () => {
  const uid = await session('Flights');
  for (const motion of ['no-preference', 'reduce'] as const) {
    // Idle again: a message to a working agent is queued, not drawn in the conversation.
    await until(async () => ['idle', 'attention'].includes((await windowOf(uid))?.status), 20_000, 'idle');
    const { ctx, page, errors } = await open(desktop, uid);
    await page.emulateMedia({ reducedMotion: motion });
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    const words = `Fly ${motion}`;
    // Whether the host's copy ever came up from the bubble's dimness.
    await page.evaluate((words) => {
      const w = window as unknown as { __landed: boolean; __flight?: { flown: boolean; moving: number } };
      w.__landed = false;
      new MutationObserver(() => {
        // As it comes in: looked at from out here, the first of its springs could be over.
        const sent = [...document.querySelectorAll('.gui-feed .msg.user.pending')].find((m) => m.textContent?.includes(words));
        if (sent) w.__flight ??= { flown: sent.classList.contains('flown'), moving: sent.querySelector('.bubble')!.getAnimations().length };
        if ([...document.querySelectorAll('.gui-feed > .msg.user.landed')].some((m) => m.textContent?.includes(words))) w.__landed = true;
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    }, words);
    await box.fill(words);
    await box.press('Enter');
    const pending = page.locator('.gui-feed .msg.user.pending', { hasText: words });
    await pending.waitFor();
    const flight = await page.evaluate(() => (window as unknown as { __flight: { flown: boolean; moving: number } }).__flight);
    if (motion === 'reduce') assert.deepEqual(flight, { flown: false, moving: 0 }, 'no flight');
    else assert.ok(flight.flown && flight.moving >= 2, `it flies: ${JSON.stringify(flight)}`);
    await page.waitForTimeout(700);
    // Its place in the conversation (the feed scrolls as the reply comes; places within it don't move).
    // (None once the host's copy has taken its place: out of the page, it would say 0.)
    const place = (el: Element) => (el.isConnected ? (el as HTMLElement).offsetTop + (el.querySelector('.bubble') as HTMLElement).offsetTop : undefined);
    const at = await pending.evaluate(place).catch(() => undefined);
    const mine = page.locator('.gui-feed > .msg.user:not(.pending)', { hasText: words });
    await mine.waitFor({ timeout: 15_000 });
    if (at !== undefined) assert.ok(Math.abs((await mine.evaluate(place))! - at) <= 1, 'the host’s copy is where the bubble was');
    if (motion === 'no-preference') assert.ok(await page.evaluate(() => (window as unknown as { __landed: boolean }).__landed), 'it came up from the bubble’s dimness');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});
