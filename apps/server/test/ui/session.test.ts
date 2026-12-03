// The session screen's feel, as the app's (web parity stack 4): the real page against a
// disposable host and a Claude-shaped stand-in (test/fixtures/session-agent.js). No production
// state. AH_SESSION_SHOTS=<dir> also writes the PR's screenshots (390, 820, 1180, 1440; light, dark).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';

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
  const dist = join(scratch, 'dist');
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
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
      ],
    });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = await chromium.launch({ executablePath: chrome, args: ['--disable-lcd-text'] });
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
async function session(label: string): Promise<string> {
  // A folder each: the stand-in's transcripts are found by folder, and each session must read its own.
  const cwd = `${ah.dir}/files/${label.replace(/\W/g, '-')}`;
  mkdirSync(cwd, { recursive: true });
  const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd, label } });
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
  await page.getByRole('button', { name: 'Jump to the newest message' }).waitFor({ timeout: 5000 });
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
