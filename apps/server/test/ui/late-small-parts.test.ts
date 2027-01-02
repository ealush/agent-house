// What the page's first load goes without, each in a part of its own fetched once the page is idle: links by a tmux
// window's id (web/oldKeys.ts, only where there is one), the caret of a Hebrew line (caretDir.ts), a tap you feel
// (feel.ts), rows that move to their new place (flip.ts), the frame of a session's side panel (SidePanel.tsx). Here at once, later, failing once or never: what you do
// does what it does, and the page is never loaded again for one.
//
// Real page → disposable host (tmux shells only, no agent) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContextOptions } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const T = { skip, timeout: 60_000 };

let ah: Ah;
let browser: Browser;
let scratch: string;
/** The two windows' tmux ids, as links once named them. */
let ids: string[];

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-small-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  ah.tmux('new-session', '-d', '-s', 'late', '-n', 'alpha');
  ah.tmux('new-window', '-t', 'late', '-n', 'beta');
  ids = ah.tmux('list-windows', '-t', 'late', '-F', '#{window_id}').trim().split('\n');
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

type Way = 'at once' | 'when let' | 'never' | 'failing once';

/** The page at `hash`, where `part` comes as `way` says; `let()` lets it. What went wrong in it is in `wrong`. */
async function open(part: string, way: Way, hash = '', given: BrowserContextOptions = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, ...given });
  const page = await ctx.newPage();
  const seen = { asked: 0, came: 0, documents: 0, wrong: [] as string[] };
  let open = () => {};
  const gate = new Promise<void>((r) => (open = r));
  page.on('pageerror', (e) => seen.wrong.push(String(e)));
  await page.route((url) => url.pathname === '/', (route) => (route.request().resourceType() === 'document' && seen.documents++, route.fallback()));
  await page.route(new RegExp(`/assets/${part}-[\\w-]+\\.js$`), async (route) => {
    const n = ++seen.asked;
    if (way === 'never' || (way === 'failing once' && n === 1)) return route.abort();
    if (way === 'when let') await gate;
    await route.continue();
    seen.came++;
  });
  await page.addInitScript(() => {
    const w = window as unknown as { felt: unknown[] };
    w.felt = [];
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (p: unknown) => (w.felt.push(p), true) });
  });
  await page.goto(`http://127.0.0.1:${ah.port}/${hash}`);
  await page.locator('.sidebar .side-session, .tabbar, .app.narrow').first().waitFor();
  return { page, seen, let: open, end: () => ctx.close() };
}

/** Nothing of the page went with the part: it's the one that was loaded, and nothing in it broke. */
const whole = (seen: { documents: number; wrong: string[] }) => assert.deepEqual([seen.documents, seen.wrong], [1, []], 'the page was loaded once, and nothing in it failed');
const uidOf = async (id: string) => {
  const state = (await http(ah, 'GET', '/api/state')).json() as { windows: { id: string; uid: string }[] };
  return state.windows.find((w) => w.id === id)!.uid;
};

for (const way of ['at once', 'failing once'] as const)
  test(`a link by a tmux window's id opens its session, what reads it ${way}`, T, async () => {
    const { page, seen, end } = await open('oldKeys', way, `#${ids[1]}`);
    const uid = await uidOf(ids[1]);
    await page.waitForFunction((hash) => location.hash === hash, `#${uid}`, { timeout: 40_000 });
    await page.locator('.side-session.on', { hasText: 'beta' }).waitFor();
    assert.ok(seen.asked >= (way === 'at once' ? 1 : 2), 'it was asked for');
    whole(seen);
    await end();
  });

test('with no such link what reads it is never asked for', T, async () => {
  const { page, seen, end } = await open('oldKeys', 'at once');
  await page.evaluate(() => new Promise((r) => requestIdleCallback(r)));
  await page.locator('.side-session', { hasText: 'alpha' }).click();
  await page.locator('.side-session.on', { hasText: 'alpha' }).waitFor();
  assert.equal(seen.asked, 0);
  await end();
});

test('a Hebrew line begun before its caret is looked after takes its direction as that comes, and can be written without it', T, async () => {
  const late = await open('caretDir', 'when let', '#inbox');
  const search = async (page: typeof late.page) => {
    await page.locator('.sidebar .search').click();
    const box = page.locator('.switcher input');
    await box.waitFor();
    await box.pressSequentially('שלום');
    return box;
  };
  const box = await search(late.page);
  await until(() => late.seen.asked > 0, 10_000);
  assert.equal(await box.getAttribute('dir'), null, 'nothing does it yet');
  late.let();
  await late.page.waitForFunction(() => (document.activeElement as HTMLInputElement | null)?.dir === 'rtl');
  assert.equal(await box.inputValue(), 'שלום');
  whole(late.seen);
  await late.end();
  const never = await open('caretDir', 'never', '#inbox');
  assert.equal(await (await search(never.page)).inputValue(), 'שלום');
  whole(never.seen);
  await never.end();
});

const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
for (const way of ['at once', 'never'] as const)
  test(`a held row lifts into its menu on a phone, felt with what ticks ${way}`, T, async () => {
    const { page, seen, end } = await open('feel', way, '', PHONE);
    await until(() => seen.asked > 0, 10_000);
    if (way === 'at once') await until(() => seen.came > 0, 10_000);
    await page.waitForTimeout(200);
    const at = (await page.locator('.rows .row', { hasText: 'alpha' }).first().boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x + at.width / 2, y: at.y + at.height / 2 }] });
    await page.getByRole('menu').first().waitFor();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const felt = await page.evaluate(() => (window as unknown as { felt: unknown[] }).felt);
    assert.deepEqual(felt.slice(0, 1), way === 'at once' ? [12] : [], 'the app\'s rigid, or nothing');
    whole(seen);
    await end();
  });

for (const way of ['at once', 'never'] as const)
  test(`a list in another order stands in it, what moves its rows there ${way}`, T, async () => {
    const { page, seen, end } = await open('flip', way, '#inbox');
    await until(() => seen.asked > 0, 10_000);
    if (way === 'at once') await until(() => seen.came > 0, 10_000);
    await page.waitForTimeout(200);
    const names = () => page.locator('.sidebar .side-session').evaluateAll((all) => all.map((el) => /alpha|beta/.exec(el.textContent ?? '')?.[0]).filter(Boolean));
    const before = await names();
    // Pinned, the last one goes to the top.
    await page.evaluate(() => {
      const w = window as unknown as { moved: number };
      w.moved = 0;
      const real = Element.prototype.animate;
      Element.prototype.animate = function (this: Element, ...a) {
        if ((a[1] as KeyframeAnimationOptions | undefined)?.id === 'flip') w.moved++;
        return real.apply(this, a);
      };
    });
    const uid = await uidOf(ids[before.at(-1) === 'alpha' ? 0 : 1]);
    const set = async (pinned: boolean) => assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/pin`, { body: { pinned } })).status, 200);
    await set(true);
    await until(async () => (await names())[0] === before.at(-1), 10_000);
    assert.equal((await page.evaluate(() => (window as unknown as { moved: number }).moved)) > 0, way === 'at once');
    whole(seen);
    await set(false);
    await end();
  });

for (const way of ['when let', 'never'] as const)
  test(`a session's side panel whose frame comes ${way} holds its place, and the session goes on`, T, async () => {
    const { page, seen, let: now, end } = await open('SidePanel', way, `#${await uidOf(ids[0])}`);
    const panel = page.locator('.side-panel');
    await page.getByRole('button', { name: 'Toggle panel' }).click();
    await panel.waitFor();
    const held = (await panel.boundingBox())!;
    if (way === 'when let') {
      assert.equal(await panel.getByRole('tab').count(), 0, 'not here yet');
      now();
      await panel.getByRole('tab', { name: 'Files' }).waitFor();
      const came = (await panel.boundingBox())!;
      assert.deepEqual([came.x, came.width], [held.x, held.width], 'nothing beside it moved');
    } else await panel.getByRole('button', { name: 'Try again' }).waitFor();
    assert.ok(await page.locator('.session-main').isVisible());
    whole(seen);
    await end();
  });
