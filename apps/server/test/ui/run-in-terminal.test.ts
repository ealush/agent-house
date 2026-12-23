// Run in Terminal: a real page → a code block's Run → a disposable host's shell runs it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';
import { openLevel } from './menus.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_RUN_SHOTS;
let ah: Ah;
let browser: Browser;
let scratch: string;
let uid: string;

const windows = async () => (await http(ah, 'GET', '/api/state')).json().windows as Array<{ uid: string; id: string; terminal?: { id: string; busy: boolean } | null }>;
const terminal = async () => (await http(ah, 'GET', `/api/sessions/${uid}/terminal`)).json().terminal as { id: string; busy: boolean } | null;
const capture = (id: string) => ah.tmux('capture-pane', '-p', '-S', '-200', '-t', id);

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-run-'));
  const fixture = fileURLToPath(new URL('../fixtures/transcript-agent.js', import.meta.url));
  // AH_UI_DIST: a page already built (another commit's, to compare), not built again here.
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Run test', command: `exec ${process.execPath} ${fixture}`, match: '^node$', feed: 'claude' }, { id: 'shell', name: 'Shell', command: '' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files`, label: 'Run test' } });
  assert.equal(created.status, 201, created.body);
  uid = created.json().uid;
  await until(async () => (await windows()).find((w) => w.uid === uid && ['idle', 'attention'].includes((w as { status?: string }).status ?? '')), 20_000, 'ready transcript fixture');
  const sent = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'snippets' } });
  assert.equal(sent.status, 200, sent.body);
  browser = await chromium.launch({ executablePath: chrome });
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function open(options: BrowserContextOptions) {
  for (const previous of browser.contexts()) await previous.close();
  const ctx = await browser.newContext(options);
  const errors: string[] = [];
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.getByText('snippets-ran').first().waitFor({ timeout: 20_000 });
  return { ctx, page, errors };
}

test('desktop: over a line of code, its own buttons stay clear of Quote and React', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } });
  const sh = page.locator('.code-snippet', { has: page.locator('code.language-sh') });
  // A scroll puts the buttons away until the pointer moves again, and the conversation still settles
  // into place as it opens: moved again, as a hand would.
  await until(async () => {
    await page.mouse.move(0, 0);
    await sh.hover();
    return page.locator('.block-acts').waitFor({ timeout: 1000 }).then(() => true, () => false);
  }, 20_000, 'the block’s buttons');
  // What a press in the middle of each button lands on.
  const pressed = (button: import('playwright-core').Locator) =>
    button.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('button')?.getAttribute('aria-label');
    });
  for (const [name, button] of [
    ['Send to terminal', sh.locator('.code-run')],
    ['Copy code', sh.locator('.code-copy')],
    ['Quote in Reply', page.locator('.block-acts .block-act').first()],
    ['React', page.locator('.block-acts .block-act').last()],
  ] as const) assert.equal(await pressed(button), name);
  if (shots) await page.screenshot({ path: join(shots, 'line-of-code.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Send to terminal runs beside the conversation, reuses its attachment, and adds no session', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } });
  const before = (await windows()).length;
  const sh = page.locator('.code-snippet', { has: page.locator('code.language-sh') });
  const ts = page.locator('.code-snippet', { has: page.locator('code.language-ts') });
  assert.equal(await ts.locator('.code-run').count(), 0, 'TypeScript is not run');
  await sh.hover();
  await sh.getByRole('button', { name: 'Send to terminal' }).click();
  const shell = await until(terminal, 15_000, 'the attached shell');
  await until(() => capture(shell.id).includes('\nsnippets-ran'), 15_000, 'snippet output').catch((e) => { throw new Error(`${e.message}\nScreen: ${capture(shell.id)}\nHost: ${ah.log()}`); });
  await page.getByLabel('Attached terminal', { exact: true }).waitFor();
  assert.equal((await windows()).length, before, 'the shell has no session row');
  assert.equal(await page.locator('.pane').count(), 0, 'the attachment is a panel, not a workspace tile');
  if (shots) await page.screenshot({ path: join(shots, 'beside.png') });
  await until(async () => !(await terminal())?.busy, 10_000, 'shell ready');
  await sh.hover();
  await sh.getByRole('button', { name: 'Send to terminal' }).click();
  await until(() => capture(shell.id).split('\nsnippets-ran').length === 3, 15_000, 'second output');
  assert.equal((await terminal())?.id, shell.id);
  assert.equal((await windows()).length, before);
  // Hiding and reopening via the session menu keeps the same process.
  await page.getByRole('button', { name: 'Close panel', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await openLevel(page, 'Open panel');
  await page.getByRole('menuitem', { name: 'Terminal', exact: true }).click();
  await page.getByLabel('Attached terminal', { exact: true }).waitFor();
  assert.equal((await terminal())?.id, shell.id);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: Send opens the attached terminal within its owner, and Session returns to the conversation', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await open({ ...devices['iPhone 15'] });
  const before = (await windows()).length;
  const sh = page.locator('.code-snippet', { has: page.locator('code.language-sh') });
  const run = sh.getByRole('button', { name: 'Send to terminal' });
  assert.equal(await run.isVisible(), true, 'visible without hover');
  const shell = await terminal();
  const count = shell ? capture(shell.id).split('\nsnippets-ran').length : 0;
  await run.tap();
  await page.getByLabel('Attached terminal', { exact: true }).waitFor();
  await until(async () => { const t = await terminal(); return t && capture(t.id).split('\nsnippets-ran').length > count; }, 15_000, 'phone snippet output');
  assert.ok(page.url().endsWith(`#${uid}`), 'navigation stays on the owner');
  assert.equal((await windows()).length, before);
  if (shots) await page.screenshot({ path: join(shots, 'phone.png') });
  await page.getByRole('dialog', { name: 'Terminal' }).getByRole('button', { name: 'Close', exact: true }).tap();
  await sh.waitFor({ state: 'visible' });
  assert.ok(await terminal(), 'hiding the panel leaves its shell running');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Send to Chat puts the terminal’s last command and what it printed into the box, as a chip', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } });
  const sh = page.locator('.code-snippet', { has: page.locator('code.language-sh') });
  await sh.hover();
  await sh.getByRole('button', { name: 'Send to terminal' }).click();
  const shell = await until(terminal, 15_000, 'the attached shell');
  await until(() => capture(shell.id).includes('\nsnippets-ran'), 15_000, 'snippet output');
  await until(async () => !(await terminal())?.busy, 10_000, 'shell ready');
  await page.getByLabel('Attached terminal', { exact: true }).getByRole('button', { name: 'Send to Chat' }).click();
  const menu = page.getByRole('menu', { name: 'Send to Chat' });
  await menu.waitFor();
  const lastItem = menu.getByRole('group', { name: 'Send to Chat' }).getByRole('menuitem', { name: /Last Command and Its Output/ });
  await until(async () => /snippets-ran|echo/.test(await lastItem.innerText()), 5000, 'the command under its name');
  await lastItem.click();
  await page.locator('.toast', { hasText: 'Added the last command to your message' }).waitFor();
  const chip = page.locator('.composer .snippet.pill', { hasText: 'Last command' });
  await chip.waitFor();
  await chip.getByRole('button', { name: /^Last command, \d+ characters/ }).click();
  const editor = page.getByRole('dialog', { name: 'Last command' });
  assert.match(await editor.getByRole('textbox').inputValue(), /^```console\n[\s\S]*snippets-ran[\s\S]*\n```$/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: words selected in a reply carry a Run pill beside Quote, and it types them in the attached shell', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } });
  await page.locator('.code-snippet', { has: page.locator('code.language-sh') }).locator('code').evaluate((code) => {
    const range = document.createRange();
    range.selectNodeContents(code);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  const quote = page.getByRole('button', { name: 'Quote', exact: true });
  const run = page.getByRole('button', { name: 'Send selection to terminal' });
  await quote.waitFor();
  const [q, r] = [await quote.boundingBox(), await run.boundingBox()];
  assert.ok(q && r && r.x >= q.x + q.width, 'Run sits beside Quote, not over it');
  if (shots) await page.screenshot({ path: join(shots, 'selection-run.png') });
  await run.click();
  const shell = await until(terminal, 15_000, 'the attached shell');
  await until(() => capture(shell.id).includes('\nsnippets-ran'), 15_000, 'selection output');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Type puts the selected words in the shell without running them', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } });
  await page.locator('.code-snippet', { has: page.locator('code.language-sh') }).locator('code').evaluate((code) => {
    const range = document.createRange();
    range.selectNodeContents(code);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await page.getByRole('button', { name: 'Type selection in terminal' }).click();
  const shell = await until(terminal, 15_000, 'the attached shell');
  const ran = () => capture(shell.id).split('\n').filter((l) => l === 'snippets-ran').length;
  const before = ran();
  await until(() => capture(shell.id).includes('echo snippets-ran'), 15_000, 'typed words');
  await page.locator('.toast', { hasText: 'Typed in the terminal' }).waitFor();
  assert.equal(ran(), before, 'nothing ran');
  assert.deepEqual(errors, []);
  await ctx.close();
});
