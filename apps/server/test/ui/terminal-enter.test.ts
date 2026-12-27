// Enter in the command palette, or in Search or jump, opens a session shown as a terminal. A second Enter right behind
// it, or the first one held, isn't for the agent there: it would send what was begun in its box, or say yes to what
// it asks. One after a pause is, and one after any other key. Real page → disposable host, a stand-in agent. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';
import { PAUSE_MS } from '../../web/askGuard.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const NAMES = ['Tide table', 'Harbor map', 'Night ferry'];
const DIALOGS = [['the command palette', 'Control+Shift+P'], ['Search or jump', 'Control+Shift+K']] as const;
let ah: Ah;
let browser: Browser;
let scratch: string;
const uids: string[] = [];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-term-enter-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${join(root, 'test/fixtures/transcript-agent.js')} --box`, match: '^node$', feed: 'claude' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  for (const label of NAMES) {
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label } });
    assert.equal(made.status, 201, made.body);
    uids.push(made.json().uid);
  }
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.filter((w: { harnessId?: string; status: string }) => w.harnessId && ['idle', 'attention'].includes(w.status)).length === NAMES.length, 30_000, 'the sessions ready');
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const shown = (page: Page) => page.evaluate(() => location.hash.slice(1));
const pane = async (i: number) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uids[i]).id as string;
const got = async (i: number, words: string) => ah.tmux('capture-pane', '-p', '-S', '-400', '-t', await pane(i)).split('\n').includes(`RECEIVED:${words}`);

let n = 0;
/** Words begun in the agents' own boxes of two sessions; from the one, a dialog is on the row of the other. */
async function ready(page: Page, keys: string, held = 0) {
  const [from, to] = [n % 3, (n + 1) % 3];
  n++;
  const words = { from: `left ${n}`, to: `next ${n}` };
  if ((await shown(page)) !== uids[from]) await page.goto(`http://localhost:${ah.port}/#${uids[from]}`);
  ah.tmux('send-keys', '-t', await pane(from), '-l', words.from);
  ah.tmux('send-keys', '-t', await pane(to), '-l', words.to);
  await page.locator('.xterm').first().click();
  await page.waitForTimeout(1300); // past the session's own claim on the keyboard, and past any burst of keys
  await page.evaluate((ms) => void ((window as unknown as { hold: number }).hold = ms), held);
  await page.keyboard.press(keys);
  const dialog = page.locator('dialog.switcher[open]:not([data-leaving])');
  await dialog.locator('input').fill(NAMES[to]);
  await dialog.locator('[aria-selected="true"]', { hasText: NAMES[to] }).waitFor();
  return {
    words,
    from,
    to,
    /** The terminal arrived in has the keyboard. */
    arrived: async () => {
      await until(async () => (await shown(page)) === uids[to], 5000, 'the session opened');
      await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
    },
    /** Both boxes empty again, for the next one. */
    over: async () => {
      for (const i of [from, to]) ah.tmux('send-keys', '-t', await pane(i), 'Enter');
      await page.waitForTimeout(400);
    },
  };
}

async function open() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  const sent: string[] = [];
  page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => /^\{"t":"[iw]"/.test(String(payload)) && sent.push(JSON.parse(String(payload)).d)));
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'terminal');
    const w = window as unknown as { hold: number };
    w.hold = 0;
    const start = document.startViewTransition?.bind(document);
    if (start) document.startViewTransition = ((cb: () => void) => start(w.hold ? () => new Promise<void>((r) => setTimeout(() => r(cb()), w.hold)) : cb)) as typeof document.startViewTransition;
  });
  await page.goto(`http://localhost:${ah.port}/#${uids[n % 3]}`);
  await page.locator('.xterm').first().waitFor();
  return { ctx, page, /** What went to its terminals. */ sent };
}

for (const [how, keys] of DIALOGS) {
  test(`a second Enter right behind the one that chose in ${how} sends nothing`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page } = await open();
    const sent: string[] = [];
    // `held`: how long the change of page takes, as on a busy machine.
    for (const [held, wait] of [[0, 0], [0, 40], [0, 110], [0, 250], [0, 400], [300, 110], [300, 400]]) {
      const r = await ready(page, keys, held);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(wait);
      await page.keyboard.press('Enter');
      await r.arrived();
      await page.waitForTimeout(500);
      for (const [where, i, words] of [['left', r.from, r.words.from], ['arrived in', r.to, r.words.to]] as const) if (await got(i, words)) sent.push(`${wait} ms after, page held ${held} ms: the session ${where}`);
      await r.over();
    }
    assert.deepEqual(sent, []);
    await ctx.close();
  });

  test(`Enter held down in ${how} sends nothing; pressed after a pause, it does`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open();
    const r = await ready(page, keys);
    // Down again without an up is a repeat.
    for (let i = 0; i < 24; i++) {
      await page.keyboard.down('Enter');
      await page.waitForTimeout(50);
    }
    await page.keyboard.up('Enter');
    await r.arrived();
    await page.waitForTimeout(PAUSE_MS + 200);
    assert.equal(await got(r.to, r.words.to), false, 'held');
    await page.keyboard.press('Enter');
    await until(() => got(r.to, r.words.to), 5000, 'the Enter meant for the agent reaches it');
    await r.over();
    await ctx.close();
  });

  test(`words typed right after choosing in ${how} stand there, at any speed, and their own Enter sends them`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, sent } = await open();
    const r = await ready(page, keys);
    await page.keyboard.press('Enter');
    await r.arrived();
    await page.keyboard.type(' go');
    // An Enter sooner than its screen would be a blind one, below.
    await until(() => sent.filter((d) => !d.startsWith('\x1b')).join('').endsWith(' go'), 5000, 'the words went to it');
    await page.keyboard.press('Enter');
    await until(() => got(r.to, `${r.words.to} go`), 5000, 'sent with what was typed');
    await r.over();
    await ctx.close();
  });
}

/** A page whose terminals take `ms` to connect, as from a phone far away; it says when each was first drawn on and what was sent to it. */
async function faraway(ms: number, { asks = false, old = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.addInitScript(({ ms, old }) => {
    localStorage.setItem('ah.view', 'terminal');
    const said: string[] = ((window as unknown as { said: string[] }).said = []);
    const Real = WebSocket;
    const Far = function (url: string, p?: string[]) {
      if (!/\/ws\/(@|%40)/.test(url)) return new Real(url, p);
      let real: WebSocket | undefined;
      const far = {
        readyState: 0, binaryType: 'blob' as BinaryType,
        onopen: null as ((e: Event) => void) | null, onmessage: null as ((e: MessageEvent) => void) | null, onclose: null as ((e: CloseEvent) => void) | null,
        send: (d: string) => {
          const { t, d: keys } = JSON.parse(d);
          if (t === 'i' || t === 'w') said.push(t === 'w' ? `words: ${keys}` : keys);
          // A host from before `w` knows nothing of it.
          if (t !== 'w' || !old) real!.send(d);
        },
        close: () => ((far.readyState = 3), real?.close()),
      };
      setTimeout(() => {
        if (far.readyState === 3) return;
        real = new Real(url);
        real.binaryType = far.binaryType;
        real.onopen = (e) => ((far.readyState = 1), far.onopen?.(e));
        real.onmessage = (e) => (said.includes('(drawn)') || said.push('(drawn)'), far.onmessage?.(e));
        real.onclose = (e) => ((far.readyState = 3), far.onclose?.(e));
      }, ms);
      return far;
    };
    window.WebSocket = Object.assign(Far, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }) as unknown as typeof WebSocket;
  }, { ms, old });
  const i = n++ % 3;
  const begun = asks ? 'ASKS' : `begun ${n}`;
  ah.tmux('send-keys', '-t', await pane(i), '-l', begun);
  if (asks) {
    ah.tmux('send-keys', '-t', await pane(i), 'Enter');
    await until(async () => ah.tmux('capture-pane', '-p', '-t', await pane(i)).includes('Do you want to proceed?'), 5000, 'it asks');
  }
  await page.goto(`http://localhost:${ah.port}/#${uids[i]}`);
  await page.locator('.xterm').first().waitFor();
  await page.locator('.xterm-helper-textarea').first().focus();
  assert.deepEqual(await page.evaluate(() => (window as unknown as { said: string[] }).said), [], 'not connected yet');
  return {
    page,
    has: (words: string) => got(i, `${begun}${words}`),
    shows: async (words: string) => ah.tmux('capture-pane', '-p', '-t', await pane(i)).includes(words),
    /** What was typed that reached it, and when: xterm's own answers to tmux aside. */
    said: async () => (await page.evaluate(() => (window as unknown as { said: string[] }).said)).filter((d) => !d.startsWith('\x1b')),
    over: async () => {
      ah.tmux('send-keys', '-t', await pane(i), 'Enter');
      await ctx.close();
    },
  };
}

/** Once it's there: what reached it of `keys`, pressed before. */
async function pressedBlind(keys: string[], ms = 1500) {
  const far = await faraway(ms);
  for (const k of keys) await far.page.keyboard.press(k);
  assert.deepEqual(await far.said(), [], 'still not connected');
  await until(async () => (await far.said()).length > 0, 12_000, 'connected');
  await far.page.waitForTimeout(600);
  return far;
}

test('words typed before the terminal has connected stand in it once it has, and are yours to send', { skip, timeout: 60_000 }, async () => {
  // Begun again after an Enter they would run on from the first ones.
  const far = await pressedBlind(['Space', 'g', 'o', 'x', 'Backspace', 'Space', 'o', 'n', 'Enter', 'a', 'Enter']);
  assert.deepEqual(await far.said(), ['(drawn)', 'words:  go on']);
  assert.equal(await far.has(' go on'), false, 'not sent');
  assert.equal(await told(far.page), 'a', 'what came after the Enter would have run on from them');
  await far.page.keyboard.press('Enter');
  await until(() => far.has(' go on'), 8000, 'sent by an Enter of now');
  await far.over();
});

const NOTICE = 'What you typed didn’t all reach the terminal';
/** What the page says was lost, as its Copy hands it over; null when it says nothing. */
async function told(page: Page, ms = 0): Promise<string | null> {
  const toast = page.locator('.toast', { hasText: NOTICE });
  if (ms) await toast.waitFor({ timeout: ms });
  if (!(await toast.count())) return null;
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void ((window as unknown as { copied: string }).copied = t) } }));
  await toast.getByRole('button', { name: 'Copy' }).click();
  await page.locator('.xterm').first().click();
  return page.evaluate(() => (window as unknown as { copied: string }).copied);
}

test('words typed before a terminal that asks something answer nothing, and you’re told, with the words to copy; so where the host is too old to say', { skip, timeout: 90_000 }, async () => {
  for (const old of [false, true]) {
    const far = await faraway(1200, { asks: !old, old });
    await far.page.keyboard.type('1');
    assert.equal(await told(far.page), null, 'not while they may still go in');
    assert.equal(await told(far.page, 12_000), '1', old ? 'an old host' : 'a request');
    if (!old) {
      assert.equal(await far.shows('ANSWERED:'), false);
      await far.page.keyboard.type('2');
      await until(() => far.shows('ANSWERED:2'), 5000, 'a key of now does');
    }
    await far.over();
  }
});

test('no key that acts is sent to a terminal nobody has seen: Enter, Ctrl+C, Escape, an arrow', { skip, timeout: 90_000 }, async () => {
  for (const keys of [['Enter'], ['Control+c', 'Control+c', 'Control+c'], ['g', 'o', 'Control+c'], ['Escape', '1'], ['ArrowDown', 'Enter'], ['Tab', 'y']]) {
    const far = await pressedBlind(keys, 700);
    assert.deepEqual(await far.said(), ['(drawn)'], keys.join(' '));
    assert.equal(await far.has(''), false, `${keys.join(' ')}: what was begun there isn't sent`);
    const words = keys.filter((k) => k.length === 1).join('');
    assert.equal(await told(far.page), words || null, `${keys.join(' ')}: words are never lost without a word, a key alone is`);
    await far.over();
  }
});

test('lines pasted before the terminal has connected are not sent one by one, nor what was typed around them', { skip, timeout: 60_000 }, async () => {
  const far = await faraway(1500);
  await far.page.keyboard.type(' a');
  await far.page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'one\ntwo\n');
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await far.page.keyboard.type('b');
  await until(async () => (await far.said()).length > 0, 8000, 'connected');
  await far.page.waitForTimeout(600);
  assert.deepEqual(await far.said(), ['(drawn)']);
  assert.match((await told(far.page)) ?? '', /^ aone\stwo\sb$/);
  await far.over();
});

test('words typed long before the terminal connected stand in it all the same, not sent', { skip, timeout: 60_000 }, async () => {
  const far = await faraway(5000);
  await far.page.keyboard.type(' go');
  await far.page.keyboard.press('Enter');
  await until(async () => (await far.said()).length > 0, 12_000, 'connected');
  await far.page.waitForTimeout(600);
  assert.deepEqual(await far.said(), ['(drawn)', 'words:  go']);
  assert.equal(await far.has(' go'), false, 'not sent');
  // And from then on it's a terminal as ever.
  await far.page.keyboard.type(' now');
  await far.page.keyboard.press('Enter');
  await until(() => far.has(' go now'), 5000, 'typed once it was there');
  await far.over();
});
