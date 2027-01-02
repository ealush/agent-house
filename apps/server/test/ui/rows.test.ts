// What a session's row says under its title, in the Inbox (phone and desktop), the sidebar and
// the switcher, by the app's rule (SessionSnippet.swift): what it asks while it waits on you,
// else text left in its box as "Draft: …" (not on the row of the session open beside the
// list), else its usage limit, else the last thing said ("You: …" for yours), never the last
// tool it ran (NAV-02, NAV-03). The sidebar gives it a second line, and a phone's row its
// age (NAV-14). Stand-in agents (test/fake-agents.ts). AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed, windows } from '../fake-agents.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let replied: string;
let drafted: string;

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
  // One that answered (its last word is the agent's), one with words left in its box.
  replied = (await launch(ah, 'claude', ah.project, 'Fix the login redirect')).uid;
  await say(ah, replied, 'Rewrite the parser');
  drafted = (await launch(ah, 'codex', ah.project, 'Write the release notes')).uid;
  await say(ah, drafted, 'Start the notes');
  const saved = await http(ah, 'PUT', `/api/sessions/${drafted}/draft`, { body: { text: 'and mention the new keymap', device: 'test', client: 'test' } });
  assert.equal(saved.status, 200, saved.body);
  await until(async () => (await windows(ah)).find((w) => w.uid === drafted)?.draft?.text === 'and mention the new keymap', 10_000, 'the draft in state');
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

async function open(options: BrowserContextOptions, hash = '', theme = 'light') {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript((t) => localStorage.setItem('ah.theme', t), theme);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#${hash}`, { waitUntil: 'networkidle' });
  return { ctx, page, errors };
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.screenshot({ path: join(SHOTS, name) });
}

const row = (page: Page, scope: string, title: string) => page.locator(scope, { hasText: title }).first();

test("phone: an Inbox row says the last thing said, or the draft in the accent, and its age", { skip, timeout: 90_000 }, async () => {
  for (const theme of ['light', 'dark']) {
    const { ctx, page, errors } = await open({ ...devices['iPhone 15 Pro'] }, '', theme);
    const answered = row(page, '.rows .row', 'Fix the login redirect');
    await answered.waitFor();
    assert.match(await answered.locator('.sub').innerText(), /Got: Rewrite the parser/);
    const left = row(page, '.rows .row', 'Write the release notes');
    assert.match(await left.locator('.sub').innerText(), /Draft: and mention the new keymap/);
    const label = left.locator('.sub .draft-label');
    assert.equal(await label.innerText(), 'Draft:');
    const accent = await label.evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--accent)';
      el.parentElement!.append(probe);
      const same = getComputedStyle(probe).color === getComputedStyle(el).color;
      probe.remove();
      return same;
    });
    assert.equal(accent, true, 'the draft is said in the accent');
    // Its age, as the app's rows have it.
    assert.match(await answered.locator('.when').innerText(), /now|\d+\s?(s|m|min)/);
    await shot(page, `rows-phone-390-${theme}.png`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

test('desktop: the Inbox, the sidebar and the switcher say the same; the open session shows no draft beside it', { skip, timeout: 90_000 }, async () => {
  for (const [width, height] of [[1440, 900], [1180, 820]]) {
    for (const theme of ['light', 'dark']) {
      const { ctx, page, errors } = await open({ viewport: { width, height } }, '', theme);
      // The Inbox's page has the rows while the sidebar is away.
      await page.getByRole('button', { name: 'Hide sidebar' }).click();
      const inbox = row(page, 'main .rows .row', 'Fix the login redirect');
      await inbox.waitFor();
      assert.match(await inbox.innerText(), /Got: Rewrite the parser/);
      assert.match(await row(page, 'main .rows .row', 'Write the release notes').innerText(), /Draft: and mention the new keymap/);
      // The sidebar: the title, and under it what was last said, or the draft, each on one line; whole in the tooltip.
      await page.getByRole('button', { name: 'Show sidebar' }).click();
      const side = row(page, '.side-session', 'Write the release notes');
      assert.match(await side.locator('.side-line').innerText(), /^Draft: and mention the new keymap/);
      assert.match((await side.getAttribute('title')) ?? '', /^Draft: and mention the new keymap$/m);
      const said = row(page, '.side-session', 'Fix the login redirect');
      assert.match((await said.getAttribute('title')) ?? '', /Got: Rewrite the parser/);
      assert.match(await said.locator('.side-line').innerText(), /Got: Rewrite the parser/);
      assert.equal((await side.boundingBox())!.height, (await said.boundingBox())!.height, 'as high, whatever it says');
      for (const r of [side, said]) assert.ok((await r.locator('.side-line').boundingBox())!.height <= 17, 'one line');
      await shot(page, `rows-desktop-${width}-${theme}.png`);
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  }
  // Open beside the list: its box is in view, so the draft isn't news there.
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 } }, drafted);
  const side = row(page, '.side-session', 'Write the release notes');
  await side.waitFor();
  await until(async () => (await side.getAttribute('aria-current')) === 'true', 10_000, 'the row is the open one');
  assert.doesNotMatch((await side.getAttribute('title')) ?? '', /Draft:/);
  // The switcher says it too.
  await page.locator('.sidebar button.search').click();
  const option = page.getByRole('option', { name: /Fix the login redirect/ });
  await option.waitFor();
  assert.match(await option.innerText(), /Got: Rewrite the parser/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('820 wide (an iPad in portrait): the Inbox says the same', { skip, timeout: 60_000 }, async () => {
  for (const theme of ['light', 'dark']) {
    const { ctx, page, errors } = await open({ viewport: { width: 820, height: 1180 } }, '', theme);
    const inbox = row(page, 'main .rows .row', 'Fix the login redirect');
    await inbox.waitFor();
    assert.match(await inbox.innerText(), /Got: Rewrite the parser/);
    assert.match(await row(page, 'main .rows .row', 'Write the release notes').innerText(), /Draft: and mention the new keymap/);
    await shot(page, `rows-820-${theme}.png`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});
