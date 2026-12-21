// One House in the page (docs/spec/20-one-house.md, HSE-7), against two real hosts: New session
// opens on the machine last used on the project, starts on the one you pick and says when one is
// unavailable; a session elsewhere says where it runs; and it moves to another machine (one test
// moves one for real; in the other the test gives the host's answers, to show each thing it can say).
// Settings → Hosts adds a machine with the command it shows.
// AH_HOUSE_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { bedDir, say, withHost } from '../fake-agents.ts';
import { hostNamed, joinCli, startHouse, state, windowOf, type House } from '../hosts-bed.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_HOUSE_SHOTS;

let house: House;
let browser: Browser;
let scratch: string;
const errors: string[] = [];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-house-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    house = await withHost('desk', () => startHouse());
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = await chromium.launch({ executablePath: CHROME });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close();
  await house?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
}

/** A device whose last session was started in `cwd`. */
async function device(cwd: string, o: BrowserContextOptions = { viewport: { width: 1280, height: 860 } }) {
  const ctx = await browser.newContext(o);
  await ctx.addInitScript((at) => {
    localStorage.setItem('ah.lastCwd.desk', at);
    localStorage.setItem('ah.lastPreset', 'claude');
    localStorage.setItem('ah.lastAgent', 'claude');
    localStorage.setItem('ah.view', 'gui');
  }, cwd);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  return page;
}
const url = (hash = '') => `http://localhost:${house.hub.port}/${hash}`;
const form = (page: Page) => page.locator('.new-session');
// "in proj ⌄ on far ⌄". (By place: a tooltip on show has the button's title.)
const folder = (page: Page) => form(page).locator('.ns-where > .popover-wrap:nth-child(1) > button');
const machine = (page: Page) => form(page).locator('.ns-where > .popover-wrap:nth-child(2) > button');
async function openNew(page: Page) {
  await page.goto(url('#new'), { waitUntil: 'domcontentloaded' });
  await machine(page).waitFor();
  // It has asked where you last worked: what it opens on is settled.
  await page.waitForFunction(() => !(document.querySelector('.new-session .send-btn') as HTMLButtonElement | null)?.disabled);
}
/** The whole path it starts in. */
async function pathOf(page: Page) {
  await folder(page).click();
  const path = await form(page).getByLabel('Folder', { exact: true }).inputValue();
  await page.keyboard.press('Escape');
  return path;
}
async function pick(page: Page, name: string) {
  await machine(page).click();
  await form(page).locator('.picker').getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await page.waitForFunction(() => !(document.querySelector('.new-session .send-btn') as HTMLButtonElement | null)?.disabled);
}
const opened = (page: Page) => page.waitForFunction(() => /^#[\w-]{6,}$/.test(location.hash) && location.hash !== '#new').then(() => page.evaluate(() => location.hash.slice(1)));
const showing = (page: Page, w: string) => machine(page).filter({ hasText: w }).waitFor();

test('New session: pick the machine, start there, and the project opens on it next time', { skip, timeout: 120_000 }, async () => {
  const { hub, farId, project, farProject } = house;
  // One project, cloned on both.
  for (const dir of [project, farProject]) for (const a of [['init', '-q'], ['remote', 'add', 'origin', 'https://example.com/me/app']]) execFileSync('git', ['-C', dir, ...a]);
  const page = await device(project);
  await openNew(page);
  // Never started anywhere: this ah, in the project.
  await showing(page, 'desk');
  assert.equal(await pathOf(page), project);

  // Another machine: none of its folders is this one, so the first it starts sessions in; its own are suggested.
  await pick(page, 'far');
  await showing(page, 'far');
  assert.equal(basename(await pathOf(page)), 'files');
  await folder(page).click();
  await shot(page, 'picker-desktop-folder');
  await form(page).locator('.picker').getByRole('button', { name: new RegExp(`^${basename(farProject)}`) }).first().click();
  assert.equal(await pathOf(page), farProject);

  // Its folders are browsed there, and only those it was given.
  await folder(page).click();
  await form(page).getByRole('button', { name: 'Choose a folder…' }).click();
  const browse = page.locator('.folder-browser');
  await browse.getByText('README.md').waitFor({ state: 'detached' });
  await browse.getByText(`No folders inside ${basename(farProject)}.`).waitFor();
  await browse.getByRole('button', { name: /^Use / }).click();
  assert.equal(await pathOf(page), farProject);

  // What's attached stays here, where a session there can't read it.
  await form(page).getByRole('button', { name: 'Attach files' }).click({ force: true });
  await page.locator('.toast', { hasText: "Files can't be attached to a session on far yet" }).waitFor();

  // Back and forth: each machine its own folder for the project.
  await form(page).getByRole('textbox', { name: 'Message' }).fill('hello from the desk');
  await machine(page).click();
  await shot(page, 'picker-desktop-machine');
  await page.keyboard.press('Escape');
  await form(page).getByRole('button', { name: /^Start/ }).click();
  const uid = await opened(page);
  const w = await until(async () => { const x = await windowOf(hub, uid); return x?.host && x; }, 15_000, 'listed on the far host');
  assert.equal(w.host.id, farId);
  await page.locator('.session-pills .pill', { hasText: 'far' }).waitFor();
  await page.locator('.side-session.on', { hasText: 'far' }).waitFor();
  await page.locator('.msg.user', { hasText: 'hello from the desk' }).first().waitFor({ timeout: 20_000 });
  await shot(page, 'session-desktop');

  // The project it was, opened from this ah's own folder of it: far again, in far's.
  const again = await device(project);
  await openNew(again);
  await showing(again, 'far');
  assert.equal(await pathOf(again), farProject);
  await pick(again, 'desk');
  assert.equal(await pathOf(again), project);
  await pick(again, 'far');
  assert.equal(await pathOf(again), farProject);
  // Started here, it's here the next time.
  await pick(again, 'desk');
  await form(again).getByRole('button', { name: /^Start/ }).click();
  const here = await opened(again);
  assert.equal((await until(() => windowOf(hub, here), 15_000, 'started here')).host, undefined);
  const third = await device(farProject);
  await openNew(third);
  await showing(third, 'desk');
  assert.equal(await pathOf(third), project, "this ah's folder for a project opened by far's path");
  for (const p of [page, again, third]) await p.context().close();
});

test('New session: files attached here are let go for another machine, and an agent it lacks isn’t offered', { skip, timeout: 60_000 }, async () => {
  const page = await device(house.project);
  // As a machine without Codex, and one that takes nothing new, say it.
  await withState(page, (s) => {
    const far = s.executionHosts.find((h: any) => h.kind === 'runner');
    far.agents = far.agents.filter((a: string) => a !== 'codex');
    s.executionHosts.push({ ...far, id: 'resting', name: 'attic', draining: true });
  });
  await openNew(page);
  await pick(page, 'desk');
  assert.equal(await form(page).getByRole('radio', { name: 'Codex' }).count(), 1);
  await form(page).locator('input[type=file]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgo=', 'base64') });
  await form(page).locator('.ns-prompt').getByText('shot.png').first().waitFor();
  await machine(page).click();
  const attic = form(page).locator('.picker').getByRole('button', { name: /^attic/ });
  assert.equal(await attic.isDisabled(), true);
  assert.match((await attic.textContent()) ?? '', /Draining/);
  await page.keyboard.press('Escape');
  await pick(page, 'far');
  await page.locator('.toast', { hasText: "Attached files were left out: far can't read them yet" }).waitFor();
  assert.equal(await form(page).getByText('shot.png').count(), 0);
  assert.equal(await form(page).getByRole('radio', { name: 'Codex' }).count(), 0);
  await page.context().close();
});

test('New session: with a peer too, every machine is in one menu, and picking one from the peer starts it on this ah’s', { skip, timeout: 60_000 }, async () => {
  const page = await device(house.project);
  // A peer that answers for itself, with no joined hosts of its own.
  const peer = { ...(await state(house.hub)), hostname: 'attic', hosts: undefined, executionHosts: null, windows: [], history: [] };
  await page.route('**/h/attic/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path.endsWith('/api/state')) return r.fulfill({ json: peer });
    if (path.endsWith('/api/events')) return r.fulfill({ contentType: 'text/event-stream', body: `retry: 500\nevent: state\ndata: ${JSON.stringify(peer)}\n\n` });
    return r.fulfill({ status: 404, json: { error: 'not here' } });
  });
  await withState(page, (s) => void s.hosts.push({ name: 'attic', self: false, online: true }));
  const starts: { path: string; body: any }[] = [];
  await page.route('**/api/windows', async (r) => {
    starts.push({ path: new URL(r.request().url()).pathname, body: r.request().postDataJSON() });
    await r.fulfill({ status: 503, json: { error: 'not now', code: 'host_unavailable' } });
  });
  await openNew(page);
  await machine(page).click();
  await form(page).locator('.picker').getByRole('button', { name: /^attic/ }).waitFor();
  assert.equal(await form(page).locator('.ns-head [role=radiogroup]').count(), 0, 'one menu, not two');
  await page.keyboard.press('Escape');
  await pick(page, 'attic');
  await showing(page, 'attic');
  await pick(page, 'far');
  await showing(page, 'far');
  await form(page).getByRole('button', { name: /^Start / }).click();
  await form(page).getByText('not now').waitFor();
  const far = await hostNamed(house.hub, 'far');
  assert.deepEqual(starts.map((x) => [x.path, x.body.placement?.hostId]), [['/api/windows', far.id]]);
  await page.context().close();
});

/** The page as one whose ah says this: its state is the host's own, changed on the way. */
async function withState(page: Page, change: (s: any) => void) {
  const asked = async () => {
    const s = await state(house.hub);
    change(s);
    return s;
  };
  await page.route('**/api/state', async (r) => r.fulfill({ json: await asked() }));
  // One whole state, then the stream ends: the page asks again by itself, every few seconds.
  await page.route('**/api/events*', async (r) => r.fulfill({ contentType: 'text/event-stream', body: `retry: 500\nevent: state\ndata: ${JSON.stringify(await asked())}\n\n` }));
}

test('a session moves to another machine: where it would work, what to know, then it’s the same session there', { skip, timeout: 90_000 }, async () => {
  const { hub, farId, project } = house;
  const made = await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, label: 'Ship the parser', worktree: false } });
  const uid = made.json().uid as string;
  await until(async () => (await windowOf(hub, uid))?.harnessId, 15_000, 'up');
  const hubId = (await state(hub)).executionHosts.find((h: any) => h.kind === 'local').id as string;
  const far = await hostNamed(hub, 'far');
  let on: string | null = null;
  let ended = false;
  const asks: any[] = [];
  const page = await device(project);
  await withState(page, (s) => {
    s.features.multiHostExecution = 4;
    const w = s.windows.find((x: any) => x.uid === uid);
    if (on) w.host = { id: far.id, name: 'far', online: true, lastSeenAt: null };
    if (!ended) return;
    s.windows = s.windows.filter((x: any) => x !== w);
    s.history.unshift({ ref: uid, kind: 'ended', harness: 'claude', harnessId: w.harnessId, title: w.title, cwd: w.cwd, project: w.project, model: null, at: Math.floor(Date.now() / 1000), pinned: false, worktree: null, fork: null, continued: null, ...(on ? { host: w.host } : {}) });
  });
  let warned = false;
  await page.route(`**/api/sessions/${uid}/move`, async (r) => {
    const body = r.request().postDataJSON();
    asks.push(body);
    const cwd = body.cwd ?? '~/code/proj';
    if (body.preview)
      return r.fulfill({ json: { ok: true, hostId: body.hostId, host: 'far', cwd, requirements: cwd === '~/nowhere' ? [{ code: 'no_folder', blocking: true, message: 'There is no folder ~/nowhere on far.' }] : [{ code: 'uncommitted', blocking: false, message: '2 uncommitted files stay on desk.' }] } });
    if (!body.acceptWarnings && !warned) {
      warned = true;
      return r.fulfill({ status: 409, json: { error: 'Confirm what stays behind first', code: 'needs_confirmation' } });
    }
    await new Promise((res) => setTimeout(res, 1500));
    on = body.hostId === hubId ? null : body.hostId;
    return r.fulfill({ json: { uid, hostId: body.hostId, cwd, resumed: !ended } });
  });

  await page.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^(Session menu|More|Session actions|Menu)/ }).first().click();
  await page.getByRole('menuitem', { name: 'Move to Another Machine…' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByText('“Ship the parser” stops on desk and goes on in the same conversation on far.').waitFor();
  await dialog.getByText('2 uncommitted files stay on desk.').waitFor();
  const at = dialog.getByLabel('Folder on far');
  assert.equal(await at.inputValue(), '~/code/proj');
  const go = dialog.getByRole('button', { name: 'Move to far' });
  assert.equal(await go.isDisabled(), true, 'what stays behind is agreed to first');
  await shot(page, 'move-desktop');
  if (SHOTS) {
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'move-phone');
    await page.setViewportSize({ width: 1280, height: 860 });
  }
  // Another folder is asked about before it's moved to.
  await at.fill('~/nowhere');
  await dialog.getByText('There is no folder ~/nowhere on far.').waitFor();
  assert.equal(await go.isDisabled(), true);
  await at.fill('~/code/other');
  await dialog.getByText('2 uncommitted files stay on desk.').waitFor();
  await dialog.getByLabel('Move it anyway').check();
  await go.click();
  await dialog.getByText('Moving it to far…').waitFor();
  await shot(page, 'moving-desktop');
  await page.locator('.toast', { hasText: 'Moved to far' }).waitFor();
  assert.deepEqual(asks.at(-1), { hostId: farId, cwd: '~/code/other', acceptWarnings: true });
  assert.equal(await page.evaluate(() => location.hash.slice(1)), uid, 'the same session, still open');
  await page.locator('.session-pills .pill', { hasText: 'far' }).waitFor();

  // Ended, from its row in History: back to this ah, whose id a move names like any other.
  ended = true;
  await page.goto(url('#search'), { waitUntil: 'domcontentloaded' });
  const row = page.locator('.history-row', { hasText: 'Ship the parser' }).first();
  await row.hover();
  assert.match((await row.textContent()) ?? '', /far/);
  await row.getByRole('button', { name: 'Move' }).click();
  await dialog.getByText('“Ship the parser” goes to desk with its conversation. It stays ended until you resume it.').waitFor();
  // Told of something new as it's asked: it's shown, and nothing has moved.
  warned = false;
  await page.unroute(`**/api/sessions/${uid}/move`);
  let known = false;
  await page.route(`**/api/sessions/${uid}/move`, async (r) => {
    const body = r.request().postDataJSON();
    if (body.preview) return r.fulfill({ json: { ok: true, hostId: hubId, host: 'desk', cwd: project, requirements: known ? [{ code: 'uncommitted', blocking: false, message: '1 uncommitted file stays on far.' }] : [] } });
    if (!body.acceptWarnings) return (known = true), r.fulfill({ status: 409, json: { error: 'There is something to confirm first', code: 'needs_confirmation' } });
    assert.equal(body.hostId, hubId);
    on = null;
    return r.fulfill({ json: { uid, hostId: hubId, cwd: project, resumed: false } });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await row.hover();
  await row.getByRole('button', { name: 'Move' }).click();
  await dialog.getByRole('button', { name: 'Move to desk' }).click();
  await dialog.getByText('1 uncommitted file stays on far.').waitFor();
  await dialog.getByLabel('Move it anyway').check();
  await dialog.getByRole('button', { name: 'Move to desk' }).click();
  await page.locator('.toast', { hasText: 'Moved to desk' }).waitFor();
  await page.context().close();
});

test('moved and not started there: that’s said, and none of this ah’s files are shown for it', { skip, timeout: 90_000 }, async () => {
  const { hub } = house;
  // Where this ah serves files.
  const project = join(hub.dir, 'files');
  writeFileSync(join(project, 'plan.md'), '# The desk’s plan');
  const uid = (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, label: 'Reader', worktree: false } })).json().uid as string;
  await until(async () => (await windowOf(hub, uid))?.harnessId, 15_000, 'up');
  // With a file attached: its path, in ah's upload folder.
  await say(hub, uid, `Read @plan.md and [the whole plan](${join(project, 'plan.md')}) against ${join(project, 'ah', 'uploads', '2026-12-20T10-00-00-000Z-notes.txt')}`);
  const far = await hostNamed(hub, 'far');
  let moved = false;
  const page = await device(project);
  await page.addInitScript(() => localStorage.setItem('ah.panel', 'files'));
  await withState(page, (s) => {
    s.features.multiHostExecution = 4;
    if (moved) s.windows.find((x: any) => x.uid === uid).host = { id: far.id, name: 'far', online: true, lastSeenAt: null };
  });
  await page.route(`**/api/sessions/${uid}/move`, async (r) => {
    const { preview, hostId } = r.request().postDataJSON();
    if (preview) return r.fulfill({ json: { ok: true, hostId, host: 'far', cwd: project, requirements: [] } });
    moved = true;
    return r.fulfill({ json: { uid, hostId, cwd: project, resumed: false, problem: "It moved, and didn't start there: claude isn't signed in. Resume it from its menu." } });
  });
  await page.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  // Here, all of it is this ah's.
  const tab = page.getByRole('tab', { name: 'Files' });
  await tab.waitFor();
  await page.locator('.fs-row', { hasText: 'plan.md' }).waitFor();
  const said = page.locator('.msg.user', { hasText: 'the whole plan' }).first();
  await said.locator('a.file-chip', { hasText: 'plan.md' }).waitFor();
  await said.getByRole('link', { name: 'the whole plan' }).waitFor();
  await said.locator('a.file-chip', { hasText: 'notes.txt' }).waitFor();
  await page.locator('.composer input[type=file]').setInputFiles({ name: 'shot.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
  await page.locator('.composer-file:not(.uploading)', { hasText: 'shot.txt' }).waitFor();

  await page.getByRole('button', { name: /^(Session menu|More|Session actions|Menu)/ }).first().click();
  await page.getByRole('menuitem', { name: 'Move to Another Machine…' }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'Move to far' }).click();
  await page.locator('.toast', { hasText: 'Moved to far' }).filter({ hasText: "didn't start there: claude isn't signed in" }).waitFor();

  await page.locator('.session-pills .pill', { hasText: 'far' }).waitFor();
  await page.locator('.toast', { hasText: "Attached files were left out: far can't read them yet" }).waitFor();
  assert.equal(await page.locator('.composer-file').count(), 0);
  assert.equal((await page.getByRole('textbox', { name: /Message/ }).last().inputValue()).trim(), '');
  assert.equal(await tab.count(), 0, 'no Files for a machine whose files this page can’t reach');
  const asked: string[] = [];
  page.on('request', (r) => /\/api\/(fs|upload)/.test(r.url()) && asked.push(r.url()));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await said.waitFor();
  await page.locator('.session-pills .pill', { hasText: 'far' }).waitFor();
  await said.locator('.file-chip', { hasText: 'notes.txt' }).waitFor();
  assert.equal(await said.locator('a[href]').count(), 0, 'a path there opens nothing here');
  await page.getByRole('button', { name: 'Add to message' }).first().click();
  await page.getByRole('menuitem', { name: 'Attach files' }).click({ force: true });
  await page.locator('.toast', { hasText: "Files can't be attached to a session on far yet" }).waitFor();
  assert.deepEqual(asked, []);
  await shot(page, 'session-desktop-no-files');
  await page.context().close();
});

test('moved for real from its menu: it goes on there under the same link, with what was said before', { skip, timeout: 90_000 }, async () => {
  const { hub, farId, project, farProject } = house;
  const uid = (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, label: 'Traveller', worktree: false } })).json().uid as string;
  await until(async () => (await windowOf(hub, uid))?.harnessId, 15_000, 'up');
  await say(hub, uid, 'Remember the blue one');
  const page = await device(project);
  await page.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  await page.locator('.msg.user', { hasText: 'Remember the blue one' }).first().waitFor();
  await page.getByRole('button', { name: /^(Session menu|More|Session actions|Menu)/ }).first().click();
  await page.getByRole('menuitem', { name: 'Move to Another Machine…' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('Folder on far').fill(farProject);
  const go = dialog.getByRole('button', { name: 'Move to far' });
  const agree = dialog.getByLabel('Move it anyway');
  await go.or(agree).first().waitFor();
  await until(async () => {
    if ((await agree.count()) && !(await agree.isChecked())) await agree.check();
    return go.isEnabled();
  }, 10_000, 'ready to move');
  await go.click();
  await page.locator('.toast', { hasText: 'Moved to far' }).waitFor({ timeout: 30_000 });
  assert.equal(await page.evaluate(() => location.hash.slice(1)), uid);
  await until(async () => (await windowOf(hub, uid))?.host?.id === farId, 15_000, 'there');
  await page.locator('.session-pills .pill', { hasText: 'far' }).waitFor();
  await page.locator('.msg.user', { hasText: 'Remember the blue one' }).first().waitFor({ timeout: 20_000 });
  await page.context().close();
});

/** The code out of the picture: a screenshot is kept. */
const hideCode = (page: Page) => page.locator('.add-machine .token-secret').evaluate((el) => (el.textContent = el.textContent!.replace(/\S+$/, 'XXXXX-XXXXX')));

test('Settings → Hosts: a machine is added with the command it shows, then renamed, paused, tested and removed', { skip, timeout: 120_000 }, async () => {
  const { hub, farId, project } = house;
  const bed = bedDir();
  const phone = devices['iPhone 13'];
  const page = await device(project);
  // Where others reach it, as Tailscale Serve would publish it.
  const published = (p: Page) => p.route('**/api/auth/overview', async (r) => r.fulfill({ json: { ...(await (await r.fetch()).json()), address: 'https://desk.example.ts.net' } }));
  await published(page);
  const code = async () => /^ah join https:\/\/desk\.example\.ts\.net (\S+)$/.exec((await page.locator('.add-machine .token-secret').textContent()) ?? '')?.[1];
  await page.goto(url('#settings/hosts'), { waitUntil: 'domcontentloaded' });
  const row = (name: string) => page.locator(`.house-hosts [data-host="${name}"]`);
  await row('desk').getByText('this host').waitFor();
  const there = (await state(hub)).windows.filter((w: any) => w.host?.id === farId).length;
  await row('far').getByText(new RegExp(`online · ${there === 1 ? '1 session' : `${there} sessions`}`)).waitFor();
  assert.match((await row('far').textContent()) ?? '', /Claude Code.*files/);
  assert.equal(await row('desk').getByRole('button').count(), 0, 'this one is nobody’s to remove');
  await shot(page, 'hosts-desktop');

  // The code is in the sheet alone, gone with it: another opening has another.
  await page.getByRole('button', { name: 'Add a machine…' }).click();
  await page.locator('.add-machine .token-secret').waitFor();
  const first = (await code())!;
  assert.ok(first, 'the whole command, as it is run');
  await page.getByText('It works once, for 10 more minutes.').waitFor();
  assert.equal(page.url().includes(first), false);
  assert.equal(await page.evaluate((c) => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes(c), first), false);
  await page.keyboard.press('Escape');
  await page.locator('.add-machine').waitFor({ state: 'detached' });
  assert.equal((await page.content()).includes(first), false);
  await page.getByRole('button', { name: 'Add a machine…' }).click();
  await page.locator('.add-machine .token-secret').waitFor();
  const second = (await code())!;
  assert.notEqual(second, first);

  // Run there, it shows up here by itself.
  const joined = await joinCli(bed.dir, [`http://127.0.0.1:${house.wire.port}`, second, '--name', 'attic']);
  assert.equal(joined.ok, true, joined.out);
  await page.locator('.add-machine').getByText('attic joined. Start ah there (ah serve) and it takes sessions.').waitFor();
  assert.equal((await page.content()).includes(second), false, 'spent, and off the page');
  await page.getByRole('button', { name: 'Done' }).click();
  await row('attic').getByText('never connected · 0 sessions').waitFor();

  if (SHOTS) {
    await page.getByRole('button', { name: 'Add a machine…' }).click();
    await page.locator('.add-machine .token-secret').waitFor();
    await hideCode(page);
    await shot(page, 'hosts-add-desktop');
    await page.keyboard.press('Escape');
  }

  const act = (name: string, what: string) => row(name).getByRole('button', { name: what }).click();
  await act('attic', 'Rename…');
  await page.getByRole('textbox', { name: 'Name' }).fill('loft');
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await row('loft').waitFor();
  await act('loft', 'Test');
  await row('loft').locator('.form-error').waitFor();

  await act('far', 'Pause new sessions');
  await row('far').getByText('Paused').waitFor();
  assert.equal((await hostNamed(hub, 'far')).draining, true);
  await act('far', 'Take sessions again');
  await row('far').getByText('Paused').waitFor({ state: 'detached' });
  assert.equal((await hostNamed(hub, 'far')).draining, false);
  await act('far', 'Test');
  await row('far').getByText(/^Answered in \d+ ms\.$/).waitFor();

  // What removing does is said first, and Cancel removes nothing.
  await act('far', 'Remove…');
  await page.getByText(/running there, but this House no longer sees|Anything running there keeps running/).waitFor();
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await hostNamed(hub, 'far')).id, farId);
  await act('loft', 'Remove…');
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await row('loft').waitFor({ state: 'detached' });
  assert.equal(await hostNamed(hub, 'loft'), undefined);
  await page.context().close();

  // With no address another machine can't reach it: it says what to run, and asks for no code.
  const small = await device(project, { viewport: phone.viewport, userAgent: phone.userAgent, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  let asked = 0;
  await small.route('**/api/hosts/pair', async (r) => (asked++, r.continue()));
  await small.goto(url('#settings'), { waitUntil: 'domcontentloaded' });
  await small.getByRole('button', { name: 'Hosts' }).click();
  await small.locator('.house-hosts [data-host="far"]').waitFor();
  await shot(small, 'hosts-phone');
  await small.getByRole('button', { name: 'Add a machine…' }).click();
  await small.getByText('node bin/ah.js setup tailscale').waitFor();
  assert.equal(asked, 0);
  if (SHOTS) {
    await small.locator('.add-machine').getByRole('button', { name: 'Close' }).last().click();
    await small.locator('.add-machine').waitFor({ state: 'detached' });
    await published(small);
    await small.getByRole('button', { name: 'Add a machine…' }).click();
    await small.locator('.add-machine .token-secret').waitFor();
    await hideCode(small);
    await shot(small, 'hosts-add-phone');
  }
  await small.context().close();
});

test('on a phone: the machine is in reach of the folder; one that went away is said, not picked, and its sessions say so', { skip, timeout: 90_000 }, async () => {
  const { hub, farId, farProject, project } = house;
  const start = await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, label: 'Record the jump', worktree: false, placement: { hostId: farId } } });
  assert.equal(start.status, 201, start.body);
  const uid = start.json().uid as string;
  await until(async () => (await windowOf(hub, uid))?.harnessId, 15_000, 'up');
  const phone = devices['iPhone 13'];
  const page = await device(project, { viewport: phone.viewport, userAgent: phone.userAgent, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  await openNew(page);
  await showing(page, 'far');
  await machine(page).click();
  await shot(page, 'picker-phone-machine');
  const box = await form(page).locator('.popover').boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= phone.viewport.width + 0.5, `the menu is on the screen: ${JSON.stringify(box)}`);
  await page.keyboard.press('Escape');

  house.wire.cut();
  await until(async () => !(await hostNamed(hub, 'far')).online, 15_000, 'away');
  // Chosen already: it stays chosen, and says so.
  await form(page).getByText('far is unavailable.', { exact: true }).waitFor();
  await showing(page, 'far');
  await form(page).getByRole('button', { name: /^Start/ }).click();
  await form(page).locator('.form-error', { hasText: 'far is unavailable. Nothing was started.' }).waitFor();
  // Opened now: this ah, with why.
  const fresh = await device(project);
  await openNew(fresh);
  await showing(fresh, 'desk');
  await form(fresh).getByText('far is unavailable. This starts on desk.').waitFor();
  assert.equal(await pathOf(fresh), project);
  await machine(fresh).click();
  const gone = form(fresh).locator('.picker').getByRole('button', { name: /^far/ });
  assert.equal(await gone.isDisabled(), true);
  assert.match((await gone.textContent()) ?? '', /Unavailable/);
  await shot(fresh, 'picker-desktop-unavailable');
  await fresh.goto(url(), { waitUntil: 'domcontentloaded' });
  await fresh.locator('.row', { hasText: 'Record the jump' }).locator('.pill', { hasText: 'unavailable' }).waitFor();
  await fresh.locator('.side-session', { hasText: 'far unavailable' }).first().waitFor();
  await shot(fresh, 'inbox-desktop-unavailable');
  await page.goto(url(), { waitUntil: 'domcontentloaded' });
  const row = page.locator('.row', { hasText: 'Record the jump' });
  await row.locator('.pill', { hasText: 'unavailable' }).waitFor();
  assert.match((await row.locator('.sub').textContent()) ?? '', /^far · proj/);
  await shot(page, 'inbox-phone-unavailable');
  await page.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  await page.locator('.session-head .eyebrow', { hasText: /^unavailablefar · proj/ }).waitFor();
  await page.getByText("far is unavailable. The conversation shows once it's back.").waitFor();
  await shot(page, 'session-phone-unavailable');
  house.wire.mend();
  await until(async () => (await hostNamed(hub, 'far')).online, 15_000, 'back');
  for (const p of [page, fresh]) await p.context().close();
  assert.deepEqual(errors, []);
});
