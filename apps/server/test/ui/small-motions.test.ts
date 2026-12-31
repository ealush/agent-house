// Three small motions, each a picture over what's already so: a count's digits roll to the next number (web/rollDigits.ts), a
// menu's highlight glides from line to line with the mouse (web/menuGlide.ts), and a button that copied says so in its own
// place (web/CopyButton.tsx). Real page → disposable host, a stand-in agent that asks. In Chromium, WebKit and Firefox.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, devices, firefox, webkit, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { ASKS } from './asks.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const desktop: BrowserContextOptions = { viewport: { width: 1280, height: 860 } };
const phone: BrowserContextOptions = { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } };
const T = { timeout: 120_000 };
const AGENT = `#!/bin/bash
${ASKS}draw() {
  printf '\\033[2J\\033[H'; edge
  printf ' Bash command\\n\\n   npm run build\\n   Build the shop\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'
}
while true; do ask; done
`;
const ENGINES = ([['Chromium', chromium, chrome], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()]] as const);
const skipped = (path: string | undefined) => (path && existsSync(path) ? false : 'not installed');

let ah: Ah;
let scratch: string;
const open = new Map<string, Browser>();
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'ah-motions-'));
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), AGENT);
  chmodSync(join(bin, 'claude'), 0o755);
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    const root = join(import.meta.dirname, '../..');
    execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', (dist = join(scratch, 'dist')), '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  }
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' }, files: { roots: [scratch] } });
  } finally {
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved.dist;
  }
  await asks('Checkout');
});
after(async () => {
  for (const b of open.values()) await b.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const waiting = async () => (await http(ah, 'GET', '/api/state')).json().windows.filter((w: { askId?: string }) => w.askId) as Array<{ uid: string; name: string }>;
/** One more session that needs you; its id. */
async function asks(name: string): Promise<string> {
  const first = !ah.tmux('list-sessions', '-F', '#S').includes('shop');
  ah.tmux(...(first ? ['new-session', '-d', '-s', 'shop'] : ['new-window', '-d', '-t', 'shop:']), '-n', name, '-c', scratch, 'claude');
  return (await until(async () => (await waiting()).find((w) => w.name === name)?.uid, 20_000, `${name} asks`))!;
}

type Roll = { where: string; text: string; digits: Array<{ now: string; was: string; from: string[] }> };
/** The page, and every roll it draws, told as it starts. */
async function at(engine: string, options: BrowserContextOptions, hash: string) {
  const [, type, path] = ENGINES.find(([n]) => n === engine)!;
  // Chromium smooths letters in gray while they move, and at rest in colour where the machine's fonts are set so (GitHub's are): 67 of 255 apart, in place.
  if (!open.has(engine)) open.set(engine, withoutWorker(await type.launch({ executablePath: path, args: engine === 'Chromium' ? ['--disable-lcd-text'] : [] })));
  const { isMobile, ...plain } = options;
  const ctx = await open.get(engine)!.newContext(engine === 'Firefox' ? plain : options);
  const page = await ctx.newPage();
  const errors: string[] = [];
  // WebKit's own, on `main`'s page too (box-height.test.ts): nothing broke.
  page.on('pageerror', (e) => void (engine === 'WebKit' && e.message.startsWith('ResizeObserver loop completed') || errors.push(e.message)));
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'gui');
    localStorage.setItem('ah.theme', 'dark');
    const rolls: unknown[] = ((window as any).rolls = []);
    new MutationObserver((all) => {
      for (const n of all.flatMap((m) => [...m.addedNodes]))
        if (n instanceof HTMLElement && n.classList.contains('rolling') && n.parentElement) {
          const el = n.parentElement;
          rolls.push({
            where: el.closest('.nav-item') ? 'sidebar' : el.closest('.tabbar') ? 'tabs' : el.closest('.section-label') ? 'head' : el.className,
            text: el.textContent,
            digits: [...n.children].map((d) => ({ ...(d as HTMLElement).dataset, from: d.getAnimations({ subtree: true }).map((a) => `${(a.effect as KeyframeEffect).pseudoElement} ${(a.effect as KeyframeEffect).getKeyframes().map((k) => k.transform).join(' to ')}`) })),
          });
        }
    }).observe(document, { subtree: true, childList: true });
  });
  await page.goto(`http://localhost:${ah.port}/${hash}`, { waitUntil: 'domcontentloaded' });
  // What moves comes with the menus, once the page is idle.
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/AhMenuView-/.test(e.name)), null, { timeout: 30_000 });
  await page.waitForTimeout(500);
  return { page, rolls: () => page.evaluate(() => (window as any).rolls as Roll[]), done: async () => { assert.deepEqual(errors, []); await ctx.close(); } };
}

let more = 0;
for (const [engine, , path] of ENGINES) for (const [on, options] of [['desktop', desktop], ['phone', phone]] as const)
  test(`${engine}, ${on}: one more needs you, and its digit rolls up, everywhere it's counted; nothing rolls as the page opens`, { ...T, skip: skipped(path) }, async () => {
    const { page, rolls, done } = await at(engine, options, '#inbox');
    await page.locator('.section-label .count').first().waitFor({ timeout: 20_000 });
    const was = (await waiting()).length;
    assert.deepEqual(await rolls(), [], 'as it opens');
    await asks(`More ${++more}`);
    await until(async () => (await rolls()).length >= 2, 10_000, 'rolls');
    await page.waitForTimeout(600);
    const seen = await rolls();
    assert.deepEqual(seen.map((r) => r.where).sort(), on === 'phone' ? ['head', 'tabs'] : ['head', 'sidebar']);
    for (const r of seen) {
      assert.equal(r.text, String(was + 1), 'its own text is the new number, once');
      assert.deepEqual(r.digits, [{ now: String(was + 1), was: String(was), from: ['::before translateY(100%) to none', '::after none to translateY(-100%)'] }]);
    }
    assert.equal(await page.locator('.rolling').count(), 0, 'and nothing of it is left');
    await done();
  });

for (const [engine, , path] of ENGINES)
  test(`${engine}: only the digits that differ roll, up or down; no pixel of the number shifts; another Space's count is just there; nothing with Reduce Motion`, { ...T, skip: skipped(path) }, async () => {
    const { page, rolls, done } = await at(engine, desktop, '#inbox');
    const count = page.locator('.nav-item .count[data-rolls]').first();
    await count.waitFor({ timeout: 20_000 });
    const to = (n: string, of?: string) => count.evaluate((el, [n, of]) => { if (of !== undefined) el.setAttribute('data-rolls', of!); (el.firstChild as Text).data = n!; }, [n, of]);
    const last = async () => (await rolls()).at(-1)!;
    await to('9');
    await page.waitForTimeout(400);
    await to('10');
    assert.deepEqual((await last()).digits, [{ now: '1', was: '', from: ['::before translateY(100%) to none'] }, { now: '0', was: '9', from: ['::before translateY(100%) to none', '::after none to translateY(-100%)'] }]);
    await page.waitForTimeout(400);
    await to('13');
    assert.deepEqual((await last()).digits.map((d) => d.from.length), [0, 2], 'the 1 stays');
    // Held at its end, the picture is where the number is.
    const held = count.evaluate((el) => el.getAnimations({ subtree: true }).forEach((a) => (a.pause(), (a.currentTime = 219.9))));
    await held;
    const b = (await count.boundingBox())!;
    const clip = { x: Math.floor(b.x) - 2, y: Math.floor(b.y) - 2, width: Math.ceil(b.width) + 4, height: Math.ceil(b.height) + 4 };
    const drawn = await page.screenshot({ clip });
    await count.evaluate((el) => el.getAnimations({ subtree: true }).forEach((a) => a.finish()));
    await page.locator('.rolling').waitFor({ state: 'detached' });
    // (Looked at in Chromium: WebKit here never finishes decoding a picture from a page's own words.)
    if (!open.has('Chromium')) open.set('Chromium', withoutWorker(await chromium.launch({ executablePath: chrome })));
    const eye = await open.get('Chromium')!.newPage();
    const apart = await eye.evaluate(async (two) => {
      const [a, b] = await Promise.all(two.map(async (src) => {
        const img = Object.assign(new Image(), { src });
        await img.decode();
        const ink = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d')!;
        ink.drawImage(img, 0, 0);
        return ink.getImageData(0, 0, img.width, img.height).data;
      }));
      return Math.max(...a.map((v, i) => Math.abs(v - b[i])));
    }, [drawn, await page.screenshot({ clip })].map((p) => `data:image/png;base64,${p.toString('base64')}`));
    await eye.close();
    // (A number a pixel off is some 200 apart; edges are smoothed a little differently while something moves.)
    assert.ok(apart <= 64, `the picture and the number are the same to the eye: ${apart} of 255 apart at most`);
    await to('12');
    assert.deepEqual((await last()).digits[1].from, ['::before translateY(-100%) to none', '::after none to translateY(100%)'], 'down');
    // Written anew by the page on its way: it goes on from there, is never left unseen, and the page stays awake (WebKit's once
    // went round for ever here: then nothing below answers).
    await count.evaluate((el) => (el.textContent = '14'));
    await page.waitForTimeout(100);
    assert.deepEqual((await last()).digits.map((d) => [d.was, d.now]), [['', '1'], ['2', '4']], 'the 1 stays');
    await page.waitForTimeout(500);
    assert.deepEqual(await count.evaluate((el) => [el.textContent, el.childNodes.length, getComputedStyle(el).color === 'rgba(0, 0, 0, 0)']), ['14', 1, false]);
    const before = (await rolls()).length;
    await to('3', 'shop');
    await page.waitForTimeout(100);
    assert.equal((await rolls()).length, before, 'another Space');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await to('4');
    await page.waitForTimeout(100);
    assert.equal((await rolls()).length, before, 'Reduce Motion');
    await done();
  });

for (const [engine, , path] of ENGINES)
  test(`${engine}: a menu's highlight glides with the mouse, from where it's seen; a press takes the line under the pointer; by key, and with Reduce Motion, it's there at once`, { ...T, skip: skipped(path) }, async () => {
    const { page, done } = await at(engine, desktop, `#${(await waiting())[0].uid}`);
    const menu = page.locator('.ah-menu-popover');
    const lines = menu.locator('.ah-item');
    const show = async () => {
      await page.locator('.session-head').getByRole('button', { name: 'More', exact: true }).click();
      await lines.nth(3).waitFor();
      await page.waitForTimeout(500);
    };
    const middle = async (l: Locator) => { const b = (await l.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2, b.y] as const; };
    const over = async (i: number) => { const [x, y] = await middle(lines.nth(i)); await page.mouse.move(x, y, { steps: 1 }); };
    /** Where the highlight sets out to line i, held there at `t`; null when it's just there. */
    const way = (i: number, t = 0) => lines.nth(i).evaluate((el, t) => {
      const [bg, its] = ['', '::before'].map((p) => el.getAnimations({ subtree: true }).find((a) => a.id === 'glide' && ((a.effect as KeyframeEffect).pseudoElement ?? '') === p));
      if (!its || !bg) return null;
      for (const a of [bg, its]) { a.pause(); a.currentTime = t; }
      const m = new DOMMatrixReadOnly(getComputedStyle(el, '::before').transform).m42;
      return { ms: its.effect!.getComputedTiming().duration, y: el.getBoundingClientRect().top + m, own: getComputedStyle(el).backgroundColor };
    }, t);
    await show();
    assert.equal(await menu.locator('[data-glides]').count(), 0, 'it opens with nothing more in it');
    await over(1);
    await page.waitForTimeout(400);
    const [, , one] = await middle(lines.nth(1));
    await over(3);
    const seen = (await way(3))!;
    assert.ok(seen, 'it glides');
    assert.equal(seen.ms, 140);
    assert.ok(Math.abs(seen.y - one) < 1, `from the line it leaves: ${seen.y}, ${one}`);
    assert.equal(seen.own, 'rgba(0, 0, 0, 0)', 'one highlight, not two');
    // It covers line 1 still, and a press there is line 1's.
    const [x, y] = await middle(lines.nth(1));
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.ah-item')?.textContent, [x, y] as const), await lines.nth(1).textContent());
    // On to another from half way: from where it's seen.
    const half = (await way(3, 40))!;
    await over(2);
    const on = (await way(2))!;
    assert.ok(Math.abs(on.y - half.y) < 1, `from half way: ${on.y}, ${half.y}`);
    // The keyboard goes where the highlight goes, and moves it at once.
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), await lines.nth(2).textContent());
    await page.keyboard.press('ArrowDown');
    await until(() => lines.nth(3).evaluate((el) => el.hasAttribute('data-focused')), 2000, 'by key');
    assert.equal(await way(3), null, 'at once');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await show();
    await over(1);
    await page.waitForTimeout(100);
    await over(3);
    assert.equal(await way(3), null, 'Reduce Motion');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    // Pressed on its way: what's under the pointer.
    await over(1);
    await over(3);
    const uid = (await waiting())[0].uid;
    const pinned = async () => !!(await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid)?.pinned;
    const was = await pinned();
    assert.equal(await lines.nth(3).textContent(), was ? 'Unpin' : 'Pin');
    await page.mouse.down();
    await page.mouse.up();
    await menu.waitFor({ state: 'detached' });
    await until(async () => (await pinned()) !== was, 5000, 'pinned, or no longer');
    await done();
  });

for (const [engine, , path] of ENGINES)
  test(`${engine}: a button that copied says so in its place, as wide as before, and it's read out, with no notice beside it; one that then fails takes the word back`, { ...T, skip: skipped(path) }, async () => {
    const { page, done } = await at(engine, desktop, '#inbox');
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { if ((window as any).refuses) throw new Error('refused'); } } }));
    await page.route('**/api/auth/overview', async (route) => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...(await answer.json()), enabled: true, address: 'https://box.example.ts.net' } });
    });
    await page.goto(`http://localhost:${ah.port}/#settings/security`);
    await page.reload();
    const copy = page.getByRole('button', { name: 'Copy the address' });
    await copy.waitFor({ timeout: 20_000 });
    const wide = (await copy.boundingBox())!;
    await copy.click();
    await page.waitForFunction((el) => el!.textContent === 'Copied', await copy.elementHandle());
    assert.deepEqual(await copy.boundingBox(), wide);
    assert.equal(await page.locator('.address-row [role="status"]').textContent(), 'Copied');
    assert.equal(await page.locator('.toast').count(), 0);
    await until(async () => (await copy.textContent()) === 'Copy', 4000, 'and is Copy again');
    // Pressed twice in the page, so that the second comes while the first still stands, however slow the machine is.
    const words = await copy.evaluate(async (el) => {
      document.execCommand = () => false;
      const next = () => new Promise<string>((said) => new MutationObserver((_, o) => (o.disconnect(), said(el.textContent!))).observe(el, { subtree: true, childList: true, characterData: true }));
      const first = next();
      (el as HTMLElement).click();
      const one = await first;
      const second = next();
      const from = performance.now();
      (window as any).refuses = true;
      (el as HTMLElement).click();
      return [one, await second, performance.now() - from < 1000];
    });
    assert.deepEqual(words, ['Copied', 'Copy', true], 'the second failed: taken back at once, not as its time is up');
    await page.locator('.toast').getByText("Couldn't copy").waitFor({ timeout: 5000 });
    assert.equal(await page.locator('.address-row [role="status"]').textContent(), '');
    await page.unrouteAll({ behavior: 'wait' });
    await done();
  });
