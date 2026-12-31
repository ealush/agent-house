// One House in the page (docs/spec/20-one-house.md, HSE-7), against two real hosts: New session
// opens on the machine last used on the project, starts on the one you pick and says when one is
// unavailable; a session elsewhere says where it runs; and it moves to another machine (one test
// moves one for real; in the other the test gives the host's answers, to show each thing it can say).
// Settings → Hosts adds a machine with the command it shows.
// AH_HOUSE_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { driftOf, summaryOf } from '../../server/hosts/drift.ts';
import { http, until } from '../helpers.ts';
import { bedDir, fakePresets, say, withHost } from '../fake-agents.ts';
import { hostNamed, joinCli, startHouse, state, windowOf, type House } from '../hosts-bed.ts';
import { menuEntries, openLevel } from './menus.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_HOUSE_SHOTS;

/** Far's Codex is an older one: other models, fewer efforts, and no way to skip permissions. */
const older = (bin: string) =>
  fakePresets(bin).map((p) => (p.id === 'codex' ? { ...p, models: [{ id: 'gpt-far', name: 'GPT Far', args: ['--model', 'gpt-far'] }], effort: { ...p.effort, levels: ['low'] }, modes: [{ id: 'default', name: 'Ask' }, { id: 'plan', name: 'Plan', args: ['--plan'] }] } : p));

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
    house = await withHost('desk', () => startHouse({ farPresets: older }));
    // One project, cloned on both: its remote is how ah knows one machine's folder from the other's.
    for (const dir of [house.project, house.farProject]) for (const a of [['init', '-q'], ['remote', 'add', 'origin', 'https://example.com/me/app']]) execFileSync('git', ['-C', dir, ...a]);
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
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
/** One of New session's settings, in sight with its value; a press opens its choices. */
const setting = (page: Page, name: string) => form(page).locator('.ns-set', { hasText: name });
const choices = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true }).locator('.picker');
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

test('New session: a machine’s own models, efforts and modes, what it lacks of your choice said, and one too old to say as before', { skip, timeout: 90_000 }, async () => {
  const { hub, farId, project } = house;
  const page = await device(project);
  await openNew(page);
  await pick(page, 'desk');
  await form(page).getByRole('radio', { name: 'Codex' }).click();
  const choose = async (at: string, what: string) => {
    await setting(page, at).click();
    await choices(page, at).getByRole('button', { name: new RegExp(`^${what}`) }).click();
    await choices(page, at).waitFor({ state: 'detached' });
    await setting(page, at).filter({ hasText: what }).waitFor();
  };
  await choose('Model', 'GPT X');
  await choose('Effort', 'High');
  assert.deepEqual(await form(page).locator('.ns-set.own').allTextContents(), ['Model GPT X', 'Effort High'], 'what you changed is told apart');
  assert.equal(await setting(page, 'Permissions').count(), 0, 'this one has none');

  await pick(page, 'far');
  await form(page).getByText("Codex on far doesn't have GPT X or high effort: its own default is used.").waitFor();
  await setting(page, 'Model').click();
  const models = (await choices(page, 'Model').textContent()) ?? '';
  assert.match(models, /GPT Far/);
  assert.doesNotMatch(models, /GPT X/);
  await shot(page, 'catalog-desktop');
  if (SHOTS) {
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'catalog-phone');
    await page.setViewportSize({ width: 1280, height: 860 });
  }
  await choices(page, 'Model').getByRole('button', { name: /^GPT Far/ }).click();
  await choices(page, 'Model').waitFor({ state: 'detached' });
  assert.equal(await form(page).getByText(/doesn't have/).count(), 0, 'said until you choose');
  await choose('Permissions', 'Plan');
  await form(page).getByRole('textbox', { name: 'Message' }).fill('count the gulls');
  await form(page).getByRole('button', { name: /^Start/ }).click();
  const uid = await opened(page);
  const w = await until(async () => { const x = await windowOf(hub, uid); return x?.host && x; }, 15_000, 'listed on far');
  assert.deepEqual([w.host.id, w.launchModel, w.launchMode], [farId, 'gpt-far', 'plan']);
  // Running there, it's still that machine's models.
  await page.getByPlaceholder('Message Codex', { exact: true }).waitFor();
  await page.getByRole('button', { name: /^Session settings(:|$)/ }).click();
  await page.getByRole('dialog', { name: 'Session settings', exact: true }).getByRole('button', { name: /^Model.*GPT Far/ }).waitFor();
  await page.context().close();

  // An ah there from before it said them: this one's, for the agents it has.
  const old = await device(project);
  await withState(old, (s) => { for (const h of s.executionHosts) delete h.presets; });
  await openNew(old);
  await pick(old, 'far');
  await form(old).getByRole('radio', { name: 'Codex' }).click();
  await setting(old, 'Model').click();
  await choices(old, 'Model').getByRole('button', { name: /^GPT X/ }).waitFor();
  await old.context().close();
});

test('New session: below 6, files attached here are let go for another machine; an agent it lacks isn’t offered', { skip, timeout: 60_000 }, async () => {
  const page = await device(house.project);
  // As a machine without Codex, and one that takes nothing new, say it.
  await withState(page, (s) => {
    s.features.multiHostExecution = 5;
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
  await form(page).getByRole('button', { name: 'Attach files' }).click({ force: true });
  await page.locator('.toast', { hasText: "Files can't be attached to a session on far yet" }).waitFor();
  assert.equal(await form(page).getByRole('radio', { name: 'Codex' }).count(), 0);
  await page.context().close();
});

test('New session: with a peer too, every machine is in one menu, and picking one from the peer starts it on this ah’s', { skip, timeout: 60_000 }, async () => {
  const page = await device(house.project);
  // A peer that answers for itself, with no joined hosts of its own.
  const peer = { ...(await state(house.hub)), hostname: 'attic', hosts: undefined, executionHosts: null, windows: [], history: [] };
  await overHttp(page);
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

test('Send to a new session on a peer: it says the session’s name, without the link only its own ah knows', { skip, timeout: 60_000 }, async () => {
  const page = await device(house.project);
  const { uid } = (await http(house.hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: house.project, label: 'Fix the login form', worktree: false } })).json();
  await until(async () => (await windowOf(house.hub, uid))?.harnessId, 20_000, 'an agent up on the hub');
  const peer = { ...(await state(house.hub)), hostname: 'attic', hosts: undefined, executionHosts: null, windows: [], history: [] };
  await overHttp(page);
  await page.route('**/h/attic/api/**', (r) => (new URL(r.request().url()).pathname.endsWith('/api/state') ? r.fulfill({ json: peer }) : r.fulfill({ status: 404, json: { error: 'not here' } })));
  await withState(page, (s) => void s.hosts.push({ name: 'attic', self: false, online: true }));
  await page.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  await page.locator('main').waitFor();
  await page.keyboard.press('Control+Shift+P');
  await page.locator('dialog.switcher[open] input').fill('Send to…');
  await page.getByRole('option', { name: /Send to…/ }).first().click();
  const send = page.locator('dialog.send-to');
  await send.getByLabel('Session to send to').selectOption({ label: 'New session…' });
  const theirs = (text: string) => text.split('\n', 1)[0] === `From #${uid}`;
  await until(async () => theirs(await send.locator('textarea').inputValue().catch(() => '')), 15_000, 'whose it is');
  await send.locator('textarea').press('End');
  await send.getByRole('button', { name: 'New session…' }).click();
  const words = () => page.locator('#ns-prompt').inputValue();
  await until(async () => theirs(await words().catch(() => '')), 8000, 'New session, with the link');
  await pick(page, 'attic');
  await showing(page, 'attic');
  assert.match(await words(), /^From "Fix the login form"/);
  await pick(page, 'far');
  await showing(page, 'far');
  assert.ok(theirs(await words()), 'a machine of this House knows it');
  await page.context().close();
});

/** The page as one whose ah says this: its state is the host's own, changed on the way. */
async function withState(page: Page, change: (s: any) => void) {
  const asked = async () => {
    const s = await state(house.hub);
    change(s);
    return s;
  };
  await overHttp(page);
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
      return r.fulfill({ json: { ok: true, hostId: body.hostId, host: 'far', cwd, requirements: cwd === '~/nowhere' ? [{ code: 'no_folder', blocking: true, message: 'There is no folder ~/nowhere on far.' }] : [{ code: 'uncommitted', blocking: false, message: '2 uncommitted files stay on desk.' }], notes: ['Ignored by git, so it stays on desk: node_modules/.'] } });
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
  await openLevel(page, 'More');
  await page.getByRole('menuitem', { name: 'Move to Another Machine…' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByText('“Ship the parser” stops on desk and goes on in the same conversation on far.').waitFor();
  await dialog.getByText('2 uncommitted files stay on desk.').waitFor();
  await dialog.getByText('Ignored by git, so it stays on desk: node_modules/.').waitFor();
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
  assert.deepEqual(asks.at(-1), { hostId: farId, cwd: '~/code/other', bring: { secrets: [] }, acceptWarnings: true });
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
  let files = 'one';
  const sent: unknown[] = [];
  await page.route(`**/api/sessions/${uid}/move`, async (r) => {
    const body = r.request().postDataJSON();
    if (body.preview) return r.fulfill({ json: { ok: true, hostId: hubId, host: 'desk', cwd: project, requirements: known ? [{ code: 'uncommitted', blocking: false, message: '1 uncommitted file stays on far.', state: `uncommitted:${files}` }] : [] } });
    if (body.acceptWarnings) sent.push(body.accepted);
    // Another file by the time it's asked: as many, and not the one agreed to.
    if (body.acceptWarnings && files === 'one') return (files = 'two'), r.fulfill({ status: 409, json: { error: "It wasn't moved: something changed on far. It runs where it was.", code: 'needs_confirmation' } });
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
  // Refused: it says so over the list as it is now, which is to be agreed to again.
  await dialog.getByRole('alert').getByText('something changed on far').waitFor();
  await dialog.getByText('1 uncommitted file stays on far.').waitFor();
  assert.equal(await dialog.getByLabel('Move it anyway').isChecked(), false);
  assert.equal(await dialog.getByRole('button', { name: 'Move to desk' }).isDisabled(), true);
  await shot(page, 'move-asks-again');
  await dialog.getByLabel('Move it anyway').check();
  await dialog.getByRole('button', { name: 'Move to desk' }).click();
  await page.locator('.toast', { hasText: 'Moved to desk' }).waitFor();
  assert.deepEqual(sent, [['uncommitted:one'], ['uncommitted:two']]);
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
  await openLevel(page, 'More');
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
  await page.getByRole('menuitem', { name: 'Attach a file' }).click({ force: true });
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
  await openLevel(page, 'More');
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

  const act = async (name: string, what: string) => {
    await row(name).getByRole('button', { name: `Actions for ${name}` }).click();
    await page.getByRole('menuitem', { name: what }).click();
  };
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
  await page.unrouteAll({ behavior: 'wait' });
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
  await small.unrouteAll({ behavior: 'wait' });
  await small.context().close();
});

/** The far host's part of what an ah too new for this build's server does: its files by name, what was put there, and what was asked. */
async function standIn(page: Page, farId: string) {
  const asked: { method: string; path: string; host: string | null; name?: string | null; body?: any }[] = [];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  let n = 0;
  const note = (r: import('playwright-core').Route) => {
    const u = new URL(r.request().url());
    const a = { method: r.request().method(), path: u.pathname, host: u.searchParams.get('host'), name: u.searchParams.get('name') ?? u.searchParams.get('path') };
    asked.push(a);
    return { ...a, q: u.searchParams };
  };
  await page.route('**/api/upload?*', async (r) => {
    const a = note(r);
    await r.fulfill({ json: { path: `/${a.host === farId ? 'far' : 'desk'}/ah/uploads/2026-01-01T00-00-00-00${n++}Z-${a.name}` } });
  });
  await page.route('**/api/fs/**', async (r) => {
    const a = note(r);
    if (a.host !== farId) return r.continue();
    if (a.path.endsWith('/list')) return r.fulfill({ json: { path: a.name, parent: null, roots: [a.name], entries: [{ name: 'only-on-far.md', type: 'file', size: 12, mtime: 1 }] } });
    if (a.path.endsWith('/complete')) return r.fulfill({ json: ['only-on-far.md'] });
    return a.name?.endsWith('.md') ? r.fulfill({ contentType: 'text/plain', body: 'Written on far' }) : r.fulfill({ contentType: 'image/png', body: png });
  });
  return asked;
}
const version = (n: number) => (s: any) => void (s.features.multiHostExecution = n);
const menu = async (page: Page) => {
  await page.getByRole('button', { name: 'More', exact: true }).first().click();
  await page.locator('[role=menu]').waitFor();
  return (await menuEntries(page)).all;
};

/** What a session offers on a desktop: its menu's items (left open), its side panel's, and its header's branch. */
const offered = async (page: Page) => {
  const panel = page.locator('.side-panel');
  if (!(await panel.count())) await page.getByRole('button', { name: 'Toggle panel' }).click();
  const names: string[] = [];
  if (await panel.count()) {
    names.push(...(await panel.getByRole('tab').allInnerTexts()));
    const more = panel.getByRole('button', { name: 'More panels' });
    if (await more.count()) {
      await more.click();
      names.push(...(await panel.getByRole('menuitem').locator('span:first-of-type').allInnerTexts()));
      await page.keyboard.press('Escape');
      await panel.getByRole('menuitem').first().waitFor({ state: 'detached' });
    }
  }
  if (await page.locator('.session-head').getByRole('button', { name: /^Switch branch/ }).count()) names.push('Switch branch…');
  return [...new Set([...names.map((t) => t.trim()), ...(await menu(page))])];
};

test('Settings → Hosts: what keeps a machine out of step is said, and its agents are checked again from here', { skip, timeout: 90_000 }, async () => {
  const { hub, farBin, project } = house;
  // This ah's own versions: a running one asks its CLIs by itself, a test's doesn't.
  await http(hub, 'POST', '/api/harnesses/check', { body: {} });
  const page = await device(project);
  await page.goto(url('#settings/hosts'), { waitUntil: 'domcontentloaded' });
  const far = page.locator('.house-hosts [data-host="far"]');
  await page.locator('.house-summary', { hasText: 'All in step.' }).waitFor();
  assert.equal(await page.locator('.house-hosts [data-host="desk"]').getByText(/in step/).count(), 0);
  assert.equal(await page.locator('.house-hosts [data-host="desk"]').getByRole('button').count(), 0, 'this one’s are in Settings → Agents');

  // An older CLI there: known once it's asked, and it says so by itself.
  const checkAgents = async () => {
    await far.getByRole('button', { name: 'Actions for far' }).click();
    await page.getByRole('menuitem', { name: 'Check agents' }).click();
  };
  writeFileSync(join(farBin, 'codex'), '#!/bin/sh\necho "codex 0.9.0"\n', { mode: 0o755 });
  try {
    await checkAgents();
    await far.getByText('Codex is older there: 0.9.0, and 1.0.0 here.').waitFor();
    await page.locator('.house-summary', { hasText: 'far needs attention.' }).waitFor();
    assert.equal(await far.getByText('All in step').count(), 0);
  } finally {
    copyFileSync(join(hub.dir, 'bin', 'codex'), join(farBin, 'codex'));
  }
  await checkAgents();
  await page.locator('.house-summary', { hasText: 'All in step.' }).waitFor();
  await page.context().close();

  // More of it, as the ah answers for a machine left behind and one that's away; and one from before it said any.
  const old = await device(project);
  let before = false;
  await old.route('**/api/hosts', async (r) => {
    const a = await (await r.fetch()).json();
    const there = a.hosts.find((h: any) => h.name === 'far');
    if (before) {
      delete a.summary;
      delete there.attention;
      there.features = { multiHostExecution: 9 };
    } else {
      there.attention = driftOf({ name: 'far', version: 'c0ffee00', updates: true, features: { ...there.features, hostPresets: 0 }, agents: [{ id: 'claude', available: true }], presets: [] }, { version: null, features: there.features, presets: [{ id: 'claude', name: 'Claude Code', command: 'claude', version: '2.1.0', available: true }, { id: 'codex', name: 'Codex', command: 'codex', version: '1.0.0', available: true }] }, { is: 'behind', by: 41 });
      a.hosts.push({ ...there, id: 'attic', name: 'attic', online: false, lastSeenAt: Date.now() / 1000 - 7200, attention: [] });
      a.summary = summaryOf([{ ...there, unknown: false }, { ...a.hosts.at(-1), unknown: false }]);
    }
    await r.fulfill({ json: a });
  });
  await old.goto(url('#settings/hosts'), { waitUntil: 'domcontentloaded' });
  await old.locator('.house-summary', { hasText: 'far needs attention. attic is away: in step when last here.' }).waitFor();
  assert.deepEqual(await old.locator('.host-attention li').allTextContents(), ['Its ah is 41 commits behind this one. Update it in Settings → System.', 'Codex isn’t installed there.', 'Its ah doesn’t have these yet: saying its own models and modes and checking its agents again.']);
  assert.equal(await old.locator('[data-host="attic"]').getByText('All in step').count(), 0, 'away: not said of now');
  await shot(old, 'drift-desktop');
  if (SHOTS) {
    await old.setViewportSize({ width: 390, height: 844 });
    await shot(old, 'drift-phone');
  }
  before = true;
  await old.reload({ waitUntil: 'domcontentloaded' });
  await old.locator('[data-host="far"]').getByText('Claude Code, Codex').waitFor();
  assert.equal(await old.getByText(/in step|needs attention/).count(), 0);
  await old.getByRole('button', { name: 'Actions for far' }).click();
  await old.getByRole('menuitem', { name: 'Test' }).waitFor();
  assert.equal(await old.getByRole('menuitem', { name: 'Check agents' }).count(), 0);
  await old.unrouteAll({ behavior: 'wait' });
  await old.context().close();
});

test('a session elsewhere: below what its ah can do there, the control isn’t shown; from then on it works, on its own machine’s files', { skip, timeout: 120_000 }, async () => {
  const { hub, farId, farProject, project } = house;
  const start = await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, label: 'Measure the tide', worktree: false, placement: { hostId: farId } } });
  const uid = start.json().uid as string;
  await until(async () => (await windowOf(hub, uid))?.harnessId, 15_000, 'up');
  await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'What is in /far/ah/uploads/2026-01-01T00-00-00-000Z-chart.png' } });

  const before = await device(project);
  await withState(before, version(4));
  await before.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  // Its picture isn't this ah's to show: a file, by its name.
  await before.locator('.msg.user .user-file', { hasText: 'chart.png' }).first().waitFor({ timeout: 20_000 });
  assert.equal(await before.locator('.msg.user .user-file').first().getAttribute('href'), null);
  const there = ['Switch branch…', 'Fork session…', 'Usage…', 'Terminal', 'Side chat', 'Snapshots', 'Preview', 'Keep going after limits and crashes'];
  const old = await offered(before);
  for (const item of [...there, 'Files', 'Stack', 'Copy attach command']) assert.ok(!old.includes(item), `${item} is hidden: ${old}`);
  assert.ok(!old.some((item) => item.startsWith('Continue in')), `nothing to continue in: ${old}`);
  // Escape closes the menu from inside it, and it takes focus a moment after it opens (longer on
  // a busy machine): pressed before that, the menu stays open and the page behind it inert.
  await before.waitForFunction(() => !!document.activeElement?.closest('[role=menu]'));
  await before.keyboard.press('Escape');
  await before.locator('[role=menu]').waitFor({ state: 'detached' });
  await before.getByRole('form', { name: 'Message composer' }).getByRole('button', { name: /^(Add|Attach|More)/ }).first().click();
  await before.getByRole('menuitem', { name: 'Attach a file' }).click({ force: true });
  await before.locator('.toast', { hasText: "Files can't be attached to a session on far yet" }).waitFor();
  await before.context().close();

  // New enough for all but its files.
  const five = await device(project);
  await withState(five, version(5));
  await five.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  await five.locator('.msg.user .user-file', { hasText: 'chart.png' }).first().waitFor({ timeout: 20_000 });
  const mid = await offered(five);
  for (const item of there) assert.ok(mid.includes(item), `${item} is shown: ${mid}`);
  assert.ok(!mid.includes('Files'));
  await five.context().close();

  const page = await device(project);
  await withState(page, version(7));
  const asked = await standIn(page, farId);
  await page.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  await page.locator('.msg.user .user-images img').first().waitFor({ timeout: 20_000 });
  const all = await offered(page);
  for (const item of [...there, 'Files']) assert.ok(all.includes(item), `${item} is shown: ${all}`);
  assert.ok(!all.includes('Copy attach command'), 'ah attach has no way there');
  assert.ok(!all.includes('Stack'), 'nor has a host that can’t tell which clone of its own it works in');
  await page.keyboard.press('Escape');
  await page.locator('[role=menu]').waitFor({ state: 'detached' });
  await page.locator('.side-panel').getByRole('tab', { name: 'Files' }).click();
  await page.getByText('only-on-far.md').first().waitFor();
  await shot(page, 'far-files-desktop');

  // What's attached goes to its machine, and the words name it there.
  await page.locator('.composer input[type=file]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('the plan') });
  await page.locator('.composer').getByText('plan.txt').first().waitFor();
  const up = asked.filter((a) => a.path === '/api/upload');
  assert.deepEqual(up.map((a) => [a.host, a.name]), [[farId, 'plan.txt']]);
  assert.deepEqual(asked.filter((a) => a.host !== farId), [], 'nothing of it asked of this ah');

  const nine = await device(project);
  await withState(nine, version(9));
  await nine.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  await nine.locator('.msg.user').first().waitFor({ timeout: 20_000 });
  assert.ok((await offered(nine)).includes('Stack'), 'one that can shows its stack');
  await nine.context().close();

  // The palette has the move too, for the session that's open.
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('another machine');
  await page.getByRole('option', { name: /Move to Another Machine…/ }).first().click();
  await page.locator('dialog[open]').getByText(/Measure the tide/).first().waitFor();
  await page.context().close();
});

test('New session: from 6, what’s attached follows to the machine picked', { skip, timeout: 60_000 }, async () => {
  const page = await device(house.project);
  await withState(page, version(6));
  const asked = await standIn(page, house.farId);
  const sent: string[] = [];
  await page.route('**/api/sessions/*/send', async (r) => {
    sent.push(r.request().postDataJSON().text);
    await r.fulfill({ json: { ok: true } });
  });
  await openNew(page);
  await pick(page, 'desk');
  await form(page).getByRole('textbox', { name: 'Message' }).fill('Look at this');
  await form(page).locator('input[type=file]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgo=', 'base64') });
  await form(page).locator('.ns-prompt').getByText('shot.png').first().waitFor();
  await pick(page, 'far');
  const ups = () => asked.filter((a) => a.path === '/api/upload').map((a) => a.host);
  await until(async () => ups().length === 2, 10_000, 'sent again to far');
  assert.deepEqual(ups(), [null, house.farId]);
  await form(page).locator('.ns-prompt').getByText('shot.png').first().waitFor();
  await page.waitForFunction(() => !(document.querySelector('.new-session .send-btn') as HTMLButtonElement | null)?.disabled);
  await form(page).getByRole('button', { name: /^Start / }).click();
  const uid = await opened(page);
  await until(async () => sent.length, 15_000, 'its first message');
  assert.equal((await windowOf(house.hub, uid))?.host?.id, house.farId);
  assert.match(sent[0], /\/far\/ah\/uploads\/\S+shot\.png/);
  assert.doesNotMatch(sent[0], /\/desk\//);
  await page.context().close();
});

test('New session: below 6, a file attached before it settles keeps it here, in a folder of this ah’s, and says why', { skip, timeout: 60_000 }, async () => {
  const { hub, farId, project, farProject } = house;
  // One project, cloned on both, last worked on there.
  const [here, there] = [project, farProject].map((dir) => join(dirname(dir), 'buoy'));
  for (const dir of [here, there]) {
    mkdirSync(dir, { recursive: true });
    for (const a of [['init', '-q'], ['remote', 'add', 'origin', 'https://example.com/me/buoy']]) execFileSync('git', ['-C', dir, ...a]);
  }
  for (const [cwd, hostId] of [[here, null], [there, farId]]) assert.equal((await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd, worktree: false, ...(hostId ? { placement: { hostId } } : {}) } })).status, 201);
  const page = await device(there);
  await withState(page, version(5));
  let go = () => {};
  const held = new Promise<void>((r) => (go = r));
  await page.route('**/api/hosts/last?*', async (r) => (await held, r.continue()));
  await page.goto(url('#new'), { waitUntil: 'domcontentloaded' });
  await form(page).locator('input[type=file]').setInputFiles({ name: 'shot.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
  await form(page).locator('.composer-file:not(.uploading)', { hasText: 'shot.txt' }).waitFor();
  go();
  await form(page).getByText("far can't read attached files yet. This starts on desk.").waitFor();
  await page.waitForFunction(() => !(document.querySelector('.new-session .send-btn') as HTMLButtonElement | null)?.disabled);
  await showing(page, 'desk');
  assert.equal(await pathOf(page), here);
  assert.equal(await form(page).locator('.composer-file', { hasText: 'shot.txt' }).count(), 1);
  await page.context().close();
});

test('New session steps aside for wherever you go, and opens again as it was left', { skip, timeout: 120_000 }, async () => {
  const { hub, project } = house;
  const other = join(dirname(project), 'other');
  mkdirSync(other, { recursive: true });
  const made = await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, worktree: false, label: 'Over there' } });
  assert.equal(made.status, 201);
  const page = await device(project);
  await page.goto(url('#notes'), { waitUntil: 'domcontentloaded' });
  const start = async () => {
    await page.locator('.new-btn', { hasText: 'New session' }).click();
    await form(page).waitFor();
  };
  const nav = (name: string) => page.locator('.nav-item', { hasText: name }).click();
  await start();
  await form(page).getByRole('radio', { name: 'Codex' }).click();
  for (const [at, what] of [['Model', 'GPT X'], ['Effort', 'High']]) {
    await setting(page, at).click();
    await choices(page, at).getByRole('button', { name: new RegExp(`^${what}`) }).click();
    await choices(page, at).waitFor({ state: 'detached' });
  }
  await folder(page).click();
  await form(page).getByLabel('Folder', { exact: true }).fill(other);
  await page.keyboard.press('Escape');
  await form(page).locator('#ns-prompt').fill('Tidy the parser');

  /** Nothing over the page, at `where`; and New session, opened again, as it was. */
  const aside = async (how: string, where: string) => {
    await page.waitForFunction((at) => location.hash === at && !document.querySelector('.new-session'), where, { timeout: 5000 }).catch(async () => assert.fail(`${how}: at ${await page.evaluate(() => location.hash)}, ${await form(page).count()} New session over the page; wanted ${where}`));
    await start();
    assert.equal(await form(page).locator('#ns-prompt').inputValue(), 'Tidy the parser', `${how}: the words are kept`);
    assert.equal(await form(page).getByRole('radio', { name: 'Codex' }).getAttribute('aria-checked'), 'true', `${how}: the agent is kept`);
    assert.deepEqual(await form(page).locator('.ns-set.own').allTextContents(), ['Model GPT X', 'Effort High'], `${how}: the model and effort are kept`);
    assert.equal(await pathOf(page), other, `${how}: the folder is kept`);
  };
  const session = `#${made.json().uid}`;
  await nav('Review');
  await aside('another page', '#review');
  await nav('Review');
  await aside('the page under it', '#review');
  await page.locator('.side-session', { hasText: 'Over there' }).first().click();
  await aside('a session', session);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await aside('Settings', '#settings');
  await page.goBack();
  await aside('Back', session);
  await page.goForward();
  await aside('Forward', '#settings');
  await page.keyboard.press('Control+Shift+Digit4');
  await aside('the keyboard', '#review');
  await page.keyboard.press('Control+Shift+K');
  await page.locator('dialog.switcher[open] input').fill('Over there');
  await page.locator('dialog.switcher[open] [role=option]', { hasText: 'Over there' }).first().waitFor();
  await page.keyboard.press('Enter');
  await aside('the switcher', session);
  // Escape closes it and goes nowhere.
  await page.keyboard.press('Escape');
  await aside('Escape', session);

  // A link to it opens it from anywhere, over whatever stood there, and Back leads where you were.
  await nav('Jobs');
  await page.waitForFunction(() => location.hash === '#jobs');
  await page.evaluate(() => (location.hash = '#new'));
  await form(page).waitFor();
  await page.waitForTimeout(800);
  assert.equal(await form(page).count(), 1, 'the link leaves it open');
  await page.goBack();
  await aside('Back after the link', '#jobs');
  await page.context().close();
});

test('New session as it was left: a project’s own + is for that project, and a dangerous mode is chosen again each time', { skip, timeout: 60_000 }, async () => {
  const { hub, project } = house;
  const mine = join(dirname(project), 'mine');
  mkdirSync(mine, { recursive: true });
  assert.equal((await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, worktree: false, label: 'At home' } })).status, 201);
  const page = await device(project);
  await withState(page, (s) => {
    for (const p of [...s.presets, ...s.executionHosts.flatMap((h: any) => h.presets ?? [])]) if (p.id === 'codex') p.modes = [{ id: 'default', name: 'Ask' }, { id: 'plan', name: 'Plan' }, { id: 'yolo', name: 'Skip permissions', dangerous: true }];
  });
  await page.goto(url(), { waitUntil: 'domcontentloaded' });
  const start = () => page.locator('.new-btn', { hasText: 'New session' }).click();
  const permit = async (what: string) => {
    await setting(page, 'Permissions').click();
    await choices(page, 'Permissions').getByRole('button', { name: new RegExp(what) }).click();
    await setting(page, 'Permissions').filter({ hasText: what }).waitFor();
  };
  await start();
  await form(page).getByRole('radio', { name: 'Codex' }).click();
  await folder(page).click();
  await form(page).getByLabel('Folder', { exact: true }).fill(mine);
  await page.keyboard.press('Escape');
  await permit('Plan');
  await page.keyboard.press('Escape');
  await start();
  await setting(page, 'Permissions').filter({ hasText: 'Plan' }).waitFor();
  await permit('Skip permissions');
  await page.keyboard.press('Escape');
  await start();
  await setting(page, 'Permissions').filter({ hasText: 'Ask' }).waitFor();
  assert.equal(await pathOf(page), mine);
  // Its + shows while you're over its heading.
  await page.locator(`.side-label[data-flip="g:${basename(project)}"]`).hover();
  await page.getByRole('button', { name: `New session in ${basename(project)}`, exact: true }).first().click();
  await form(page).waitFor();
  await page.waitForFunction((name) => document.querySelector('.new-session .ns-where')?.textContent?.includes(name), basename(project));
  assert.equal(await pathOf(page), project, 'asked for a project while it is open, it is that project’s');
  await page.keyboard.press('Escape');
  await form(page).waitFor({ state: 'detached' });
  await start();
  assert.equal(await pathOf(page), project, 'and still is when it opens again');
  assert.equal(await form(page).getByRole('radio', { name: 'Codex' }).getAttribute('aria-checked'), 'true');
  await page.context().close();
});

test('Usage, and Checkouts: a machine of their own choice, this ah first, one that’s away not to be picked', { skip, timeout: 60_000 }, async () => {
  const { farId, project } = house;
  const page = await device(project);
  const away = (s: any) => {
    version(7)(s);
    s.executionHosts.push({ ...s.executionHosts.find((h: any) => h.kind === 'runner'), id: 'away', name: 'attic', online: false });
  };
  await withState(page, away);
  const asked: string[] = [];
  const row = (key: string, uid: string | null, n: number) => ({ key, provider: 'anthropic', harness: 'claude', model: key, uid, tokens: { input: n, output: n, cacheRead: n, cacheWrite: 0, reasoning: 0, source: 'local_telemetry' }, messages: 3, sessions: 1, cost: { estimateUsd: 1.25, basis: 'list', unpricedTokens: 0, billing: null } });
  await page.route('**/api/usage*', async (r) => {
    const q = new URL(r.request().url()).searchParams;
    asked.push(`usage ${q.get('host')}`);
    const far = q.get('host') === farId;
    await r.fulfill({ json: { from: q.get('from'), to: q.get('to'), by: q.get('by'), rows: q.get('by') === 'session' ? [row('s', 'elsewhere-1', 5000)] : [row(far ? 'claude-on-far' : 'claude-on-desk', null, 5000)], notes: { tokens: '', cost: '', listPricesAsOf: '2026-01-01' } } });
  });
  const tree = (path: string) => ({ id: 'c1', repoRoot: '/far/code/tides', repoName: 'tides', path, kind: 'worktree', managed: true, branch: 'moon', baseSha: 'abc', baseBranch: 'main', lifecycle: 'retained', pinned: false, exists: true, owner: null, liveSessions: [], dirty: 0, ahead: 1, merged: false, changedFiles: [], overlaps: [], integration: null, ports: null, sizeBytes: 5_000_000, sizePartial: false, sizeTooLarge: false, reclaimable: false, reclaimReason: '', createdAt: 1, lastActivityAt: 1, archivedAt: null, reclaimedAt: null });
  await page.route('**/api/checkouts*', async (r) => {
    const host = new URL(r.request().url()).searchParams.get('host');
    asked.push(`checkouts ${host}`);
    const c = tree('/far/code/.worktrees/tides/moon');
    const storage = { totalBytes: 5_000_000, activeBytes: 0, retainedBytes: 5_000_000, reclaimableBytes: 0, counts: { total: 1, active: 0, retained: 1, archived: 0, reclaimed: 0, reclaimable: 0 }, gcEnabled: true, diskFreeBytes: 9e9, diskBudgetBytes: null, minFreeBytes: null, underPressure: false, overBudget: false };
    const policy = { autoIsolate: true, gcEnabled: true, gcIntervalSeconds: 3600, mergedRetentionHours: 24, unmergedRetentionDays: 7, diskBudgetBytes: null, minFreeBytes: null };
    await r.fulfill({ json: { repositories: host !== farId ? [] : [{ repoRoot: c.repoRoot, name: 'tides', trunk: 'main', activeCount: 0, overlapCount: 0, checkouts: [c], storage }], checkouts: host !== farId ? [] : [c], storage, policy } });
  });
  const choice = page.getByRole('combobox', { name: 'Machine' });
  await page.goto(url('#usage'), { waitUntil: 'domcontentloaded' });
  await choice.waitFor();
  assert.deepEqual(await choice.locator('option').evaluateAll((l) => (l as HTMLOptionElement[]).map((o) => [o.text, o.disabled])), [['desk', false], ['far', false], ['attic (unavailable)', true]]);
  await page.getByText('claude-on-desk').first().waitFor();
  await page.getByRole('link', { name: 'Download CSV' }).first().waitFor();
  await choice.selectOption('far');
  await page.getByText('claude-on-far').first().waitFor();
  assert.equal(await page.getByText('claude-on-desk').count(), 0);
  assert.equal(await page.getByRole('link', { name: 'Download CSV' }).count(), 0, 'the file is this ah’s own');
  assert.ok(asked.includes(`usage ${farId}`));
  await shot(page, 'usage-desktop');
  if (SHOTS) {
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'usage-phone');
    await page.setViewportSize({ width: 1280, height: 860 });
  }

  await page.goto(url(), { waitUntil: 'domcontentloaded' });
  await page.locator('.side-session').first().waitFor();
  const worktrees = page.locator('.side-foot').getByRole('button', { name: 'Worktrees' });
  await worktrees.click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('combobox', { name: 'Machine' }).selectOption('far');
  const moon = dialog.locator('.list-row', { hasText: 'moon' });
  await moon.waitFor();
  await shot(page, 'checkouts-desktop');
  if (SHOTS) {
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'checkouts-phone');
    await page.setViewportSize({ width: 1280, height: 860 });
  }
  const starts: any[] = [];
  await page.route('**/api/windows', async (r) => {
    starts.push(r.request().postDataJSON());
    await r.fulfill({ status: 503, json: { error: 'not now', code: 'host_unavailable' } });
  });
  // A right click on it opens its menu over the dialog, where it can be pressed; Escape closes only that.
  await moon.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Keep from cleanup' }).click({ trial: true });
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  assert.equal(await dialog.count(), 1);
  await moon.hover();
  await dialog.getByRole('button', { name: 'Shell', exact: true }).click();
  await until(async () => starts.length === 1, 5000, 'a shell asked for');
  assert.deepEqual([starts[0].preset, starts[0].cwd, starts[0].placement], ['shell', '/far/code/.worktrees/tides/moon', { hostId: farId }]);
  if (!(await dialog.count())) {
    await worktrees.click();
    await dialog.getByRole('combobox', { name: 'Machine' }).selectOption('far');
  }
  // Another session beside it starts on that machine, in that folder.
  await dialog.getByRole('button', { name: 'New session in tides' }).click();
  await showing(page, 'far');
  assert.equal(await pathOf(page), '/far/code/tides');
  await page.context().close();
});

test('a job starts its agent on the machine picked, in the project’s folder there, and stays there when it’s edited', { skip, timeout: 90_000 }, async () => {
  const { hub, farId, project, farProject } = house;
  // Where the project is on far is known from a session there.
  const known = await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, worktree: false, placement: { hostId: farId } } });
  assert.equal(known.status, 201, known.body);
  const page = await device(project);
  await page.goto(url('#jobs'), { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'New job' }).first().click();
  const editor = page.locator('dialog.job-editor');
  await editor.getByRole('combobox', { name: 'Project' }).selectOption({ label: 'Another folder…' });
  await editor.getByLabel('Folder').fill(project);
  await editor.getByRole('combobox', { name: 'Machine' }).selectOption('far');
  await page.waitForFunction((at) => (document.querySelector('.job-editor input[placeholder="~/code/project"]') as HTMLInputElement).value === at, farProject);
  // Its agents' models there, and not this ah's.
  await editor.getByText('Options', { exact: true }).click();
  await editor.getByRole('combobox', { name: 'Agent' }).selectOption('codex');
  assert.deepEqual(await editor.getByRole('combobox', { name: 'Model' }).locator('option').allTextContents(), ['Default', 'GPT Far']);
  await editor.getByRole('combobox', { name: 'Agent' }).selectOption('claude');
  await editor.getByLabel('What to ask', { exact: true }).fill('Count the boats');
  await shot(page, 'job-desktop');
  await editor.getByRole('button', { name: 'Start' }).click();
  await editor.waitFor({ state: 'detached' });
  await page.locator('.job-row').getByText(/ on far/).first().waitFor();
  const job = (await http(hub, 'GET', '/api/jobs')).json().jobs.find((j: any) => j.name === 'Count the boats');
  assert.deepEqual([job.action.hostId, job.action.cwd], [farId, farProject]);
  const uid = await until(async () => (await http(hub, 'GET', `/api/jobs/${job.id}`)).json().runs[0]?.sessionUid, 20_000, 'a run of it');
  assert.equal((await until(async () => await windowOf(hub, uid), 15_000, 'its session')).host.id, farId);

  const row = page.locator('.job-row', { hasText: 'Count the boats' });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  assert.equal(await editor.getByRole('combobox', { name: 'Machine' }).inputValue(), farId);
  await editor.getByLabel('What to ask', { exact: true }).fill('Count them again');
  await editor.getByRole('button', { name: 'Save' }).click();
  await editor.waitFor({ state: 'detached' });
  const after = (await http(hub, 'GET', `/api/jobs/${job.id}`)).json();
  assert.deepEqual([after.action.prompt, after.action.hostId], ['Count them again', farId]);
  await page.context().close();
});

test('a job started while its folder on the machine just picked is still being found waits for it', { skip, timeout: 60_000 }, async () => {
  const { hub, farId, project, farProject } = house;
  const known = await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, worktree: false, placement: { hostId: farId } } });
  assert.equal(known.status, 201, known.body);
  const page = await device(project);
  await page.route('**/api/hosts/last**', async (route) => (await new Promise((r) => setTimeout(r, 1500)), await route.continue()));
  await page.goto(url('#jobs'), { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'New job' }).first().click();
  const editor = page.locator('dialog.job-editor');
  await editor.getByRole('combobox', { name: 'Project' }).selectOption({ label: 'Another folder…' });
  await editor.getByLabel('Folder').fill(project);
  await editor.getByLabel('What to ask', { exact: true }).fill('Count the sails');
  await editor.getByRole('combobox', { name: 'Machine' }).selectOption('far');
  await editor.getByRole('button', { name: 'Start' }).click();
  await editor.waitFor({ state: 'detached' });
  const job = (await http(hub, 'GET', '/api/jobs')).json().jobs.find((j: any) => j.name === 'Count the sails');
  assert.deepEqual([job.action.hostId, job.action.cwd], [farId, farProject]);
  await page.context().close();
});

test('a Chief of Staff runs on the machine picked for it', { skip, timeout: 60_000 }, async () => {
  const { hub, farId, project } = house;
  assert.ok((await http(hub, 'POST', '/api/spaces', { body: { name: 'Harbour' } })).status < 300);
  const page = await device(project);
  await page.goto(url(), { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Harbour', exact: true }).click();
  await page.getByRole('button', { name: 'Harbour Space' }).click();
  await page.getByRole('menuitem', { name: 'Start Chief of Staff…' }).click();
  const dialog = page.locator('dialog.space-dialog[open]');
  assert.equal(await dialog.getByRole('combobox', { name: 'Machine' }).inputValue(), '', 'this ah, until another is picked');
  await dialog.getByRole('combobox', { name: 'Machine' }).selectOption('far');
  await dialog.getByText(/^(Runs in|Creates) \S+/).waitFor();
  await shot(page, 'chief-desktop');
  if (SHOTS) {
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'chief-phone');
    await page.setViewportSize({ width: 1280, height: 860 });
  }
  await dialog.getByRole('button', { name: 'Start Chief of Staff' }).click();
  const chief = await until(async () => (await state(hub)).windows.find((w: any) => w.supervision?.role === 'chief'), 15_000, 'a Chief');
  assert.deepEqual([chief.host?.id, chief.space], [farId, 'Harbour']);
  // A session started there in its Space is that Chief's, and New session says so first; in no Space, nobody's.
  await openNew(page);
  await pick(page, 'far');
  const whose = async (space: string) => {
    await setting(page, 'Space').click();
    await choices(page, 'Space').getByRole('button', { name: space }).click();
    return (await setting(page, 'Supervision').locator('.ns-set-value').innerText()).trim();
  };
  assert.equal(await whose('Harbour'), chief.title);
  assert.equal(await whose('No Space'), 'Independent');
  assert.equal(await whose('Harbour'), chief.title);
  const before = new Set((await state(hub)).windows.map((w: any) => w.uid));
  await form(page).getByRole('button', { name: /^Start / }).click();
  const made = await until(async () => (await state(hub)).windows.find((w: any) => !before.has(w.uid)), 15_000, 'started');
  assert.deepEqual([made.host?.id, made.supervision?.managedBy], [farId, chief.uid], 'the one it named');
  await page.context().close();
});

/** The House without its other machine, as its ah says it once the last one is removed. */
const alone = (s: any) => void (s.executionHosts = null);

test('a machine removed while it’s chosen: nothing starts on this ah instead, until that’s picked', { skip, timeout: 90_000 }, async () => {
  const { hub, project } = house;
  assert.ok((await http(hub, 'POST', '/api/spaces', { body: { name: 'Lighthouse' } })).status < 300);
  const page = await device(project);
  let gone = false;
  await withState(page, (s) => gone && alone(s));
  const asked: any[] = [];
  await page.route('**/api/windows', async (r) => (asked.push(r.request().postDataJSON()), r.fulfill({ status: 503, json: { error: 'not now' } })));
  await page.goto(url(), { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Lighthouse', exact: true }).click();
  await page.getByRole('button', { name: 'Lighthouse Space' }).click();
  await page.getByRole('menuitem', { name: 'Start Chief of Staff…' }).click();
  const dialog = page.locator('dialog.space-dialog[open]');
  const where = dialog.getByRole('combobox', { name: 'Machine' });
  const start = dialog.getByRole('button', { name: 'Start Chief of Staff' });
  await where.selectOption('far');
  await dialog.getByText(/^(Runs in|Creates) \S+/).waitFor();
  gone = true;
  await dialog.getByText('That machine isn’t in this House any more. Choose another.').waitFor();
  assert.equal(await start.isDisabled(), true);
  await where.selectOption({ label: 'This host' });
  await start.click();
  await until(async () => asked.length, 5000, 'asked');
  assert.equal(asked[0].placement, undefined);
  await page.context().close();

  const fresh = await device(project);
  gone = false;
  await withState(fresh, (s) => gone && alone(s));
  await openNew(fresh);
  await pick(fresh, 'far');
  await form(fresh).getByRole('textbox', { name: 'Message' }).fill('Trim the lamp');
  gone = true;
  await form(fresh).getByText('That machine isn’t in this House any more. Choose another.').waitFor();
  assert.equal(await form(fresh).locator('.send-btn').isDisabled(), true);
  await pick(fresh, 'desk');
  await form(fresh).getByText('isn’t in this House any more').waitFor({ state: 'detached' });
  await fresh.context().close();
});

test('a job whose machine left is put on this ah; one that names this ah by its id is this ah’s', { skip, timeout: 90_000 }, async () => {
  const { hub, farId, project } = house;
  const hosts = (await http(hub, 'GET', '/api/hosts')).json().hosts;
  const hubId = hosts.find((h: any) => h.kind === 'local').id as string;
  const trigger = { kind: 'cron', expr: '0 4 * * *', tz: 'UTC' };
  const add = async (name: string, hostId: string) => {
    const r = await http(hub, 'POST', '/api/jobs', { body: { name, trigger, action: { kind: 'launch', preset: 'claude', cwd: project, prompt: name, hostId } } });
    assert.equal(r.status, 201, r.body);
    return r.json().id as string;
  };
  const left = await add('Wind the clock', farId);
  const own = await add('Wax the floor', hubId);
  const page = await device(project);
  await withState(page, alone);
  const saved: Array<[string, any]> = [];
  await page.route('**/api/jobs/*', async (r) => {
    if (r.request().method() !== 'PATCH') return r.continue();
    saved.push([r.request().url().split('/').pop()!, r.request().postDataJSON()]);
    await r.continue();
  });
  await page.goto(url('#jobs'), { waitUntil: 'domcontentloaded' });
  const editor = page.locator('dialog.job-editor');
  const edit = async (name: string) => {
    const row = page.locator('.job-row', { hasText: name });
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit…' }).click();
    await editor.waitFor();
  };
  await edit('Wind the clock');
  const where = editor.getByRole('combobox', { name: 'Machine' });
  assert.equal(await where.inputValue(), farId);
  await where.selectOption({ label: 'This host' });
  await page.waitForFunction(() => !(document.querySelector('.job-editor button[type=submit], .job-editor .btn.primary') as HTMLButtonElement).disabled);
  await editor.getByRole('button', { name: 'Save' }).click();
  await editor.waitFor({ state: 'detached' });
  await edit('Wax the floor');
  await where.waitFor({ state: 'detached' });
  await editor.getByRole('button', { name: 'Save' }).click();
  await editor.waitFor({ state: 'detached' });
  assert.deepEqual(saved.map(([id, b]) => [id, b.action.hostId ?? null, b.action.cwd]), [[left, null, project], [own, null, project]]);
  await page.context().close();
});

test('a session elsewhere, below what its ah can do: no subagents, no terminal in its row’s menu, and a draft’s files are let go', { skip, timeout: 90_000 }, async () => {
  const { hub, farId, farProject, project } = house;
  const uid = (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, label: 'Sweep the stairs', worktree: false, placement: { hostId: farId } } })).json().uid as string;
  await until(async () => (await windowOf(hub, uid))?.harnessId, 15_000, 'up');
  await http(hub, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: 'Read /desk/ah/uploads/2026-01-01T00-00-00-000Z-plan.txt first', device: 'x', client: 'y' } });
  const seen = async (n: number) => {
    const page = await device(project);
    await withState(page, (s) => {
      version(n)(s);
      const w = s.windows.find((x: any) => x.uid === uid);
      if (w) w.subagents = { total: 2, active: 1, completed: 1, failed: 0, rev: 1 };
    });
    await page.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
    await page.locator('.session-pills .pill', { hasText: 'far' }).waitFor();
    return page;
  };
  const rowMenu = async (page: Page) => {
    await page.locator('.side-row', { hasText: 'Sweep the stairs' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy link' }).waitFor();
    const items = (await menuEntries(page)).all;
    await page.keyboard.press('Escape');
    return items;
  };
  const before = await seen(4);
  await before.locator('.toast', { hasText: "Attached files were left out: far can't read them yet" }).waitFor();
  assert.equal(await before.locator('.composer-file').count(), 0);
  assert.equal(await before.locator('.subagents-pill').count(), 0);
  assert.ok(!(await rowMenu(before)).some((t) => t.startsWith('Terminal')));
  await before.context().close();
  const now = await seen(5);
  await now.locator('.subagents-pill').first().waitFor();
  assert.ok((await rowMenu(now)).some((t) => t.startsWith('Terminal')));
  // The pill opens their dialog (its code isn't in the page's first load).
  await now.locator('.subagents-pill').first().click();
  await now.getByRole('dialog', { name: 'Subagents' }).waitFor();
  // On a phone it's a sheet from edge to edge, down to the screen's end.
  await now.setViewportSize({ width: 390, height: 844 });
  await now.locator('.app.narrow').waitFor();
  const sheet = () => now.getByRole('dialog', { name: 'Subagents' }).evaluate((el) => { const r = el.getBoundingClientRect(); return [r.left, r.right, r.bottom].map(Math.round).join(); });
  await until(async () => (await sheet()) === '0,390,844', 5000, 'edge to edge');
  // There the pill is its mark and a number, so the title has the room; its name says the rest.
  const pill = now.locator('.subagents-pill');
  assert.equal((await pill.innerText()).replace(/\s+/g, ' ').trim(), '⑃ 1');
  assert.equal(await pill.getAttribute('aria-label'), 'Subagents, 1 active');
  const title = await now.locator('.session-head .name').evaluate((el) => [el.scrollWidth, el.clientWidth]);
  assert.ok(title[0] <= title[1], `its title is whole: ${title}`);
  await now.context().close();
});

test('a session that moved: what was open stays as it was, and its draft’s files follow', { skip, timeout: 90_000 }, async () => {
  const { hub, farId } = house;
  const project = join(hub.dir, 'files');
  writeFileSync(join(project, 'log.md'), 'Written on the desk');
  const uid = (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, label: 'Keeper', worktree: false } })).json().uid as string;
  await until(async () => (await windowOf(hub, uid))?.harnessId, 15_000, 'up');
  await say(hub, uid, `Read [the log](${join(project, 'log.md')})`);
  let moved = false;
  const at = (s: any) => {
    version(6)(s);
    if (moved) s.windows.find((x: any) => x.uid === uid).host = { id: farId, name: 'far', online: true, lastSeenAt: null };
  };
  const page = await device(project);
  await withState(page, at);
  await page.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  await page.locator('.msg.user', { hasText: 'the log' }).first().getByRole('link', { name: 'the log' }).click();
  const open = page.locator('.file-preview');
  await open.getByText('Written on the desk').waitFor();
  const asked = await standIn(page, farId);
  moved = true;
  await page.locator('.session-pills .pill', { hasText: 'far' }).waitFor({ state: 'attached' });
  await page.waitForTimeout(300);
  assert.equal(await open.getByText('Written on the desk').count(), 1);
  assert.deepEqual(asked.filter((a) => a.name === join(project, 'log.md')), [], 'not asked of far, which has its own at that path');
  await page.context().close();

  // Left in its box before it moved, with a file this ah has.
  const path = join(project, 'ah', 'uploads', '2026-12-20T11-00-00-000Z-tides.txt');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'high at noon');
  await http(hub, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: `Check ${path}`, device: 'x', client: 'y' } });
  const back = await device(project);
  await withState(back, at);
  const ups: Array<[string | null, string | null]> = [];
  await back.route('**/api/upload?*', async (r) => {
    ups.push([new URL(r.request().url()).searchParams.get('host'), r.request().postData()]);
    await r.fulfill({ json: { path: '/far/ah/uploads/2026-01-01T00-00-00-000Z-tides.txt' } });
  });
  await back.route('**/api/fs/**', (r) => (new URL(r.request().url()).searchParams.get('host') === farId ? r.fulfill({ status: 404, json: { error: 'no such file' } }) : r.continue()));
  await back.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  await until(async () => ups.length, 15_000, 'put on far');
  assert.deepEqual(ups, [[farId, 'high at noon']]);
  await back.locator('.composer-file:not(.uploading)', { hasText: 'tides.txt' }).waitFor();
  await back.context().close();
});

test('a search hit on another machine says which, and opens by its session', { skip, timeout: 60_000 }, async () => {
  const { hub, farId, farProject, project } = house;
  const uid = (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, label: 'Count the gulls', worktree: false, placement: { hostId: farId } } })).json().uid as string;
  await until(async () => (await windowOf(hub, uid))?.harnessId, 15_000, 'up');
  const page = await device(project);
  await withState(page, version(7));
  const hit = { kind: 'transcript', host: 'far', hostId: farId, ref: null, uid, harness: 'claude', harnessId: 'x', title: 'Count the gulls', cwd: farProject, at: Date.now(), matches: 1, excerpts: [{ seq: 1, msgId: null, role: 'user', at: 1, snippet: 'forty gulls' }] };
  await page.route(/\/api\/search(\/all)?\?/, async (r) => {
    const got = await r.fetch();
    const body: any = await got.json();
    await r.fulfill({ json: { ...body, results: [hit] } });
  });
  await page.goto(url('#search'), { waitUntil: 'domcontentloaded' });
  await page.getByRole('searchbox').or(page.getByRole('combobox')).or(page.getByRole('textbox')).first().fill('gulls');
  const row = page.locator('.search-hit', { hasText: 'Count the gulls' });
  await row.waitFor();
  assert.match((await row.textContent()) ?? '', /far/);
  await shot(page, 'search-desktop');
  await row.locator('.search-hit-head').click();
  await page.waitForFunction((u) => location.hash.startsWith(`#${u}`), uid);
  await page.unrouteAll({ behavior: 'wait' });
  await page.context().close();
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

  // At work as its machine goes: nothing says it still is.
  await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 60000 LOUD' } });
  await until(async () => (await windowOf(hub, uid))?.status === 'busy', 15_000, 'at work');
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
  await fresh.locator('.row', { hasText: 'Record the jump' }).locator('.status-word', { hasText: 'offline' }).waitFor();
  // In the sidebar's one line too: which machine, and that it can't be reached, in words.
  const dimmed = fresh.locator('.side-session.away', { hasText: 'Record the jump' });
  await dimmed.locator('.side-machine', { hasText: /^far$/ }).waitFor();
  await dimmed.locator('.status-word', { hasText: 'offline' }).waitFor();
  await shot(fresh, 'inbox-desktop-unavailable');
  await page.goto(url(), { waitUntil: 'domcontentloaded' });
  const row = page.locator('.row', { hasText: 'Record the jump' });
  await row.locator('.status-word', { hasText: 'offline' }).waitFor();
  assert.match((await row.locator('.sub').textContent()) ?? '', /^far · proj/);
  await shot(page, 'inbox-phone-unavailable');
  await page.goto(url(`#${uid}`), { waitUntil: 'domcontentloaded' });
  await page.locator('.session-line', { hasText: /offline$/i }).waitFor();
  await page.locator('.session-head .session-location', { hasText: /^far · proj/ }).waitFor();
  await page.getByText("far is unavailable. The conversation shows once it's back.").waitFor();
  await shot(page, 'session-phone-unavailable');
  house.wire.mend();
  await until(async () => (await hostNamed(hub, 'far')).online, 15_000, 'back');
  for (const p of [page, fresh]) await p.context().close();
  assert.deepEqual(errors, []);
});
