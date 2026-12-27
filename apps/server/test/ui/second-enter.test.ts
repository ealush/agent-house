// What you choose in the command palette, or in Search or jump, takes the keyboard out of the session you were in.
// Given back there until the next page came, a second Enter sent the message begun in it, and a letter landed there.
// Escape, and a command that goes nowhere, give it back. The change of page is held for some rounds, as a busy
// machine holds it. Real page → disposable host, a stand-in agent. No production state.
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
  scratch = mkdtempSync(join(tmpdir(), 'ah-enter-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${join(root, 'test/fixtures/transcript-agent.js')}`, match: '^node$', feed: 'claude' }] });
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

const box = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const draft = async (i: number) => (await http(ah, 'GET', `/api/sessions/${uids[i]}/draft`)).json().draft?.text ?? '';
const shown = (page: Page) => page.evaluate(() => location.hash.slice(1));

async function open() {
  for (const uid of uids) await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '' } });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'gui');
    const w = window as unknown as { hold: number; still: boolean; slow: boolean; stands?: number; ahead?: number; runsOut?: boolean; drawn?: boolean };
    w.hold = 0;
    // Its clock stands while `stands`, and goes on from there, `ahead` of the real one.
    const time = performance.now.bind(performance);
    performance.now = () => (w.stands ||= 0) || time() + (w.ahead ||= 0);
    // No frame comes while `still`, as on a crowded machine; those asked for come after the Enter that ends it.
    const [ask, drop] = [window.requestAnimationFrame.bind(window), window.cancelAnimationFrame.bind(window)];
    const kept = new Map<number, FrameRequestCallback>();
    const real = new Map<number, number>();
    let last = 0;
    const later = (id: number, cb: FrameRequestCallback) => real.set(id, ask((t) => (real.delete(id), w.still ? void kept.set(id, cb) : cb(t))));
    // `slow`: each comes 300 ms late.
    window.requestAnimationFrame = (cb) => (w.slow ? setTimeout(() => later(++last, cb), 300) : later(++last, cb), last);
    window.cancelAnimationFrame = (id) => (drop(real.get(id) ?? 0), real.delete(id), void kept.delete(id));
    window.addEventListener('keydown', (e) => {
      if (!w.still || e.key !== 'Enter') return;
      w.still = false;
      for (const [id, cb] of [...kept]) (kept.delete(id), later(id, cb));
    }, true);
    // Those of the session, seeing to its keyboard.
    (w as unknown as { own: () => number }).own = () => [...kept.values()].filter((cb) => cb.toString().includes('[data-focus-owner]')).length;
    const start = document.startViewTransition?.bind(document);
    if (start) document.startViewTransition = ((cb: () => void) => {
      const change = start(w.hold ? () => new Promise<void>((r) => setTimeout(() => r(cb()), w.hold)) : cb);
      // As it begins, the time is up. The page before is drawn once more, then not until the next one is in.
      if (w.runsOut) {
        [w.runsOut, w.stands, w.ahead] = [false, 0, (w.ahead ?? 0) + 2000];
        ask(() => void setTimeout(() => (w.drawn = true)));
      }
      return change;
    }) as typeof document.startViewTransition;
  });
  await page.goto(`http://localhost:${ah.port}/#${uids[0]}`);
  await box(page).waitFor();
  await page.waitForTimeout(1800); // past the session's own claim on the keyboard
  return { ctx, page };
}
/** The page's own clock (`open`). */
type Clock = { stands?: number; ahead?: number };
const hold = (page: Page, ms: number) => page.evaluate((ms) => void ((window as unknown as { hold: number }).hold = ms), ms);
/** The dialog, with the row for `name` the one Enter takes. */
async function find(page: Page, keys: string, words: string, name = words) {
  await page.keyboard.press(keys);
  const dialog = page.locator('dialog.switcher[open]:not([data-leaving])');
  await dialog.locator('input').fill(words);
  await dialog.locator('[aria-selected="true"]', { hasText: name }).waitFor();
}
/** A message begun in the session shown, and on the host. */
async function begin(page: Page, i: number, words: string) {
  await box(page).click();
  await box(page).fill(words);
  await until(async () => (await draft(i)) === words, 5000, 'the message begun is saved');
}

for (const [how, keys] of DIALOGS)
  for (const [key, what] of [['Enter', 'sends nothing'], ['x', 'is not in a message there'], ['1', 'is not in a message there']] as const)
    test(`${how}: ${key} right behind the Enter that goes ${what}, neither in the session left nor by itself in the next`, { skip, timeout: 60_000 }, async () => {
      const { ctx, page } = await open();
      const wrong: string[] = [];
      const begun = ['', '', ''];
      let n = 0;
      for (const held of [0, 300])
        for (const wait of [0, 40, 110]) {
          await hold(page, held);
          const at = n % 3;
          const to = (at + 1) % 3;
          begun[at] = `half a message ${++n}`;
          await begin(page, at, begun[at]);
          await find(page, keys, NAMES[to]);
          await page.keyboard.press('Enter');
          await page.waitForTimeout(wait);
          await page.keyboard.press(key);
          await until(async () => (await shown(page)) === uids[to], 5000, 'the session opened');
          await page.waitForTimeout(1000);
          for (const [i, words] of begun.entries()) {
            const now = await draft(i);
            // A letter may be in the message you went to: that's where you are.
            if (now !== words && !(key !== 'Enter' && i === to)) wrong.push(`held ${held}, ${wait} ms after: "${words}" is "${now}" in the ${i === at ? 'session left' : i === to ? 'next one' : 'third'}`);
          }
        }
      await ctx.close();
      assert.deepEqual(wrong, []);
    });

for (const [how, keys] of DIALOGS)
  test(`${how}: a session left a moment after it was opened doesn't take the keyboard back`, { skip, timeout: 90_000 }, async () => {
    const { ctx, page } = await open();
    const wrong: string[] = [];
    let n = 0;
    for (const held of [0, 300])
      for (const wait of [0, 50, 90]) {
        // Opened, and left while it still sees to it that it has the keyboard: it stands down for a dialog, but only
        // once a frame comes while that's open.
        await hold(page, 0);
        const words = `half a message ${++n}`;
        await page.locator('a.side-session', { hasText: NAMES[1] }).click();
        await until(async () => (await shown(page)) === uids[1], 5000, 'the session clicked');
        await begin(page, 1, words);
        await page.locator('a.side-session', { hasText: NAMES[0] }).click();
        await until(async () => (await shown(page)) === uids[0], 5000, 'the first one again');
        await page.waitForTimeout(1000);
        // However slow the machine, its time isn't up before it's left.
        await page.evaluate(() => void ((window as unknown as Clock).stands = performance.now()));
        await page.locator('a.side-session', { hasText: NAMES[1] }).click();
        await until(async () => (await box(page).inputValue()) === words, 5000, 'its message shown');
        await until(() => page.evaluate(() => !!document.activeElement?.closest('.session-body')), 5000, 'it has the keyboard');
        await hold(page, held);
        await page.evaluate(() => void ((window as unknown as { still: boolean }).still = true));
        await until(() => page.evaluate(() => (window as unknown as { own: () => number }).own() > 0), 5000, 'a frame of its own is kept back');
        await page.evaluate(() => {
          const w = window as unknown as Clock;
          const stood = w.stands!;
          w.stands = 0;
          w.ahead = (w.ahead ?? 0) + stood - performance.now();
        });
        await find(page, keys, NAMES[2]);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(wait);
        await page.keyboard.press('x');
        await until(async () => (await shown(page)) === uids[2], 5000, 'the third opened');
        await page.waitForTimeout(1000);
        const now = await draft(1);
        if (now !== words) wrong.push(`held ${held}, ${wait} ms after: "${words}" is "${now}"`);
      }
    await ctx.close();
    assert.deepEqual(wrong, []);
  });

for (const [how, keys] of DIALOGS)
  test(`${how}: nor does it when the time it sees to that runs out while the next page is on its way`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open();
    type Hand = { still: boolean; stands?: number; runsOut?: boolean; drawn?: boolean };
    const wrong: string[] = [];
    for (const n of [1, 2, 3]) {
      const words = `half a message ${n}`;
      await hold(page, 0);
      await page.locator('a.side-session', { hasText: NAMES[1] }).click();
      await until(async () => (await shown(page)) === uids[1], 5000, 'the session clicked');
      await begin(page, 1, words);
      await page.locator('a.side-session', { hasText: NAMES[0] }).click();
      await until(async () => (await shown(page)) === uids[0], 5000, 'the first one again');
      await page.waitForTimeout(1800);
      // Its time doesn't run out before it's meant to.
      await page.evaluate(() => void ((window as unknown as Hand).stands = performance.now()));
      await page.locator('a.side-session', { hasText: NAMES[1] }).click();
      await until(async () => (await box(page).inputValue()) === words, 5000, 'its message shown');
      await until(() => page.evaluate(() => !!document.activeElement?.closest('.session-body') && !('vtRun' in document.documentElement.dataset)), 5000, 'it has the keyboard, and the change to it is over');
      await hold(page, 1500);
      await page.evaluate(() => void Object.assign(window as unknown as Hand, { still: true, runsOut: true, drawn: false }));
      await find(page, keys, NAMES[2]);
      await page.keyboard.press('Enter');
      await until(() => page.evaluate(() => !!(window as unknown as Hand).drawn), 5000, 'the page before is drawn once more');
      const on = await page.evaluate(() => document.activeElement?.tagName);
      await page.keyboard.press('x');
      assert.ok(await page.evaluate(() => 'vtRun' in document.documentElement.dataset && !!document.querySelector('.session-body')), 'the letter came while the next page was on its way');
      await until(async () => (await shown(page)) === uids[2] && !(await page.locator('html[data-vt-run]').count()), 5000, 'the third opened');
      await page.waitForTimeout(1000);
      const now = await draft(1);
      if (now !== words || on !== 'BODY') wrong.push(`${n}: "${words}" is "${now}", the keyboard was on ${on}`);
    }
    await ctx.close();
    assert.deepEqual(wrong, []);
  });

for (const [how, keys] of DIALOGS)
  test(`${how}: End pressed in the message where you arrive says you're there, and Enter right behind it sends it`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open();
    for (const [moves, left] of [[false, 'half a message'], [true, '']] as const) {
      await begin(page, 0, 'half a message');
      await page.locator('a.side-session', { hasText: NAMES[1] }).click();
      await until(async () => (await shown(page)) === uids[1], 5000, 'the second one');
      await page.waitForTimeout(1800);
      await find(page, keys, NAMES[0]);
      await page.keyboard.press('Enter');
      await until(() => page.evaluate((words) => (document.activeElement as HTMLTextAreaElement | null)?.value === words, 'half a message'), 5000, 'in its message');
      if (moves) await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(1000);
      assert.equal(await draft(0), left, moves ? 'sent' : 'pressed twice, it stays');
    }
    await ctx.close();
  });

for (const [how, keys] of DIALOGS)
  test(`${how}: a session has the keyboard as its page comes, not a frame later`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open();
    for (const to of [1, 2, 0]) {
      await find(page, keys, NAMES[to]);
      await page.evaluate(() => void ((window as unknown as { slow: boolean }).slow = true));
      await page.keyboard.press('Enter');
      await until(async () => (await shown(page)) === uids[to] && (await page.locator('.session-body').count()) === 1, 5000, 'its page');
      await page.waitForTimeout(60);
      await page.keyboard.press('x');
      await page.evaluate(() => void ((window as unknown as { slow: boolean }).slow = false));
      assert.equal(await box(page).inputValue(), 'x', NAMES[to]);
      await box(page).fill('');
      await until(async () => (await draft(to)) === '', 5000, 'empty again');
      await page.waitForTimeout(1800);
    }
    await ctx.close();
  });

test('New session from the command palette: Enter right behind it sends nothing in the session under it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  for (const wait of [0, 40, 95]) {
    await begin(page, 0, `half a message ${wait}`);
    await find(page, 'Control+Shift+P', 'new session', 'New session');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(wait);
    await page.keyboard.press('Enter');
    await page.locator('.ns-screen').waitFor();
    await page.waitForTimeout(700);
    assert.equal(await draft(0), `half a message ${wait}`);
    await page.keyboard.press('Escape');
    await page.locator('.ns-screen').waitFor({ state: 'detached' });
  }
  await ctx.close();
});

test('Escape, and a command that goes nowhere, give the keyboard back to the message', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  const side = () => page.locator('.sidebar .side-session').first().isVisible();
  const mine = () => box(page).evaluate((el) => el === document.activeElement);
  for (const [how, keys] of DIALOGS) {
    await begin(page, 0, 'begun');
    await page.keyboard.press(keys);
    await page.locator('dialog.switcher[open]:not([data-leaving])').waitFor();
    await page.waitForTimeout(600); // all the way in
    await page.keyboard.press('Escape');
    await page.keyboard.type(' on');
    assert.equal(await box(page).inputValue(), 'begun on', `after Escape in ${how}`);
  }
  await page.waitForTimeout(400);
  const was = await side();
  await find(page, 'Control+Shift+P', 'sidebar', 'Toggle sidebar');
  await page.keyboard.press('Enter');
  await until(async () => (await side()) !== was, 5000, 'done');
  await until(mine, 2000, 'the keyboard back in the message');
  await page.keyboard.type(' and on');
  assert.equal(await box(page).inputValue(), 'begun on and on');
  await ctx.close();
});

test('an ended session resumed from Search or jump: Enter meanwhile sends nothing, and when it fails the keyboard is back', { skip, timeout: 60_000 }, async () => {
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'Old lantern' } });
  assert.equal(made.status, 201, made.body);
  const { uid } = made.json();
  const state = async () => (await http(ah, 'GET', '/api/state')).json();
  await until(async () => (await state()).windows.some((w: { uid: string; harnessId?: string }) => w.uid === uid && w.harnessId), 20_000, 'it runs');
  await http(ah, 'POST', `/api/sessions/${uid}/terminate`, { body: {} });
  await until(async () => (await state()).history.some((h: { title: string }) => h.title === 'Old lantern') && !(await state()).windows.some((w: { uid: string }) => w.uid === uid), 20_000, 'it ended');
  const { ctx, page } = await open();
  let asked = 0;
  await page.route(/\/api\/sessions\/[^/]+\/(resume|restore)$/, async (r) => {
    asked++;
    await new Promise((done) => setTimeout(done, 600));
    await r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"no room","code":"internal"}' });
  });
  await begin(page, 0, 'half a message');
  await find(page, 'Control+Shift+K', 'Old lantern');
  await page.keyboard.press('Enter');
  await until(() => asked === 1, 5000, 'asked to resume it');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  assert.equal(await draft(0), 'half a message');
  await until(() => box(page).evaluate((el) => el === document.activeElement), 5000, 'the keyboard back in the message');
  await page.keyboard.press('End');
  await page.keyboard.type(' and on');
  assert.equal(await box(page).inputValue(), 'half a message and on');
  await ctx.close();
});
