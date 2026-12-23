// Where the keyboard is, on every page: one ring in the page's ink, whole, on whatever Tab reaches, and
// none on what a click lands on (docs/spec/11-design-system.md, Focus). Stand-in agents (test/fake-agents.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';
import { tool } from '../hosts-bed.ts';
import { ringNow, tabThrough } from './ring.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let uid: string;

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
  uid = (await launch(ah, 'claude', ah.project, 'Under the keyboard')).uid;
  await say(ah, uid, 'Say something');
  // A request on the Inbox, so its answers are among what Tab reaches.
  const asked = await tool(ah, uid, 'ask_user', { question: 'Which one?', options: ['This', 'That'] });
  assert.equal(asked.error, false, asked.text);
  await until(async () => (await http(ah, 'GET', '/api/state')).json().jobs.waiting.length === 1, 10_000, 'asking');
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

const PAGES: Array<{ name: string; at: () => string; ready: string; least: number; then?: (p: Page) => Promise<unknown> }> = [
  { name: 'Inbox', at: () => '', ready: 'main .rows .row, main .card-needs', least: 12 },
  // A session puts the keyboard in its box as it opens; the walk goes on from there.
  { name: 'a session', at: () => `#${uid}`, ready: '.session-head', least: 5, then: (p) => p.waitForFunction(() => document.activeElement?.matches('textarea[aria-label=Message]')) },
  { name: 'Settings', at: () => '#settings', ready: 'main h1, main .page-title', least: 12 },
  { name: 'Notes', at: () => '#notes', ready: 'main h1, main .page-title', least: 8 },
  { name: 'Jobs', at: () => '#jobs', ready: 'main h1, main .page-title', least: 8 },
  { name: 'New session', at: () => '', ready: '.side-foot .new-btn', least: 4, then: async (p) => { await p.locator('.side-foot .new-btn').click(); await p.getByRole('textbox', { name: 'Message' }).waitFor(); } },
];

async function open(page: Page, p: (typeof PAGES)[number]) {
  // The session as a chat: in a terminal Tab belongs to what runs there, not to the page.
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto('about:blank');
  await page.goto(`http://localhost:${ah.port}/${p.at()}`, { waitUntil: 'networkidle' });
  await page.locator(p.ready).first().waitFor();
  await p.then?.(page);
}

for (const colorScheme of ['dark', 'light'] as const)
  test(`${colorScheme}: Tab puts a whole ring, in the page's ink, on every control it reaches`, { skip, timeout: 120_000 }, async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme });
    const page = await ctx.newPage();
    for (const p of PAGES) {
      await open(page, p);
      const stops = await tabThrough(page);
      assert.ok(stops.length >= p.least, `${p.name}: ${stops.length} stops: ${stops.map((s) => s.what).join(' · ')}`);
      assert.deepEqual(stops.filter((s) => s.ring !== 'ink' || s.cut), [], p.name);
    }
    await ctx.close();
  });

test('a session just opened does not take the keyboard back from someone who tabs past its last control', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uid}`);
  await page.waitForFunction(() => document.activeElement?.matches('textarea[aria-label=Message]'));
  // All in the page, a frame after each key: well within the second and a half a session claims the keyboard for.
  const left = async () => page.evaluate(() => new Promise<boolean>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(document.activeElement === document.body)))));
  const box = () => page.evaluate(() => document.activeElement!.matches('textarea[aria-label=Message]'));
  let out = false;
  for (let i = 0; i < 12 && !out; i++) {
    await page.keyboard.press('Tab');
    out = await left();
    assert.equal(await box(), false, `Tab ${i + 1}: back in the box`);
  }
  assert.ok(out, 'past the last control');
  await ctx.close();
});

test('a click leaves no ring, on any control', { skip, timeout: 120_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  for (const p of PAGES) {
    await open(page, p);
    // As after using the keyboard: the click has to take the ring away again.
    await page.keyboard.press('Tab');
    // The press is real and moves the focus; what it would do is held back, so the page stays as it is.
    await page.evaluate(() => {
      for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) window.addEventListener(t, (e) => (e.stopImmediatePropagation(), t === 'click' && e.preventDefault()), { capture: true });
    });
    const spots = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('button, a[href], input, textarea, [role=tab], [tabindex="0"]')].flatMap((e) => {
        const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        const top = document.elementFromPoint(x, y);
        return r.width > 4 && r.height > 4 && top && (e === top || e.contains(top)) ? [{ x, y }] : [];
      }),
    );
    assert.ok(spots.length >= p.least, `${p.name}: ${spots.length} controls`);
    let focused = 0;
    for (const { x, y } of spots) {
      await page.mouse.click(x, y);
      const r = await ringNow(page);
      if (r) focused++;
      assert.ok(!r || r.ring === 'none', `${p.name}: ${r?.what} is ringed (${r?.ring}) after a click`);
    }
    assert.ok(focused >= 3, `${p.name}: clicks moved the focus (${focused})`);
  }
  await ctx.close();
});

test('a text box is ringed when Tab brings the keyboard, on the box it is typed in, and a click there takes the ring away', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await open(page, PAGES.find((p) => p.name === 'New session')!);
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  assert.equal((await ringNow(page))?.ring, 'none');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await box.evaluate((e) => e === document.activeElement), true);
  assert.deepEqual(await ringNow(page).then((r) => [r?.ring, r?.cut]), ['ink', null]);
  await box.click();
  assert.equal((await ringNow(page))?.ring, 'none');
  await ctx.close();
});
