// A part of the page that loads late and can't (web/main.tsx, `vite:preloadError`): the page loads
// again for the new build, but never over something you said or wrote that only the page has.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { state, tool } from '../hosts-bed.ts';
import { chrome, desktop, phone, voiceHost, type VoiceHost } from './voiceHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: VoiceHost;
let uid: string;
before(async () => {
  if (skip) return;
  host = await voiceHost({ speech: [{ talk: 0, pause: 1 }, { talk: 2.5, pause: 30 }] });
  uid = await host.session();
});
after(async () => {
  if (host) await host.stop();
});

const box = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });

/** The session on screen, its box empty; `part` answers 404, as one a deploy took away. */
async function openWithout(part: string, init?: (page: Page) => Promise<void>) {
  await http(host.ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '', device: 'test', client: 'test' } });
  const { ctx, page, errors } = await host.open(desktop, uid, 'light');
  if (init) {
    await init(page);
    await page.reload();
  }
  let asked = 0;
  await ctx.route(`**/assets/${part}-*.js`, (route) => (asked++, route.fulfill({ status: 404, body: 'Not found' })));
  await box(page).waitFor({ timeout: 20_000 });
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(500);
  return { ctx, page, errors, asked: () => asked };
}

/** The browser's own recognizer: half a phrase heard, then all of it settled. */
const hears = (page: Page) =>
  page.addInitScript(() => {
    class FakeRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        const result = (transcript: string, isFinal: boolean) => ({ resultIndex: 0, results: [Object.assign([{ transcript }], { isFinal })] });
        setTimeout(() => this.onresult?.(result('hello wor', false)), 300);
        setTimeout(() => this.onresult?.(result('hello world', true)), 2500);
      }
      stop() {
        setTimeout(() => this.onend?.(), 50);
      }
      abort() {
        this.stop();
      }
    }
    Object.assign(window, { webkitSpeechRecognition: FakeRecognition, SpeechRecognition: FakeRecognition });
  });

test('dictating into the box, heard by the browser: a part that can’t load takes no word away', { skip, timeout: 90_000 }, async () => {
  await host.use({ speech: null });
  const { ctx, page, asked } = await openWithout('voiceWaves', hears);
  await box(page).fill('Say now');
  await box(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3));
  await page.getByRole('button', { name: 'Dictate' }).click();
  await until(async () => (await box(page).inputValue().catch(() => '')) === 'Say hello world now', 12_000, 'the words said, in the box');
  assert.ok(asked() > 0, 'the part was asked for');
  await page.getByRole('button', { name: 'Stop dictation' }).first().click();
  assert.equal(await box(page).inputValue(), 'Say hello world now');
  await ctx.close();
});

test('dictating into the box, heard by the host: a part that can’t load takes no word away', { skip, timeout: 90_000 }, async () => {
  await host.use({ speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' }, style: 'clean' });
  const { ctx, page, asked } = await openWithout('voiceWaves');
  await box(page).fill('Note:');
  const before = host.provider.recorded();
  await page.getByRole('button', { name: 'Dictate' }).click();
  await until(() => asked() > 0, 5000, 'the part was asked for');
  await page.waitForTimeout(5000);
  await page.getByRole('button', { name: 'Stop dictation' }).first().click({ timeout: 5000 });
  await until(() => host.provider.recorded() > before, 15_000, 'the host heard it');
  await until(async () => /^Note: .*what you said/i.test(await box(page).inputValue()), 10_000, 'the words said, in the box');
  await ctx.close();
});

/** Asks for a part that isn't fetched ahead: the new project's dialog. */
const openDialog = (page: Page) => page.getByRole('button', { name: /^New (project|Space)/i }).first().click();

test('a message just typed: the host has it before the page loads again, and it’s back in its box', { skip, timeout: 90_000 }, async () => {
  await host.use({ speech: null });
  const { ctx, page, asked } = await openWithout('SpaceDialogs');
  let loads = 0;
  page.on('load', () => loads++);
  await box(page).pressSequentially('Rename the ledger', { delay: 5 });
  await openDialog(page);
  await until(() => asked() > 0, 5000, 'the part was asked for');
  await until(() => loads === 1, 10_000, 'the page loaded again');
  await until(async () => (await box(page).inputValue().catch(() => '')) === 'Rename the ledger', 10_000, 'the message back in its box');
  await ctx.close();
});

test('an answer half written holds the reload, and the page says so; once it’s gone, one reload, never with the host away', { skip, timeout: 120_000 }, async () => {
  // The page this host serves is the one the other host was given.
  const bed = await startBed({}, { AH_DIST: host.dist });
  try {
    const w = await launch(bed, 'claude', bed.project, 'Storage layer');
    const { error, text } = await tool(bed, w.uid, 'ask_user', { question: 'What should the package be called?' });
    assert.equal(error, false, text);
    await until(async () => (await state(bed)).jobs.waiting.length === 1, 10_000, 'the question');
    const ctx = await host.browser.newContext(desktop);
    const page = await ctx.newPage();
    let asked = 0;
    let gone = true;
    await ctx.route('**/assets/SpaceDialogs-*.js', (route) => (gone ? (asked++, route.fulfill({ status: 404, body: 'Not found' })) : route.continue()));
    await page.goto(`http://localhost:${bed.port}/`, { waitUntil: 'networkidle' });
    let loads = 0;
    page.on('load', () => loads++);
    const field = page.getByRole('textbox', { name: /What should the package/ });
    await field.fill('ah-queue');
    await openDialog(page);
    await until(() => asked > 0, 5000, 'the part was asked for');
    const line = page.getByRole('status').filter({ hasText: 'ah was updated' });
    await line.getByText("What you've written may not be saved yet").waitFor({ timeout: 6000 });
    await line.getByRole('button', { name: 'Reload anyway' }).waitFor();
    assert.equal(await field.inputValue(), 'ah-queue');
    assert.equal(loads, 0, 'no reload over it');

    // The new build is there, but not the host: nothing to load the page from.
    gone = false;
    await ctx.setOffline(true);
    await field.fill('');
    await page.waitForTimeout(3000);
    assert.equal(loads, 0, 'no reload with the host away');
    await ctx.setOffline(false);
    await until(() => loads === 1, 15_000, 'the page loaded again');
    await field.waitFor({ timeout: 20_000 });
    await openDialog(page);
    await page.locator('dialog[open]').waitFor({ timeout: 10_000 });
    await page.waitForTimeout(1500);
    assert.equal(loads, 1, 'once');
    await ctx.close();
  } finally {
    await cleanup(bed);
  }
});

test('a split asked for before the panes’ code is here: what you go on writing stays in the session’s box, letter for letter, and so does the keyboard', { skip, timeout: 90_000 }, async () => {
  await host.use({ speech: null });
  for (const middle of [false, true]) {
    await http(host.ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '', device: 'test', client: 'test' } });
    const { ctx, page, errors } = await host.open(desktop, uid, 'light');
    let come!: () => void;
    const here = new Promise<void>((r) => (come = r));
    let asked = 0;
    await ctx.route('**/assets/Workspace-*.js', async (route) => (asked++, await here, route.continue()));
    await page.reload();
    await box(page).waitFor({ timeout: 20_000 });
    // The round before may have saved its last words after they were cleared above.
    await box(page).fill('x');
    await box(page).fill('');
    await page.waitForTimeout(600);
    await box(page).click();
    await page.keyboard.type('Rename the ledger ');
    // Also with the caret in the middle of what's written.
    if (middle) for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Control+Shift+\\');
    await page.keyboard.type('and its tests ', { delay: 20 });
    assert.ok(asked > 0, 'their code was asked for');
    // The panes come between two letters.
    const typed = page.keyboard.type('before the next release, all of them ', { delay: 25 });
    await page.waitForTimeout(150);
    come();
    await typed;
    const pick = page.locator('.ws-root > .pane .pane-picker-filter');
    await pick.waitFor();
    await page.waitForTimeout(1200);
    const added = 'and its tests before the next release, all of them ';
    assert.equal(await box(page).inputValue(), middle ? `Rename the ${added}ledger ` : `Rename the ledger ${added}`);
    assert.equal(await pick.inputValue(), '', 'none of it in the new pane');
    assert.equal(await box(page).evaluate((el) => el === document.activeElement), true, 'the keyboard where you write');
    await page.keyboard.type('now');
    assert.ok((await box(page).inputValue()).includes(`${added}now`), 'and the caret');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('tooltips whose code didn’t come the first time are there once it can: no reload, and not asked for at every step', { skip, timeout: 60_000 }, async () => {
  await host.use({ speech: null });
  const { ctx, page, errors } = await host.open(desktop, uid, 'light');
  let gone = true;
  let asked = 0;
  await ctx.route('**/assets/tooltip-*.js', (route) => (asked++, gone ? route.abort() : route.continue()));
  // The page that goes may still ask: only what the new one asks counts.
  page.once('framenavigated', () => (asked = 0));
  await page.reload();
  let loads = 0;
  page.on('load', () => loads++);
  await box(page).waitFor({ timeout: 20_000 });
  await until(() => asked >= 1, 10_000, 'their code was asked for');
  loads = 0;
  const step = async () => {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(60);
  };
  for (let i = 0; i < 12; i++) await step();
  assert.ok(asked <= 2, `asked ${asked} times in a dozen steps`);
  gone = false;
  const tip = page.locator('#ah-tooltip:popover-open');
  await until(async () => (await step(), await tip.count()) > 0, 20_000, 'a tooltip at a control reached by the keyboard');
  assert.equal(loads, 0, 'no reload for it');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('what the Inbox fetches before you ask for it, cut off as ah goes and is back: the page isn’t loaded again for any of it', { skip, timeout: 60_000 }, async () => {
  await host.use({ speech: null });
  const parts = ['MarkdownView', 'AhMenuView', 'SearchResults', 'SpacePortal', 'TerminalSurface', 'GuiSurface', 'CommandPalette', 'Switcher', 'Settings'];
  const loaded = await Promise.all(parts.map(async (part) => {
    const { ctx, page } = await host.open(desktop, '', 'light');
    let asked = 0;
    await ctx.route(`**/assets/${part}-*.js`, (route) => (asked++, route.abort('connectionfailed')));
    page.once('framenavigated', () => (asked = 0));
    await page.reload({ waitUntil: 'commit' });
    let loads = 0;
    page.on('framenavigated', () => loads++);
    await until(() => asked > 0, 20_000, `${part} was asked for`);
    await page.waitForTimeout(2500);
    await ctx.close();
    return loads ? part : '';
  }));
  assert.deepEqual(loaded.filter(Boolean), []);
});

test('New note before the notes’ code is here: the Notes page at once, and the note in it as it comes; gone elsewhere since, none is made', { skip, timeout: 90_000 }, async () => {
  await host.use({ speech: null });
  const made = async () => ((await http(host.ah, 'GET', '/api/notes?since=0')).json().notes as unknown[]).length;
  for (const elsewhere of [true, false]) {
    const { ctx, page, errors } = await host.open(desktop, uid, 'light');
    let come!: () => void;
    const here = new Promise<void>((r) => (come = r));
    let asked = 0;
    // A shortcut of your own for it: it has none, and the palette brings the notes with it.
    await page.evaluate(() => localStorage.setItem('ah.shortcuts.v1', JSON.stringify({ 'new-note': [{ key: 'u', ctrl: true, alt: true }] })));
    await ctx.route('**/assets/useNotes-*.js', async (route) => (asked++, await here, route.continue()));
    await page.reload();
    await box(page).waitFor({ timeout: 20_000 });
    const before = await made();
    await page.keyboard.press('Control+Alt+u');
    await until(() => /#notes$/.test(page.url()), 3000, 'the Notes page');
    assert.ok(asked > 0, 'their code was asked for');
    assert.equal(await page.locator('.note-text').count(), 0);
    if (elsewhere) {
      await page.goBack();
      await box(page).waitFor();
      come();
      await page.waitForTimeout(2500);
      assert.equal(await box(page).count(), 1, 'the session stays');
      assert.equal(await made(), before);
    } else {
      come();
      await page.locator('.note-text').waitFor({ timeout: 10_000 });
      await until(() => page.locator('.note-text').evaluate((el) => el === document.activeElement), 5000, 'the caret in it');
      await page.keyboard.type('Ask about the ledger');
      await until(async () => (await made()) === before + 1, 10_000, 'one note, on the host');
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

/** The page at `hash`, on which `part` comes once `come` is called. */
async function heldBack(options: typeof desktop, hash: string, part: string, keys: Record<string, unknown> = {}) {
  const { ctx, page, errors } = await host.open(options, hash, 'light');
  let come!: () => void;
  const here = new Promise<void>((r) => (come = r));
  let asked = 0;
  await page.evaluate((k) => localStorage.setItem('ah.shortcuts.v1', JSON.stringify(k)), keys);
  await ctx.route(`**/assets/${part}-*.js`, async (route) => (asked++, await here, route.continue()));
  await page.reload();
  const done = async () => {
    assert.deepEqual(errors, []);
    await ctx.close();
  };
  return { ctx, page, come, asked: () => asked, done };
}

test('Scrollback before its window is here: it opens as it comes', { skip, timeout: 60_000 }, async () => {
  const { page, come, asked, done } = await heldBack(desktop, uid, 'CaptureDialog', { scrollback: [{ key: 'u', ctrl: true, alt: true }] });
  await box(page).waitFor({ timeout: 20_000 });
  assert.equal(asked(), 0, 'not before it is wanted');
  await page.keyboard.press('Control+Alt+u');
  await until(() => asked() > 0, 5000, 'its code asked for');
  await page.waitForTimeout(500);
  assert.equal(await box(page).isVisible(), true, 'the session stays while it comes');
  assert.equal(await page.locator('dialog.capture').count(), 0);
  come();
  await page.locator('dialog.capture pre').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog.capture').waitFor({ state: 'detached' });
  await done();
});

/** Holds a finger on `row` till its menu would lift, and lets go. */
async function hold(ctx: BrowserContext, page: Page, row: Locator) {
  const b = (await row.boundingBox())!;
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 100, y: b.y + b.height / 2, id: 1 }] });
  await page.waitForTimeout(650);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

for (const [how, step] of [
  ['Escape', (page) => page.keyboard.press('Escape')],
  ['a tap on the ground', (page) => page.touchscreen.tap(195, 740)],
  ['going to Settings', (page) => page.evaluate(() => void (location.hash = '#settings'))],
] as Array<[string, (page: Page) => Promise<unknown>]>) test(`phone: a row held before its menu is here, then ${how}: it's called off, and opens by itself no more`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, come, asked, done } = await heldBack(phone, 'sessions', 'PressMenuView');
  const row = page.locator('.rows .row').first();
  await row.waitFor({ timeout: 20_000 });
  await hold(ctx, page, row);
  await page.waitForTimeout(300);
  await step(page);
  await page.waitForTimeout(300);
  const came = page.waitForResponse(/PressMenuView-.*\.js/);
  come();
  await came;
  await page.waitForTimeout(1000);
  assert.ok(asked() > 0, 'its code was asked for');
  assert.equal(await page.locator('.press-menu').count(), 0);
  // Held again, it's there.
  if (how !== 'going to Settings') {
    await hold(ctx, page, row);
    await page.locator('.press-menu').waitFor();
  }
  await done();
});

test('phone: two rows held before the menu is here: the last one\'s opens, alone', { skip, timeout: 90_000 }, async () => {
  execFileSync('git', ['init', '-q', join(host.ah.dir, 'files', 'In-atlas')]);
  await host.session('In atlas');
  const { ctx, page, come, done } = await heldBack(phone, 'sessions', 'PressMenuView');
  // By project, each has a list of its own, and so a menu of its own.
  await page.evaluate(() => localStorage.setItem('ah.inboxGroup', 'project'));
  await page.reload();
  const [first, last] = ['Dictation', 'In atlas'].map((name) => page.locator('.rows .row', { hasText: name }).first());
  await last.waitFor({ timeout: 20_000 });
  assert.ok((await page.locator('.rows').count()) > 1, 'two lists');
  await hold(ctx, page, first);
  await page.waitForTimeout(300);
  await hold(ctx, page, last);
  await page.waitForTimeout(300);
  come();
  await page.locator('.press-menu').first().waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.press-menu').count(), 1);
  await page.locator('.press-menu').getByRole('menuitem', { name: 'Open', exact: true }).tap();
  await page.locator('.session-head', { hasText: 'In atlas' }).waitFor({ timeout: 10_000 });
  await done();
});

test('phone: a row held before its menu is here: the lift opens nothing, and the menu opens as it comes', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, come, asked, done } = await heldBack(phone, 'sessions', 'PressMenuView');
  const row = page.locator('.rows .row').first();
  await row.waitFor({ timeout: 20_000 });
  await hold(ctx, page, row);
  await page.waitForTimeout(500);
  assert.ok(asked() > 0, 'its code was asked for');
  assert.equal(new URL(page.url()).hash, '#sessions', 'the lift opened nothing');
  assert.equal(await page.locator('.press-menu').count(), 0);
  assert.equal(await row.isVisible(), true, 'the list stays');
  come();
  await page.locator('.press-menu').getByRole('menuitem', { name: 'Open', exact: true }).tap();
  await box(page).waitFor({ timeout: 10_000 });
  await done();
});
