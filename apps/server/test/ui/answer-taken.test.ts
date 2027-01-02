// An answer given in the Inbox is over as soon as the host took it (web/answersHere.ts, docs/spec/03-attention.md ATT-2), however
// long the host goes on saying "waiting": its card goes as part of your own press, the next one stands in its place, and an
// impatient second press there gives and opens nothing. The host here takes each answer after `takes`, and says no more until it's told to.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';
import { stood } from './stood.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const skip = !executablePath && 'no Chromium';
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
let browser: Browser;
before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-taken-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

type Status = 'waiting' | 'busy' | 'idle';
const now = Math.floor(Date.now() / 1000);
/** Each session, and which request of its own it's at. */
function stateOf(sessions: Record<string, Status>, asks: Record<string, string> = {}, options: Array<{ key: string; label: string }> = [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }]) {
  const state = fixture('state');
  const one = state.windows[0];
  Object.assign(state, { review: null, interruptions: null, jobs: null, notices: null, history: [] });
  state.windows = Object.entries(sessions).map(([name, status], i) => ({
    ...one, ...(name === 'Z' ? { host: 'studio' } : {}), uid: `bbe900${name}`, id: `@${name}`, name, title: name, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: `bbe900${name}`, status, limit: null, queued: 0, unsent: 0, draft: null,
    supervision: null, pinned: false, lastActive: now - 60 * (i + 1), busySince: status === 'busy' ? now - 5 : null, turnSince: status === 'idle' ? null : now - 300, answerable: status === 'waiting',
    askId: status === 'waiting' ? `ask-${name}${asks[name] ?? ''}` : null,
    ask: status !== 'waiting' ? null : { kind: 'permission', text: 'Bash', command: `./keys/rotate.sh --env ${name}`, options },
  }));
  return state;
}

type Seen = { feeds: EventTarget[]; gone: number; came: number };
type Choice = { key: string; label: string };
/** A request with three answers under each other. */
const THREE: Choice[] = [{ key: '1', label: 'Yes' }, { key: '2', label: "Yes, and don't ask again for ./keys commands" }, { key: '3', label: 'No, and tell the agent what to do differently' }];
async function open(phone: boolean, sessions: Record<string, Status>, takes: number, refuses = false, options?: Choice[]) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } : { viewport: { width: 1180, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let state = stateOf(sessions, {}, options);
  const sent: string[] = [];
  await overHttp(page);
  await page.addInitScript(() => {
    localStorage.setItem('ah.view', 'gui');
    const w = window as unknown as Seen;
    Object.assign(w, { feeds: [], gone: 0, came: 0 });
    window.EventSource = class extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        if (url.includes('/feed/')) return;
        w.feeds.push(this);
        setTimeout(async () => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent('state', { data: await (await fetch('/api/state')).text() }));
        }, 10);
      }
      close() { this.readyState = 2; }
    } as unknown as typeof EventSource;
    // By the page's own clock: when A's card went, and when the last press came down.
    let there = false;
    const look = () => {
      const is = [...document.querySelectorAll<HTMLElement>('.need-open .card-title')].some((e) => e.innerText === 'A');
      if (there && !is) w.gone = performance.now();
      there = is;
    };
    new MutationObserver(look).observe(document, { childList: true, subtree: true });
    for (const t of ['pointerdown', 'keydown']) addEventListener(t, () => (w.came = performance.now()), true);
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (route.request().method() === 'POST' && /\/(choose|answer)$/.test(api)) {
      sent.push(`${/bbe900(\w)/.exec(api)![1]}${route.request().postDataJSON().key ?? ''}`);
      await new Promise((r) => setTimeout(r, takes));
      if (refuses) return route.fulfill({ status: 500, json: { error: 'tmux is away' } });
    }
    return route.fulfill({ json: api.endsWith('/state') ? state : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/prompts') ? (api === '/api/prompts' ? [] : { prompts: [] }) : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} }).catch(() => {});
  });
  await page.goto('https://ah.test/');
  await page.locator('.need-open .ask-option').first().waitFor();
  // Seen long enough to be answered, and the page knows a finger.
  await page.waitForTimeout(900);
  const push = (next: Record<string, Status>, asks?: Record<string, string>) => {
    state = stateOf(next, asks, options);
    return page.evaluate((s) => (window as unknown as Seen).feeds.forEach((f) => f.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(s) }))), state);
  };
  const yes = (await page.locator('.need-open .ask-option').first().boundingBox())!;
  const at = [yes.x + yes.width / 2, yes.y + yes.height / 2] as const;
  const press = () => (phone ? page.touchscreen.tap(...at) : page.mouse.click(...at));
  return { ctx, page, errors, sent, push, press };
}

/** What stands under "Needs you": the open ones and the lines, where the open ones' titles are, the count wherever it's said, and who works. */
const looks = (page: Page) => page.evaluate(() => {
  const text = (s: string) => [...document.querySelectorAll<HTMLElement>(s)].map((e) => e.innerText.trim());
  return {
    open: text('.need-open .card-title').join(''), lines: text('.need-line .need-title').join(''),
    tops: Object.fromEntries([...document.querySelectorAll<HTMLElement>('.need-open .card-title')].map((e) => [e.innerText, Math.round(e.getBoundingClientRect().top)])),
    title: /^\((\d+)\)/.exec(document.title)?.[1] ?? '0',
    // (Beside the sidebar the rows are there.)
    rows: text('.rows .name, .side-session .name').join(''),
    room: document.querySelectorAll('[data-stay-over]').length,
  };
});
const gone = (page: Page) => page.waitForFunction(() => (window as unknown as Seen).gone > 0, null, { polling: 'raf' });
const sinceGone = (page: Page) => page.evaluate(() => { const w = window as unknown as Seen; return Math.round(w.came - w.gone); });
const settled = async (page: Page, is: (l: Awaited<ReturnType<typeof looks>>) => boolean, why: string, ms = 6000) => {
  let l = await looks(page);
  for (const end = Date.now() + ms; !is(l); l = await looks(page)) {
    assert.ok(Date.now() < end, `${why}: ${JSON.stringify(l)}`);
    await page.waitForTimeout(40);
  }
  return l;
};
/** `once`, again if its press came too late to say anything. */
const inTime = async (once: () => Promise<boolean>) => {
  for (let i = 0; i < 5; i++) if (await once()) return;
  assert.fail('never pressed in time');
};
const ABC: Record<string, Status> = { A: 'waiting', B: 'waiting', C: 'waiting', W: 'busy', Q: 'idle' };

describe('an answer the host took', { concurrency: 4 }, () => {
  for (const phone of [true, false]) for (const takes of [0, 1200, 5000]) test(`${phone ? 'phone' : 'desktop'}: taken after ${takes} ms, its card goes though the host still says it waits; the next stands in its place, and every count says so`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors, sent, press } = await open(phone, ABC, takes);
    const was = await looks(page);
    assert.deepEqual([was.open, was.lines, was.title], ['AB', 'C', '3']);
    await press();
    if (takes) {
      await page.waitForTimeout(takes / 2);
      assert.equal((await looks(page)).open, 'AB', 'until then it stays');
    }
    await gone(page);
    const l = await settled(page, (l) => l.open.startsWith('B') && Math.abs(l.tops.B! - was.tops.A!) <= 2, "the next one in the answered one's place");
    assert.deepEqual([l.title, l.room, l.rows.includes('A')], ['2', 0, true], JSON.stringify(l));
    if (phone) assert.equal(await page.locator('.tabdock .badge, .tabbar .badge').first().innerText(), '2');
    // The third opens under it once your hand has gone, and moves nothing.
    if (!phone) await page.mouse.move(4, 4);
    await settled(page, (l) => l.open === 'BC', 'the third opens by itself');
    await page.waitForTimeout(500);
    const later = await looks(page);
    assert.ok(Math.abs(later.tops.B! - was.tops.A!) <= 1, `${later.tops.B}, the answered one's was ${was.tops.A}`);
    assert.deepEqual([sent, errors], [['A1'], []]);
    await ctx.close();
  });

  for (const phone of [true, false]) for (const by of phone ? ['finger'] : ['mouse', 'key']) for (const others of [true, false]) for (const gap of [200, 600, 850]) test(`${by === 'key' ? 'by key' : `by ${by}`}: pressed again ${gap} ms after the card went, ${others ? 'another in its place' : 'with only rows there'}: nothing is answered and ${by === 'key' && gap >= 600 ? 'its own row opens, a new press after a pause' : 'nothing opens'}`, { skip, timeout: 90_000 }, () => inTime(async () => {
    const { ctx, page, sent, press: point } = await open(phone, others ? ABC : { A: 'waiting', W: 'busy', X: 'busy', Y: 'busy', Q: 'idle' }, by === 'key' && gap < 600 ? 50 : 300);
    const press = by === 'key' ? () => page.keyboard.press('Enter') : point;
    if (by === 'key') {
      await page.locator('.need-open .ask-option').first().focus();
      await page.waitForTimeout(700);
    }
    const at = page.url();
    await press();
    const first = await page.evaluate(() => (window as unknown as Seen).came);
    await gone(page);
    await page.waitForFunction((gap) => performance.now() - (window as unknown as Seen).gone >= gap, gap, { polling: 'raf' });
    await press();
    const ms = await sinceGone(page);
    // On a busy computer the answer took so long that this is no longer the same burst.
    const late = by === 'key' && gap < 600 && (await page.evaluate(() => (window as unknown as Seen).came)) - first >= 600;
    await page.waitForTimeout(400);
    const [answered, url] = [[...sent], page.url()];
    await ctx.close();
    // (Counted from the frame that shows it gone: the page's own second began a little before.)
    if (ms >= 950 || late) return false;
    // (A key is a new press after a pause: for the row that has the keyboard, web/handNear.ts.)
    assert.deepEqual([answered, url], [['A1'], by === 'key' && gap >= 600 ? `${at}#bbe900A` : at], `pressed ${ms} ms after`);
    return true;
  }));

  for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: pressed twice while the host takes its time, it's one answer`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, sent, press } = await open(phone, ABC, 1200);
    const was = await looks(page);
    await press();
    await page.waitForTimeout(500);
    await press();
    await gone(page);
    const l = await settled(page, (l) => Math.abs(l.tops.B! - was.tops.A!) <= 2, 'the next one in its place all the same');
    assert.equal(l.room, 0);
    assert.deepEqual(sent, ['A1']);
    await ctx.close();
  });

  for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: still the same request 10 s later, it's back under the open ones, none of which has moved, and it can be answered again`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, sent, push, press } = await open(phone, ABC, 100);
    await press();
    await gone(page);
    if (!phone) await page.mouse.move(4, 4);
    await settled(page, (l) => l.open === 'BC', 'two are open again');
    await page.waitForTimeout(500);
    const l = await looks(page);
    // The host says it once more, and that it waits: that's no news.
    await push(ABC);
    await page.waitForTimeout(300);
    assert.deepEqual([(await looks(page)).open, (await looks(page)).lines], ['BC', '']);
    const back = await settled(page, (l) => l.lines === 'A', 'back, as a line', 12_000);
    assert.deepEqual([back.open, back.title, back.tops], ['BC', '3', l.tops]);
    const order = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.requests .need-title, .requests .card-title')].map((e) => e.innerText).join(''));
    assert.equal(order, 'BCA', 'nothing comes in over an open one');
    await page.locator('.need-line').click();
    await page.waitForTimeout(700);
    const mine = page.locator('.need-open').filter({ has: page.locator('.card-title').getByText('A', { exact: true }) }).locator('.ask-option').first();
    await mine.waitFor();
    await stood(mine, 700);
    await mine.click();
    await settled(page, () => sent.length === 2, 'answered again');
    assert.deepEqual(sent, ['A1', 'A1']);
    await ctx.close();
  });

  // The host says nothing of a turn in between: its next request comes straight after the one you answered.
  for (const [name, size] of [['small phone', { width: 390, height: 664 }], ['phone', { width: 390, height: 844 }], ['desktop', { width: 1180, height: 900 }]] as const) for (const after of [400, 1200, 2500, 6000, 12_000]) test(`${name}: its session asks anew ${after / 1000} s after: that goes under the open one, whose answers stay where they are`, { skip, timeout: 60_000 }, async () => {
    const AB: Record<string, Status> = { A: 'waiting', B: 'waiting' };
    const { ctx, page, errors, sent, push, press } = await open(name !== 'desktop', AB, 50);
    await page.setViewportSize(size);
    await press();
    await gone(page);
    if (name === 'desktop') await page.mouse.move(4, 4);
    const first = page.locator('.need-open').filter({ has: page.locator('.card-title').getByText('B', { exact: true }) }).locator('.ask-option').first();
    const seen = () => first.evaluate((e) => ({ y: Math.round(e.getBoundingClientRect().top), scroll: Math.round(e.closest('.page')!.scrollTop) }));
    await page.waitForFunction((ms) => performance.now() - (window as unknown as Seen).gone >= ms, after, { timeout: 20_000 });
    // (Past 10 s the host still shows the old one, which is back by then.)
    const was = await seen();
    await push(AB, { A: ' again' });
    await settled(page, (l) => (l.open + l.lines).includes('A'), 'it shows');
    for (let i = 0; i < 12; i++) {
      assert.deepEqual(await seen(), was, `${i * 100} ms after it came`);
      await page.waitForTimeout(100);
    }
    const order = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.requests .need-title, .requests .card-title')].map((e) => e.innerText).join(''));
    assert.equal(order, 'BA', 'under it');
    assert.deepEqual([sent, errors], [['A1'], []]);
    await ctx.close();
  });

  // What was measured on a phone: a line came in over the open one, whose answers went down 28 px, and a press on its No gave the Yes over it.
  for (const phone of [true, false]) for (const [who, next] of [['its session', { asks: { A: ' again' } }], ['another machine', { more: { Z: 'waiting' } }]] as Array<[string, { asks?: Record<string, string>; more?: Record<string, Status> }]>) for (const after of [200, 480, 900, 2000]) test(`${phone ? 'phone' : 'desktop'}: ${who} asks 2.6 s after your answer, and a press on the open one's No ${after} ms later gives its No`, { skip, timeout: 60_000 }, async () => {
    const AB: Record<string, Status> = { A: 'waiting', B: 'waiting' };
    const { ctx, page, sent, push, press } = await open(phone, AB, 50, false, THREE);
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    await press();
    await gone(page);
    if (!phone) await page.mouse.move(4, 4);
    await page.waitForFunction(() => performance.now() - (window as unknown as Seen).gone >= 2600);
    const no = page.locator('.need-open').filter({ has: page.locator('.card-title', { hasText: /^B$/ }) }).locator('.ask-option', { hasText: 'No, and' });
    // The upper part of it: that's where the one above would slide to.
    const at = (await no.boundingBox())!;
    const point = [at.x + 40, at.y + 6] as const;
    await push({ ...(next.more ?? {}), ...AB, ...(next.more ? { A: 'busy' } : {}) }, next.asks);
    await settled(page, (l) => (l.open + l.lines).length === 2, 'it shows');
    await page.waitForTimeout(after);
    // (Looked at before the press: an answer that's taken takes its card away.)
    assert.deepEqual(await no.boundingBox(), at, 'it stands where it was');
    await (phone ? page.touchscreen.tap(...point) : page.mouse.click(...point));
    await settled(page, () => sent.length === 2, 'the press is taken');
    assert.deepEqual(sent, ['A1', 'B3']);
    await ctx.close();
  });

  test('what it asks next shows at once, below the others; and the same words asked again are a new request', { skip, timeout: 60_000 }, async () => {
    for (const again of [{ A: ' next' }, {}] as Array<Record<string, string>>) {
      const { ctx, page, push, press } = await open(true, ABC, 100);
      await press();
      await gone(page);
      // It worked for a moment, and asks.
      if (!again.A) await push({ ...ABC, A: 'busy' });
      await push(ABC, again);
      const l = await settled(page, (l) => l.title === '3', 'it counts again');
      assert.equal(l.open[0], 'B', 'the open one stays');
      const order = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.requests .need-title, .requests .card-title')].map((e) => e.innerText).join(''));
      if (!again.A) assert.equal(order, 'BCA', 'a new one goes below');
      await ctx.close();
    }
  });

  for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: your hand has gone on to another card meanwhile: nothing moves under it`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, press } = await open(phone, ABC, 1500);
    const was = await looks(page);
    await press();
    await page.waitForTimeout(300);
    // It presses the second one's command, which opens nothing.
    const b = (await page.locator('.need-open').nth(1).locator('pre, code').first().boundingBox())!;
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    await gone(page);
    await page.waitForTimeout(300);
    const l = await looks(page);
    assert.deepEqual([l.tops.B, l.room, l.title], [was.tops.B, 1, '2'], JSON.stringify(l));
    await ctx.close();
  });

  test("refused, it's as it was: the card stays and counts", { skip, timeout: 60_000 }, async () => {
    const { ctx, page, press } = await open(true, ABC, 300, true);
    await press();
    await page.waitForTimeout(1200);
    const l = await looks(page);
    assert.deepEqual([l.open, l.lines, l.title], ['AB', 'C', '3']);
    await ctx.close();
  });
});
