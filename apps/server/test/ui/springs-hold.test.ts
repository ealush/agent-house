// What opens grows out of what you pressed; what closes is gone at once, and a phone's sheet slides out, both as before
// (the design of 28 December, "Motion").
// Written before the movement: this is what it must hold, however it's made.
//  - It's uncovered from the edge nearest to the button, its words at their final size: .30 s / .78, there within
//    340 ms, at most about 2 % past. Closed as it grows it doesn't wait for that, and opened again it grows anew.
//  - Reduce Motion: nothing moves; it fades in within 120 ms.
//  - A press is never lost: from the first moment of opening it takes the line that will be there, uncovered or not, once,
//    and what's under the menu gets none. Keys work from then too. Closed, a menu takes no press.
//  - If the part that moves things doesn't come, everything still opens and closes.
// How much of it is seen is read from what's painted, down one line of the screen, so it holds for a clip, a mask
// and a transform alike. The conversation behind it is painted one flat color for that.
// The page's animations are slowed, so the end of a movement has to be the animation's own, not a timer's.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { chromium, firefox, webkit, type Browser, type CDPSession, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const skip = executablePath ? false : 'no Chromium';

let browser: Browser;
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-springs-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const ORBIT = 'bbe90020';
const now = Math.floor(Date.now() / 1000);
const ANSWERS = ['The studio disk', 'The atlas share'];

function stateOf() {
  const state = fixture('state');
  Object.assign(state, { review: null, interruptions: null, history: [], notices: null });
  state.jobs = {
    next: [], running: [], uncertain: [], over: [],
    waiting: [{ id: 'jb-where', runId: 'jr-where', name: 'Where should the nightly copy go?', title: 'Where should the nightly copy go?', body: 'Both have room.', askedAt: now - 60, options: ANSWERS, freeText: true, from: { uid: ORBIT, title: 'Orbit', agent: 'claude' } }],
  };
  state.windows = [{
    ...state.windows[0], uid: ORBIT, id: '@20', name: 'Orbit', title: 'Orbit', agent: 'claude', launch: 'claude', feed: 'claude', harnessId: ORBIT, status: 'idle', limit: null, queued: 0, unsent: 0, draft: null,
    supervision: null, pinned: false, lastActive: now - 60, busySince: null, turnSince: now - 300, askId: null, answerable: false, ask: null,
  }];
  return state;
}
const feed = {
  type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false,
  entries: Array.from({ length: 16 }, (_, i) => ({ seq: i + 1, id: String(i + 1), role: i % 2 ? 'assistant' : 'user', step: 'message', at: (now - 700 + i) * 1000, parts: [{ type: 'text', text: `Message ${i + 1}. Enough words here to take a line or two, on a phone at least.` }] })),
};

type How = { phone?: boolean; calm?: boolean; /** What a script asked for late gets, by its name: nothing found, or no answer at all. */ late?: (file: string) => 'gone' | 'silent' | null };
async function open({ phone = false, calm = false, late }: How = {}, by = browser) {
  const chrome = by === browser;
  const ctx = await by.newContext({ ...(phone ? { viewport: { width: 393, height: 852 }, isMobile: by.browserType().name() !== 'firefox', hasTouch: true } : { viewport: { width: 1440, height: 900 } }), reducedMotion: calm ? 'reduce' : 'no-preference' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  /** What was sent to the host: an answer among them is one given. */
  const posts: string[] = [];
  const scripts: string[] = [];
  let chosen = 0;
  page.on('filechooser', () => chosen++);
  await overHttp(page);
  await page.addInitScript((feed) => {
    localStorage.setItem('ah.view', 'gui');
    window.EventSource = class extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const talk = url.includes('/feed/');
        setTimeout(async () => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent(talk ? 'snapshot' : 'state', { data: talk ? JSON.stringify(feed) : await (await fetch('/api/state')).text() }));
        }, 10);
      }
      close() { this.readyState = 2; }
    } as unknown as typeof EventSource;
  }, feed);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const api = url.pathname;
    if (api.endsWith('.js')) {
      scripts.push(api);
      const how = late?.(api);
      if (how === 'silent') return;
      if (how === 'gone') return route.fulfill({ status: 404, body: 'Not found' });
    }
    const path = join(dist, api === '/' ? 'index.html' : api);
    if (existsSync(path)) return route.fulfill({ path });
    if (route.request().method() === 'POST' && /\/(decide|send|choose|answer|input)$/.test(api)) posts.push(api);
    return route.fulfill({ json: api.endsWith('/state') ? stateOf() : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/draft') ? { text: '', device: null, rev: 1, at: now }
      : /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
  });
  await page.goto(`https://ah.test/#${ORBIT}`);
  await page.locator('.composer textarea').first().waitFor();
  await page.locator('.gui .card-decision').waitFor();
  // (Only Chromium has one.)
  const cdp = chrome ? await ctx.newCDPSession(page) : (undefined as unknown as CDPSession);
  if (chrome) await cdp.send('Animation.enable');
  /** 1 is full speed. */
  const speed = (playbackRate: number) => cdp.send('Animation.setPlaybackRate', { playbackRate });
  return { ctx, page, cdp, speed, errors, posts, scripts, picked: () => chosen };
}

/**
 * What opens, by what's pressed. `from`: the edge it grows from, where that isn't the one nearest to the button. `read`: a menu grows
 * sideways too, so the line goes down where its button is (through its middle there's nothing at first, and then half of it at once);
 * a sheet comes over a page that's dimmed for it, which the line can't tell from the sheet, so its own box is read.
 */
type Thing = { name: string; phone: boolean; button: string; opens: string; from?: 'bottom'; read?: 'at the button' | 'its box' };
const THINGS: Thing[] = [
  { name: 'computer: the session\'s settings, from the message box', phone: false, button: '.composer-options-btn', opens: '.composer .popover' },
  { name: 'computer: what + offers', phone: false, button: '.composer-add', opens: '.composer .popover' },
  { name: 'computer: a message\'s menu', phone: false, button: '.msg-more', opens: '.ah-menu-popover', read: 'at the button' },
  { name: 'phone: the session\'s settings, from the message box', phone: true, button: '.composer-options-btn', opens: '.composer .popover' },
  { name: 'phone: what + offers', phone: true, button: '.composer-add', opens: '.composer .popover' },
  { name: 'phone: a message\'s menu, a sheet', phone: true, button: '.msg-more', opens: '.action-sheet', from: 'bottom', read: 'its box' },
];

type Frame = { t: number; /** How much of it is seen, px, and whether its edge at the button is. */ seen: number; near: boolean; /** How clearly, 0 to 1. */ op: number; /** Its first control's height and width. */ h: number; w: number };
type Rest = { top: number; bottom: number; x: number; h: number; w: number; from: 'top' | 'bottom'; /** The line down the screen, with it and without. */ open: number[][]; shut: number[][] };
type Probe = { __springs: { esc: number; pressed: number } };

/** Room above and below it, for what goes past its place. */
const ROOM = 30;
/** The colors down one line, a pixel each: a PNG one pixel wide. */
function pixels(png: Buffer): number[][] {
  const height = png.readUInt32BE(20);
  const each = png[25] === 6 ? 4 : 3;
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(data));
  const out: number[][] = [];
  for (let y = 0; y < height; y++) {
    const from = y * (each + 1);
    // One pixel a row: nothing to its left, so of PNG's filters only the one above counts (its half, for "average").
    const up = raw[from] === 2 || raw[from] === 4 ? 1 : raw[from] === 3 ? 0.5 : 0;
    out.push(Array.from({ length: each }, (_, i) => (raw[from + 1 + i] + Math.floor(up * (out[y - 1]?.[i] ?? 0))) & 255));
  }
  return out;
}
async function line(cdp: CDPSession, r: Pick<Rest, 'x' | 'top' | 'bottom'>): Promise<number[][]> {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip: { x: Math.round(r.x), y: Math.round(r.top) - ROOM, width: 1, height: Math.round(r.bottom - r.top) + 2 * ROOM, scale: 1 } });
  return pixels(Buffer.from(data, 'base64'));
}
const apart = (a: number[], b: number[]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
/** How far it's to be seen from the edge it grows from. */
function seenIn(now: number[][], rest: Rest): Pick<Frame, 'seen' | 'near' | 'op'> {
  const tall = Math.round(rest.bottom - rest.top);
  const full = rest.shut.map((c, y) => apart(c, rest.open[y]));
  const usual = [...full.slice(ROOM, ROOM + tall)].sort((a, b) => a - b)[tall >> 1];
  /** Its share at `d` px from that edge: 1 is as it looks at rest, 0 the page behind. */
  const share = (d: number) => {
    const y = rest.from === 'bottom' ? ROOM + tall - d : ROOM + d - 1;
    if (y < 0 || y >= now.length) return 0;
    const own = d >= 1 && d <= tall && full[y] > 60 ? full[y] : usual;
    return Math.min(1, apart(now[y], rest.shut[y]) / own);
  };
  const all = Array.from({ length: tall }, (_, i) => share(i + 1)).sort((a, b) => b - a);
  // Its clearest few: faint while it fades.
  const op = all[4] > 0.04 ? all[4] : 0;
  // (Right at its button the message box can have its very color: a little further along it's told apart.)
  let seen = 0;
  if (op) for (let d = 1; d <= tall + ROOM; d++) if (share(d) > op * 0.6) seen = d;
  return { seen, near: seen > 0 && Array.from({ length: 22 }, (_, i) => i + 3).some((d) => share(d) > op * 0.6), op };
}

/** Presses the button without a pointer: the one of a message that's well in sight. */
const press = (page: Page, sel: string) =>
  page.evaluate((s) => {
    const all = [...document.querySelectorAll<HTMLElement>(s)].filter((e) => e.getClientRects().length);
    const y = (e: HTMLElement) => e.getBoundingClientRect().y;
    const el = all.length > 1 ? all.sort((a, b) => Math.abs(y(a) - 220) - Math.abs(y(b) - 220))[0] : all[0];
    const w = window as unknown as Probe;
    if (w.__springs) w.__springs.pressed = performance.now();
    el.focus({ preventScroll: true });
    el.click();
    const r = el.getBoundingClientRect();
    return { y: y(el), h: r.height, x: r.x + r.width / 2 };
  }, sel);
const quiet = (page: Page) =>
  page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity), undefined, { polling: 100 });

/** Opens it once at full speed, to know it at rest; then it's closed again. */
async function atRest({ page, cdp }: Pick<Awaited<ReturnType<typeof open>>, 'page' | 'cdp'>, t: Thing): Promise<Rest> {
  // The conversation, one color; what's in it stays where it is and can be pressed.
  await page.addStyleTag({ content: '.gui-scroll { background: #0f0 !important; } .gui-scroll *, .card-decision, .card-decision * { opacity: 0 !important; }' });
  // A message's own comes with the conversation.
  await page.waitForFunction((s) => [...document.querySelectorAll(s)].some((e) => e.getClientRects().length), t.button);
  const button = await press(page, t.button);
  await page.locator(t.opens).waitFor();
  await page.waitForTimeout(150);
  await quiet(page);
  await page.waitForTimeout(100);
  const r = await page.evaluate((s) => {
    const el = [...document.querySelectorAll<HTMLElement>(s)].at(-1)!;
    const r = el.getBoundingClientRect();
    const c = el.querySelector<HTMLElement>('button, [role^="menuitem"]')!.getBoundingClientRect();
    return { top: r.top, bottom: Math.min(r.bottom, innerHeight), x: r.x + r.width / 2, h: c.height, w: c.width };
  }, t.opens);
  if (t.read === 'at the button') r.x = button.x;
  const painted = await line(cdp, r);
  await page.keyboard.press('Escape');
  await page.locator(t.opens).waitFor({ state: 'detached' });
  await quiet(page);
  await page.waitForTimeout(200);
  const at = button.y + button.h / 2;
  return { ...r, open: painted, shut: await line(cdp, r), from: t.from ?? (Math.abs(at - r.bottom) < Math.abs(at - r.top) ? 'bottom' : 'top') };
}

/** Writes down again and again how much of it is seen, until `stop`. */
async function watch({ page, cdp }: Pick<Awaited<ReturnType<typeof open>>, 'page' | 'cdp'>, { opens, read }: Thing, rest: Rest) {
  await page.evaluate(() => {
    const mine = { esc: 0, pressed: 0 };
    (window as unknown as Probe).__springs = mine;
    window.addEventListener('keydown', (e) => e.key === 'Escape' && (mine.esc = performance.now()), { capture: true, once: true });
  });
  const f: Frame[] = [];
  let on = true;
  const look = () => page.evaluate((s) => {
    const el = [...document.querySelectorAll<HTMLElement>(s)].at(-1);
    const [c, r] = [el?.querySelector<HTMLElement>('button, [role^="menuitem"]')?.getBoundingClientRect(), el?.getBoundingClientRect()];
    return { t: performance.now(), h: c?.height ?? 0, w: c?.width ?? 0, box: el && r ? { top: r.top, bottom: r.bottom, op: Number(getComputedStyle(el).opacity) } : null };
  }, opens);
  /** The same of its own box: how far it has come over the edge it comes from. */
  const boxed = (box: Awaited<ReturnType<typeof look>>['box']): Pick<Frame, 'seen' | 'near' | 'op'> => {
    const seen = box && box.op > 0.04 ? Math.max(0, Math.round(rest.bottom - box.top)) : 0;
    return { seen, near: seen > 0 && box!.bottom >= rest.bottom - 1, op: seen ? box!.op : 0 };
  };
  const going = (async () => {
    while (on) {
      const { box, ...was } = await look();
      const painted = await line(cdp, rest);
      const { t } = await look();
      f.push({ ...was, t: (was.t + t) / 2, ...(read === 'its box' ? boxed(box) : seenIn(painted, rest)) });
    }
  })();
  const until = async (is: (now: Frame) => boolean, what: string) => {
    for (const end = Date.now() + 25_000; !f.length || !is(f.at(-1)!); await new Promise((r) => setTimeout(r, 5))) assert.ok(Date.now() < end, `never: ${what} (${f.slice(-6).map((x) => x.seen)})`);
  };
  const stop = async () => {
    on = false;
    await going;
    return { f, ...(await page.evaluate(() => (window as unknown as Probe).__springs)) };
  };
  return { until, stop };
}

const SLOW = 0.06;
for (const t of THINGS) {
  test(`${t.name}: grows from its button's edge, its words at their size, and is gone as before`, { skip, timeout: 90_000 }, async () => {
    const it = await open(t);
    const { ctx, page, speed, errors } = it;
    try {
      const rest = await atRest(it, t);
      const tall = Math.round(rest.bottom - rest.top);
      await speed(SLOW);
      const film = await watch(it, t, rest);
      await press(page, t.button);
      await film.until((x) => x.seen >= tall - 1, 'open');
      await page.waitForTimeout(400 / SLOW);
      await page.keyboard.press('Escape');
      await film.until((x) => x.seen === 0, 'gone');
      const { f, esc, pressed } = await film.stop();
      const ms = (at: number, since: number) => Math.round((at - since) * SLOW);
      const ins = f.filter((x) => x.t > pressed && x.t < esc && x.seen > 0);
      const outs = f.filter((x) => x.t >= esc);
      const say = (of: Frame[]) => of.slice(0, 16).map((x) => x.seen).join(' ');
      assert.ok(ins.some((x) => x.seen > tall * 0.1 && x.seen < tall * 0.7), `uncovered bit by bit: ${say(ins)} of ${tall}`);
      assert.ok(ins.filter((x) => x.seen > 26).every((x) => x.near), 'always from the edge at its button');
      assert.ok(ins.every((x) => !x.h || (Math.abs(x.h - rest.h) < 0.6 && Math.abs(x.w - rest.w) < 0.6)), `its words never scaled: ${[...new Set(ins.map((x) => Math.round(x.h)))]} for ${rest.h}`);
      const most = Math.max(...ins.map((x) => x.seen));
      assert.ok(most <= tall * 1.03 + 2, `about 2 % past, no more: ${most} of ${tall}`);
      const early = ins.filter((x) => ms(x.t, pressed) >= 150);
      assert.ok(early[0].seen >= tall * 0.85, `to be read by about 150 ms: ${early[0].seen} of ${tall} at ${ms(early[0].t, pressed)} ms`);
      const last = ins.findLast((x) => Math.abs(x.seen - tall) > 2)!;
      assert.ok(ms(last.t, pressed) <= 340 * 1.15, `there within 340 ms: ${ms(last.t, pressed)}`);
      // Closing: a menu is there or gone, nothing between; a sheet slides out.
      const sheet = t.read === 'its box';
      assert.equal(outs.some((x) => x.seen > tall * 0.1 && x.seen < tall * 0.9), sheet, `closing: ${say(outs)} of ${tall}`);
      for (const [i, x] of outs.entries()) assert.ok(x.seen <= Math.min(tall, outs[i - 1]?.seen ?? tall) + 1.5, `closing only ever closes, and never goes past: ${say(outs)} of ${tall}`);
      const gone = outs.find((x) => x.seen === 0)!;
      assert.ok(ms(gone.t, esc) <= (sheet ? 260 * 1.15 : 30), `gone: ${ms(gone.t, esc)} ms of a slowed page's`);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });

  // (A sheet's own way in and out is main's: interrupted-motion.test.ts.)
  if (t.read !== 'its box') test(`${t.name}: closed as it grows it's gone at once, and opened again it grows anew`, { skip, timeout: 120_000 }, async () => {
    const it = await open(t);
    const { ctx, page, speed, errors } = it;
    try {
      const rest = await atRest(it, t);
      const tall = rest.bottom - rest.top;
      const say = (of: Frame[]) => `${of.map((x) => x.seen).join(' ')} of ${tall}`;
      const film = await watch(it, t, rest);
      await speed(0.02);
      await press(page, t.button);
      await film.until((x) => x.seen >= tall * 0.3, 'a third open');
      await page.keyboard.press('Escape');
      await film.until((x) => x.seen === 0, 'gone');
      const { f, esc } = await film.stop();
      // One frame may have been under way as the key came; it had 5,000 ms and more to go.
      const outs = f.filter((x) => x.t > esc);
      assert.ok(outs.findIndex((x) => x.seen === 0) <= 3 && outs[0].t < esc + 1500, `gone at once: ${say(outs)}`);
      const again = await watch(it, t, rest);
      await press(page, t.button);
      await again.until((x) => x.seen >= tall * 0.3, 'a third open again');
      await speed(1);
      await page.waitForTimeout(700);
      const { f: g } = await again.stop();
      const ins = g.filter((x) => x.seen > 0);
      assert.ok(ins[0].seen < tall * 0.6, `from its button: ${say(ins.slice(0, 20))}`);
      assert.ok(Math.abs(g.at(-1)!.seen - tall) <= 2, `to its place: ${say(g.slice(-3))}`);
      assert.equal(await page.locator(t.opens).count(), 1, 'open in the end, once');
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });

  test(`${t.name}: with Reduce Motion nothing moves, it fades in within 120 ms`, { skip, timeout: 60_000 }, async () => {
    const it = await open({ ...t, calm: true });
    const { ctx, page, speed, errors } = it;
    try {
      const rest = await atRest(it, t);
      const tall = Math.round(rest.bottom - rest.top);
      await speed(SLOW);
      const film = await watch(it, t, rest);
      await press(page, t.button);
      await film.until((x) => x.op > 0.97, 'there');
      await page.waitForTimeout(500);
      await page.keyboard.press('Escape');
      await film.until((x) => x.seen === 0, 'gone');
      const { f, pressed, esc } = await film.stop();
      const there = f.filter((x) => x.t > pressed && x.op > 0.15);
      assert.ok(there.every((x) => Math.abs(x.seen - tall) <= 2 && x.near), `all of it, in its place, from first to last: ${[...new Set(there.map((x) => x.seen))].join(' ')} of ${tall}`);
      assert.ok(there.some((x) => x.op < 0.9), 'it fades');
      const full = there.find((x) => x.op > 0.97)!;
      assert.ok((full.t - pressed) * SLOW <= 120 * 1.2, `within 120 ms: ${(full.t - pressed) * SLOW}`);
      assert.ok((f.find((x) => x.t > esc && x.seen === 0)!.t - esc) * SLOW <= 120 * 1.2, 'and gone within that');
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });
}

/** Where an answer of the question in the chat stands. */
const middle = (page: Page, answer: string) =>
  page.locator('.gui .card-decision button', { hasText: answer }).evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
/** What a press there would reach. */
const reaches = (page: Page, p: { x: number; y: number }, sel: string) =>
  page.waitForFunction(([x, y, s]) => !!document.elementFromPoint(x as number, y as number)?.closest(s as string), [p.x, p.y, sel] as const, { polling: 'raf' });
/** What was pressed since it was last asked, by its name: a menu's, or what's under one. */
const pressed = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { took?: string[] };
    if (!w.took) addEventListener('click', (e) => { const at = e.target as Element; /* The page's own, for a line that asks for a file. */ if (at.matches('input[type=file]')) return; const line = at.closest(':is(.popover, .ah-menu-popover) :is(button, [role^="menuitem"])'); w.took!.push(line ? line.ariaLabel || line.textContent! : `under it: ${at.className}`); }, true);
    const was = w.took ?? [];
    w.took = [];
    return was;
  });
const at = (page: Page, phone: boolean, p: { x: number; y: number }) => (phone ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));

const spot = (page: Page, sel: string) => page.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
const ENGINES = [['Chromium', chromium, ''], ['Firefox', firefox, process.env.AH_FIREFOX], ['Safari', webkit, process.env.AH_WEBKIT]] as const;
// The furthest line from the button is the last to be seen; somebody who knows the menu presses it before that.
for (const [engine, kind, path] of ENGINES) for (const by of ['a mouse', 'a pen', 'a finger'] as const) {
  // Only Chromium can be given a pen.
  if (by === 'a pen' && kind !== chromium) continue;
  test(`${engine}: a line of a menu takes the press of ${by} from the first moment, uncovered or not, and once`, { skip: path === undefined ? `no ${engine}` : skip, timeout: 120_000 }, async () => {
    const phone = by === 'a finger';
    const own = path ? withoutWorker(await kind.launch({ executablePath: path })) : browser;
    try {
      for (const [button, frame] of [['.composer-add', '.composer .popover'], phone ? ['.composer-options-btn', '.composer .popover'] : ['.msg-more', '.ah-menu-popover']]) {
        for (const which of ['the furthest line', 'one in the middle']) {
          const { ctx, page, cdp, posts } = await open({ phone }, own);
          await page.waitForFunction((s) => [...document.querySelectorAll(s)].some((e) => e.getClientRects().length), button);
          await page.waitForTimeout(700);
          for (const t of [0, 40, 80, 120, 200]) {
            const b = await press(page, button);
            const line = await page.evaluate(async ({ t, b, frame, last }) => {
              let el: HTMLElement | null;
              while (!(el = document.querySelector<HTMLElement>(`${frame}`))) await new Promise(requestAnimationFrame);
              for (const a of el.getAnimations({ subtree: true })) { a.pause(); a.currentTime = t; }
              // A phone's box may grow by a line as + is pressed (Safari a few frames later), and what stands on it goes up with it.
              for (let top = NaN; top !== (top = el.getBoundingClientRect().top); ) for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
              const room = el.getBoundingClientRect();
              const lines = [...el.querySelectorAll<HTMLElement>('button:not(:disabled), [role^="menuitem"]:not([aria-disabled="true"])')].map((l) => { const r = l.getBoundingClientRect(); return { says: l.ariaLabel || l.textContent!, high: r.height, x: r.x + r.width / 2, y: r.y + r.height / 2 }; }).filter((l) => l.high > 20 && l.y > room.y && l.y < room.bottom);
              lines.sort((a, c) => Math.hypot(a.x - b.x, a.y - b.y) - Math.hypot(c.x - b.x, c.y - b.y));
              return { ...lines[last ? lines.length - 1 : lines.length >> 1], coming: el.getAnimations({ subtree: true }).length };
            }, { t, b, frame, last: which === 'the furthest line' });
            // (By 200 ms one that opens faster is through.)
            assert.ok(line.coming || t === 200, 'it is opening');
            await pressed(page);
            if (by === 'a pen') for (const type of ['mousePressed', 'mouseReleased'] as const) await cdp.send('Input.dispatchMouseEvent', { type, x: line.x, y: line.y, button: 'left', clickCount: 1, pointerType: 'pen' });
            else await at(page, phone, line);
            await page.waitForTimeout(150);
            assert.deepEqual(await pressed(page), [line.says], `${button}, ${which}, ${t} ms after`);
            // Whatever that opened.
            for (let i = 0; i < 4 && (await page.locator('.popover, .ah-menu-popover, dialog[open], .action-sheet').count()); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(400); }
            // A sign it typed (@, #) and the keyboard it brought: with words in the box + offers more.
            await page.locator('.composer textarea').first().fill('');
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            await page.waitForTimeout(400);
          }
          assert.deepEqual(posts, []);
          await ctx.close();
        }
      }
    } finally { if (own !== browser) await own.close(); }
  });
}
for (const phone of [false, true]) {
  const on = phone ? 'phone' : 'computer';
  // The second answer lies under the settings, and they uncover it as they go back to their button.
  test(`${on}: a press on an answer a closing menu has only just uncovered gives none; a moment later it does`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, speed, errors, posts } = await open({ phone });
    try {
      const p = await middle(page, ANSWERS[1]);
      await page.waitForTimeout(700);
      await press(page, '.composer-options-btn');
      await reaches(page, p, '.composer .popover');
      await quiet(page);
      await page.waitForTimeout(700);
      await speed(0.05);
      await page.keyboard.press('Escape');
      await reaches(page, p, '.card-decision');
      await at(page, phone, p);
      await page.waitForTimeout(250);
      assert.equal(posts.length, 0, 'no answer to a press meant for the menu');
      await speed(1);
      await page.locator('.composer .popover').waitFor({ state: 'detached' });
      await page.waitForTimeout(800);
      await at(page, phone, p);
      await page.waitForTimeout(400);
      assert.deepEqual(posts.map((x) => x.split('/').at(-1)), ['decide'], 'and then it takes one');
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });

  test(`${on}: a press on an answer as a menu opens over it gives none: it's the menu's`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, speed, errors, posts } = await open({ phone });
    try {
      const p = await middle(page, ANSWERS[0]);
      await page.waitForTimeout(700);
      await speed(0.05);
      await press(page, '.composer-add');
      await page.locator('.composer .popover').waitFor({ state: 'attached' });
      await pressed(page);
      await at(page, phone, p);
      await page.waitForTimeout(250);
      await speed(1);
      await page.waitForTimeout(700);
      assert.deepEqual(posts, [], 'no answer');
      const took = await pressed(page);
      assert.ok(took.length === 1 && !took[0].startsWith('under it'), `one line of the menu's: ${took}`);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });

  test(`${on}: a menu that was closed takes no press`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, speed, errors, posts, picked } = await open({ phone });
    try {
      await press(page, '.composer-add');
      await page.locator('.composer .popover').waitFor();
      await page.waitForTimeout(700);
      // The nearest to the button is the last to go.
      const near = await spot(page, '.box-tiles > :last-child');
      await speed(0.05);
      await page.keyboard.press('Escape');
      await at(page, phone, near);
      await page.waitForTimeout(300);
      await speed(1);
      await page.waitForTimeout(500);
      assert.equal(picked(), 0, 'a file was asked for by a menu that was closing');
      assert.deepEqual(posts, []);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });
}

test('computer: keys work from the first moment a menu opens', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, speed, errors } = await open();
  try {
    await page.waitForTimeout(700);
    await speed(0.02);
    // Tab first: till somebody acts, a session that has just opened takes the keyboard back to its message.
    await page.keyboard.press('Shift+Tab');
    await page.locator('.composer-add').first().focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !!document.activeElement?.closest('.box-add'));
    // From the foot, where it starts, up to the first.
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await page.locator('.box-rows.recent').waitFor({ timeout: 2000 });
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

/** The conversation's script and all it can't start without: with one of those missing there's no message box to open anything from. */
function needed(): Set<string> {
  const all = new Set<string>();
  const take = (name: string) => {
    if (all.has(name)) return;
    all.add(name);
    for (const m of readFileSync(join(dist, name), 'utf8').matchAll(/(?:\bfrom|\bimport)\s*"\.\/([^"]+\.js)"/g)) take(`/assets/${m[1]}`);
  };
  for (const f of readdirSync(join(dist, 'assets'))) if (/^GuiSurface-.*\.js$/.test(f)) take(`/assets/${f}`);
  return all;
}

/** These take the whole page down when they're missing ("Something broke"), and did before anything here moved: a fault of its own. */
const TAKES_THE_PAGE = /^\/assets\/(Nudges|attention|CreatingReview|update)-/;

// Whichever part it is that moves things: each script the page asks for late is missing once, and all of them never answer.
test('a late part that doesn\'t come, or never answers: what opens still opens whole, and closes', { skip, timeout: 240_000 }, async () => {
  const first = new Set([...readFileSync(join(dist, 'index.html'), 'utf8').matchAll(/"(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]));
  const conversation = needed();
  const whole = await open();
  // What a press asks for counts as well.
  for (const button of ['.composer-options-btn', '.composer-add']) {
    await press(whole.page, button);
    await whole.page.waitForTimeout(700);
    await whole.page.keyboard.press('Escape');
  }
  await whole.page.waitForTimeout(3000);
  const late = [...new Set(whole.scripts)].filter((s) => !first.has(s) && !conversation.has(s));
  await whole.ctx.close();
  assert.ok(late.length, 'the page has parts that come late');
  const wrong: string[] = [];
  const opens = async (name: string, how: How['late']) => {
    const say = (what: string) => wrong.push(`${name}: ${what}`);
    const it = await open({ late: how }).catch((e: Error) => void say(`no message box (${e.message.split('\n')[0]})`));
    if (!it) return;
    const { ctx, page } = it;
    try {
      // A part that's gone may have the page load again, for a new build: what was open is closed by that, and pressed again.
      let loads = 0;
      page.on('load', () => loads++);
      await page.waitForTimeout(1500);
      const stands = () => page.evaluate(() => {
        const el = document.querySelector<HTMLElement>('.composer .popover');
        if (!el) return 'not open';
        const r = el.getBoundingClientRect();
        for (const y of [r.top + 6, r.top + r.height / 2, r.bottom - 6]) if (!el.contains(document.elementFromPoint(r.x + r.width / 2, y))) return `not there at ${Math.round(y)}`;
        for (let e: HTMLElement | null = el; e; e = e.parentElement) if (Number(getComputedStyle(e).opacity) < 0.99) return 'faint';
        return 'open';
      }).catch(() => 'loading');
      for (const button of ['.composer-options-btn', '.composer-add']) {
        let is = '';
        let on = -1;
        for (const end = Date.now() + 8000; is !== 'open' && Date.now() < end; await page.waitForTimeout(100)) {
          if (on !== loads) {
            await page.locator(button).first().waitFor();
            on = loads;
            await press(page, button);
          }
          is = await stands();
        }
        if (is !== 'open') say(`${button} ${is}`);
        await page.keyboard.press('Escape');
        await page.locator('.composer .popover').waitFor({ state: 'detached', timeout: 5000 }).catch(() => say(`${button} stays`));
      }
    } catch (e) {
      say((e as Error).message.split('\n')[0]);
    } finally { await ctx.close(); }
  };
  console.log(`late parts: ${late.length} (and ${conversation.size} the conversation can't do without)`);
  const all = new Set(late);
  const old = late.filter((s) => TAKES_THE_PAGE.test(s));
  late.splice(0, late.length, ...late.filter((s) => !old.includes(s)));
  console.log(`not tried missing, for the page breaks without them: ${old.join(' ') || 'none'}`);
  await opens('all of them silent', (f) => (all.has(f) ? 'silent' : null));
  await Promise.all(Array.from({ length: 5 }, async () => { for (let part; (part = late.shift()); ) { const gone = part; await opens(gone, (f) => (f === gone ? 'gone' : null)); } }));
  assert.deepEqual(wrong, []);
});
