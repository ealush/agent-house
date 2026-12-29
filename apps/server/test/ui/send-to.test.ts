// Send to… starts with the model used last, on every device, and its message says which session it's from: a link in the
// chat, and for the agent the line that says how to read it (docs/spec/02-sessions.md, SES-18). Real page → disposable
// host, fake agents, a stand-in for the models' provider. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed, transcriptOf } from '../fake-agents.ts';
import { overHttp } from './overHttp.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
/** Chromium, or Firefox or Safari's engine by its path (AH_SENDTO_IN=firefox|webkit with AH_FIREFOX or AH_WEBKIT). */
const [engine, path] = process.env.AH_SENDTO_IN === 'firefox' ? [firefox, process.env.AH_FIREFOX] : process.env.AH_SENDTO_IN === 'webkit' ? [webkit, process.env.AH_WEBKIT] : [chromium, chrome];
const skip = path ? false : 'no browser';
const shots = process.env.AH_SENDTO_SHOTS;
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let provider: Server;
let scratch: string;
let from: string;
let plan: string;
/** What each model was asked for, in order, and the ones whose provider refuses them. */
const asked: string[] = [];
const refuses = new Map<string, [number, string]>();
const subs: Record<string, string> = {};

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-sendto-'));
  if (shots) mkdirSync(shots, { recursive: true });
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  provider = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const { model } = JSON.parse(body || '{}');
      asked.push(model);
      const no = refuses.get(model);
      res.writeHead(no?.[0] ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(no ? { error: { message: no[1] } } : { choices: [{ message: { content: `The login form keeps its words after a failed sign-in (${model}).` } }] }));
    });
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  ah = await startBed({}, { AH_DIST: dist, AH_HOSTNAME: 'studio' });
  const project = join(dirname(ah.project), 'billing-dashboard');
  cpSync(ah.project, project, { recursive: true });
  from = (await launch(ah, 'claude', project, 'Fix the login form')).uid;
  plan = (await launch(ah, 'codex', project, 'Plan the release')).uid;
  await say(ah, from, 'Keep what was typed after a failed sign-in');
  const baseUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`;
  for (const [name, model] of [['muse', 'muse-1'], ['Claude', 'opus'], ['Gemini', 'flash']]) subs[name!] = (await http(ah, 'POST', '/api/subscriptions', { body: { name, baseUrl, model, apiKey: 'k' } })).json().id;
  await http(ah, 'POST', '/api/subscriptions/default', { body: { id: subs.muse } });
  browser = withoutWorker(await engine.launch({ executablePath: path }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  provider?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function device(o: { width?: number; height?: number; theme?: string; older?: boolean } = {}): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1280, height: o.height ?? 900 }, ...(o.width && o.width < 500 ? { hasTouch: true, isMobile: browser.browserType().name() !== 'firefox', deviceScaleFactor: 2 } : {}) });
  await ctx.addInitScript((theme) => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', theme); }, o.theme ?? 'light');
  if (o.older) {
    await overHttp(ctx);
    const asked = async () => {
      const state = (await http(ah, 'GET', '/api/state')).json();
      delete state.features.summaryUsed;
      return state;
    };
    await ctx.route('**/api/state', async (r) => r.fulfill({ json: await asked() }));
    // One whole state, then the stream ends: the page asks again by itself.
    await ctx.route('**/api/events*', async (r) => r.fulfill({ contentType: 'text/event-stream', body: `retry: 500\nevent: state\ndata: ${JSON.stringify(await asked())}\n\n` }));
  }
  return ctx;
}
async function visit(ctx: BrowserContext, uid = from): Promise<Page> {
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  // The session itself: the list of commands is made as it opens, and before that it has none of a session's.
  await page.locator('main textarea').first().waitFor({ timeout: 20_000 });
  return page;
}
const box = (page: Page) => page.locator('dialog.send-to textarea');
const by = (page: Page) => page.locator('dialog.send-to .sub-chip .grow');
/** Send to…, as you open it: once the words are there. */
async function openIt(page: Page) {
  await page.keyboard.press('Control+Shift+P');
  await page.locator('dialog.switcher[open] input').fill('Send to…');
  await page.getByRole('option', { name: /Send to…/ }).first().click();
  await box(page).waitFor({ timeout: 15_000 });
}
const close = async (page: Page) => {
  await page.locator('dialog.send-to').getByRole('button', { name: 'Cancel' }).click();
  await page.locator('dialog.send-to').waitFor({ state: 'detached' });
};
async function pick(page: Page, name: string) {
  await page.locator('dialog.send-to .sub-chip').click();
  await page.locator('dialog.send-to .picker').getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await box(page).waitFor({ timeout: 15_000 });
}
const line = () => `From #${from}`;
const summary = (model: string) => `Session summary:\nThe login form keeps its words after a failed sign-in (${model}).`;
const reply = 'Latest reply:\nGot: Keep what was typed after a failed sign-in';
const has = (page: Page, text: string, what: string) => until(async () => (await box(page).inputValue()) === text, 8000, what);

test('it starts with the model used last, on this device and on another; one that fails is not kept, and the next is asked', { skip, timeout: 120_000 }, async () => {
  const desk = await device();
  const page = await visit(desk);
  await openIt(page);
  assert.equal(await by(page).innerText(), 'muse', 'nothing used yet: the active one');
  await has(page, `${line()}\n\n${summary('muse-1')}\n\n${reply}`, 'whose, a summary, the reply');
  await pick(page, 'Claude');
  await has(page, `${line()}\n\n${summary('opus')}\n\n${reply}`, 'Claude’s in its place');
  if (shots) await page.screenshot({ path: join(shots, 'desktop.png') });
  await close(page);
  asked.length = 0;
  await openIt(page);
  assert.equal(await by(page).innerText(), 'Claude', 'closed and opened again');
  assert.deepEqual(asked, ['opus'], 'asked once');
  await close(page);

  const phone = await visit(await device({ width: 393, height: 852 }));
  await openIt(phone);
  assert.equal(await by(phone).innerText(), 'Claude', 'and on another device');
  if (shots) {
    await phone.screenshot({ path: join(shots, 'phone.png') });
    const pad = await visit(await device({ width: 1024, height: 1180, theme: 'dark' }));
    await openIt(pad);
    await has(pad, `${line()}\n\n${summary('opus')}\n\n${reply}`, 'the same there');
    await pad.waitForTimeout(800); // it stands
    await pad.screenshot({ path: join(shots, 'ipad.png') });
    await pad.context().close();
  }

  // Out of credits: it isn't kept, and the next you've had one from is asked.
  refuses.set('opus', [402, 'You have no credits left']);
  await close(phone);
  asked.length = 0;
  await openIt(phone);
  assert.deepEqual(asked, ['opus', 'muse-1']);
  assert.equal(await by(phone).innerText(), 'muse');
  assert.equal(await phone.locator('dialog.send-to [role=status]').innerText(), 'Claude couldn’t: You have no credits left. Summary by muse.');
  await has(phone, `${line()}\n\n${summary('muse-1')}\n\n${reply}`, 'muse’s');
  if (shots) await phone.screenshot({ path: join(shots, 'phone-instead.png') });
  // One you pick yourself says why, and nobody else is asked.
  asked.length = 0;
  await pick(phone, 'Claude');
  assert.equal(await phone.locator('dialog.send-to .form-error').innerText(), 'Claude couldn’t: You have no credits left.');
  await has(phone, `${line()}\n\nGot: Keep what was typed after a failed sign-in`, 'the reply stands there');
  assert.deepEqual(asked, ['opus']);
  await close(phone);
  refuses.clear();

  // "No summary" is a choice like the others.
  await openIt(phone);
  assert.equal(await by(phone).innerText(), 'muse', 'the one that failed is not what it starts with');
  await pick(phone, 'No summary');
  await has(phone, `${line()}\n\nGot: Keep what was typed after a failed sign-in`, 'no summary');
  await close(phone);
  asked.length = 0;
  await openIt(page);
  assert.equal(await by(page).innerText(), 'No summary');
  await has(page, `${line()}\n\nGot: Keep what was typed after a failed sign-in`, 'none on the desktop either');
  assert.deepEqual(asked, [], 'nothing went to a provider');
  await pick(page, 'Gemini');
  await close(page);
  await phone.context().close();
  await desk.close();
});

test('a host too old to keep it: the page does, for itself', { skip, timeout: 60_000 }, async () => {
  const before = (await http(ah, 'GET', '/api/summarize/used')).json().used;
  const ctx = await device({ older: true });
  const page = await visit(ctx);
  await openIt(page);
  assert.equal(await by(page).innerText(), 'muse', 'it doesn’t ask such a host');
  await pick(page, 'No summary');
  await close(page);
  await page.reload();
  await page.locator('main textarea').first().waitFor();
  await openIt(page);
  assert.equal(await by(page).innerText(), 'No summary');
  assert.deepEqual((await http(ah, 'GET', '/api/summarize/used')).json().used.includes('none'), before.includes('none'), 'nor tells it');
  await ctx.close();
});

test('the line is a link in the chat and tells the agent how to read it; what you wrote stays', { skip, timeout: 120_000 }, async () => {
  const ctx = await device();
  const page = await visit(ctx);
  await openIt(page);
  const own = `${line()}\n\nRead the tests first.\n\n${await box(page).inputValue().then((v) => v.slice(line().length + 2))}`;
  await box(page).fill(own);
  await pick(page, 'Claude');
  await has(page, `${line()}\n\nRead the tests first.\n\n${summary('opus')}\n\n${reply}`, 'another summary under your own words');
  await page.locator('dialog.send-to').getByLabel('Session to send to').selectOption(plan);
  await page.locator('dialog.send-to').getByRole('button', { name: 'Send', exact: true }).click();
  await page.locator('dialog.send-to').waitFor({ state: 'detached', timeout: 15_000 });
  const got = await until(async () => { const t = await transcriptOf(ah, plan); return t?.includes(`conversation ${from}]`) && t; }, 15_000, 'the hint, in what the agent got');
  assert.ok(got.includes(`[ah: #${from} is a session here. Print its conversation with: `));

  const there = await visit(ctx, plan);
  await there.getByText('Read the tests first.').last().waitFor({ timeout: 15_000 });
  assert.equal(await there.getByText('is a session here').count(), 0, 'the hint is the agent’s alone');
  const said = (await there.locator('.msg.user').last().innerText()).replace(/\s+/g, ' ').trim();
  assert.ok(said.startsWith('From Fix the login form Read the tests first.'), `its name once, as the link: ${said}`);
  if (shots) await there.screenshot({ path: join(shots, 'chat.png') });
  await there.locator('.msg.user').getByRole('link', { name: 'Fix the login form' }).click();
  await until(async () => new URL(there.url()).hash.startsWith(`#${from}`), 8000, 'pressed, it opens that session');

  // Taken out, it stays out, whatever else you choose.
  await openIt(page);
  await box(page).fill(`Only this.\n\n${summary('opus')}`);
  await pick(page, 'Gemini');
  await has(page, `Only this.\n\n${summary('flash')}`, 'no line of its own accord');
  await page.locator('dialog.send-to').getByLabel('Session to send to').selectOption({ label: 'New session…' });
  assert.equal(await box(page).inputValue(), `Only this.\n\n${summary('flash')}`);
  // A summary you changed is yours: no other goes over it, and none is asked for.
  await box(page).fill(`${summary('flash')} And more.`);
  asked.length = 0;
  await pick(page, 'Claude');
  await page.getByText('You changed the summary in the message, so it stays.').waitFor();
  assert.deepEqual([await box(page).inputValue(), await by(page).innerText(), asked.length], [`${summary('flash')} And more.`, 'Gemini', 0]);
  await close(page);

  // A new session begins with the same line.
  await openIt(page);
  const words = await box(page).inputValue();
  assert.ok(words.startsWith(`${line()}\n\n`));
  await page.locator('dialog.send-to').getByLabel('Session to send to').selectOption({ label: 'New session…' });
  await page.locator('dialog.send-to').getByRole('button', { name: 'New session…' }).click();
  await until(async () => (await page.locator('#ns-prompt').inputValue().catch(() => '')) === words, 8000, 'New session, with the same words');
  await ctx.close();
});
