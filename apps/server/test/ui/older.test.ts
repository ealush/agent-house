// Earlier messages (docs/spec, SES-08): read as you come to the top, one request at a time, and never moving
// the line you're reading. The page alone, its host stood in for, so an answer can be late, wrong or missing.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page, type Route } from 'playwright-core';
import { build } from 'vite';
import { until } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', file + '.json'), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable']
  .find((p): p is string => !!p && existsSync(p));
const skip = executablePath ? false : 'no Chromium';
const SHOTS = process.env.AH_UI_SHOTS;

let browser: Browser;
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';

before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-older-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = withoutWorker(await chromium.launch({ executablePath }));
});

after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const PAGE = 40;
const NEWEST = 400;
const now = Math.floor(Date.now() / 1000);
/** Entry `seq`: one of yours, then six of the agent's, of one line to six. A page of 40 begins in the middle of a turn. */
const entry = (seq: number) => ({ seq, id: `e${seq}`, role: seq % 7 === 1 ? 'user' : 'assistant', step: 'message', at: now - 90_000 + seq * 60, parts: [{ type: 'text', text: `Message ${seq}. ${'Enough words here to take a line or two. '.repeat(1 + (seq % 6))}` }] });
/** A step of one long turn: it folds into the turn's one line with the others. */
const step = (seq: number) => ({ seq, id: `e${seq}`, role: 'assistant', step: 'message', at: now - 90_000 + seq, parts: [{ type: 'tool_call', call: { id: `c${seq}`, name: 'Read', args: { file_path: `src/file${seq}.ts` } } }, { type: 'tool_result', result: { callId: `c${seq}`, text: 'export {}', isError: false } }] });
/** The page of history before `before`, as the host answers it: up to `steps`, that turn's. */
const pageBefore = (before: number, steps = 0) => {
  const from = Math.max(1, before - PAGE);
  return { entries: Array.from({ length: before - from }, (_, i) => (from + i <= steps ? step : entry)(from + i)), hasOlder: from > 1 };
};
type Answer = { after?: number; status?: number; gone?: boolean; held?: Promise<unknown> };

/** A session's conversation, its newest 40 of 400 messages in. `answer` is how the host answers a request for earlier ones, from now on; `place`, the message you were at when you left; `steps`, how many of one turn come before the last 30 messages. */
async function open(phone: boolean, answer: Answer = {}, { place, steps = 0 }: { place?: number; steps?: number } = {}) {
  const HEAD = steps ? steps + 30 : NEWEST;
  const state = fixture('state');
  const session = { ...state.windows[0], agent: 'claude', launch: 'claude', feed: 'claude', status: 'idle', ask: undefined, uid: 'a1b2c3d4', harnessId: 'a1b2c3d4', id: '@1', name: 'keys', title: 'Rotate API keys', cwd: '/home/me/code/orbit-infra', project: 'orbit-infra', projectPath: '/home/me/code/orbit-infra', branch: 'main', worktree: false, activity: now - 660, createdAt: now - 90_000, contentAt: now - 660 };
  Object.assign(state, { windows: [session], history: [], runs: [], decisions: [], notes: { cursor: 1, count: 0 } });
  const feed = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: true, floor: 0, head: HEAD, entries: pageBefore(HEAD + 1, steps).entries };
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1200, height: 760 }, isMobile: phone, hasTouch: phone });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await overHttp(page);
  await page.addInitScript(({ state, feed, place }) => {
    localStorage.setItem('ah.view', 'gui');
    if (place) localStorage.setItem('ah.places', JSON.stringify([[`${state.hostname}\ta1b2c3d4`, { seq: place, at: 0 }]]));
    const w = window as unknown as { __host: { gone: boolean; streams: Set<Events>; go(): void }; EventSource: unknown };
    /** The host's streams: the state's, and the conversation's, which goes on from what the page has. */
    class Events extends EventTarget {
      static CLOSED = 2;
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 0;
      onerror: null | (() => void) = null;
      transcript: boolean;
      constructor(url: string) {
        super();
        this.transcript = url.includes('/feed/');
        if (this.transcript) w.__host.streams.add(this);
        setTimeout(() => {
          if (this.readyState === 2) return;
          if (this.transcript && w.__host.gone) return this.fail();
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
          const said = !this.transcript ? state : url.includes('after=') ? { ...feed, reason: 'resume', entries: [] } : feed;
          this.dispatchEvent(new MessageEvent(this.transcript ? 'snapshot' : 'state', { data: JSON.stringify(said) }));
        }, 30);
      }
      fail() {
        this.readyState = 2;
        w.__host.streams.delete(this);
        this.onerror?.();
      }
      close() {
        this.readyState = 2;
        w.__host.streams.delete(this);
      }
    }
    w.__host = { gone: false, streams: new Set(), go: () => { w.__host.gone = true; for (const s of [...w.__host.streams]) s.fail(); } };
    w.EventSource = Events;
  }, { state, feed, place });
  /** When each request for earlier messages came, and which one is still out. */
  const asked: number[] = [];
  const out = { now: 0, most: 0 };
  const host = { ...answer };
  const older = async (route: Route, before: number) => {
    asked.push(Date.now());
    out.most = Math.max(out.most, ++out.now);
    const { after = 0, status = 200, gone = false, held } = host;
    await held;
    if (after) await new Promise((r) => setTimeout(r, after));
    out.now--;
    if (gone) return route.abort('connectionrefused').catch(() => {});
    return route.fulfill(status === 200 ? { json: pageBefore(before, steps) } : { status, json: { error: 'the host is having trouble' } }).catch(() => {});
  };
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (api.endsWith('/feed') && url.searchParams.has('before')) return older(route, Number(url.searchParams.get('before')));
    const json = /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/state') ? state :
      api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') :
      api === '/api/notes' ? { notes: [], cursor: 1, more: false } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {};
    return route.fulfill({ json });
  });
  await page.goto(`https://ah.test/#${session.uid}`);
  await page.getByText(`Message ${HEAD}.`).waitFor();
  const button = page.locator('.gui-older');
  await button.waitFor({ state: 'attached' });
  await page.waitForTimeout(300);
  // Every frame: where the feed is, the entry on its first line and where that stands, and what the button says.
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __scroller: HTMLElement };
    w.__frames = [];
    let el = document.querySelector<HTMLElement>('.gui-feed')!;
    while (el && !(el.scrollHeight > el.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement!;
    w.__scroller = el;
    const look = () => {
      const lines: Record<number, number> = {};
      // One element each: yours is its bubble. Its words in there begin lower, and come over the edge of the screen on their own.
      for (const p of document.querySelectorAll<HTMLElement>('.gui-feed p:not(.bubble p), .gui-feed .bubble')) {
        const seq = Number(/^Message (\d+)\./.exec(p.textContent ?? '')?.[1]);
        const r = p.getBoundingClientRect();
        if (seq && r.bottom > 0 && r.top < innerHeight) lines[seq] = r.top;
      }
      const b = document.querySelector<HTMLElement>('.gui-older');
      w.__frames.push({ t: performance.now(), top: el.scrollTop, lines, says: b?.innerText.trim() ?? '', high: b?.getBoundingClientRect().height ?? 0 });
      requestAnimationFrame(look);
    };
    look();
  });
  const cdp = await ctx.newCDPSession(page);
  /** One gesture: `by` px up the page (down when negative), with a finger, which may go past the top, or the wheel. */
  const up = async (by: number) => {
    const steps = Math.max(4, Math.ceil(Math.abs(by) / 60));
    if (!phone) {
      await page.mouse.move(600, 380);
      for (let i = 0; i < steps; i++) {
        await page.mouse.wheel(0, -by / steps);
        await page.waitForTimeout(16);
      }
      return;
    }
    const y0 = by > 0 ? 200 : 700;
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 195, y }] });
    await touch('touchStart', y0);
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', y0 + (by * i) / steps);
      await page.waitForTimeout(16);
    }
    await touch('touchEnd');
  };
  const toTop = async () => {
    for (let i = 0; i < 80 && (await page.evaluate(() => (window as unknown as { __scroller: HTMLElement }).__scroller.scrollTop)) > 0; i++) await up(phone ? 500 : 1500);
  };
  const frames = () => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
  const clear = () => page.evaluate(() => void ((window as unknown as { __frames: Frame[] }).__frames = []));
  /** The feed once it has come to rest (a finger's flick glides on): its last frame. */
  const rest = async () => {
    await page.waitForFunction(() => {
      const f = (window as unknown as { __frames: Frame[] }).__frames;
      const last = f.at(-1)!;
      return last.t - f[0].t > 300 && f.filter((x) => last.t - x.t < 300).every((x) => x.top === last.top);
    });
    return (await frames()).at(-1)!;
  };
  return { ctx, page, rest, button, host, asked, out, up, toTop, frames, clear, go: () => page.evaluate(() => (window as unknown as { __host: { go(): void } }).__host.go()), back: () => page.evaluate(() => void ((window as unknown as { __host: { gone: boolean } }).__host.gone = false)) };
}
type Frame = { t: number; top: number; lines: Record<number, number>; says: string; high: number };

const SAYS = { idle: 'Earlier messages', loading: 'Loading…', failed: "Couldn't load earlier messages. Try again" };
/** Every line that was in the middle of the screen is where it was. */
const still = (a: Frame, b: Frame) => {
  for (const [seq, y] of Object.entries(a.lines)) {
    if (y < 60 || y > 600) continue;
    assert.ok(seq in b.lines, `message ${seq} was ${Math.round(y)} px down and is off the screen: ${Object.keys(b.lines).join(', ')} are on it`);
    assert.ok(Math.abs(b.lines[+seq] - y) < 1, `message ${seq} moved ${b.lines[+seq] - y} px`);
  }
};
/** How far each line on screen in both frames moved. */
const moves = (a: Frame, b: Frame) => Object.keys(b.lines).filter((seq) => seq in a.lines).map((seq) => ({ seq, by: b.lines[+seq] - a.lines[+seq] }));

for (const phone of [true, false]) {
  const where = phone ? 'phone' : 'desktop';

  for (const [what, answer] of [['answers 500', { status: 500 }], ['is gone', { gone: true }]] as const) {
    test(`${where}: a host that ${what} is asked once in a gesture, and the button says so, as high as before`, { skip, timeout: 60_000 }, async () => {
      const o = await open(phone, answer);
      const [high] = (await o.frames()).map((f) => f.high);
      await o.toTop();
      await until(async () => (await o.button.innerText()).trim() === SAYS.failed, 5000, 'the button says it failed');
      const before = o.asked.length;
      const from = Date.now();
      // Six gestures at the top, each well within the pause that follows a failure.
      for (let i = 0; i < 6; i++) {
        await o.up(-140);
        await o.up(200);
      }
      const secs = (Date.now() - from) / 1000;
      // The pauses are 2, 4, 8 … s: this many fit in the time it took, and one gesture asks at most once.
      const most = Math.min(6, Math.ceil(Math.log2(secs / 2 + 1)));
      const during = o.asked.length - before;
      assert.ok(before <= 2 && during <= most, `${before} on the way up, then ${during} in ${secs.toFixed(1)} s of six gestures (at most ${most})`);
      const frames = await o.frames();
      assert.deepEqual([...new Set(frames.map((f) => f.high))], [high], 'one height, whatever it says');
      // At rest nothing asks and nothing moves.
      const resting = await o.rest();
      const rested = o.asked.length;
      await o.clear();
      await o.page.waitForTimeout(1200);
      assert.equal(o.asked.length, rested, 'nothing asked at rest');
      for (const f of await o.frames()) still(resting, f);
      if (SHOTS) await o.page.screenshot({ path: join(SHOTS, `failed-${where}.png`) });
      // The button asks at once, whatever the pause.
      o.host.status = 200;
      o.host.gone = false;
      await o.button.click();
      await o.page.getByText('Message 355.').waitFor({ state: 'attached' });
      await o.ctx.close();
    });
  }

  // At the very top, where the button is, and a little under it.
  for (const [at, down] of [['at the very top', 0], ['a little under the top', 140]] as const) {
    test(`${where}, ${at}: a page that comes late leaves the line you read where it is`, { skip, timeout: 60_000 }, async () => {
      const o = await open(phone, { after: 4000 });
      await o.toTop();
      await until(async () => (await o.button.innerText()).trim() === SAYS.loading, 5000, 'a request is out');
      if (SHOTS && !down) await o.page.screenshot({ path: join(SHOTS, `loading-${where}.png`) });
      if (down) await o.up(-down);
      const before = await o.rest();
      await o.clear();
      // 361 to 400 are here; the page before begins in the middle of the same turn of the agent's.
      await o.page.getByText('Message 355.').waitFor({ state: 'attached' });
      await o.page.waitForTimeout(600);
      for (const f of await o.frames()) still(before, f);
      assert.equal(o.out.most, 1, 'one request at a time');
      await o.ctx.close();
    });
  }

  test(`${where}: a page that comes in the middle of a gesture moves the line no further than the gesture did`, { skip, timeout: 60_000 }, async () => {
    const o = await open(phone, { after: 1500 });
    await o.toTop();
    await until(async () => (await o.button.innerText()).trim() === SAYS.loading, 5000, 'a request is out');
    await o.clear();
    // Slowly down, for as long as it takes to come.
    for (let i = 0; i < 14; i++) await o.up(-60);
    await o.page.getByText('Message 355.').waitFor({ state: 'attached' });
    const frames = await o.frames();
    for (const [i, f] of frames.slice(1).entries()) assert.ok(moves(frames[i], f).length, `from one frame to the next all of ${Object.keys(frames[i].lines).join(', ')} went, for ${Object.keys(f.lines).join(', ')}`);
    const jumps = frames.slice(1).flatMap((f, i) => moves(frames[i], f)).filter((m) => m.by > 1 || m.by < -130);
    assert.deepEqual(jumps, [], 'every frame, the lines go up by what was scrolled');
    await o.ctx.close();
  });

  test(`${where}: a line that comes over the edge of the screen is measured as one line, yours too`, { skip, timeout: 60_000 }, async () => {
    const o = await open(phone, { status: 500 });
    await o.toTop();
    await o.rest();
    // 2 px a frame, past message 372, which is yours: from under the screen till it is in sight.
    const seen = await o.page.evaluate(async () => {
      const w = window as unknown as { __frames: Frame[]; __scroller: HTMLElement };
      const mine = [...document.querySelectorAll<HTMLElement>('.gui-feed .bubble')].find((b) => b.textContent?.startsWith('Message 372.'))!;
      const frame = () => new Promise(requestAnimationFrame);
      w.__scroller.scrollTop += mine.getBoundingClientRect().top - innerHeight - 6;
      for (let i = 0; i < 4; i++) await frame();
      w.__frames = [];
      for (let i = 0; i < 20; i++) {
        w.__scroller.scrollTop += 2;
        await frame();
      }
      return w.__frames;
    });
    assert.ok(!(372 in seen[0].lines) && 372 in seen.at(-1)!.lines, 'it came into sight');
    assert.deepEqual(seen.slice(1).flatMap((f, i) => moves(seen[i], f)).filter((m) => m.by > 0.5), [], 'no line goes down as the feed goes up');
    await o.ctx.close();
  });

  test(`${where}: nothing is asked while the host is gone, and once it's back it is, once`, { skip, timeout: 60_000 }, async () => {
    const o = await open(phone, { gone: true });
    await o.go();
    await o.toTop();
    for (let i = 0; i < 3; i++) {
      await o.up(-140);
      await o.up(200);
    }
    assert.equal(o.asked.length, 0, 'asked without a connection');
    assert.equal((await o.button.innerText()).trim(), SAYS.idle, 'nor says it is loading');
    const before = await o.rest();
    o.host.gone = false;
    await o.back();
    await o.page.getByText('Message 355.').waitFor({ state: 'attached', timeout: 8000 });
    await o.page.waitForTimeout(500);
    assert.equal(o.asked.length, 1, 'once');
    const [after] = (await o.frames()).slice(-1);
    still(before, after);
    await o.ctx.close();
  });
}

test('going back to a place further up doesn\'t ask a failing host again and again', { skip, timeout: 60_000 }, async () => {
  const o = await open(false, { status: 500 }, { place: 200 });
  await o.page.waitForTimeout(1500);
  assert.ok(o.asked.length >= 1 && o.asked.length <= 2, `${o.asked.length} requests in about 2 s`);
  o.host.status = 200;
  await o.page.getByText('Message 200.').waitFor({ timeout: 15_000 });
  await o.ctx.close();
});

for (const phone of [true, false]) {
  test(`${phone ? 'phone' : 'desktop'}: a turn of 2,000 folded steps comes in four pages at most without a gesture`, { skip, timeout: 60_000 }, async () => {
    const come = Promise.withResolvers<void>();
    const o = await open(phone, { held: come.promise }, { steps: 2000 });
    await o.toTop();
    await until(() => o.asked.length === 1, 5000, 'the first is asked for');
    // It was asked for from 200 px below the top, by whichever swipe came that near; how many more it took to
    // the top depends on how far each one glides. So one more, while that page is still out: counted from it.
    await o.page.waitForTimeout(500); // a wheel turned again within 300 ms is the same gesture
    await o.up(60);
    const before = await o.rest();
    assert.equal(o.asked.length, 1, 'one request at a time');
    come.resolve();
    const settled = async () => {
      let n = -1;
      while (n !== o.asked.length || o.out.now) {
        n = o.asked.length;
        await o.page.waitForTimeout(700);
      }
      return n;
    };
    const few = await settled();
    assert.equal(few - 1, 4, 'four pages, then it waits for you');
    still(before, await o.rest());
    // The next gesture goes on from there, four more at most.
    await o.up(-60);
    await o.up(200);
    const more = await settled();
    assert.ok(more > few && more <= few + 8, `${more - few} after another gesture or two`);
    assert.equal(o.out.most, 1, 'one request at a time');
    await o.ctx.close();
  });
}
