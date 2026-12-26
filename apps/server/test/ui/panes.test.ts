// Split view from the keyboard, in the real page: the palette's Recent, a session that is
// already in a pane focused there instead of shown twice, ⌘↵ to open one beside, the pane
// commands the app has (split left and above, balance, swap, next and previous pane), and panes
// that can't keep 300×220 shown one at a time. Stand-in agents (test/fake-agents.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http, startAh, until } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let parser: { uid: string };
let login: { uid: string };
let dist: string | undefined;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  login = await launch(ah, 'claude', ah.project, 'Fix the login redirect');
  await launch(ah, 'codex', ah.project, 'Write the release notes');
  parser = await launch(ah, 'claude', ah.project, 'Ship the parser');
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function desktop(width = 1440, height = 900) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).waitFor();
  return { ctx, page, errors };
}

/** Runs a palette row: the palette, a search, then `key` (Enter, or ⌘↵ to open beside). */
async function palette(page: Page, query: string, key = 'Enter') {
  await page.keyboard.press('Control+Shift+P');
  const input = page.locator('dialog.palette-tree[open] input');
  await input.waitFor();
  await input.fill(query);
  await page.locator('.palette-tree .cmd-row.on').waitFor();
  await page.keyboard.press(key);
  await page.locator('.palette-tree').waitFor({ state: 'detached' });
}

/** The panes left to right, top to bottom: what each shows, and which has the focus. */
async function panes(page: Page) {
  await page.waitForTimeout(400);
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.ws-root > .pane[data-pane]')]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .sort((a, b) => Math.round(a.r.top / 40) - Math.round(b.r.top / 40) || a.r.left - b.r.left)
      .map(({ el, r }) => ({
        title: el.querySelector('.pane-picker') ? 'chooser' : (['Fix the login redirect', 'Write the release notes', 'Ship the parser'].find((t) => el.textContent?.includes(t)) ?? '?'),
        focused: el.classList.contains('focused'),
        width: Math.round(r.width),
      })),
  );
}

/** The login session beside the release notes, through Workspace → Open as a new pane. */
async function splitTwo(page: Page) {
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
  await palette(page, 'new pane release');
  await page.locator('.ws-root > .pane[data-pane]').nth(1).waitFor();
}

test('desktop: ⌘↵ on a session in the palette opens it beside, and Enter on one already in a pane goes to that pane instead of showing it twice', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await desktop();
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
  await palette(page, 'release', 'Meta+Enter');
  await page.locator('.ws-root > .pane[data-pane]').nth(1).waitFor();
  assert.deepEqual((await panes(page)).map((p) => [p.title, p.focused]), [['Fix the login redirect', false], ['Write the release notes', true]]);
  // Back to the left pane, then ask for the right one's session again.
  await page.keyboard.press('Control+Shift+ArrowLeft');
  assert.deepEqual((await panes(page)).map((p) => p.focused), [true, false]);
  await palette(page, 'release');
  assert.deepEqual((await panes(page)).map((p) => [p.title, p.focused]), [['Fix the login redirect', false], ['Write the release notes', true]]);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the palette opens on Recent, newest first, and a search puts what you ran recently first among equals', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await desktop();
  const dialog = page.locator('dialog.palette-tree[open]');
  // Both Claude sessions match "claude" only on their detail line: a tie, kept in tree order.
  const claudeOrder = async () => {
    await page.keyboard.press('Control+Shift+P');
    await dialog.locator('input').fill('claude');
    await dialog.locator('.cmd-row').first().waitFor();
    const names = (await dialog.locator('.cmd-row .name').allInnerTexts()).filter((n) => n === 'Fix the login redirect' || n === 'Ship the parser');
    await dialog.locator('input').fill('');
    await page.keyboard.press('Escape');
    await page.locator('.palette-tree').waitFor({ state: 'detached' });
    return names;
  };
  const [, second] = await claudeOrder();
  await palette(page, second === 'Ship the parser' ? 'parser' : 'login redirect');
  await palette(page, 'keyboard shortcuts');
  await page.locator('.keymap').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.keymap').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+P');
  await dialog.locator('.cmd-row').first().waitFor();
  assert.equal((await dialog.locator('.palette-section').first().innerText()).toLowerCase(), 'recent');
  assert.deepEqual((await dialog.locator('.cmd-row .name').allInnerTexts()).slice(0, 2), ['Keyboard shortcuts', second]);
  await page.keyboard.press('Escape');
  await page.locator('.palette-tree').waitFor({ state: 'detached' });
  assert.equal((await claudeOrder())[0], second, 'the session opened recently comes first among equal matches');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the pane commands the app has: split left and above, swap, next and previous pane, balance', { skip, timeout: 90_000 }, async () => {
  // Wide enough that a split half split again keeps 300 px a pane.
  const { ctx, page, errors } = await desktop(1920, 1000);
  await splitTwo(page);
  // Swap with the pane on the left: the sessions trade places, the focus goes with yours.
  await palette(page, 'swap with pane left');
  assert.deepEqual((await panes(page)).map((p) => [p.title, p.focused]), [['Write the release notes', true], ['Fix the login redirect', false]]);
  // Next pane, wrapping; previous pane.
  await palette(page, 'next pane');
  assert.deepEqual((await panes(page)).map((p) => p.focused), [false, true]);
  await palette(page, 'next pane');
  assert.deepEqual((await panes(page)).map((p) => p.focused), [true, false]);
  await palette(page, 'previous pane');
  assert.deepEqual((await panes(page)).map((p) => p.focused), [false, true]);
  // Split left: a chooser opens on the focused pane's left and takes the focus.
  await page.keyboard.press('Control+Alt+Shift+\\');
  assert.deepEqual((await panes(page)).map((p) => [p.title, p.focused]), [['Write the release notes', false], ['chooser', true], ['Fix the login redirect', false]]);
  // Balance: three columns come out as thirds.
  await page.keyboard.press('Control+Shift+=');
  const widths = (await panes(page)).map((p) => p.width);
  assert.ok(Math.max(...widths) - Math.min(...widths) <= 4, `thirds: ${widths}`);
  // Split above the chooser.
  await palette(page, 'split above');
  assert.equal((await panes(page)).filter((p) => p.title === 'chooser').length, 2);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: panes that would be under 300×220 show one at a time, as tabs, and side by side again once there is room', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await desktop();
  await splitTwo(page);
  assert.equal(await page.locator('.ws-root > .pane[data-pane]').count(), 2);
  // A third pane, splitting the right half: two quarters of the workspace, under 300 wide.
  await page.keyboard.press('Control+Shift+\\');
  const tabs = page.locator('.workspace .ws-tabs [role="tab"]');
  await tabs.first().waitFor();
  assert.deepEqual(await tabs.allInnerTexts(), ['Fix the login redirect', 'Write the release notes', 'New pane']);
  assert.equal(await page.locator('.ws-tabs [role="tab"][aria-selected="true"]').innerText(), 'New pane');
  // Balanced, three thirds fit side by side.
  await page.keyboard.press('Control+Shift+=');
  await page.locator('.ws-root > .pane[data-pane]').nth(2).waitFor();
  assert.equal(await tabs.count(), 0);
  // A narrower window: one at a time again, and back.
  await page.setViewportSize({ width: 1140, height: 900 });
  await tabs.first().waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('.ws-root > .pane[data-pane]').nth(2).waitFor();
  assert.equal(await tabs.count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a page that opens with a split shows its bar and its panes’ frames at once, and nothing moves when the panes come', { skip, timeout: 60_000 }, async () => {
  const first = await desktop();
  await splitTwo(first.page);
  await first.page.waitForTimeout(400);
  // The split, in a browser that has none of the page yet. The panes' code (Workspace.tsx) stays on its way till `come()`.
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: await first.ctx.storageState() });
  await first.ctx.close();
  let come!: () => void;
  const here = new Promise<void>((r) => (come = r));
  await ctx.route('**/assets/Workspace-*.js', async (route) => (await here, route.continue()));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/`);
  await page.locator('.ws-root > .pane').nth(1).waitFor();
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.ws-root .session-head').count(), 0, 'only their frames yet');
  const where = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.ws-bar, .ws-bar .hint, .ws-bar .btn, .ws-root, .ws-root > .pane')].map((el) => {
        const r = el.getBoundingClientRect();
        return [el.classList[0], ...[r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10)].join(' ');
      }),
    );
  const before = await where();
  assert.ok(before.length >= 4, `the bar and two panes: ${before}`);
  come();
  await page.locator('.ws-root .session-head').nth(1).waitFor();
  await page.waitForTimeout(600);
  assert.deepEqual(await where(), before);
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** A host of its own whose one session asks two things on one form (test/fixtures/picker.js). */
async function asks() {
  const text = 'Pick a color';
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const picker = join(ROOT, 'test', 'fixtures', 'picker.js');
  const presets = [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${picker} question ${dir}/keys.log`, match: '^node$', questions: 'claude', feed: 'claude' }];
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  const host = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets }, dir).finally(() => (saved === undefined ? delete process.env.AH_DIST : (process.env.AH_DIST = saved)));
  const { id, uid } = (await http(host, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${host.dir}/files` } })).json();
  const window = async () => (await http(host, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
  await until(async () => (await window())?.agent === 'test-claude', 15_000, 'agent detected');
  const questions = [
    { question: text, header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] },
    { question: 'Pick toppings', header: 'Toppings', multiSelect: true, options: [{ label: 'Cheese' }, { label: 'Olives' }, { label: 'Basil' }] },
  ];
  const says = { '@ah-harness': 'test-claude', '@ah-state': 'waiting', '@ah-state-at': String(Math.floor(Date.now() / 1000)), '@ah-ask': JSON.stringify({ kind: 'choice', text, questions }) };
  for (const [option, value] of Object.entries(says)) host.tmux('set-option', '-w', '-t', id, option, value);
  await until(async () => (await window())?.ask?.dialog?.question === text, 10_000, 'the question');
  return { host, uid };
}

/** The page with the panes' code held back till `come()`, or gone (404) for as long as `gone()` says so. */
async function without(o: { port?: number; storageState?: Awaited<ReturnType<Awaited<ReturnType<typeof desktop>>['ctx']['storageState']>>; gone?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: o.storageState });
  let come!: () => void;
  const here = new Promise<void>((r) => (come = r));
  let asked = 0;
  await ctx.route('**/assets/Workspace-*.js', async (route) => {
    asked++;
    if (o.gone) return route.fulfill({ status: 404, body: 'Not found' });
    await here;
    await route.continue();
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  let loads = 0;
  page.on('load', () => loads++);
  await page.goto(`http://localhost:${o.port ?? ah.port}/`);
  await page.locator('.side-session').first().waitFor();
  return { ctx, page, errors, come, asked: () => asked, loads: () => loads };
}
const shows = (page: Page) => page.locator('main .session-head').first().innerText();
const onScreen = (page: Page) => page.locator('.ws-root > .pane').count();
const coming = (page: Page) => page.locator('.toast', { hasText: /^Opening / });

test('desktop: while a split waits for its code the page is as if you hadn’t asked: the sidebar and Alt+↓ open sessions, and the split doesn’t come after you', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, come } = await without();
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
  await until(async () => /login redirect/.test(await shows(page)), 10_000, 'the first session');
  await page.keyboard.press('Control+Shift+\\');
  await coming(page).waitFor({ timeout: 3000 });
  await page.locator('.side-session', { hasText: 'Ship the parser' }).click();
  await until(async () => /Ship the parser/.test(await shows(page)), 3000, 'the session clicked');
  await coming(page).waitFor({ state: 'detached', timeout: 3000 });
  await page.keyboard.press('Control+Shift+\\');
  await coming(page).waitFor({ timeout: 3000 });
  await page.keyboard.press('Alt+ArrowUp');
  await until(async () => !/Ship the parser/.test(await shows(page)), 3000, 'the session before it');
  const at = await shows(page);
  come();
  await page.waitForTimeout(1200);
  assert.equal(await onScreen(page), 0, 'you went elsewhere since: no split');
  assert.equal(await shows(page), at);
  // Asked for now, it's there at once.
  await page.keyboard.press('Control+Shift+\\');
  await page.locator('.ws-root > .pane').nth(1).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: while it waits the page says so, and the same keys twice in a hurry don’t make a third pane; then the new pane has the keyboard', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, come } = await without();
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
  await until(async () => /login redirect/.test(await shows(page)), 10_000, 'the session');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+Shift+\\');
  await coming(page).waitFor({ timeout: 3000 });
  assert.match(await coming(page).innerText(), /Opening the split…/);
  assert.equal(await coming(page).count(), 1, 'said once');
  come();
  await page.locator('.ws-root > .pane').nth(1).waitFor();
  await coming(page).waitFor({ state: 'detached', timeout: 3000 });
  assert.deepEqual((await panes(page)).map((p) => [p.title, p.focused]), [['Fix the login redirect', false], ['chooser', true]]);
  await page.keyboard.type('par');
  assert.equal(await page.locator('.pane-picker-filter').inputValue(), 'par');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a split that waits is called off by the same keys once the page has said that it’s coming, or by the notice’s ×; not by keys held down', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, come } = await without();
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
  await until(async () => /login redirect/.test(await shows(page)), 10_000, 'the session');
  // Held: the same key again and again, and the split still waits.
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.down('|');
  await coming(page).waitFor({ timeout: 3000 });
  for (let i = 0; i < 6; i++) {
    await page.keyboard.down('|');
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(300);
  assert.equal(await coming(page).count(), 1, 'held down, it’s one ask');
  for (const key of ['|', 'Shift', 'Control']) await page.keyboard.up(key);
  await page.keyboard.press('Control+Shift+\\');
  await coming(page).waitFor({ state: 'detached', timeout: 3000 });
  await page.keyboard.press('Control+Shift+\\');
  await coming(page).waitFor({ timeout: 3000 });
  await coming(page).getByRole('button', { name: 'Dismiss' }).click();
  await coming(page).waitFor({ state: 'detached', timeout: 3000 });
  come();
  await page.waitForTimeout(1200);
  assert.equal(await onScreen(page), 0, 'called off');
  await page.keyboard.press('Control+Shift+\\');
  await page.locator('.ws-root > .pane').nth(1).waitFor();
  assert.equal(await onScreen(page), 2, 'asked for again, it’s there');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: New session opened while a split waits keeps the keyboard when the panes come, before a word is typed', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, come } = await without();
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
  await until(async () => /login redirect/.test(await shows(page)), 10_000, 'the session');
  await page.keyboard.press('Control+Shift+\\');
  await coming(page).waitFor({ timeout: 3000 });
  await page.locator('.side-foot .new-btn').click();
  // On the agent it starts, till you go to its message.
  const inIt = () => page.evaluate(() => !!document.activeElement?.closest('.ns-screen'));
  await until(inIt, 5000, 'the keyboard in New session');
  come();
  await page.locator('.ws-root > .pane').nth(1).waitFor({ state: 'attached' });
  await page.waitForTimeout(1200);
  assert.equal(await inIt(), true, 'and still there');
  await page.keyboard.type('Rename it');
  assert.equal(await page.locator('.pane-picker-filter').inputValue(), '', 'nothing typed goes to the pane behind');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a first message typed in New session and put away doesn’t hold a split back: it’s there however the sessions are drawn', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, come } = await without();
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
  await until(async () => /login redirect/.test(await shows(page)), 10_000, 'the session');
  const prompt = page.locator('#ns-prompt');
  const newSession = page.locator('.side-foot .new-btn');
  await newSession.click();
  await prompt.fill('Write the tests');
  await page.keyboard.press('Escape');
  await prompt.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+\\');
  await coming(page).waitFor({ timeout: 3000 });
  come();
  await page.locator('.ws-root > .pane').nth(1).waitFor({ timeout: 5000 });
  await newSession.click();
  assert.equal(await prompt.first().inputValue(), 'Write the tests');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const slow of [1, 6])
test(`desktop: what you write on in a terminal as the split comes goes to that terminal, every key, and to no button${slow > 1 ? ', on a slow computer too' : ''}`, { skip, timeout: 90_000 }, async () => {
  const shell = (await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: ah.project, label: 'Build shell' } })).json();
  const { ctx, page, errors, come } = await without();
  await page.locator('.side-session', { hasText: 'Build shell' }).click();
  await until(async () => /Build shell/.test(await shows(page)), 10_000, 'the shell');
  const terminal = page.locator('main .xterm-helper-textarea').first();
  await terminal.waitFor({ state: 'attached' });
  await page.waitForTimeout(800);
  await terminal.evaluate((el: HTMLElement) => el.focus());
  if (slow > 1) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slow });
  await page.keyboard.press('Control+Shift+\\');
  await coming(page).waitFor({ timeout: 5000 });
  const line = 'echo one two three four five six seven eight nine ten';
  const typed = page.keyboard.type(line, { delay: 25 });
  await page.waitForTimeout(500);
  come();
  // Where the keyboard is at every key from here on.
  await page.evaluate(() => addEventListener('keydown', () => ((window as any).at ??= []).push(document.activeElement?.closest('.xterm') ? 'terminal' : (document.activeElement?.outerHTML ?? 'none').slice(0, 90)), true));
  await typed;
  await page.locator('.ws-root > .pane').nth(1).waitFor();
  await page.waitForTimeout(1200);
  assert.deepEqual([...new Set(await page.evaluate(() => (window as any).at as string[]))], ['terminal'], 'every key');
  assert.equal(await page.locator('.pane-picker-filter').inputValue(), '', 'none of it in the new pane');
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.pane .xterm')), true, 'the keyboard still in the terminal');
  await until(() => ah.tmux('capture-pane', '-p', '-J', '-t', shell.id).includes(line), 5000, 'the whole line in the terminal').catch((e) => {
    throw new Error(`${e.message}; it has: ${ah.tmux('capture-pane', '-p', '-J', '-t', shell.id).trim()}`);
  });
  assert.deepEqual(errors, []);
  await ctx.close();
  ah.tmux('kill-window', '-t', shell.id);
});

test('desktop: a split that waits doesn’t take away the words you’ve begun since for another session', { skip, timeout: 60_000 }, async () => {
  await say(ah, login.uid, 'Read the login code');
  const { ctx, page, errors, come } = await without();
  await page.evaluate(() => localStorage.setItem('ah.view', 'gui'));
  await page.reload();
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
  await until(async () => /login redirect/.test(await shows(page)), 10_000, 'the session');
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+Shift+\\');
  await coming(page).waitFor({ timeout: 3000 });
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.getByRole('menuitem', { name: 'Send to…' }).click();
  const words = page.getByPlaceholder('Write what to send.');
  await words.fill('Look at the login code');
  come();
  await page.waitForTimeout(1500);
  assert.equal(await words.inputValue().catch(() => 'gone'), 'Look at the login code');
  assert.equal(await onScreen(page), 0);
  assert.match(await coming(page).last().innerText(), /once what you began here is sent or closed/);
  await words.fill('');
  await page.locator('dialog[open]').getByRole('button', { name: 'Cancel' }).click();
  await page.locator('.ws-root > .pane').nth(1).waitFor({ timeout: 5000 });
  await coming(page).first().waitFor({ state: 'detached', timeout: 3000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a split that waits doesn’t take away an answer half given since', { skip, timeout: 60_000 }, async () => {
  const asking = await asks();
  const { ctx, page, errors, come } = await without({ port: asking.host.port });
  try {
    await page.evaluate(() => localStorage.setItem('ah.view', 'gui'));
    await page.reload();
    await page.locator('.side-session').first().click();
    const row = page.locator('.gui .ask-panel .ask-row', { hasText: 'Olives' });
    await row.waitFor({ timeout: 20_000 });
    await page.waitForTimeout(800);
    await page.keyboard.press('Control+Shift+\\');
    await coming(page).waitFor({ timeout: 3000 });
    await row.click();
    await page.locator('.ask-row.on', { hasText: 'Olives' }).waitFor({ timeout: 5000 });
    come();
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('.ask-row.on', { hasText: 'Olives' }).count(), 1, 'your pick');
    assert.equal(await onScreen(page), 0);
    // Taken back, nothing is lost any more.
    await row.click();
    await page.locator('.ws-root > .pane').nth(1).waitFor({ timeout: 5000 });
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
    await cleanup(asking.host);
  }
});

test('desktop: a workspace that holds a split isn’t gone to before its panes can be drawn, and not while you’ve gone on writing here', { skip, timeout: 90_000 }, async () => {
  // Workspace 2 holds a split; the page closes in workspace 1, on one session.
  const first = await desktop();
  await first.page.locator('.side-session', { hasText: 'Ship the parser' }).click();
  await first.page.keyboard.press('Alt+2');
  await first.page.waitForTimeout(400);
  await splitTwo(first.page);
  await first.page.keyboard.press('Alt+1');
  await until(async () => (await onScreen(first.page)) === 0, 5000, 'workspace 1');
  await first.page.waitForTimeout(400);
  const storageState = await first.ctx.storageState();
  await first.ctx.close();
  const number = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('ah.workspaces.v1') ?? '{"current":1}').current);
  for (const writes of ['', 'in its terminal', 'in its message box']) {
    // A conversation, where it's to be written in.
    if (writes.includes('box')) await say(ah, parser.uid, 'Read the grammar');
    const { ctx, page, errors, come } = await without({ storageState });
    if (writes.includes('box')) {
      await page.evaluate(() => localStorage.setItem('ah.view', 'gui'));
      await page.reload();
    }
    await page.locator('.side-session', { hasText: 'Ship the parser' }).click();
    await until(async () => /Ship the parser/.test(await shows(page)), 10_000, 'the session');
    await page.waitForTimeout(600);
    await page.keyboard.press('Alt+2');
    await coming(page).waitFor({ timeout: 3000 });
    assert.match(await coming(page).innerText(), /Opening workspace 2…/);
    assert.equal(await number(page), 1, 'still in workspace 1');
    assert.match(await shows(page), /Ship the parser/);
    if (writes) {
      const box = page.getByRole('textbox', { name: 'Message', exact: true });
      const terminal = page.locator('main .xterm-helper-textarea');
      if (writes.includes('box')) await box.click();
      else await terminal.evaluate((el: HTMLElement) => el.focus());
      await page.keyboard.type('Rename it');
      come();
      const ready = page.locator('.toast', { hasText: 'Workspace 2 is ready' });
      await ready.waitFor({ timeout: 5000 });
      assert.equal(await number(page), 1, 'not taken away from what you write');
      assert.equal(await (writes.includes('box') ? box : terminal).evaluate((el) => el === document.activeElement), true, `the keyboard ${writes}`);
      if (writes.includes('box')) {
        await page.keyboard.type(' too');
        assert.equal(await box.inputValue(), 'Rename it too');
        await box.fill('');
      } else await page.keyboard.press('Enter'); // nothing left in its line for the next round
      await ready.getByRole('button', { name: 'Open' }).click();
    } else come();
    await page.locator('.ws-root > .pane').nth(1).waitFor();
    assert.equal(await number(page), 2);
    assert.deepEqual((await panes(page)).map((p) => p.title), ['Fix the login redirect', 'Write the release notes']);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('desktop: the panes’ code missing also right after the reload for it leaves you a session, never “Something broke”: with a split saved, and for one asked for', { skip, timeout: 90_000 }, async () => {
  const first = await desktop();
  await splitTwo(first.page);
  await first.page.waitForTimeout(400);
  const saved = await first.ctx.storageState();
  await first.ctx.close();
  for (const storageState of [saved, undefined]) {
    const { ctx, page, loads } = await without({ storageState, gone: true });
    if (!storageState) {
      await page.locator('.side-session', { hasText: 'Fix the login redirect' }).click();
      await until(async () => /login redirect/.test(await shows(page)), 10_000, 'the session');
      await page.waitForTimeout(500);
      await page.keyboard.press('Control+Shift+\\');
    }
    await until(async () => loads() === 2, 15_000, 'the reload for the new build');
    if (!storageState) {
      await until(async () => /login redirect/.test(await shows(page)), 10_000, 'the session again');
      await page.waitForTimeout(500);
      await page.keyboard.press('Control+Shift+\\');
    }
    const said = page.locator('.toast', { hasText: 'Couldn’t open the split' });
    await said.waitFor({ timeout: 15_000 });
    assert.match(await said.innerText(), /part of this page is missing/);
    assert.match(await shows(page), /Fix the login redirect/, 'a session of the split');
    assert.equal(await page.getByText('Something broke').count(), 0);
    assert.equal(await onScreen(page), 0);
    assert.equal(loads(), 2, 'not loaded again and again');
    // What was saved still is: once the code can come, the split is back.
    if (storageState) assert.match(await page.evaluate(() => JSON.stringify({ ...localStorage })), /\\"type\\":\\"split\\"/);
    await ctx.close();
  }
});
