// A link to a session the page hasn't heard of yet (docs/spec/07-continuity.md, CON-1), on a real host: one started a
// moment ago, or since the page's list was made. The page keeps its place and asks the host, and only one that the
// host doesn't have either ends on the Inbox. What the stream brings is held back here, so each order is forced.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { cleanup, http, until, type Ah } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
let ah: Ah & { project: string };
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-link-to-new-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

type Seen = { at: number; hash: string; inbox: boolean; place: boolean; box: boolean; /** Each Back to be seen, and where. */ backs: string };
type Forced = Window & { hide: (on: boolean) => void; /** From now on each list waits for `next`, and has no session `without`; `came` is what came, a list or not. */ hold: (without: string) => void; next: () => number; held: () => number; came: string[]; seen: Seen[] };

/** A page on session `at`, its stream without the sessions started once `hide(true)` was said; `seen` is what each frame showed. */
async function open(at: string, device = devices['Desktop Chrome']) {
  const ctx = await browser.newContext({ ...device });
  const page = await ctx.newPage();
  await overHttp(page);
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'gui');
    type Data = { windows?: Array<{ uid: string }>; windowsDelta?: { order: string[]; changed: Array<{ uid: string }> }; history?: Array<{ ref: string }> };
    const w = window as unknown as Forced;
    const known = new Set<string>();
    const kept: Array<() => void> = [];
    let hiding = false;
    w.hide = (on) => {
      hiding = on;
      if (!on) for (const say of kept.splice(0)) say();
    };
    let without: string | null = null;
    const waiting: Array<() => void> = [];
    w.hold = (uid) => void (without = uid);
    w.held = () => waiting.length;
    w.came = [];
    w.next = () => (waiting.shift()?.(), waiting.length);
    const add = EventSource.prototype.addEventListener;
    EventSource.prototype.addEventListener = function (this: EventSource, type: string, f: EventListener, o?: unknown) {
      return add.call(this, type, ((e: MessageEvent) => {
        if (type !== 'state' && type !== 'patch') return f.call(this, e);
        const say = (hide: boolean) => {
          const data = JSON.parse(e.data) as Data;
          const mine = (uid: string) => uid !== without && (!hide || known.has(uid));
          if (data.history) data.history = data.history.filter((x) => x.ref !== without);
          if (!hide) for (const uid of data.windowsDelta?.order ?? data.windows?.map((x) => x.uid) ?? []) known.add(uid);
          if (data.windows) data.windows = data.windows.filter((x) => mine(x.uid));
          if (data.windowsDelta) data.windowsDelta = { order: data.windowsDelta.order.filter(mine), changed: data.windowsDelta.changed.filter((x) => mine(x.uid)) };
          f.call(this, new MessageEvent(type, { data: JSON.stringify(data) }));
        };
        // What brings no list (a focus) isn't one of them.
        const list = /"windows(Delta)?":/.test(e.data);
        if (without) w.came.push(list ? 'list' : Object.keys(JSON.parse(e.data)).join());
        if (without && list) return void waiting.push(() => say(false));
        if (hiding) kept.push(() => say(false));
        say(hiding);
      }) as EventListener, o as AddEventListenerOptions);
    } as typeof add;
    w.seen = [];
    const look = () => {
      const main = document.querySelector('main');
      const backs = [...document.querySelectorAll('main [aria-label="Back"]')].filter((e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true })).map((e) => e.getBoundingClientRect());
      const now = { hash: location.hash.slice(1), inbox: !!main?.querySelector('.mission-inbox'), place: main?.textContent?.trim() === 'Opening…', box: !!main?.querySelector('[aria-label="Message"]'), backs: backs.map((b) => [b.x, b.y, b.width, b.height].join()).join(' ') };
      const last = w.seen.at(-1);
      if (!last || (Object.keys(now) as Array<keyof typeof now>).some((k) => last[k] !== now[k])) w.seen.push({ at: Math.round(performance.now()), ...now });
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.goto(`http://localhost:${ah.port}/#${at}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  await page.waitForTimeout(500);
  return { ctx, page };
}
const hide = (page: Page, on: boolean) => page.evaluate((x) => (window as unknown as Forced).hide(x), on);
const follow = (page: Page, uid: string) => page.evaluate((u) => void ((window as unknown as Forced).seen.splice(0), (location.hash = '#' + u)), uid);
const seen = (page: Page) => page.evaluate(() => (window as unknown as Forced).seen);
/** Its place was on show, then the session, and no frame after that goes back to the place. */
const stays = (was: Seen[]) => {
  const place = was.findIndex((x) => x.place);
  const there = was.findIndex((x, i) => i > place && x.box);
  assert.ok(place >= 0 && there > 0, `the place, then the session: ${JSON.stringify(was)}`);
  assert.deepEqual(was.slice(there).filter((x) => x.place), [], `never back to its place: ${JSON.stringify(was)}`);
};
const hash = (page: Page) => page.evaluate(() => location.hash.slice(1));
/** Something else of the host's changes: a list, without what's hidden. */
const change = (uid: string, name: string) => http(ah, 'PUT', `/api/sessions/${uid}/name`, { body: { name } }).then((r) => assert.equal(r.status, 200, r.body));
const box = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });

for (const [name, device] of [['a computer', devices['Desktop Chrome']], ['a phone', devices['iPhone 15']]] as const)
  test(`a link to a session started a moment ago opens it, by way of its own place and never the Inbox: ${name}`, { skip, timeout: 60_000 }, async () => {
    const one = await launch(ah, 'codex', ah.project);
    const { defaultBrowserType: _, ...look } = device;
    const { ctx, page } = await open(one.uid, look as typeof device);
    await hide(page, true);
    const next = await launch(ah, 'codex', ah.project);
    await follow(page, next.uid);
    // Two lists without it. It used to be sent to the Inbox by the second, for good.
    await change(one.uid, 'first');
    await page.waitForTimeout(450);
    // Its place: nothing in it to press or to type in, but a phone's Back, where the session's own will be.
    const presses = () => page.evaluate(() => [...document.querySelectorAll('main :is(a, button, input, textarea, [tabindex], [contenteditable])')].map((x) => x.getAttribute('aria-label') ?? x.outerHTML.slice(0, 80)));
    assert.deepEqual(await presses(), name === 'a phone' ? ['Back'] : []);
    const waiting = name === 'a phone' ? await page.locator('main').getByRole('button', { name: 'Back', exact: true }).boundingBox() : null;
    assert.equal(await page.title(), 'Opening… · ah');
    await change(one.uid, 'second');
    // The host's own list has it, whatever the stream says.
    await box(page).waitFor({ timeout: 8000 });
    assert.equal(await hash(page), next.uid);
    // The stream goes on with lists from before it.
    await change(one.uid, 'third');
    await page.waitForTimeout(600);
    const was = await seen(page);
    stays(was);
    // In every frame, not by asking for it now: the place's Back gives way to the session's, and one asked for just then is on neither.
    if (waiting) assert.deepEqual([...new Set(was.map((x) => x.backs))], [[waiting.x, waiting.y, waiting.width, waiting.height].join()], 'Back stays where it was as the session opens');
    assert.deepEqual(was.filter((x) => x.inbox), [], 'never the Inbox');
    await hide(page, false);
    await page.waitForTimeout(800);
    assert.equal(await hash(page), next.uid, 'and it stays');
    await ctx.close();
  });

test('a link to a session there is none of ends on the Inbox, and Back doesn\u2019t lead to it again', { skip, timeout: 60_000 }, async () => {
  const one = await launch(ah, 'codex', ah.project);
  const { ctx, page } = await open(one.uid);
  const asked: number[] = [];
  page.on('request', (r) => void (new URL(r.url()).pathname === '/api/state' && asked.push(Date.now())));
  await follow(page, 'deadbeef');
  await until(async () => (await hash(page)) === '', 5000, 'the Inbox');
  assert.ok(asked.length >= 1 && asked.length <= 4, `the host was asked, a few times at most: ${asked.length}`);
  await page.locator('main .mission-inbox').waitFor({ timeout: 3000 });
  await page.goBack();
  await until(async () => (await hash(page)) === one.uid, 3000, 'where you were before it');
  await box(page).waitFor();
  await ctx.close();
});

test('found by asking, it isn\u2019t given up for lists from before it that were still on their way', { skip, timeout: 60_000 }, async () => {
  const one = await launch(ah, 'codex', ah.project);
  const { ctx, page } = await open(one.uid);
  await hide(page, true);
  const next = await launch(ah, 'codex', ah.project);
  await follow(page, next.uid);
  await until(async () => (await seen(page)).some((x) => x.box && x.hash === next.uid && x.at > 0) && (await page.title()).startsWith('Opening') === false, 8000, 'found');
  await change(one.uid, 'late one');
  await page.waitForTimeout(300);
  await change(one.uid, 'late two');
  await page.waitForTimeout(300);
  await change(one.uid, 'late three');
  await page.waitForTimeout(300);
  await hide(page, false);
  await box(page).waitFor({ timeout: 4000 });
  assert.equal(await hash(page), next.uid);
  assert.deepEqual((await seen(page)).filter((x) => x.inbox), []);
  stays(await seen(page));
  await ctx.close();
});

for (const how of ['ended', 'gone from every list'] as const)
  test(`found by asking and then really ${how}, it isn\u2019t kept on the page`, { skip, timeout: 60_000 }, async () => {
    const one = await launch(ah, 'codex', ah.project);
    const { ctx, page } = await open(one.uid);
    await hide(page, true);
    const next = await launch(ah, 'codex', ah.project);
    await follow(page, next.uid);
    // The session left has a box as well, and is there until the page changes.
    await until(async () => (await seen(page)).some((x) => x.place), 3000, 'its place');
    await box(page).waitFor({ timeout: 8000 });
    await change(one.uid, `older than ${how}`);
    await page.waitForTimeout(500);
    assert.ok(await box(page).isVisible(), 'kept for a list from before it');
    if (how === 'ended') {
      const done = await http(ah, 'POST', `/api/sessions/${next.uid}/terminate`);
      assert.equal(done.status, 200, done.body);
      await page.locator('main').getByRole('button', { name: 'Resume', exact: true }).waitFor({ timeout: 8000 });
      assert.equal(await hash(page), next.uid, 'its own page, as one that ended');
    } else {
      // The host itself says so from now on.
      await page.route('**/api/state', async (r) => {
        const res = await r.fetch();
        const s = (await res.json()) as { windows: Array<{ uid: string }> };
        s.windows = s.windows.filter((w) => w.uid !== next.uid);
        await r.fulfill({ response: res, json: s });
      });
      await until(async () => (await hash(page)) === '', 8000, 'the Inbox');
      await page.locator('main .mission-inbox').waitFor({ timeout: 3000 });
    }
    stays(await seen(page));
    await page.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  });

test('a host whose own list is a pass behind isn\u2019t taken at its first word', { skip, timeout: 60_000 }, async () => {
  const one = await launch(ah, 'codex', ah.project);
  const { ctx, page } = await open(one.uid);
  await hide(page, true);
  const next = await launch(ah, 'codex', ah.project);
  // It answers with its last pass (core.ts), which may have been made before the session was started.
  const from = Date.now();
  let behind = 0;
  await page.route('**/api/state', async (r) => {
    const res = await r.fetch();
    const s = (await res.json()) as { windows: Array<{ uid: string }> };
    if (Date.now() - from < 1900) (behind++, (s.windows = s.windows.filter((w) => w.uid !== next.uid)));
    await r.fulfill({ response: res, json: s });
  });
  await follow(page, next.uid);
  await until(async () => Date.now() - from > 1900, 5000, 'the next pass');
  await hide(page, false);
  await box(page).waitFor({ timeout: 8000 });
  await page.waitForTimeout(800);
  assert.equal(await hash(page), next.uid);
  assert.ok(behind > 0, 'it was asked while behind');
  assert.deepEqual((await seen(page)).filter((x) => x.inbox), []);
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});

test('a link to a session on a machine there is none of is on the Inbox at once, and nothing is said to be out of reach', { skip, timeout: 60_000 }, async () => {
  const one = await launch(ah, 'codex', ah.project);
  const { ctx, page } = await open(one.uid);
  const asked: string[] = [];
  page.on('request', (r) => void (new URL(r.url()).pathname.startsWith('/h/') && asked.push(r.url())));
  await follow(page, 'nowhere/deadbeef');
  await page.locator('main .mission-inbox').waitFor({ timeout: 2000 });
  await change(one.uid, 'on');
  await until(async () => (await hash(page)) === '', 5000, 'the Inbox');
  assert.deepEqual(asked, []);
  assert.deepEqual((await seen(page)).filter((x) => x.place), []);
  await ctx.close();
});

test('gone elsewhere meanwhile, you stay there', { skip, timeout: 60_000 }, async () => {
  const [one, other] = await Promise.all([launch(ah, 'codex', ah.project), launch(ah, 'codex', ah.project)]);
  const { ctx, page } = await open(one.uid);
  await hide(page, true);
  const next = await launch(ah, 'codex', ah.project);
  // The host's answer comes when you've left.
  let answer = () => {};
  const left = new Promise<void>((r) => (answer = r));
  let asked = false;
  await page.route('**/api/state', async (r) => ((asked = true), await left, await r.continue()));
  await follow(page, next.uid);
  await until(async () => asked, 5000, 'the host asked');
  await page.locator(`a.side-session[href$="${other.uid}"]`).click();
  await box(page).waitFor();
  answer();
  await hide(page, false);
  await page.waitForTimeout(1500);
  assert.equal(await hash(page), other.uid);
  // One that was nowhere, left the same way.
  await follow(page, 'deadbeef');
  await page.waitForTimeout(300);
  await page.locator(`a.side-session[href$="${one.uid}"]`).click();
  await page.waitForTimeout(4000);
  assert.equal(await hash(page), one.uid);
  await ctx.close();
});

for (const how of ['Back', 'swipe']) test(`a phone\u2019s ${how} leaves the place and ends the waiting, and what comes later doesn\u2019t pull you back`, { skip, timeout: 60_000 }, async () => {
  const one = await launch(ah, 'codex', ah.project);
  const { defaultBrowserType: _, ...phone } = devices['iPhone 15'];
  const { ctx, page } = await open(one.uid, phone as typeof devices['iPhone 15']);
  await hide(page, true);
  const next = await launch(ah, 'codex', ah.project);
  let asked = 0;
  await page.route('**/api/state', (r) => (asked++, r.abort('internetdisconnected')));
  await follow(page, next.uid);
  await page.locator('main .hint.opening').waitFor();
  await page.waitForTimeout(1500);
  assert.ok(asked > 0, 'it was asked');
  if (how === 'Back') await page.locator('main').getByRole('button', { name: 'Back', exact: true }).tap({ timeout: 3000 });
  else await swipe(ctx, page);
  await until(async () => (await hash(page)) === '', 2000, 'the Inbox');
  const then = asked;
  await page.waitForTimeout(2500);
  assert.equal(asked, then, 'nobody is waiting, so nothing is asked');
  await page.unroute('**/api/state');
  await hide(page, false);
  await page.waitForTimeout(1500);
  assert.equal(await hash(page), '');
  assert.equal(await page.locator('main .mission-inbox').count(), 1);
  await ctx.close();
});
/** A finger from the left third to the right, through Chromium's own touch. */
async function swipe(ctx: BrowserContext, page: Page) {
  const { width, height } = page.viewportSize()!;
  const cdp = await ctx.newCDPSession(page);
  const at = (part: number) => [{ x: width * part, y: height / 2, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0.3) });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(0.3 + (0.55 * i) / 12) });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('a host that doesn\u2019t answer: the Inbox after ten seconds, and the session once it does', { skip, timeout: 60_000 }, async () => {
  const one = await launch(ah, 'codex', ah.project);
  const { ctx, page } = await open(one.uid);
  await hide(page, true);
  const next = await launch(ah, 'codex', ah.project);
  await page.route('**/api/state', (r) => r.abort('internetdisconnected'));
  await follow(page, next.uid);
  await page.waitForTimeout(8500);
  assert.deepEqual((await seen(page)).filter((x) => x.inbox), []);
  await page.locator('main .mission-inbox').waitFor({ timeout: 4000 });
  await page.unroute('**/api/state');
  await hide(page, false);
  await box(page).waitFor({ timeout: 5000 });
  assert.equal(await hash(page), next.uid);
  await ctx.close();
});

for (const how of ['as it goes', 'once the page has left it'])
  test(`the session you were on goes, and the browser\u2019s Back ${how} leads to the one before it`, { skip, timeout: 60_000 }, async () => {
    const [one, before] = await Promise.all([launch(ah, 'codex', ah.project), launch(ah, 'codex', ah.project)]);
    const { ctx, page } = await open(before.uid);
    await page.locator(`a.side-session[href$="${one.uid}"]`).click();
    await until(async () => (await page.evaluate(() => history.state?.ah?.selected)) === one.uid, 3000, 'there');
    await page.waitForTimeout(600);
    await page.evaluate((u) => (window as unknown as Forced).hold(u), one.uid);
    for (const n of [1, 2]) {
      await change(before.uid, `name ${n}`);
      await until(() => page.evaluate((x) => (window as unknown as Forced).held() >= x, n), 8000, `list ${n}`);
    }
    await page.evaluate(() => (window as unknown as Forced).next());
    await page.waitForTimeout(300);
    if (how === 'as it goes') await page.evaluate(() => (history.back(), void (window as unknown as Forced).next()));
    else {
      await page.evaluate(() => (window as unknown as Forced).next());
      await until(async () => (await hash(page)) === '', 3000, 'the Inbox');
      await page.goBack();
    }
    await page.waitForTimeout(1200);
    assert.equal(await hash(page), before.uid);
    await box(page).waitFor({ timeout: 3000 });
    await ctx.close();
  });

/** The page's move is drawn only after `ms`, as when a busy browser takes its picture of the old view. */
const slowly = (page: Page, ms: number) =>
  page.evaluate((x) => {
    (document as unknown as { startViewTransition: (cb: () => void) => unknown }).startViewTransition = (cb) => {
      const done = new Promise<void>((r) => setTimeout(() => (cb(), r()), x));
      return { ready: done, finished: done, updateCallbackDone: done, skipTransition: () => {} };
    };
  }, ms);

test('a session gone from the list has until the next list to come back: what the host says of something else doesn\u2019t end that', { skip, timeout: 60_000 }, async () => {
  const [one, other] = await Promise.all([launch(ah, 'codex', ah.project), launch(ah, 'codex', ah.project)]);
  const { ctx, page } = await open(one.uid);
  const came = () => page.evaluate(() => (window as unknown as Forced).came);
  await page.evaluate((u) => (window as unknown as Forced).hold(u), one.uid);
  await change(other.uid, 'first');
  await until(() => page.evaluate(() => (window as unknown as Forced).held() >= 1), 8000, 'the first list');
  await page.evaluate(() => (window as unknown as Forced).next());
  await page.locator('main .mission-inbox').waitFor();
  // Another device goes to the other session: that's said, and there's no list with it.
  const before = (await came()).length;
  const said = await http(ah, 'POST', '/api/focus', { body: { key: other.uid, device: 'Another', client: 'another-device' } });
  assert.equal(said.status, 200, said.body);
  await until(async () => (await came()).slice(before).some((x) => x !== 'list'), 8000, 'the host says where the other device is');
  await page.waitForTimeout(300);
  assert.equal(await hash(page), one.uid, `still its place: ${(await came()).join(' | ')}`);
  await change(other.uid, 'second');
  await until(() => page.evaluate(() => (window as unknown as Forced).held() >= 1), 8000, 'the second list');
  await page.evaluate(() => (window as unknown as Forced).next());
  await until(async () => (await hash(page)) === '', 3000, 'the Inbox, by the second list');
  await ctx.close();
});

for (const how of ['a link', 'a press in the sidebar'])
  test(`the session you were on goes as you leave it by ${how}: you get where you were going`, { skip, timeout: 60_000 }, async () => {
    const [one, other] = await Promise.all([launch(ah, 'codex', ah.project), launch(ah, 'codex', ah.project)]);
    const { ctx, page } = await open(one.uid);
    // Two lists without it, as after a relaunch asked for elsewhere: the second is the one that sends you to the Inbox.
    await page.evaluate((u) => (window as unknown as Forced).hold(u), one.uid);
    for (const name of ['first', 'second']) {
      await change(other.uid, name);
      await until(() => page.evaluate((n) => (window as unknown as Forced).held() >= n, name === 'first' ? 1 : 2), 8000, `the ${name} list`);
    }
    await page.evaluate(() => (window as unknown as Forced).next());
    await page.locator('main .mission-inbox').waitFor();
    assert.equal(await hash(page), one.uid, 'one list of grace');
    if (how === 'a link') {
      // Followed once the page has drawn the second list and before it acts on it: the list's new name in the sidebar is the sign.
      await page.evaluate((u) => {
        const drawn = new MutationObserver(() => (drawn.disconnect(), void (location.hash = `#${u}`)));
        drawn.observe(document.body, { subtree: true, childList: true, characterData: true });
        (window as unknown as Forced).next();
      }, other.uid);
    } else {
      await slowly(page, 400);
      await page.locator(`a.side-session[href$="${other.uid}"]`).evaluate((a: HTMLElement) => a.click());
      await page.waitForTimeout(100);
      await page.evaluate(() => (window as unknown as Forced).next());
    }
    await page.waitForTimeout(1200);
    assert.equal(await hash(page), other.uid);
    await box(page).waitFor({ timeout: 3000 });
    await ctx.close();
  });

test('the host\u2019s last no comes as you leave the place: you get where you were going', { skip, timeout: 60_000 }, async () => {
  const one = await launch(ah, 'codex', ah.project);
  const { ctx, page } = await open(one.uid);
  await slowly(page, 900);
  let asks = 0;
  await page.route('**/api/state', async (r) => {
    // Pressed while the third is on its way; it's there before the page has gone.
    if (++asks === 3) await page.evaluate((u) => document.querySelector<HTMLElement>(`a.side-session[href$="${u}"]`)!.click(), one.uid);
    await r.continue();
  });
  await follow(page, 'deadbeef');
  await until(async () => asks >= 3, 8000, 'the third ask');
  await page.waitForTimeout(2000);
  assert.equal(await hash(page), one.uid);
  await box(page).waitFor({ timeout: 3000 });
  await ctx.close();
});

test('a session that was here and went isn\u2019t waited for: no place kept, as it was', { skip, timeout: 60_000 }, async () => {
  const [one, other] = await Promise.all([launch(ah, 'codex', ah.project), launch(ah, 'codex', ah.project)]);
  const { ctx, page } = await open(one.uid);
  await follow(page, other.uid);
  await box(page).waitFor();
  const ended = await http(ah, 'POST', `/api/sessions/${other.uid}/terminate`);
  assert.equal(ended.status, 200, ended.body);
  await page.waitForTimeout(2500);
  assert.deepEqual((await seen(page)).filter((x) => x.place), []);
  await ctx.close();
});
