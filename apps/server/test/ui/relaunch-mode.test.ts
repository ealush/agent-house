// Real page → disposable host → a stand-in Codex whose YOLO only a relaunch reaches (as agy's
// is): picked while the agent works, the page asks to stop and relaunch, the host stops the turn,
// restarts the conversation in YOLO, and the agent is asked to carry on. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { bedDir, fakePresets, launch, say, transcriptOf, windows } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_RELAUNCH_MODE_SHOTS;
let ah: Ah & { project: string };
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-relaunch-mode-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const bed = bedDir();
  const presets = fakePresets(bed.bin).map((p) => (p.id === 'codex' ? { ...p, modes: [{ id: 'default', name: 'Ask' }, { id: 'yolo', name: 'YOLO', args: ['--yolo'], dangerous: true }] } : p));
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = Object.assign(await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets }, bed.dir), { project: bed.project });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test('YOLO picked while the agent works: stop and relaunch in it, and the agent carries on', { skip, timeout: 120_000 }, async () => {
  const s = await launch(ah, 'codex', ah.project);
  await say(ah, s.uid, 'hello');
  assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'SLOW 60000' } })).status, 200);
  await until(async () => (await windows(ah)).find((w) => w.uid === s.uid)?.status === 'busy', 15_000, 'working');

  const page = await (await browser.newContext({ ...devices['Desktop Chrome'], colorScheme: 'dark' })).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${s.uid}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Session settings', exact: true }).click();
  await page.getByRole('dialog', { name: 'Session settings', exact: true }).getByRole('button', { name: /^Permissions/ }).click();
  await page.getByRole('button', { name: /YOLO/ }).click();
  // No mode cycle to try first: the relaunch's confirm, which says what happens to the turn under way.
  const dialog = page.getByRole('dialog').filter({ hasText: 'Stop and relaunch with YOLO mode?' });
  await dialog.waitFor({ timeout: 10_000 });
  assert.match((await dialog.textContent()) ?? '', /Codex stops what it's doing, restarts with the new setting and carries on/);
  if (shots) await page.waitForTimeout(600).then(() => page.screenshot({ path: join(shots, 'desktop-yolo-while-working.png') }));
  await dialog.getByRole('button', { name: 'Stop and relaunch' }).click();
  await page.locator('.toast', { hasText: 'Relaunched with YOLO mode' }).waitFor({ timeout: 30_000 });

  const back = await until(async () => (await windows(ah)).find((w) => w.harnessId === s.harnessId && w.uid !== s.uid && w.agent === 'codex'), 30_000, 'relaunched');
  assert.equal(back.launchMode, 'yolo');
  await until(async () => (await transcriptOf(ah, back.uid))?.includes('Got: I restarted you in YOLO mode, which stopped the step you were on'), 30_000, 'asked to carry on');
  if (shots) await page.screenshot({ path: join(shots, 'desktop-yolo-relaunched.png') });
  assert.deepEqual(errors, []);
});

for (const saved of [true, false])
  test(`a relaunch takes your words along: ${saved ? 'a draft the host has' : 'one it never got'}, a line over the box, a message not sent`, { skip, timeout: 120_000 }, async () => {
    const s = await launch(ah, 'codex', ah.project);
    await say(ah, s.uid, 'hello');
    const ctx = await browser.newContext({ ...devices['Desktop Chrome'] });
    const page = await ctx.newPage();
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${ah.port}/#${s.uid}`, { waitUntil: 'domcontentloaded' });
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.waitFor();
    // A message that can't go.
    await ctx.route('**/api/sessions/*/send', (r) => r.abort('internetdisconnected'));
    await box.fill('never arrived');
    await box.press('Enter');
    // Something else begun, or a message that fails comes back into the empty box.
    await until(async () => (await box.inputValue()) === '', 5000, 'sent');
    await box.fill('half');
    const notSent = page.locator('.failed-draft:not(.other-words)');
    await notSent.getByText('never arrived').waitFor({ timeout: 30_000 });
    await ctx.unroute('**/api/sessions/*/send');
    // Words from another device, and yours typed over them.
    await http(ah, 'PUT', `/api/sessions/${s.uid}/draft`, { body: { text: 'from the iPhone', device: 'iPhone', client: 'another-device' } });
    await page.waitForTimeout(2000);
    await box.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' written');
    const other = page.locator('.other-words');
    await other.getByText('from the iPhone').waitFor({ timeout: 8000 });
    if (!saved) {
      await until(async () => (await http(ah, 'GET', `/api/sessions/${s.uid}/draft`)).json().draft?.text === 'half written', 8000, 'saved');
      await ctx.route('**/api/sessions/*/draft', (r) => (r.request().method() === 'PUT' ? r.abort('internetdisconnected') : r.continue()));
      await page.keyboard.type(', and on');
    }
    const words = saved ? 'half written' : 'half written, and on';
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Session settings', exact: true }).click();
    await page.getByRole('dialog', { name: 'Session settings', exact: true }).getByRole('button', { name: /^Permissions/ }).click();
    await page.getByRole('button', { name: /YOLO/ }).click();
    await page.getByRole('dialog').filter({ hasText: /elaunch with YOLO mode/ }).getByRole('button', { name: /elaunch$/ }).click();
    await page.locator('.toast', { hasText: 'Relaunched with YOLO mode' }).waitFor({ timeout: 30_000 });
    const back = await until(async () => (await windows(ah)).find((w) => w.harnessId === s.harnessId && w.uid !== s.uid && w.agent === 'codex'), 30_000, 'relaunched');
    await until(async () => (await page.evaluate(() => location.hash)).includes(back.uid), 10_000, 'its page');
    await until(async () => (await box.inputValue()) === words, 10_000, 'the words in its box');
    await other.getByText('from the iPhone').waitFor({ timeout: 5000 });
    await notSent.getByText('never arrived').waitFor({ timeout: 5000 });
    if (!saved) await ctx.unroute('**/api/sessions/*/draft');
    await until(async () => (await http(ah, 'GET', `/api/sessions/${back.uid}/draft`)).json().draft?.text === words, 35_000, 'and on the host, under its new id');
    await ctx.close();
  });

// The host's answer and the lists it streams come in any order: each is forced here.
for (const [name, order] of [
  ['the old one gone, then the answer, then the new one listed', 'gone first'],
  ['the answer, then the old one gone, then the new one listed', 'answer first'],
  ['no answer at all', 'no answer'],
  ['refused, it stays, with its words', 'refused'],
  ['somebody who went to another session meanwhile stays there', 'elsewhere'],
  ['in a split, its own pane goes on, not the one gone to meanwhile', 'split'],
] as const)
  test(`the page goes on with a relaunched session: ${name}`, { skip, timeout: 120_000 }, async () => {
    const [s, other] = await Promise.all([launch(ah, 'codex', ah.project), launch(ah, 'codex', ah.project)]);
    await Promise.all([say(ah, s.uid, 'hello'), say(ah, other.uid, 'good day')]);
    const ctx = await browser.newContext({ ...devices['Desktop Chrome'], viewport: { width: 1500, height: 900 } });
    const page = await ctx.newPage();
    await overHttp(page);
    await page.addInitScript((layout) => {
      localStorage.setItem('ah.view', 'gui');
      if (layout) localStorage.setItem('ah.layout.v1', JSON.stringify(layout));
      // What the stream brings: as it is, or 'held' back, or without the sessions started since ('hidden').
      type Data = { windowsDelta?: { order: string[]; changed: Array<{ uid: string }> } };
      const w = window as unknown as { places: string[]; stream: (how: 'as it is' | 'held' | 'hidden') => void };
      w.places = [];
      let how = 'as it is';
      let kept: Array<(hide: boolean) => void> = [];
      const known = new Set<string>();
      w.stream = (next) => {
        how = next;
        for (const say of kept) if (next !== 'held') say(next === 'hidden');
        if (next === 'as it is') kept = [];
      };
      const add = EventSource.prototype.addEventListener;
      EventSource.prototype.addEventListener = function (this: EventSource, type: string, f: EventListener, o?: unknown) {
        return add.call(this, type, ((e: MessageEvent) => {
          if (type !== 'state' && type !== 'patch') return f.call(this, e);
          const say = (hide: boolean) => {
            const data = JSON.parse(e.data) as Data & { windows?: Array<{ uid: string }> };
            const mine = (x: { uid: string }) => !hide || known.has(x.uid);
            if (!hide) for (const uid of data.windowsDelta?.order ?? data.windows?.map((x) => x.uid) ?? []) known.add(uid);
            if (data.windows) data.windows = data.windows.filter(mine);
            if (data.windowsDelta) data.windowsDelta = { order: data.windowsDelta.order.filter((uid) => mine({ uid })), changed: data.windowsDelta.changed.filter(mine) };
            f.call(this, new MessageEvent(type, { data: JSON.stringify(data) }));
          };
          if (how !== 'as it is') kept.push(say);
          if (how !== 'held') say(how === 'hidden');
        }) as EventListener, o as AddEventListenerOptions);
      } as typeof add;
      for (const k of ['pushState', 'replaceState'] as const) {
        const was = history[k].bind(history);
        history[k] = (a: unknown, b: string, url?: string | URL | null) => (w.places.push(String(url).replace(/^.*#|^\/$/, '')), was(a, b, url));
      }
    }, order === 'split' ? { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'session', sessionKey: s.uid }, second: { type: 'session', sessionKey: other.uid } } : null);
    const row = (uid: string) => page.locator(`a.side-session[href$="${uid}"]`);
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    // From another session to this one, so Back has somewhere to go.
    await page.goto(`http://localhost:${ah.port}/#${order === 'split' ? s.uid : other.uid}`, { waitUntil: 'domcontentloaded' });
    await box.first().waitFor();
    if (order !== 'split') await row(s.uid).click();
    await page.waitForTimeout(1000);
    if (order === 'refused') await box.fill('half written');

    let answered = false;
    let answer = () => {};
    const go = new Promise<void>((r) => (answer = r));
    await ctx.route('**/api/sessions/*/relaunch', async (r) => {
      if (order === 'refused') return r.fulfill({ status: 409, json: { error: 'a message just went in', code: 'message_in_flight' } });
      const said = await r.fetch();
      answered = true;
      await go;
      await (order === 'no answer' ? r.abort('internetdisconnected') : r.fulfill({ response: said }));
    });
    await page.getByRole('button', { name: 'Session settings', exact: true }).first().click();
    await page.getByRole('dialog', { name: 'Session settings', exact: true }).getByRole('button', { name: /^Permissions/ }).click();
    await page.getByRole('button', { name: /YOLO/ }).click();
    const confirm = page.getByRole('dialog').filter({ hasText: /elaunch with YOLO mode/ }).getByRole('button', { name: /elaunch$/ });
    await confirm.waitFor();
    const places = () => page.evaluate(() => (window as unknown as { places: string[] }).places);
    const stream = (how: string) => page.evaluate((x) => (window as unknown as { stream: (how: string) => void }).stream(x), how);
    let list = () => {};
    const listed = new Promise<void>((r) => (list = r));
    if (order === 'answer first' || order === 'gone first') {
      await stream(order === 'answer first' ? 'held' : 'hidden');
      await page.route('**/api/state', async (r) => (await listed, await r.continue()));
    }
    await confirm.click();
    if (order === 'refused') {
      await page.getByText('a message just went in').first().waitFor();
      await page.waitForTimeout(2500);
      assert.equal(await page.evaluate(() => location.hash.slice(1)), s.uid);
      assert.equal(await box.inputValue(), 'half written');
      return void (await ctx.close());
    }
    await until(async () => answered, 30_000, 'relaunched on the host');
    const back = await until(async () => (await windows(ah)).find((w) => w.harnessId === s.harnessId && w.uid !== s.uid && w.agent === 'codex'), 30_000, 'the new one');
    if (order === 'answer first') {
      answer();
      await page.waitForTimeout(800);
      await stream('hidden');
    } else {
      await page.waitForTimeout(1000); // The page has heard that the old one is gone.
      if (order === 'elsewhere') await row(other.uid).click();
      if (order === 'split') await page.getByRole('textbox', { name: 'Message', exact: true }).last().click();
      await page.waitForTimeout(200);
      answer();
    }
    await page.waitForTimeout(1000);
    list();
    await stream('as it is');
    await page.waitForTimeout(3000);
    const at = await page.evaluate(() => ({ hash: location.hash.slice(1), layout: localStorage.getItem('ah.layout.v1') }));
    if (order === 'split') {
      const l = JSON.parse(at.layout!);
      assert.deepEqual([l.first.sessionKey, l.second.sessionKey], [back.uid, other.uid]);
    } else {
      assert.equal(at.hash, order === 'elsewhere' ? other.uid : back.uid, `it went: ${(await places()).join(' > ')}`);
      assert.ok(!(await places()).slice(1).includes(''), `by way of the Inbox: ${(await places()).join(' > ')}`);
      if (order !== 'elsewhere') {
        await page.goBack();
        await page.waitForTimeout(1000);
        assert.equal(await page.evaluate(() => location.hash.slice(1)), other.uid, 'Back goes to where you were before it');
      }
    }
    await ctx.close();
  });

test('the old id open in one tab, the new one in another: the words stay with the running session', { skip, timeout: 120_000 }, async () => {
  const s = await launch(ah, 'codex', ah.project);
  await say(ah, s.uid, 'hello');
  const ctx = await browser.newContext({ ...devices['Desktop Chrome'] });
  await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const visit = async (uid: string) => {
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    return page;
  };
  const box = (page: typeof tab) => page.getByRole('textbox', { name: 'Message', exact: true });
  const left = await visit(s.uid); // stays on the old id
  let tab = await visit(s.uid);
  await box(tab).fill('half written');
  await until(async () => (await http(ah, 'GET', `/api/sessions/${s.uid}/draft`)).json().draft?.text === 'half written', 8000, 'saved');
  await ctx.route('**/api/sessions/*/draft', (r) => (r.request().method() === 'PUT' ? r.abort('internetdisconnected') : r.continue()));
  await box(tab).fill('half written, and on');
  await tab.waitForTimeout(1200);
  const re = await http(ah, 'POST', `/api/sessions/${s.uid}/relaunch`, { body: { mode: 'yolo' } });
  assert.equal(re.status, 200, re.body);
  const now = re.json().uid;
  await tab.evaluate((u) => void (location.hash = '#' + u), now);
  await until(async () => (await box(tab).inputValue()) === 'half written, and on', 15_000, 'the words in the new id');
  // The old id's page again, by an old link and in the tab that never left it.
  const link = await visit(s.uid);
  if (shots) await link.screenshot({ path: join(shots, 'old-id-link.png') });
  await left.bringToFront();
  await left.waitForTimeout(1500);
  if (shots) await left.screenshot({ path: join(shots, 'old-id-left.png') });
  const kept = () => left.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('ah.words.')).map(([, v]) => JSON.parse(v)).filter((w) => w.kind === 'draft' && w.text === 'half written, and on').map((w) => w.uid));
  assert.deepEqual(await kept(), [now], 'nothing took them back');
  assert.equal(await box(tab).inputValue(), 'half written, and on');
  // Its tab closed, the ones on the old id look after its words: still the running session's.
  await tab.close();
  await left.waitForTimeout(2500);
  assert.deepEqual([...new Set(await kept())], [now]);
  await ctx.unroute('**/api/sessions/*/draft');
  await link.close();
  tab = await visit(now);
  await until(async () => (await box(tab).inputValue()) === 'half written, and on', 10_000, 'there again');
  await until(async () => (await http(ah, 'GET', `/api/sessions/${now}/draft`)).json().draft?.text === 'half written, and on', 35_000, 'and on the host');
  await ctx.close();
});
