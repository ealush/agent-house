// A message is known by its id, never by its words and a time from two clocks: the same thing said twice is two
// messages. And one taken out of the queue to edit is on this device until it's in the box. Real page → disposable
// host, fake agents. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed, transcriptOf, windows } from '../fake-agents.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-by-id-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const box = (page: Page) => page.locator('.composer textarea');
const failed = (page: Page) => page.locator('.failed-draft').allInnerTexts();
const cut = (r: Route) => r.abort('internetdisconnected');
const queue = async (uid: string) => (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json() as Array<{ id: string; text: string }>;
const send = (uid: string, text: string) => http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } });
/** A context of its own; `late`: its clock is five minutes slow. */
async function fresh(view = 'gui', late = false): Promise<BrowserContext> {
  for (const c of browser.contexts()) await c.close();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript((v) => localStorage.setItem('ah.view', v), view);
  if (late)
    await ctx.addInitScript(() => {
      const D = Date, now = () => D.now() - 5 * 60_000;
      globalThis.Date = new Proxy(D, { construct: (T, a) => new T(...((a.length ? a : [now()]) as [number])), get: (T, k) => (k === 'now' ? now : Reflect.get(T, k)) });
    });
  return ctx;
}
async function visit(ctx: BrowserContext, uid: string) {
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await box(page).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(800);
  return page;
}
async function session(said = 'hello') {
  const { uid } = await launch(ah, 'claude', ah.project);
  await say(ah, uid, said);
  return uid;
}
async function busy(uid: string, ms: number) {
  await send(uid, `SLOW ${ms}`);
  await until(async () => (await windows(ah)).find((w) => w.uid === uid)?.status === 'busy', 15_000, 'working');
}
async function pressEdit(page: Page, text: string) {
  const row = page.locator('.queue-row', { hasText: text });
  if (!(await row.isVisible())) await page.locator('.queue-fold').click();
  await row.hover();
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
}
/** The host takes it out of the queue, and says so to nobody. */
async function unanswered(ctx: BrowserContext, after: (r: Route) => unknown) {
  let out = false;
  await ctx.route(/\/api\/sessions\/[^/]+\/queue\/[^/]+$/, async (r) => (r.request().method() === 'DELETE' ? (await r.fetch(), (out = true), after(r)) : r.continue()));
  return () => until(async () => out, 8000, 'the host took it out');
}

test('Edit on a queued message, the answer lost: it is in the box, and what was there over it', { skip, timeout: 90_000 }, async () => {
  const uid = await session();
  await busy(uid, 25_000);
  await send(uid, 'queued pelican');
  const ctx = await fresh();
  const page = await visit(ctx, uid);
  await box(page).fill('typed since');
  const out = await unanswered(ctx, cut);
  await pressEdit(page, 'queued pelican');
  await out();
  await until(async () => (await box(page).inputValue()) === 'queued pelican', 8000, 'in the box');
  assert.match((await page.locator('.other-words').allInnerTexts()).join(), /typed since/);
  assert.deepEqual(await queue(uid), []);
});

test('Edit on a queued message, the page closed before the answer: the next page has it', { skip, timeout: 90_000 }, async () => {
  const uid = await session();
  await busy(uid, 25_000);
  await send(uid, 'queued pelican');
  const ctx = await fresh();
  let page = await visit(ctx, uid);
  const out = await unanswered(ctx, () => {});
  await pressEdit(page, 'queued pelican');
  await out();
  await page.close();
  page = await visit(ctx, uid);
  await until(async () => (await box(page).inputValue()) === 'queued pelican', 8000, 'in the box');
  await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text === 'queued pelican', 8000, 'and on the host');
});

test('Edit that never reached the host: the message stays in the queue, once, and is not in the box besides', { skip, timeout: 90_000 }, async () => {
  const uid = await session();
  await busy(uid, 25_000);
  await send(uid, 'queued pelican');
  const page = await visit(await fresh(), uid);
  await page.route(/\/queue\/[^/]+$/, (r) => (r.request().method() === 'DELETE' ? cut(r) : r.continue()));
  await pressEdit(page, 'queued pelican');
  await page.locator('.toast-text', { hasText: "Couldn't edit it" }).waitFor({ timeout: 10_000 });
  assert.equal(await box(page).inputValue(), '');
  assert.deepEqual((await queue(uid)).map((q) => q.text), ['queued pelican']);
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ah.words.'))), []);
});

// With the caret left in it, the box keeps its words: nothing from outside changes a box you're in.
for (const how of ['left open', 'left open with the caret in the box', 'closed, and opened again'] as const)
  test(`begun on the computer and sent from the phone, the computer's page ${how}: ${how.includes('caret') ? 'its box is as you left it' : 'its box is empty'}, and nothing stands over it`, { skip, timeout: 90_000 }, async () => {
    const uid = await session();
    const ctx = await fresh();
    let page = await visit(ctx, uid);
    await box(page).fill('begun here');
    await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text === 'begun here', 8000, 'on the host');
    const stays = how.includes('caret') ? 'begun here' : '';
    if (how === 'left open') await page.locator('.msg').first().click();
    if (how === 'closed, and opened again') await page.close();
    // As the phone does: the message, then its box, emptied.
    await send(uid, 'begun here');
    await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text: '', device: 'Phone', client: 'phone' } });
    await until(async () => (await transcriptOf(ah, uid))?.includes('begun here'), 20_000, 'in the conversation');
    if (how !== 'closed, and opened again') await page.evaluate(() => void window.dispatchEvent(new Event('focus')));
    else page = await visit(ctx, uid);
    await until(async () => (await box(page).inputValue()) === stays, 8000, 'as it should be');
    await page.waitForTimeout(2500);
    assert.deepEqual([await box(page).inputValue(), await page.locator('.other-words, .failed-draft').count()], [stays, 0]);
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ah.words.'))), []);
  });

for (const [name, late] of [['queued a moment before', false], ['in the conversation, this device’s clock five minutes slow', true]] as const)
  test(`the same words again, the first ${name}: the second never left, and stands as not sent`, { skip, timeout: 90_000 }, async () => {
    const uid = await session(late ? 'carry on' : 'hello');
    if (late) await new Promise((r) => setTimeout(r, 1500));
    else await busy(uid, 25_000);
    const ctx = await fresh('gui', late);
    let page = await visit(ctx, uid);
    if (!late) {
      await box(page).fill('carry on');
      await box(page).press('Enter');
      await until(async () => (await queue(uid)).length === 1, 8000, 'the first waits');
    }
    // Cut for good, not on its way as the page closes: a send outlives its page. After the second try the next is 2 s off.
    let tries = 0;
    const lost = async (r: Route) => void (await cut(r), tries++);
    await ctx.route('**/api/sessions/*/send', lost);
    await box(page).fill('carry on');
    await box(page).press('Enter');
    await until(async () => tries === 2, 5000, 'tried, and again');
    await page.close();
    await ctx.unroute('**/api/sessions/*/send', lost);
    page = await visit(ctx, uid);
    await until(async () => (await failed(page)).length === 1, 15_000, 'said');
    assert.match((await failed(page))[0], /Not sent/);
    if (!late) assert.equal((await queue(uid)).length, 1, 'the first alone');
  });

test('two messages that say the same, neither could go: each is sent as itself, and typed in once', { skip, timeout: 120_000 }, async () => {
  const uid = await session();
  const ctx = await fresh();
  const page = await visit(ctx, uid);
  const ids: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/send$/.test(r.url())) ids.push(r.postDataJSON().id); });
  const refuse = (r: Route) => r.fulfill({ status: 500, json: { error: 'it broke' } });
  await page.route('**/api/sessions/*/send', refuse);
  await box(page).fill('carry on');
  await box(page).press('Enter');
  await until(async () => (await box(page).inputValue()) === 'carry on', 8000, 'back in the box');
  // Written again by hand, it's another message.
  await box(page).fill('');
  await box(page).fill('carry on');
  await box(page).press('Enter');
  await until(async () => (await failed(page)).length === 2, 8000, 'both said');
  await page.unroute('**/api/sessions/*/send', refuse);
  assert.equal(new Set(ids).size, 2, 'two messages');
  // The second is in the box, and goes from there under its own id; the first from its line.
  await box(page).press('Enter');
  await until(async () => (await failed(page)).length === 1, 8000, 'one left');
  await page.getByRole('button', { name: 'Send this unsent message' }).click();
  await until(async () => ids.length === 4 && (await failed(page)).length === 0, 8000, 'none left');
  assert.deepEqual([ids[2], ids[3]], [ids[1], ids[0]]);
  await until(async () => ((await transcriptOf(ah, uid)) ?? '').split('\n').filter((l) => /"user"/.test(l) && l.includes('carry on')).length === 2, 30_000, 'both in the conversation');
});

test('Edit from the palette with the terminal open: the chat opens with the message in its box', { skip, timeout: 90_000 }, async () => {
  const uid = await session();
  await busy(uid, 25_000);
  await send(uid, 'queued pelican');
  const ctx = await fresh('terminal');
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.xterm').first().waitFor({ timeout: 20_000 });
  await page.keyboard.press('Control+Shift+P');
  const palette = page.locator('.palette-tree');
  await palette.locator('input').fill('queued pelican');
  await palette.locator('.cmd-row', { hasText: 'queued pelican' }).first().click();
  await palette.locator('.cmd-row', { hasText: 'Edit' }).first().click();
  await until(async () => (await box(page).count()) === 1 && (await box(page).inputValue()) === 'queued pelican', 8000, 'in its box');
  assert.deepEqual(await queue(uid), []);
});

for (const open of [false, true])
  test(`the host out of reach as you press Send, a request ${open ? 'open as it comes back' : 'asked and answered on another device meanwhile'}: it waits for you, and says why`, { skip, timeout: 60_000 }, async () => {
    const uid = await session();
    const me = async () => (await windows(ah)).find((w) => w.uid === uid);
    const status = async () => (await me())?.status;
    await until(async () => (await status()) !== 'busy', 20_000, 'at rest');
    // Its hooks' own word, as the CLI reports it.
    const { id } = await me();
    const hook = (state: string, ask = '') => ah.tmux('set-option', '-w', '-t', id, '@ah-state', state, ';', 'set-option', '-w', '-t', id, '@ah-state-at', String(Math.floor(Date.now() / 1000)), ';', 'set-option', '-w', '-t', id, '@ah-ask', ask);
    const ctx = await fresh();
    await overHttp(ctx);
    // Hears nothing from here on, as a page with no line.
    await ctx.addInitScript(() => {
      const on = EventSource.prototype.addEventListener;
      EventSource.prototype.addEventListener = function (this: EventSource, type: string, fn: any, o?: any) {
        return on.call(this, type, (e: Event) => void ((window as any).deaf || fn.call(this, e)), o);
      } as typeof on;
    });
    const page = await visit(ctx, uid);
    await page.evaluate(() => void ((window as any).deaf = true));
    const ids: string[] = [];
    let line = () => {};
    const back = new Promise<void>((r) => (line = r));
    await ctx.route(/\/send$/, async (r) => {
      ids.push(r.request().postDataJSON().id);
      if (ids.length > 1) return r.continue();
      await back;
      await cut(r);
    });
    await box(page).fill('and after that the north pier');
    await box(page).press('Enter');
    await until(async () => ids.length === 1, 5000, 'pressed');
    hook('waiting', JSON.stringify({ kind: 'command', text: 'rm -rf build' }));
    await until(async () => (await status()) === 'waiting', 15_000, 'it asks');
    const answered = async () => {
      hook('done');
      await until(async () => (await status()) !== 'waiting', 15_000, 'answered');
    };
    if (!open) await answered();
    line();
    await page.waitForTimeout(6000);
    if (open) {
      await answered();
      await page.waitForTimeout(5000);
    }
    assert.equal(ids.length, 1, 'not sent by itself');
    await page.getByText('Not sent: it asked something since').waitFor({ timeout: 15_000 });
    assert.equal(await box(page).inputValue(), 'and after that the north pier');
    await box(page).press('Enter');
    await until(async () => ['delivered', 'queued'].includes((await http(ah, 'GET', `/api/sessions/${uid}/sent/${ids[0]}`)).json().state), 15_000, 'sent by your press');
    assert.equal(new Set(ids).size, 1, 'the same message');
  });
