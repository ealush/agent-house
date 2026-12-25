// The sidebar's blocks as the app's (NAV-14): a block folds from its chevron, keeps only its
// header and says how many it holds (in the accent when one needs you), and stays folded across
// a reload; Settings → Appearance → Sessions in the sidebar turns the blocks into one list of every session,
// latest message first, pins on top, with no header to fold or drag. Stand-in agents (test/fake-agents.ts).
// AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { cleanup, http } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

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
  browser = await chromium.launch({ executablePath: CHROME });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  // Opened first, active last: by Space it's above; by recent activity, below.
  await launch(ah, 'claude', ah.project, 'Opened first');
  const later = (await launch(ah, 'codex', ah.project, 'Active last')).uid;
  await say(ah, later, 'Say something');
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.screenshot({ path: join(SHOTS, name) });
}

const titles = (page: Page) => page.locator('.sidebar .side-session .name').allInnerTexts();

test('desktop: a sidebar block folds from its chevron, says how many it holds, and stays folded', { skip, timeout: 90_000 }, async () => {
  for (const [width, theme] of [[1440, 'light'], [1180, 'dark']] as const) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    await ctx.addInitScript((t) => localStorage.setItem('ah.theme', t), theme);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
    // The stand-ins' project's block (its sessions go when it folds, so it's found by its header).
    await page.locator('.sidebar .side-session', { hasText: 'Opened first' }).waitFor();
    const block = page.locator('.sidebar .side-block', { has: page.getByRole('button', { name: 'Fold proj' }) });
    const fold = block.getByRole('button', { name: 'Fold proj' });
    assert.equal(await fold.getAttribute('aria-expanded'), 'true');
    await fold.click();
    await block.locator('.side-session').first().waitFor({ state: 'detached' });
    assert.equal(await block.getByRole('button', { name: 'Fold proj' }).getAttribute('aria-expanded'), 'false');
    assert.equal((await block.locator('.side-count').innerText()).trim(), '2');
    await shot(page, `sidebar-folded-${width}-${theme}.png`);
    await page.reload({ waitUntil: 'networkidle' });
    await block.locator('.side-label').waitFor();
    assert.equal(await block.locator('.side-session').count(), 0, 'still folded after a reload');
    await block.getByRole('button', { name: 'Fold proj' }).click();
    await block.locator('.side-session', { hasText: 'Opened first' }).waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('desktop: the sidebar lists the latest message first, and Settings can group, or order it otherwise', { skip, timeout: 90_000 }, async () => {
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript((t) => localStorage.setItem('ah.theme', t), theme);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://localhost:${ah.port}/#settings/appearance`, { waitUntil: 'networkidle' });
    const order = async () => (await titles(page)).filter((t) => t === 'Opened first' || t === 'Active last');
    const isAt = (first: string) => page.waitForFunction((t) => { const n = [...document.querySelectorAll('.sidebar .side-session .name')].map((x) => x.textContent ?? ''); return n.findIndex((x) => x.includes(t)) < n.findIndex((x) => x.includes(t === 'Active last' ? 'Opened first' : 'Active last')) && n.some((x) => x.includes(t)); }, first);
    await page.locator('.sidebar .side-session', { hasText: 'Active last' }).waitFor();
    assert.deepEqual(await order(), ['Active last', 'Opened first'], 'by Space: the latest message first, not the oldest');
    await page.getByRole('radio', { name: 'As arranged', exact: true }).click();
    await isAt('Opened first');
    assert.deepEqual(await order(), ['Opened first', 'Active last'], 'as arranged: in opening order');
    await page.getByRole('radio', { name: 'Latest message', exact: true }).click();
    await isAt('Active last');
    await page.getByRole('radio', { name: 'Your latest message', exact: true }).click();
    assert.equal((await order()).length, 2, 'your latest message: still both');
    await page.getByRole('radio', { name: 'Latest message', exact: true }).click();
    await page.getByRole('radio', { name: 'All sessions', exact: true }).click();
    await isAt('Active last');
    assert.deepEqual(await order(), ['Active last', 'Opened first']);
    assert.equal(await page.locator('.sidebar .side-block .side-label').count(), 0, 'one list: no block headers');
    const project = await page.locator('.sidebar .side-session', { hasText: 'Active last' }).locator('.side-space').textContent();
    assert.ok(project, 'each row knows which Space or project it is in');
    assert.match((await page.locator('.sidebar .side-session', { hasText: 'Active last' }).getAttribute('title'))!, new RegExp(`\\n${project} · `), 'and says so in its tooltip');
    assert.equal(await page.locator('.sidebar .side-session .side-space:visible').count(), 0, 'not after every title, with a pointer');
    await shot(page, `sidebar-recent-1440-${theme}.png`);
    // Kept on this device.
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.sidebar .side-session', { hasText: 'Active last' }).waitFor();
    assert.deepEqual(await order(), ['Active last', 'Opened first']);
    await page.getByRole('radio', { name: 'By Space', exact: true }).click();
    await page.locator('.sidebar .side-block .side-label').first().waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  assert.equal((await http(ah, 'GET', '/api/state')).status, 200);
});

test('desktop: a long title stays on one line, its tooltip says it in full, and the row actions on hover do not take its width', { skip, timeout: 60_000 }, async () => {
  const LONG = 'Overnight: parity with the iPhone app, its Mac build and the release checks';
  await launch(ah, 'claude', ah.project, LONG);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#settings/appearance`, { waitUntil: 'networkidle' });
  const short = page.locator('.sidebar .side-row', { hasText: 'Active last' }).first();
  await short.waitFor();
  const row = page.locator('.sidebar .side-row', { hasText: 'Overnight: parity' }).first();
  await row.waitFor();
  const name = row.locator('.side-session .name');
  assert.equal((await row.boundingBox())!.height, (await short.boundingBox())!.height, 'a long title makes no taller row');
  assert.equal(await name.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'), true, 'it ends in an ellipsis, so it shows that there is more');
  const before = (await name.boundingBox())!.width;
  await row.hover();
  await row.locator('.row-more').waitFor({ state: 'visible' });
  assert.equal((await name.boundingBox())!.width, before, 'the title keeps its width under the pointer');
  const tip = page.locator('.tooltip:popover-open');
  await tip.waitFor();
  assert.ok((await tip.innerText()).includes(LONG), 'the tooltip has the whole title');
  await ctx.close();
});

/** Which letters of a cut name show, and whether it says that it's cut. */
const letters = (name: Locator) =>
  name.evaluate((el) => {
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
    const letter = (i: number) => { const r = document.createRange(); r.setStart(text, i); r.setEnd(text, i + 1); return r.getBoundingClientRect(); };
    const box = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return { cut: el.scrollWidth > el.clientWidth, dots: s.textOverflow === 'ellipsis' && s.overflowX === 'hidden' && !s.display.includes('flex'), first: letter(0).right <= box.right + 1 && letter(0).left >= box.left, last: letter(text.length - 1).left >= box.left };
  });

test('desktop: a long name in a right-to-left script keeps its beginning, and a cut Space name ends in an ellipsis', { skip, timeout: 60_000 }, async () => {
  const HEBREW = 'שיפור מסך ההתחברות והעברת כל ההפעלות של המשתמשים לשרת החדש';
  await launch(ah, 'claude', ah.project, HEBREW);
  assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: HEBREW.slice(0, 48), projects: [ah.project] } })).status, 201);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#settings/appearance`, { waitUntil: 'networkidle' });
  await page.locator('.side-session .name', { hasText: 'שיפור' }).first().waitFor();
  await shot(page, 'long-names.png');
  for (const [what, name] of [['session', page.locator('.side-session .name', { hasText: 'שיפור' }).first()], ['Space', page.locator('.side-space-btn > span', { hasText: 'שיפור' }).first()]] as const) {
    await name.waitFor();
    // Its first letter is in the box, at the right, where a Hebrew reader starts; the end is what's cut.
    const at = await letters(name);
    assert.deepEqual(at, { cut: true, dots: true, first: true, last: false }, what);
  }
  await ctx.close();
});

test("a long right-to-left title keeps its beginning in a phone's header, in the switcher and in the Inbox", { skip, timeout: 60_000 }, async () => {
  const title = 'העברת ההפעלות של כל המשתמשים לשרת החדש ובדיקת מסך ההתחברות';
  const { uid } = await launch(ah, 'claude', ah.project, title);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const start = async (what: string, name: Locator) => {
    await name.waitFor();
    const { cut, first, last } = await letters(name);
    assert.deepEqual({ cut, first, last }, { cut: true, first: true, last: false }, what);
    // It still stands at the left, where the other titles in its list do.
    assert.equal(await name.evaluate((el) => getComputedStyle(el).textAlign), 'left', what);
  };
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'networkidle' });
  await start('the header', page.locator('.session-title .name', { hasText: 'העברת' }));
  await page.keyboard.press('Control+Shift+K');
  await page.getByRole('combobox').first().fill('העברת');
  await start('the switcher', page.locator('.switch-item .name', { hasText: 'העברת' }).first());
  await ctx.close();
  const wide = await browser.newContext({ viewport: { width: 820, height: 900 } });
  const inbox = await wide.newPage();
  await inbox.addInitScript(() => localStorage.setItem('ah.inbox.quiet', 'open'));
  await inbox.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  const row = inbox.locator('main .row .name', { hasText: 'העברת' }).first();
  await row.waitFor();
  const seen = await letters(row);
  assert.ok(seen.first, 'the Inbox shows its first letter');
  await wide.close();
});

test('desktop: the session header gives the title its own row, and the pills a wrapping row under it', { skip, timeout: 60_000 }, async () => {
  for (const width of [1440, 1180]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#settings/appearance`, { waitUntil: 'networkidle' });
    await page.locator('.sidebar .side-session', { hasText: 'Active last' }).first().click();
    const head = page.locator('main.main .session-head');
    await head.waitFor();
    await head.locator('.session-title .name').evaluate((el) => (el.textContent = 'Redo the Agent House web and native interfaces as one product'));
    const title = (await head.locator('.session-title .name').boundingBox())!;
    const pills = (await head.locator('.session-pills .pill').first().boundingBox())!;
    const box = (await head.boundingBox())!;
    assert.ok(pills.y >= title.y + title.height - 1, `${width}px: the pills are under the title, not beside it (title ${title.y}+${title.height}, pills ${pills.y})`);
    assert.ok(title.width > box.width * 0.4, `${width}px: the title has room (${Math.round(title.width)} of ${Math.round(box.width)} px)`);
    assert.equal(await head.locator('.session-title .name').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, `${width}px: a 60-letter title is not cut off`);
    await ctx.close();
  }
});
