// On a German Mac [ ] | { } are Option with 5 to 9, on a French one { and [ are Option with 5: they write where
// you type, and don't go to another workspace. Simulated: the key and code such a keyboard sends, and a page told
// it's on a Mac; no such keyboard was used. Real page → disposable host → Chromium.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { chrome } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let page: Page;
let agent: string;
let shell: string;
/** What the terminal sent its program. */
const typed: string[] = [];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-option-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  agent = (await launch(ah, 'claude', ah.project, 'Orbit notes')).uid;
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: ah.project, label: 'Orbit shell' } });
  assert.equal(made.status, 201, made.body);
  shell = made.json().uid;
  browser = await chromium.launch({ executablePath: chrome });
  page = await (await browser.newContext({ viewport: { width: 1280, height: 850 } })).newPage();
  page.on('websocket', (ws) => ws.on('framesent', ({ payload }) => {
    const sent = typeof payload === 'string' && payload.startsWith('{') ? JSON.parse(payload) : null;
    if (sent?.t === 'i') typed.push(sent.d);
  }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
    localStorage.setItem('ah.view', 'gui');
  });
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** Option with these digits. */
const option = (...keys: [string, number, boolean?][]) => optionKeys(...keys.map(([k, digit, shift]) => [k, `Digit${digit}`, 48 + digit, shift] as [string, string, number, boolean?]));
/** Option with these keys, as the keyboard sends them: the character, where its key is, its number, and Shift. */
async function optionKeys(...keys: [string, string, number, boolean?][]) {
  const cdp = await page.context().newCDPSession(page);
  const key = (type: string, k: string, code: string, vk: number, more = {}) => cdp.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, ...more } as never);
  await key('rawKeyDown', 'Alt', 'AltLeft', 18, { modifiers: 1 });
  for (const [k, code, vk, shift] of keys) {
    const at = [k, code, vk] as const;
    const modifiers = shift ? 9 : 1;
    await key(k === 'Dead' ? 'rawKeyDown' : 'keyDown', ...at, { modifiers, ...(k === 'Dead' ? {} : { text: k }) });
    await key('keyUp', ...at, { modifiers });
  }
  await key('keyUp', 'Alt', 'AltLeft', 18);
  await cdp.detach();
}
const GERMAN: [string, number][] = [['[', 5], [']', 6], ['|', 7], ['{', 8], ['}', 9]];
const FRENCH: [string, number, boolean?][] = [['{', 5], ['[', 5, true]];

test('they write in the message box, and ™ is still the shortcut it was', { skip, timeout: 60_000 }, async () => {
  await page.goto(`http://localhost:${ah.port}/#${agent}`);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.click();
  await option(...GERMAN, ...FRENCH);
  await page.waitForTimeout(300);
  assert.equal(await box.inputValue(), '[]|{}{[');
  await option(['™', 2]);
  await until(async () => !(await box.isVisible()), 5000, 'the other workspace');
});

test('they write in the Inbox’s search', { skip, timeout: 60_000 }, async () => {
  await page.goto(`http://localhost:${ah.port}/`);
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  await page.keyboard.press('/');
  const search = page.getByLabel('Search sessions and conversations');
  await search.click();
  await option(...GERMAN, ...FRENCH);
  await page.waitForTimeout(300);
  assert.equal(await search.inputValue(), '[]|{}{[');
});

test('they write in a terminal, once each and without Escape in front', { skip, timeout: 60_000 }, async () => {
  await page.goto(`http://localhost:${ah.port}/#${shell}`);
  await page.locator('.xterm').first().click();
  await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
  await page.waitForTimeout(500);
  typed.length = 0;
  await option(...GERMAN, ...FRENCH);
  await until(async () => typed.join('').length >= 7, 5000, 'what was typed');
  await page.waitForTimeout(200);
  assert.equal(typed.join(''), '[]|{}{[');
});

test('in a terminal @ and | write wherever a layout has them; the rest of Option is Meta, and Escape before a key always is', { skip, timeout: 60_000 }, async () => {
  await page.goto(`http://localhost:${ah.port}/#${shell}`);
  await page.locator('.xterm').first().click();
  await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
  await page.waitForTimeout(500);
  const gives = async (what: () => Promise<unknown>) => {
    typed.length = 0;
    await what();
    await page.waitForTimeout(250);
    return typed.join('');
  };
  assert.equal(await gives(() => optionKeys(['@', 'KeyL', 76])), '@', 'German Option+L');
  assert.equal(await gives(() => optionKeys(['|', 'KeyL', 76, true])), '|', 'French Option+Shift+L');
  assert.equal(await gives(async () => { await page.keyboard.press('Escape'); await page.keyboard.press('l'); }), '\x1bl', 'what Option+L was there');
  assert.equal(await gives(() => optionKeys(['∫', 'KeyB', 66])), '\x1bb', 'a word back');
  assert.equal(await gives(() => optionKeys(['-', 'Minus', 189])), '\x1b-', 'Hebrew');
  assert.equal(await gives(() => optionKeys(['Dead', 'KeyN', 78])), '\x1bn', 'half of ñ or ~');
});
