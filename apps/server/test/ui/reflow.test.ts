// Rows reflow when the reader's text is large (NAV-07), as the app's rows do at accessibility
// sizes (InboxView.swift stacks status and age): at the browser's default text the Inbox's rows
// are as they were; at 200% a desktop row stacks its title, what it last said, and its status
// under one another (the column headings go), and a phone's row puts its age and status under
// the words, so a title isn't cut to a word. Stand-in agents (test/fake-agents.ts).
// AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;
const TITLE = 'Fix the login redirect';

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
  const uid = (await launch(ah, 'claude', ah.project, TITLE)).uid;
  await say(ah, uid, 'Rewrite the parser so it keeps comments');
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

/** The Inbox with the browser's default text at `size` px (16 is its own default; 32 is 200%). */
async function inbox(options: BrowserContextOptions, size: number, theme = 'light'): Promise<{ page: Page; done: () => Promise<void> }> {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript((t) => localStorage.setItem('ah.theme', t), theme);
  const page = await ctx.newPage();
  // Every session's row, on the page while the sidebar is away, the quiet ones too (closed by default: inbox-attention.test.ts).
  await page.addInitScript(() => (localStorage.setItem('ah.inbox.quiet', 'open'), localStorage.setItem('ah.side', '0')));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: size } });
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await page.locator('main .rows .row', { hasText: TITLE }).waitFor();
  await page.waitForTimeout(300);
  return { page, done: () => ctx.close() };
}

const box = (page: Page, sel: string) => page.locator('main .rows .row', { hasText: TITLE }).locator(sel).first().boundingBox().then((b) => b!);
/** The row's title is shown whole (wrapped if it must), not cut with an ellipsis. */
const whole = (page: Page) => page.locator('main .rows .row', { hasText: TITLE }).locator('.name').first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1);

for (const width of [1180, 1440, 820]) {
  test(`${width} wide: where a row's session is stands under its title, whole at 200%, and beside its mark`, { skip, timeout: 90_000 }, async () => {
    const normal = await inbox({ viewport: { width, height: 900 } }, 16);
    const [n1, m1] = [await box(normal.page, '.name'), await box(normal.page, '.of')];
    assert.ok(m1.y >= n1.y + n1.height - 1 && Math.abs(m1.x - n1.x) < 1, 'default text: where it is, under the title');
    await normal.done();
    for (const theme of ['light', 'dark']) {
      const big = await inbox({ viewport: { width, height: 900 } }, 32, theme);
      const [n2, m2] = [await box(big.page, '.name'), await box(big.page, '.of')];
      assert.ok(m2.y >= n2.y + n2.height - 1, '200%: where it is, under the title');
      assert.equal(await whole(big.page), true, '200%: the title whole');
      const disc = await box(big.page, '.session-disc');
      assert.ok(n2.x >= disc.x + disc.width + 8, '200%: the title clear of its mark');
      if (SHOTS) await big.page.screenshot({ path: join(SHOTS, `reflow-${width}-${theme}.png`) });
      await big.done();
    }
  });
}

test("phone: age and status beside the words at the default text, under them at 200%", { skip, timeout: 90_000 }, async () => {
  const normal = await inbox({ ...devices['iPhone 15 Pro'] }, 16);
  const [s1, w1] = [await box(normal.page, '.name'), await box(normal.page, '.age')];
  assert.ok(w1.x >= s1.x + s1.width - 1, 'default text: beside');
  await normal.done();
  for (const theme of ['light', 'dark']) {
    const big = await inbox({ ...devices['iPhone 15 Pro'] }, 32, theme);
    const [s2, w2] = [await box(big.page, '.sub'), await box(big.page, '.age')];
    assert.ok(w2.y >= s2.y + s2.height - 1, '200%: age and status under the words');
    assert.equal(await whole(big.page), true, '200%: the title whole');
    // The tab bar's icons grow with the text and stay above their labels.
    const overlaps = await big.page.locator('.tabbar button').evaluateAll((tabs) =>
      tabs.filter((t) => {
        const icon = t.querySelector('.tab-icon svg')?.getBoundingClientRect();
        const label = [...t.childNodes].find((n) => n.nodeType === 3 || (n instanceof HTMLElement && !n.classList.contains('tab-icon')));
        if (!icon || !label) return false;
        const r = document.createRange();
        r.selectNodeContents(label);
        return icon.bottom > r.getBoundingClientRect().top + 1;
      }).map((t) => t.textContent),
    );
    assert.deepEqual(overlaps, [], '200%: no tab icon over its label');
    if (SHOTS) await big.page.screenshot({ path: join(SHOTS, `reflow-390-${theme}.png`) });
    await big.done();
  }
});
