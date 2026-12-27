// Spaces in the real page (web/Inbox.tsx's menu, web/SpaceDialogs.tsx, web/SpacePortal.tsx,
// web/SpacesSettings.tsx) against a real host (docs/spec/17-spaces.md, spaces 3): the menu lists
// only made Spaces (a repository is a project) and Not in a Space; New Space attaches a project,
// whose session joins it; its page shows its sessions first (Sessions · Notes, no Chief pitch)
// and its own menu in the header starts a Chief of Staff in the Space's own folder, opens its
// Files, and its settings (projects, preferences and memory); Move to Space; Remove, said
// before it's done; Settings → Spaces puts it back. A phone's menus are action sheets with the
// same entries. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed, transcriptOf } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, name) });
}

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

const list = async () => (await http(ah, 'GET', '/api/spaces')).json();

const windowsNow = async () => (await http(ah, 'GET', '/api/state')).json().windows as Array<{ uid: string; title: string; space?: string; cwd: string; supervision?: { role?: string; space?: string; managedBy?: string } }>;

test('desktop: only made Spaces in the menu; New Space with a project; its portal starts a Chief in its folder; Move to Space; Remove and Restore', { skip, timeout: 180_000 }, async () => {
  // A session in a repository: a project, never a Space, so it's in none.
  const notes = await launch(ah, 'claude', ah.project, 'Release notes');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });

  const title = page.locator('button.title-pick');
  await title.click();
  const menu = page.getByRole('menu', { name: 'Show sessions from' });
  await menu.getByRole('menuitemradio', { name: 'All sessions' }).waitFor();
  await menu.getByRole('menuitemradio', { name: 'Not in a Space' }).waitFor();
  assert.equal(await menu.getByRole('menuitemradio', { name: 'proj' }).count(), 0, 'a repository is no Space');
  await shot(page, 'spaces-1-menu.png');
  await menu.getByRole('menuitem', { name: 'New Space…' }).click();

  const made = page.locator('dialog.space-dialog');
  await made.getByRole('heading', { name: 'New Space' }).waitFor();
  await made.getByRole('textbox', { name: 'Name' }).fill('Release');
  await made.getByRole('combobox', { name: 'Attach a project' }).selectOption({ label: `proj — ${ah.project.replace(join(ah.dir, 'home'), '~')}` });
  await made.locator('.space-project-list li', { hasText: 'proj' }).waitFor();
  await made.getByRole('textbox', { name: 'Preferences' }).fill('# Release\n\nShip it weekly. Short answers.');
  await shot(page, 'spaces-2-new.png');
  await made.getByRole('button', { name: /Create Space/ }).click();
  // Shown at once, with the repository's session in it.
  await title.filter({ hasText: 'Release' }).waitFor();
  const dir = join(ah.dir, 'home', 'spaces', 'Release');
  assert.equal(readFileSync(join(dir, 'AGENTS.md'), 'utf8'), '# Release\n\nShip it weekly. Short answers.');
  await until(async () => (await windowsNow()).find((w) => w.uid === notes.uid)?.space === 'Release', 8000, "the project's session is in the Space");

  // Its sessions first: a Sessions · Notes switch over them, no folder bar and no Chief pitch.
  const tabs = page.getByRole('tablist', { name: 'Release: sessions or notes' });
  await tabs.getByRole('tab', { name: /Sessions/ }).waitFor();
  assert.equal(await page.locator('.space-chief-strip').count(), 0, 'no Chief card without a Chief');
  await shot(page, 'spaces-3-portal.png');
  // Its own menu, in the header: its folder, its tools, a Chief, its settings.
  const spaceButton = page.getByRole('button', { name: 'Release Space' });
  const spaceMenu = page.getByRole('menu', { name: 'Release Space' });
  await spaceButton.click();
  await spaceMenu.getByText('~/spaces/Release').waitFor();
  for (const name of ['Files', 'Knowledge', 'Context', 'New note', 'Start Chief of Staff…', 'Space settings…']) await spaceMenu.getByRole('menuitem', { name }).waitFor();
  await shot(page, 'spaces-3b-space-menu.png');
  await spaceMenu.getByRole('menuitem', { name: 'Files' }).click();
  const files = page.locator('dialog.space-tool-sheet[open]', { has: page.getByRole('heading', { name: 'Release · Files' }) });
  await files.waitFor();
  await shot(page, 'spaces-3c-files.png');
  await files.getByRole('button', { name: 'Done' }).click();
  await files.waitFor({ state: 'detached' });
  // Its tasks: one field until there's something in it, then how urgent; a state is a word with a menu.
  await spaceButton.click();
  await spaceMenu.getByRole('menuitem', { name: 'Tasks' }).click();
  const tasks = page.locator('dialog.space-tool-sheet[open]', { has: page.getByRole('heading', { name: /^Release · Tasks/ }) });
  const line = tasks.getByRole('textbox', { name: 'New task title' });
  await line.waitFor();
  assert.equal(await tasks.locator('form').locator('select, button').count(), 0, 'one field at rest');
  await line.fill('Write the changelog');
  await tasks.getByRole('combobox', { name: 'Task priority' }).selectOption({ label: 'P0 Urgent' });
  await tasks.getByRole('button', { name: 'Add task' }).click();
  const task = tasks.locator('.space-task-row', { hasText: 'Write the changelog' });
  await task.getByText('Urgent').waitFor();
  assert.equal(await line.evaluate((e) => e === document.activeElement), true, 'ready for the next one');
  assert.equal(await tasks.locator('form').locator('select, button').count(), 0, 'one field again');
  await task.getByRole('button', { name: 'Write the changelog: To do' }).click();
  await page.getByRole('menuitemradio', { name: 'In progress' }).click();
  await task.getByRole('button', { name: 'Write the changelog: In progress' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await task.waitFor({ state: 'detached' });
  await tasks.getByRole('button', { name: 'Done' }).click();
  await tasks.waitFor({ state: 'detached' });
  await spaceButton.click();
  await spaceMenu.getByRole('menuitem', { name: 'Start Chief of Staff…' }).click();
  const start = page.locator('dialog.space-dialog', { has: page.getByRole('heading', { name: 'Start Chief of Staff' }) });
  await start.waitFor();
  assert.equal(await start.getByRole('checkbox', { name: /Supervise .* existing/ }).count(), 0, 'nothing to adopt: the Chief owns its Space');
  await shot(page, 'spaces-4-start-chief.png');
  await start.getByRole('button', { name: 'Start Chief of Staff' }).click();
  await until(async () => (await windowsNow()).some((w) => w.supervision?.role === 'chief' && w.space === 'Release'), 15000, 'a Chief in the Space');
  const chief = (await windowsNow()).find((w) => w.supervision?.role === 'chief')!;
  assert.equal(chief.cwd, '~/spaces/Release', "in the Space's own folder");
  assert.equal(chief.supervision?.space, 'Release');
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('.space-chief-grid').waitFor();
  // The session already there is its worker, with no Adopt to press.
  await until(async () => (await windowsNow()).find((w) => w.uid === notes.uid)?.supervision?.managedBy === chief.uid, 8000, "the Space's session is the Chief's");
  await page.locator('.space-chief-card .sub', { hasText: '1 worker' }).waitFor();
  await page.locator('.space-chief-workers .worker-chip', { hasText: 'Release notes' }).waitFor();
  assert.equal(await page.locator('.space-chief-card').getByRole('button', { name: /Adopt/ }).count(), 0, 'no Adopt');
  await shot(page, 'spaces-5-portal-chief.png');
  // The Chief's box is the session's (the app's ChiefComposer): a long paste is a chip, and Send says whom it's for.
  const chiefBox = page.locator('.space-chief-card').getByRole('form', { name: 'Message composer' });
  const chiefField = chiefBox.getByRole('textbox', { name: 'Message', exact: true });
  await chiefField.evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/plain', Array.from({ length: 10 }, (_, i) => `release note line ${i + 1}`).join('\n'));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await chiefBox.locator('.snippet.pill[data-kind="paste"]').waitFor();
  await chiefField.fill('Fold these into the changelog');
  const toChief = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/api/sessions/${chief.uid}/send`));
  await chiefBox.getByRole('button', { name: /^(Send to|Queue for) / }).click();
  assert.match((await toChief).postDataJSON().text, /^release note line 1\n[\s\S]*release note line 10\n\nFold these into the changelog$/);
  await page.locator('.toast', { hasText: /^(Sent to|Queued for) / }).first().waitFor();
  await spaceButton.click();
  await spaceMenu.getByRole('menuitem', { name: 'Another Chief of Staff…' }).waitFor();
  await page.keyboard.press('Escape');

  // Space settings, from its menu: its projects, preferences and memory, written on the host.
  await title.click();
  await menu.getByRole('menuitemradio', { name: /Release/ }).locator('.menu-item-detail', { hasText: 'proj' }).waitFor();
  assert.equal(await menu.getByRole('menuitem', { name: 'Space settings…' }).count(), 0, "the title's menu only switches");
  await page.keyboard.press('Escape');
  await spaceButton.click();
  await spaceMenu.getByRole('menuitem', { name: 'Space settings…' }).click();
  const settings = page.locator('dialog.space-dialog');
  await settings.getByRole('heading', { name: 'Release' }).waitFor();
  await settings.locator('.space-project-list li', { hasText: 'proj' }).waitFor();
  // One short page: preferences, memory and Remove have their own, a press away and back.
  assert.equal(await settings.getByRole('textbox', { name: 'Preferences' }).count(), 0);
  const whole = (await settings.boundingBox())!;
  assert.ok(whole.y >= 24 && whole.y + whole.height <= page.viewportSize()!.height - 24, `clear of the window's edges: ${JSON.stringify(whole)}`);
  await settings.getByRole('button', { name: 'Preferences' }).click();
  await settings.getByRole('heading', { name: 'Preferences' }).waitFor();
  const prefs = settings.getByRole('textbox', { name: 'Preferences' });
  await until(async () => (await prefs.inputValue()).startsWith('# Release'), 8000, 'preferences loaded');
  await prefs.fill('# Release\n\nShip it weekly. Short answers. Changelog first.');
  await settings.getByRole('button', { name: 'Save preferences' }).click();
  await settings.getByRole('status').filter({ hasText: 'Saved' }).waitFor();
  assert.match(readFileSync(join(dir, 'AGENTS.md'), 'utf8'), /Changelog first\./);
  // The dialog's small forms are rows: a field and its button side by side.
  const back = settings.getByRole('button', { name: 'Back to Release' });
  for (const [field, button] of [['Name', 'Rename'], ['New memory file', 'Add']] as const) {
    if (field === 'Name') await back.click();
    else await settings.getByRole('button', { name: /^Memory/ }).click();
    const f = await settings.getByRole('textbox', { name: field }).boundingBox();
    const b = await settings.getByRole('button', { name: button, exact: true }).boundingBox();
    assert.ok(f && b && f.height > 24 && f.height < 60 && b.x >= f.x + f.width && b.y < f.y + f.height, `${field}: ${JSON.stringify([f, b])}`);
  }
  await settings.getByRole('textbox', { name: 'New memory file' }).fill('decisions');
  await settings.getByRole('button', { name: 'Add' }).click();
  await settings.locator('.space-memory summary', { hasText: 'decisions.md' }).click();
  await settings.getByRole('textbox', { name: 'decisions.md' }).fill('# Decisions\n\n- Tuesdays.');
  await settings.locator('.space-memory', { hasText: 'decisions.md' }).getByRole('button', { name: 'Save' }).click();
  await until(() => existsSync(join(dir, 'memory', 'decisions.md')) && readFileSync(join(dir, 'memory', 'decisions.md'), 'utf8').includes('Tuesdays'), 8000, 'memory written');
  await shot(page, 'spaces-6-settings.png');
  await page.keyboard.press('Escape');

  // Move to Space…: out of every Space, though its project is attached.
  await page.goto(`http://localhost:${ah.port}/#${notes.uid}`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.getByRole('menuitem', { name: /Move to Space/ }).click();
  const move = page.locator('dialog.space-dialog', { has: page.getByRole('heading', { name: 'Move to Space' }) });
  await move.getByRole('menuitemradio', { name: /^Release/ }).waitFor();
  await shot(page, 'spaces-7-move.png');
  await move.getByRole('menuitemradio', { name: /No Space/ }).click();
  await until(async () => !(await windowsNow()).find((w) => w.uid === notes.uid)?.space, 8000, 'in no Space');

  // Remove: refused while its Chief works in its folder; then, said first, off the menu, archived.
  await http(ah, 'POST', `/api/sessions/${chief.uid}/terminate`);
  await until(async () => !(await windowsNow()).some((w) => w.uid === chief.uid), 15000, 'the Chief ended');
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await spaceButton.click();
  await spaceMenu.getByRole('menuitem', { name: 'Space settings…' }).click();
  await settings.getByRole('button', { name: 'Remove', exact: true }).click();
  await settings.getByText(/Its projects aren't touched/).waitFor();
  await shot(page, 'spaces-8-remove.png');
  await settings.getByRole('button', { name: 'Remove Release' }).click();
  await title.filter({ hasText: 'Inbox' }).waitFor();
  assert.ok(!existsSync(dir));
  assert.equal((await list()).removed[0]?.name, 'Release');
  await title.click();
  assert.equal(await menu.getByRole('menuitemradio', { name: /Release/ }).count(), 0);
  await page.keyboard.press('Escape');

  // Settings → Spaces: Restore.
  await page.goto(`http://localhost:${ah.port}/#settings/spaces`, { waitUntil: 'networkidle' });
  const row = page.locator('.sec-card', { hasText: 'Removed' }).locator('li', { hasText: 'Release' });
  await row.waitFor();
  await row.getByRole('button', { name: 'Restore' }).click();
  await page.locator('.sec-card', { hasText: 'Removed' }).waitFor({ state: 'detached' });
  assert.ok(existsSync(join(dir, 'memory', 'decisions.md')), 'back with its memory');
  assert.deepEqual((await list()).spaces.find((x: any) => x.name === 'Release')?.projects?.length, 1, 'and its project');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: the menu is an action sheet with the Spaces and New Space…; a Space's sessions come first, its menu an action sheet", { skip, timeout: 90_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('button.title-pick').tap();
  const sheet = page.getByRole('menu', { name: 'Show sessions from' });
  await sheet.getByRole('menuitemradio', { name: /Release/ }).waitFor();
  await sheet.getByRole('menuitem', { name: 'New Space…' }).waitFor();
  await shot(page, 'spaces-9-phone-menu.png');
  await sheet.getByRole('menuitemradio', { name: /Release/ }).tap();
  await page.locator('button.title-pick', { hasText: 'Release' }).waitFor();
  // The switch near the top, the sessions right under it; the Space's things in its menu.
  const tabs = page.getByRole('tablist', { name: 'Release: sessions or notes' });
  await tabs.waitFor();
  const box = await tabs.boundingBox();
  assert.ok(box && box.y + box.height < 844 * 0.4, `Sessions · Notes near the top (${box?.y})`);
  assert.equal(await page.locator('.space-chief-strip').count(), 0, 'no Chief card without a Chief');
  await shot(page, 'spaces-10-phone-portal.png');
  await page.getByRole('button', { name: 'Release Space' }).tap();
  const spaceSheet = page.getByRole('menu', { name: 'Release Space' });
  for (const name of ['Files', 'Start Chief of Staff…', 'Space settings…']) await spaceSheet.getByRole('menuitem', { name }).waitFor();
  await shot(page, 'spaces-11-phone-space-menu.png');
  await spaceSheet.getByRole('menuitem', { name: 'Files' }).tap();
  await page.locator('dialog.space-tool-sheet[open]').waitFor();
  await shot(page, 'spaces-12-phone-files.png');
  await page.locator('dialog.space-tool-sheet[open]').getByRole('button', { name: 'Close' }).tap();
  await page.locator('dialog.space-tool-sheet[open]').waitFor({ state: 'detached' });
  // A menu opened in a sheet is over it, and can be pressed.
  await page.getByRole('button', { name: 'Release Space' }).tap();
  await spaceSheet.getByRole('menuitem', { name: 'Tasks' }).tap();
  const tasks = page.locator('dialog.space-tool-sheet[open]');
  await tasks.getByRole('textbox', { name: 'New task title' }).fill('Read the notes');
  await tasks.getByRole('button', { name: 'Add task' }).tap();
  await tasks.getByRole('button', { name: 'Read the notes: To do' }).tap();
  await shot(page, 'spaces-13-phone-task-state.png');
  await page.getByRole('menuitemradio', { name: 'Done' }).tap();
  await tasks.getByRole('button', { name: 'Read the notes: Done' }).tap();
  await page.getByRole('menuitem', { name: 'Delete' }).tap();
  await tasks.locator('.space-task-row').waitFor({ state: 'detached' });
  // A long name without a space wraps: what you can do to the task stays on the screen.
  const long = 'quarterly-customer-migration-rehearsal-for-every-region-2026';
  await tasks.getByRole('textbox', { name: 'New task title' }).fill(long);
  await tasks.getByRole('button', { name: 'Add task' }).tap();
  const state = (await tasks.getByRole('button', { name: `${long}: To do` }).boundingBox())!;
  assert.ok(state.x >= 0 && state.x + state.width <= 390, `its state is in view (${state.x}+${state.width})`);
  assert.equal(await tasks.locator('.space-tool-body').evaluate((e) => e.scrollWidth - e.clientWidth), 0, 'nothing to scroll sideways');
  await ctx.close();
});

test("desktop: Send to Chief says what the host says: no answer and maybe sent keep the same hand-off (sent again only when asked), not sent, sent", { skip, timeout: 120_000 }, async () => {
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: 'Brief' } })).status, 201);
  const dir = join(ah.dir, 'home', 'spaces', 'Brief');
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: dir, label: 'Brief Chief', space: 'Brief', supervision: { role: 'chief', space: 'Brief' } } });
  assert.equal(made.status, 201, made.body);
  const { hostname } = (await http(ah, 'GET', '/api/state')).json();
  const noteId = randomUUID();
  const put = await http(ah, 'PUT', `/api/notes/${noteId}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'Ship plan', markdown: '# Ship plan\n\n- cut the branch', project: { host: hostname, path: dir } } });
  assert.equal(put.status, 201, put.body);

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  // The host's answers, one per hand-off asked for: the first never comes back.
  const answers: string[] = ['lost', 'failed', 'uncertain', 'delivered'];
  const asked: Array<{ id: string; resend?: boolean }> = [];
  await page.route('**/api/notes/handoffs', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON();
    asked.push({ id: body.id, resend: body.resend });
    const outcome = answers.shift()!;
    if (outcome === 'lost') return route.abort('connectionreset');
    await route.fulfill({ json: { id: body.id, noteId, revision: 1, target: body.target, outcome, queueId: null, resumed: false, error: outcome === 'failed' ? 'no such session' : null, replay: false, at: Date.now() / 1000 } });
  });
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('button.title-pick').click();
  await page.getByRole('menu', { name: 'Show sessions from' }).getByRole('menuitemradio', { name: /Brief/ }).click();
  await page.getByRole('tablist', { name: 'Brief: sessions or notes' }).getByRole('tab', { name: /Notes/ }).click();
  // The row's own button, as the app's: Send to the Space's Chief.
  const send = page.locator('.space-notes-list li', { hasText: 'Ship plan' }).getByRole('button', { name: 'Send Ship plan to Brief Chief' });
  const toast = page.locator('.toast');

  // No answer: said, and pressed again it's the same hand-off (the host never delivers one twice).
  await send.click();
  await toast.waitFor();
  assert.equal(await toast.filter({ hasText: /^Sent/ }).count(), 0);
  await toast.waitFor({ state: 'detached', timeout: 10_000 });

  // Failed: said, and not recorded as sent.
  await send.click();
  await toast.filter({ hasText: /didn.t reach Brief Chief: no such session/ }).waitFor();
  assert.equal(await toast.filter({ hasText: /^Sent/ }).count(), 0);
  await toast.waitFor({ state: 'detached', timeout: 10_000 });

  // Uncertain: the host can't tell; sent again only when you say so, as the same hand-off.
  await send.click();
  const unsure = page.getByRole('dialog').filter({ hasText: /may have reached Brief Chief/ });
  await unsure.waitFor();
  await unsure.getByRole('button', { name: 'Send again' }).click();
  await toast.filter({ hasText: 'Sent "Ship plan" to Brief Chief' }).waitFor();
  assert.equal(asked.length, 4);
  assert.equal(asked[1].id, asked[0].id, 'after an answer that never came, the same hand-off');
  assert.equal(asked[1].resend, undefined, 'not sent again on its own');
  assert.notEqual(asked[2].id, asked[1].id, 'a new hand-off after one that failed');
  assert.deepEqual(asked[3], { id: asked[2].id, resend: true }, 'the same hand-off, sent again on purpose');
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** A Space with a Chief and a note in it, made on the host as another device would. */
async function seedSpace(name: string, note: { title: string; markdown: string }) {
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name } })).status, 201);
  const dir = join(ah.dir, 'home', 'spaces', name);
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: dir, label: `${name} Chief`, space: name, supervision: { role: 'chief', space: name } } });
  assert.equal(made.status, 201, made.body);
  const { hostname } = (await http(ah, 'GET', '/api/state')).json();
  const id = randomUUID();
  const put = await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), ...note, project: { host: hostname, path: dir } } });
  assert.equal(put.status, 201, put.body);
  return { dir, id, hostname };
}

const hostNote = async (id: string) => ((await http(ah, 'GET', '/api/notes?since=0')).json().notes as Array<{ id: string; markdown: string; revision: number; sessions?: Array<{ title: string }> }>).find((n) => n.id === id)!;

test("desktop: a Space's notes are the notes editor (lists go on, its sync, a conflict to settle), and a row sends to the Chief or promotes", { skip, timeout: 150_000 }, async () => {
  const { dir, id } = await seedSpace('Specs', { title: '', markdown: '# Spec one\n\n- first' });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const handed: Array<{ text: string }> = [];
  await page.route('**/api/notes/handoffs', async (route) => {
    if (route.request().method() === 'POST') handed.push(route.request().postDataJSON());
    await route.continue();
  });
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('button.title-pick').click();
  await page.getByRole('menu', { name: 'Show sessions from' }).getByRole('menuitemradio', { name: /Specs/ }).click();
  await page.getByRole('tablist', { name: 'Specs: sessions or notes' }).getByRole('tab', { name: /Notes/ }).click();

  // The row: its name, and what it does from there (as the app's: send to the Chief, promote).
  const row = page.locator('.space-notes-list li', { hasText: 'Spec one' });
  await row.waitFor();
  await row.getByRole('button', { name: 'Send Spec one to Specs Chief' }).waitFor();
  await row.getByRole('button', { name: 'Promote Spec one to Space Knowledge' }).waitFor();

  // The editor beside it is the Notes page's: a list goes on with Return; the host has it.
  const text = page.getByRole('textbox', { name: 'Note', exact: true });
  await text.waitFor();
  await text.click();
  await text.press('Control+End');
  await text.press('Enter');
  await text.pressSequentially('second');
  assert.equal(await text.inputValue(), '# Spec one\n\n- first\n- second');
  await until(async () => (await hostNote(id)).markdown.endsWith('- second'), 10_000, 'the edit on the host');
  await page.locator('.note-foot .note-sync', { hasText: /^Saved$/ }).waitFor();
  await shot(page, 'spaces-13-notes-editor.png');

  // Changed on another device while this one couldn't reach the host: both kept, asked.
  await page.route('**/api/notes/**', (r) => (r.request().url().includes('/handoffs') ? r.fallback() : r.abort()));
  await text.press('Control+End');
  await text.pressSequentially(' (laptop)');
  await page.waitForTimeout(1600);
  const theirs = await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: (await hostNote(id)).revision, writeId: randomUUID(), title: '', markdown: '# Spec one\n\n- first\n- second (phone)', project: { host: (await http(ah, 'GET', '/api/state')).json().hostname, path: dir } } });
  assert.equal(theirs.status, 200, theirs.body);
  await page.unroute('**/api/notes/**');
  const banner = page.locator('.space-notes-pane .note-conflict');
  await banner.waitFor({ timeout: 15_000 });
  await shot(page, 'spaces-14-notes-conflict.png');
  await banner.getByRole('button', { name: 'Keep theirs' }).click();
  await banner.waitFor({ state: 'detached' });
  assert.equal(await text.inputValue(), '# Spec one\n\n- first\n- second (phone)');

  // From the row: Promote writes it into the Space's memory; the crown hands it to the Chief.
  await row.getByRole('button', { name: 'Promote Spec one to Space Knowledge' }).click();
  await page.locator('.toast', { hasText: /Promoted to Space memory/ }).waitFor();
  await row.getByRole('button', { name: 'Send Spec one to Specs Chief' }).click();
  await page.locator('.toast', { hasText: 'Sent "Spec one" to Specs Chief' }).waitFor();
  // Where it went, on the row as on the Notes page.
  await row.locator('.note-went', { hasText: 'Specs Chief' }).waitFor();
  assert.equal(handed.at(-1)?.text, '# Spec one\n\n- first\n- second (phone)');

  // Too long to type: it goes to the Chief as a file of it, as Send to… sends one.
  const long = await http(ah, 'PUT', `/api/notes/${randomUUID()}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'Long spec', markdown: `# Long spec\n\n${'word '.repeat(7000)}`, project: { host: (await http(ah, 'GET', '/api/state')).json().hostname, path: dir } } });
  assert.equal(long.status, 201, long.body);
  const longRow = page.locator('.space-notes-list li', { hasText: 'Long spec' });
  await longRow.getByRole('button', { name: 'Send Long spec to Specs Chief' }).click();
  // (Queued while the Chief still works on the first.)
  await page.locator('.toast', { hasText: /^(Sent "Long spec" to|Queued "Long spec" for) Specs Chief/ }).waitFor({ timeout: 30_000 });
  assert.match(handed.at(-1)!.text, /long-spec\.md Long spec$/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: a Space's note opens as a note, and Back comes back to the Space's notes", { skip, timeout: 90_000 }, async () => {
  const { id } = await seedSpace('Briefs', { title: 'Kickoff', markdown: 'Agenda' });
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('button.title-pick').click();
  await page.getByRole('menu', { name: 'Show sessions from' }).getByRole('menuitemradio', { name: /Briefs/ }).click();
  const tabs = page.getByRole('tablist', { name: 'Briefs: sessions or notes' });
  await tabs.getByRole('tab', { name: /Notes/ }).click();
  await page.locator('.space-notes-list li', { hasText: 'Kickoff' }).getByRole('button', { name: /Kickoff/ }).first().click();
  const text = page.getByRole('textbox', { name: 'Note', exact: true });
  await text.waitFor();
  assert.equal(await text.inputValue(), 'Agenda');
  assert.match(page.url(), new RegExp(`#notes/${id}$`));
  await shot(page, 'spaces-15-phone-note.png');
  await page.locator('.note-bar').getByRole('button', { name: 'Back' }).click();
  await tabs.getByRole('tab', { name: /Notes/, selected: true }).waitFor();
  await page.locator('.space-notes-list li', { hasText: 'Kickoff' }).waitFor();
  await page.locator('button.title-pick', { hasText: 'Briefs' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a Space's files read in place (a Markdown artifact as a document), rows say when they changed, and say what they do: Send to its Chief, Copy Path", { skip, timeout: 120_000 }, async () => {
  const { dir } = await seedSpace('Docs', { title: 'Scratch', markdown: 'x' });
  mkdirSync(join(dir, 'artifacts'), { recursive: true });
  writeFileSync(join(dir, 'artifacts', 'report.md'), '# Quarterly report\n\nShipped **twelve** things.\n');
  await until(async () => (await windowsNow()).some((w) => w.title === 'Docs Chief'), 15_000, 'the Chief');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const sent: string[] = [];
  await page.route('**/api/sessions/*/send', async (route) => {
    sent.push(route.request().postDataJSON().text);
    await route.continue();
  });
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('button.title-pick').click();
  await page.getByRole('menu', { name: 'Show sessions from' }).getByRole('menuitemradio', { name: /Docs/ }).click();
  await page.getByRole('button', { name: 'Docs Space' }).click();
  await page.getByRole('menu', { name: 'Docs Space' }).getByRole('menuitem', { name: 'Files' }).click();
  const files = page.locator('dialog.space-tool-sheet[open]');
  await files.getByRole('button', { name: 'artifacts/' }).click();
  const row = files.locator('.fs-row', { hasText: 'report.md' });
  await row.waitFor();
  // Its size and when it changed, as the app's rows say.
  assert.match(await row.locator('.fs-size').innerText(), /^\d+ B · now$/);
  assert.equal(await files.getByRole('button', { name: 'Insert', exact: true }).count(), 0, 'no bare Insert that sends on its own');
  await shot(page, 'spaces-16-files.png');

  // Read in place: the document rendered, not its source in a <pre>.
  await row.locator('.fs-name').click();
  const preview = page.locator('dialog.file-preview');
  await preview.locator('h1', { hasText: 'Quarterly report' }).waitFor();
  await preview.locator('strong', { hasText: 'twelve' }).waitFor();
  await shot(page, 'spaces-17-file-preview.png');
  await preview.getByRole('button', { name: 'Close' }).click();
  await preview.waitFor({ state: 'detached' });
  // Escape closes the preview only: the Files sheet under it stays.
  await row.locator('.fs-name').click();
  await preview.locator('h1', { hasText: 'Quarterly report' }).waitFor();
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  assert.ok(await files.isVisible(), 'the Files sheet is still open');

  // Copy Path copies; Send to its Chief says where it went.
  await row.getByRole('button', { name: 'Copy path of report.md' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), join(dir, 'artifacts', 'report.md'));
  await row.getByRole('button', { name: 'Send report.md to Docs Chief' }).click();
  await page.locator('.toast', { hasText: /Sent .*report\.md to Docs Chief/ }).waitFor();
  assert.match(sent.at(-1) ?? '', /report\.md/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: a Space's file rows keep their names on screen; what they do is in each row's menu", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('button.title-pick').click();
  await page.getByRole('menu', { name: 'Show sessions from' }).getByRole('menuitemradio', { name: /Docs/ }).click();
  await page.getByRole('button', { name: 'Docs Space' }).click();
  await page.getByRole('menu', { name: 'Docs Space' }).getByRole('menuitem', { name: 'Files' }).click();
  const files = page.locator('dialog.space-tool-sheet[open]');
  await files.getByRole('button', { name: 'artifacts/' }).click();
  const row = files.locator('.fs-row', { hasText: 'report.md' });
  await row.waitFor();
  // Nothing wider than the screen: the sheet doesn't scroll sideways.
  assert.ok(await files.evaluate((d) => d.scrollWidth <= d.clientWidth + 1), 'no sideways scroll');
  const more = row.getByRole('button', { name: 'report.md: more' });
  const box = await more.boundingBox();
  assert.ok(box && box.x + box.width <= 390, `its menu on screen (${box?.x})`);
  await more.click();
  const menu = page.getByRole('menu', { name: 'report.md' });
  for (const name of ['Send to Docs Chief', 'Copy Path', 'Download']) await menu.getByRole('menuitem', { name }).waitFor();
  await shot(page, 'spaces-18-phone-file-menu.png');
  await ctx.close();
});

test("phone: a Space's note row held has the Space's own items too, swiped it offers Promote and Delete; New note has the keyboard within the tap", { skip, timeout: 90_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('button.title-pick').click();
  await page.getByRole('menu', { name: 'Show sessions from' }).getByRole('menuitemradio', { name: /Briefs/ }).click();
  await page.getByRole('tablist', { name: 'Briefs: sessions or notes' }).getByRole('tab', { name: /Notes/ }).click();
  const row = page.locator('.space-notes-list .note-row', { hasText: 'Kickoff' });
  await row.waitFor();
  const cdp = await ctx.newCDPSession(page);
  const b = (await row.boundingBox())!;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 60, y: b.y + b.height / 2, id: 1 }] });
  await page.waitForTimeout(650);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const menu = page.locator('.press-menu');
  await menu.waitFor();
  for (const name of ['Open', 'Send to Briefs Chief', 'Promote to Space Knowledge', 'Send to an agent…', 'Delete']) await menu.getByRole('menuitem', { name }).waitFor();
  await shot(page, 'spaces-19-phone-note-hold.png');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  const x0 = b.x + b.width - 30;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: b.y + b.height / 2, id: 1 }] });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 - (170 * i) / 12, y: b.y + b.height / 2, id: 1 }] });
    await page.waitForTimeout(20);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // Settled where it stays open.
  await page.waitForTimeout(400);
  const open = page.locator('.swipe.open');
  await open.getByRole('button', { name: 'Promote' }).waitFor();
  await open.getByRole('button', { name: 'Delete' }).waitFor();
  await shot(page, 'spaces-20-phone-note-swipe.png');
  await open.getByRole('button', { name: 'Promote' }).tap();
  await page.locator('.toast', { hasText: /Promoted to Space memory/ }).waitFor();

  // New note in the Space: typing has the focus when the tap is done.
  await page.evaluate(() => {
    const w = window as unknown as { focusAtTap: string[] };
    w.focusAtTap = [];
    window.addEventListener('click', () => w.focusAtTap.push((document.activeElement as HTMLElement | null)?.tagName ?? ''), { once: true });
  });
  await page.locator('.space-pane-head').getByRole('button', { name: 'New note' }).tap();
  assert.match((await page.evaluate(() => (window as unknown as { focusAtTap: string[] }).focusAtTap))[0], /^(INPUT|TEXTAREA)$/);
  await until(() => page.evaluate(() => document.activeElement?.classList.contains('note-text')), 5000, 'the new note has the keyboard');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: New note gets the keyboard on a slow phone too, and what you type goes in it', { skip, timeout: 90_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('button.title-pick').click();
  await page.getByRole('menu', { name: 'Show sessions from' }).getByRole('menuitemradio', { name: /Briefs/ }).click();
  await page.getByRole('tablist', { name: 'Briefs: sessions or notes' }).getByRole('tab', { name: /Notes/ }).click();
  const create = page.locator('.space-pane-head').getByRole('button', { name: 'New note' });
  await create.waitFor();
  // Slow enough that the note is drawn well after the page first looks for its field (350 ms).
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 12 });
  await create.tap();
  await until(() => page.evaluate(() => document.activeElement?.classList.contains('note-text')), 10_000, 'the new note has the keyboard');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await page.keyboard.type('Typed right away');
  assert.equal(await page.locator('.note-text').inputValue(), 'Typed right away');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a Space name of 64 letters without a break is read whole wherever you choose or see it', { skip, timeout: 90_000 }, async () => {
  const long = 'Benachrichtigungseinstellungssynchronisationsdienstkonfiguration';
  assert.equal(long.length, 64, 'the longest name a Space can have');
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: long } })).status, 201);
  const { uid } = await launch(ah, 'claude', ah.project, 'Somewhere to move');
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  /** The name in `box`: no letter past the edge of what it's on, and nothing over its row's check mark. */
  const whole = async (what: string, box: string) => {
    const row = page.locator(box, { hasText: long }).first();
    await row.waitFor();
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || Number(a.effect?.getComputedTiming().endTime) === Infinity), null, { timeout: 5000 });
    const at = await row.evaluate((el, name) => {
      const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node = texts.nextNode();
      while (node && !node.textContent!.includes(name)) node = texts.nextNode();
      const range = document.createRange();
      range.selectNodeContents(node!);
      const words = range.getBoundingClientRect();
      const row = el.getBoundingClientRect();
      const cut = [];
      for (let up = node!.parentElement; up && up !== el; up = up.parentElement) if (getComputedStyle(up).overflowX !== 'visible' && up.scrollWidth > up.clientWidth + 1) cut.push(up.className);
      return { left: Math.round(words.left - row.left), past: Math.round(words.right - Math.min(row.right, innerWidth)), lines: Math.round(words.height), cut };
    }, long);
    assert.ok(at.past <= 0 && at.left >= 0 && !at.cut.length, `${what}: ${JSON.stringify(at)}`);
    await shot(page, `spaces-long-${what.replace(/\W+/g, '-')}.png`);
  };

  /** A new page each time: with only its # changed, the menu opened before would still lie over it. */
  const go = async (hash: string) => {
    await page.goto('about:blank');
    await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'networkidle' });
  };
  await go('#settings/spaces');
  await whole('Settings', '.worktrees li');

  await go('');
  await page.locator('button.title-pick').click();
  await whole('the Inbox menu', '[role="menuitemradio"]');

  await go('#new');
  await page.locator('.ns-set', { hasText: 'Space' }).first().click();
  await whole('New session', '.picker-row');

  await go(`#${uid}`);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Move to Space/ }).click();
  await whole('Move to Space', '.space-move-option');

  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a message to the Chief that looked lost, taken back with Edit: sent as it was, the Chief has it once', { skip, timeout: 120_000 }, async () => {
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: 'Harbour', projects: [] } })).status, 201);
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: '~/spaces/Harbour', label: 'Harbour chief', space: 'Harbour', autoSubscribe: false, supervision: { role: 'chief', space: 'Harbour' } } });
  assert.equal(made.status, 201, made.body);
  const { uid } = made.json();
  await say(ah, uid, 'hello');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('button.title-pick').click();
  await page.getByRole('menuitemradio', { name: /^Harbour/ }).click();
  const box = page.locator('.space-chief-card').getByRole('form', { name: 'Message composer' });
  const words = box.getByRole('textbox', { name: 'Message', exact: true });
  const ids: string[] = [];
  let cut = false;
  await page.route('**/api/**', async (route) => {
    const r = route.request();
    if (!cut && r.method() === 'POST' && r.url().endsWith(`/${uid}/send`)) {
      ids.push(r.postDataJSON().id);
      // The first gets there, and with its answer the line is gone.
      if (ids.length === 1) (cut = true), await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: r.postDataJSON() });
    }
    return cut ? route.abort('internetdisconnected') : route.continue();
  });
  await words.fill('count the boats');
  await words.press('Enter');
  await until(() => cut, 5000, 'on its way');
  await words.fill('and the buoys');
  const line = box.locator('.failed-draft', { hasText: 'count the boats' });
  await line.waitFor({ timeout: 30_000 });
  cut = false;
  await line.getByRole('button', { name: 'Edit' }).click();
  await until(async () => (await words.inputValue()) === 'count the boats', 5000, 'in the box');
  await words.press('Enter');
  await until(() => ids.length === 2, 10_000, 'sent');
  const times = async () => ((await transcriptOf(ah, uid))?.match(/Got: count the boats/g) ?? []).length;
  await until(async () => (await times()) > 1, 6000, '').catch(() => {});
  assert.deepEqual([await times(), ids[1] === ids[0]], [1, true], 'once, by its id');
  await ctx.close();
});
