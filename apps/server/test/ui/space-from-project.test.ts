// From a folder with sessions in it to a Space, in the real page (docs/spec/17-spaces.md, SPC-6):
// the sidebar says which of its blocks are Spaces and which are projects, as the API does; New
// Space makes a Space, wherever it's pressed, and never a session; a project becomes one with its
// sessions in it; asking again opens what's there; it's renamed from its settings; and the folder
// browser says where it is, what's above it and which folder its button takes.
// AH_SPACE_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed, windows } from '../fake-agents.ts';
import { chrome, shotsDir } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_SPACE_SHOTS');
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
/** A session in a repository, and two in a plain folder. */
let notes: string;
let uids: string[] = [];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  [ah, browser] = await Promise.all([startBed({}, { AH_DIST: dist }), chromium.launch({ executablePath: chrome })]);
  const atlas = join(ah.dir, 'files', 'atlas');
  mkdirSync(join(atlas, 'docs'), { recursive: true });
  notes = (await launch(ah, 'claude', ah.project, 'Release notes')).uid;
  for (const name of ['First', 'Second']) uids.push((await launch(ah, 'claude', atlas, name)).uid);
});
after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function open(uid: string) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'networkidle' });
  return { ctx, page, errors };
}

const spaces = async () => (await http(ah, 'GET', '/api/spaces')).json();
const sessions = async () => (await windows(ah)).map((w) => w.uid).sort();
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shots, name) });
};
/** The sidebar as it reads: each heading (the list's own says whose sessions they are), then the names of the blocks under it. */
const sidebar = (page: Page) =>
  page.locator('.sidebar').evaluate((el) => {
    const out: Record<string, string[]> = {};
    let at = '';
    for (const n of el.querySelectorAll('.side-pick-name, .projects-label > .grow, .side-block > .side-label')) {
      if (!n.classList.contains('side-label')) out[(at = n.textContent!)] = [];
      else (out[at] ??= []).push((n.querySelector('.side-space-btn, .grow') as HTMLElement).textContent!);
    }
    return out;
  });

test('a project with sessions is under Projects, and becomes a Space with them in it: no session started, the API agrees, asking again opens it, and it is renamed', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await open(notes);
  const before = await sessions();
  await page.locator('.side-block .side-label', { hasText: 'atlas' }).waitFor({ timeout: 20_000 });
  const said = await sidebar(page);
  assert.ok(said.Projects?.includes('atlas'), JSON.stringify(said));
  assert.deepEqual(said['All sessions'], [], 'no Space here');
  assert.deepEqual((await spaces()).spaces, []);
  await shot(page, 'space-1-projects.png');

  // New Space is a Space's form, from the sidebar and from its command.
  const dialog = page.locator('dialog.space-dialog[open]');
  await page.locator('.sidebar').getByRole('button', { name: 'New Space' }).click();
  await dialog.getByRole('heading', { name: 'New Space' }).waitFor();
  assert.equal(await page.getByRole('radiogroup', { name: 'Agent' }).count(), 0, 'not a session’s');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  // Over New session one Escape closes it, and leaves the page under it as it was; the next one closes that.
  const here = await page.evaluate(() => location.hash);
  await page.evaluate(() => { location.hash = '#new'; });
  await page.getByRole('radiogroup', { name: 'Agent' }).waitFor();
  await page.locator('.sidebar').getByRole('button', { name: 'New Space' }).click();
  await dialog.getByRole('heading', { name: 'New Space' }).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await page.getByRole('radiogroup', { name: 'Agent' }).count(), 1, 'New session is still there');
  await page.keyboard.press('Escape');
  await page.getByRole('radiogroup', { name: 'Agent' }).waitFor({ state: 'detached' });
  await page.evaluate((h) => { location.hash = h; }, here);

  // From the project itself: named after it, attached, and what will happen said.
  await page.locator('.side-block', { hasText: 'atlas' }).locator('.side-label').hover();
  await page.getByRole('button', { name: 'Make atlas a Space' }).click();
  assert.equal(await dialog.getByRole('textbox', { name: 'Name' }).inputValue(), 'atlas');
  await dialog.locator('.space-project-list li', { hasText: 'atlas' }).waitFor();
  await dialog.getByText('2 sessions running there join it').waitFor();
  await shot(page, 'space-2-make.png');
  await dialog.getByRole('button', { name: /Create Space/ }).click();
  await page.locator('button.title-pick', { hasText: 'atlas' }).waitFor();
  await until(async () => 'atlas' in (await sidebar(page)), 8000, 'the list is that Space’s now');
  assert.deepEqual(await sidebar(page), { atlas: [] }, 'its name once, and no other block');
  assert.equal(await page.locator('.sidebar .side-session').count(), 2);
  const made = (await spaces()).spaces;
  assert.deepEqual(made.map((s: any) => [s.name, s.live]), [['atlas', 2]]);
  assert.deepEqual(await sessions(), before, 'a Space, and no session of its own');
  await shot(page, 'space-3-made.png');

  // Pressed again, as someone who saw nothing happen would: what's there, not another one. With a Space chosen it's in its heading's menu.
  await page.locator('.sidebar .side-pick').click();
  await page.getByRole('menuitem', { name: 'New Space…' }).click();
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Atlas');
  await dialog.getByRole('button', { name: /Create Space/ }).click();
  await dialog.getByRole('alert').getByText(/already a Space called/).waitFor();
  await dialog.getByRole('button', { name: 'Open atlas' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.locator('button.title-pick', { hasText: 'atlas' }).waitFor();
  assert.equal((await spaces()).spaces.length, 1);
  assert.deepEqual(await sessions(), before);

  // Its name is in its settings.
  await page.getByRole('button', { name: 'atlas Space' }).click();
  await page.getByRole('menu', { name: 'atlas Space' }).getByRole('menuitem', { name: 'Space settings…' }).click();
  const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('אטלס');
  await dialog.getByRole('button', { name: 'Rename' }).click();
  await page.locator('button.title-pick', { hasText: 'אטלס' }).waitFor();
  await until(async () => 'אטלס' in (await sidebar(page)), 8000, 'in the sidebar too');
  assert.equal((await spaces()).spaces[0].live, 2);
  await shot(page, 'space-4-renamed.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a session in no Space: Move to Space offers to make one; a Space with no sessions is in the sidebar to start in', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await open(notes);
  await page.getByRole('button', { name: 'Session menu' }).or(page.getByRole('button', { name: 'More', exact: true })).first().click();
  await page.getByRole('menuitem', { name: /Move to Space/ }).click();
  const dialog = page.locator('dialog.space-dialog[open]');
  await dialog.getByRole('menuitem', { name: /New Space/ }).click();
  await dialog.getByRole('heading', { name: 'New Space' }).waitFor();
  const project = (await windows(ah)).find((w) => w.uid === notes).project;
  assert.equal(await dialog.getByRole('textbox', { name: 'Name' }).inputValue(), project, 'its project’s');
  await dialog.getByRole('button', { name: `Detach ${project}` }).click();
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Empty one');
  await dialog.getByRole('button', { name: /Create Space/ }).click();
  await until(async () => 'Empty one' in (await sidebar(page)), 8000, 'the list is the new Space’s');
  await page.locator('.sidebar').getByText('Nothing running in Empty one.').waitFor();
  // And in the whole list it stands with nothing in it.
  await page.locator('.sidebar .side-pick').click();
  await page.getByRole('menuitemradio', { name: /^All sessions/ }).click();
  await until(async () => (await sidebar(page))['All sessions']?.includes('Empty one'), 8000, 'there with nothing in it');
  await page.locator('.side-block', { hasText: 'Empty one' }).locator('.side-label').hover();
  await page.getByRole('button', { name: 'New session in Empty one' }).click();
  await page.getByRole('heading', { name: 'New session' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the folder browser: where it is, what is above, which folder its button takes; from a folder it cannot open, the ones it can', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await open(uids[0]);
  await page.locator('.sidebar').getByRole('button', { name: /^New session/ }).last().click();
  await page.getByRole('button', { name: /^in / }).click();
  await page.getByRole('button', { name: 'Choose a folder…' }).click();
  const sheet = page.locator('dialog[open]', { has: page.getByRole('heading', { name: 'Choose a folder' }) });
  await shot(page, 'folder-0.png');
  const here = sheet.getByRole('navigation', { name: 'Where you are' });
  await here.locator('[aria-current]', { hasText: 'atlas' }).waitFor();
  await sheet.getByRole('button', { name: 'Open docs' }).waitFor();
  await sheet.getByRole('button', { name: 'Use atlas', exact: true }).waitFor();
  await shot(page, 'folder-1.png');
  await sheet.getByRole('button', { name: 'Open docs' }).click();
  await sheet.getByRole('button', { name: 'Use docs', exact: true }).waitFor();
  await sheet.getByRole('button', { name: 'Up to atlas' }).click();
  await sheet.getByRole('button', { name: 'Up to files' }).click();
  await here.locator('[aria-current]', { hasText: 'files' }).waitFor();
  // The top of what it can open: nothing above, so the other places, and how to reach the rest.
  assert.equal(await sheet.getByRole('button', { name: /^Up to/ }).count(), 0);
  await sheet.getByText(/type its path/i).first().waitFor();
  await shot(page, 'folder-2-top.png');
  await sheet.getByRole('button', { name: 'Open atlas' }).click();
  await sheet.getByRole('button', { name: 'Use atlas', exact: true }).click();
  await page.locator('.ns-place-name', { hasText: 'atlas' }).waitFor();

  // A project outside the browsable folders: said, with a way on.
  await page.getByRole('button', { name: /^in / }).click();
  await page.getByRole('textbox', { name: 'Folder' }).or(page.getByRole('combobox', { name: 'Folder' })).fill('/usr');
  await page.getByRole('button', { name: 'Choose a folder…' }).click();
  await sheet.getByText(/\/usr is outside/).waitFor();
  await here.locator('[aria-current]').waitFor();
  await sheet.getByRole('button', { name: /^Use / }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});
