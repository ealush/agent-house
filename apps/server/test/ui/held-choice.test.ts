// What you chose stays what you chose: sessions work, ask, move and end while a dialog or a list of them
// is open, and your message, or your Enter, still goes to the one you saw. Stand-in agents (test/fake-agents.ts).
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed, windows } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
const uid: Record<string, string> = {};
const AGENTS = ['Atlas', 'Birch', 'Cedar'];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  for (const b of ['orbit-one', 'orbit-two', 'atlas-one', 'atlas-two']) execFileSync('git', ['-C', ah.project, 'branch', b]);
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

/** Each test starts with all four running and none pinned, whatever the one before it did. */
beforeEach(async () => {
  if (skip) return;
  const now = await windows(ah);
  for (const name of ['Source', ...AGENTS]) {
    const w = now.find((x) => x.uid === uid[name]);
    if (!w) uid[name] = (await launch(ah, 'claude', ah.project, name)).uid;
    else if (w.pinned) await pin(name, false);
  }
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function open(hash = uid.Source) {
  for (const old of browser.contexts()) await old.close();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${hash}`, { waitUntil: 'networkidle' });
  await page.locator('.session-head').waitFor();
  // Away from every list: a pointer resting on a row is its own test.
  await page.mouse.move(700, 890);
  return page;
}

/** Pinned, a session goes to the top of every list of them. */
async function pin(name: string, on: boolean) {
  const r = await http(ah, 'POST', `/api/sessions/${uid[name]}/pin`, { body: { pinned: on } });
  assert.ok(r.status < 300, r.body);
}
/** The page has it on top of the agents: the sidebar, which follows the state, says so. */
const onTop = (page: Page, name: string) =>
  until(async () => (await page.locator('.sidebar .side-session').allTextContents()).find((t) => AGENTS.some((a) => t.includes(a)))?.includes(name), 8000, `${name} on top`);

async function end(name: string) {
  const r = await http(ah, 'POST', `/api/sessions/${uid[name]}/terminate`);
  assert.ok(r.status < 300, r.body);
  await until(async () => !(await windows(ah)).some((w) => w.uid === uid[name]), 8000, `${name} ended`);
}
const got = async (name: string, words: string) => (await http(ah, 'GET', `/api/sessions/${uid[name]}/feed`)).body.includes(words);

test('Send to… goes to the session it opened on, and when that one ends waits for another choice', { skip, timeout: 90_000 }, async () => {
  const page = await open();
  await page.keyboard.press('Control+Alt+t');
  const dialog = page.getByRole('dialog').filter({ hasText: 'Send to…' });
  const to = dialog.getByLabel('Session to send to');
  const shown = () => to.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.textContent ?? '');
  await dialog.getByLabel('Message').fill('Deploy the staging branch');
  const chosen = (await shown()).split(' · ')[0];
  const other = AGENTS.filter((n) => n !== chosen).at(-1)!;
  // Another one goes to the top of the list.
  await pin(other, true);
  await until(async () => (await to.locator('option').allTextContents()).find((t) => AGENTS.some((a) => t.startsWith(a)))?.startsWith(other), 8000, 'the list moved');
  assert.match(await shown(), new RegExp(`^${chosen}`), 'still the one it opened on');
  // Its session ends: said, and nothing goes anywhere until you choose.
  await end(chosen);
  await dialog.getByRole('alert').filter({ hasText: `“${chosen}” has ended. Choose where to send this.` }).waitFor({ timeout: 8000 });
  assert.match(await shown(), new RegExp(`^${chosen}`), 'no other name in its place');
  assert.equal(await dialog.getByRole('button', { name: 'Send', exact: true }).isDisabled(), true);
  await dialog.getByLabel('Message').press('Control+Enter');
  await page.waitForTimeout(500);
  assert.equal(await dialog.isVisible(), true, 'the dialog is still here');
  assert.equal(await dialog.getByLabel('Message').inputValue(), 'Deploy the staging branch', 'and your words');
  // Chosen again, it goes there and nowhere else.
  const last = AGENTS.find((n) => n !== chosen && n !== other)!;
  await to.selectOption({ label: (await to.locator('option').allTextContents()).find((t) => t.startsWith(last))! });
  assert.equal(await dialog.getByRole('alert').count(), 0);
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await until(() => got(last, 'Deploy the staging branch'), 10_000, 'it arrived');
  assert.equal(await got(other, 'Deploy the staging branch'), false);
});

for (const [where, key, option] of [
  ['the switcher', 'Control+Shift+K', '.switch-item'],
  ['the new pane’s list', 'Control+Shift+Backslash', '.pane-picker [role=option]'],
] as const) {
  test(`${where}: a session that moves takes your choice with it, and one that ends leaves none`, { skip, timeout: 90_000 }, async () => {
    const page = await open();
    await page.keyboard.press(key);
    const rows = page.locator(option);
    const names = async () => (await rows.locator('.name').allTextContents()).map((t) => t.trim());
    const picked = async () => (await page.locator(`${option}[aria-selected=true] .name`).allTextContents()).map((t) => t.trim());
    await until(async () => (await names()).includes('Cedar'), 8000, 'the list');
    for (let n = 0; n < 12 && (await picked())[0] !== 'Birch'; n++) await page.keyboard.press('ArrowDown');
    assert.deepEqual(await picked(), ['Birch']);
    const before = await names();
    const lowest = before.filter((n) => AGENTS.includes(n) && n !== 'Birch').at(-1)!;
    await pin(lowest, true);
    await onTop(page, lowest);
    await page.waitForTimeout(300);
    assert.deepEqual(await picked(), ['Birch'], 'still the one you were on');
    assert.deepEqual(await names(), before, 'and each row where you saw it');
    await end('Birch');
    await until(async () => !(await names()).includes('Birch'), 8000, 'it left the list');
    assert.deepEqual(await picked(), [], 'nothing you didn’t pick is chosen');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    assert.equal(await rows.first().isVisible(), true, 'Enter did nothing');
    // The arrows go on from there, and typing starts over.
    await page.keyboard.press('ArrowDown');
    assert.equal((await picked()).length, 1);
    await page.keyboard.type('Atlas');
    await until(async () => (await picked())[0] === 'Atlas', 4000, 'the one typed for');
    await page.keyboard.press('Enter');
    await until(async () => (await page.locator('.session-head').allTextContents()).some((t) => t.includes('Atlas')), 8000, 'it opened');
  });
}

test('#: a session listed for your message stays where it was, and Enter names the one you were on', { skip, timeout: 90_000 }, async () => {
  const page = await open();
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.click();
  await box.pressSequentially('Look at #');
  const labels = page.locator('.suggest [role=option] .suggest-label');
  const names = async () => (await labels.allTextContents()).map((t) => t.trim());
  const on = async () => (await page.locator('.suggest [aria-selected=true] .suggest-label').textContent())!.trim();
  await until(async () => { const now = await names(); return AGENTS.every((a) => now.includes(a)); }, 8000, 'the sessions');
  const before = await names();
  // On the middle one of the three; the lowest is then written to, so it's the latest.
  const [, mine, its] = before.filter((n) => AGENTS.includes(n));
  for (let n = 0; n < before.length && (await on()) !== mine; n++) await page.keyboard.press('ArrowDown');
  assert.equal(await on(), mine);
  await http(ah, 'POST', `/api/sessions/${uid[its]}/send`, { body: { text: 'Anything new?', enter: true } });
  await onTop(page, its);
  await page.waitForTimeout(1500);
  assert.equal(await on(), mine, 'still the one you were on');
  assert.deepEqual(await names(), before, 'and each where you saw it');
  await page.keyboard.press('Enter');
  assert.match(await box.inputValue(), new RegExp(`^Look at #${uid[mine]}`));
});

test('the Inbox and the palette: the row the keys are on is the one Enter opens, wherever it went', { skip, timeout: 90_000 }, async () => {
  const page = await open();
  await page.locator('.sidebar').getByRole('button', { name: 'Inbox' }).first().click();
  // All of them are done: folded under one line.
  const quiet = page.locator('.main .quiet-toggle');
  await quiet.waitFor();
  if ((await quiet.getAttribute('aria-expanded')) !== 'true') await quiet.click();
  const row = page.locator('.main a.row', { hasText: 'Birch' }).first();
  await row.focus();
  await pin('Atlas', true);
  await onTop(page, 'Atlas');
  await page.waitForTimeout(500);
  assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ''), /Birch/);
  await page.keyboard.press('Enter');
  await until(async () => (await page.locator('.session-head').first().textContent())?.includes('Birch'), 8000, 'Birch opened');
  await pin('Atlas', false);
  // The palette's commands are read as it opens and stand until it's closed.
  await page.keyboard.press('Control+Shift+P');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.waitFor();
  await page.keyboard.type('Cedar');
  await palette.locator('[role=option]', { hasText: 'Cedar' }).first().waitFor();
  const chosen = await palette.locator('[aria-selected=true]').textContent();
  await pin('Atlas', true);
  await onTop(page, 'Atlas');
  assert.equal(await palette.locator('[aria-selected=true]').textContent(), chosen);
  await pin('Atlas', false);
});

test('a note for a session’s box: the session chosen ends, and it waits for another choice', { skip, timeout: 90_000 }, async () => {
  const id = randomUUID();
  const made = await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'Orbit', markdown: 'Check the orbit figures.', project: null } });
  assert.ok(made.status < 300, made.body);
  const page = await open();
  await page.goto(`http://localhost:${ah.port}/#notes/${id}`);
  await page.getByRole('button', { name: 'Send to an agent' }).waitFor({ timeout: 10_000 });
  await page.locator('.menu-wrap button[aria-label=More]:visible').last().click();
  await page.getByRole('menuitem', { name: "Put in a session's box…" }).click();
  const dialog = page.getByRole('dialog', { name: "Put in a session's box" });
  const to = dialog.getByLabel('Session');
  await to.selectOption(uid.Birch);
  await end('Birch');
  await dialog.getByRole('alert').filter({ hasText: '“Birch” has ended. Choose where to send this.' }).waitFor({ timeout: 8000 });
  assert.match(await to.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.textContent ?? ''), /^Birch/);
  assert.equal(await dialog.locator('button[type=submit]').isDisabled(), true);
  await to.selectOption(uid.Cedar);
  assert.equal(await dialog.getByRole('alert').count(), 0);
  assert.equal(await dialog.locator('button[type=submit]').isDisabled(), false);
});

test('New session: an agent whose CLI goes while you write stays the one chosen, where it was', { skip, timeout: 90_000 }, async () => {
  const page = await open();
  await page.keyboard.press('Control+Shift+Enter');
  const tiles = page.locator('.ns-tile');
  const chosen = async () => (await page.locator('.ns-tile[aria-checked=true]').allTextContents()).map((t) => t.trim());
  await tiles.filter({ hasText: 'Codex' }).click();
  const was = await tiles.allTextContents();
  const codex = join(ah.bin, 'codex');
  const kept = readFileSync(codex);
  rmSync(codex);
  try {
    // The host has seen it go, and says so to the page.
    await until(async () => !(await http(ah, 'GET', '/api/state')).json().presets.find((p: { id: string }) => p.id === 'codex').available, 15_000, 'the host missed it');
    await pin('Cedar', true);
    await until(async () => (await windows(ah)).find((w) => w.uid === uid.Cedar).pinned, 5000, 'a new state');
    await page.waitForTimeout(1500);
    assert.deepEqual(await chosen(), ['Codex']);
    assert.deepEqual(await tiles.allTextContents(), was);
  } finally {
    writeFileSync(codex, kept, { mode: 0o755 });
  }
});

const middle = async (row: ReturnType<Page['locator']>) => {
  const b = (await row.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2] as const;
};

test('the switcher, opened under a pointer that hasn’t moved, keeps its first choice; moved, the pointer picks', { skip, timeout: 90_000 }, async () => {
  const page = await open();
  // Where the switcher's rows will be.
  await page.keyboard.press('Control+Shift+K');
  const rows = page.locator('.switch-item');
  await rows.nth(3).waitFor();
  const at = await middle(rows.nth(2));
  const third = await middle(rows.nth(3));
  await page.keyboard.press('Escape');
  await rows.first().waitFor({ state: 'detached' });
  await page.mouse.move(...at);
  await page.keyboard.press('Control+Shift+K');
  await rows.nth(3).waitFor();
  await page.waitForTimeout(600);
  assert.equal(await rows.nth(0).getAttribute('aria-selected'), 'true', 'the first, not the one it opened under');
  await page.mouse.move(...third);
  await until(async () => (await rows.nth(3).getAttribute('aria-selected')) === 'true', 3000, 'the pointer picks');
});

test('the branch picker: a row that comes under a still pointer as you type isn’t picked; a pointer that moves picks', { skip, timeout: 90_000 }, async () => {
  const page = await open();
  await page.getByRole('button', { name: /^Switch branch/ }).click();
  const branches = page.locator('.branch-picker .picker-row');
  const on = page.locator('.branch-picker .picker-row.on');
  const one = branches.filter({ hasText: 'atlas-one' });
  await one.waitFor();
  // Sessions that ended left their branches: the list may be longer than it shows.
  await one.scrollIntoViewIfNeeded();
  const spot = await middle(one);
  const under = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.picker-row')?.textContent ?? '', spot);
  assert.match(await under(), /atlas-one/, 'the pointer is over it');
  await page.mouse.move(...spot);
  await until(async () => (await on.textContent())?.includes('atlas-one'), 3000, 'the pointer picks');
  await page.getByPlaceholder('Search or create a branch…').fill('o');
  await until(async () => !(await under()).includes('atlas-one'), 3000, 'another row under it');
  await page.waitForTimeout(600);
  assert.equal(await on.textContent(), await branches.first().textContent(), 'the first that matches');
});

test('Start Chief: an agent of the most used is chosen once the host has said which there are, and then stays', { skip, timeout: 90_000 }, async () => {
  await http(ah, 'POST', '/api/spaces', { body: { name: 'Harbour' } });
  const page = await open();
  // Its streams stood in for below.
  await overHttp(page);
  // Five agents, three of them running; not one is there yet as the dialog opens.
  let there = false;
  let running = ['dune', 'claude', 'codex', 'codex'];
  const now = async () => {
    const s = (await http(ah, 'GET', '/api/state')).json();
    const stand = s.presets.find((p: { id: string }) => p.id === 'claude');
    const agents = ['able', 'baker', 'dune'].map((id) => ({ ...stand, id, name: id }));
    s.presets = [...agents, ...s.presets].map((p) => (p.command ? { ...p, available: there } : p));
    s.windows.filter((w: { agent: string | null }) => w.agent).forEach((w: { agent: string }, i: number) => (w.agent = running[i] ?? w.agent));
    return s;
  };
  await page.route('**/api/state', async (r) => r.fulfill({ json: await now() }));
  await page.route('**/api/events*', async (r) => r.fulfill({ contentType: 'text/event-stream', body: `retry: 300\nevent: state\ndata: ${JSON.stringify(await now())}\n\n` }));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Harbour', exact: true }).click();
  await page.getByRole('button', { name: 'Harbour Space' }).click();
  await page.getByRole('menuitem', { name: 'Start Chief of Staff…' }).click();
  const agent = page.locator('dialog.space-dialog[open]').getByRole('combobox', { name: 'Agent' });
  await agent.waitFor();
  assert.equal(await agent.inputValue(), '');
  there = true;
  await until(async () => (await agent.inputValue()) !== '', 8000, 'the agents came');
  assert.equal(await agent.inputValue(), 'dune', 'the first of the three running, not the first of all');
  // The other two are the ones running now.
  running = ['able', 'baker', 'claude', 'claude'];
  await page.waitForTimeout(2500);
  assert.equal(await agent.inputValue(), 'dune');
});
