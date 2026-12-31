// A draft keeps its files: real page → disposable host → a draft another device left with a
// picture in it. And a draft the host couldn't save stays yours, and is saved once it can be.
// No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const photo = '/home/me/.cache/ah/uploads/2026-11-22T13-48-32-149Z-photo.png';
let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-draft-files-'));
  const agent = join(scratch, 'agent.mjs');
  writeFileSync(
    agent,
    `import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
const write = (type, content, n) => appendFileSync(join(dir, id + '.jsonl'), JSON.stringify({ type, uuid: type + '-' + n, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content } }) + '\\n');
write('user', [{ type: 'text', text: 'Hello' }], 1);
write('assistant', [{ type: 'text', text: 'Ready when you are.' }], 2);
console.log('READY');
setInterval(() => {}, 1 << 30);
`,
  );
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Draft test', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'Draft test' } });
  assert.equal(created.status, 201, created.body);
  uid = created.json().uid;
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid && w.harnessId), 20_000, 'the transcript');
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test('a draft left with a picture comes back with it, as a tile and its chip, and saves its path again', { skip, timeout: 60_000 }, async () => {
  // Left on another device: the words, and the picture's path where its chip was.
  const put = await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: `after I answered ${photo} nothing showed`, device: 'iPhone', client: 'another-device' } });
  assert.equal(put.status, 200, put.body);
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('main').getByText('Ready when you are.').waitFor({ timeout: 20_000 });
  const box = page.locator('.composer textarea');
  await until(async () => (await box.inputValue()) === 'after I answered @photo.png nothing showed', 20_000, 'the draft in the box, its chip in its place');
  assert.equal(await page.locator('.composer-file').count(), 1, 'the picture is a tile again');
  // Typed on here: the host's copy is the message it would send, its path still in it.
  await box.press('End');
  await box.pressSequentially(' again');
  await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text === `after I answered ${photo} nothing showed again`, 5_000, 'the draft saved with its path');
  assert.deepEqual(errors, []);
});

test("a draft the host couldn't save stays in the box, over the host's older one, and is saved once it can be", { skip, timeout: 60_000 }, async () => {
  const draft = async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text ?? '';
  // Left on another device, before this one opened.
  assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: 'older words', device: 'iPhone', client: 'another-device' } })).status, 200);
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const box = page.locator('.composer textarea');
  await until(async () => (await box.inputValue()) === 'older words', 20_000, "the host's draft in the box");
  // The host can't be reached for a while: every save fails.
  let refused = 0;
  const saves = (route: import('playwright-core').Route) => (route.request().method() === 'PUT' ? (refused++, route.abort('internetdisconnected')) : route.continue());
  await page.route('**/api/sessions/*/draft', saves);
  await box.fill('my own words');
  await until(async () => refused > 0, 5_000, 'a save that failed');
  // Coming back to the page reads the host's copy: still the older one, which must not win.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(1500);
  assert.equal(await box.inputValue(), 'my own words', 'what you typed stays');
  assert.equal(await draft(), 'older words');
  // Reachable again: the words you typed are saved, without typing anything more.
  await page.unroute('**/api/sessions/*/draft', saves);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(async () => (await draft()) === 'my own words', 15_000, 'the draft saved once the host could take it');
  assert.equal(await box.inputValue(), 'my own words');
  assert.deepEqual(errors, []);
});

/** A page whose reads of the host's draft wait until `release()`; `answered()` resolves once one has been answered. */
async function holdingDrafts(page: import('playwright-core').Page) {
  let held: (() => void)[] = [];
  let holding = true;
  await page.route('**/api/sessions/*/draft', (route) => {
    if (route.request().method() !== 'GET' || !holding) return route.continue();
    held.push(() => void route.continue());
  });
  return {
    waiting: () => held.length > 0,
    release: async () => {
      holding = false;
      const answered = page.waitForResponse((r) => r.request().method() === 'GET' && /\/draft$/.test(r.url()));
      for (const go of held) go();
      held = [];
      await answered;
      // Its answer handled: a restore is a render away.
      await page.waitForTimeout(400);
    },
    hold: () => void (holding = true),
  };
}

test("the host's draft never lands in a box you're in: tapped into, typing, or selecting what you'll type over", { skip, timeout: 60_000 }, async () => {
  const devices = (await import('playwright-core')).devices;
  const draft = async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text ?? '';
  const leave = (text: string) => http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text, device: 'iPhone', client: 'another-device' } });

  // A phone (nothing focuses the box for you): tapped into while the host's draft is on its way, then typed in.
  assert.equal((await leave('Held:')).status, 200);
  const phone = await (await browser.newContext({ ...devices['iPhone 15 Pro'] })).newPage();
  const errors: string[] = [];
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const held = await holdingDrafts(phone);
  await phone.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const box = phone.locator('.composer textarea');
  await box.waitFor();
  await until(async () => held.waiting(), 20_000, "the page asking for the host's draft");
  await box.tap();
  await held.release();
  assert.equal(await box.inputValue(), '', 'not restored into a box you tapped into');
  await phone.keyboard.insertText('Cancelled:');
  assert.equal(await box.inputValue(), 'Cancelled:', 'what you type is all there is');
  await until(async () => (await draft()) === 'Cancelled:', 5_000, 'your words saved over the old draft');
  await phone.context().close();

  // The same with a keystroke that leaves the box as it was (typed and taken back) before the draft came.
  assert.equal((await leave('Held:')).status, 200);
  const again = await (await browser.newContext({ ...devices['iPhone 15 Pro'] })).newPage();
  again.on('pageerror', (e) => errors.push(e.message));
  await again.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const held2 = await holdingDrafts(again);
  await again.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const box2 = again.locator('.composer textarea');
  await box2.waitFor();
  await until(async () => held2.waiting(), 20_000, "the page asking for the host's draft");
  await box2.evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'x' }));
    el.blur();
  });
  await held2.release();
  assert.equal(await box2.inputValue(), '', 'not restored once typed in since the page opened');
  await again.context().close();

  // A desktop: the page puts the box in focus as the session opens, and the host's draft still fills it.
  assert.equal((await leave('Held:')).status, 200);
  const desk = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  desk.on('pageerror', (e) => errors.push(e.message));
  await desk.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const held3 = await holdingDrafts(desk);
  await desk.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const box3 = desk.locator('.composer textarea');
  await box3.waitFor();
  await until(async () => held3.waiting() && (await box3.evaluate((el) => el === document.activeElement)), 20_000, 'the box in focus, the draft on its way');
  await held3.release();
  assert.equal(await box3.inputValue(), 'Held:', "the page's own focus doesn't keep the draft out");
  // Left elsewhere again; coming back to the page reads it while you select what you'll type over.
  assert.equal((await leave('Elsewhere')).status, 200);
  held3.hold();
  await desk.evaluate(() => window.dispatchEvent(new Event('focus')));
  await until(async () => held3.waiting(), 5_000, "the page asking for the host's draft again");
  await box3.selectText();
  await held3.release();
  await desk.keyboard.insertText('Cancelled:');
  assert.equal(await box3.inputValue(), 'Cancelled:', 'typed over the selection, not after a draft that landed under it');
  assert.deepEqual(errors, []);
  await desk.context().close();
});

test('a file the host refuses takes its name out of what you wrote, and your caret stays at its letter', { skip, timeout: 60_000 }, async () => {
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '', device: 'x', client: 'another-device' } });
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  let refuse: Array<() => void> = [];
  await page.route(/\/api\/uploads?(\?|$|\/)/, async (r) => {
    if (r.request().method() !== 'POST' && r.request().method() !== 'PUT') return r.continue();
    if (!/video/.test(decodeURIComponent(r.request().url()) + JSON.stringify(r.request().headers()))) return r.continue();
    await new Promise<void>((f) => refuse.push(f));
    await r.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: 'That file is over 4 GB, the most this host takes', code: 'upload_too_large' }) });
  });
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  const attach = (scope: ReturnType<typeof page.locator>, ...names: string[]) => scope.locator('input[type=file]').first().setInputFiles(names.map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('x') })));
  const value = () => box.inputValue();
  const caret = () => box.evaluate((el: HTMLTextAreaElement) => [document.activeElement === el, el.selectionStart, el.selectionEnd]);
  const go = async () => (await until(() => refuse.length > 0, 5000, 'the upload'), refuse.splice(0).forEach((f) => f()));

  await box.waitFor({ timeout: 20_000 });
  await box.fill('see ');
  await attach(page.locator('.composer'), 'video.mp4', 'notes.txt');
  await until(async () => /video\.mp4 @notes\.txt/.test(await value()), 5000, 'both names');
  await page.keyboard.type('and tell');
  await page.keyboard.press('ArrowLeft');
  await go();
  await until(async () => !/video/.test(await value()), 5000, 'the refused one’s name gone');
  assert.equal(await value(), 'see @notes.txt and tell');
  assert.deepEqual(await caret(), [true, 22, 22], 'before the last letter, as you left it');
  await page.keyboard.type('XY');
  assert.equal(await value(), 'see @notes.txt and telXYl');

  // The same name written by hand is yours, before it and after.
  await box.fill('Compare @video.mp4 in the repo with this one: ');
  await attach(page.locator('.composer'), 'video.mp4');
  await until(async () => /one: @video\S* $/.test(await value()), 5000, 'its name');
  await page.keyboard.type('or @video.mp4');
  await go();
  await until(async () => (await value()) === 'Compare @video.mp4 in the repo with this one: or @video.mp4', 5000, 'the refused one’s name gone, and only that');
  await box.fill('');
  await attach(page.locator('.composer'), 'video.mp4');
  await until(async () => /video/.test(await value()), 5000, 'its name');
  await page.keyboard.press('Home');
  await page.keyboard.type('Unlike @video.mp4 in the repo: ');
  await go();
  await until(async () => (await value()).trim() === 'Unlike @video.mp4 in the repo:', 5000, 'the one ah put in gone, not yours');
  await box.fill('see @notes.txt');

  // Left meanwhile: its words are right when you come back.
  await attach(page.locator('.composer'), 'video.mp4');
  await until(async () => /video/.test(await value()), 5000, 'its name');
  await page.getByRole('link', { name: /^Inbox/ }).or(page.getByRole('button', { name: /^Inbox/ })).first().click();
  await box.waitFor({ state: 'detached' });
  await go();
  await page.getByText(/Couldn.t attach video\.mp4/).first().waitFor();
  await page.goBack();
  await box.waitFor();
  assert.doesNotMatch(await value(), /video/);
  assert.match(await value(), /notes\.txt/);

  // New session's first message, the same.
  await page.getByRole('button', { name: 'New session', exact: true }).first().click();
  const first = page.getByRole('textbox', { name: 'Message', exact: true }).last();
  await first.waitFor();
  await first.fill('look at ');
  await page.locator('input[type=file]').last().setInputFiles([{ name: 'video.mp4', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
  await until(async () => /video/.test(await first.inputValue()), 5000, 'its name');
  await page.keyboard.type('please');
  await go();
  await until(async () => !/video/.test(await first.inputValue()), 5000, 'gone there too');
  assert.equal(await first.inputValue(), 'look at please');
  await first.fill('Compare @video.mp4 with this one: ');
  await page.locator('input[type=file]').last().setInputFiles([{ name: 'video.mp4', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
  await until(async () => /one: @video/.test(await first.inputValue()), 5000, 'its name');
  await go();
  await until(async () => (await first.inputValue()).trim() === 'Compare @video.mp4 with this one:', 5000, 'your own name stays there too');
  await page.context().close();
});

test('the same name written by hand is never the file’s: not drawn as it, not taken out for it, and it stays when the file’s own is gone', { skip, timeout: 60_000 }, async () => {
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '', device: 'x', client: 'another-device' } });
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const refuse: Array<() => void> = [];
  await page.route(/\/api\/upload\?/, async (r) => {
    await new Promise<void>((f) => refuse.push(f));
    await r.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: 'That file is over 4 GB', code: 'upload_too_large' }) });
  });
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const box = page.getByRole('textbox', { name: 'Message', exact: true }).last();
  const value = () => box.inputValue();
  const attach = async () => {
    await page.locator('input[type=file]').last().setInputFiles([{ name: 'video.mp4', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
    await until(async () => refuse.length === 1 && /@video/.test(await value()), 5000, 'its name');
  };
  const go = async () => {
    await page.locator('.composer-file').waitFor();
    refuse.splice(0).forEach((f) => f());
    await page.locator('.composer-file').waitFor({ state: 'detached' });
  };
  /** The text in front of each file's name, as drawn. */
  const drawn = () => page.locator('.mention-chip.attached').evaluateAll((els) => els.map((el) => {
    let before = '';
    for (let n = el.previousSibling; n; n = n.previousSibling) before = n.textContent + before;
    return before;
  }));

  await box.waitFor({ timeout: 20_000 });
  await box.click();
  for (const where of ['the message box', 'New session']) {
    if (where === 'New session') {
      await page.getByRole('button', { name: 'New session', exact: true }).first().click();
      await page.getByRole('heading', { name: /New session/ }).waitFor();
      await box.click();
    }
    await attach();
    await page.locator('.mention-chip.attached').waitFor();
    await page.keyboard.press('Home');
    const own = 'Unlike @video.mp4 see ';
    for (let i = 0; i < own.length; i++) {
      await page.keyboard.type(own[i]);
      // Right up against the letter before it, it's no name of its own for that moment.
      if (/\s/.test(own[i])) assert.deepEqual(await drawn(), [own.slice(0, i + 1)], `${where}: after "${own.slice(0, i + 1)}"`);
      else assert.deepEqual((await drawn()).filter((b) => b.length < i), [], `${where}: yours is not drawn as the file`);
    }
    assert.equal((await value()).trim(), `${own}@video.mp4`);

    // Dragged in front of yours.
    const chip = (await page.locator('.mention-chip.attached').boundingBox())!;
    const area = (await box.boundingBox())!;
    const y = chip.y + chip.height / 2;
    await page.mouse.move(chip.x + chip.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(area.x + 60, y, { steps: 5 });
    await page.mouse.move(area.x + 1, y, { steps: 5 });
    await page.mouse.up();
    await until(async () => /^@video\.mp4 Unlike @video\.mp4/.test(await value()), 5000, `${where}: dragged to the front`);
    assert.deepEqual(await drawn(), [''], `${where}: still the file’s`);
    await go();
    assert.equal((await value()).trim(), own.trim(), `${where}: its own went`);

    // The file's name taken out by hand: refused then, it takes nothing.
    await box.fill('');
    await attach();
    await page.keyboard.press('End');
    await page.keyboard.type('or @video.mp4');
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 11));
    await page.keyboard.type('That ');
    assert.equal(await value(), 'That or @video.mp4');
    assert.deepEqual(await drawn(), [], `${where}: the one left is yours`);
    await go();
    assert.equal(await value(), 'That or @video.mp4');
    await box.fill('');
  }
  await page.context().close();
});
