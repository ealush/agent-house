// An answer never changes under a finger (docs/spec/03-attention.md): whatever comes, goes or grows round a
// request, a press at a point of the screen gives the answer that stood there, or none (web/still.ts). Pressed for
// real, at every point where the answer isn't the one that was there, as a finger already on its way does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { stood } from './stood.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const skip = executablePath ? false : 'no Chromium';

let browser: Browser;
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-still-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

type Times = { moved: number; down: number; buzzes: number };
type Status = 'waiting' | 'busy' | 'idle';
type Change = {
  sessions?: Record<string, Status>;
  /** The machines there are, and whether each is reached. */
  hosts?: Record<string, boolean>;
  command?: string; title?: string; decision?: string; notice?: string; pinned?: string;
  /** Messages waiting in the first session's queue; its box's words, written on another device. */
  queue?: string[]; draft?: string;
  /** The page is newer than the server. */
  old?: boolean;
  /** What the agent goes on saying. */
  says?: string;
};
const now = Math.floor(Date.now() / 1000);
const ANSWERS = [{ key: '1', label: 'Yes' }, { key: '2', label: "Yes, and don't ask again for ./keys commands" }, { key: '3', label: 'No, and tell Claude what to do differently (esc)' }];
const TWO: Record<string, Status> = { A: 'waiting', B: 'busy', C: 'waiting', D: 'idle' };
const ONE: Record<string, Status> = { ...TWO, C: 'idle' };

function stateOf(c: Change) {
  const state = fixture('state');
  const one = state.windows[0];
  Object.assign(state, { review: null, interruptions: null, history: [] });
  if (c.old) state.api = 0;
  state.jobs = c.decision ? { next: [], running: [], uncertain: [], waiting: [{ id: 'j', runId: 'r', name: 'Nightly', title: c.decision, body: 'It would go out.', askedAt: now, options: ['Deploy', 'Skip'], freeText: true }] } : null;
  state.notices = c.notice ? { open: [{ id: 'n', text: c.notice, level: 'info', at: now, from: null }], count: 1 } : null;
  if (c.hosts) state.hosts = Object.entries(c.hosts).map(([name, online], i) => ({ ...state.hosts[0], name: i ? name : state.hosts[0].name, self: !i, online }));
  state.windows = Object.entries(c.sessions ?? ONE).map(([name, status], i) => ({
    ...one, uid: `bbe9002${i}`, id: `@2${i}`, name, title: (i === 0 && c.title) || name, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: `bbe9002${i}`, status, limit: null,
    queued: i ? 0 : (c.queue?.length ?? 0), unsent: 0, draft: null, supervision: null, pinned: c.pinned === name, lastActive: now - 60 * (i + 1), busySince: status === 'busy' ? now - 5 : null, turnSince: status === 'idle' ? null : now - 300,
    askId: status === 'waiting' ? `ask-${name}` : null, answerable: status === 'waiting',
    ask: status !== 'waiting' ? null : { kind: 'command', text: `Bash command\n\n  ${(i === 0 && c.command) || './keys/rotate.sh'}\n  Rotate the keys\n\nDo you want to proceed?`, options: ANSWERS },
  }));
  return state;
}
const said = (seq: number, role: string, text: string) => ({ seq, id: String(seq), role, step: 'message', at: now - 700 + seq, parts: [{ type: 'text', text }] });
const FEED = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: Array.from({ length: 16 }, (_, i) => said(i + 1, i % 2 ? 'assistant' : 'user', 'Enough words here to take a line or two, on a phone at least. '.repeat(2))) };

/** `at`: another page than the Inbox or a session, drawn once `for` shows. */
async function open(phone: boolean, inSession: boolean, first: Change, other?: { at: string; for: string; view?: string }) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let at = first;
  const sent: string[] = [];
  await page.addInitScript(({ feed, view }) => {
    localStorage.setItem('ah.view', view);
    // When the answers last changed their places, when a press last came down, and what was felt.
    const t = window as unknown as Times;
    Object.assign(t, { moved: 0, down: 0, buzzes: 0 });
    addEventListener('pointerdown', () => (t.down = performance.now()), true);
    Object.defineProperty(navigator, 'vibrate', { value: () => (t.buzzes++, true) });
    let were = '';
    const look = () => {
      const now = [...document.querySelectorAll<HTMLElement>('.ask-option')].map((b) => `${b.innerText}${Math.round(b.getBoundingClientRect().y)}`).join();
      if (now !== were) t.moved = performance.now();
      were = now;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    const w = window as unknown as { push: (type: string, data: unknown) => void };
    const lists: EventTarget[] = [];
    const feeds: EventTarget[] = [];
    w.push = (type, data) => (type === 'state' ? lists : feeds).forEach((f) => f.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })));
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const talk = url.includes('/feed/');
        (talk ? feeds : lists).push(this);
        setTimeout(async () => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent(talk ? 'snapshot' : 'state', { data: talk ? JSON.stringify(feed) : await (await fetch('/api/state')).text() }));
        }, 10);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, { feed: FEED, view: other?.view ?? 'gui' });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (route.request().method() === 'POST' && /\/(choose|answer|decide)$/.test(api)) sent.push(`${api.split('/').at(-2)} ${route.request().postDataJSON()?.key ?? ''}`);
    const queue = (at.queue ?? []).map((text, i) => ({ id: `q${i}`, text, at: now, by: null }));
    return route.fulfill({ json: api.endsWith('/state') ? stateOf(at) : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/queue') ? queue : api.endsWith('/draft') ? { text: at.draft ?? '', device: at.draft ? 'iPad' : null, rev: at.draft ? 2 : 1, at: now }
      : /\/(projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
  });
  await page.goto(`https://ah.test/${other?.at ?? (inSession ? '#bbe90020' : '')}`);
  if (other) {
    await page.locator(other.for).first().waitFor();
    return { ctx, page, errors, sent, go: (to: Change) => void (at = to) };
  }
  await page.locator(inSession ? '.gui .approval .ask-option' : '.need-open .ask-option').first().waitFor();
  if (inSession) await page.locator('.gui .gui-feed .msg.agent').first().waitFor();
  return { ctx, page, errors, sent, go: (to: Change) => void (at = to) };
}

const HOSTS = { here: true, studio: true };
const LONGER = './keys/rotate.sh --all --environment production --notify everyone --keep-old-pair-for 24h\n  && ./keys/check.sh';
const TITLE = 'Rotate the API signing keys of every service, then check that yesterday’s still verify';
/** What comes, goes or grows round a request: from, to, and the line opened first. */
type Mover = [what: string, from: Change, to: Change, open?: string];
const INBOX: Mover[] = [
  ['another session asks, and sorts first', { sessions: { ...TWO, A: 'busy' } }, { sessions: TWO }],
  ['a pinned session asks', { sessions: { ...TWO, A: 'busy' } }, { sessions: TWO, pinned: 'A' }],
  ['the card above ends', { sessions: TWO }, { sessions: { ...TWO, A: 'busy' } }, 'C'],
  ['the card below ends', { sessions: TWO }, { sessions: ONE }, 'C'],
  ['a decision comes', {}, { decision: 'Deploy?' }],
  ['a notice comes', {}, { notice: 'The build is green' }],
  ['a machine goes away', { hosts: HOSTS }, { hosts: { ...HOSTS, studio: false } }],
  ['a machine comes back', { hosts: { ...HOSTS, studio: false } }, { hosts: HOSTS }],
  ['its command is drawn longer', {}, { command: LONGER }],
  ['its title grows', {}, { title: TITLE }],
  ['the bar about an older server comes', {}, { old: true }],
  ['the bar about an older server goes', { old: true }, {}],
];
const SESSION: Mover[] = [
  ['the agent says more', {}, { says: 'One more thing before you answer. '.repeat(12) }],
  ['messages are queued', {}, { queue: ['Then tag it', 'And tell support'] }],
  ['the queue empties', { queue: ['Then tag it', 'And tell support'] }, {}],
  ['another session asks', {}, { sessions: TWO }],
  ['its command is drawn longer', {}, { command: LONGER }],
  ['a machine goes away', { hosts: HOSTS }, { hosts: { ...HOSTS, studio: false } }],
  ['the bar about an older server comes', {}, { old: true }],
];

/** Nothing on its way any more, and what's there has been there a while. */
const rest = async (page: Page) => {
  await page.waitForFunction(() => performance.now() - Math.max((window as unknown as Times).moved, (window as unknown as Times).down) > 700, null, { polling: 100 });
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity));
};
/** A press on nothing, by what this device has: a finger makes some rows taller (`data-touch`). */
const touched = (page: Page, phone: boolean) => (phone ? page.touchscreen.tap(2, 2) : page.mouse.click(2, 2));
const change = (page: Page, to: Change) => page.evaluate(({ state, entry }) => {
  const push = (window as unknown as { push: (type: string, data: unknown) => void }).push;
  push('state', state);
  if (entry) push('append', { type: 'append', entries: [entry], head: entry.seq });
}, { state: stateOf(to), entry: to.says ? said(99, 'assistant', to.says) : null });
type Answer = { says: string; x: number; y: number; w: number; h: number };
/** Every answer on screen, by its session's place and its key, as `sent` has them. */
const answers = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.ask-option')].map((b) => {
  const r = b.getBoundingClientRect();
  return { says: `${b.closest('[data-need]')?.getAttribute('data-need')?.split(/\W/).at(-1) ?? 'bbe90020'} ${/don't ask/.test(b.innerText) ? 2 : /No,/.test(b.innerText) ? 3 : 1}`, x: r.x, y: r.y, w: r.width, h: r.height, seen: r.y >= 0 && r.bottom < innerHeight - 90 };
}).filter((a) => a.seen)) as Promise<Answer[]>;
const under = (list: Answer[], x: number, y: number) => list.find((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h)?.says;
/** The points of `from`'s answers where another one stands in `to`: one for each such pair. */
const slid = (from: Answer[], to: Answer[]) => {
  const out = new Map<string, { x: number; y: number; was: string; is: string }>();
  for (const a of from) for (const k of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const [x, y] = [a.x + 60, a.y + a.h * k];
    const is = under(to, x, y);
    if (is && is !== a.says) out.set(`${a.says} ${is}`, { x, y, was: a.says, is });
  }
  return [...out.values()];
};

for (const phone of [true, false]) for (const [where, movers] of [['the Inbox', INBOX], ['a session', SESSION]] as const) {
  for (const [what, from, to, line] of movers) test(`${phone ? 'phone' : 'desktop'}, ${where}, ${what}: a press gives the answer that stood there, or none`, { skip, timeout: 90_000 }, async () => {
    const start = async () => {
      const on = await open(phone, where === 'a session', from);
      if (line) await on.page.locator('.need-line', { hasText: line }).click();
      // Somewhere else on the page, once: it's a page you've used.
      await touched(on.page, phone);
      await rest(on.page);
      return on;
    };
    let on = await start();
    const go = async (c: Change) => (on.go(c), await change(on.page, c));
    const before = await answers(on.page);
    assert.ok(before.length >= 3, 'there are answers to press');
    await go(to);
    // The queue is asked for, and comes a moment later.
    await on.page.waitForTimeout(500);
    await rest(on.page);
    const points = slid(before, await answers(on.page));
    if (process.env.AH_UI_SAYS) console.log(`${phone ? 'phone' : 'desktop'}, ${where}, ${what}: ${points.map((p) => `${p.was} → ${p.is}`).join(', ') || 'nothing slides'}`);
    for (const wait of points.length ? [0, 150, 300] : []) for (const p of points) {
      for (let tries = 0; ; tries++) {
        await on.ctx.close();
        on = await start();
        await go(to);
        const { page, sent } = on;
        const at = () => page.evaluate(() => ({ ...(window as unknown as Times) }));
        await page.waitForFunction(([x, y, says]) => {
          const b = document.elementFromPoint(x as number, y as number)?.closest<HTMLElement>('.ask-option');
          return !!b && (/don't ask/.test(b.innerText) ? 2 : /No,/.test(b.innerText) ? 3 : 1) === says;
        }, [p.x, p.y, Number(p.is.at(-1))] as const, { polling: 'raf' });
        await page.waitForTimeout(wait);
        if (phone) await page.touchscreen.tap(p.x, p.y);
        else {
          await page.mouse.move(p.x, p.y);
          await page.mouse.down();
          const look = await page.evaluate(([x, y]) => {
            const b = document.elementFromPoint(x, y)!.closest('.ask-option')!;
            // (Its transform may be a glide's end: only a scale is a press.)
            return [new DOMMatrix(getComputedStyle(b).transform).a, b.hasAttribute('data-pressed')];
          }, [p.x, p.y] as const);
          if (!sent.length && (await at()).down - (await at()).moved < 380) assert.deepEqual(look, [1, false], 'nor does it look pressed');
          await page.mouse.up();
        }
        const t = await at();
        await page.waitForTimeout(150);
        // A busy machine pressed too late: by then it had stood there long enough.
        if (t.down - t.moved > 380 && tries < 4) continue;
        assert.deepEqual(sent, [], `${wait} ms after, pressed where ${p.was} was, over ${p.is}`);
        assert.equal(t.buzzes, 0, 'and nothing is felt');
        break;
      }
      if (wait || p !== points.at(-1)) continue;
      // Once it has stood there, the very same press is an answer.
      await rest(on.page);
      if (phone) await on.page.touchscreen.tap(p.x, p.y);
      else await on.page.mouse.click(p.x, p.y);
      await until(() => on.sent.length > 0, 'the next press is taken');
      assert.deepEqual(on.sent, [p.is]);
    }
    assert.deepEqual(on.errors, []);
    await on.ctx.close();
  });
}

const until = async (is: () => boolean, why: string) => {
  for (const end = Date.now() + 5000; !is(); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, why);
};
/** Something of `height` over the whole list, whatever it is. */
const push = (page: Page, height: number) => page.evaluate(async (height) => {
  const at = document.querySelector('.inbox-lists')!;
  const over = document.querySelector<HTMLElement>('.over') ?? Object.assign(document.createElement('div'), { className: 'over' });
  over.style.height = `${height}px`;
  if (!over.isConnected) at.before(over);
  await new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f)));
}, height);
const middle = async (page: Page, n: number) => {
  const a = (await answers(page))[n];
  return [a.x + 60, a.y + a.h / 2] as const;
};

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: what doesn't take the answer from under the finger costs no press`, { skip, timeout: 90_000 }, async (t) => {
  const press = (page: Page, x: number, y: number) => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  const each: Array<[string, (page: Page, sent: string[]) => Promise<string[]>]> = [
    ['it moved a little, and the finger is still on it', async (page) => {
      const [x, y] = await middle(page, 2);
      await push(page, 10);
      await press(page, x, y);
      return ['bbe90020 3'];
    }],
    ['it never stops moving, a little', async (page) => {
      const [x, y] = await middle(page, 2);
      await push(page, 0);
      await page.evaluate(() => void setInterval(() => { const o = document.querySelector<HTMLElement>('.over')!; o.style.height = o.style.height === '0px' ? '8px' : '0px'; }, 60));
      await page.waitForTimeout(1200);
      await press(page, x, y);
      return ['bbe90020 3'];
    }],
    ['your own scroll brought it there', async (page) => {
      // Far enough down to be scrolled to.
      if (!phone) await page.setViewportSize({ width: 1440, height: 420 });
      await push(page, phone ? 400 : 200);
      await rest(page);
      const first = () => page.evaluate(() => { const r = document.querySelector('.ask-option')!.getBoundingClientRect(); return { x: r.x + 60, y: r.y + r.height / 2 }; });
      const y = (await first()).y;
      const far = phone ? 300 : y - 200;
      assert.ok(far > 60, 'it has to be scrolled to');
      if (phone) {
        const cdp = await page.context().newCDPSession(page);
        const at = (type: string, y?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 200, y }] } as never);
        await at('touchStart', 700);
        for (let i = 1; i <= 12; i++) await at('touchMove', 700 - i * (far + 15) / 12);
        // Held still before it lifts: a fling would take the next tap to stop it.
        for (let i = 0; i < 6; i++) {
          await page.waitForTimeout(30);
          await at('touchMove', 700 - far - 15 - (i % 2));
        }
        await at('touchEnd');
      } else {
        await page.mouse.move(700, 200);
        await page.mouse.wheel(0, far);
      }
      await page.waitForFunction((to) => document.querySelector('.ask-option')!.getBoundingClientRect().y < to, y - far + 40, { polling: 'raf' });
      await page.waitForFunction(() => performance.now() - (window as unknown as Times).moved > 40, null, { polling: 'raf' });
      const b = await first();
      assert.ok(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.ask-option'), b), 'it is there to press');
      await press(page, b.x, b.y);
      return ['bbe90020 1'];
    }],
    ['a key, whatever moved', async (page) => {
      await page.locator('.ask-option').nth(2).focus();
      await push(page, 60);
      await page.keyboard.press('Enter');
      return ['bbe90020 3'];
    }],
    ['a screen reader, whatever moved', async (page) => {
      await push(page, 60);
      await page.evaluate(() => document.querySelectorAll<HTMLElement>('.ask-option')[2].click());
      return ['bbe90020 3'];
    }],
  ];
  await Promise.all(each.map(([what, act]) => t.test(what, async () => {
    const { ctx, page, sent, errors } = await open(phone, false, {});
    await rest(page);
    const want = await act(page, sent);
    await until(() => sent.length > 0, 'answered');
    assert.deepEqual(sent, want);
    assert.deepEqual(errors, []);
    await ctx.close();
  })));
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: whatever pushes the answers, a press on its way gives none, and the next one is taken`, { skip, timeout: 60_000 }, async () => {
  for (const wait of [0, 150, 300]) {
    const { ctx, page, sent } = await open(phone, false, {});
    await rest(page);
    const list = await answers(page);
    const [x, y] = await middle(page, 2);
    const press = () => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    await push(page, list[2].y - list[1].y);
    await page.waitForTimeout(wait);
    await press();
    await page.waitForTimeout(150);
    const t = await page.evaluate(() => ({ ...(window as unknown as Times) }));
    if (t.down - t.moved < 380) assert.deepEqual([sent, t.buzzes], [[], 0], `${wait} ms after`);
    if (!sent.length) {
      await rest(page);
      await press();
      await until(() => sent.length > 0, 'the next press is taken');
    }
    assert.deepEqual(sent, ['bbe90020 2']);
    await ctx.close();
  }
});

test('it is judged as the press comes down: moved under a held button it still answers, and what slid there does not', { skip, timeout: 60_000 }, async () => {
  for (const [by, want] of [[14, ['bbe90020 3']], [60, []]] as Array<[number, string[]]>) {
    const { ctx, page, sent } = await open(false, false, {});
    await rest(page);
    const [x, y] = await middle(page, 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await push(page, by);
    await page.mouse.up();
    await page.waitForTimeout(250);
    assert.deepEqual(sent, want, `moved by ${by} px`);
    await ctx.close();
  }
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}, a session: while the agent goes on writing, an answer takes its press at once`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(phone, true, {});
  await rest(page);
  const [x, y] = await middle(page, 2);
  await page.evaluate((entry) => {
    let seq = 99;
    setInterval(() => (window as unknown as { push: (type: string, data: unknown) => void }).push('append', { type: 'append', entries: [{ ...entry, seq: ++seq, id: String(seq) }], head: seq }), 70);
  }, said(99, 'assistant', 'And another line, long enough to take two of them on a phone. '));
  await page.waitForTimeout(900);
  if (phone) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await until(() => sent.length > 0, 'answered');
  assert.deepEqual(sent, ['bbe90020 3']);
  await ctx.close();
});

for (const phone of [true, false]) for (const [what, from, to, line, want] of [
  ['a card that glided up', { sessions: TWO }, { sessions: { ...TWO, A: 'busy' } }, 'C', 'bbe90022 1'],
  ['a card that glided in', { sessions: { A: 'idle', B: 'busy' } }, { sessions: { A: 'waiting', B: 'busy' } }, undefined, 'bbe90020 1'],
] as Array<[string, Change, Change, string | undefined, string]>) test(`${phone ? 'phone' : 'desktop'}: ${what} takes the first press once it has stood there`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, from, line ? undefined : { at: '', for: '.rows .row' });
  if (line) await page.locator('.need-line', { hasText: line }).click();
  await touched(page, phone);
  await page.waitForTimeout(800);
  go(to);
  await change(page, to);
  const yes = page.locator(`[data-need*="${want.split(' ')[0]}"] .ask-option`).first();
  await stood(yes, 450);
  const at = (await yes.boundingBox())!;
  // At its place, not on the element: the browser's helper would wait or try again by itself.
  if (phone) await page.touchscreen.tap(at.x + 60, at.y + at.height / 2);
  else await page.mouse.click(at.x + 60, at.y + at.height / 2);
  await until(() => sent.length > 0, 'the first press is taken');
  assert.deepEqual(sent, [want]);
  await ctx.close();
});

const PLACES: Array<[what: string, state: Change, at: string, on: string, view?: 'gui' | 'terminal', then?: Change]> = [
  ['a decision in the Inbox', { sessions: { A: 'busy' }, decision: 'Deploy?' }, '', '.need-open .card-decision .ask-option'],
  ['a decision in Jobs', { sessions: { A: 'busy' }, decision: 'Deploy?' }, '#jobs', '.jobs-page .card-decision .ask-option'],
  ['a notice', { sessions: { A: 'busy' }, notice: 'The build is green' }, '', '.notice .icon-btn'],
  ['the bar under the terminal', {}, '#bbe90020', '.ask-banner .ask-option', 'terminal'],
  ['another session that asks', { sessions: { A: 'idle', C: 'busy' } }, '#bbe90020', '.nudge-stack button', 'gui', { sessions: { A: 'idle', C: 'waiting' } }],
  ['the trust checkbox', { sessions: { A: 'busy' } }, '#new', '.ns-trust input'],
];
for (const phone of [true, false]) for (const [what, state, at, on, view, then] of PLACES) test(`${phone ? 'phone' : 'desktop'}, ${what}: only a press meant for it`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go } = await open(phone, false, state, { at, for: then ? '.gui .gui-feed .msg.agent' : on, view });
  await page.waitForTimeout(500);
  if (then) {
    go(then);
    await change(page, then);
    await page.locator(on).first().waitFor();
  }
  await page.waitForTimeout(900);
  // What reaches the control itself, and where it is once something its own height has come over its card.
  const p = await page.evaluate((on) => {
    const el = document.querySelector<HTMLElement>(on)!;
    const t = window as unknown as { hits: number };
    t.hits = 0;
    el.addEventListener('click', (e) => {
      t.hits++;
      e.preventDefault();
      e.stopPropagation();
    });
    // High up, with room for it to move down.
    el.style.scrollMarginTop = '140px';
    el.scrollIntoView({ block: 'start' });
    const card = el.closest<HTMLElement>('.card, .ask-panel, .ask-banner, .nudge, .ns-trust, .notices')!;
    // As if by your own hand, or it would be taken back (web/stay.ts).
    dispatchEvent(new WheelEvent('wheel'));
    const over = document.createElement('div');
    over.style.cssText = `flex:none;height:${el.offsetHeight + 24}px`;
    // The bar under the terminal stands on the foot of the page: what comes under it lifts it.
    // (So do the requests of other sessions, in a wide window's corner.)
    const lies = el.getBoundingClientRect().y;
    card.before(over);
    if (Math.abs(el.getBoundingClientRect().y - lies) < 2) card.after(over);
    const was = el.getBoundingClientRect();
    return { x: was.x + was.width / 2, y: was.y + was.height / 2 };
  }, on);
  const hits = () => page.evaluate(() => (window as unknown as { hits: number }).hits);
  const press = () => (phone ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
  // (A finger has the box's whole row: its label lies over it.)
  assert.ok(await page.evaluate(({ p, on }) => { const there = document.elementFromPoint(p.x, p.y); return !!there && (!!there.closest(on) || !!there.closest('label')?.querySelector(on)); }, { p, on }), 'it is there to press');
  await press();
  assert.equal(await hits(), 0, 'it only just came there');
  await page.waitForTimeout(700);
  await press();
  assert.equal(await hits(), 1, 'it has stood there');
  await ctx.close();
});
