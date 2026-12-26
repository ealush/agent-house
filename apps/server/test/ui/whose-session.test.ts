// New session says whose the session will be (docs/spec/17-spaces.md SPC-6): in a Space with a Chief
// its host gives it to that Chief, so the form names them, however it was opened and as its Space
// changes, and offers Independent only where nobody will have it. A real host; what it then made
// of each session is what the form is held to.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed, windows } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_UI_SHOTS;
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
/** Two Spaces with a project each and a Chief, and a project in neither. */
const at = (name: string) => join(ah.dir, 'files', name);
const chiefs: Record<string, string> = {};

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  if (shots) mkdirSync(shots, { recursive: true });
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  for (const name of ['orbit-web', 'orbit-api', 'orbit-site']) mkdirSync(at(name), { recursive: true });
  for (const name of ['orbit-web', 'orbit-api', 'orbit-site']) await launch(ah, 'claude', at(name), `In ${name}`);
  for (const [space, project] of [['Launch', 'orbit-web'], ['Harbour', 'orbit-api']]) {
    assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: space, projects: [at(project)] } })).status, 201);
    chiefs[space] = await chief(space, `${space} chief`);
  }
});
after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function chief(space: string, label: string): Promise<string> {
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `~/spaces/${space}`, label, space, autoSubscribe: false, supervision: { role: 'chief', space } } });
  assert.equal(made.status, 201, made.body);
  const { uid } = made.json();
  await until(async () => (await windows(ah)).some((w) => w.uid === uid && w.supervision?.role === 'chief' && w.space === space), 15_000, `${label} up`);
  return uid;
}

const form = (page: Page) => page.locator('.ns-screen');
const setting = (page: Page, name: string) => form(page).locator('.ns-set', { hasText: name });
const whose = async (page: Page) => (await setting(page, 'Supervision').locator('.ns-set-value').innerText()).trim();
/** What the choice offers, the chosen one first said; closed again. */
async function offered(page: Page) {
  await setting(page, 'Supervision').click();
  const box = page.locator('.picker[aria-label="Supervision"]');
  await box.waitFor();
  const all = (await box.locator('.picker-name > span:first-child').allInnerTexts()).map((x) => x.trim());
  const on = (await box.locator('.picker-row.on .picker-name > span:first-child').allInnerTexts()).map((x) => x.trim());
  await page.keyboard.press('Escape');
  await box.waitFor({ state: 'detached' });
  return { all, on };
}
async function pick(page: Page, name: string, choice: string) {
  await setting(page, name).click();
  await page.locator(`.picker[aria-label="${name}"]`).getByRole('button', { name: choice }).click();
}
/** Starts it, and says whose the host made it. */
async function start(page: Page) {
  const before = new Set((await windows(ah)).map((w) => w.uid));
  await form(page).getByRole('button', { name: /^Start / }).click();
  const made = await until(async () => (await windows(ah)).find((w) => !before.has(w.uid)), 15_000, 'started');
  return made.supervision?.managedBy ?? null;
}

async function open(hash: string, size: 'desktop' | 'phone' = 'desktop') {
  const ctx = await browser.newContext(size === 'phone' ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'networkidle' });
  return { ctx, page, errors };
}
const sessionIn = async (project: string) => (await windows(ah)).find((w) => w.title === `In ${project}`)!.uid as string;

test("desktop: opened by its keys, it names the Space's Chief, who has the session once started, and follows the Space and the folder", { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await open(`#${await sessionIn('orbit-web')}`);
  await page.keyboard.press('Control+Shift+Enter');
  await setting(page, 'Supervision').waitFor();
  assert.equal(await whose(page), 'Launch chief');
  assert.deepEqual(await offered(page), { all: ['Supervised by Launch chief', 'Chief of Staff for Launch'], on: ['Supervised by Launch chief'] }, 'Independent would not be true');
  assert.deepEqual(await form(page).locator('.ns-set.own', { hasText: 'Supervision' }).count(), 0, 'as it comes: nothing you changed');
  // Another Space, then none, then back by the folder.
  await pick(page, 'Space', 'Harbour');
  assert.equal(await whose(page), 'Harbour chief');
  await pick(page, 'Space', 'No Space');
  assert.equal(await whose(page), 'Independent');
  assert.deepEqual(await offered(page), { all: ['Independent (no supervisor)', 'Chief of Staff'], on: ['Independent (no supervisor)'] });
  assert.equal(await start(page), null, 'in no Space, it is nobody’s');
  // The same way in again, as it comes.
  await page.goto(`http://localhost:${ah.port}/#${await sessionIn('orbit-web')}`);
  await page.keyboard.press('Control+Shift+Enter');
  await setting(page, 'Supervision').waitFor();
  assert.equal(await whose(page), 'Launch chief');
  assert.equal(await start(page), chiefs.Launch, 'the one it named');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: from a Space's page, what was asked for there doesn't follow it to another Space; a second Chief is a choice, the first has the rest", { skip, timeout: 120_000 }, async () => {
  const second = await chief('Launch', 'Night chief');
  const { ctx, page, errors } = await open('');
  const fromPage = async () => {
    await page.locator('button.title-pick').click();
    await page.getByRole('menuitemradio', { name: /^Launch/ }).click();
    await page.locator('main').getByRole('button', { name: 'New session' }).first().click();
    await setting(page, 'Supervision').waitFor();
  };
  await fromPage();
  assert.equal(await whose(page), 'Launch chief', 'the first of the two');
  assert.deepEqual((await offered(page)).all, ['Supervised by Launch chief', 'Supervised by Night chief', 'Chief of Staff for Launch']);
  await pick(page, 'Supervision', 'Supervised by Night chief');
  assert.equal(await whose(page), 'Night chief');
  await pick(page, 'Space', 'Harbour');
  assert.equal(await whose(page), 'Harbour chief', 'the Night chief is not there');
  assert.equal(await start(page), chiefs.Harbour);
  await page.goto(`http://localhost:${ah.port}/`);
  await fromPage();
  await pick(page, 'Supervision', 'Supervised by Night chief');
  assert.equal(await start(page), second);
  await http(ah, 'POST', `/api/sessions/${second}/terminate`);
  await until(async () => !(await windows(ah)).some((w) => w.uid === second), 15_000, 'the second ended');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("a Space's page with one Chief: an agent is that Chief's and says so, a shell is nobody's and says nothing", { skip, timeout: 120_000 }, async () => {
  for (const size of ['desktop', 'phone'] as const) {
    const { ctx, page, errors } = await open('', size);
    await page.locator('button.title-pick').click();
    await page.getByRole('menuitemradio', { name: /^Harbour/ }).click();
    await page.locator('main').getByRole('button', { name: 'New session' }).first().click();
    await setting(page, 'Supervision').waitFor();
    assert.equal(await whose(page), 'Harbour chief');
    assert.deepEqual((await offered(page)).all, ['Supervised by Harbour chief', 'Chief of Staff for Harbour']);
    if (shots) {
      await setting(page, 'Supervision').click();
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(shots, `whose-${size}.png`) });
      await page.keyboard.press('Escape');
    }
    await form(page).locator('.ns-tile', { hasText: 'Shell' }).click();
    assert.equal(await setting(page, 'Supervision').count(), 0);
    assert.equal(await start(page), null, 'a shell is never a Chief’s');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('a project in no Space: nobody has it, and nothing about a Chief is said', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open(`#${await sessionIn('orbit-site')}`);
  await page.keyboard.press('Control+Shift+Enter');
  await setting(page, 'Space').waitFor();
  assert.equal(await setting(page, 'Supervision').count(), 0);
  assert.equal(await start(page), null);
  assert.deepEqual(errors, []);
  await ctx.close();
});
