// Search's chips, its kept query and notes, in the real page (NAV-04, NAV-15), as the app has
// them (apps/ios #213): a row of chips always in sight, a phone's too; the status chip ticks any
// of Needs you, Working, Idle, Interrupted, Ended and stays open while you tick; a scroll of
// the results puts the keyboard away; the query and chips are still there after a reload; notes
// are found by their words, in Search and in the switcher. Stand-in agents (test/fake-agents.ts).
// AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed, windows } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, name) });
}

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  // One past conversation, two live sessions, and a note whose words aren't in its title.
  const ended = await launch(ah, 'claude', ah.project, 'Ship the parser');
  await say(ah, ended.uid, 'Rewrite the parser');
  await http(ah, 'POST', `/api/sessions/${ended.uid}/terminate`);
  await until(async () => !(await windows(ah)).some((w) => w.uid === ended.uid), 8000, 'ended');
  await launch(ah, 'claude', ah.project, 'Fix the login redirect');
  await launch(ah, 'codex', ah.project, 'Write the release notes');
  const put = await http(ah, 'PUT', `/api/notes/${randomUUID()}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'Release plan', markdown: '- cut the branch\n- run the checklist', project: null } });
  assert.ok(put.status < 300, put.body);
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

/** Ticks a status in the open status menu (it stays open). */
const tick = (page: Page, name: string) => page.getByRole('menuitemcheckbox', { name }).click();

test("phone: Search's chips are in sight; the status chip ticks any of five and stays open; nothing left says so, with Clear filters", { skip, timeout: 120_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('.rows .row', { hasText: 'Fix the login redirect' }).waitFor();

  await page.locator('.tabdock').getByRole('button', { name: 'Search', exact: true }).tap();
  const lists = page.locator('.search-lists');
  await lists.locator('.history-row', { hasText: 'Ship the parser' }).waitFor();
  // The chips are there before anything is typed, a phone's too: no button to show them.
  const chips = page.getByRole('group', { name: 'Filters' });
  await chips.getByRole('button', { name: /Any status/ }).waitFor();
  for (const name of ['Everything', 'Anyone', 'Any time']) assert.ok(await chips.getByRole('button', { name: new RegExp(name) }).isVisible(), `${name} chip`);
  assert.equal(await page.locator('.search-filters-toggle').count(), 0, 'no "Filter what was said" button');
  await shot(page, 'search-chips-phone.png');

  await chips.getByRole('button', { name: /Any status/ }).tap();
  await tick(page, 'Ended');
  // Still open: the next one can be ticked straight away.
  await tick(page, 'Idle');
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  assert.ok(await chips.getByRole('button', { name: /Idle, Ended/ }).isVisible(), 'the chip says what is picked');
  await lists.locator('.history-row', { hasText: 'Ship the parser' }).waitFor();
  await lists.locator('.rows .row', { hasText: 'Fix the login redirect' }).waitFor();

  // Ended alone: the live sessions go.
  await chips.getByRole('button', { name: /Idle, Ended/ }).tap();
  await tick(page, 'Idle');
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  await until(async () => (await lists.locator('.rows .row:not(.history-row)').count()) === 0, 5000, 'live sessions narrowed away');
  await lists.locator('.history-row', { hasText: 'Ship the parser' }).waitFor();

  // Needs you alone: nobody does. It says so, and Clear filters puts every one back.
  await chips.getByRole('button', { name: /Ended/ }).tap();
  await page.getByRole('menuitem', { name: 'Any status' }).click();
  await tick(page, 'Needs you');
  await page.keyboard.press('Escape');
  await page.getByText('No matching sessions').waitFor();
  await shot(page, 'search-chips-none-phone.png');
  await page.getByRole('button', { name: 'Clear filters' }).tap();
  await lists.locator('.rows .row', { hasText: 'Fix the login redirect' }).waitFor();
  await lists.locator('.history-row', { hasText: 'Ship the parser' }).waitFor();
  assert.ok(await chips.getByRole('button', { name: /Any status/ }).isVisible());
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a scroll of the results puts the keyboard away and keeps the search; a reload keeps the words and the chips', { skip, timeout: 120_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('.rows .row', { hasText: 'Fix the login redirect' }).waitFor();
  const field = page.getByLabel('Search sessions and conversations');
  // A phone's Search is its tab (phone-tabs.test.ts).
  const searchTab = page.locator('.tabdock').getByRole('button', { name: 'Search', exact: true });
  await searchTab.tap();
  const lists = page.locator('.search-lists');
  await lists.locator('.history-row', { hasText: 'Ship the parser' }).waitFor();
  await until(() => field.evaluate((el) => el === document.activeElement), 3000, 'the keyboard is up');

  // A drag on the results, as a thumb scrolls them.
  const box = (await lists.boundingBox())!;
  const cdp = await ctx.newCDPSession(page);
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(box.height - 10, 120);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 12 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until(async () => !(await field.evaluate((el) => el === document.activeElement)), 3000, 'the keyboard put away');
  // Still searching (nothing typed yet, and the lists still up).
  await lists.locator('.history-row', { hasText: 'Ship the parser' }).waitFor();

  await field.tap();
  await field.fill('login');
  await page.getByRole('group', { name: 'Filters' }).getByRole('button', { name: /Any status/ }).tap();
  await tick(page, 'Idle');
  await page.keyboard.press('Escape');
  await lists.locator('.rows .row', { hasText: 'Fix the login redirect' }).waitFor();

  await page.reload({ waitUntil: 'networkidle' });
  await lists.locator('.rows .row', { hasText: 'Fix the login redirect' }).waitFor();
  assert.equal(await field.inputValue(), 'login', 'the words are kept');
  assert.ok(await page.getByRole('group', { name: 'Filters' }).getByRole('button', { name: 'Status: Idle' }).isVisible(), 'the chip is kept');
  assert.equal(await lists.locator('.rows .row', { hasText: 'Write the release notes' }).count(), 0, 'and still narrows');

  // Cancel puts both away.
  await page.getByRole('button', { name: 'Cancel' }).tap();
  await searchTab.tap();
  assert.equal(await field.inputValue(), '');
  assert.ok(await page.getByRole('group', { name: 'Filters' }).getByRole('button', { name: /Any status/ }).isVisible(), 'the chips start again');
  await ctx.close();
});

test('notes are found by their words: in Search (opening the note) and in the switcher', { skip, timeout: 120_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  // The page has no field until one is asked for: "/" (or ⌘K, or the sidebar's Search).
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).first().waitFor();
  await page.keyboard.press('/');

  const field = page.getByLabel('Search sessions and conversations');
  await field.click();
  await field.fill('checklist');
  const notes = page.locator('.search-lists section', { has: page.locator('.section-label', { hasText: 'Notes' }) });
  await notes.locator('.note-row', { hasText: 'Release plan' }).waitFor();
  await shot(page, 'search-notes-desktop.png');
  await notes.locator('.note-row', { hasText: 'Release plan' }).click();
  await page.locator('.note-editor').waitFor();
  assert.equal(await page.locator('.note-editor .note-title').inputValue(), 'Release plan');

  // The switcher finds it by the same words, and Enter opens it.
  await page.locator('.note-editor .note-title').blur();
  await page.keyboard.press('Control+Shift+K');
  const dialog = page.locator('dialog.switcher[open]');
  await dialog.waitFor();
  await dialog.getByLabel('Search or jump').fill('cut the branch');
  await dialog.getByRole('option', { name: /Release plan/ }).waitFor();
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'detached' });
  await page.locator('.note-editor').waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: When's Custom range… asks for From and To; the range narrows the lists and what was said, and is still there after a session and a reload", { skip, timeout: 120_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  // The page has no field until one is asked for: "/" (or ⌘K, or the sidebar's Search).
  await page.locator('.side-session', { hasText: 'Fix the login redirect' }).first().waitFor();
  await page.keyboard.press('/');
  const field = page.getByLabel('Search sessions and conversations');
  await field.click();
  await field.fill('redirect');
  const lists = page.locator('.search-lists');
  const live = lists.locator('.rows .row:not(.history-row)', { hasText: 'Fix the login redirect' });
  await live.waitFor();

  const chips = page.getByRole('group', { name: 'Filters' });
  await chips.getByRole('button', { name: /^When: Any time/ }).click();
  await page.getByRole('menuitemradio', { name: 'Custom range…' }).click();
  const from = page.getByLabel('From', { exact: true });
  const to = page.getByLabel('To', { exact: true });
  await from.waitFor();
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

  // A range that starts tomorrow: nothing is in it, and the content search is asked with it.
  const asked = page.waitForRequest((r) => r.url().includes('/api/search') && new URL(r.url()).searchParams.has('from'));
  await from.fill(day(1));
  await page.getByText('No matching sessions').waitFor();
  const url = new URL((await asked).url());
  assert.equal(Number(url.searchParams.get('from')), Date.parse(`${day(1)}T00:00:00Z`), "the range's first day, as the date fields always sent it");

  // Yesterday to today: they're back, and the chip says the range.
  await from.fill(day(-1));
  await to.fill(day(0));
  await live.waitFor();
  assert.ok(await chips.getByRole('button', { name: `When: ${day(-1)} – ${day(0)}` }).isVisible(), 'the chip says the range');
  await shot(page, 'search-range-desktop.png');

  // Kept: a session opened from the results and back, then a reload.
  await live.click();
  await page.waitForFunction(() => location.hash.length > 1);
  await page.goBack();
  await from.waitFor();
  assert.equal(await from.inputValue(), day(-1));
  const kept = () => page.evaluate(() => ({ address: location.hash, search: sessionStorage.getItem('ah.search'), filters: sessionStorage.getItem('ah.search.filters'), worker: !!navigator.serviceWorker?.controller, shows: document.body.innerText.slice(0, 400) }));
  const before = await kept();
  await page.reload({ waitUntil: 'networkidle' });
  // It was gone once in CI, for no reason found yet: should it be again, the error says what the page had and shows.
  await from.waitFor().catch(async (cause) => {
    throw new Error(`the range is gone after the reload: ${JSON.stringify({ before, after: await kept() })}`, { cause });
  });
  assert.equal(await from.inputValue(), day(-1), 'the range survives a reload');
  assert.equal(await to.inputValue(), day(0));
  await live.waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});


test('a side chat found by its words opens as Past chat: its name, its messages, and nothing else', { skip, timeout: 60_000 }, async () => {
  const state = await http(ah, 'GET', '/api/state');
  for (const [kind, opts] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 15 Pro']]] as const) {
    const ctx = await browser.newContext({ ...opts });
    const page = await ctx.newPage();
    // The chat of a session that's gone: only its answers are needed.
    const excerpts = [{ seq: null, msgId: 1, role: 'user', at: 1, snippet: 'Which tide table is it?' }];
    const hit = { kind: 'chat', host: (state.json() as { hostname: string }).hostname, ref: null, uid: 'gone', harness: null, harnessId: null, title: 'Tides', cwd: '/', at: 1, matches: 1, excerpts };
    await page.route((u) => ['/api/search', '/api/search/all'].includes(u.pathname), (route) =>
      route.fulfill({ json: { enabled: true, building: false, results: [hit], total: 1, tookMs: 1, notes: [] } }),
    );
    await page.route((u) => u.pathname.startsWith('/api/chats'), (route) =>
      route.fulfill({ json: new URL(route.request().url()).pathname === '/api/chats' ? [] : { messages: [{ id: 1, role: 'user', text: 'Which tide table is it?', at: 1 }] } }),
    );
    await page.goto(`http://localhost:${ah.port}/#search`);
    await page.getByLabel('Search sessions and conversations').fill('tide');
    await page.locator('.search-excerpt', { hasText: 'Which tide table is it?' }).click({ timeout: 10_000 });
    const dialog = page.locator('dialog.dialog', { hasText: 'Past chat' });
    await dialog.waitFor();
    const loose = await dialog.evaluate((d) => [...d.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent));
    assert.deepEqual(loose, [], `${kind}: words standing loose in the dialog`);
    await ctx.close();
  }
});

test('while the index is being brought up to date the page says so, asks again by itself, and stops saying it once it is whole', { skip, timeout: 60_000 }, async () => {
  const host = ((await http(ah, 'GET', '/api/state')).json() as { hostname: string }).hostname;
  const hit = (n: number) => ({ kind: 'transcript', host, ref: `claude:c${n}`, uid: null, harness: 'claude', harnessId: `c${n}`, title: `Tides ${n}`, cwd: '/', at: 1, matches: 1, excerpts: [{ seq: 1, msgId: null, role: 'user', at: 1, snippet: `Tide table ${n}` }] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  let whole = false;
  let asked = 0;
  await page.route((u) => ['/api/search', '/api/search/all'].includes(u.pathname), (route) => {
    asked++;
    const offset = Number(new URL(route.request().url()).searchParams.get('offset') ?? 0);
    const all = [hit(1), hit(2), ...(whole ? [hit(3)] : [])];
    return route.fulfill({ json: { enabled: true, building: !whole, results: all.slice(offset, offset + 1 + Number(whole && !offset) * 2), total: all.length, tookMs: 1, notes: [] } });
  });
  const note = page.getByText('Indexing conversations; results may still be partial…');
  const results = page.locator('.search-excerpt');
  await page.goto(`http://localhost:${ah.port}/#search`);
  const box = page.getByLabel('Search sessions and conversations');
  await box.fill('tide');
  await note.waitFor();
  assert.equal(await results.count(), 1);
  await until(async () => asked >= 3, 15_000, 'asked again');
  assert.ok(await note.isVisible());
  whole = true;
  await note.waitFor({ state: 'detached', timeout: 10_000 });
  await results.nth(2).waitFor();
  const then = asked;
  await page.waitForTimeout(2600);
  assert.equal(asked, then, 'whole: not asked again');

  // With more loaded below, what's there stays: only the note goes.
  whole = false;
  await box.fill('tides');
  await note.waitFor();
  await page.getByRole('button', { name: 'Load more' }).click();
  await results.nth(1).waitFor();
  whole = true;
  await note.waitFor({ state: 'detached', timeout: 10_000 });
  assert.deepEqual(await results.allInnerTexts().then((all) => all.map((t) => t.match(/table (\d)/)?.[1])), ['1', '2']);
  await ctx.close();
});

test('typing on, or leaving, closes the search asked before: the host stops one nobody waits for', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const closed: string[] = [];
  const said = (url: string) => new URL(url).searchParams.get('q')!;
  const isSearch = (url: string) => /^\/api\/search(\/all)?$/.test(new URL(url).pathname);
  page.on('requestfailed', (r) => { if (isSearch(r.url())) closed.push(said(r.url())); });
  const asked: string[] = [];
  // Never answered: as a host that is long at it.
  await page.route((u) => isSearch(u.href), (route) => void asked.push(said(route.request().url())));
  await page.goto(`http://localhost:${ah.port}/#search`);
  const box = page.getByLabel('Search sessions and conversations');
  await box.fill('tide');
  await until(async () => asked.length === 1, 10_000, 'asked');
  assert.deepEqual(closed, []);
  await box.fill('tides');
  await until(async () => asked.length === 2, 10_000, 'asked anew');
  await until(async () => closed.length === 1, 5000, 'the first is closed');
  await box.fill('');
  await until(async () => closed.length === 2, 5000, 'nothing typed: that one too');
  assert.deepEqual([asked, closed], [['tide', 'tides'], ['tide', 'tides']]);
  // The switcher's as well.
  await page.keyboard.press('Escape');
  await page.goto(`http://localhost:${ah.port}/`);
  await page.locator('.main').waitFor();
  await page.keyboard.press('Control+Shift+K');
  await page.locator('dialog.switcher[open] input').first().fill('harbour');
  await until(async () => asked.at(-1) === 'harbour', 10_000, 'the switcher asks');
  await page.keyboard.press('Escape');
  await until(async () => closed.at(-1) === 'harbour', 5000, 'closed with it');
  await ctx.close();
});

test('desktop: a session with what was typed in its name comes first, in Search and in the switcher', { skip, timeout: 120_000 }, async () => {
  // Opened first, so the least recent; its letters score below those of the one that hasn't the word at all.
  const elsewhere = join(scratch, 'chief-notes');
  mkdirSync(elsewhere);
  await launch(ah, 'claude', ah.project, 'Launch chief');
  await launch(ah, 'claude', elsewhere, 'Sort the harbour list');
  const last = await launch(ah, 'claude', ah.project, 'Cache headers in the edge function');
  await say(ah, last.uid, 'Go on');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('.side-session', { hasText: 'Cache headers' }).first().waitFor();
  const named = ['Launch chief', 'Sort the harbour list', 'Cache headers in the edge function'];
  const order = async (rows: string) => (await page.locator(rows).allInnerTexts()).map((t) => named.find((n) => t.includes(n))).filter(Boolean);

  await page.keyboard.press('/');
  await page.getByLabel('Search sessions and conversations').fill('chief');
  await until(async () => (await order('.search-lists .rows .row:not(.history-row)')).length === 2, 5000, 'the two with the word');
  assert.deepEqual(await order('.search-lists .rows .row:not(.history-row)'), named.slice(0, 2), 'Search: in its name, then in its folder');
  await shot(page, 'search-names-first.png');

  await page.keyboard.press('Control+Shift+K');
  const dialog = page.locator('dialog[open]');
  await dialog.waitFor();
  await page.keyboard.type('chief');
  await until(async () => (await order('dialog[open] [role="option"]')).length === 3, 5000, 'all three by their letters');
  assert.deepEqual(await order('dialog[open] [role="option"]'), named, 'the switcher: in its name, elsewhere, its letters alone');
  await shot(page, 'switcher-names-first.png');
  await ctx.close();
});
