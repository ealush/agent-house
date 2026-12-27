// What you wrote for a session that ends, moves or comes back while its page is open: its ended page is a page of
// a moment, so nothing may be there alone. Real page → disposable host, fake agents. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Route } from 'playwright-core';
import { cleanup, http, until, type Ah } from '../helpers.ts';
import { launch, say, startBed, transcriptOf } from '../fake-agents.ts';
import { startHouse, state, windowOf } from '../hosts-bed.ts';
import { chrome } from './reviewHost.ts';
import { edit, empty } from './typing.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let dist: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ended-'));
  dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const live = (page: Page) => page.locator('.composer:not(.ended-bar) textarea');
const ended = (page: Page) => page.locator('.ended-bar textarea');
const lines = (page: Page, of = '.msg.not-sent, .failed-draft') => page.locator(of).allInnerTexts();
const draftOf = async (uid: string, on: Ah = ah) => (await http(on, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text ?? '';
const records = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ah.words.')).map((k) => JSON.parse(localStorage.getItem(k)!)).map((w) => `${w.kind}: ${w.text}`));
const refuse = (r: Route) => r.fulfill({ status: 500, json: { error: 'it broke' } });

async function open(uid: string, on: Ah = ah) {
  for (const c of browser.contexts()) await c.close();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${on.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await live(page).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(800);
  return page;
}
/** 'unsent pelican' couldn't go; `since` is in the box by now. */
async function cantGo(page: Page, uid: string, since = '', on: Ah = ah) {
  await page.route('**/api/sessions/*/send', refuse);
  await live(page).fill('unsent pelican');
  await live(page).press('Enter');
  await page.locator('.msg.not-sent').waitFor();
  await live(page).fill(since);
  await until(async () => (await draftOf(uid, on)) === since, 8000, 'the box as it is, on the host');
  await until(async () => (await lines(page)).join().includes('unsent pelican'), 5000, 'it stands in the conversation');
}
async function one() {
  const { uid } = await launch(ah, 'claude', ah.project);
  await say(ah, uid, 'hello');
  return { uid, page: await open(uid) };
}
async function end(page: Page, uid: string) {
  await http(ah, 'POST', `/api/sessions/${uid}/terminate`);
  await ended(page).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1500);
}
async function resume(page: Page, uid: string) {
  const r = await http(ah, 'POST', `/api/sessions/${uid}/resume`, { body: {} });
  assert.ok(r.status < 300, r.body);
  await live(page).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(2500);
}
async function stands(page: Page, uid: string, inBox = '', on: Ah = ah) {
  const over = await lines(page);
  assert.deepEqual([over.length, over.join().includes('unsent pelican')], [1, true], `not sent, once: ${JSON.stringify(over)}; kept ${JSON.stringify(await records(page))}`);
  assert.equal(await live(page).inputValue(), inBox);
  assert.equal(await draftOf(uid, on), inBox);
  assert.deepEqual(await lines(page, '.other-words'), []);
}

for (const since of ['', 'typed since'])
  test(`a message that couldn't go, ${since ? 'other words in the box' : 'the box empty'}: its session ends, the page is loaded again, and it's resumed`, { skip, timeout: 90_000 }, async () => {
    const { uid, page } = await one();
    await cantGo(page, uid, since);
    await end(page, uid);
    assert.equal(await ended(page).inputValue(), since || 'unsent pelican');
    if (!since) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await ended(page).waitFor();
      await until(async () => (await ended(page).inputValue()) === 'unsent pelican', 8000, 'in the box of its ended page');
    }
    await resume(page, uid);
    await stands(page, uid, since);
  });

test('its session moved to another machine with the page open: it still stands as not sent', { skip, timeout: 150_000 }, async () => {
  const was = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  const house = await startHouse({ config: { auth: { mode: 'off' } } }).finally(() => (was === undefined ? delete process.env.AH_DIST : (process.env.AH_DIST = was)));
  try {
    const { hub } = house;
    const r = await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', worktree: false, cwd: house.farProject, placement: { hostId: house.farId } } });
    assert.equal(r.status, 201, r.body);
    const uid = r.json().uid as string;
    await until(async () => (await windowOf(hub, uid))?.harnessId, 20_000, 'up');
    await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'hello' } });
    await until(async () => ['idle', 'attention'].includes((await windowOf(hub, uid))?.status), 20_000, 'done there');
    const page = await open(uid, hub);
    await cantGo(page, uid, 'typed since', hub);
    const home = (await state(hub)).executionHosts.find((h: { kind: string }) => h.kind === 'local').id as string;
    await until(async () => {
      const m = await http(hub, 'POST', `/api/sessions/${uid}/move`, { body: { hostId: home, cwd: house.project, acceptWarnings: true }, timeout: 60_000 } as Parameters<typeof http>[3]);
      if (m.json().code === 'session_busy') return false;
      assert.equal(m.status, 200, m.body);
      return true;
    }, 40_000, 'moved');
    await until(async () => { const w = await windowOf(hub, uid); return w && !w.host && w.harnessId; }, 20_000, 'up here');
    await live(page).waitFor();
    await page.waitForTimeout(2500);
    await stands(page, uid, 'typed since', hub);
  } finally {
    await house.close();
  }
});

for (const taken of [true, false])
  test(`it looked lost and the agent had it, ${taken ? 'taken to change as its session ends' : 'its session ends, and it is typed in and back'}: sent as it was from the ended page, it is there once`, { skip, timeout: 90_000 }, async () => {
    const { uid, page } = await one();
    let cut = false;
    await page.route('**/api/**', async (route) => {
      const r = route.request();
      if (!cut && r.method() === 'POST' && r.url().endsWith(`/${uid}/send`)) (cut = true), await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: r.postDataJSON() });
      return cut ? route.abort('internetdisconnected') : route.continue();
    });
    await live(page).fill('unsent pelican');
    await live(page).press('Enter');
    await page.locator('.msg.not-sent').waitFor({ timeout: 30_000 });
    await page.unroute('**/api/**');
    if (taken) {
      await page.getByRole('button', { name: 'Change it' }).click();
      await until(async () => (await draftOf(uid)) === 'unsent pelican', 8000, 'in the box, and on the host');
    }
    await end(page, uid);
    if (!taken) for (const text of ['unsent pelicans', 'unsent pelican']) await edit(page, ended(page), text), await page.waitForTimeout(300);
    assert.equal(await ended(page).inputValue(), 'unsent pelican');
    const answered = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(`/${uid}/send`), { timeout: 30_000 });
    await ended(page).press('Enter');
    assert.equal((await answered).status(), 200);
    await live(page).waitFor({ timeout: 20_000 });
    const times = async () => ((await transcriptOf(ah, uid))?.match(/Got: unsent pelican/g) ?? []).length;
    await until(async () => (await times()) > 1, 8000, '').catch(() => {});
    assert.equal(await times(), 1, 'the agent had it once');
  });

/** It looks lost, and never reached the host. */
async function lost(page: Page, uid: string) {
  await page.route('**/api/**', (r) => r.abort('internetdisconnected'));
  await live(page).fill('unsent pelican');
  await live(page).press('Enter');
  await page.locator('.msg.not-sent').waitFor({ timeout: 30_000 });
  await page.unroute('**/api/**');
  await end(page, uid);
  await until(async () => (await ended(page).inputValue()) === 'unsent pelican', 8000, 'in the ended page’s box');
}
const said = async (uid: string, what: string) => ((await transcriptOf(ah, uid))?.match(new RegExp(`Got: ${what}`, 'g')) ?? []).length;

test('it looked lost, emptied on the ended page: it stands in the conversation, what’s written next is another message, and its own buttons work there', { skip, timeout: 120_000 }, async () => {
  const { uid, page } = await one();
  await lost(page, uid);
  await empty(page, ended(page));
  await page.waitForTimeout(1200);
  assert.equal(await ended(page).inputValue(), '', 'it stays empty');
  const it = page.locator('.msg.not-sent', { hasText: 'unsent pelican' });
  await it.getByRole('button', { name: 'Change it' }).click();
  await until(async () => (await ended(page).inputValue()) === 'unsent pelican', 5000, 'in the box');
  await empty(page, ended(page));
  await it.getByRole('button', { name: 'Delete unsent message' }).click();
  await it.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Undo' }).click();
  await it.waitFor();
  await page.keyboard.press('Escape');
  await ended(page).fill('a heron');
  await ended(page).press('Enter');
  await live(page).waitFor({ timeout: 20_000 });
  await until(async () => (await said(uid, 'a heron')) === 1, 20_000, 'the agent has the new one');
  assert.equal(await said(uid, 'unsent pelican'), 0);
  await it.waitFor();
});

test('it looked lost, sent again by its own button on the ended page: the session comes back with it, once, and the draft beside it stays', { skip, timeout: 120_000 }, async () => {
  const { uid, page } = await one();
  await lost(page, uid);
  await empty(page, ended(page));
  await ended(page).fill('a heron');
  await page.locator('.msg.not-sent', { hasText: 'unsent pelican' }).getByRole('button', { name: 'Send again' }).click();
  await live(page).waitFor({ timeout: 20_000 });
  await until(async () => (await said(uid, 'unsent pelican')) === 1, 20_000, 'the agent has it');
  await until(async () => (await lines(page, '.other-words')).join().includes('a heron') || (await live(page).inputValue()) === 'a heron', 8000, 'the draft is there');
  assert.equal(await said(uid, 'a heron'), 0);
});

test('sent from the ended page: refused, it stands as not sent; taken, it is there once and kept nowhere', { skip, timeout: 90_000 }, async () => {
  const { uid, page } = await one();
  await cantGo(page, uid);
  await end(page, uid);
  await ended(page).press('Enter');
  await page.waitForTimeout(1500);
  await until(async () => (await ended(page).inputValue()) === 'unsent pelican', 5000, 'still in the box');
  await resume(page, uid);
  await stands(page, uid);
  await end(page, uid);
  await page.unroute('**/api/sessions/*/send');
  await ended(page).press('Enter');
  await live(page).waitFor({ timeout: 20_000 });
  const said = async () => ((await transcriptOf(ah, uid)) ?? '').split('\n').filter((l) => l.includes('"user"') && l.includes('unsent pelican')).length;
  await until(async () => (await said()) > 0, 20_000, 'said');
  await page.waitForTimeout(2500);
  assert.deepEqual([await said(), await live(page).inputValue(), await lines(page), await draftOf(uid), await records(page)], [1, '', [], '', []]);
});

test('changed on the ended page it is a draft, and emptied it is gone', { skip, timeout: 120_000 }, async () => {
  const { uid, page } = await one();
  await cantGo(page, uid);
  await end(page, uid);
  await ended(page).press('End');
  await page.keyboard.type(' and heron');
  await until(async () => (await draftOf(uid)) === 'unsent pelican and heron', 8000, 'on the host as a draft');
  await resume(page, uid);
  assert.deepEqual([await live(page).inputValue(), await lines(page), await lines(page, '.other-words')], ['unsent pelican and heron', [], []]);
  await cantGo(page, uid);
  await end(page, uid);
  await ended(page).fill('');
  await page.waitForTimeout(1200);
  await resume(page, uid);
  assert.deepEqual([await live(page).inputValue(), await lines(page), await draftOf(uid), await records(page)], ['', [], '', []]);
});

test('words the host never got, a message whose file fails after: neither goes with the session', { skip, timeout: 120_000 }, async () => {
  const { uid, page } = await one();
  await page.context().route('**/api/sessions/*/draft', (r) => (r.request().method() === 'PUT' ? r.abort('internetdisconnected') : r.continue()));
  let fail = () => {};
  const held = new Promise<void>((ok) => (fail = ok));
  await page.context().route('**/api/upload?**', async (r) => (await held, r.abort('connectionreset')));
  await page.locator('.composer input[type=file]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('The plan.') });
  await live(page).press('End');
  await page.keyboard.type('with a file');
  await live(page).press('Enter');
  await until(async () => (await live(page).inputValue()) === '', 5000, 'sent');
  await page.keyboard.type('stuck walnut');
  await page.waitForTimeout(1200);
  await end(page, uid);
  assert.equal(await ended(page).inputValue(), 'stuck walnut');
  fail();
  await page.waitForTimeout(1500);
  await page.context().unroute('**/api/sessions/*/draft');
  await resume(page, uid);
  assert.equal(await live(page).inputValue(), 'stuck walnut');
  assert.ok((await lines(page, '.other-words')).join().includes('with a file'), `the message over it; kept ${JSON.stringify(await records(page))}`);
});

test('a file still uploading as its session ends, the words changed there: it is back with its tile', { skip, timeout: 90_000 }, async () => {
  const { uid, page } = await one();
  let pass = () => {};
  const held = new Promise<void>((ok) => (pass = ok));
  await page.context().route('**/api/upload?**', async (r) => (await held, r.continue()));
  await page.locator('.composer input[type=file]').first().setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('The plan.') });
  await live(page).press('End');
  await page.keyboard.type('read this');
  await page.waitForTimeout(1200);
  await end(page, uid);
  await ended(page).press('End');
  await page.keyboard.type(' first');
  pass();
  await page.waitForTimeout(1500);
  await resume(page, uid);
  assert.match(await live(page).inputValue(), /^@plan\.txt read this first$/);
  assert.equal(await page.locator('.composer .composer-file:not(.uploading)').count(), 1);
  await until(async () => /plan\.txt'? read this first$/.test(await draftOf(uid)), 8000, 'the file named by where it is');
});

test("two tabs on an ended session: the other's draft comes in, and the message that couldn't go stays this one's", { skip, timeout: 90_000 }, async () => {
  const { uid, page } = await one();
  const other = await page.context().newPage();
  await other.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await live(other).waitFor();
  await cantGo(page, uid);
  await end(page, uid);
  await ended(other).waitFor();
  assert.equal(await ended(page).inputValue(), 'unsent pelican');
  assert.equal(await ended(other).inputValue(), '');
  await ended(other).click();
  await other.keyboard.type('from the other tab');
  await until(async () => (await draftOf(uid)) === 'from the other tab', 8000, 'saved');
  await page.evaluate(() => void window.dispatchEvent(new Event('focus')));
  await until(async () => (await ended(page).inputValue()) === 'from the other tab', 8000, 'here too');
  await resume(page, uid);
  await stands(page, uid, 'from the other tab');
  await live(other).waitFor();
  assert.deepEqual([await live(other).inputValue(), await lines(other)], ['from the other tab', []]);
});

test("a new session's first message that fails once it has ended is in its ended page's box", { skip, timeout: 90_000 }, async () => {
  const { page } = await one();
  let fail = () => {};
  const held = new Promise<void>((ok) => (fail = ok));
  await page.context().route('**/api/upload?**', async (r) => (await held, r.abort('connectionreset')));
  await page.keyboard.press('Control+Shift+Enter');
  await page.locator('#ns-prompt').waitFor();
  await page.locator('.ns-prompt input[type=file]').setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('The plan.') });
  await page.locator('#ns-prompt').pressSequentially('the first message');
  const known = new Set((await state(ah)).windows.map((w: { uid: string }) => w.uid));
  await page.locator('.new-session button.send-btn[type=submit]').click();
  const made: string = await until(async () => (await state(ah)).windows.find((w: { uid: string; harnessId: string }) => !known.has(w.uid) && w.harnessId)?.uid, 20_000, 'started');
  await until(async () => (await page.evaluate(() => location.hash)).includes(made), 10_000, 'its page');
  await page.waitForTimeout(1000);
  await end(page, made);
  fail();
  await until(async () => (await ended(page).inputValue()).includes('the first message'), 8000, 'in the box');
  await until(async () => (await draftOf(made)).includes('the first message'), 8000, 'and on the host');
});
