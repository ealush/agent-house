// What you type right behind going to another session is in that session's message, every letter once,
// and none of it in the one you left (web/pageChange.ts, Session.tsx claimKeyboard): by a click on its
// row, and by Alt+Down. The list keeps its own keys. The change of page is held for some rounds, as a
// busy machine holds it. Real page → disposable host, a stand-in agent. No production state.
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
let ah: Ah;
let browser: Browser;
let scratch: string;
const uids: string[] = [];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-switch-'));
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
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.filter((w: { harnessId?: string; status: string }) => w.harnessId && ['idle', 'attention'].includes(w.status)).length === NAMES.length, 30_000, 'the stand-in agents');
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const box = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const row = (page: Page, i: number) => page.locator('a.side-session', { hasText: NAMES[i] });
/** Search or jump, or the command palette, with the row for `name` the one Enter takes. */
async function find(page: Page, keys: string, words: string, name = words) {
  await page.keyboard.press(keys);
  const dialog = page.locator('dialog.switcher[open]:not([data-leaving])');
  await dialog.locator('input').fill(words);
  const row = dialog.locator('[aria-selected="true"]', { hasText: name });
  await row.waitFor();
  return row;
}
const draft = async (i: number) => (await http(ah, 'GET', `/api/sessions/${uids[i]}/draft`)).json().draft?.text ?? '';
const shown = (page: Page) => page.evaluate(() => location.hash.slice(1));

async function open(options: { calm?: boolean; mac?: boolean } = {}) {
  for (const uid of uids) await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '' } });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, reducedMotion: options.calm ? 'reduce' : 'no-preference' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'gui');
    const w = window as unknown as { hold: number; till: string };
    w.hold = 0;
    w.till = '';
    let came = () => {};
    window.addEventListener('keydown', (e) => e.key === w.till && ((w.till = ''), came()), true);
    /** For `hold` ms; first for the key `till`, if it hasn't come yet, however slow the machine is to send it. Never in the middle of that key. */
    const held = async () => {
      if (w.till) await new Promise<void>((r) => (came = r));
      await new Promise((r) => setTimeout(r, w.hold));
    };
    const start = document.startViewTransition?.bind(document);
    if (start) document.startViewTransition = ((cb: () => void) => start(w.hold || w.till ? () => held().then(cb) : cb)) as typeof document.startViewTransition;
  });
  if (options.mac) await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  await page.goto(`http://localhost:${ah.port}/#${uids[0]}`);
  await box(page).waitFor();
  await row(page, 1).waitFor();
  await page.waitForTimeout(1800); // past the first session's own claim on the keyboard
  return { ctx, page };
}

for (const calm of [false, true]) {
  test(`letters right behind a click on another session are all in its message${calm ? ', with Reduce Motion' : ''}`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open({ calm });
    const wrong: string[] = [];
    let at = 0;
    for (const hold of [0, 150]) {
      await page.evaluate((ms) => void ((window as unknown as { hold: number }).hold = ms), hold);
      for (const delay of [0, 15, 60]) {
        const from = at;
        at = (at + 1) % 2;
        await box(page).click();
        await row(page, at).click();
        await page.keyboard.type('hello', { delay });
        await until(async () => (await shown(page)) === uids[at], 5000, 'the session clicked');
        await page.waitForTimeout(400);
        const there = await box(page).inputValue();
        await box(page).fill('');
        await page.waitForTimeout(900); // its save
        const left = await draft(from);
        if (there !== 'hello' || left) wrong.push(`held ${hold}, ${delay} ms apart: "${there}" there, "${left}" left behind`);
        if (left) await http(ah, 'PUT', `/api/sessions/${uids[from]}/draft`, { body: { text: '' } });
      }
    }
    assert.deepEqual(wrong, []);
    await ctx.close();
  });
}

test('letters right behind Alt+Down are all in the next session, none in the one left', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  const order = await page.locator('a.side-session:not(.shellish)').allInnerTexts();
  const index = (i: number) => NAMES.findIndex((n) => order[i].includes(n));
  await row(page, index(0)).click();
  await page.waitForTimeout(1800);
  const wrong: string[] = [];
  for (const [step, hold] of [[1, 0], [2, 150]]) {
    await page.evaluate((ms) => void ((window as unknown as { hold: number }).hold = ms), hold);
    await box(page).click();
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.type('hello', { delay: 15 });
    await until(async () => (await shown(page)) === uids[index(step)], 5000, 'the next session');
    await page.waitForTimeout(900);
    const there = await box(page).inputValue();
    const left = await draft(index(step - 1));
    if (there !== 'hello' || left) wrong.push(`held ${hold}: "${there}" there, "${left}" left behind`);
    await box(page).fill('');
    await page.waitForTimeout(1500);
  }
  await ctx.close();
  assert.deepEqual(wrong, []);
});

test('a message that begins with a capital is all there: Shift by itself is nothing done yet', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  const wrong: string[] = [];
  let at = 0;
  for (const hold of [0, 150]) {
    await page.evaluate((ms) => void ((window as unknown as { hold: number }).hold = ms), hold);
    for (const delay of [0, 40]) {
      at = (at + 1) % 2;
      await box(page).click();
      await row(page, at).click();
      await page.keyboard.down('Shift');
      await page.waitForTimeout(delay);
      await page.keyboard.press('H');
      await page.keyboard.up('Shift');
      await page.keyboard.type('ello', { delay });
      await until(async () => (await shown(page)) === uids[at], 5000, 'the session clicked');
      await page.waitForTimeout(400);
      const there = await box(page).inputValue();
      if (there !== 'Hello') wrong.push(`held ${hold}, ${delay} ms apart: "${there}"`);
      await box(page).fill('');
      await page.waitForTimeout(900);
    }
  }
  await ctx.close();
  assert.deepEqual(wrong, []);
});

test('with a draft in the box you go to, letters (a space first) go on after it, or where you were in it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  const wrong: string[] = [];
  const go = async (i: number) => { await row(page, i).click(); await until(async () => (await shown(page)) === uids[i], 5000, 'the session clicked'); };
  const see = async (what: string, wanted: string) => {
    await page.waitForTimeout(400);
    const there = await box(page).inputValue();
    if (there !== wanted) wrong.push(`${what}: "${there}", not "${wanted}"`);
  };
  // A draft from another device, in the box here as you left it, never touched here.
  await http(ah, 'PUT', `/api/sessions/${uids[1]}/draft`, { body: { text: 'Check the tides', client: 'another-device', device: 'iPhone' } });
  await go(1);
  await until(async () => (await box(page).inputValue()) === 'Check the tides', 8000, "the other device's draft");
  await go(0);
  await box(page).click();
  await row(page, 1).click();
  await page.keyboard.type(' first', { delay: 15 });
  await see('right behind a click', 'Check the tides first');
  await go(0);
  await page.waitForTimeout(1800);
  await go(1);
  await page.waitForTimeout(1800);
  await page.keyboard.type(' now', { delay: 15 });
  await see('after a pause', 'Check the tides first now');
  // You were at its start.
  await page.keyboard.press('Home');
  await go(0);
  await page.waitForTimeout(600);
  await row(page, 1).click();
  await page.keyboard.type('Today: ', { delay: 15 });
  await see('where you were', 'Today: Check the tides first now');
  await ctx.close();
  assert.deepEqual(wrong, []);
});

test('a paste right behind a click is in that message, and a copy or Escape there takes no later letter', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('pasted words'));
  const wrong: string[] = [];
  let at = 0;
  for (const hold of [0, 150])
    for (const [key, then, wanted] of [['Control+v', '', 'pasted words'], ['Control+c', 'hello', 'hello'], ['Escape', 'hello', 'hello']]) {
      if (key === 'Escape' && !hold) continue; // once the page is in place, Escape is the page's own
      await page.evaluate((ms) => void ((window as unknown as { hold: number }).hold = ms), hold);
      const from = at;
      at = (at + 1) % 2;
      await box(page).click();
      await row(page, at).click();
      await page.keyboard.press(key);
      await page.waitForTimeout(1000);
      await page.keyboard.type(then, { delay: 15 });
      await page.waitForTimeout(300);
      const there = await box(page).inputValue();
      await box(page).fill('');
      await page.waitForTimeout(900);
      const left = await draft(from);
      if (there !== wanted || left) wrong.push(`held ${hold}, ${key}: "${there}" there, "${left}" left behind`);
    }
  await ctx.close();
  assert.deepEqual(wrong, []);
});

test('on a phone with a keyboard, letters right behind a tap are in that message, and a tap alone brings no keyboard', { skip, timeout: 60_000 }, async () => {
  for (const uid of uids) await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '' } });
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const wrong: string[] = [];
  const tapped = (i: number) => page.locator('.mission-inbox a.row', { hasText: NAMES[i] });
  const list = async () => {
    await page.goto('about:blank'); // a finger's page again: the keyboard before made it a pointer's
    await page.goto(`http://localhost:${ah.port}/`);
    await tapped(1).waitFor();
    await page.waitForTimeout(500);
  };
  for (const wait of [0, 60, 200, 500]) {
    await list();
    await tapped(1).tap();
    await page.waitForTimeout(wait);
    await page.keyboard.type('hello', { delay: 15 });
    await page.waitForTimeout(400);
    const there = await box(page).inputValue();
    if (there !== 'hello') wrong.push(`${wait} ms after the tap: "${there}"`);
    await box(page).fill('');
    await page.waitForTimeout(900);
  }
  await list();
  await tapped(1).tap();
  await box(page).waitFor();
  await page.waitForTimeout(1700);
  if (await box(page).evaluate((el) => el === document.activeElement)) wrong.push('a tap alone put the keyboard in the box');
  await ctx.close();
  assert.deepEqual(wrong, []);
});

test('a picture pasted right behind a click is attached there, not in the session left', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = c.height = 8;
    c.getContext('2d')!.fillRect(0, 0, 8, 8);
    const png = await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!), 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  });
  const wrong: string[] = [];
  for (const [at, hold] of [[1, 0], [2, 150]]) {
    await page.evaluate((ms) => void ((window as unknown as { hold: number }).hold = ms), hold);
    await box(page).click();
    const had = await draft(at - 1);
    await row(page, at).click();
    await page.keyboard.press('Control+v');
    await page.waitForTimeout(2500);
    const there = await box(page).inputValue();
    const left = await draft(at - 1);
    if (!/^@\S+ $/.test(there) || left !== had) wrong.push(`held ${hold}: "${there}" there, "${left}" in the one left, "${had}" before`);
  }
  await ctx.close();
  assert.deepEqual(wrong, []);
});

test("another device's draft and what you type before it's read: neither is lost, and nothing is saved over it unread", { skip, timeout: 90_000 }, async () => {
  const { ctx: first, page: phone } = await open();
  const { ctx, page } = await open();
  const wrong: string[] = [];
  for (const [i, wait] of [[1, 0], [2, 600]]) {
    // Written in a box of its own, on the other device.
    await row(phone, i).click();
    await until(async () => (await shown(phone)) === uids[i], 5000, 'the session, on the other device');
    // The address changes before the page does: until then the box is still the last session's.
    await phone.waitForTimeout(600);
    assert.equal(await box(phone).inputValue(), '', "the session's own box");
    await box(phone).fill('Check the tides');
    await until(async () => (await draft(i)) === 'Check the tides', 8000, "the other device's draft on the host");
    let read = false;
    const unread: string[] = [];
    await page.route('**/api/sessions/*/draft', async (r) => {
      if (r.request().method() === 'GET') await new Promise((ok) => setTimeout(ok, 1500));
      else if (!read) unread.push(r.request().postDataJSON().text);
      await r.continue();
      if (r.request().method() === 'GET') read = true;
    });
    await row(page, i).click();
    await page.waitForTimeout(wait);
    await page.keyboard.type('hello', { delay: 40 });
    await page.waitForTimeout(5000);
    const there = await box(page).inputValue();
    const over = (await page.locator('.session-body').innerText()).includes('Check the tides');
    const host = await draft(i);
    if (!there.includes('hello') || unread.length || !(over || there.includes('Check the tides') || host.includes('Check the tides')))
      wrong.push(`typed ${wait} ms after the click: "${there}" in the box, "${host}" on the host, the draft ${over ? 'over the box' : 'nowhere on the page'}, saved before it was read: ${JSON.stringify(unread)}`);
    await page.unroute('**/api/sessions/*/draft');
  }
  await first.close();
  await ctx.close();
  assert.deepEqual(wrong, []);
});

test('a key held and then the keyboard put somewhere outside, as a screen reader does: it stays there', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  const wrong: string[] = [];
  let at = 0;
  for (const [key, how] of [['Shift', 'focus'], ['Control', 'focus'], ['Alt', 'focus'], ['Shift', 'click']] as const)
    for (const wait of [0, 300]) {
      at = (at + 1) % 2;
      await row(page, at).click();
      await until(async () => (await box(page).evaluate((el) => el === document.activeElement)) && (await shown(page)) === uids[at], 5000, 'the keyboard in the session');
      await page.waitForTimeout(wait);
      const outside = page.getByRole('button', { name: 'More', exact: true });
      // Who takes it, from here on.
      await page.evaluate(() => {
        const w = window as unknown as { took: string[] };
        w.took = [];
        document.addEventListener('focusin', (e) => w.took.push((e.target as Element).getAttribute('aria-label') ?? (e.target as Element).tagName));
      });
      await page.keyboard.down(key);
      if (how === 'click') await outside.click();
      else await outside.focus();
      await page.keyboard.up(key);
      await page.waitForTimeout(1800);
      const took = await page.evaluate(() => (window as unknown as { took: string[] }).took);
      const stays = how === 'click' ? !(await box(page).evaluate((el) => el === document.activeElement)) : await outside.evaluate((el) => el === document.activeElement);
      if (how === 'click') await page.keyboard.press('Escape');
      if (!stays) wrong.push(`${key}, ${how}, after ${wait} ms: ${took.join(' > ')}`);
    }
  await ctx.close();
  assert.deepEqual(wrong, []);
});

test('on a Mac, a message may begin with an Option letter (é, @); Option with a digit is still ah\'s shortcut, and Alt on another machine', { skip, timeout: 60_000 }, async () => {
  const wrong: string[] = [];
  for (const mac of [true, false]) {
    const { ctx, page } = await open({ mac });
    const cdp = await ctx.newCDPSession(page);
    const key = (type: string, k: string, code: string, vk: number, more = {}) => cdp.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, ...more } as never);
    const option = async (then: () => Promise<unknown>) => {
      await key('rawKeyDown', 'Alt', 'AltLeft', 18, { modifiers: 1 });
      await then();
      await key('keyUp', 'Alt', 'AltLeft', 18);
    };
    const cases: Array<[string, () => Promise<unknown>, string]> = [
      ['Option+L', () => option(() => key('keyDown', '@', 'KeyL', 76, { modifiers: 1, text: '@', unmodifiedText: 'l' })), '@hello'],
      ['Option+E, e', async () => {
        await option(async () => {
          await key('rawKeyDown', 'Dead', 'KeyE', 69, { modifiers: 1 });
          await cdp.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
        });
        await cdp.send('Input.insertText', { text: 'é' });
      }, 'éhello'],
    ];
    if (mac) {
      let at = 0;
      for (const [name, first, wanted] of cases) {
        const from = at;
        at = (at + 1) % 2;
        await row(page, at).click();
        await first();
        await page.keyboard.type('hello', { delay: 15 });
        await page.waitForTimeout(400);
        const there = await box(page).inputValue();
        await box(page).fill('');
        await page.waitForTimeout(900);
        if (there !== wanted || (await draft(from))) wrong.push(`${name}: "${there}" there, "${await draft(from)}" left behind`);
      }
    }
    // Its own shortcut (Option+2, a workspace), and any Alt elsewhere: nothing is written.
    const [k, code, vk] = mac ? ['™', 'Digit2', 50] : ['l', 'KeyL', 76];
    await row(page, 1).click();
    await option(() => key('rawKeyDown', k as string, code as string, vk as number, { modifiers: 1 }));
    await page.waitForTimeout(600);
    for (const i of [0, 1]) if (await draft(i)) wrong.push(`${mac ? 'Option+2' : 'Alt+L'} wrote "${await draft(i)}"`);
    await ctx.close();
  }
  assert.deepEqual(wrong, []);
});

// Enter opens it: that is no staying in the list, whatever page is still coming in. Its letters are for the session it opens.
for (const how of ['its row in the sidebar', 'another page still coming in', 'an arrow right behind a click', 'Search or jump', 'the command palette'])
  test(`Enter opens a session, by ${how}: the keyboard is in its message, and so is what's typed`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open();
    const wrong: string[] = [];
    for (const hold of [0, 400]) {
      await box(page).click();
      const at = uids.indexOf(await shown(page));
      const rows = page.locator('a.side-session:not(.shellish)');
      const order = (await rows.allInnerTexts()).map((t) => NAMES.findIndex((n) => t.includes(n)));
      await page.evaluate((ms) => void ((window as unknown as { hold: number }).hold = ms), hold);
      let to = (at + 1) % 3;
      if (how === 'Search or jump' || how === 'the command palette') {
        await find(page, how === 'Search or jump' ? 'Control+Shift+K' : 'Control+Shift+P', NAMES[to]);
        await page.keyboard.press('Enter');
      } else if (how === 'an arrow right behind a click') {
        // The first two rows that aren't the open one's, so that the arrow goes from the one to the other.
        const i = order.findIndex((n, j) => n !== at && j + 1 < order.length && order[j + 1] !== at);
        const from = i < 0 ? order.findIndex((n, j) => j + 1 < order.length && order[j + 1] !== at) : i;
        to = order[from + 1];
        // Once the row's page is there the keyboard is in its message, and an arrow is no longer right behind the click.
        await page.evaluate(() => void ((window as unknown as { till: string }).till = 'ArrowDown'));
        await rows.nth(from).click();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
      } else {
        if (how === 'another page still coming in') await page.keyboard.press('Control+Shift+1');
        await row(page, to).focus();
        await page.keyboard.press('Enter');
      }
      await page.keyboard.type('hello', { delay: 30 });
      await until(async () => (await shown(page)) === uids[to], 5000, 'the session opened');
      await page.waitForTimeout(1200);
      const there = await box(page).inputValue();
      const on = await page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className}`);
      const behind = await draft(at);
      if (there !== 'hello' || behind || !on.startsWith('TEXTAREA')) wrong.push(`held ${hold}: "${there}", "${behind}" left behind, the keyboard on ${on}`);
      await box(page).fill('');
      await page.waitForTimeout(900); // its save
      if (behind) await http(ah, 'PUT', `/api/sessions/${uids[at]}/draft`, { body: { text: '' } });
    }
    await ctx.close();
    assert.deepEqual(wrong, []);
  });

// The palette goes before what was chosen in it is done: until then the keyboard is nobody's, and a letter does it at once.
for (const [what, ways] of [['a session, chosen with Enter', ['Enter']], ['a session, clicked', ['click']]] as const)
  test(`the command palette, ${what}: letters at any speed are all there, none in the session left`, { skip, timeout: 90_000 }, async () => {
    const { ctx, page } = await open();
    const wrong: string[] = [];
    // Another word each time: one left from the time before is told apart.
    const said = ['amber', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'heron'];
    for (const wait of [0, 50, 95, 130])
      for (const delay of [0, 40]) {
        const at = uids.indexOf(await shown(page));
        const to = (at + 1) % 3;
        await box(page).click();
        const row = await find(page, 'Control+Shift+P', NAMES[to]);
        if (ways[0] === 'Enter') await page.keyboard.press('Enter');
        else await row.click();
        await page.waitForTimeout(wait);
        const word = said.shift()!;
        await page.keyboard.type(word, { delay });
        await until(async () => (await shown(page)) === uids[to], 5000, 'the session opened');
        await page.waitForTimeout(900);
        const [there, behind] = [await box(page).inputValue(), await draft(at)];
        if (there !== word || behind) wrong.push(`${word}, ${wait} ms after, ${delay} ms apart: "${there}" there, "${behind}" left behind`);
        await box(page).fill('');
        await until(async () => !(await draft(to)), 5000, 'cleared on the host');
        if (behind) await http(ah, 'PUT', `/api/sessions/${uids[at]}/draft`, { body: { text: '' } });
      }
    await ctx.close();
    assert.deepEqual(wrong, []);
  });

for (const [how, keys] of [['the command palette', 'Control+Shift+P'], ['Search or jump', 'Control+Shift+K']] as const)
  test(`${how}: Enter pressed again right behind the one that goes sends nothing in the session left`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open();
    const wrong: string[] = [];
    let n = 0;
    for (const hold of [0, 300])
      for (const wait of [0, 40, 110]) {
        await page.evaluate((ms) => void ((window as unknown as { hold: number }).hold = ms), hold);
        const at = uids.indexOf(await shown(page));
        const words = `half a message ${++n}`;
        await box(page).click();
        await box(page).fill(words);
        await page.waitForTimeout(900); // its save
        await find(page, keys, NAMES[(at + 1) % 3]);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(wait);
        await page.keyboard.press('Enter');
        await until(async () => (await shown(page)) === uids[(at + 1) % 3], 5000, 'the session opened');
        await page.waitForTimeout(700);
        const kept = await draft(at);
        if (kept !== words) wrong.push(`held ${hold}, ${wait} ms after: "${kept}" left of it`);
      }
    await ctx.close();
    assert.deepEqual(wrong, []);
  });

test('the command palette, a command that goes nowhere: letters right behind it are in the message you were writing', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  const side = () => page.locator('.sidebar .side-session').first().isVisible();
  for (const text of ['begun', 'begun and']) {
    await box(page).click();
    await box(page).fill(text);
    const was = await side();
    await find(page, 'Control+Shift+P', 'sidebar', 'Toggle sidebar');
    await page.keyboard.press('Enter');
    await page.keyboard.type(' on', { delay: 30 });
    await until(async () => (await side()) !== was, 5000, 'done');
    await page.waitForTimeout(400);
    assert.equal(await box(page).inputValue(), `${text} on`);
  }
  await ctx.close();
});

test('the command palette, New session: letters right behind it are never in the session you were in', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  const at = uids.indexOf(await shown(page));
  await box(page).click();
  await find(page, 'Control+Shift+P', 'new session', 'New session');
  await page.keyboard.press('Enter');
  await page.keyboard.type('hello', { delay: 30 });
  await page.waitForTimeout(1200);
  assert.equal(await draft(at), '');
  // On the agent chosen, where the arrows pick another.
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.ns-screen')), true, 'New session has the keyboard');
  await ctx.close();
});

test('the list keeps its own keys: arrows and Enter right behind a click', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => void Object.assign(window, { hold: 150, till: 'ArrowDown' }));
  const order = await page.locator('a.side-session:not(.shellish)').allInnerTexts();
  const nth = (i: number) => page.locator('a.side-session:not(.shellish)').nth(i);
  // Another one than the one open.
  const [a, b] = order[0].includes(NAMES[0]) ? [1, 2] : [0, 1];
  await nth(a).click();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(600);
  assert.equal(await nth(b).evaluate((el) => el === document.activeElement), true, 'the arrow went to the next row, and the keyboard stays there');
  await page.keyboard.press('Enter');
  const next = uids[NAMES.findIndex((n) => order[b].includes(n))];
  await until(async () => (await shown(page)) === next, 5000, 'Enter opens it');
  await until(() => box(page).evaluate((el) => el === document.activeElement), 5000, 'and its box has the keyboard');
  assert.equal(await box(page).inputValue(), '');
  await ctx.close();
});
