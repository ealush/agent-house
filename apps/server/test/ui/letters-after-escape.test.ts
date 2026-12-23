// What you type right after Escape goes where you were, not into the dialog that's still on its way
// out (web/letGo.ts): every letter, on a computer and at a phone's size. The dialog's motion goes on
// meanwhile, and another Escape in that time is nobody's.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContextOptions } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { chrome } from './reviewHost.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-escape-'));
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
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'Escape test' } });
  assert.equal(made.status, 201, made.body);
  uid = made.json().uid;
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: { uid: string; harnessId?: string; status: string }) => w.uid === uid && w.harnessId && ['idle', 'attention'].includes(w.status)), 20_000, 'the stand-in agent');
  browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

for (const [name, options] of [
  ['desktop', { viewport: { width: 1280, height: 850 } }],
  ['phone', { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true }],
] as [string, BrowserContextOptions][]) {
  test(`${name}: letters typed right after Escape are all in the message, and the dialog leaves as it did`, { skip, timeout: 60_000 }, async () => {
    await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '' } });
    const ctx = await browser.newContext(options);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${ah.port}/#${uid}`);
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.click();
    const dialog = page.locator('dialog.switcher[open]');
    await page.keyboard.press('Control+Shift+P');
    await dialog.waitFor();
    await page.waitForTimeout(600); // all the way in
    // Its list scrolled, so a dialog hidden for a moment would show: the list jumps to its top.
    const before = await page.evaluate(() => {
      const d = document.querySelector<HTMLDialogElement>('dialog.switcher[open]')!;
const list = d.querySelector('ul')!;
      list.style.cssText = 'max-height: 80px; overflow-y: auto';
      list.scrollTop = 30;
      const w = window as unknown as { seen: { top: number; left: number; width: number; scroll: number; open: boolean }[]; escapes: number };
      w.seen = [];
      w.escapes = 0;
      const box = () => ({ top: d.getBoundingClientRect().top, left: d.getBoundingClientRect().left, width: d.getBoundingClientRect().width, scroll: list.scrollTop, open: d.open });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !w.escapes++) {
          const each = () => {
            if (!d.isConnected) return;
            w.seen.push(box());
            requestAnimationFrame(each);
          };
          requestAnimationFrame(each);
        }
      });
      return box();
    });
    assert.equal(before.scroll, 30, 'a list that scrolls');
    await page.keyboard.press('Escape');
    await page.keyboard.type('abc');
    await page.keyboard.press('Escape');
    await page.keyboard.type('defghijkl', { delay: 40 });
    assert.equal(await box.inputValue(), 'abcdefghijkl');
    await dialog.waitFor({ state: 'detached' });
    const { seen, escapes } = await page.evaluate(() => {
      const w = window as unknown as { seen: { top: number; left: number; width: number; scroll: number; open: boolean }[]; escapes: number };
      return { seen: w.seen, escapes: w.escapes };
    });
    assert.equal(escapes, 1, 'the second Escape is nobody’s');
    assert.ok(seen.length > 3, `seen leaving: ${seen.length} frames`);
    assert.ok(seen.every((s) => s.open && s.scroll === 30), 'drawn all along, its list where it was');
    // It starts from where it stood (a desktop's shrinks by 3 %, a phone's slides), and never moves sideways.
    assert.ok(Math.abs(seen[0].top - before.top) < 30, `no jump: from ${before.top} to ${seen[0].top}`);
    assert.ok(seen.every((s) => Math.abs(s.left + s.width / 2 - (before.left + before.width / 2)) < 1), 'on its own middle');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('a dialog its owner keeps is modal again, under the question asked first', { skip, timeout: 30_000 }, async () => {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><input id="page"><dialog id="kept"><input id="field" value="mine"></dialog><dialog id="question"><button>Discard</button></dialog>');
  const code = stripTypeScriptTypes(readFileSync(join(root, 'web/letGo.ts'), 'utf8')).replaceAll('export ', '');
  await page.addScriptTag({ content: `${code}; window.letGo = letGo;` });
  const at = () => page.evaluate(() => ({ focus: document.activeElement?.id || document.activeElement?.tagName, modal: [...document.querySelectorAll('dialog:modal')].map((d) => d.id), open: document.querySelector<HTMLDialogElement>('#kept')!.open }));
  await page.evaluate(() => {
    const w = window as unknown as { letGo: (el: HTMLElement, opener: Element | null) => { back: () => void }; held: { back: () => void } };
    const kept = document.querySelector<HTMLDialogElement>('#kept')!;
    const opener = document.querySelector<HTMLElement>('#page')!;
    opener.focus();
    kept.showModal();
    document.querySelector<HTMLElement>('#field')!.focus();
    w.held = w.letGo(kept, opener)!;
  });
  assert.deepEqual(await at(), { focus: 'page', modal: [], open: true });
  await page.evaluate(() => {
    document.querySelector<HTMLDialogElement>('#question')!.showModal();
    (window as unknown as { held: { back: () => void } }).held.back();
  });
  assert.deepEqual((await at()).modal, ['question'], 'the question stays on top');
  await page.evaluate(() => document.querySelector<HTMLDialogElement>('#question')!.close());
  await until(async () => (await at()).modal[0] === 'kept', 3000, 'modal again');
  assert.deepEqual(await at(), { focus: 'field', modal: ['kept'], open: true });
  await page.close();
});
