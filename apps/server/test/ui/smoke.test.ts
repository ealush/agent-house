// Browser smoke tests: the real page, against a throwaway ah with its own tmux,
// on a desktop and a phone viewport. They pin what unit tests can't see: that the
// page boots without errors, status reads one way, Back walks history, shells
// don't offer agent-only actions, and a prompt on an agent's screen can be
// answered from the inbox. No real agent runs: a stand-in `claude` draws one.
//
// Prefers Playwright's matching Chromium (playwright-core install chromium), then
// a system browser; AH_CHROMIUM overrides both. Skipped if none is installed.
// AH_UI_DIST serves an existing build (CI's dist/); by default the page is built
// into a temp dir, so the live ah's dist/ is never touched.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { ASKS } from './asks.ts';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { menuEntries, openLevel } from './menus.ts';
import { stood } from './stood.ts';
import { filterSays } from './filterMenu.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'].find(
  (p): p is string => !!p && existsSync(p),
);
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Ah;
let browser: Browser;
let url: string;
let scratch: string;
let builtDist: string | null = null;

// A stand-in agent: named `claude` so ah detects it, drawing Claude's permission
// prompt, and reporting the key it gets.
const FAKE_CLAUDE = `#!/bin/bash
${ASKS}draw() { printf '\\033[2J\\033[H'; edge; printf ' Bash command\\n\\n   rm -rf build\\n   Remove the build folder\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'; }
ask
# Like the real one, the prompt goes away once it is answered.
printf '\\033[2J\\033[Hanswered\\n'
sleep 600
`;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    builtDist = dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const bin = join(scratch, 'bin');
  execFileSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'claude'), FAKE_CLAUDE);
  chmodSync(join(bin, 'claude'), 0o755);
  // Review asks gh about the sessions' repos: never the real GitHub from a test.
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho "gh: not signed in (stand-in)" >&2\nexit 1\n');
  chmodSync(join(bin, 'gh'), 0o755);
  // More agents than New session has buttons for, wherever the tests run.
  for (const name of ['cursor-agent', 'copilot', 'crush', 'pi']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexec sleep 600\n');
    chmodSync(join(bin, name), 0o755);
  }
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    process.env.AH_DIST = saved.dist;
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'zz-idle');
  // Single-quoted for tmux's sh, and a counter: a screen whose text stops changing
  // (one line printed over and over) rightly reads as idle.
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-busy', "bash -c 'i=0; while true; do i=$((i+1)); echo tick $i; sleep 0.5; done'");
  url = `http://localhost:${ah.port}/`;
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** Puts the sidebar away: the Inbox's page has every session's row then, and beside it only who works. */
const putAway = (page: Page) => page.getByRole('button', { name: 'Hide sidebar' }).click();

/** A page that records every script error and console error, to be asserted empty. */
async function open(ctx: BrowserContext, hash = ''): Promise<{ page: Page; errors: string[] }> {
  const page = await ctx.newPage();
  // Every session's row, the old ones too (closed by default beside a sidebar: inbox-attention.test.ts).
  await page.addInitScript(() => localStorage.setItem('ah.inbox.quiet', 'open'));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.goto(url + hash, { waitUntil: 'networkidle' });
  return { page, errors };
}

test('desktop: the inbox boots clean and reads status one way', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await putAway(page);
  const busy = page.locator('.rows .row', { hasText: 'zz-busy' });
  await busy.waitFor();
  // One mark: the ring and its time, "working" for a screen reader; no pill beside it.
  assert.equal(await busy.locator('.status-mark .dot.busy').count(), 1);
  assert.match((await busy.locator('.status-mark').textContent()) ?? '', /^working/);
  assert.equal(await busy.locator('.pill').count(), 0);
  // The count is in the filter, not a sentence under the title: one, once zz-idle's new shell has printed its prompt.
  for (const end = Date.now() + 15_000; !(await filterSays(page)).includes('Working 1'); ) assert.ok(Date.now() < end, 'one works');
  assert.equal(await page.locator('.page-head .tagline').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the terminal is fetched once the inbox is up, and at once when the page opens on a session', { skip, timeout: 60_000 }, async () => {
  const uid = (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === 'zz-idle').uid;
  const timing = async (hash: string) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const { page, errors } = await open(ctx, hash);
    await page.waitForFunction(() => performance.getEntriesByType('resource').some((r) => r.name.includes('TerminalSurface')), null, { timeout: 15_000 });
    const t = await page.evaluate(() => ({
      terminal: performance.getEntriesByType('resource').find((r) => r.name.includes('TerminalSurface'))!.startTime,
      loaded: (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).loadEventEnd,
    }));
    assert.deepEqual(errors, []);
    await ctx.close();
    return t;
  };
  const inbox = await timing('');
  assert.ok(inbox.terminal >= inbox.loaded, `the inbox: after the page loaded (${Math.round(inbox.terminal)} ms vs ${Math.round(inbox.loaded)} ms)`);
  const session = await timing(`#${uid}`);
  assert.ok(session.terminal < session.loaded, `a session: with the page (${Math.round(session.terminal)} ms vs ${Math.round(session.loaded)} ms)`);
});

test("desktop: a row's age moves on with the clock, though nothing about its session changed", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.clock.install();
  // Every session's row, the old ones too (closed by default beside a sidebar: inbox-attention.test.ts).
  await page.addInitScript(() => (localStorage.setItem('ah.inbox.quiet', 'open'), localStorage.setItem('ah.side', '0')));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const when = page.locator('.rows .row', { hasText: 'zz-idle' }).first().locator('.when');
  await when.waitFor();
  const before = await when.innerText();
  // Seven minutes on: the row is the same session, only its age is older.
  await page.clock.runFor(7 * 60_000);
  await page.waitForFunction((was) => document.querySelector('.rows .row .when') && [...document.querySelectorAll('.rows .row')].find((r) => r.textContent?.includes('zz-idle'))?.querySelector('.when')?.textContent !== was, before, { timeout: 10_000 });
  assert.notEqual(await when.innerText(), before);
  await ctx.close();
});

test('desktop: a session opens its terminal, and Back returns to the inbox', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'zz-idle' }).first().click();
  await page.locator('.term .xterm').first().waitFor();
  assert.notEqual(await page.evaluate(() => location.hash), '');
  await page.goBack();
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  await page.goForward();
  await page.locator('.term .xterm').first().waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Review opens from the keyboard and says what it needs', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.rows .row').first().waitFor();
  await page.keyboard.press('Control+Shift+4');
  await page.locator('h1.page-title', { hasText: 'Review' }).waitFor();
  assert.equal(await page.evaluate(() => location.hash), '#review');
  await page.getByText(/Review reads your pull requests one at a time/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'New stack' }).count(), 1, 'one way to start, in the empty page itself');
  // A link to a stack that isn't there says so, with a way back.
  await page.goto(`${url}#review/nope1234/7`);
  await page.getByText('stack not found').waitFor();
  await page.getByRole('button', { name: 'All stacks' }).click();
  await page.locator('h1.page-title', { hasText: 'Review' }).waitFor();
  assert.deepEqual(errors.filter((e) => !/404/.test(e)), []);
  await ctx.close();
});

test("desktop: the palette and the shortcut table say what each command does (their sentences load with them, after the page)", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.keyboard.press('Control+Shift+P');
  await page.locator('dialog.palette-tree[open] input').fill('toggle sidebar');
  await page.locator('.palette-tree .cmd-about', { hasText: 'Show or hide the sidebar.' }).waitFor();
  await page.locator('dialog.palette-tree[open] input').fill('');
  await page.keyboard.press('Escape');
  await page.locator('.palette-tree').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+/');
  await page.locator('.keymap .hint', { hasText: 'Show or hide the sidebar.' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the pages are fetched once the first screen is idle, so a first visit to one never shows a blank page', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  const pages = ['ReviewPage', 'NotesView', 'JobsView', 'UsageView', 'Settings'];
  await until(async () => page.evaluate((names) => names.every((n) => performance.getEntriesByType('resource').some((r) => new RegExp(`/${n}-[^/]+\\.js$`).test(r.name))), pages), 20_000, 'their code is here');
  // Every element that stands in for a page still loading is an empty .page: none may appear.
  await page.evaluate(() => {
    const w = window as unknown as { blanks: number };
    w.blanks = 0;
    new MutationObserver((all) => {
      for (const m of all) for (const n of m.addedNodes) if (n instanceof HTMLElement && n.className === 'page' && !n.childNodes.length) w.blanks++;
    }).observe(document.body, { childList: true, subtree: true });
  });
  for (const name of ['Review', 'Notes', 'Jobs', 'Usage', 'Settings']) {
    await page.evaluate((h) => void (location.hash = h), `#${name.toLowerCase()}`);
    await page.getByRole('heading', { level: 1, name }).waitFor();
  }
  assert.equal(await page.evaluate(() => (window as unknown as { blanks: number }).blanks), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("Mac: the ⌘ chords the app teaches work here too (one keymap, packages/protocol/keymap.json), and the table shows them", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }));
  const { page, errors } = await open(ctx);
  await page.locator('.rows .row').first().waitFor();
  await page.keyboard.press('Meta+/');
  const table = page.locator('.keymap');
  await table.waitFor();
  const keys = async (name: string) => (await table.locator('tr', { has: page.locator('.keymap-name', { hasText: new RegExp(`^${name}$`) }) }).locator('.keycaps').allInnerTexts()).map((t) => t.replace(/\s+/g, ''));
  assert.deepEqual(await keys('Split right'), ['⌘D', '⌃⇧\\']);
  assert.deepEqual(await keys('Previous session'), ['⌘[', '⌥↑']);
  // A browser keeps ⌘N (a new window) for itself: the web leaves it to the app.
  assert.deepEqual(await keys('New session'), ['⌃⇧↩']);
  await page.keyboard.press('Escape');
  await table.waitFor({ state: 'detached' });
  await page.keyboard.press('Meta+,');
  await page.locator('h1.page-title', { hasText: 'Settings' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the palette opens and closes from the keyboard', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.keyboard.press('Control+Shift+P');
  await page.locator('.palette-tree').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.palette-tree').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: Settings → Security shows this device, and says sign-in is off', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx, '#settings/security');
  await page.locator('.sec-card h2', { hasText: 'This device' }).waitFor();
  assert.match(await page.locator('.security > .warn').innerText(), /Sign-in is off/);
  assert.equal(await page.getByRole('button', { name: 'Lock now' }).count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: a shell's menu offers no agent-only actions, and the chevron goes back", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx);
  await page.locator('.tabbar').filter({ hasText: 'Inbox' }).first().waitFor();
  await page.locator('.rows .row', { hasText: 'zz-idle' }).first().tap();
  await page.getByRole('button', { name: /menu|more/i }).last().tap();
  const menu = page.locator('.menu, [role="menu"]').last();
  await menu.getByText('Rename').waitFor();
  const { all } = await menuEntries(page);
  assert.ok(all.includes('Files'), `its second level too: ${all}`);
  for (const agentOnly of ['Fork session…', 'Snapshots', 'Queue']) assert.ok(!all.includes(agentOnly), agentOnly);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /back/i }).first().tap();
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a finger slides along the tab bar to pick a tab, and off it to pick none', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx);
  const bar = page.locator('.tabbar');
  const tab = (name: string) => bar.getByRole('button', { name });
  await tab('Inbox').waitFor();
  const at = async (name: string) => {
    const b = (await tab(name).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  // Real touches (CDP), so the page sees the pointer events a finger makes.
  const cdp = await ctx.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: { x: number; y: number }) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y }] : [] });
  const slide = async (path: { x: number; y: number }[], mid?: () => Promise<void>) => {
    await touch('touchStart', path[0]);
    for (const p of path.slice(1)) await touch('touchMove', p);
    await mid?.();
    await touch('touchEnd');
  };

  // A page and its fade: a touch that lands during the fade reaches the snapshot, not the bar.
  const landed = async (name: string) => {
    await page.locator('h1.page-title', { hasText: name }).waitFor();
    await page.waitForFunction(() => !document.getAnimations().some((a) => String((a.effect as KeyframeEffect | null)?.pseudoElement).startsWith('::view-transition')));
  };

  // Four tabs: the Inbox, Briefing, Review, and More (what has no tab); Search sits apart (phone-tabs.test.ts).
  assert.deepEqual(await bar.locator(':scope > button').allInnerTexts(), ['Inbox', 'Briefing', 'Review', 'More']);
  await tab('Review').tap();
  await landed('Review');

  // Review → across to Inbox: the thumb follows, and lifting picks the tab under it.
  const [inbox, review] = [await at('Inbox'), await at('Review')];
  await slide([review, inbox], async () => {
    assert.equal(await bar.locator('button.on').innerText(), 'Inbox');
    assert.equal(await tab('Review').getAttribute('aria-current'), 'page');
  });
  await landed('Inbox');
  await slide([inbox, review]);
  await landed('Review');

  // Slid well off the bar before lifting: nothing is picked, and the thumb goes home.
  await slide([review, inbox, { x: inbox.x, y: inbox.y - 200 }]);
  await page.waitForTimeout(300);
  assert.equal(await tab('Review').getAttribute('aria-current'), 'page');
  assert.match(await bar.locator('button.on').innerText(), /Review/);

  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the Inbox groups by project, as the Sessions tab did, and its old link lands there', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx, '#sessions');
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  await page.locator('.rows .row', { hasText: 'zz-idle' }).first().waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.vt);
  // How it's grouped is in the title's menu, not a control of its own.
  assert.equal(await page.locator('.mission-inbox .seg').count(), 0);
  await page.locator('.title-pick').tap();
  const groups = page.getByRole('group', { name: 'Group by' }).getByRole('menuitemradio');
  // One host: nothing to group by host.
  assert.deepEqual(await groups.allInnerTexts(), ['None', 'Space']);
  await groups.filter({ hasText: 'Space' }).tap();
  // The one list gives way to the sidebar's blocks; the rows are all still there.
  await page.locator('.section-label', { hasText: 'Sessions' }).waitFor({ state: 'detached' });
  await page.locator('.rows .row', { hasText: 'zz-idle' }).first().waitFor();
  await page.locator('.rows .row', { hasText: 'zz-busy' }).first().waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Needs you leads the Inbox in every grouping, and its sessions keep their places in the blocks', { skip, timeout: 90_000 }, async () => {
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-ask', 'claude');
  try {
    for (const opts of [{ ...devices['iPhone 15 Pro'] }, { viewport: { width: 1440, height: 900 } }]) {
      const ctx = await browser.newContext(opts);
      const { page, errors } = await open(ctx);
      await page.locator('.card-needs', { hasText: 'zz-ask' }).waitFor({ timeout: 30_000 });
      await page.waitForFunction(() => !document.documentElement.dataset.vt);
      if (!('isMobile' in opts)) await putAway(page);
      await page.locator('.title-pick').click();
      await page.getByRole('group', { name: 'Group by' }).getByRole('menuitemradio', { name: 'Space' }).click();
      await page.locator('.section-label', { hasText: 'Sessions' }).waitFor({ state: 'detached' });
      // The card stays on top, first; the blocks under it have every session, this one too: a request and its answer move no row.
      assert.match(await page.locator('.section-label').first().innerText(), /needs you/i);
      await page.locator('.card-needs', { hasText: 'zz-ask' }).waitFor();
      await page.locator('.rows .row', { hasText: 'zz-idle' }).first().waitFor();
      assert.equal(await page.locator('.rows .row', { hasText: 'zz-ask' }).count(), 1);
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  } finally {
    ah.tmux('kill-window', '-t', 'it:zz-ask');
  }
});

test('phone: an old link to History opens the Inbox searching, which lists every session and filters as you type', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx, '#history');
  // A phone's search is its Search tab, titled so.
  await page.locator('h1.page-title', { hasText: 'Search' }).waitFor();
  await page.locator('.section-label', { hasText: 'Sessions' }).waitFor();
  const rows = page.locator('.search-lists .rows .row');
  await rows.filter({ hasText: 'zz-idle' }).first().waitFor();
  await rows.filter({ hasText: 'zz-busy' }).first().waitFor();
  assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'INPUT', 'no keyboard over the list');
  // Searching, the Inbox's own sections and grouping step aside.
  assert.equal(await page.locator('.title-pick, .quiet-toggle').count(), 0);
  const field = page.getByLabel('Search sessions and conversations');
  await field.fill('zz busy');
  await rows.filter({ hasText: 'zz-idle' }).first().waitFor({ state: 'detached' });
  await rows.filter({ hasText: 'zz-busy' }).first().waitFor();
  await field.fill('qqzzx');
  await page.getByText('No matches.').waitFor();
  assert.equal(await page.getByText('Nothing said matches.').count(), 0, 'one "No matches", not one per section');
  await page.getByRole('button', { name: 'Cancel' }).tap();
  await page.locator('.filter-btn').waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: the Inbox's title picks one Space, and the Inbox and its search show only that Space's sessions", { skip, timeout: 60_000 }, async () => {
  const orbit = join(scratch, 'files', 'orbit-api');
  execFileSync('mkdir', ['-p', orbit]);
  execFileSync('git', ['-C', orbit, 'init', '-q', '-b', 'main']);
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-orbit', '-c', orbit);
  // A Space with the repository attached (docs/spec/17-spaces.md): its sessions are in it.
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: 'Orbit', projects: [orbit] } })).status, 201);
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const { page, errors } = await open(ctx);
    await putAway(page);
    const rows = page.locator('.page .rows .row');
    await rows.filter({ hasText: 'zz-orbit' }).first().waitFor();
    await rows.filter({ hasText: 'zz-idle' }).first().waitFor();
    // The keyboard reaches the menu from the title, and Enter picks.
    const title = page.locator('.title-pick');
    await title.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Show sessions from' });
    await menu.waitFor();
    assert.equal(await menu.getByRole('menuitemradio').first().innerText(), 'All sessions');
    assert.equal(await menu.getByRole('menuitemradio', { name: 'All sessions' }).getAttribute('aria-checked'), 'true');
    assert.equal(await menu.getByRole('menuitemradio', { name: 'orbit-api', exact: true }).count(), 0, 'a repository is no Space');
    // It opens on the current choice; the arrows walk down to the Space (its project beside it).
    await page.waitForFunction(() => document.activeElement?.textContent === 'All sessions');
    for (let i = 0; i < 10 && !(await page.evaluate(() => document.activeElement?.textContent ?? '')).startsWith('Orbit'); i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await menu.waitFor({ state: 'detached' });
    await rows.filter({ hasText: 'zz-idle' }).first().waitFor({ state: 'detached' });
    await rows.filter({ hasText: 'zz-orbit' }).first().waitFor();
    // The title is the Space now, said once.
    assert.equal((await page.locator('.page-head').innerText()).match(/Orbit/g)?.length, 1);
    assert.equal((await title.textContent())?.trim(), 'Orbit.');
    // New session starts in the Space's project.
    await page.locator('main.main').getByRole('button', { name: 'New session', exact: true }).click();
    const folder = page.locator('.ns-place-name');
    await folder.waitFor();
    assert.equal(await folder.innerText(), 'orbit-api');
    await page.keyboard.press('Escape');
    await folder.waitFor({ state: 'detached' });
    // Searching: the lists are the project's too.
    await page.keyboard.press('/');
    await page.getByLabel('Search sessions and conversations').waitFor();
    const found = page.locator('.search-lists .rows .row');
    await found.filter({ hasText: 'zz-orbit' }).first().waitFor();
    assert.equal(await found.filter({ hasText: 'zz-idle' }).count(), 0);
    await page.getByRole('button', { name: 'Cancel' }).click();
    // It stays chosen on this device, until All sessions.
    await page.reload({ waitUntil: 'networkidle' });
    await rows.filter({ hasText: 'zz-orbit' }).first().waitFor();
    assert.equal(await rows.filter({ hasText: 'zz-idle' }).count(), 0);
    await title.click();
    await menu.getByRole('menuitemradio', { name: 'All sessions' }).click();
    await rows.filter({ hasText: 'zz-idle' }).first().waitFor();
    assert.equal((await title.textContent())?.trim(), 'Inbox.');
    await rows.filter({ hasText: 'zz-orbit' }).first().waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    ah.tmux('kill-window', '-t', 'it:zz-orbit');
    await http(ah, 'POST', '/api/spaces/remove', { body: { name: 'Orbit' } });
  }
});

test("phone: More's Commands opens the palette as a sheet you walk with a finger", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx);
  // The commands are in More, now that Search has the round button (phone-tabs.test.ts).
  await page.locator('.tabbar').getByRole('button', { name: 'More' }).tap();
  await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: /^Commands/ }).tap();
  const sheet = page.locator('.palette-tree');
  const title = sheet.locator('.sheet-title');
  await title.filter({ hasText: 'Commands' }).waitFor();
  // No keyboard over the tree until you ask for one.
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'DIALOG');
  await sheet.getByRole('option', { name: /^Go to/ }).tap();
  await title.filter({ hasText: 'Go to' }).waitFor();
  await sheet.getByRole('button', { name: 'Back to Commands' }).tap();
  await title.filter({ hasText: 'Commands' }).waitFor();
  // A command runs once the sheet is down.
  await sheet.getByRole('option', { name: /^Go to/ }).tap();
  await sheet.getByRole('option', { name: /^Search/ }).tap();
  await sheet.waitFor({ state: 'detached' });
  // Search is the Inbox's field: asked for by name, it gets the keyboard (a phone's Search tab, titled so).
  await page.locator('h1.page-title', { hasText: 'Search' }).waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search sessions and conversations');
  await page.locator('.section-label', { hasText: 'Sessions' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a prompt on an agent screen is answered from the inbox, without hooks', { skip, timeout: 90_000 }, async () => {
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-agent', 'claude');
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx);
  const card = page.locator('.card-needs', { hasText: 'zz-agent' });
  await card.waitFor({ timeout: 30_000 });
  // Once: a second tap would hide an answer that got lost. And not `tap()`: when that has to try again it scrolls the page and
  // presses at once, on what has just moved, which gives no answer (web/still.ts).
  const yes = card.locator('.ask-option', { hasText: 'Yes' });
  await stood(yes);
  const r = (await yes.boundingBox())!;
  await page.touchscreen.tap(r.x + r.width / 2, r.y + r.height / 2);
  const deadline = Date.now() + 20_000;
  while (!/answered/.test(ah.tmux('capture-pane', '-p', '-t', 'it:zz-agent'))) {
    assert.ok(Date.now() < deadline, 'the agent never got the answer');
    await new Promise((r) => setTimeout(r, 250));
  }
  await card.waitFor({ state: 'detached', timeout: 20_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

const focused = (page: Page) => page.evaluate(() => {
  const a = document.activeElement as HTMLElement | null;
  return a ? `${a.tagName.toLowerCase()}.${a.className}` : 'none';
});

test('desktop: the keyboard lands where you are, and comes back after the palette', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'zz-idle' }).first().click();
  await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
  await page.keyboard.press('Control+Shift+P');
  await page.locator('.palette-tree input').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'), null, { timeout: 2000 });
  // Arrows from a page with nothing focused enter its list.
  await page.keyboard.press('Control+Shift+1');
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  await page.waitForTimeout(400);
  await page.keyboard.press('ArrowDown');
  assert.match(await focused(page), /(a|button)\.row|(a|button)\.card-title/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: New session works from the keyboard alone', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.keyboard.press('Control+Shift+Enter');
  // A fresh device starts on an agent (ah is for agents), with the keyboard on its tile.
  await page.waitForFunction(() => document.activeElement?.classList.contains('ns-tile') && document.activeElement.classList.contains('on'));
  const before = await page.evaluate(() => document.activeElement?.textContent);
  await page.keyboard.press('ArrowRight');
  const after = await page.evaluate(() => ({ text: document.activeElement?.textContent, on: document.activeElement?.classList.contains('on') }));
  assert.notEqual(after.text, before, 'the arrows move across the agents');
  assert.ok(after.on, 'and choose as they go');
  // Like any radio group, Home and End reach the ends, and ← from the first wraps to the last (Shell).
  const tiles = await page.locator('.ns-tile').allTextContents();
  await page.keyboard.press('Home');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), tiles[0]);
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Shell');
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: New session shows every agent as a tile, Shell last, and Send says which it starts', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.keyboard.press('Control+Shift+Enter');
  await page.locator('.ns-tile').first().waitFor();
  const names = await page.locator('.ns-tile').allTextContents();
  assert.ok(names.length > 3, 'all of them, not three and a menu');
  assert.equal(names.at(-1), 'Shell');
  const pick = page.locator('.ns-tile').nth(1);
  const name = ((await pick.textContent()) ?? '').trim();
  await pick.click();
  assert.equal(await pick.getAttribute('aria-checked'), 'true');
  assert.ok(((await page.locator('.ns-dock button[type="submit"]').getAttribute('aria-label')) ?? '').includes(`Start ${name}`));
  await page.locator('.ns-tile', { hasText: 'Shell' }).click();
  assert.equal(await page.locator('.ns-dock button[type="submit"]').getAttribute('aria-label'), 'Start Shell');
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a key typed right after Ctrl+Shift+arrow goes to the pane moved to', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'zz-idle' }).first().click();
  await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
  await page.keyboard.press('Control+Shift+\\');
  await page.locator('.pane-picker-filter').waitFor();
  await page.keyboard.type('zz-busy');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.pane .xterm').length === 2);
  await page.waitForTimeout(600);
  // Where each key lands, in the keystroke itself: a terminal sends it on at once.
  await page.evaluate(() => {
    (window as any).landed = [];
    document.addEventListener('keydown', (e) => e.key.length === 1 && !e.ctrlKey && (window as any).landed.push(document.activeElement?.closest('.pane')?.getAttribute('data-pane')), true);
  });
  for (const dir of ['ArrowLeft', 'ArrowRight', 'ArrowLeft']) {
    await page.keyboard.press(`Control+Shift+${dir}`);
    await page.keyboard.type('x');
    await page.waitForTimeout(300);
  }
  assert.deepEqual(await page.evaluate(() => (window as any).landed), ['first', 'second', 'first']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: ↓ then a choice key answers a prompt from the inbox, and focus stays put', { skip, timeout: 90_000 }, async () => {
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-agent-keys', 'claude');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  // One that comes while the Inbox is open takes no press for its first 0.4 s.
  const card = page.locator('.need-open:not([inert]) .card-needs', { hasText: 'zz-agent-keys' });
  await card.waitFor({ timeout: 30_000 });
  await card.locator('.card-title').focus();
  // Nor a key: this one was here when the Inbox opened, and hasn't been for 0.4 s.
  await stood(card.locator('.ask-option').first());
  // The keys drawn on the choices work from the card's title, where ↓ lands.
  await page.keyboard.press('1');
  assert.match(await focused(page), /button\.ask-option/, 'the answer keeps focus, not the page');
  const deadline = Date.now() + 20_000;
  while (!/answered/.test(ah.tmux('capture-pane', '-p', '-t', 'it:zz-agent-keys'))) {
    assert.ok(Date.now() < deadline, 'the agent never got the answer');
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: every setting of New session is in sight with its value, one press from its choices, and a changed one is told apart', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.keyboard.press('Control+Shift+Enter');
  const box = page.locator('.ns-prompt');
  const set = (name: string) => page.locator('.ns-set', { hasText: name });
  await set('Permissions').waitFor();
  assert.equal(await box.getByRole('button', { name: 'Session settings' }).count(), 0, 'nothing is behind a button in the box');
  assert.equal(await page.locator('.ns-set.own').count(), 0, 'nothing changed yet');
  assert.ok((await box.boundingBox())!.height <= 48, 'the box is one line');
  assert.match((await set('Permissions').textContent()) ?? '', /^Permissions \S+/, 'its value is beside it');
  // Choosing closes the choices, and the setting says what you chose.
  await set('Permissions').click();
  const modes = page.getByRole('dialog', { name: 'Permissions', exact: true });
  await modes.getByRole('button', { name: /^Plan/ }).click();
  await modes.waitFor({ state: 'detached' });
  assert.deepEqual(await page.locator('.ns-set.own').allTextContents(), ['Permissions Plan']);
  // The rare ones share a page; what you typed there is said too.
  await set('Name').click();
  const more = page.getByRole('dialog', { name: 'More settings', exact: true });
  await more.getByLabel('Name').fill('tidy');
  await more.getByLabel('Additional arguments').waitFor();
  await page.keyboard.press('Escape');
  await more.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.ns-screen').count(), 1, 'New session stays open under it');
  assert.deepEqual(await page.locator('.ns-set.own').allTextContents(), ['Permissions Plan', 'More tidy']);
  // One with two answers changes where it stands.
  await set('Conversation').click();
  await set('The last one here').click();
  await set('Conversation New').waitFor();
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: New session\'s place menu chooses a folder by browsing the host', { skip, timeout: 60_000 }, async () => {
  execFileSync('mkdir', ['-p', join(ah.dir, 'files', 'zz-browse')]);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.keyboard.press('Control+Shift+Enter');
  // Start from a folder the host lets it browse (files.roots).
  await page.locator('.ns-place').click();
  const typed = page.getByLabel('Folder', { exact: true });
  await typed.fill(join(ah.dir, 'files'));
  await typed.press('Enter');
  await page.locator('.ns-place').click();
  await page.getByRole('button', { name: 'Choose a folder…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Choose a folder' });
  await sheet.getByRole('button', { name: 'Use files', exact: true }).waitFor();
  const first = sheet.locator('.folder-browser .picker-name').filter({ hasNotText: 'Up to' }).first();
  await first.waitFor();
  const name = ((await first.textContent()) ?? '').trim();
  await first.click();
  await sheet.locator('[aria-current]', { hasText: name }).waitFor();
  await sheet.getByRole('button', { name: `Use ${name}`, exact: true }).click();
  await page.locator('.ns-place-name', { hasText: name }).waitFor();
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: New session right after opening a session keeps the keyboard', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'zz-idle' }).first().click();
  await page.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
  // While the session is still claiming the keyboard (its first moments), New session
  // must keep it: keys typed there would otherwise go into the hidden terminal.
  await page.keyboard.press('Control+Shift+Enter');
  await page.waitForTimeout(500);
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.new-session [role="radiogroup"]')), 'on the agent chosen');
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the arrows step through a segmented control and pick, as on a Mac', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx, '#settings/appearance');
  const group = page.getByRole('radiogroup', { name: 'Order sessions' });
  await group.getByRole('radio').first().focus();
  const picked = (want: string) => until(async () => (await group.evaluate((g) => g.querySelector('[aria-checked="true"]')?.textContent?.trim())) === want && want, 3000, `${want} picked`);
  const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim());
  await page.keyboard.press('ArrowRight');
  await picked('Latest message');
  assert.equal(await focused(), 'Latest message');
  await page.keyboard.press('End');
  assert.equal(await focused(), 'As arranged');
  await picked('As arranged');
  await page.keyboard.press('Home');
  await picked('Your latest message');
  // A single row: ↓ steps forward, as a radio group's arrows do.
  await page.keyboard.press('ArrowDown');
  await picked('Latest message');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a swipe back lands on the inbox once, even when the browser is slow to go back', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx);
  await page.locator('.rows .row', { hasText: 'zz-idle' }).first().tap();
  await page.locator('main.main .session-head').first().waitFor();
  await page.waitForTimeout(600);
  // iOS answers history.back() late. Every frame from here on is recorded: once the
  // session has gone, it must not come back, and no second transition may play.
  await page.evaluate(() => {
    const back = history.back.bind(history);
    history.back = () => void setTimeout(back, 400);
    const w = window as unknown as { frames_: string[] };
    w.frames_ = [];
    const vt = document.startViewTransition?.bind(document);
    if (vt) document.startViewTransition = ((cb: () => void) => (w.frames_.push('transition'), vt(cb))) as typeof document.startViewTransition;
    const frame = () => {
      const main = document.querySelector<HTMLElement>('main.main');
      const s = !main?.querySelector('.session-head') ? 'page' : main.style.transform ? 'leaving' : 'session';
      if (w.frames_.at(-1) !== s) w.frames_.push(s);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const cdp = await ctx.newCDPSession(page);
  const at = (x: number) => [{ x, y: 400, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(6) });
  for (let x = 20; x <= 260; x += 20) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(x) });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => location.hash === '');
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => (window as unknown as { frames_: string[] }).frames_), ['session', 'leaving', 'page']);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: a touch from the screen's edge is the browser's own swipe where ah has no Back; where it has, ah keeps it off and still taps and scrolls", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx);
  // What a later listener sees: iOS starts its Back/Forward swipe only from a touchstart left alone.
  await page.evaluate(() => {
    const w = window as unknown as { kept_: boolean[] };
    w.kept_ = [];
    addEventListener('touchstart', (e) => w.kept_.push(e.defaultPrevented));
  });
  const kept = () => page.evaluate(() => (window as unknown as { kept_: boolean[] }).kept_.splice(0));
  const cdp = await ctx.newCDPSession(page);
  const touch = async (points: { x: number; y: number }[]) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...points[0], id: 1 }] });
    for (const p of points.slice(1)) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...p, id: 1 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };

  // The Inbox has no Back: a touch at its very edge is the browser's (its swipe), and a tap there
  // opens the row under it as anywhere else on it would.
  const row = (await page.locator('.rows .row', { hasText: 'zz-idle' }).first().boundingBox())!;
  await touch([{ x: 8, y: row.y + row.height / 2 }]);
  await page.locator('main.main .session-head').first().waitFor();
  assert.deepEqual(await kept(), [false]);
  // A touch during the page's fade lands on <html>, not on what's drawn.
  await page.waitForFunction(() => !document.getAnimations().some((a) => String((a.effect as KeyframeEffect | null)?.pseudoElement).startsWith('::view-transition')));

  // The middle of the screen is the browser's, as before.
  await touch([{ x: 200, y: 600 }]);
  assert.deepEqual(await kept(), [false]);

  // The session has a Back: the edge is ah's swipe, and a drag up from it scrolls what it's on.
  await page.evaluate(() => {
    const box = document.createElement('div');
    box.id = 'edge-scroll';
    box.style.cssText = 'position:fixed;inset:120px 0 auto 0;height:300px;overflow-y:auto;z-index:9999;background:#000';
    box.innerHTML = '<div style="height:3000px"></div>';
    document.querySelector('main.main')!.append(box);
  });
  await touch([350, 320, 290, 260, 230, 200].map((y) => ({ x: 6, y })));
  assert.deepEqual(await kept(), [true]);
  assert.ok((await page.evaluate(() => document.getElementById('edge-scroll')!.scrollTop)) >= 140);
  // And a tap there still clicks what it's on.
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.id = 'edge-tap';
    b.style.cssText = 'position:fixed;left:0;top:500px;width:60px;height:60px;z-index:9999';
    b.onclick = () => (b.dataset.hit = '1');
    document.querySelector('main.main')!.append(b);
  });
  await touch([{ x: 6, y: 530 }]);
  assert.deepEqual(await kept(), [true]);
  assert.equal(await page.evaluate(() => document.getElementById('edge-tap')!.dataset.hit), '1');
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** Every visible control smaller than 32px either way. The message rail's ticks are one
 *  control together (a scrubber, like an iPhone's section index), so they don't count. */
/** Controls smaller than `least` px either way, on the page now. */
const SMALL = (least: number) => {
  const sel = 'button, a[href], [role=button], [role=tab], [role=menuitem], [role=option], [role=radio], [role=switch], input:not([type=hidden]), select, textarea, summary';
  return [...document.querySelectorAll<HTMLElement>(sel)]
    .filter((el) => !el.closest('.xterm, [inert], [aria-hidden=true], .gui-rail'))
    .filter((el) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      // Clipped to nothing (visually hidden, for a screen reader only: React Aria's Dismiss in its
      // clipped box) is no pointer's target.
      let clipped = false;
      for (let n: HTMLElement | null = el, up = 0; n && up < 3 && !clipped; n = n.parentElement, up++) clipped = getComputedStyle(n).clipPath === 'inset(50%)';
      const shown = r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && st.visibility !== 'hidden' && st.opacity !== '0' && st.pointerEvents !== 'none' && !clipped;
      return shown && (r.width < least - 0.5 || r.height < least - 0.5);
    })
    .map((el) => `${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)} ${el.className} "${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30)}"`);
};

test('phone and iPad: a scroll never waits on a swipe; a blocking touchmove listener is there only while a touch from the edge is down', { skip, timeout: 60_000 }, async () => {
  for (const device of ['iPhone 15 Pro', 'iPad Pro 11']) {
    const ctx = await browser.newContext({ ...devices[device] });
    const { page, errors } = await open(ctx);
    if (device === 'iPhone 15 Pro') {
      // A session open on a phone: swipe back listens on the page.
      await page.locator('.rows .row', { hasText: 'zz-idle' }).first().tap();
      await page.locator('main.main .session-head').first().waitFor();
      // Past the opening transition, as the swipe back test waits.
      await page.waitForTimeout(600);
    } else await page.getByRole('button', { name: 'Show sidebar' }).waitFor();
    const cdp = await ctx.newCDPSession(page);
    // Every touchmove listener that can cancel a move (passive: false), on the window and the page's main.
    const blocking = async () => {
      let n = 0;
      for (const expression of ['window', "document.querySelector('main.main')"]) {
        const { result } = (await cdp.send('Runtime.evaluate', { expression })) as { result: { objectId?: string } };
        if (!result.objectId) continue;
        const { listeners } = (await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId })) as { listeners: { type: string; passive: boolean }[] };
        n += listeners.filter((l) => l.type === 'touchmove' && !l.passive).length;
      }
      return n;
    };
    assert.equal(await blocking(), 0, `${device}: nothing blocks a scroll`);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y: 400, id: 1 }] });
    assert.equal(await blocking(), 0, `${device}: nor a touch away from the edge`);
    // Cancelled, not lifted: a tap would focus the terminal under it.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 6, y: 400, id: 1 }] });
    assert.ok((await blocking()) > 0, `${device}: a touch from the edge may become a swipe`);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.equal(await blocking(), 0, `${device}: and lets go when it lifts`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('iPad in portrait: the sidebar slides over the page, by its button, a swipe from the edge, and goes away when you pick', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPad Pro 11'] });
  const { page, errors } = await open(ctx);
  const over = page.locator('.side-over');
  // Portrait leaves the page its width: no sidebar beside it, only its button.
  await page.getByRole('button', { name: 'Show sidebar' }).waitFor();
  assert.equal(await page.locator('.sidebar').count(), 0);
  await page.getByRole('button', { name: 'Show sidebar' }).click();
  await over.waitFor();
  // Picking a session puts it away and opens the session.
  await over.locator('.side-session', { hasText: 'zz-idle' }).first().click();
  await over.waitFor({ state: 'detached' });
  await page.locator('.term .xterm').first().waitFor();
  // A drag in from the left edge brings it back, a drag to the left puts it away.
  const cdp = await ctx.newCDPSession(page);
  const drag = async (from: number, to: number) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y: 500, id: 1 }] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + ((to - from) * i) / 8, y: 500, id: 1 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await drag(6, 220);
  await over.waitFor();
  // Open, a drag across it is the swipe's alone: its blocking touchmove listener stays on (WebKit
  // treats one added once a touch has started as passive, and the list would scroll as well).
  const blocking = async () => {
    const { result } = (await cdp.send('Runtime.evaluate', { expression: 'window' })) as { result: { objectId: string } };
    const { listeners } = (await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId })) as { listeners: { type: string; passive: boolean }[] };
    return listeners.filter((l) => l.type === 'touchmove' && !l.passive).length;
  };
  // Once it has settled open.
  for (let i = 0; i < 20 && !(await blocking()); i++) await page.waitForTimeout(100);
  assert.ok((await blocking()) > 0, 'open: a drag across it is the swipe\'s');
  await drag(220, 20);
  await over.waitFor({ state: 'detached' });
  assert.equal(await blocking(), 0, 'closed: scrolling never waits on it');
  // Escape, and the dimmed page, close it too.
  await page.getByRole('button', { name: 'Show sidebar' }).click();
  await over.waitFor();
  await page.keyboard.press('Escape');
  await over.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
  // Landscape keeps it beside the page.
  const wide = await browser.newContext({ ...devices['iPad Pro 11 landscape'] });
  const { page: lp } = await open(wide);
  await lp.locator('.sidebar').first().waitFor();
  assert.equal(await lp.locator('.side-over').count(), 0);
  await wide.close();
});

test('iPad in portrait: the sidebar follows the finger, and the release settles it by how far and how fast', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPad Pro 11'] });
  const { page, errors } = await open(ctx);
  await page.getByRole('button', { name: 'Show sidebar' }).waitFor();
  const over = page.locator('.side-over');
  const cdp = await ctx.newCDPSession(page);
  const touch = (type: string, x?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: 500, id: 1 }] });
  // Slowly to x, held there (no flick), and left down.
  const to = async (from: number, x: number) => {
    await touch('touchStart', from);
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', from + ((x - from) * i) / 10);
      await page.waitForTimeout(30);
    }
    await page.waitForTimeout(150);
  };
  const shift = () => over.evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).m41);
  // Let go: until it has come to rest, however long this machine takes to draw it.
  const rest = () => over.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)).then(() => undefined));
  // In from the edge: its right edge stays under the finger, over a page dimmed as far.
  await to(4, 90);
  const w = await over.evaluate((e) => (e as HTMLElement).offsetWidth);
  assert.ok(Math.abs((await shift()) - (90 - w)) < 2, 'the sidebar edge is under the finger');
  const dim = Number(await page.locator('.side-scrim').evaluate((e) => getComputedStyle(e).opacity));
  assert.ok(Math.abs(dim - 90 / w) < 0.05);
  // Let go a third of the way out, held still: it goes back.
  await touch('touchEnd');
  await over.waitFor({ state: 'detached' });
  // Most of the way out: it opens, and stays put.
  await to(4, w - 40);
  await touch('touchEnd');
  await rest();
  assert.equal(await over.count(), 1);
  assert.equal(await shift(), 0);
  // Pushed back a little and let go: still open. A flick: gone.
  await to(200, 150);
  assert.ok((await shift()) < -40);
  await touch('touchEnd');
  await rest();
  assert.equal(await shift(), 0);
  // The flick's own times, 16 ms apart, however long this machine takes to send them.
  const began = Date.now() / 1000;
  for (const [i, x] of [200, 190, 170, 140, undefined].entries()) {
    const type = i === 0 ? 'touchStart' : x === undefined ? 'touchEnd' : 'touchMove';
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: 500, id: 1 }], timestamp: began + i * 0.016 });
  }
  await over.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('iPad with a hardware keyboard: the first key only it can send brings key hints back and puts the on-screen keys away', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPad Pro 11 landscape'] });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'zz-idle' }).first().click();
  await page.locator('.term .xterm').first().waitFor();
  // Touch alone: the terminal has its key bar, and menus name no keys.
  await page.locator('.keybar').waitFor();
  await page.getByRole('button', { name: 'More' }).first().click();
  assert.equal(await page.locator('.menu .keycaps:visible').count(), 0);
  // Escape: there is no Escape on iPadOS's on-screen keyboard.
  await page.keyboard.press('Escape');
  await page.locator('.keybar').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'More' }).first().click();
  assert.ok((await page.locator('.menu .keycaps:visible').count()) > 0, 'menus show their keys');
  // Remembered on this device.
  await page.reload();
  await page.locator('.term .xterm').first().waitFor();
  assert.equal(await page.locator('.keybar').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a session row's menu copies the session's link, to paste into another session", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const { page, errors } = await open(ctx);
  const row = page.locator('.side-row', { hasText: 'zz-idle' }).first();
  await row.waitFor();
  const key = await page.evaluate(async () => ((await (await fetch('/api/state')).json()) as { windows: { title: string; uid: string }[] }).windows.find((w) => w.title.includes('zz-idle'))!.uid);
  await row.click({ button: 'right' });
  await page.locator('.row-menu').getByRole('menuitem', { name: 'Copy link' }).click();
  await page.locator('.toast', { hasText: 'Copied the link' }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `http://localhost:${ah.port}/#${key}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('iPad: a finger held on a session row, or a secondary click, opens its menu, and menus stay on screen', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPad Pro 11 landscape'] });
  const { page, errors } = await open(ctx);
  const row = page.locator('.side-row', { hasText: 'zz-idle' }).first();
  await row.waitFor();
  // The sidebar's sessions run on below the screen: a finger holds one it can see.
  await row.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => location.hash);
  // A press beside the Inbox's rows, however many there are: one on a row opens its session.
  const beside = async () => {
    const on = await page.evaluate(() => !!document.elementFromPoint(1175, 400)?.closest('.row, button, a'));
    assert.equal(on, false, 'nothing to press there');
    await page.mouse.click(1175, 400);
  };
  // Held still: the menu, and the lift opens nothing.
  const b = (await row.boundingBox())!;
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 80, y: b.y + b.height / 2, id: 1 }] });
  await page.waitForTimeout(700);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.locator('.row-menu').waitFor();
  assert.equal(await page.evaluate(() => location.hash), before, 'the hold opened no session');
  await page.keyboard.press('Escape');
  await beside();
  // A secondary click (two fingers on a trackpad).
  await row.click({ button: 'right' });
  await page.locator('.row-menu').waitFor();
  const inView = async (sel: string) => {
    const r = (await page.locator(sel).first().boundingBox())!;
    return r.y >= 0 && r.y + r.height <= 834 + 1;
  };
  assert.ok(await inView('.row-menu'), 'the row menu is on screen');
  await beside();
  // A plain tap still opens the session; its menu, long on an iPad, fits under its button.
  await row.tap();
  await page.locator('.term .xterm').first().waitFor();
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.waitForTimeout(300);
  assert.ok(await inView('.menu'), 'the session menu is on screen');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('iPad home-screen app in a window: a strip at the top for the window buttons, none in full screen', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPad Pro 11'], viewport: { width: 900, height: 700 }, screen: { width: 834, height: 1194 } });
  // A home-screen app: Playwright can't install one, so it answers as one.
  await ctx.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q: string) => (q === '(display-mode: standalone)' ? ({ ...real(q), matches: true, media: q } as MediaQueryList) : real(q));
  });
  const { page, errors } = await open(ctx);
  const button = page.getByRole('button', { name: 'Show sidebar' });
  await button.waitFor();
  const root = page.locator('html');
  assert.equal(await root.getAttribute('data-window-controls'), '');
  // The buttons reach ~30px down the corner: the sidebar button sits below them.
  assert.ok((await button.boundingBox())!.y >= 32);
  // Full screen: the corner is ah's again.
  await page.setViewportSize({ width: 1194, height: 834 });
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-window-controls'));
  assert.ok((await page.locator('.sidebar').first().boundingBox())!.y < 32);
  // Settings → Appearance can always leave it.
  await page.evaluate(() => (location.hash = 'settings/appearance'));
  await page.getByRole('radio', { name: 'Always' }).click();
  assert.equal(await root.getAttribute('data-window-controls'), '');
  await page.getByRole('radio', { name: 'In a window' }).click();
  assert.equal(await root.getAttribute('data-window-controls'), null);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("iPad: a finger's tap leaves no hover behind, and the trackpad's pointer still gets it", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPad Pro 11 landscape'] });
  const { page, errors } = await open(ctx);
  const root = page.locator('html');
  const row = page.locator('.side-row', { hasText: 'zz-idle' }).first();
  await row.waitFor();
  // A row's Terminate shows under the pointer. A finger's tap set :hover and kept it,
  // so the row you had just opened showed it, a tap away from ending the session.
  const kill = () => row.locator('.row-kill').evaluate((e) => getComputedStyle(e).display);
  await row.locator('.side-session').tap();
  await page.locator('.term .xterm').first().waitFor();
  // Safari doesn't focus a button on a tap (Chromium does, which shows the row's actions too).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  assert.equal(await root.getAttribute('data-touch'), '');
  assert.equal(await row.evaluate((e) => e.matches(':hover')), true, 'the browser still counts the tap as a hover');
  assert.equal(await kill(), 'none');
  // The trackpad's pointer: hover shows it again.
  await row.hover();
  assert.equal(await root.getAttribute('data-touch'), null);
  assert.notEqual(await kill(), 'none');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a finger held on a session row lifts it into its menu, and the lift opens nothing', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx, '#sessions');
  const row = page.locator('.rows .row', { hasText: 'zz-idle' }).first();
  await row.waitFor();
  const cdp = await ctx.newCDPSession(page);
  const hold = async () => {
    const b = (await row.boundingBox())!;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 100, y: b.y + b.height / 2, id: 1 }] });
    await page.waitForTimeout(650);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const menu = page.locator('.press-menu');
  await hold();
  await menu.waitFor();
  assert.equal(new URL(page.url()).hash, '#sessions', 'the lift opened nothing');
  for (const label of ['Open', 'Rename session', 'Pin', 'Terminate session']) await menu.getByRole('menuitem', { name: label }).waitFor();
  // A tap on the page puts it back; Escape too.
  // (Wherever the row put them, with a finger's room all round: its card is as wide as the list, and with a row low
  // down it and the menu reach from the top to the bottom, so what's left is beside the menu. A tap a few pixels
  // from the card is the card's: the browser gives it to the nearest thing there is to press, which opens the session.)
  await menu.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
  const bare = await page.evaluate(() => {
    const free = (x: number, y: number) => [[0, 0], [-24, 0], [24, 0], [0, -24], [0, 24]].every(([dx, dy]) => document.elementFromPoint(x + dx!, y + dy!)?.matches('.press-menu'));
    for (const x of [200, innerWidth - 40]) for (let y = 32; y < innerHeight - 24; y += 8) if (free(x, y)) return [x, y] as const;
    return null;
  });
  assert.ok(bare !== null, 'some of the page is left to tap');
  await page.touchscreen.tap(...bare);
  await menu.waitFor({ state: 'detached' });
  await hold();
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  // Open opens the session.
  await hold();
  await menu.getByRole('menuitem', { name: 'Open' }).tap();
  await page.locator('.term .xterm').first().waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a session row swipes left to Pin and Terminate, and a full swipe asks to terminate', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx, '#sessions');
  const row = page.locator('.rows .row', { hasText: 'zz-idle' }).first();
  await row.waitFor();
  const cdp = await ctx.newCDPSession(page);
  const swipe = async (dist: number) => {
    const b = (await row.boundingBox())!;
    const y = b.y + b.height / 2;
    const x0 = b.x + b.width - 30;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y, id: 1 }] });
    // Past the 10 px that make it a drag with the first move: a finger that takes half a second over them is
    // held, which opens the row's menu, and a busy machine took that long.
    for (let i = 1; i <= 12; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 - Math.max(12, (dist * i) / 12), y, id: 1 }] });
      await page.waitForTimeout(20);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(400);
  };
  const swiped = page.locator('.swipe.open');
  // Past half the actions: it stays open on Pin and Terminate, and opened nothing.
  await swipe(140);
  await swiped.waitFor();
  assert.equal(new URL(page.url()).hash, '#sessions');
  await swiped.getByRole('button', { name: 'Pin' }).waitFor();
  await swiped.getByRole('button', { name: 'Terminate' }).waitFor();
  // A tap on the open row only closes it.
  await row.tap();
  await swiped.waitFor({ state: 'detached' });
  assert.equal(new URL(page.url()).hash, '#sessions');
  // A full swipe asks to terminate; Cancel leaves the session.
  await swipe(300);
  const dialog = page.getByRole('dialog').filter({ hasText: 'Terminate' });
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await row.waitFor();
  // A short drag goes back, and a tap still opens the session.
  await swipe(30);
  assert.equal(await swiped.count(), 0);
  await row.tap();
  await page.locator('.term .xterm').first().waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("phone: Settings is iOS Settings' list, a section is a page with Back, and on/off settings are switches", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx, '#settings');
  const sheet = page.locator('dialog.settings-sheet');
  await sheet.locator('.ios-group-name', { hasText: 'This device' }).waitFor();
  await sheet.locator('.ios-group-name', { hasText: 'This host' }).waitFor();
  assert.equal(await sheet.locator('.settings-nav').count(), 0, 'no row of section tabs');
  await sheet.locator('.ios-row', { hasText: 'Notifications' }).click();
  await page.waitForFunction(() => location.hash === '#settings/notifications');
  assert.equal(await sheet.locator('.sheet-title').innerText(), 'Notifications');
  // On/off settings are switches: the switch at the row's end.
  const sw = sheet.locator('input[type="checkbox"][switch]').first();
  await sw.waitFor();
  const label = sw.locator('xpath=..');
  const [l, b] = [(await label.boundingBox())!, (await sw.boundingBox())!];
  assert.ok(l.x + l.width - (b.x + b.width) < 2, 'the switch ends the row');
  // Back goes to the list.
  await sheet.getByRole('button', { name: 'Back to Settings' }).click();
  await page.waitForFunction(() => location.hash === '#settings');
  await sheet.locator('.ios-list').first().waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
  // A desktop's #settings is the first section beside the section list.
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page: dp } = await open(desk, '#settings');
  await dp.locator('.settings-nav .nav-item.on', { hasText: 'Appearance' }).waitFor();
  assert.equal(await dp.locator('.ios-list').count(), 0);
  await desk.close();
});

test('phone: a held row and a full swipe tick a haptic (vibrate, or iOS Safari\'s switch)', { skip, timeout: 60_000 }, async () => {
  for (const ios of [false, true]) {
    const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
    await ctx.addInitScript((ios: boolean) => {
      const w = window as unknown as { ticks: number };
      w.ticks = 0;
      // iOS Safari has no vibrate(): ah flips a hidden switch instead.
      if (ios) Object.defineProperty(Navigator.prototype, 'vibrate', { value: undefined, configurable: true });
      else Object.defineProperty(Navigator.prototype, 'vibrate', { value: () => (w.ticks++, true), configurable: true });
    }, ios);
    const { page, errors } = await open(ctx, '#sessions');
    const row = page.locator('.rows .row', { hasText: 'zz-idle' }).first();
    await row.waitFor();
    const ticks = () => page.evaluate(() => (window as unknown as { ticks: number }).ticks);
    const flips = () => page.evaluate(() => [...document.querySelectorAll('body > label[aria-hidden] input[switch]')].length);
    if (ios) await page.evaluate(() => document.addEventListener('click', (e) => (e.target as Element).closest('body > label[aria-hidden]') && ((window as unknown as { ticks: number }).ticks += 1000), true));
    const cdp = await ctx.newCDPSession(page);
    const b = (await row.boundingBox())!;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 100, y: b.y + b.height / 2, id: 1 }] });
    await page.waitForTimeout(650);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.locator('.press-menu').waitFor();
    if (ios) assert.equal(await flips(), 1, 'the hidden switch is there');
    // The tick reached nobody: the menu is still open.
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.press-menu').count(), 1);
    assert.ok((await ticks()) >= (ios ? 1000 : 1), 'a tick for the menu');
    await page.keyboard.press('Escape');
    await page.locator('.press-menu').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('no control is smaller than 28px under a pointer, or 32px under a finger', { skip, timeout: 90_000 }, async () => {
  for (const opts of [{ viewport: { width: 1440, height: 900 } }, { ...devices['iPhone 15 Pro'] }, { ...devices['iPad Pro 11'] }]) {
    const ctx = await browser.newContext(opts);
    const { page, errors } = await open(ctx);
    const found: string[] = [];
    const least = 'hasTouch' in opts && opts.hasTouch ? 32 : 28;
    const look = async (where: string) => {
      // At rest: a menu grows to its size as it opens.
      await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.timeline === document.timeline && a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished)));
      found.push(...(await page.evaluate(SMALL, least)).map((s) => `${where}: ${s}`));
    };
    await page.locator('.rows .row:visible, .side-session:visible').first().waitFor();
    await look('inbox');
    if (!('isMobile' in opts)) {
      await putAway(page);
      await page.locator('.rows .row', { hasText: 'zz-idle' }).first().waitFor();
      await look('inbox, all its lists');
    }
    await page.locator('.rows .row', { hasText: 'zz-idle' }).first().click();
    await page.locator('main.main .session-head').first().waitFor();
    await look('session');
    await page.getByRole('button', { name: /menu|more/i }).last().click();
    await page.locator('.menu, [role="menu"]').last().getByText('Rename').waitFor();
    await look('session menu');
    await page.keyboard.press('Escape');
    await page.goto(`${url}#review`);
    await page.locator('h1.page-title', { hasText: 'Review' }).waitFor();
    await look('review');
    assert.deepEqual(found, [], `${opts.viewport?.width}px wide`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('phone: a finger slides along a segmented control to pick, and a tap still taps', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx, '#settings/appearance');
  await page.getByRole('button', { name: /^Theme: / }).tap();
  const strip = page.getByRole('group', { name: 'Agent House' });
  await strip.waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.vt);
  await page.waitForTimeout(300);
  const at = async (name: string) => {
    const b = (await strip.getByRole('radio', { name }).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const cdp = await ctx.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: { x: number; y: number }) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
  const from = await at('Light');
  const to = await at('Dark');
  await touch('touchStart', from);
  for (let i = 1; i <= 8; i++) await touch('touchMove', { x: from.x + ((to.x - from.x) * i) / 8, y: from.y });
  // Mid-slide the thumb is under the finger; nothing is picked until it lifts.
  assert.equal(await strip.locator('[data-held]').textContent(), 'Dark');
  await touch('touchEnd');
  await strip.getByRole('radio', { name: 'Dark', checked: true }).waitFor();
  await page.waitForTimeout(150);
  await strip.getByRole('radio', { name: 'Light' }).tap();
  await strip.getByRole('radio', { name: 'Light', checked: true }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a session has no tab strip; Files and the other panels open from ··· as a sheet that closes back to the conversation', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15 Pro'] });
  const { page, errors } = await open(ctx);
  await page.locator('.rows .row', { hasText: 'zz-idle' }).first().tap();
  await page.locator('.session-head').waitFor();
  assert.equal(await page.locator('.seg-tabs').count(), 0, 'no strip of panel tabs');
  await page.getByRole('button', { name: 'More', exact: true }).tap();
  await openLevel(page, 'Open panel');
  await page.getByRole('menuitem', { name: 'Files' }).tap();
  const sheet = page.getByRole('dialog', { name: 'Files' });
  await sheet.waitFor();
  assert.equal(await sheet.locator('.sheet-title').innerText(), 'Files');
  await sheet.getByRole('button', { name: 'Close', exact: true }).tap();
  await sheet.waitFor({ state: 'detached' });
  // The test host's folder listing refuses the checkout the session sits in: that 403 is the fixture's, not the sheet's.
  assert.deepEqual(errors.filter((e) => !/403/.test(e)), []);
  await ctx.close();
});

test('desktop: a waiting session opened by a key gives the keyboard to its question with nothing picked: Enter alone sends nothing; by a click, to the message box', { skip, timeout: 90_000 }, async () => {
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-agent-open', 'claude');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const { page, errors } = await open(ctx);
  await page.locator('.card-needs', { hasText: 'zz-agent-open' }).waitFor({ timeout: 30_000 });
  const row = page.locator('.side-session', { hasText: 'zz-agent-open' }).first();
  const panel = page.locator('.approval .ask-panel');
  const onAChoice = () => page.evaluate(() => !!document.activeElement?.closest('.ask-panel button, .ask-panel a, .ask-panel input'));
  const onThePanel = () => page.evaluate(() => !!document.activeElement?.classList.contains('ask-panel'));
  const screen = () => ah.tmux('capture-pane', '-p', '-t', 'it:zz-agent-open');
  // By a click (the first time, while the conversation view still loads, and again once it has) it's in the message
  // box: you may be about to write. By Enter and by Reply it's on the question itself, never on a choice nor the composer.
  const inTheBox = () => page.evaluate(() => !!document.activeElement?.matches('.composer textarea'));
  await row.click();
  await panel.locator('.ask-option').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1600);
  assert.ok(await inTheBox(), `opened with the keyboard on ${await focused(page)}`);
  await page.keyboard.press('Control+Shift+1');
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  await row.click();
  await panel.locator('.ask-option').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1600);
  assert.ok(await inTheBox(), `opened again with the keyboard on ${await focused(page)}`);
  await page.keyboard.press('Control+Shift+1');
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  await row.focus();
  await page.keyboard.press('Enter');
  await panel.locator('.ask-option').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1600);
  assert.ok(await onThePanel(), `opened by Enter with the keyboard on ${await focused(page)}`);
  assert.ok(!(await onAChoice()));
  await page.locator('.approval .ask-panel').evaluate((el) => (el as HTMLElement).blur());
  await page.keyboard.press('Control+Alt+r');
  await page.waitForTimeout(300);
  // The keyboard is on the question itself, which says what needs you; no choice is on it.
  assert.ok(await onThePanel(), `Reply put the keyboard on ${await focused(page)}`);
  assert.match(String(await panel.getAttribute('aria-label')), /zz-agent-open needs you/);
  for (const key of ['Enter', ' ']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(1500);
    assert.doesNotMatch(screen(), /answered/, `${JSON.stringify(key)} alone answered the prompt`);
  }
  // An arrow puts the cursor on the first choice; Enter then picks it.
  await page.keyboard.press('ArrowDown');
  assert.match(await focused(page), /button\.ask-option first/);
  await page.keyboard.press('Enter');
  const deadline = Date.now() + 20_000;
  while (!/answered/.test(screen())) {
    assert.ok(Date.now() < deadline, 'the agent never got the answer');
    await new Promise((r) => setTimeout(r, 250));
  }
  // The stand-in has no transcript: its conversation's prompts are a 404.
  assert.deepEqual(errors.filter((e) => !/404/.test(e)), []);
  await ctx.close();
});

test('desktop: a destructive confirm opens on Cancel: Enter keeps the session, Ctrl+Enter still terminates it', { skip, timeout: 60_000 }, async () => {
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-doomed');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  const row = page.locator('.side-session', { hasText: 'zz-doomed' }).first();
  await row.waitFor({ timeout: 20_000 });
  const terminate = page.getByRole('button', { name: 'Terminate zz-doomed' });
  const dialog = page.getByRole('dialog').filter({ hasText: 'Terminate' });
  // The button is there while the pointer is on the row; a session that comes or goes moves the
  // row from under it, so the pointer follows, as a person's does.
  const ask = async (between = async () => {}) => {
    await row.hover();
    await between();
    for (let i = 0; !(await terminate.click({ timeout: 1000 }).then(() => true, () => false)); i++) {
      assert.ok(i < 10, 'no Terminate on the row under the pointer');
      await row.hover();
    }
  };
  const alive = () => ah.tmux('list-windows', '-t', 'it', '-F', '#{window_name}').split('\n').includes('zz-doomed');
  await ask();
  await dialog.waitFor();
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText.trim()), 'Cancel', 'opens on Cancel, not on Terminate');
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'detached' });
  await page.waitForTimeout(1000);
  assert.ok(alive(), 'Enter alone terminated it');
  await ask(async () => {
    ah.tmux('new-window', '-t', 'it', '-n', 'zz-arrives');
    await page.locator('.side-session', { hasText: 'zz-arrives' }).first().waitFor();
  });
  await dialog.waitFor();
  await page.keyboard.press('Control+Enter');
  await dialog.waitFor({ state: 'detached' });
  await until(() => !alive(), 10_000, 'terminated by Ctrl+Enter');
  ah.tmux('kill-window', '-t', 'it:zz-arrives');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Accessibility, checked by axe on what people use most, at a phone's and a desktop's size: a new
// violation fails here (A11Y-16). Every rule, the viewport's too: zoom is the reader's.
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
test('axe: no accessibility violations on the inbox, a session and its menu, Settings, the switcher, the palette and New session, on a phone and a desktop', { skip, timeout: 120_000 }, async () => {
  // Both windows: a host that has only just started may not list the second yet.
  const uidOf = (name: string) => until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === name)?.uid as string | undefined, 10_000, `${name} is listed`);
  const [uid, busy] = [await uidOf('zz-idle'), await uidOf('zz-busy')];
  const found: string[] = [];
  for (const [device, opts] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', { ...devices['iPhone 15 Pro'] }]] as const) {
    // The page's CSP refuses inline scripts: axe is put in for the check only. Reduced motion: a
    // heading that fades in as a session finishes would be read half way, in a color it doesn't keep.
    const ctx = await browser.newContext({ ...opts, bypassCSP: true, reducedMotion: 'reduce' });
    const { page, errors } = await open(ctx);
    const check = async (where: string, scope = 'document') => {
      await page.waitForTimeout(400);
      if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: AXE });
      const v = await page.evaluate(async (sel) => {
        const root = sel === 'document' ? document : document.querySelector(sel)!;
        const r = await (window as unknown as { axe: { run: (n: unknown, o: unknown) => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[]; any: Array<{ data?: { fgColor?: string; bgColor?: string; contrastRatio?: number } }> }> }> }> } }).axe.run(root, { resultTypes: ['violations'] });
        // A contrast says which colors it saw: a page still changing shows in them.
        const colors = (d?: { fgColor?: string; bgColor?: string; contrastRatio?: number }) => (d?.contrastRatio ? ` (${d.fgColor} on ${d.bgColor}, ${d.contrastRatio}:1)` : '');
        return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ') + colors(n.any[0]?.data)).slice(0, 3).join(', ')}`);
      }, scope);
      found.push(...v.map((x) => `${device} ${where}: ${x}`));
    };
    await page.locator('.rows .row:visible, .side-row:visible').first().waitFor();
    await check('inbox');
    await page.goto(`${url}#${uid}`, { waitUntil: 'networkidle' });
    await check('session');
    if (device === 'desktop') {
      // Open and working: its time is read on the selected row's ground too.
      await page.goto(`${url}#${busy}`, { waitUntil: 'networkidle' });
      await page.locator('.side-session.on .working-time').waitFor();
      await check('working session', '.sidebar');
      await page.goto(`${url}#${uid}`, { waitUntil: 'networkidle' });
    }
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menu', { name: 'More' }).waitFor();
    await check('session menu');
    await page.keyboard.press('Escape');
    await page.getByRole('menu', { name: 'More' }).waitFor({ state: 'detached' });
    if (device === 'desktop') {
      for (const [where, chord] of [['switcher', 'Control+Shift+K'], ['palette', 'Control+Shift+P'], ['new session', 'Control+Shift+Enter']] as const) {
        await page.keyboard.press(chord);
        await page.locator('dialog[open], .ns-screen').first().waitFor();
        await check(where);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.locator('dialog[open]').waitFor({ state: 'detached' });
      }
    }
    for (const hash of ['settings', 'notes', 'review', 'jobs', 'usage']) {
      await page.goto(`${url}#${hash}`, { waitUntil: 'networkidle' });
      await check(hash);
    }
    assert.deepEqual(errors.filter((e) => !/Content Security Policy/.test(e)), []);
    await ctx.close();
  }
  assert.deepEqual(found, []);
});

test('desktop: the keys pressed right after the ones that open the switcher, the palette or New session go to it, the first time too', { skip, timeout: 60_000 }, async () => {
  for (const [what, chord, chunk] of [['switcher', 'Control+Shift+K', 'Switcher'], ['palette', 'Control+Shift+P', 'CommandPalette'], ['New session', 'Control+Shift+Enter', 'NewDialog']] as const) {
    // A page of its own each: only its first opening could lose any.
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const { page, errors } = await open(ctx);
    await page.locator('.rows .row').first().waitFor();
    // Fetched once the page is idle; from then on nothing is waited for.
    await page.waitForFunction((name) => performance.getEntriesByType('resource').some((r) => r.name.includes(`/${name}-`) && r.name.endsWith('.js') && (r as PerformanceResourceTiming).responseEnd > 0), chunk);
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const missed: string[] = ((window as unknown as { missed: string[] }).missed = []);
      addEventListener('keydown', (e) => /^[a-z]$/.test(e.key) && !(e.target as HTMLElement).closest('dialog, .ns-screen') && missed.push(e.key), true);
    });
    await page.keyboard.press(chord);
    // As fast as hands already on the keys: 60 ms each.
    await page.waitForTimeout(60);
    await page.keyboard.type('users', { delay: 60 });
    assert.deepEqual(await page.evaluate(() => (window as unknown as { missed: string[] }).missed), [], `${what}: none went to the page behind`);
    // New session has the keyboard on its agents, where the arrows pick one; the others on their search.
    if (what !== 'New session') assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).value), 'users', what);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('desktop: Escape in the palette steps back one level: the search, then out of a category, then closed', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.rows .row').first().waitFor();
  await page.keyboard.press('Control+Shift+P');
  const dialog = page.locator('dialog.palette-tree[open]');
  const input = dialog.locator('input');
  const crumbs = () => dialog.locator('.palette-crumbs button').allInnerTexts();
  await input.fill('go to');
  await dialog.locator('.cmd-row.on', { hasText: 'Go to' }).waitFor();
  await page.keyboard.press('Enter');
  await until(async () => (await crumbs()).join(' › ') === 'Commands › Go to', 3000, 'into Go to');
  await input.fill('inb');
  await page.keyboard.press('Escape');
  assert.equal(await input.inputValue(), '', 'the first Escape clears the search');
  assert.deepEqual(await crumbs(), ['Commands', 'Go to']);
  await page.keyboard.press('Escape');
  // At the top there's nowhere to step back to, so no path is shown.
  await until(async () => (await crumbs()).length === 0, 3000, 'the second steps out of Go to');
  assert.match(await dialog.locator('.cmd-row.on').innerText(), /Go to/, 'on the category it came out of');
  assert.equal(await dialog.count(), 1, 'still open at the top');
  await page.keyboard.press('Escape');
  await page.locator('.palette-tree').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a shortcut doesn't run behind an open menu; once it's closed, it does", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.side-session', { hasText: 'zz-idle' }).first().click();
  await page.locator('.session-body').first().waitFor();
  await page.keyboard.press('Control+Alt+.');
  const menu = page.locator('[role="menu"]');
  await menu.first().waitFor();
  await page.keyboard.press('Control+Shift+1');
  await page.waitForTimeout(500);
  assert.equal(await page.locator('h1.page-title', { hasText: 'Inbox' }).count(), 0, 'Inbox opened behind the menu');
  assert.ok(await menu.first().isVisible(), 'the menu is still there');
  await page.keyboard.press('Escape');
  await menu.first().waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Shift+1');
  await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: Escape on a question's choice hands the keyboard back to the box", { skip, timeout: 90_000 }, async () => {
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-agent-esc', 'claude');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const { page, errors } = await open(ctx);
  await page.locator('.card-needs', { hasText: 'zz-agent-esc' }).waitFor({ timeout: 30_000 });
  await page.locator('.side-session', { hasText: 'zz-agent-esc' }).first().click();
  const panel = page.locator('.approval .ask-panel');
  await panel.locator('.ask-option').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1600);
  // Opened by a click, the box has the keyboard; Reply takes it to the question.
  await page.keyboard.press('Control+Alt+r');
  await page.keyboard.press('ArrowDown');
  assert.match(await focused(page), /button\.ask-option/);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  assert.match(await focused(page), /textarea/, 'Escape put the keyboard back in the box');
  // The stand-in has no transcript: its conversation's prompts are a 404.
  assert.deepEqual(errors.filter((e) => !/404/.test(e)), []);
  await ctx.close();
  ah.tmux('kill-window', '-t', 'it:zz-agent-esc');
});

test("desktop: the shortcut table dims what can't run here", { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.rows .row').first().waitFor();
  await page.keyboard.press('Control+Shift+/');
  const row = (name: string) => page.locator('.keymap tr', { has: page.locator('.keymap-name', { hasText: new RegExp(`^${name}$`) }) });
  await row('Approve').waitFor();
  // From the Inbox: no session to approve, no split to close a pane of.
  assert.match(String(await row('Approve').getAttribute('class')), /unavailable/);
  assert.match(String(await row('Close pane').getAttribute('class')), /unavailable/);
  assert.doesNotMatch(String(await row('New session').getAttribute('class')), /unavailable/);
  assert.match(await row('Approve').locator('.keymap-when').innerText(), /Not available here/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a two-key chord, recorded in the table (⌃K then ⌃S), runs its command; the first key alone, or Escape between, runs nothing', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const { page, errors } = await open(ctx);
  await page.locator('.rows .row').first().waitFor();
  await page.keyboard.press('Control+Shift+/');
  const row = page.locator('.keymap tr', { has: page.locator('.keymap-name', { hasText: /^Toggle sidebar$/ }) });
  await row.locator('.keymap-bind').click();
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Control+s');
  await page.keyboard.press('Enter');
  assert.equal((await row.locator('.keymap-bind').innerText()).replace(/\s+/g, ''), 'CtrlKCtrlS');
  await page.keyboard.press('Escape');
  await page.locator('.keymap').waitFor({ state: 'detached' });
  const sidebar = page.locator('.sidebar');
  assert.ok(await sidebar.isVisible());
  // ⌃K, then Escape: nothing waits for a second key any more.
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(400);
  assert.ok(await sidebar.isVisible(), 'Escape cancelled the chord');
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Control+s');
  await sidebar.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  await ctx.close();
});
