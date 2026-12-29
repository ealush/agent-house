// What opens from a session's message box: +, what "@", "#" and "/" find, and the session's settings, each over your
// words, on the box, one at a time. Real page → disposable host, a stand-in agent. No production state.
// AH_BOX_SHOTS=<dir> also writes the PR's pictures.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  scratch = mkdtempSync(join(tmpdir(), 'ah-opens-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [{
        id: 'claude', name: 'Claude', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude', interruptKeys: ['Escape'],
        models: [{ id: 'opus', name: 'Opus 5.6', args: [], isDefault: true }, { id: 'sonnet', name: 'Sonnet 5.6', args: [] }], modelArgs: ['--model', '{model}'], effort: { args: ['--effort', '{level}'], levels: ['medium', 'high'] },
      }],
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

async function session(label: string, files: string[] = []): Promise<string> {
  const cwd = `${ah.dir}/files/${label.replace(/\W/g, '-')}`;
  for (const f of files) {
    mkdirSync(join(cwd, f, '..'), { recursive: true });
    writeFileSync(join(cwd, f), 'x\n');
  }
  mkdirSync(cwd, { recursive: true });
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd, label } });
  assert.equal(made.status, 201, made.body);
  const uid = made.json().uid;
  await until(async () => { const w = await windowOf(uid); return ['idle', 'attention'].includes(w?.status) && w.harnessId; }, 20_000, `${label} is up`);
  return uid;
}

async function open(options: BrowserContextOptions, uid: string, theme: 'light' | 'dark' = 'dark') {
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
  const box = page.getByRole('form', { name: 'Message composer' });
  return { ctx, page, errors, box, words: box.getByRole('textbox', { name: 'Message', exact: true }) };
}
const still = (l: Locator) => l.evaluate((el) => Promise.all((el.closest('.opens') ?? el).getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))).then(() => {}));
const at = async (l: Locator) => (await l.boundingBox())!;
/** What you sent is asked for as the page comes up. Opened before it's known, + keeps the rows it came with. */
const known = async (page: Page) => {
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/api\/prompts$/.test(e.name) && (e as PerformanceResourceTiming).responseEnd > 0));
  await page.waitForTimeout(100);
};
const shot = async (page: Page, name: string) => void (shots && (await page.waitForTimeout(350), await page.screenshot({ path: join(shots, `${name}.png`) })));
/** It stands on the box: as wide, ending where the box begins, and nothing covers it. */
async function stands(box: Locator, what: Locator, name: string) {
  await still(what);
  const [b, w] = [await at(box), await at(what)];
  assert.ok(Math.abs(b.x - w.x) <= 1 && Math.abs(b.width - w.width) <= 1 && Math.abs(w.y + w.height - b.y) <= 1, `${name} stands on the box: ${JSON.stringify({ b, w })}`);
  const covered = await what.evaluate((el) => [...el.querySelectorAll<HTMLElement>('button, [role="option"]')].filter((r) => {
    const { x, y, width, height } = r.getBoundingClientRect();
    const [cx, cy] = [x + width / 2, y + height / 2];
    const l = el.getBoundingClientRect();
    return cy > l.top && cy < l.bottom && !r.contains(document.elementFromPoint(cx, cy));
  }).map((r) => r.textContent));
  assert.deepEqual(covered, [], `${name}: nothing over it`);
}

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: + holds what goes in besides words, nearest your words first; a sign writes itself and finds`, T, async () => {
    const uid = await session(`Plus ${name}`, ['src/total.ts']);
    await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Run the tests and fix what fails', enter: true } });
    await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Say it shorter', enter: true } });
    await until(async () => (await windowOf(uid))?.status !== 'busy', 20_000, 'done');
    const { ctx, page, errors, box, words } = await open(options, uid);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    await box.getByPlaceholder(/^Message/).waitFor();
    await known(page);
    const add = box.getByRole('button', { name: 'Add to message' });
    await press(add);
    const menu = page.getByRole('menu', { name: 'Add to message' });
    await menu.getByRole('menuitem', { name: 'Attach a file' }).waitFor();
    const rows = (await menu.getByRole('menuitem').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    assert.deepEqual(rows, [
      'You sent lately', 'Run the tests and fix what fails', 'Say it shorter',
      '/ Run a command for Claude', '# Name a session or pull request', '@ Name a file of the project',
      ...(name === 'phone' ? ['Actions', 'Previous message'] : ['Actions Ctrl+Shift+P', 'Previous message ↑']),
      ...(name === 'phone' ? ['Photos'] : []), 'Attach a file',
    ]);
    await stands(box, menu, '+');
    assert.ok(await menu.evaluate((el) => el.scrollHeight - el.clientHeight <= 1), 'all of it at once');
    await shot(page, `${name}-plus`);
    const small = await menu.evaluate((el) => [...el.querySelectorAll('button')].map((b) => [b.textContent, Math.round(b.getBoundingClientRect().height)] as const).filter(([, h]) => h < 44));
    assert.deepEqual(small, [], 'each as tall as a finger');
    await press(menu.getByRole('menuitem', { name: /Name a file/ }));
    await menu.waitFor({ state: 'detached' });
    await until(async () => (await words.inputValue()) === '@', 3000, 'the sign is in your words');
    const files = page.getByRole('listbox', { name: 'Files' });
    await files.getByRole('option').first().waitFor();
    await words.pressSequentially('tot');
    await until(async () => (await files.getByRole('option').count()) === 1, 5000, 'found');
    assert.deepEqual((await files.getByRole('option').innerText()).split('\n').map((s) => s.trim()).filter((s) => s && s !== '↵'), ['total.ts', 'src']);
    await stands(box, files, 'the files');
    await shot(page, `${name}-file`);
    await press(files.getByRole('option'));
    await until(async () => (await words.inputValue()) === '@src/total.ts ', 3000, 'picked');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: + has your previous message, your draft back after it, and every action`, T, async () => {
    const uid = await session(`Actions ${name}`);
    await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'The one before', enter: true } });
    await until(async () => (await windowOf(uid))?.status !== 'busy', 20_000, 'done');
    const { ctx, page, errors, box, words } = await open(options, uid);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    await box.getByPlaceholder(/^Message/).waitFor();
    await known(page);
    const from = async (row: string) => {
      await press(box.getByRole('button', { name: 'Add to message' }));
      await press(page.getByRole('menu', { name: 'Add to message' }).getByRole('menuitem', { name: new RegExp(`^${row}`) }));
    };
    await words.fill('Half a thought');
    await from('Previous message');
    await until(async () => (await words.inputValue()) === 'The one before', 3000, 'as ↑ does');
    await from('Restore draft');
    await until(async () => (await words.inputValue()) === 'Half a thought', 3000, 'and what you were writing');
    if (name === 'phone') {
      // As much as a keyboard leaves of a phone's height: the foot of it is in sight, the rest a scroll away.
      await page.setViewportSize({ width: 390, height: 480 });
      await press(box.getByRole('button', { name: 'Add to message' }));
      const menu = page.getByRole('menu', { name: 'Add to message' });
      await menu.getByRole('menuitem', { name: 'Photos' }).waitFor();
      await still(menu);
      const foot = await menu.evaluate((el) => {
        const last = [...el.querySelectorAll('button')].at(-1)!;
        const r = last.getBoundingClientRect();
        return [el.scrollHeight > el.clientHeight + 1, last.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))];
      });
      assert.deepEqual(foot, [true, true]);
      await press(words);
      await menu.waitFor({ state: 'detached' });
      await page.setViewportSize({ width: 390, height: 844 });
    }
    await from('Actions');
    await shot(page, `${name}-actions`);
    await page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('searchbox')).or(page.getByRole('dialog').getByRole('textbox')).first().waitFor({ timeout: 5000 });
    assert.equal(await words.inputValue(), 'Half a thought');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('desktop: + opens on the line nearest your words and stays there; a quicker hand keeps the line it chose', T, async () => {
  const uid = await session('Where + begins');
  await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Say it shorter', enter: true } });
  await until(async () => (await windowOf(uid))?.status !== 'busy', 20_000, 'done');
  const { ctx, page, errors, box } = await open(desktop, uid);
  await box.getByPlaceholder(/^Message/).waitFor();
  await known(page);
  const on = () => page.evaluate(() => document.activeElement?.textContent ?? '');
  const again = page.getByRole('menuitem', { name: 'Say it shorter' });
  // The first time its code comes late, then never again: both ways, more than once.
  for (let i = 0; i < 4; i++) {
    await box.getByRole('button', { name: 'Add to message' }).click();
    await again.waitFor();
    await page.waitForTimeout(400);
    assert.equal(await on(), 'Attach a file', `opened, time ${i + 1}`);
    await page.keyboard.press('Escape');
    await again.waitFor({ state: 'detached' });
    await box.getByRole('button', { name: 'Add to message' }).click();
    await again.focus();
    await page.waitForTimeout(400);
    assert.equal(await on(), 'Say it shorter', `chosen at once, time ${i + 1}`);
    await page.keyboard.press('Escape');
    await again.waitFor({ state: 'detached' });
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Enter pressed twice on a choice of + or of the settings only chooses', T, async () => {
  const uid = await session('Twice on a choice');
  await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Say it shorter', enter: true } });
  await until(async () => (await windowOf(uid))?.status !== 'busy', 20_000, 'done');
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  const sent: string[] = [];
  page.on('request', (r) => r.method() === 'POST' && /\/send$/.test(r.url()) && sent.push(r.postDataJSON().text));
  await box.getByPlaceholder(/^Message/).waitFor();
  await known(page);
  const twice = async () => {
    await page.waitForTimeout(PAUSE_MS + 100);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
  };
  await box.getByRole('button', { name: 'Add to message' }).click();
  await page.getByRole('menuitem', { name: 'Say it shorter' }).focus();
  await twice();
  assert.deepEqual([sent, await words.inputValue()], [[], 'Say it shorter'], 'in the box, not sent');
  await words.click();
  await words.fill('Keep it');
  await box.getByRole('button', { name: /^Session settings/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Session settings' });
  await dialog.getByRole('button', { name: /^Model/ }).click();
  await dialog.getByRole('button', { name: /Opus 5\.6/ }).focus();
  await twice();
  assert.equal(await dialog.count(), 0, 'chosen');
  assert.deepEqual([sent, await words.inputValue()], [[], 'Keep it'], 'and your words wait for an Enter of their own');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: # finds sessions with what they are at, best one nearest your words; the arrows go the way it is drawn', T, async () => {
  const [a, b] = [await session('Checkout redesign'), await session('Cache the users query')];
  const uid = await session('Finds others');
  const sent = await http(ah, 'POST', `/api/sessions/${a}/send`, { body: { text: 'SLOW 60000 the total', enter: true } });
  assert.ok(sent.status < 300);
  await until(async () => (await windowOf(a))?.status === 'busy', 20_000, 'one works');
  const { ctx, page, errors, box, words } = await open(desktop, uid);
  await box.getByPlaceholder(/^Message/).waitFor();
  await words.pressSequentially('Same as #c');
  const list = page.getByRole('listbox', { name: 'Sessions and reviews' });
  const one = list.getByRole('option', { name: /Checkout redesign/ });
  await one.waitFor();
  const other = list.getByRole('option', { name: /Cache the users query/ });
  await other.waitFor();
  assert.match(await one.innerText(), /Checkout redesign\s+\S.+/, 'and what it is at, on a line of its own');
  await stands(box, list, 'the sessions');
  await shot(page, 'desktop-sessions');
  const chosen = () => list.locator('[aria-selected="true"]');
  const first = await at(chosen());
  const l = await at(list);
  assert.ok(first.y + first.height > l.y + l.height - 14, 'the best one is at the foot');
  assert.equal(await words.getAttribute('aria-activedescendant'), await chosen().getAttribute('id'));
  await page.keyboard.press('ArrowUp');
  assert.ok((await at(chosen())).y < first.y, 'up is up');
  await page.keyboard.press('ArrowDown');
  assert.equal((await at(chosen())).y, first.y);
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'detached' });
  assert.equal(await words.inputValue(), 'Same as #c', 'Escape leaves your words');
  await words.pressSequentially('ache');
  await page.waitForTimeout(300);
  assert.equal(await list.count(), 0, 'and it stays away for this one');
  await words.fill('');
  await words.pressSequentially('#cache');
  await other.waitFor();
  await page.keyboard.press('Enter');
  await until(async () => (await words.inputValue()) === `#${b} `, 3000, 'Return picks');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [name, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${name}: the session’s settings stand over your words too, all in one glance, and choosing needs no Done`, T, async () => {
    const uid = await session(`Settings ${name}`);
    const { ctx, page, errors, box, words } = await open(options, uid);
    const press = (l: Locator) => (name === 'phone' ? l.tap() : l.click());
    await box.getByPlaceholder(/^Message/).waitFor();
    if (name === 'phone') await words.tap();
    await words.fill('Then make the total stick');
    const button = box.getByRole('button', { name: /^Session settings/ });
    await press(button);
    const dialog = page.getByRole('dialog', { name: 'Session settings' });
    const model = dialog.getByRole('button', { name: /^Model/ });
    await model.waitFor();
    assert.match(await model.innerText(), /Model\s+Opus 5\.6/);
    assert.match(await dialog.getByRole('button', { name: /^Effort/ }).innerText(), /Effort\s+\S/);
    const title = () => dialog.getByRole('heading').first().innerText();
    assert.equal(await title(), 'Session settings');
    if (name === 'desktop') await until(() => page.evaluate(() => !!document.activeElement?.matches('.composer-option-row')), 3000, 'the keyboard on a setting, not on the cross');
    await stands(box, dialog, 'the settings');
    await shot(page, `${name}-settings`);
    await press(model);
    await dialog.getByRole('button', { name: /Sonnet 5\.6/ }).waitFor();
    await stands(box, dialog, 'the models');
    assert.equal(await title(), 'Model');
    await shot(page, `${name}-models`);
    if (name === 'desktop') assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ''), /Opus 5\.6/, 'the keyboard is on the one in force');
    await press(dialog.getByRole('button', { name: 'Back to Session settings' }));
    await model.waitFor();
    const cross = dialog.getByRole('button', { name: 'Close session settings' });
    const { width, height } = await at(cross);
    assert.ok(name === 'desktop' || Math.min(width, height) >= 44, `under a finger: ${width} × ${height}`);
    await press(cross);
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await words.inputValue(), 'Then make the total stick');
    // A phone's + has them too, as its button is the sign alone.
    await press(name === 'phone' ? box.getByRole('button', { name: 'Add to message' }) : button);
    if (name === 'phone') {
      await shot(page, 'phone-add-with-words');
      await press(page.getByRole('menuitem', { name: 'Session settings', exact: true }));
      await page.getByRole('menu', { name: 'Add to message' }).waitFor({ state: 'detached' });
    }
    await model.waitFor();
    // One thing at a time: + takes its place.
    await press(box.getByRole('button', { name: 'Add to message' }));
    if (!(await page.getByRole('menu', { name: 'Add to message' }).count())) await press(box.getByRole('button', { name: 'Add to message' }));
    await page.getByRole('menuitem', { name: 'Attach a file' }).waitFor();
    assert.equal(await dialog.count(), 0);
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'Add to message' }).waitFor({ state: 'detached' });
    assert.equal(await words.inputValue(), 'Then make the total stick');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
