// An answer never changes under a finger (docs/spec/03-attention.md): whatever comes, goes or grows round a
// request, a press at a point of the screen gives the answer that stood there, or none (web/still.ts). Pressed for
// real, at every point where the answer isn't the one that was there, as a finger already on its way does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Locator, type Page } from 'playwright-core';
import { build } from 'vite';
import { stood } from './stood.ts';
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
    dist = mkdtempSync(join(tmpdir(), 'ah-still-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

type Times = { moved: number; down: number; /** When the finger came down, by its own clock. */ came: number; buzzes: number; /** When what lay there was last seen (`sees`). */ last: number; looks: unknown };
type Status = 'waiting' | 'busy' | 'idle';
type Change = {
  sessions?: Record<string, Status>;
  /** The machines there are, and whether each is reached. */
  hosts?: Record<string, boolean>;
  command?: string; title?: string; decision?: string; review?: string; /** That review: of a layer you never reviewed, or one that changed since. */ never?: boolean; notices?: string[]; pinned?: string;
  /** Messages waiting in the first session's queue; its box's words, written on another device. */
  queue?: string[]; draft?: string;
  /** The first session's request, by name; or which part of one question it's at, of three. */
  asks?: string; part?: number;
  /** Every session's request is a new one, by name. */
  anew?: string;
  /** Or the first session asks this instead. */
  ask?: { kind: string; text: string; options?: typeof ANSWERS };
  /** Two sessions were cut off. */
  interrupted?: boolean;
  /** The page's file by this name is still on its way. */
  late?: string;
  /** Sessions cut off together, each a row of its own. */
  cut?: string[];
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
  Object.assign(state, { review: null, interruptions: c.interrupted ? { count: 2, midTurn: 1, incidents: [{ id: 'i', cause: 'reboot', at: now, count: 2, midTurn: 1 }] } : null, history: [] });
  if (c.review) state.review = { fixing: [], branches: [], sessions: [], alerts: [{ kind: c.never === undefined ? 'ready' : 'rereview', firstReview: c.never, stackId: 's', stackTitle: c.review, pr: 1, role: '', title: c.review, at: now }] };
  if (c.cut) {
    state.interruptions = { count: c.cut.length, midTurn: 0, incidents: [{ id: 'i', cause: 'tmux_server', at: now, count: c.cut.length, midTurn: 0 }] };
    state.history = c.cut.map((title, i) => ({ ref: title, host: state.hostname, runsOn: null, kind: 'saved', harness: 'claude', harnessId: null, title, cwd: '/w/atlas', project: 'atlas', space: null, model: null, at: now - i, pinned: false, worktree: null, fork: null, interrupted: { cause: 'tmux_server', at: now, lastSeenAt: now, incident: 'i', lastStatus: 'idle', midTurn: false } }));
  }
  if (c.old) state.api = 0;
  state.jobs = c.decision ? { next: [], running: [], uncertain: [], waiting: [{ id: 'j', runId: 'r', name: 'Nightly', title: c.decision, body: 'It would go out.', askedAt: now, options: ['Deploy', 'Skip'], freeText: true }] } : null;
  state.notices = c.notices?.length ? { open: c.notices.map((text, i) => ({ id: text, text, level: 'info', at: Math.floor(Date.now() / 1000) - i, from: null })), count: c.notices.length } : null;
  if (c.hosts) state.hosts = Object.entries(c.hosts).map(([name, online], i) => ({ ...state.hosts[0], name: i ? name : state.hosts[0].name, self: !i, online }));
  state.windows = Object.entries(c.sessions ?? ONE).map(([name, status], i) => ({
    ...one, uid: `bbe9002${i}`, id: `@2${i}`, name, title: (i === 0 && c.title) || name, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: `bbe9002${i}`, status, limit: null,
    queued: i ? 0 : (c.queue?.length ?? 0), unsent: 0, draft: null, supervision: null, pinned: c.pinned === name, lastActive: now - 60 * (i + 1), busySince: status === 'busy' ? now - 5 : null, turnSince: status === 'idle' ? null : now - 300,
    askId: status === 'waiting' ? `ask-${name}${c.anew ?? ''}${i ? '' : `${c.asks ?? ''}${c.part ?? ''}`}` : null, answerable: status === 'waiting',
    ask: status !== 'waiting' ? null : i === 0 && c.ask ? c.ask : i === 0 && c.part !== undefined ? { kind: 'choice', text: 'Which?', dialog: { question: `Part ${c.part + 1}: ${'which of these should it be, and why? '.repeat(c.part ? 6 : 1)}`, multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }], total: 3, answered: c.part } } : { kind: 'command', text: `Bash command\n\n  ${(i === 0 && c.command) || './keys/rotate.sh'}\n  Rotate the keys\n\nDo you want to proceed?`, options: ANSWERS },
  }));
  return state;
}
const said = (seq: number, role: string, text: string) => ({ seq, id: String(seq), role, step: 'message', at: now - 700 + seq, parts: [{ type: 'text', text }] });
const FEED = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: Array.from({ length: 16 }, (_, i) => said(i + 1, i % 2 ? 'assistant' : 'user', 'Enough words here to take a line or two, on a phone at least. '.repeat(2))) };

/** `at`: another page than the Inbox or a session, drawn once `for` shows. */
async function open(phone: boolean, inSession: boolean, first: Change, other?: { at: string; for: string; view?: string }, by = browser) {
  const ctx = await by.newContext(phone ? { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let at = first;
  const sent: string[] = [];
  await overHttp(page);
  await page.addInitScript(({ feed, view }) => {
    localStorage.setItem('ah.view', view);
    // When the answers last changed their places, when a press last came down, and what was felt.
    const t = window as unknown as Times;
    Object.assign(t, { moved: 0, down: 0, came: 0, buzzes: 0 });
    addEventListener('pointerdown', (e) => ((t.down = performance.now()), (t.came = e.timeStamp)), true);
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
    while (at.late && url.pathname.includes(at.late)) await new Promise((r) => setTimeout(r, 20));
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (route.request().method() === 'POST' && /\/(choose|answer|decide|questions)$/.test(api)) sent.push(`${api.split('/').at(-2)} ${route.request().postDataJSON()?.key ?? ''}`);
    const queue = (at.queue ?? []).map((text) => ({ id: `q-${text}`, text, at: now, by: null }));
    if (route.request().method() === 'DELETE' && api.includes('/queue/')) {
      at = { ...at, queue: at.queue?.filter((text) => !api.endsWith(encodeURIComponent(`q-${text}`))) };
      return route.fulfill({ json: { ok: true, removed: 1 } });
    }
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
  ['a notice comes', {}, { notices: ['The build is green'] }],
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
  // One alone slides the next answer under the pointer, where two or more move past it.
  ['one message is queued', {}, { queue: ['Then tag it'] }],
  ['the one queued message goes', { queue: ['Then tag it'] }, {}],
  ['another session asks', {}, { sessions: TWO }],
  ['its command is drawn longer', {}, { command: LONGER }],
  ['a machine goes away', { hosts: HOSTS }, { hosts: { ...HOSTS, studio: false } }],
  ['the bar about an older server comes', {}, { old: true }],
];

/** How long the guard refuses an answer that has only just come under the finger (SETTLE_MS in web/askGuard.ts). */
const SETTLE = 400;
/** From now on the page remembers when it last saw `there` (an expression): at every change and in every frame. */
const sees = (page: Page, there: string) => page.evaluate((there) => {
  const t = window as unknown as Times;
  const is = (0, eval)(`() => ${there}`) as () => boolean;
  const look = () => { if (t.looks === look && is()) t.last = performance.now(); };
  t.looks = look;
  new MutationObserver(look).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  const frame = () => t.looks === look && (look(), requestAnimationFrame(frame));
  frame();
}, there);
/**
 * How long after that the last press came down, both by the page's own clock. Under SETTLE it must give nothing, whatever the
 * machine was busy with. Later it says nothing about the guard, given or not: it's made again, and a test in which none came
 * in time is red.
 */
const pressedAfter = (page: Page) => page.evaluate(() => { const t = window as unknown as Times; return Math.round(t.came - t.last); });
const TRIES = 6;
/** Its card is open: one of the first two, or by a press on its line. */
const opened = async (page: Page, name: string) => {
  const line = page.locator('.need-line', { hasText: name });
  if (await line.count()) await line.click();
  await page.locator('.need-open', { hasText: name }).first().waitFor();
};
/** What a body throws to be done again: its press came too late to say anything. */
class Late extends Error {}
/** `once` on a page of its own, again as long as it says it came too late. Red if none ever came in time. */
const inTime = async (once: () => Promise<void>) => {
  const late: string[] = [];
  while (late.length < TRIES) {
    try {
      return await once();
    } catch (e) {
      if (!(e instanceof Late)) throw e;
      late.push(e.message);
    }
  }
  assert.fail(`never pressed in time: ${late.join(', ')} ms after`);
};
/** For a press that must give nothing: `given`, unless it came too late, by the page's clock. `ms`: how late, if not counted from `sees`. */
const givesNone = async (page: Page, given: () => unknown[], ms?: number) => {
  ms ??= await pressedAfter(page);
  if (process.env.AH_UI_SAYS) console.log(`TIME ${ms} ms, ${given().length} given`);
  if (ms >= SETTLE) {
    await page.context().close();
    throw new Late(String(ms));
  }
  assert.deepEqual(given(), [], `pressed ${ms} ms after`);
};

/** Nothing on its way any more, and what's there has been there a while. */
const rest = async (page: Page) => {
  await page.waitForFunction(() => performance.now() - Math.max((window as unknown as Times).moved, (window as unknown as Times).down) > 700, null, { polling: 100 });
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity));
};
/** A press on nothing, by what this device has: a finger makes some rows taller (`data-touch`). A tap in the corner would be Back's: a browser gives a finger what's next to it. */
const touched = async (page: Page, phone: boolean) => {
  const at = page.url();
  // Until it knows a finger: a busy page may not be listening yet.
  if (phone) await page.waitForFunction(() => (['pointerdown', 'pointerup'].forEach((k) => document.body.dispatchEvent(new PointerEvent(k, { bubbles: true, pointerType: 'touch' }))), document.documentElement.hasAttribute('data-touch')), null, { polling: 100 });
  else await page.mouse.click(2, 2);
  assert.equal(page.url(), at, 'still on the page under test');
};
const change = (page: Page, to: Change) => page.evaluate(({ state, entry }) => {
  const push = (window as unknown as { push: (type: string, data: unknown) => void }).push;
  push('state', state);
  if (entry) push('append', { type: 'append', entries: [entry], head: entry.seq });
}, { state: stateOf(to), entry: to.says ? said(99, 'assistant', to.says) : null });
/** For a press that must be refused, and say so: it came while it still had to be. */
const early = async (page: Page) => {
  const ms = await pressedAfter(page);
  if (ms < SETTLE) return;
  await page.context().close();
  throw new Late(String(ms));
};
/** What a press that wasn't taken says, where, and to whom it's read. */
const NOT_SENT = 'Not sent: the page had just changed there.';
const NOT_CHANGED = 'Not changed: the page had just moved.';
const line = (page: Page) => page.evaluate(() => ({
  says: [...document.querySelectorAll<HTMLElement>('[data-not-sent]')].map((e) => getComputedStyle(e, '::after').content),
  // Where its words lie: over nothing you press or read, and none of them cut.
  over: [...document.querySelectorAll<HTMLElement>('[data-not-sent]')].flatMap((e) => {
    const s = getComputedStyle(e, '::after');
    if (s.position !== 'absolute') return [];
    const pen = document.createElement('canvas').getContext('2d')!;
    pen.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    const needs = pen.measureText(s.content.match(/"(.*?)"/)![1]!).width;
    const has = parseFloat(s.width);
    const own = e.getBoundingClientRect();
    const h = parseFloat(s.height);
    const x = own.x + parseFloat(s.left), y = own.y + parseFloat(s.top) - (s.translate === 'none' ? 0 : h / 2);
    const under = [...document.querySelectorAll<HTMLElement>('button, input, a, h2, pre, code, .ask-asked, .ask-option, .ask-row')].filter((b) => {
      if (e.contains(b) && e.dataset.notSent === 'over' || !b.checkVisibility({ visibilityProperty: true })) return false;
      const r = b.getBoundingClientRect();
      return r.width * r.height > 0 && r.left < x + has - 1 && r.right > x + 1 && r.top < y + h - 2 && r.bottom > y + 2;
    });
    // The words it stands in for are out of sight: two lines of words in one place are none.
    const shows = e.dataset.notSent !== 'over' ? [] : [e, ...e.querySelectorAll<HTMLElement>('*')].filter((b) => {
      if (![...b.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) return false;
      for (let up = b; up !== e; up = up.parentElement!) if (getComputedStyle(up).opacity === '0') return false;
      return !/^rgba\(.*, 0\)$/.test(getComputedStyle(b).color);
    });
    return [...(needs > has + 2 ? [`cut: ${has} of ${needs}`] : []), ...shows.map((b) => `still seen under it: ${b.textContent}`), ...under.map((b) => `${b.tagName}.${b.className}`)];
  }),
  heard: [...document.querySelectorAll<HTMLElement>('[role="status"]')].map((e) => e.textContent).filter((w) => /^Not (sent|changed)/.test(w ?? '')),
}));
/** Where everything that's seen stands: what holds nothing else, and has a size. */
const stands = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.card *, .approval *, .ask-banner *, .ns-trust *, section[aria-label="Notices"] *')].filter((e) => !e.children.length).map((e) => { const r = e.getBoundingClientRect(); return r.width * r.height ? [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 10) / 10).join() : ''; }).join('|'));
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
      if (line) await opened(on.page, line);
      // Somewhere else on the page, once: it's a page you've used.
      await touched(on.page, phone);
      await rest(on.page);
      return on;
    };
    let on = await start();
    const go = async (c: Change) => (on.go(c), await change(on.page, c));
    const before = await answers(on.page);
    assert.ok(before.length >= 3, 'there are answers to press');
    if (where === 'a session') assert.equal(await on.page.locator('.gui .approval .ask-option').count(), 3, 'in the session');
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
        if (t.down - t.moved > 380) {
          assert.ok(tries < TRIES, `never pressed in time: ${Math.round(t.down - t.moved)} ms after it came there`);
          continue;
        }
        assert.deepEqual(sent, [], `${Math.round(t.down - t.moved)} ms after, pressed where ${p.was} was, over ${p.is}`);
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

for (const phone of [true, false]) for (const [where, movers] of [['the Inbox', INBOX], ['a session', SESSION]] as const) {
  for (const [what, from, to, line] of movers) test(`${phone ? 'phone' : 'desktop'}, ${where}, ${what}: the answers stay put, in every frame`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors, go } = await open(phone, where === 'a session', from);
    if (line) await opened(page, line);
    await touched(page, phone);
    await rest(page);
    const before = await answers(page);
    assert.ok(before.length >= 3, 'there are answers');
    await page.evaluate(() => {
      const t = window as unknown as { far: number };
      const all = () => new Map([...document.querySelectorAll<HTMLElement>('.ask-option')].map((b) => [`${b.closest('[data-need]')?.getAttribute('data-need')} ${b.innerText.replace(/again for.*/s, '')}`, b.getBoundingClientRect().y]));
      const first = all();
      t.far = 0;
      const look = () => {
        for (const [k, y] of all()) if (first.has(k) && first.get(k)! < innerHeight) t.far = Math.max(t.far, Math.abs(y - first.get(k)!));
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    go(to);
    await change(page, to);
    await page.waitForTimeout(900);
    const far = await page.evaluate(() => (window as unknown as { far: number }).far);
    if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/${phone ? 'phone' : 'desktop'}-${where}-${what}.png`.replaceAll(' ', '-') });
    assert.ok(far <= 2, `moved by ${far} px`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

const until = async (is: () => boolean, why: string) => {
  for (const end = Date.now() + 5000; !is(); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, why);
};
/** Something of `height` over the whole list, whatever it is. */
const push = (page: Page, height: number) => page.evaluate(async (height) => {
  const at = document.querySelector('.inbox-lists')!;
  const over = document.querySelector<HTMLElement>('.over') ?? Object.assign(document.createElement('div'), { className: 'over' });
  // As if by your own hand, or it would be taken back (web/stay.ts).
  dispatchEvent(new WheelEvent('wheel'));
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
      await page.evaluate(() => void setInterval(() => { dispatchEvent(new WheelEvent('wheel')); const o = document.querySelector<HTMLElement>('.over')!; o.style.height = o.style.height === '0px' ? '8px' : '0px'; }, 60));
      await page.waitForTimeout(1200);
      await press(page, x, y);
      return ['bbe90020 3'];
    }],
    ['your own scroll brought it there, and it has stood there as long as anything else that moved', async (page, sent) => {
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
      // Sooner it's refused: nobody can tell your scroll from the page's own.
      if (!phone) {
        await press(page, b.x, b.y);
        const t = await page.evaluate(() => ({ ...(window as unknown as Times) }));
        if (t.down - t.moved < 380) assert.deepEqual(sent, [], 'not yet');
      }
      await page.waitForFunction(() => performance.now() - (window as unknown as Times).moved > 450, null, { polling: 'raf' });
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

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: whatever pushes the answers, a press on its way gives none, and the next one is taken`, { skip, timeout: 90_000 }, async () => {
  for (const wait of [0, 150, 300]) await inTime(async () => {
    const { ctx, page, sent } = await open(phone, false, {});
    await rest(page);
    const list = await answers(page);
    const [x, y] = await middle(page, 2);
    const press = () => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    // (Last seen at its old place, the second answer.)
    await sees(page, `!!document.elementFromPoint(${x}, ${y})?.closest('.ask-option')?.innerText.includes('No,')`);
    await push(page, list[2].y - list[1].y);
    await page.waitForTimeout(wait);
    await press();
    await page.waitForTimeout(150);
    await givesNone(page, () => sent);
    assert.equal(await page.evaluate(() => (window as unknown as Times).buzzes), 0, 'and nothing is felt');
    await rest(page);
    await press();
    await until(() => sent.length > 0, 'the next press is taken');
    assert.deepEqual(sent, ['bbe90020 2']);
    await ctx.close();
  });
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

/** How far any answer has come from where it stood, in any frame from now on. */
const watchFar = (page: Page) => page.evaluate(() => {
  const t = window as unknown as { far: number };
  const all = () => new Map([...document.querySelectorAll<HTMLElement>('.ask-option')].map((b) => [`${b.closest('[data-need]')?.getAttribute('data-need')} ${b.innerText}`, b.getBoundingClientRect().y]));
  const first = all();
  t.far = 0;
  const look = () => {
    for (const [k, y] of all()) if (first.has(k)) t.far = Math.max(t.far, Math.abs(y - first.get(k)!));
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
});
const far = (page: Page) => page.evaluate(() => (window as unknown as { far: number }).far);
const roomSays = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.need-gone')].filter((e) => e.checkVisibility()).map((e) => e.innerText.replace(/\s+/g, ' ').trim()));

// Two are open, you answer the upper one and go on to the lower one, and only then is the upper one over. (With your hand still
// where it answered, the lower one comes up into its place: answer-taken.test.ts.)
for (const phone of [true, false]) for (const after of [900, 2000]) test(`${phone ? 'phone' : 'desktop'}: the upper of two answered, your hand on the lower one, and over ${after} ms later: that one stays put, and its answer is taken there`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, { sessions: TWO });
  await opened(page, 'C');
  await touched(page, phone);
  await rest(page);
  const press = async (which: string) => {
    const a = (await answers(page)).find((one) => one.says === which)!;
    await (phone ? page.touchscreen.tap(a.x + a.w / 2, a.y + a.h / 2) : page.mouse.click(a.x + a.w / 2, a.y + a.h / 2));
  };
  if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/upper-${phone ? 'phone' : 'desktop'}-${after}-1-both.png` });
  // Its session is over before the host has said that it took the answer.
  let took = () => {};
  await page.route('**/choose', async (route) => {
    if (sent.length) return route.fallback();
    sent.push('bbe90020 1');
    await new Promise<void>((done) => (took = done));
    await route.fulfill({ json: {} }).catch(() => {});
  });
  await press('bbe90020 1');
  await until(() => sent.length === 1, 'the upper one is answered');
  await page.waitForTimeout(150);
  // On the lower one's command, where a press opens nothing.
  const lower = (await page.locator('.need-open').nth(1).locator('pre, code').first().boundingBox())!;
  await pressAt(page, phone, lower.x + lower.width / 2, lower.y + lower.height / 2);
  await page.waitForTimeout(after - 250);
  if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/upper-${phone ? 'phone' : 'desktop'}-${after}-2-answered.png` });
  const title = () => page.evaluate(() => { const e = document.querySelector('.need-gone bdi') ?? document.querySelector('.need-open .card-title')!; const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().x; });
  const stood = await title();
  await watchFar(page);
  go({ sessions: { ...TWO, A: 'busy' } });
  await change(page, { sessions: { ...TWO, A: 'busy' } });
  await page.waitForFunction(() => document.querySelectorAll('.need-open').length === 1);
  took();
  await page.waitForTimeout(700);
  if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/upper-${phone ? 'phone' : 'desktop'}-${after}-3-over.png` });
  assert.ok((await far(page)) <= 2, `moved by ${await far(page)} px`);
  assert.deepEqual(await roomSays(page), ['A · no longer needs you']);
  assert.ok(Math.abs((await title()) - stood) <= 1, `the line starts at ${await title()}, the title stood at ${stood}`);
  await press('bbe90022 1');
  await until(() => sent.length === 2, 'the lower one is answered');
  assert.deepEqual(sent, ['bbe90020 1', 'bbe90022 1']);
  await ctx.close();
});

/** The requests as they stand: open or a line, where its title is, and where its answers begin. */
const needs = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.need-open, .need-line')].map((e) => {
  const title = e.querySelector<HTMLElement>('.card-title, .need-title')!;
  const r = title.getBoundingClientRect();
  return { title: title.innerText, open: e.matches('.need-open'), y: r.y + r.height / 2, answers: e.querySelector('.ask-options')?.getBoundingClientRect().y ?? null };
}));
const need = async (page: Page, title: string) => (await needs(page)).find((n) => n.title === title)!;
/** All eight in their order, so none changes its name: those named wait, the others work. */
const waits = (names: string): Change => ({ sessions: Object.fromEntries('ABCDEFGH'.split('').map((n) => [n, names.includes(n) ? 'waiting' : 'busy'])) });

// The open ones are answered elsewhere, and the one below was only a line: it opened in the upper one's place, its Yes under the finger.
for (const phone of [true, false]) for (const names of ['ABC', 'ABCDE']) for (const [at, meanwhile] of [[0], [430], [900], [430, 'wheel'], [430, 'key']] as Array<[number, string?]>) test(`${phone ? 'phone' : 'desktop'}: the open one of ${names.length} ends elsewhere${meanwhile ? `, a ${meanwhile} as it goes` : ''}: a press where its Yes was, ${at} ms later, answers no other, and the next one opens where its line stood`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, waits(names));
  // Tall enough for the third one's line: at the very bottom the page scrolls to it (its own test, below).
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 1250 });
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const press = (a: Answer) => (phone ? page.touchscreen.tap(a.x + a.w / 2, a.y + a.h / 2) : page.mouse.click(a.x + a.w / 2, a.y + a.h / 2));
  const stood = await need(page, 'C');
  assert.equal(stood.open, false, 'a line until then');
  if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/next-${phone ? 'phone' : 'desktop'}-${names}-1.png` });
  if (meanwhile) await page.evaluate((what) => void document.body.dispatchEvent(what === 'wheel' ? new WheelEvent('wheel', { bubbles: true }) : new KeyboardEvent('keydown', { key: 'Shift', bubbles: true })), meanwhile);
  const to = waits(names.slice(2));
  go(to);
  await change(page, to);
  await page.waitForFunction(() => ![...document.querySelectorAll('.need-open .card-title')].some((e) => (e as HTMLElement).innerText === 'A'));
  await page.waitForTimeout(at);
  await press(yes);
  // On a phone one that opens by itself takes no finger for its first 0.75 s.
  await page.waitForTimeout(phone ? 1000 : 700);
  assert.deepEqual(sent, [], 'the other one is answered');
  const now = await need(page, 'C');
  assert.equal(now.open, true, 'opened by itself');
  // A card's title stands a little lower in it than a line's.
  assert.ok(Math.abs(now.y - stood.y) <= 10, `its title is at ${now.y}, its line's was at ${stood.y}`);
  assert.deepEqual(await roomSays(page), ['A · no longer needs you B · no longer needs you']);
  if (process.env.AH_UI_SHOTS) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/next-${phone ? 'phone' : 'desktop'}-${names}-2.png` });
  await press((await answers(page)).find((a) => a.says === 'bbe90022 1')!);
  await until(() => sent.length === 1, 'a press on its own answer is taken');
  assert.deepEqual(sent, ['bbe90022 1']);
  await ctx.close();
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: a line at the very bottom opens there: as much scroll as its question needs, and its answers are still out of reach`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go } = await open(phone, false, waits('ABCDE'));
  await touched(page, phone);
  const end = () => page.evaluate(() => document.querySelector('.tabdock')?.getBoundingClientRect().y ?? innerHeight);
  await page.evaluate((end) => {
    dispatchEvent(new WheelEvent('wheel'));
    const line = document.querySelector<HTMLElement>('.need-line')!;
    line.closest('.page')!.prepend(Object.assign(document.createElement('div'), { style: `flex: none; height: ${end - 2 - line.getBoundingClientRect().bottom}px` }));
  }, await end());
  await rest(page);
  await page.waitForTimeout(700);
  assert.ok((await need(page, 'C')).y > (await end()) - 60, 'at the bottom');
  go(waits('CDE'));
  await change(page, waits('CDE'));
  await page.waitForTimeout(700);
  const now = await need(page, 'C');
  assert.ok(now.open && now.y > 0, 'open, its title in sight');
  assert.ok(Math.abs(now.answers! - (await end())) <= 14, `its answers begin at ${now.answers}, what's seen ends at ${await end()}`);
  await ctx.close();
});

/** Every kind of request, its answer pressed in its card: what it asks, and the button. */
const OWN: Array<[string, Change, string]> = [
  ['a choice', {}, '.ask-option'],
  ['Approve', { ask: { kind: 'command', text: 'Bash command\n\n  ./keys/rotate.sh\n\nDo you want to proceed?' } }, '.btn.primary'],
  ['the last question of a form', { part: 2 }, '[data-row]'],
  ['cut-off sessions', { interrupted: true }, '.btn.primary'],
];
for (const phone of [true, false]) for (const [what, asks, button] of OWN) test(`${phone ? 'phone' : 'desktop'}: ${what} answered by you: the next one comes up into its place, and a second press there gives none`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const cut = !!asks.interrupted;
  const { ctx, page, sent, go } = await open(phone, false, { ...waits(cut ? 'C' : 'ACD'), ...asks }, { at: '', for: '.need-open .btn.primary, .need-open .ask-option, .need-open [data-row]' });
  let posts = 0;
  page.on('request', (r) => void (r.method() === 'POST' && /\/(choose|answer|questions|interruptions?|restore)\b/.test(r.url()) && posts++));
  await touched(page, phone);
  await rest(page);
  const first = await page.evaluate(() => (document.querySelector('.need-open .card-title') as HTMLElement).innerText);
  const at = (await page.locator(`.need-open ${button}`).first().boundingBox())!;
  const press = () => (phone ? page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2) : page.mouse.click(at.x + at.width / 2, at.y + at.height / 2));
  const stood = await need(page, first);
  // (Its card can go as the host takes the answer: watched from before the press.)
  await sees(page, `[...document.querySelectorAll('.need-open .card-title')].some((e) => e.innerText === ${JSON.stringify(first)})`);
  await press();
  await until(() => posts > 0, 'answered');
  await page.waitForTimeout(600);
  sent.length = 0;
  const to = waits(cut ? 'C' : 'CD');
  go(to);
  await change(page, to);
  await page.waitForFunction(() => (document.querySelector('.need-open .card-title') as HTMLElement | null)?.innerText === 'C');
  await press();
  await page.waitForTimeout(100);
  // The next one takes none for a second.
  const ms = await pressedAfter(page);
  if (ms >= 1000) {
    await ctx.close();
    throw new Late(String(ms));
  }
  assert.deepEqual(sent, [], `pressed ${ms} ms after`);
  await page.waitForTimeout(500);
  const now = await need(page, 'C');
  assert.ok(now.open && Math.abs(now.y - stood.y) <= 2, `its title is at ${now.y}, the answered one's was at ${stood.y}`);
  assert.deepEqual(await roomSays(page), []);
  await ctx.close();
}));

// Nobody has read the next one within a second: a second, impatient press is still for the one you answered.
for (const phone of [true, false]) for (const gap of [450, 650, 900, 1150]) test(`${phone ? 'phone' : 'desktop'}: pressed again ${gap} ms after the next card came up into the place of the one you answered: ${gap < 1000 ? 'not sent, and it says so' : 'its answer is given'}`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent, go } = await open(phone, false, waits('AC'));
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const press = () => (phone ? page.touchscreen.tap(yes.x + yes.w / 2, yes.y + yes.h / 2) : page.mouse.click(yes.x + yes.w / 2, yes.y + yes.h / 2));
  // (Its card goes as the host takes the answer: watched from before the press.)
  await sees(page, `[...document.querySelectorAll('.need-open .card-title')].some((e) => e.innerText === 'A')`);
  await press();
  await until(() => sent.length === 1, 'answered');
  go(waits('C'));
  await change(page, waits('C'));
  await page.waitForFunction((gap) => performance.now() - (window as unknown as Times).last >= gap, gap, { polling: 'raf' });
  await press();
  await page.waitForTimeout(250);
  const ms = await pressedAfter(page);
  if (gap < 1000 && ms >= 1000) {
    await ctx.close();
    throw new Late(String(ms));
  }
  assert.deepEqual(sent.slice(1), gap < 1000 ? [] : ['bbe90022 1'], `pressed ${ms} ms after`);
  const { says, over, heard } = await line(page);
  assert.deepEqual([says.length, over, heard], gap < 1000 ? [1, [], [NOT_SENT]] : [0, [], []]);
  if (process.env.AH_UI_SHOTS && gap === 650) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/again-${phone ? 'phone' : 'desktop'}.png` });
  // And the next one is taken, once it may be.
  if (gap < 1000) {
    await page.waitForTimeout(1100);
    await press();
    await until(() => sent.length === 2, 'taken after a second');
    assert.equal(sent[1], 'bbe90022 1');
  }
  await ctx.close();
}));

// Only an answer that gets there makes it yours: opening, ticking or selecting something in the card is none.
type On = { page: Page; phone: boolean; sent: string[] };
const pressAt = (page: Page, phone: boolean, x: number, y: number) => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
const NONE: Array<[string, Change, (on: On) => Promise<void>, boolean?]> = [
  ['its command pressed', {}, async ({ page, phone }) => {
    const b = (await page.locator('.need-open pre, .need-open code').first().boundingBox())!;
    await pressAt(page, phone, b.x + 20, b.y + b.height / 2);
  }],
  ['Show terminal text pressed', {}, ({ page }) => page.locator('.need-open summary').first().click(), false],
  ['its title pressed, and back', {}, async ({ page }) => {
    await page.locator('.need-open .card-title').first().click();
    await page.locator('.gui .approval, .ask-banner').first().waitFor();
    await page.goBack();
    await page.locator('.need-open .ask-option').first().waitFor();
    await rest(page);
  }],
  ['an answer pressed that was refused', {}, async ({ page, phone, sent }) => {
    const first = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
    await page.evaluate(() => {
      dispatchEvent(new WheelEvent('wheel'));
      document.querySelector('.need-open')!.closest('.page')!.prepend(Object.assign(document.createElement('div'), { style: 'flex: none; height: 90px' }));
    });
    await page.waitForFunction((y) => document.querySelector('.need-open .ask-option')!.getBoundingClientRect().y > y + 60, first.y, { polling: 'raf' });
    await pressAt(page, phone, first.x + 60, first.y + 90 + first.h / 2);
    await page.waitForTimeout(100);
    assert.deepEqual([sent, (await line(page)).says.length], [[], 1], 'refused, and says so');
  }],
  ['an answer pressed that never got there', {}, async ({ page, phone }) => {
    await page.route('**/choose', (r) => r.abort());
    const first = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
    await pressAt(page, phone, first.x + 60, first.y + first.h / 2);
  }],
  ['a step of a form answered, with more to come', { part: 0 }, async ({ page, sent }) => {
    await page.locator('.need-open [data-row]').first().click();
    const next = page.locator('.need-open button[type="submit"]').first();
    if (await next.count()) await next.click();
    await until(() => sent.length === 1, 'the step is sent');
    sent.length = 0;
  }],
];
for (const phone of [true, false]) for (const [what, asks, act, only] of NONE) if (only === undefined || only === phone) test(`${phone ? 'phone' : 'desktop'}: ${what} is no answer: it ends elsewhere right after, and the next one opens where its line stood`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, { ...waits('AC'), ...asks }, { at: '', for: '.need-open .ask-option, .need-open [data-row]' });
  await touched(page, phone);
  await rest(page);
  // (A's own: the first card there is, until it goes.)
  const first = page.locator('.need-open').first().locator('.ask-option, [data-row]').first();
  let was = (await first.boundingBox())!;
  await act({ page, phone, sent });
  await page.waitForTimeout(900);
  // A step that's sent takes its choices with it, and what's below comes up.
  const there = !!(await first.count());
  // (The other card's answers may stand there by now, and take a press: what's pressed is A's own place.)
  was = (await (there ? first : page.locator('.need-open .card-title').first()).boundingBox())!;
  const stood = await need(page, 'C');
  go(waits('C'));
  await change(page, waits('C'));
  await page.waitForFunction(() => (document.querySelector('.need-open .card-title') as HTMLElement | null)?.innerText === 'C');
  await page.waitForTimeout(500);
  await pressAt(page, phone, was.x + 60, was.y + was.height / 2);
  await page.waitForTimeout(300);
  assert.deepEqual(sent, [], 'a press where its first answer was');
  const now = await need(page, 'C');
  // From the very bottom the page scrolls for its question: never down.
  assert.ok(now.open && now.y <= stood.y + 10 && (there ? now.y > was.y + was.height : now.y > stood.y - 10), `its title is at ${now.y}, its line's was at ${stood.y}`);
  assert.deepEqual(await roomSays(page), ['A · no longer needs you']);
  await ctx.close();
});

// Opened, it would reach down to where the one that went had its answers.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: only lines over the open one that ends elsewhere: they stay lines till you open one`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, waits('ABCD'));
  await page.locator('.need-line').nth(1).click();
  await touched(page, phone);
  await rest(page);
  for (const names of ['CD', 'C']) {
    go(waits(names));
    await change(page, waits(names));
    await page.waitForTimeout(700);
  }
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['C', false]]);
  // Whatever is drawn next, and whoever else asks.
  go(waits('CE'));
  await change(page, waits('CE'));
  await page.waitForFunction(() => document.querySelectorAll('.need-line, .need-open').length === 2);
  await page.waitForTimeout(300);
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['C', false], ['E', false]]);
  await page.locator('.need-line').first().click();
  await page.waitForTimeout(500);
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['C', true], ['E', false]]);
  assert.deepEqual(sent, []);
  await ctx.close();
});

const ENGINES = [['Chromium', null, ''], ['Firefox', firefox, process.env.AH_FIREFOX], ['Safari', webkit, process.env.AH_WEBKIT]] as const;

// A short page has nothing to scroll back: there the room comes under it, whatever pushed.
for (const [name, engine, path] of ENGINES) for (const size of [{ width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1240, height: 900 }, { width: 1920, height: 1080 }]) test(`${size.width} wide, ${name}: something comes over the list of a page too short to scroll, and no answer moves`, { skip: skip || (path === undefined && `no ${name}`), timeout: 60_000 }, async (t) => {
  const by = engine ? withoutWorker(await engine.launch(path ? { executablePath: path } : {})) : browser;
  if (engine) t.after(() => by.close());
  // (Firefox has no phone of its own: its window is as narrow.)
  const phone = size.width < 600 && name !== 'Firefox';
  const { ctx, page } = await open(phone, false, { sessions: { ...ONE } }, undefined, by);
  await page.setViewportSize(size);
  await touched(page, phone);
  await rest(page);
  const stood = await answers(page);
  assert.equal(stood.length, 3);
  for (const height of [68, 300]) {
    // By each frame as it's drawn, for half a second. (No hand of yours: as a line or a bar of the page's own comes.)
    const drawn = await page.evaluate((height) => new Promise<number[]>((done) => requestAnimationFrame((from) => {
      const y = () => document.querySelector('.need-open .ask-option')!.getBoundingClientRect().y;
      const was = y();
      const off: number[] = [];
      document.querySelector('.inbox-lists')!.before(Object.assign(document.createElement('div'), { style: `height: ${height}px` }));
      const look = (now: number) => setTimeout(() => (off.push(Math.round(Math.abs(y() - was))), now - from < 500 ? requestAnimationFrame(look) : done(off)));
      look(from);
    })), height);
    assert.ok(drawn.length > 3, `${drawn.length} frames`);
    assert.ok(Math.max(...drawn) <= 1, `${height} px came, and frame by frame the answers were off by ${drawn}`);
    const now = await answers(page);
    assert.deepEqual(now.map((a) => a.says), stood.map((a) => a.says));
    assert.ok(now.every((a, i) => Math.abs(a.y - stood[i]!.y) <= 1), `${now.map((a) => a.y)}, they stood at ${stood.map((a) => a.y)}`);
  }
  await ctx.close();
});

// What a crash cut off is told by a part of the page of its own, which may come late: only its first line stands there till then.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: the card about sessions cut off gets its answers late, and those under it stay`, { skip, timeout: 60_000 }, async () => {
  const cut = { cut: ['Orbit', 'Atlas', 'Studio'] };
  const { ctx, page, go, errors } = await open(phone, false, { ...cut, late: 'InterruptedCard' });
  await touched(page, phone);
  await rest(page);
  const card = page.locator('.need-open .card-interrupted');
  assert.equal((await card.innerText()).trim(), '3 sessions were interrupted');
  assert.equal(await card.locator('button').count(), 0);
  const [stood, height] = [await answers(page), (await card.boundingBox())!.height];
  assert.equal(stood.length, 3, 'the request under it');
  // By each frame as it's drawn, until half a second after.
  const drawn = page.evaluate(() => new Promise<number[]>((done) => {
    const y = () => document.querySelector('.need-open .ask-option')!.getBoundingClientRect().y;
    const [was, off] = [y(), [] as number[]];
    let from = 0;
    const look = (now: number) => setTimeout(() => {
      off.push(Math.round(Math.abs(y() - was)));
      if (!from && document.querySelector('.card-interrupted .btn')) from = now;
      if (from && now - from > 500) done(off);
      else requestAnimationFrame(look);
    });
    requestAnimationFrame(look);
  }));
  go(cut);
  assert.ok(Math.max(...(await drawn)) <= 1, `frame by frame the answers were off by ${await drawn}`);
  assert.ok((await card.boundingBox())!.height > height + 100, 'it grew');
  assert.equal(await card.getByRole('button', { name: 'Restore', exact: true }).count(), 3);
  assert.equal(await card.getByRole('button', { name: 'Restore all' }).count(), 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

// What the open one leaves is given to nobody, also not to one that wasn't there yet: it comes under that place, at once or
// soon after, and where the gone one's answers were nothing answers it at any time.
/** What comes after A, each so long after the one before; the one that opens, with what its first answer sends; what the room says. */
const COMES: Array<[what: string, steps: Array<[wait: number, to: Change]>, opens: string, gives: string, says: string]> = [
  ['another session asks in the same moment', [[0, waits('D')]], 'D', 'bbe90023 1', 'A · no longer needs you'],
  ...[100, 600, 2000].map((ms): (typeof COMES)[number] => [`another session asks ${ms} ms later`, [[0, waits('')], [ms, waits('D')]], 'D', 'bbe90023 1', 'A · no longer needs you']),
  ['three ask in the same moment', [[0, waits('DEF')]], 'D', 'bbe90023 1', 'A · no longer needs you'],
  ['its own session asks something else in the same moment', [[0, { ...waits('A'), asks: '-next', command: LONGER }]], 'A', 'bbe90020 1', 'A · asks something else now'],
  ['its own session asks something else 300 ms later', [[0, waits('')], [300, { ...waits('A'), asks: '-next', command: LONGER }]], 'A', 'bbe90020 1', 'A · asks something else now'],
  ['a job asks in the same moment', [[0, { ...waits(''), decision: 'Deploy?' }]], 'Deploy?', '', 'A · no longer needs you'],
  ['a review comes in the same moment', [[0, { ...waits(''), review: 'Sign in twice' }]], 'Sign in twice', '', 'A · no longer needs you'],
  ['another session asks, ends too, and a third asks', [[0, waits('D')], [700, waits('E')]], 'E', 'bbe90024 1', 'D · no longer needs you'],
];
for (const [name, engine, path] of ENGINES) for (const phone of name === 'Firefox' ? [false] : [true, false]) for (const [what, steps, opens, gives, says] of COMES) if (!engine || COMES[0]![0] === what) test(`${phone ? 'phone' : 'desktop'}, ${name}: the only request ends elsewhere, ${what}: it opens under the gone one's place, which stays bare`, { skip: skip || (engine && !existsSync(path || engine.executablePath()) ? `no ${name}` : false), timeout: 60_000 }, async (t) => {
  const by = engine ? withoutWorker(await engine.launch(path ? { executablePath: path } : {})) : browser;
  if (engine) t.after(() => by.close());
  const { ctx, page, errors, sent, go } = await open(phone, false, waits('A'), undefined, by);
  await touched(page, phone);
  await rest(page);
  const were = await answers(page);
  const yes = were.find((a) => a.says === 'bbe90020 1')!;
  const place = (await page.locator('.need-open').boundingBox())!;
  const asked = await page.locator('.need-open').getAttribute('data-asks');
  for (const [wait, to] of steps) {
    await page.waitForTimeout(wait);
    go(to);
    await change(page, to);
  }
  await page.waitForFunction(({ opens, asked }) => [...document.querySelectorAll<HTMLElement>('.need-open')].some((e) => e.dataset.asks !== asked && e.querySelector<HTMLElement>('.card-title')?.innerText === opens), { opens, asked });
  // At any time, not only while a new request takes no press anyway.
  for (const wait of [100, 500, 800]) {
    await page.waitForTimeout(wait);
    await pressAt(page, phone, yes.x + 60, yes.y + yes.h / 2);
  }
  await page.waitForTimeout(150);
  assert.deepEqual(sent, [], 'nothing answers where the gone one was');
  assert.equal(await page.locator('.need-open').count(), 1);
  const on = page.locator('.need-open');
  const head = (await on.locator('.card-title').boundingBox())!;
  assert.ok(head.y + head.height <= 900 && head.y >= 0, `its title is on the screen: ${head.y}`);
  if (steps.length < 2 || steps[0]![1].sessions!.D !== 'waiting') assert.ok(head.y >= place.y + place.height, `under the gone card's end: ${head.y}, ${place.y + place.height}`);
  assert.deepEqual(await roomSays(page), [says]);
  if (process.env.AH_UI_SHOTS && !engine) await page.screenshot({ path: `${process.env.AH_UI_SHOTS}/bare-${phone ? 'phone' : 'desktop'}-${what.replace(/\W+/g, '-')}.png` });
  // The new one is answered where it is, and stays there until then.
  if (gives) {
    // A phone's tabs lie over the page's end.
    await on.locator('.ask-option').first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await rest(page);
    const mine = (await answers(page)).find((a) => a.says === gives)!;
    await pressAt(page, phone, mine.x + 60, mine.y + mine.h / 2);
    await until(() => sent.length === 1, 'its own answer is taken');
    assert.deepEqual(sent, [gives]);
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("a review that's a line tells a layer you never reviewed from one that changed since", { skip, timeout: 60_000 }, async () => {
  for (const [never, says] of [[true, "Pushed fixes · you haven't reviewed this layer yet"], [false, 'Updated since your review']] as const) {
    const { ctx, page, errors } = await open(false, false, { ...waits('AB'), review: 'Sign in twice', never });
    const line = page.locator('.need-line', { hasText: 'Sign in twice' });
    await line.waitFor();
    assert.equal((await line.locator('.need-ask').innerText()).trim(), says);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: the room over one that came as the open one went goes when it's scrolled off the top, and nothing on the screen moves`, { skip, timeout: 60_000 }, async () => {
  const many = Object.fromEntries('EFGHIJKLMNOPQRSTUVWXYZ'.split('').map((n) => [n, 'busy'])) as Record<string, Status>;
  const to: Change = { sessions: { A: 'busy', B: 'busy', C: 'busy', D: 'waiting', ...many } };
  const { ctx, page, go } = await open(phone, false, { sessions: { ...to.sessions, A: 'waiting', D: 'busy' } });
  await touched(page, phone);
  await rest(page);
  go(to);
  await change(page, to);
  const card = page.locator('.need-open', { hasText: 'D' });
  await card.waitFor();
  await page.waitForTimeout(1000);
  const room = () => page.evaluate(() => parseFloat(document.querySelector<HTMLElement>('.need-open')!.style.getPropertyValue('--stay-over')) || 0);
  assert.ok((await room()) > 100, 'room over it');
  const y = async () => Math.round((await card.locator('.ask-option').first().boundingBox())!.y);
  const before = await y();
  const by = await page.evaluate(() => {
    const e = document.querySelector<HTMLElement>('.need-open')!;
    let box = e.parentElement!;
    while (!(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement!;
    const need = Math.ceil(e.getBoundingClientRect().top - box.getBoundingClientRect().top) + 8;
    const from = box.scrollTop;
    box.scrollTop += need;
    return box.scrollTop - from;
  });
  assert.equal(await y(), before - by, 'it moved with the scroll');
  await page.waitForTimeout(500);
  assert.equal(await room(), 0, 'the room has gone');
  assert.ok(Math.abs((await y()) - (before - by)) <= 1, 'and nothing you see moved for it');
  await ctx.close();
});

for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: two open, and the upper one's session asks something else in the same moment: a line, and the lower one stays where it is`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent, go } = await open(phone, false, waits('AC'));
  await opened(page, 'C');
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const lower = await need(page, 'C');
  const to: Change = { ...waits('AC'), asks: '-next', command: LONGER };
  go(to);
  await change(page, to);
  for (const wait of [150, 500, 800]) {
    await page.waitForTimeout(wait);
    await pressAt(page, phone, yes.x + 60, yes.y + yes.h / 2);
  }
  await page.waitForTimeout(150);
  assert.deepEqual(sent, [], 'nothing answers where the gone one was');
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['A', false], ['C', true]]);
  assert.ok(Math.abs((await need(page, 'C')).y - lower.y) <= 1, 'the lower one has not moved');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// A card that stood open before, with an older request, is a line like any other.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: two that stood open ask again later: the line of the second opens at a press`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent, go } = await open(phone, false, waits('AC'));
  const press = (on: Locator) => (phone ? on.tap() : on.click());
  await page.waitForFunction(() => document.querySelectorAll('.need-open').length === 2);
  await page.waitForTimeout(300);
  for (const to of [waits(''), { ...waits('AC'), anew: '-later' }]) {
    go(to);
    await change(page, to);
    await page.waitForTimeout(700);
  }
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['A', true], ['C', false]]);
  await press(page.locator('.need-line'));
  await page.waitForTimeout(500);
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['A', true], ['C', true]]);
  assert.deepEqual(sent, []);
  assert.deepEqual(errors, []);
  await ctx.close();
});
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: two open, the upper one goes for a moment and comes back asking something else: a line, and nothing answers where it was`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent, go } = await open(phone, false, waits('AC'));
  await opened(page, 'C');
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const lower = await need(page, 'C');
  for (const [wait, to] of [[0, waits('C')], [300, { ...waits('AC'), asks: '-next' }]] as Array<[number, Change]>) {
    await page.waitForTimeout(wait);
    go(to);
    await change(page, to);
  }
  for (const wait of [150, 500, 800]) {
    await page.waitForTimeout(wait);
    await pressAt(page, phone, yes.x + 60, yes.y + yes.h / 2);
  }
  await page.waitForTimeout(150);
  assert.deepEqual(sent, [], 'nothing answers where the gone one was');
  assert.deepEqual((await needs(page)).map((n) => [n.title, n.open]), [['C', true], ['A', false]]);
  assert.ok(Math.abs((await need(page, 'C')).y - lower.y) <= 1, 'the lower one has not moved');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Your own answers: the next part of your question comes back where it was, and another session's request, however soon after, waits its second.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: between two parts of a question you're answering the card goes and comes back: in its own place`, { skip, timeout: 60_000 }, async () => {
  const first: Change = { ...waits('A'), part: 0 };
  const { ctx, page, go } = await open(phone, false, first, { at: '', for: '.need-open .ask-row' });
  await touched(page, phone);
  await rest(page);
  const title = page.locator('.need-open .card-title');
  const y = (await title.boundingBox())!.y;
  await page.locator('.need-open .ask-row').first().click();
  for (const [wait, to] of [[200, { ...waits(''), part: 0 }], [500, { ...waits('A'), part: 1 }]] as Array<[number, Change]>) {
    await page.waitForTimeout(wait);
    go(to);
    await change(page, to);
  }
  await page.locator('.need-open', { hasText: 'Part 2' }).waitFor();
  await page.waitForTimeout(300);
  assert.ok(Math.abs((await title.boundingBox())!.y - y) <= 1, 'where part 1 was');
  assert.deepEqual(await roomSays(page), []);
  await ctx.close();
});
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: you answer the only one, and another asks 300 ms after it went: a second press there isn't sent for a second, and it says so`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent, go } = await open(phone, false, waits('A'));
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const press = () => pressAt(page, phone, yes.x + 60, yes.y + yes.h / 2);
  await press();
  await until(() => sent.length === 1, 'answered');
  go(waits(''));
  await change(page, waits(''));
  await page.waitForTimeout(300);
  await sees(page, `!document.querySelector('.need-open')`);
  go(waits('D'));
  await change(page, waits('D'));
  await page.waitForFunction(() => performance.now() - (window as unknown as Times).last >= 600, null, { polling: 'raf' });
  await press();
  await page.waitForTimeout(150);
  const ms = await pressedAfter(page);
  if (ms >= 1000) {
    await ctx.close();
    throw new Late(String(ms));
  }
  assert.deepEqual(sent.slice(1), [], `pressed ${ms} ms after`);
  assert.deepEqual((await line(page)).heard, [NOT_SENT]);
  await page.waitForTimeout(1100);
  await press();
  await until(() => sent.length === 2, 'taken after a second');
  assert.equal(sent[1], 'bbe90023 1');
  await ctx.close();
}));

// Your answer counts for the card that went by it, not for what comes there after.
for (const phone of [true, false]) for (const after of [500, 900]) test(`${phone ? 'phone' : 'desktop'}: you answered, it asked on, and 2 s later asks something else by itself: a press ${after} ms after where its answer was gives none`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, sent, go } = await open(phone, false, waits('A'));
  await touched(page, phone);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const press = () => pressAt(page, phone, yes.x + 60, yes.y + yes.h / 2);
  await press();
  await until(() => sent.length === 1, 'answered');
  for (const asks of ['-second', '-third']) {
    const to = { ...waits('A'), asks };
    go(to);
    await change(page, to);
    if (asks === '-second') await page.waitForTimeout(2000);
  }
  await page.waitForTimeout(after);
  await press();
  await page.waitForTimeout(200);
  assert.deepEqual(sent.slice(1), []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

// The room is for a hand on its way. It closes while none can be on its way to an answer, never by the time under a finger, and no page rests with a hole.
const GOES: Array<[string, Change]> = [['has gone', { sessions: { ...TWO, A: 'busy' } }], ['asks something else', { ...waits('AC'), asks: '-next', command: LONGER }]];
const SHUTS: Array<[what: string, phone: boolean, does: (page: Page) => Promise<unknown>]> = [
  ['a tap beside the list', true, async (page) => { const t = (await page.locator('h1.page-title button').boundingBox())!; await page.touchscreen.tap(t.x + t.width + 40, t.y + t.height / 2); }],
  ['the page hidden and back', true, (page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))],
  ['a press beside the list', false, (page) => page.mouse.click(700, 20)],
  ['the mouse off the list', false, (page) => page.mouse.move(60, 600)],
];
const OVER = "!!document.querySelector('.need-open[data-stay-over]')";
/** C is open under the room A left. */
const withRoom = async (phone: boolean, to: Change) => {
  const all = await open(phone, false, waits('AC'));
  const { page, go } = all;
  await opened(page, 'C');
  await touched(page, phone);
  if (!phone) await page.mouse.move(600, 500);
  await rest(page);
  go(to);
  await change(page, to);
  await page.waitForFunction(OVER);
  return all;
};
for (const [what, to] of GOES) for (const [by, phone, does] of SHUTS) test(`the upper one ${what}: the room it left closes by ${by}, not by the time, and no hole is left`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await withRoom(phone, to);
  const shot = async (which: string) => void (process.env.AH_UI_SHOTS && by.startsWith('a ') && (await page.screenshot({ path: join(process.env.AH_UI_SHOTS, `inbox-${which}-${phone ? 'phone' : 'desktop'}-${what.replaceAll(' ', '-')}.png`) })));
  await watchFar(page);
  await page.waitForTimeout(8000);
  assert.equal(await page.evaluate(OVER), true, 'it stays');
  assert.ok((await far(page)) <= 1, `and no answer moved: ${await far(page)} px`);
  await shot('room');
  const from = await page.evaluate(() => performance.now());
  await does(page);
  await page.waitForFunction(`!${OVER}`, null, { polling: 'raf', timeout: 5000 });
  const took = await page.evaluate((from) => performance.now() - from, from);
  if (by === 'the mouse off the list') assert.ok(took > 900 && took < 3500, `${Math.round(took)} ms after it left`);
  await rest(page);
  const gap = await page.evaluate(() => Math.min(...[...document.querySelectorAll('.need-line, .need-open > .card')].map((e) => e.getBoundingClientRect().top)) - document.querySelector('.inbox-col .section-label')!.getBoundingClientRect().bottom);
  assert.ok(gap < 32, `no hole under the heading: ${gap} px`);
  assert.deepEqual(await roomSays(page), []);
  await shot('room-closed');
  assert.deepEqual(errors, []);
  await ctx.close();
});
// What glides up carries the No past where the Yes was. A press there gives the Yes while it's still there, or nothing.
for (const [by, phone, does] of SHUTS) for (const wait of [0, 120, 300]) test(`the room closes by ${by}: a press ${wait} ms later where the Yes was never gives another answer`, { skip, timeout: 60_000 }, async () => {
  await inTime(async () => {
    const { ctx, page, sent } = await withRoom(phone, GOES[0]![1]);
    const yes = (await answers(page)).find((a) => a.says === 'bbe90022 1')!;
    const [x, y] = [yes.x + 60, yes.y + yes.h / 2];
    const no = (await answers(page)).find((a) => a.says === 'bbe90022 3')!;
    const room = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.need-open[data-stay-over]')!).getPropertyValue('--stay-over')));
    assert.ok(room > no.y - yes.y, `the No goes past there: ${room} px up, ${no.y - yes.y} px under the Yes`);
    await sees(page, OVER);
    await does(page);
    await page.waitForFunction(`!${OVER}`, null, { polling: 'raf', timeout: 9000 });
    await page.waitForTimeout(wait);
    await (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    await page.waitForTimeout(150);
    if (sent[0] !== 'bbe90022 1') await givesNone(page, () => sent);
    await ctx.close();
  });
});

// The room goes once you've scrolled it away, and nothing you see moves for that.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: the room a card left goes when it's scrolled off the top, and nothing on the screen moves`, { skip, timeout: 60_000 }, async () => {
  const many = Object.fromEntries('EFGHIJKLMNOPQRST'.split('').map((n) => [n, 'busy'])) as Record<string, Status>;
  const { ctx, page, go } = await open(phone, false, { sessions: { ...TWO, ...many } });
  await opened(page, 'C');
  await touched(page, phone);
  await rest(page);
  go({ sessions: { ...TWO, ...many, A: 'busy' } });
  await change(page, { sessions: { ...TWO, ...many, A: 'busy' } });
  await page.waitForFunction(() => document.querySelectorAll('.need-open').length === 1);
  await page.waitForTimeout(700);
  assert.deepEqual(await roomSays(page), ['A · no longer needs you']);
  const over = () => page.evaluate(() => document.querySelector('.need-open')!.hasAttribute('data-stay-over'));
  // A little: it's still there to be seen, and stays.
  await page.mouse.move(phone ? 200 : 850, 400);
  await page.mouse.wheel(0, 40);
  await page.waitForTimeout(500);
  assert.equal(await over(), true, 'still in sight');
  const top = () => page.evaluate(() => { const card = document.querySelector('.need-open')!; let e = card.parentElement!; while (!(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement!; return card.getBoundingClientRect().y - e.getBoundingClientRect().y; });
  for (let i = 0; i < 40 && (await top()) > -8; i++) (await page.mouse.wheel(0, 40), await page.waitForTimeout(30));
  assert.ok((await top()) <= -8, `scrolled off: ${await top()}`);
  await watchFar(page);
  await page.waitForFunction(() => !document.querySelector('.need-open')!.hasAttribute('data-stay-over'));
  await page.waitForTimeout(200);
  assert.ok((await far(page)) <= 2, `moved by ${await far(page)} px`);
  assert.ok((await top()) <= -6, 'still scrolled as far');
  // Back at the top there's no gap.
  await page.mouse.wheel(0, -4000);
  await page.waitForTimeout(500);
  const gap = await page.evaluate(() => document.querySelector('.need-open')!.getBoundingClientRect().y - document.querySelector('.section-label')!.getBoundingClientRect().bottom);
  assert.ok(gap < 40, `${Math.round(gap)} px over the card`);
  await ctx.close();
});

// Held in place, but not where the first unfinished drawing of the page had it: a session just opened has its request at the end.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: a session just opened has its request right over the message box`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open(phone, true, {});
  await page.waitForTimeout(1000);
  const gap = await page.evaluate(() => document.querySelector('.composer')!.getBoundingClientRect().y - document.querySelector('.gui .approval')!.getBoundingClientRect().bottom);
  assert.ok(gap >= 0 && gap < 60, `${Math.round(gap)} px between them`);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[data-stay-last]').length), 0, 'no empty room under it');
  await ctx.close();
});

/** What moves the answers does move them, as it still does while you scroll or type: else they'd be held where they are (web/stay.ts). */
const letMove = (page: Page) => page.evaluate(() => void setInterval(() => dispatchEvent(new WheelEvent('wheel')), 50));
/** The answer at a point: 1, 2 or 3, or 0. */
const AT = `(x, y) => { const b = document.elementFromPoint(x, y)?.closest('.ask-option'); return b ? (/don't ask/.test(b.innerText) ? 2 : /No,/.test(b.innerText) ? 3 : 1) : 0; }`;
for (const phone of [true, false]) {
  // Something over the list grows by `step` a frame until another answer is where the second stood; then the page may be `busy`.
  const creep = async (step: number, busy: number) => {
    for (let tries = 0; ; tries++) {
      const { ctx, page, sent } = await open(phone, false, {});
      await touched(page, phone);
      await letMove(page);
      await rest(page);
      const two = (await answers(page)).find((a) => a.says.endsWith(' 2'))!;
      const [x, y] = [two.x + 60, two.y + two.h / 2];
      await page.evaluate(({ x, y, step, busy, AT }) => new Promise<void>((done) => {
        const at = (0, eval)(AT) as (x: number, y: number) => number;
        const over = Object.assign(document.createElement('div'), { className: 'over' });
        document.querySelector('.inbox-lists')!.before(over);
        let height = 0;
        const grow = () => {
          over.style.height = `${(height += step)}px`;
          if (at(x, y) !== 1) return void requestAnimationFrame(grow);
          // Drawn, and seen: then the page has something else to do.
          requestAnimationFrame(() => setTimeout(() => {
            done();
            if (busy) setTimeout(() => { for (const end = performance.now() + busy; performance.now() < end; ); }, 40);
          }, 20));
        };
        requestAnimationFrame(grow);
      }), { x, y, step, busy, AT });
      if (busy) await page.waitForTimeout(60);
      if (phone) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await page.waitForTimeout(200);
      const t = await page.evaluate(() => ({ ...(window as unknown as Times) }));
      const [after, late] = [Math.round(t.came - t.moved), Math.round(t.down - t.came)];
      await ctx.close();
      if (after < 380 && (!busy || late + after > 420)) return assert.deepEqual(sent, [], `pressed ${after} ms after another answer came there, heard ${late} ms later`);
      assert.ok(tries < 5, `pressed in time (${after} ms after, heard ${late} ms later)`);
    }
  };
  for (const step of [1, 2]) test(`${phone ? 'phone' : 'desktop'}: answers that creep, ${step} px a frame: a press where another slid gives none`, { skip, timeout: 60_000 }, () => creep(step, 0));
  for (const busy of [500, 800]) test(`${phone ? 'phone' : 'desktop'}: a page busy for ${busy} ms judges a press by when the finger came down`, { skip, timeout: 60_000 }, () => creep(60, busy));
}

// A finger that comes down on one thing and is lifted from another gives nothing, however long the other has stood by then.
const OTHER = './keys/remove.sh';
const HELD: Array<[string, { session?: boolean; from: Change; to: Change; over?: number; /** You answered it just before. */ twice?: boolean; on: number; sent: number }]> = [
  // Gone by itself, it leaves only room there: another's card comes up after your own answer. A browser gives no press when
  // what the finger came down on is gone, so this one holds without the guard too: it's here to stay that way.
  ['you answered it, its session ends, and another’s card comes there', { from: { sessions: TWO }, to: { sessions: { ...TWO, A: 'busy' } }, twice: true, on: 0, sent: 0 }],
  ['its session asks something else', { session: true, from: {}, to: { asks: '-next', command: OTHER }, on: 0, sent: 0 }],
  ['on plain words, and an answer comes there', { from: {}, to: {}, over: 60, on: 60, sent: 0 }],
  ['nothing changes', { from: {}, to: {}, on: 0, sent: 1 }],
];
for (const [what, c] of HELD) for (const held of [500, 1200]) test(`phone: a finger down for ${held} ms: ${what}: ${c.sent ? 'its answer is given' : 'none is'}`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(true, !!c.session, c.from);
  await touched(page, true);
  if (c.over) await push(page, c.over);
  await rest(page);
  const one = (await answers(page)).find((a) => a.says.endsWith(' 1'))!;
  const [x, y] = [one.x + 60, one.y + one.h / 2 - c.on];
  const there = () => page.evaluate(({ x, y, AT }) => ((0, eval)(AT) as (x: number, y: number) => number)(x, y), { x, y, AT });
  assert.equal(await there(), c.on ? 0 : 1, 'what the finger comes down on');
  const cdp = await ctx.newCDPSession(page);
  if (c.twice) {
    await page.touchscreen.tap(x, y);
    await until(() => sent.length === 1, 'your own answer goes out');
    sent.length = 0;
    await page.waitForTimeout(300);
  }
  const from = Date.now();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  go(c.to);
  if (c.over) await push(page, 0);
  else await change(page, c.to);
  await page.waitForTimeout(Math.max(0, held - (Date.now() - from)));
  // A card that just came takes a moment before it feels a finger at all.
  for (const end = Date.now() + 5000; (await there()) !== 1; ) assert.ok(Date.now() < end, 'an answer is under it as it lifts');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
  assert.equal(sent.length, c.sent, sent.join());
  await ctx.close();
});

// Gone by itself, its card leaves only room under the finger, however long that's held.
for (const held of [500, 1200]) test(`phone: a finger down for ${held} ms: its session ends elsewhere: nothing comes under it, and none is given`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(true, false, waits('AC'));
  await touched(page, true);
  await rest(page);
  const yes = (await answers(page)).find((a) => a.says === 'bbe90020 1')!;
  const [x, y] = [yes.x + 60, yes.y + yes.h / 2];
  await page.evaluate(({ x, y }) => {
    const t = window as unknown as { under: string[] };
    t.under = [];
    const look = () => {
      const card = document.elementFromPoint(x, y)?.closest('.need-open, .need-line');
      const title = card?.querySelector<HTMLElement>('.card-title, .need-title')?.innerText ?? '';
      // The room over a card is the card's own, and nothing in it can be pressed.
      if (title && title !== 'A' && !document.elementFromPoint(x, y)!.closest('.need-gone')) t.under.push(title);
      requestAnimationFrame(look);
    };
    look();
  }, { x, y });
  const cdp = await ctx.newCDPSession(page);
  const from = Date.now();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  go(waits('C'));
  await change(page, waits('C'));
  await page.waitForFunction(() => (document.querySelector('.need-open .card-title') as HTMLElement | null)?.innerText === 'C');
  await page.waitForTimeout(Math.max(0, held - (Date.now() - from)));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => [...new Set((window as unknown as { under: string[] }).under)]), [], 'nothing under it');
  assert.deepEqual(sent, []);
  assert.deepEqual(await roomSays(page), ['A · no longer needs you']);
  await ctx.close();
});

// What your own press brings, however long the host takes: another request waits 400 ms from when it's seen (its answer
// goes out at once), a question's next part counts from your press (nothing goes out before the look back), as askGuard.ts
// has it. This guard adds nothing to either, though the conversation scrolls to the new one as it's drawn.
for (const phone of [true, false]) for (const [what, from, to, sees, waits] of [
  ['another request', {}, { asks: '-next', command: LONGER }, 'check.sh', true],
  ['the next part', { part: 0 }, { part: 1 }, 'Part 2', false],
] as Array<[string, Change, Change, string, boolean]>) test(`${phone ? 'phone' : 'desktop'}: ${what}, late after your press, ${waits ? 'takes one once it has waited, and no later' : 'takes one at once'}`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, true, from, from.part === undefined ? undefined : { at: '#bbe90020', for: '.gui .approval .ask-row' });
  await touched(page, phone);
  await rest(page);
  const first = page.locator('.gui .approval').locator('.ask-option, .ask-row').first();
  await first.waitFor();
  // Once, and by its place: `tap()` and `click()` may scroll the page and try again at once, on what has just moved.
  const r = (await first.boundingBox())!;
  await (phone ? page.touchscreen.tap(r.x + r.width / 2, r.y + r.height / 2) : page.mouse.click(r.x + r.width / 2, r.y + r.height / 2));
  await until(() => sent.length === 1, 'the first press answers');
  await page.waitForTimeout(900);
  go(to);
  const taken = page.evaluate(({ sees, waits }) => new Promise<number>((done) => {
    let seen = 0;
    const look = () => {
      const card = document.querySelector('.gui .approval');
      if (!card?.textContent?.includes(sees)) return void requestAnimationFrame(look);
      seen ||= performance.now();
      // Held, or drawn only just now: the next frames.
      if ((waits && performance.now() - seen < 100) || card.querySelector('[data-new]') || card.closest('[data-new]') || performance.now() - seen < 60) return void requestAnimationFrame(look);
      const on = card.querySelector<HTMLElement>('.ask-option, .ask-row')!;
      const r = on.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, detail: 1 };
      const under = document.elementFromPoint(at.clientX, at.clientY)!;
      for (const k of ['pointerdown', 'pointerup', 'click']) under.dispatchEvent(new PointerEvent(k, at));
      done(performance.now() - seen);
    };
    look();
  }), { sees, waits });
  await change(page, to);
  const after = await taken;
  await until(() => sent.length === 2, `the press ${Math.round(after)} ms after it was seen is taken`);
  if (waits) assert.ok(after >= 380, `it waited: ${Math.round(after)} ms`);
  await ctx.close();
});

/** Something of its own height comes over the message box, whatever it is: the conversation gets shorter, and scrolls itself to its end. */
const comesUnder = (page: Page) => page.evaluate(() => document.querySelector('.composer')!.before(Object.assign(document.createElement('div'), { style: 'flex: none; height: 60px' })));
for (const phone of [true, false]) for (const [what, act] of [
  ['as you type', (page) => page.evaluate(() => void document.querySelector('.composer textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true })))],
  ['as you scroll somewhere else', (page) => page.evaluate(() => void document.querySelector('.composer')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true })))],
  ['right after your own scroll', (page) => page.evaluate(() => void document.querySelector('.gui .gui-feed')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true })))],
] as Array<[string, (page: Page) => Promise<unknown>]>) test(`${phone ? 'phone' : 'desktop'}: a line comes over the message box ${what}: a press where another answer slid gives none`, { skip, timeout: 60_000 }, async () => {
  const start = async () => {
    const on = await open(phone, true, {});
    await touched(on.page, phone);
    await letMove(on.page);
    await rest(on.page);
    return on;
  };
  let on = await start();
  const before = await answers(on.page);
  await comesUnder(on.page);
  await on.page.waitForTimeout(300);
  await rest(on.page);
  const [p] = slid(before, await answers(on.page));
  assert.ok(p, 'another answer slides there');
  for (let tries = 0; ; tries++) {
    await on.ctx.close();
    on = await start();
    const { page, sent } = on;
    await comesUnder(page);
    // All the while, until it has slid there and once more.
    const there = () => page.evaluate(([x, y]) => { const b = document.elementFromPoint(x, y)?.closest<HTMLElement>('.ask-option'); return b ? (/don't ask/.test(b.innerText) ? 2 : /No,/.test(b.innerText) ? 3 : 1) : 0; }, [p.x, p.y] as const);
    for (let i = 0; i < 400 && (await there()) !== Number(p.is.at(-1)); i++) await act(page);
    await act(page);
    if (phone) await page.touchscreen.tap(p.x, p.y);
    else await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(200);
    const t = await page.evaluate(() => ({ ...(window as unknown as Times) }));
    // On a slow machine it may come only once the answer has stood there: that one counts for nothing.
    if (t.down - t.moved < 380) {
      assert.deepEqual(sent, [], `pressed ${Math.round(t.down - t.moved)} ms after ${p.is} came where ${p.was} was`);
      break;
    }
    assert.ok(tries < 5, 'pressed in time');
  }
  await on.ctx.close();
});

// What people do most in a conversation: write, while the queue over the box grows or empties and the conversation follows its end.
for (const phone of [true, false]) for (const [what, from, to] of [['a message is queued', {}, { queue: ['Then tag it'] }], ['the queued message goes', { queue: ['Then tag it'] }, {}]] as Array<[string, Change, Change]>)
  for (const slow of [1, 6]) test(`${phone ? 'phone' : 'desktop'}${slow > 1 ? ', a slow one, a long answer coming in' : ''}: ${what} as you write: a press where another answer slid gives none`, { skip, timeout: 90_000 }, async () => {
    const start = async () => {
      const on = await open(phone, true, from);
      await touched(on.page, phone);
      await on.page.getByRole('textbox', { name: 'Message', exact: true }).focus();
      await letMove(on.page);
      await rest(on.page);
      return on;
    };
    // Lines enough to keep a slow page busy as the press comes.
    const says = slow > 1 ? `\`\`\`ts\n${Array.from({ length: 160 }, (_, i) => `export const key${i} = rotate('service-${i}', { keepFor: ${i} });`).join('\n')}\n\`\`\`\n\n| Service | Key |\n|---|---|\n${Array.from({ length: 60 }, (_, i) => `| orbit-${i} | ${i} |`).join('\n')}` : undefined;
    let on = await start();
    const before = await answers(on.page);
    on.go(to);
    await change(on.page, to);
    await on.page.waitForTimeout(500);
    await rest(on.page);
    const points = slid(before, await answers(on.page));
    assert.ok(points.length, 'another answer slides there');
    for (const p of points.slice(0, 2)) for (let tries = 0; ; tries++) {
      await on.ctx.close();
      on = await start();
      const { page, sent, ctx } = on;
      if (slow > 1) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slow });
      on.go(to);
      await change(page, to);
      const there = () => page.evaluate(({ x, y, AT }) => ((0, eval)(AT) as (x: number, y: number) => number)(x, y), { x: p.x, y: p.y, AT });
      // What was last drawn there: asked between two frames, a page tells where things will be, which nobody has seen.
      await page.evaluate(({ x, y, AT }) => {
        const t = window as unknown as { drawn: Array<[at: number, is: number]> };
        const at = (0, eval)(AT) as (x: number, y: number) => number;
        t.drawn = [];
        const look = () => (setTimeout(() => t.drawn.push([performance.now(), at(x, y)])), requestAnimationFrame(look));
        requestAnimationFrame(look);
      }, { x: p.x, y: p.y, AT });
      // One letter at a time: with 25 of them the message box takes a row more, and slides the answers back again.
      for (const end = Date.now() + 8000; (await there()) !== Number(p.is.at(-1)) && Date.now() < end; ) {
        await page.keyboard.press('a');
        await page.keyboard.press('Backspace');
      }
      await page.keyboard.press('a');
      if (says) void change(page, { ...to, says }).catch(() => {});
      if (phone) await page.touchscreen.tap(p.x, p.y);
      else await page.mouse.click(p.x, p.y);
      await page.waitForTimeout(300);
      const t = await page.evaluate(() => ({ ...(window as unknown as Times) }));
      if (process.env.AH_UI_SAYS) console.log(`WRITE ${what}: ${p.was} → ${p.is}, down ${Math.round(t.came - t.moved)} ms after, heard ${Math.round(t.down - t.came)} ms late, ${sent.length} sent`);
      const lay = await page.evaluate(() => { const t = window as unknown as Times & { drawn: Array<[number, number]> }; return t.drawn.filter(([at]) => at <= t.came).at(-1)?.[1]; });
      // The one that slid there is never given, and the one that lay there before only if it still did as the finger came down: then the press was for it, and is made again.
      if (lay === Number(p.was.at(-1))) assert.ok(sent.every((one) => one === p.was), `${sent} given, with ${p.was} under the finger`);
      // Too late on a slow machine: that one counts for nothing. (What moved after the press isn't what's judged.)
      else if (t.came - t.moved < 380) {
        assert.deepEqual(sent, [], `pressed ${Math.round(t.came - t.moved)} ms after ${p.is} came where ${p.was} was`);
        break;
      }
      assert.ok(tries < 8, 'pressed in time');
    }
    await on.ctx.close();
  });

// Two answers that say the same are still two: each session cut off has its own Restore.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: another session's Restore comes where one's was: a press there restores neither`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const [from, to]: Change[] = [{ sessions: { A: 'busy' }, cut: ['Orbit', 'Atlas', 'Studio'] }, { sessions: { A: 'busy' }, cut: ['Atlas', 'Studio'] }];
  const { ctx, page, go } = await open(phone, false, from, { at: '', for: '.interrupted-list .btn' });
  const back: string[] = [];
  page.on('request', (r) => void (r.url().endsWith('/restore') && back.push(decodeURIComponent(r.url().split('/').at(-2)!))));
  await touched(page, phone);
  await letMove(page);
  await page.waitForTimeout(900);
  const b = (await page.locator('.interrupted-list .btn').first().boundingBox())!;
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  const press = () => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  await sees(page, `!!document.elementFromPoint(${x}, ${y})?.closest('li')?.textContent.includes('Orbit')`);
  go(to);
  await change(page, to);
  await page.waitForFunction(() => document.querySelectorAll('.interrupted-list .btn').length === 2);
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('li')?.textContent?.includes('Atlas'), [x, y] as const), true, 'the next one stands there');
  await press();
  await page.waitForTimeout(150);
  await givesNone(page, () => back);
  await page.waitForTimeout(600);
  await press();
  await until(() => back.length === 1, 'the next press');
  assert.deepEqual(back, ['Atlas']);
  await ctx.close();
}));

// What lies over an answer and goes by itself leaves the finger on its way to it the answer below, which never moved.
const COVERS: Array<[string, (page: Page, at: { x: number; y: number }) => Promise<() => Promise<unknown>>]> = [
  ['a toast', async (page, at) => {
    await page.evaluate(({ x, y }) => {
      const e = Object.assign(document.createElement('section'), { className: 'still-over', textContent: 'Copied the link' });
      e.popover = 'manual';
      e.style.cssText = `position: fixed; inset: auto; left: ${x - 50}px; top: ${y - 20}px; width: 120px; height: 40px; margin: 0`;
      document.body.append(e);
      e.showPopover();
    }, at);
    return () => page.evaluate(() => document.querySelector('.still-over')!.remove());
  }],
  ['one of two toasts', async (page, at) => {
    await page.evaluate(({ x, y }) => {
      const e = Object.assign(document.createElement('section'), { className: 'still-over', innerHTML: '<div style="height: 60px">Copied</div><div style="height: 40px" class="second">Sent</div>' });
      e.popover = 'manual';
      e.style.cssText = `position: fixed; inset: auto; left: ${x - 50}px; top: ${y - 80}px; width: 120px; margin: 0; padding: 0; border: 0`;
      document.body.append(e);
      e.showPopover();
    }, at);
    return () => page.evaluate(() => document.querySelector('.still-over .second')!.remove());
  }],
  ['a sheet that slid in', async (page, at) => {
    await page.evaluate(({ x, y }) => {
      const e = Object.assign(document.createElement('section'), { className: 'still-over', textContent: 'Rename' });
      e.popover = 'manual';
      e.style.cssText = `position: fixed; inset: auto; left: ${x - 50}px; top: ${y - 60}px; width: 120px; height: 120px; margin: 0`;
      document.body.append(e);
      e.showPopover();
      e.animate([{ transform: 'translateY(400px)' }, { transform: 'none' }], 300);
    }, at);
    return () => page.evaluate(() => document.querySelector('.still-over')!.remove());
  }],
  ['a dialog', async (page, at) => {
    await page.evaluate(({ x, y }) => {
      const e = Object.assign(document.createElement('dialog'), { className: 'still-over', textContent: 'Rename' });
      e.style.cssText = `position: fixed; inset: auto; left: ${x - 50}px; top: ${y - 60}px; width: 120px; height: 120px; margin: 0; padding: 0`;
      document.body.append(e);
      e.showModal();
    }, at);
    return () => page.evaluate(() => document.querySelector<HTMLDialogElement>('.still-over')!.close());
  }],
];
for (const phone of [true, false]) for (const [what, lay] of COVERS) test(`${phone ? 'phone' : 'desktop'}: ${what} goes as the finger comes down: the answer under it isn't given`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, false, {});
  await touched(page, phone);
  await rest(page);
  const one = (await answers(page)).find((a) => a.says.endsWith(' 1'))!;
  const at = { x: one.x + 60, y: one.y + one.h / 2 };
  const there = () => page.evaluate(({ x, y, AT }) => ((0, eval)(AT) as (x: number, y: number) => number)(x, y), { ...at, AT });
  const press = () => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  const go = await lay(page, at);
  await page.waitForTimeout(900);
  assert.equal(await there(), 0, 'it lies over the answer');
  await sees(page, `!document.elementFromPoint(${at.x}, ${at.y})?.closest('.ask-option')`);
  await go();
  assert.equal(await there(), 1, 'the answer is under the finger now');
  await press();
  await page.waitForTimeout(200);
  await givesNone(page, () => sent);
  await page.waitForTimeout(500);
  await press();
  await until(() => sent.length === 1, 'the next press');
  await ctx.close();
}));

// Two presses in a row on something over an answer: the first puts it away, whatever it is and however it goes, and the second is no answer.
const own = (how: 'at once' | 'fades' | 'slides') => (page: Page, at: { x: number; y: number }) => page.evaluate(({ x, y, how }) => {
  const e = document.createElement('div');
  // A name of nobody's: it's no toast, sheet or menu.
  e.className = 'still-own';
  e.style.cssText = `position: fixed; z-index: 9999; left: ${x - 50}px; top: ${y - 20}px; width: 120px; height: 40px; background: #888`;
  e.onclick = () => (how === 'at once' ? e.remove() : how === 'fades' ? void setTimeout(() => e.remove(), 250) : void (e.style.left = '-400px'));
  document.body.append(e);
}, { ...at, how });
for (const phone of [true, false]) for (const [how, gap, again] of [['at once', 120, true], ['at once', 300, true], ['fades', 330, true], ['slides', 200, true], ['at once', 60, false]] as Array<['at once' | 'fades' | 'slides', number, boolean]>)
  test(`${phone ? 'phone' : 'desktop'}: something over an answer goes ${how} by your press, ${again ? `the next one ${gap} ms later there gives none, nor a third` : 'and another answer you press right after is given'}`, { skip, timeout: 60_000 }, () => inTime(async () => {
    const { ctx, page, sent } = await open(phone, false, {});
    await touched(page, phone);
    await rest(page);
    const [one, , three] = await answers(page);
    const at = { x: one.x + 60, y: one.y + one.h / 2 };
    const then = again ? at : { x: three.x + 60, y: three.y + three.h / 2 };
    const press = (p: typeof at) => (phone ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
    await own(how)(page, at);
    await page.waitForTimeout(700);
    await sees(page, `!!document.elementFromPoint(${at.x}, ${at.y})?.closest('.still-own')`);
    const began = Date.now();
    await press(at);
    const first = await page.evaluate(() => (window as unknown as Times).came);
    await page.waitForTimeout(Math.max(0, gap - (Date.now() - began)));
    await press(then);
    if (!again) return void (await until(() => sent.length === 1, 'the other answer'), assert.deepEqual(sent, [three.says]), await ctx.close());
    if (how === 'at once') await press(at);
    await page.waitForTimeout(150);
    // (One that slid off is still on the page: since when it's gone isn't known, so it counts from that press.)
    await givesNone(page, () => sent, how === 'slides' ? Math.round((await page.evaluate(() => (window as unknown as Times).came)) - first) : undefined);
    await page.waitForTimeout(500);
    await press(at);
    await until(() => sent.length === 1, 'the next press');
    await ctx.close();
  }));

// Another session's card lies over the answers where there's little room, and goes when that one is answered elsewhere.
for (const wait of [0, 150, 300]) test(`phone, the keyboard up: another session's card over an answer goes, a press meant for it ${wait} ms later gives none`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const queue = ['Then tag it', 'And tell support'];
  const [from, asks, to]: Change[] = [{ sessions: { A: 'waiting', C: 'busy' }, queue }, { sessions: { A: 'waiting', C: 'waiting' }, queue }, { sessions: { A: 'waiting', C: 'busy' }, queue }];
  const { ctx, page, sent, go } = await open(true, true, from);
  await touched(page, true);
  await page.setViewportSize({ width: 393, height: 480 });
  await rest(page);
  go(asks);
  await change(page, asks);
  await page.locator('.nudge').waitFor();
  await page.waitForTimeout(900);
  // Where the card lies over an answer.
  const at = await page.evaluate(() => {
    const r = document.querySelector('.nudge')!.getBoundingClientRect();
    for (let y = r.y + 4; y < r.bottom; y += 4) for (let x = r.right - 12; x > r.x; x -= 12) {
      const all = document.elementsFromPoint(x, y);
      if (all[0]?.closest('.nudge') && all.some((e) => e.closest('.ask-option'))) return { x, y };
    }
    return null;
  });
  assert.ok(at, 'the card lies over an answer');
  await sees(page, `!document.elementFromPoint(${at.x}, ${at.y})?.closest('.ask-option')`);
  go(to);
  await change(page, to);
  await page.waitForFunction(({ x, y }) => document.elementFromPoint(x, y)?.closest('.ask-option'), at, { polling: 'raf' });
  await page.waitForTimeout(wait);
  await page.touchscreen.tap(at.x, at.y);
  await page.waitForTimeout(200);
  await givesNone(page, () => sent);
  await page.waitForTimeout(500);
  await page.touchscreen.tap(at.x, at.y);
  await until(() => sent.length === 1, 'the next press');
  await ctx.close();
}));

// The same with what's really there: the list of sessions over the message box.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: a suggestion pressed twice puts it in the message once, and answers nothing`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, true, { sessions: { A: 'waiting', B: 'busy', C: 'idle', D: 'idle', E: 'idle', F: 'idle' } });
  await touched(page, phone);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.click();
  await page.keyboard.type('#');
  await page.locator('.suggest [role="option"]').first().waitFor();
  await page.waitForTimeout(700);
  // A point where a suggestion lies over an answer.
  const at = await page.evaluate(() => {
    for (const o of document.querySelectorAll('.suggest [role="option"]')) {
      const r = o.getBoundingClientRect();
      for (let y = r.y + 4; y < r.bottom; y += 6) for (let x = r.x + 20; x < r.right; x += 40) {
        const all = document.elementsFromPoint(x, y);
        if (o.contains(all[0]) && all.some((e) => e.closest('.ask-option'))) return { x, y };
      }
    }
    return null;
  });
  assert.ok(at, 'a suggestion lies over an answer');
  const press = () => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  await sees(page, `!!document.querySelector('.suggest')`);
  await press();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.suggest').count(), 0, 'the first puts it away');
  const there = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.ask-option'), at);
  await press();
  await page.waitForTimeout(200);
  if (process.env.AH_UI_SAYS) console.log(`SUGGEST ${phone ? 'phone' : 'desktop'}: an answer under the second press: ${there}`);
  await givesNone(page, () => sent);
  await ctx.close();
}));

// Whatever can lie over a request, by every way out it has: a press where it was, once it's out of sight, answers nothing.
// (One that covers nothing but itself has no ground beside it: there you press the answer you see.)
type Way = 'Escape' | 'Back' | 'swiped down' | 'typing on' | { press: string; says?: string[] };
const messagesMenu = async (page: Page, phone: boolean) => {
  // On desktop it opens at its message: the last one stands right over the card.
  const m = (await page.locator(phone ? '.gui-feed .bubble' : '.gui-feed .msg.agent').last().boundingBox())!;
  await (phone ? page.touchscreen.tap(m.x + 40, m.y + 20) : page.mouse.click(m.x + 60, m.y + 20, { button: 'right' }));
};
const suggest = async (page: Page, _: boolean, n: number) => {
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.click();
  await box.fill('');
  // Closed by Escape, the list stays shut for the same words.
  await page.keyboard.type(`${'so '.repeat(n)}#`);
};
const settings = (page: Page) => page.locator('.composer-options-btn').first().click();
const waysOut = async (page: Page) => page.locator('.ask-way-out').first().click();
/** With words in the box already: a line that puts others in its place moves nothing over it. */
const withWords = async (page: Page) => {
  const words = page.getByRole('textbox', { name: 'Message', exact: true }).first();
  if (!(await words.inputValue())) await words.fill('Half a thought');
  await page.locator('.composer-add').first().click();
};
const LIES: Array<[what: string, on: string, phones: boolean[], open: (page: Page, phone: boolean, n: number) => Promise<unknown>, ways: Array<[way: string, how: Way, phones?: boolean]>]> = [
  ['the suggestions', '.suggest', [true, false], suggest, [['one of them', { press: '.suggest [role="option"]' }], ['Escape', 'Escape'], ['typing on', 'typing on']]],
  ['the message box’s menu', '.popover', [true, false], withWords, [['one of its lines', { press: '.popover [role="menuitem"]', says: ['Attach', 'Photos', 'Previous'] }], ['Escape', 'Escape']]],
  ['a message’s menu', '.action-sheet, .sheet-scrim, .ah-menu', [true, false], messagesMenu, [
    ['its Copy', { press: '.ah-item', says: ['Copy'] }], ['the ground beside it', { press: '.sheet-scrim' }, true], ['Escape', 'Escape'], ['Back', 'Back', true], ['a swipe down', 'swiped down', true],
  ]],
  ['the session’s settings', '.composer-options', [true, false], settings, [['Escape', 'Escape']]],
  ['what waits', '.queue-rows', [true, false], (page) => page.locator('.queue-fold').click(), [['Escape', 'Escape'], ['typing on', 'typing on']]],
  // (On desktop it opens under the answers, over none.)
  ['the other ways to answer', '.action-sheet, .sheet-scrim, .ah-menu', [true], waysOut, [['the ground beside it', { press: '.sheet-scrim' }], ['a swipe down', 'swiped down']]],
];
for (const [what, on, phones, opens, ways] of LIES) for (const phone of phones) for (const [way, how, only] of ways) if (only === undefined || only === phone) test(`${phone ? 'phone' : 'desktop'}: ${what} over an answer, closed by ${way}: a press where it was gives none`, { skip, timeout: 90_000 }, async () => {
  const { ctx, page, sent } = await open(phone, true, { sessions: { A: 'waiting', B: 'busy', C: 'idle', D: 'idle', E: 'idle', F: 'idle' }, ...(what === 'what waits' && { queue: ['Then tag it', 'And tell support', 'Then the docs', 'Then the site', 'And the notes'] }) });
  await touched(page, phone);
  if (how === 'Back') {
    await page.evaluate(() => (location.hash = ''));
    await page.locator('.need-open .ask-option').first().waitFor();
    await page.evaluate(() => (location.hash = '#bbe90020'));
    await page.locator('.gui .approval .ask-option').first().waitFor();
    await page.locator('.gui .gui-feed .msg.agent').first().waitFor();
  }
  const press = (at: { x: number; y: number }) => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  const seen: string[] = [];
  // On a phone too it's the words that have the keyboard.
  if (how === 'typing on') await page.locator('.composer textarea').focus();
  let last = { x: 0, y: 0 };
  let n = 0;
  // Counted from when no trace of it is left, a copy that slides off included.
  for (const wait of how === 'Back' ? [150] : [0, 150, 300]) for (let tries = 1; ; tries++) {
    await rest(page);
    await opens(page, phone, n++);
    await page.locator(on).first().waitFor();
    await page.waitForTimeout(600);
    const at = await page.evaluate(({ on, how }) => {
      const over = typeof how === 'object' ? how : { press: on, says: undefined };
      for (const b of document.querySelectorAll<HTMLElement>('.gui .ask-option')) {
        const r = b.getBoundingClientRect();
        // (Its round corners aren't the answer's. Never more than half its height is drawn.)
        const round = Math.min(parseFloat(getComputedStyle(b).borderTopLeftRadius), r.height / 2);
        for (let y = r.y + 4; y < r.bottom; y += 6) for (let x = r.x + 12; x < r.right; x += 24) {
          if (Math.min(x - r.x, r.right - x) < round && Math.min(y - r.y, r.bottom - y) < round) continue;
          const top = document.elementFromPoint(x, y)?.closest<HTMLElement>(over.press);
          if (top && (!over.says || over.says.some((w) => top.innerText.trim().startsWith(w)))) return { x, y };
        }
      }
      return null;
    }, { on, how });
    assert.ok(at, 'it lies over an answer');
    last = at;
    await sees(page, `[...document.querySelectorAll(${JSON.stringify(on)})].some((e) => { const r = e.getBoundingClientRect(); return r.width * r.height > 0; })`);
    if (how === 'Escape') await page.keyboard.press('Escape');
    else if (how === 'Back') await page.goBack();
    else if (how === 'typing on') await page.keyboard.type('zzz');
    else if (how === 'swiped down') {
      const cdp = await ctx.newCDPSession(page);
      const box = (await page.locator('.action-sheet, dialog[open]').first().boundingBox())!;
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + box.width / 2, y }] });
      await touch('touchStart', box.y + 16);
      for (let i = 1; i <= 10; i++) await touch('touchMove', box.y + 16 + i * 30);
      await touch('touchEnd');
    } else await press(at);
    await page.waitForFunction((on) => ![...document.querySelectorAll(on)].some((e) => { const r = e.getBoundingClientRect(); return r.width * r.height > 0; }), on, { polling: 'raf' });
    await page.waitForTimeout(wait);
    seen.push(await page.evaluate(({ x, y }) => (document.elementFromPoint(x, y)?.closest('.ask-option') ? 'answer' : 'other'), at));
    await press(at);
    await page.waitForTimeout(200);
    const ms = await pressedAfter(page);
    if (process.env.AH_UI_SAYS) console.log(`TIME ${phone ? 'phone' : 'desktop'} | ${what} | ${way} | asked ${wait}, came ${ms} ms after it was last seen, ${sent.length} sent`);
    if (ms < SETTLE) {
      assert.deepEqual(sent, [], `pressed ${ms} ms after it was last seen there`);
      await page.waitForTimeout(500);
      break;
    }
    assert.ok(tries < TRIES, `never pressed in time: ${ms} ms after it was last seen there, asked for ${wait}`);
    seen.pop();
    // (Given, its card takes no other for 4 s.)
    await page.waitForTimeout(sent.length ? 4300 : 500);
    sent.length = 0;
  }
  if (process.env.AH_UI_SAYS) console.log(`LIES ${phone ? 'phone' : 'desktop'} | ${what} | ${way} | under the press: ${seen.join(', ')}`);
  if (how !== 'Back') {
    assert.ok(seen.includes('answer'), 'an answer was there to be given');
    await press(last);
    await until(() => sent.length === 1, 'the next press');
  }
  await ctx.close();
});

// The list stands on the box: one fewer in it, and where its first line was there's an answer; the last one gone, it closes, and
// there's one too. (On desktop its ✕ lies beside them.)
const taken = async (queue: string[]) => {
  const { ctx, page, sent } = await open(true, true, { sessions: { A: 'waiting', B: 'busy', C: 'idle', D: 'idle', E: 'idle', F: 'idle' }, queue });
  await touched(page, true);
  await rest(page);
  // (One line on the box is under the answers, until you read further up.)
  if (queue.length === 1) await page.mouse.move(195, 300), await page.mouse.wheel(0, -160);
  await rest(page);
  await page.locator('.queue-fold').tap();
  await page.locator('.queue-rows > li').nth(queue.length - 1).waitFor();
  await page.waitForTimeout(600);
  const at = await page.evaluate(() => {
    const r = document.querySelector('.queue-rows [aria-label=Remove]')!.getBoundingClientRect();
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    return [...document.querySelectorAll('.gui .ask-option')].some((b) => { const a = b.getBoundingClientRect(); return x > a.x && x < a.right && y > a.y + 4 && y < a.bottom - 4; }) ? { x, y } : null;
  });
  assert.ok(at, 'it lies over an answer');
  const there = `!!document.elementFromPoint(${at.x}, ${at.y})?.closest('.queue-rows')`;
  await sees(page, there);
  const press = () => page.touchscreen.tap(at.x, at.y);
  await press();
  await page.waitForFunction((there) => !(0, eval)(there), there, { polling: 'raf' });
  return { ctx, page, sent, press, answer: () => page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.ask-option'), at) };
};
for (const wait of [0, 150, 300]) test(`phone: the last of what waits gone by its ✕, over an answer: a press where it was, ${wait} ms after, gives none, and one later does`, { skip, timeout: 90_000 }, () => inTime(async () => {
  const { ctx, page, sent, press, answer } = await taken(['Then tag it']);
  await page.waitForTimeout(wait);
  assert.ok(await answer(), 'an answer is there now');
  await press();
  await page.waitForTimeout(300);
  await givesNone(page, () => sent);
  await page.waitForTimeout(700);
  await press();
  await until(() => sent.length === 1, 'the next press');
  await ctx.close();
}));
for (const wait of [0, 1000]) test(`phone: one of what waits gone by its ✕, an answer where it was: a press there ${wait} ms after closes the list and gives none, the next one gives it`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, press, answer } = await taken(['Then tag it', 'And tell support', 'Then the docs', 'Then the site', 'And the notes']);
  await page.waitForTimeout(wait);
  assert.ok(await answer(), 'an answer is there now');
  assert.equal(await page.locator('.queue-rows > li').count(), 4, 'the list is still open');
  await press();
  await page.locator('.queue-rows').waitFor({ state: 'detached' });
  await page.waitForTimeout(800);
  assert.deepEqual(sent, [], 'beside what is open a press only closes it');
  await press();
  await until(() => sent.length === 1, 'the next press');
  await ctx.close();
});

// What fades slowly is still seen, though a press goes through it: what's under it isn't what you aim at.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: something over an answer fades for a second: a press meanwhile gives none, nor one right after`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, true, {});
  await touched(page, phone);
  await rest(page);
  const at = await page.evaluate(() => { const r = document.querySelector('.gui .ask-option')!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.evaluate(({ x, y }) => {
    const e = Object.assign(document.createElement('div'), { className: 'still-over', role: 'menu' });
    e.style.cssText = `position: fixed; z-index: 9999; left: ${x - 60}px; top: ${y - 60}px; width: 120px; height: 120px; background: gray`;
    document.body.append(e);
  }, at);
  await page.waitForTimeout(700);
  await sees(page, `!!document.querySelector('.still-over')`);
  await page.evaluate(() => {
    const e = document.querySelector<HTMLElement>('.still-over')!;
    e.inert = true;
    e.style.pointerEvents = 'none';
    void e.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 1000, fill: 'forwards' }).finished.then(() => e.remove());
  });
  const press = () => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.ask-option') && !!document.querySelector('.still-over'), at), true, 'the press goes through it to the answer');
  await press();
  await givesNone(page, () => sent);
  await page.waitForFunction(() => !document.querySelector('.still-over'), null, { polling: 'raf' });
  await page.waitForTimeout(200);
  await press();
  await page.waitForTimeout(200);
  await givesNone(page, () => sent);
  await page.waitForTimeout(500);
  await press();
  await until(() => sent.length === 1, 'the next press');
  await ctx.close();
}));

// A press that isn't taken says so in its card: for a while, or until the next press.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: a refused press says so, moves nothing, and goes by itself or with the next press`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, true, {});
  await touched(page, phone);
  const said = () => line(page).then((l) => l.says.length + l.heard.length);
  // Something lay over the first answer, and has just gone.
  const refused = async () => {
    await rest(page);
    const at = await page.evaluate(() => {
      const r = document.querySelector('.gui .ask-option')!.getBoundingClientRect();
      const e = Object.assign(document.createElement('div'), { className: 'still-over', role: 'menu' });
      e.style.cssText = `position: fixed; z-index: 9999; left: ${r.x}px; top: ${r.y}px; width: 160px; height: ${r.height}px; background: gray`;
      document.body.append(e);
      return { x: r.x + 80, y: r.y + r.height / 2 };
    });
    await page.waitForTimeout(700);
    await sees(page, `!!document.querySelector('.still-over')`);
    await page.evaluate(() => document.querySelector('.still-over')!.remove());
    await page.waitForTimeout(50);
    const press = () => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
    await press();
    await early(page);
    await page.locator('[data-not-sent]').first().waitFor({ state: 'attached' });
    return press;
  };
  assert.equal(await said(), 0);
  const was = await stands(page);
  await refused();
  await page.waitForTimeout(3000);
  assert.deepEqual((await line(page)).heard, [NOT_SENT], 'three seconds on it is still there');
  assert.equal(await stands(page), was);
  await until(async () => (await said()) === 0, 'it goes by itself');
  assert.equal(await stands(page), was);
  const press = await refused();
  // Another session's request is nothing to it.
  await change(page, { sessions: { A: 'waiting', B: 'waiting' } });
  await page.waitForTimeout(600);
  assert.equal(await said(), 2, 'still said');
  assert.deepEqual(sent, []);
  await rest(page);
  await press();
  await until(() => sent.length === 1, 'the next press is taken');
  assert.equal(await said(), 0, 'and takes it away');
  await ctx.close();
}));

// On the cards that have no small line of their own for it, it's still the only thing to read where it stands.
const BARE: Array<[string, Change, string]> = [
  ['a command nobody described', { ask: { kind: 'command', text: 'Bash command\n\n  ./keys/rotate.sh\n\nDo you want to proceed?', options: ANSWERS } }, '.card-kind'],
  ['a question in parts', { part: 0 }, '.ask-progress'],
];
for (const phone of [true, false]) for (const [what, change, where] of BARE) test(`${phone ? 'phone' : 'desktop'}, ${what}: the words a refused press leaves stand over no others`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, false, change, { at: '', for: '.need-open .ask-row, .need-open .ask-option' });
  await touched(page, phone);
  await rest(page);
  const at = await page.evaluate(() => {
    const r = document.querySelector('.need-open :is(.ask-row, .ask-option)')!.getBoundingClientRect();
    const e = Object.assign(document.createElement('div'), { className: 'still-over', role: 'menu' });
    e.style.cssText = `position: fixed; z-index: 9999; left: ${r.x}px; top: ${r.y}px; width: ${r.width}px; height: ${r.height}px; background: gray`;
    document.body.append(e);
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.waitForTimeout(700);
  await sees(page, `!!document.querySelector('.still-over')`);
  await page.evaluate(() => document.querySelector('.still-over')!.remove());
  await page.waitForTimeout(50);
  await (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  await early(page);
  await page.locator(`${where}[data-not-sent="over"]`).waitFor();
  assert.deepEqual((await line(page)).over, []);
  assert.deepEqual(sent, []);
  await ctx.close();
}));

// What it stands over can still be pressed: here the session's name, there's no other line over that question.
for (const phone of [true, false]) test(`${phone ? 'phone' : 'desktop'}: under the words a refused press leaves, the session's name still opens it`, { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(phone, false, { ask: { kind: 'approval', text: 'May I go on?' } }, { at: '', for: '.need-open button' });
  await touched(page, phone);
  await rest(page);
  const at = await page.evaluate(() => {
    const r = [...document.querySelectorAll<HTMLElement>('.need-open button')].find((e) => e.textContent!.includes('Approve'))!.getBoundingClientRect();
    const e = Object.assign(document.createElement('div'), { className: 'still-over', role: 'menu' });
    e.style.cssText = `position: fixed; z-index: 9999; left: ${r.x}px; top: ${r.y}px; width: ${r.width}px; height: ${r.height}px; background: gray`;
    document.body.append(e);
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.waitForTimeout(700);
  await sees(page, `!!document.querySelector('.still-over')`);
  await page.evaluate(() => document.querySelector('.still-over')!.remove());
  await page.waitForTimeout(50);
  const press = (x: number, y: number) => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  await press(at.x, at.y);
  await early(page);
  await page.locator('.card-head[data-not-sent="over"]').waitFor();
  assert.deepEqual((await line(page)).over, []);
  const name = (await page.locator('.need-open .card-title').first().boundingBox())!;
  await press(name.x + 6, name.y + name.height / 2);
  await page.waitForFunction(() => location.hash.includes('bbe90020'));
  assert.deepEqual(sent, []);
  await ctx.close();
}));

test('phone: a finger that scrolls from an answer that only just moved is told nothing', { skip, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent, go } = await open(true, true, { queue: ['Then run the tests'] });
  await touched(page, true);
  await letMove(page);
  await rest(page);
  await page.evaluate(() => {
    const w = window as unknown as { told: number; missed: number; went: number };
    Object.assign(w, { told: 0, missed: 0, went: 0 });
    new MutationObserver((all) => all.forEach((m) => (m.attributeName === 'data-missed' ? w.missed++ : w.told++))).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-missed', 'data-not-sent'] });
    addEventListener('scroll', (e) => (w.went = (e.target as Element).scrollTop), true);
  });
  const card = () => page.evaluate(() => document.querySelectorAll('.gui .ask-option')[1]!.getBoundingClientRect().y);
  const was = await card();
  await sees(page, `document.querySelectorAll('.gui .ask-option')[1]?.getBoundingClientRect().y === ${was}`);
  go({});
  await change(page, {});
  for (let i = 0; i < 200 && (await card()) === was; i++) await page.waitForTimeout(5);
  const at = await page.evaluate(() => { const r = document.querySelectorAll('.gui .ask-option')[1]!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  const cdp = await ctx.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: at.x, y }] });
  await touch('touchStart', at.y);
  const from = await page.evaluate(() => (window as unknown as { went: number }).went);
  for (let i = 1; i <= 8; i++) await touch('touchMove', at.y + i * 15);
  await touch('touchEnd');
  await page.waitForTimeout(500);
  const saw = await page.evaluate(() => { const w = window as unknown as { told: number; missed: number; went: number }; return { told: w.told, missed: w.missed, went: w.went }; });
  if (!saw.missed) await early(page);
  assert.ok(saw.missed > 0, 'the guard held that finger');
  assert.ok(Math.abs(saw.went - from) > 40, `the conversation scrolled (${from} to ${saw.went})`);
  assert.equal(saw.told, 0);
  assert.deepEqual(sent, []);
  await ctx.close();
}));

// A press that gives no answer changes nothing: the keyboard stays where it was, and the next space or Enter is the
// message's, however much later. (Safari gives a pressed button no focus, but takes it from the message.)
for (const [name, engine, path] of ENGINES) for (const phone of name === 'Firefox' ? [false] : [true, false]) test(`${phone ? 'phone' : 'desktop'}, ${name}: typing on after a press that gave nothing goes on in the message, and answers nothing`, { skip: skip || (engine && !existsSync(path || engine.executablePath()) ? `no ${name}` : false), timeout: 60_000 }, () => inTime(async () => {
  const by = engine ? withoutWorker(await engine.launch(path ? { executablePath: path } : {})) : browser;
  const { ctx, page, sent } = await open(phone, true, {}, undefined, by);
  await touched(page, phone);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.click();
  await page.keyboard.type('Then');
  await rest(page);
  const at = await page.evaluate(() => { const r = document.querySelector('.gui .ask-option')!.getBoundingClientRect(); return { x: r.x + 80, y: r.y + r.height / 2, w: r.width, h: r.height, x0: r.x, y0: r.y }; });
  const press = () => (phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  let says = 'Then';
  const goesOn = async (word: string, wait: number, after: string) => {
    await page.waitForTimeout(wait);
    await page.keyboard.type(word, { delay: 20 });
    says += word;
    await page.waitForTimeout(100);
    assert.deepEqual(sent, [], `${after}, ${wait} ms later`);
    assert.equal(await box.inputValue(), says, `${after}, ${wait} ms later`);
  };
  for (const wait of [0, 300, 1000, 3000]) {
    // Something lay over it, and has just gone.
    await page.evaluate(({ x0, y0, w, h }) => {
      const e = Object.assign(document.createElement('div'), { className: 'still-over' });
      e.setAttribute('role', 'menu');
      e.style.cssText = `position: fixed; z-index: 9999; left: ${x0}px; top: ${y0}px; width: ${w}px; height: ${h}px; background: gray`;
      document.body.append(e);
    }, at);
    await page.waitForTimeout(600);
    await sees(page, `!!document.querySelector('.still-over')`);
    await page.evaluate(() => document.querySelector('.still-over')!.remove());
    await page.waitForTimeout(50);
    await press();
    await givesNone(page, () => sent).catch(async (e) => { if (engine) await by.close(); throw e; });
    await goesOn(' so', wait, 'refused');
  }
  await rest(page);
  if (!phone) {
    // Taken as it came down, but lifted beside it.
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x, at.y0 - 60, { steps: 4 });
    await page.mouse.up();
    await goesOn(' on', 300, 'slid off');
  }
  // Enter as well: the message goes its own way, or gets another line, and no answer is given.
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  assert.deepEqual(sent, [], 'Enter');
  // Who comes to an answer by the keyboard gives it by the keyboard.
  await page.locator('.gui .ask-option').first().focus();
  await page.waitForTimeout(700);
  await page.keyboard.press('Space');
  await until(() => sent.length === 1, 'the key on it');
  await ctx.close();
  if (engine) await by.close();
}));

// With the keyboard on an answer, a press that isn't taken still takes the ring away: the keyboard goes with it.
for (const [name, engine, path] of ENGINES) for (const phone of name === 'Firefox' ? [false] : [true, false]) for (const where of ['a session', 'the Inbox']) test(`${phone ? 'phone' : 'desktop'}, ${name}, ${where}: with the keyboard on an answer, a press that wasn't taken leaves no key to give it`, { skip: skip || (engine && !existsSync(path || engine.executablePath()) ? `no ${name}` : false), timeout: 60_000 }, (t) => inTime(async () => {
  const by = engine ? withoutWorker(await engine.launch(path ? { executablePath: path } : {})) : browser;
  if (engine) t.after(() => by.close());
  const { ctx, page, sent } = await open(phone, where === 'a session', {}, undefined, by);
  await touched(page, phone);
  await page.waitForTimeout(1200);
  const answer = page.locator(where === 'a session' ? '.gui .ask-option' : '.need-open .ask-option');
  for (const wait of [0, 700]) {
    await answer.first().focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await answer.nth(1).evaluate((e) => e === document.activeElement && getComputedStyle(e).outlineStyle), 'solid', 'on the second, with its ring');
    await rest(page);
    const at = (await answer.first().boundingBox())!;
    await page.evaluate(({ x, y, width, height }) => {
      const e = Object.assign(document.createElement('div'), { className: 'still-over' });
      e.setAttribute('role', 'menu');
      e.style.cssText = `position: fixed; z-index: 9999; left: ${x}px; top: ${y}px; width: ${width}px; height: ${height}px; background: gray`;
      document.body.append(e);
    }, at);
    await page.waitForTimeout(600);
    await sees(page, `!!document.querySelector('.still-over')`);
    await page.evaluate(() => document.querySelector('.still-over')!.remove());
    await page.waitForTimeout(50);
    await (phone ? page.touchscreen.tap(at.x + 80, at.y + at.height / 2) : page.mouse.click(at.x + 80, at.y + at.height / 2));
    await givesNone(page, () => sent);
    await page.waitForTimeout(wait);
    assert.equal(await page.evaluate(() => document.activeElement!.closest('.ask-option')?.textContent ?? null), null, 'the keyboard is on no answer');
    await page.keyboard.type(' 2 so', { delay: 15 });
    await page.waitForTimeout(700);
    await page.keyboard.type('2 ', { delay: 15 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.deepEqual(sent, [], `${wait} ms later`);
  }
  await answer.first().focus();
  await page.waitForTimeout(700);
  await page.keyboard.press('Space');
  await until(() => sent.length === 1, 'the key on it');
  await ctx.close();
}));

// Putting things away asks for no care: one after another, as fast as you press, each time where the first one's × was.
for (const phone of [true, false]) for (const gap of [150, 250]) test(`${phone ? 'phone' : 'desktop'}: five notices dismissed one after another, ${gap} ms apart, all go`, { skip, timeout: 60_000 }, async () => {
  const five = ['The build is green', 'The notes are drafted', 'Two packages were updated', 'The tests take 40 s less', 'The site is published'];
  const { ctx, page, go } = await open(phone, false, { sessions: { A: 'busy' }, notices: five }, { at: '', for: '.notice .icon-btn' });
  let left = five;
  await page.route('**/api/notices/dismiss', async (route) => {
    const { ids } = route.request().postDataJSON() as { ids: string[] };
    left = left.filter((n) => !ids.includes(n));
    const to: Change = { sessions: { A: 'busy' }, notices: left };
    go(to);
    await route.fulfill({ json: { dismissed: ids.length } });
    await change(page, to);
  });
  await touched(page, phone);
  await page.waitForTimeout(900);
  const b = (await page.locator('.notice .icon-btn').first().boundingBox())!;
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  const began = Date.now();
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(Math.max(0, i * gap - (Date.now() - began)));
    if (phone) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  }
  await page.waitForTimeout(400);
  if (process.env.AH_UI_SAYS) console.log(`TIDY ${phone ? 'phone' : 'desktop'} ${gap} ms: ${5 - left.length} of 5 in ${Date.now() - began - 400} ms`);
  assert.deepEqual(left, []);
  await ctx.close();
});

test('the trust checkbox, moved a little, is still pressed by its words', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open(false, false, { sessions: { A: 'busy' } }, { at: '#new', for: '.ns-trust input' });
  await touched(page, false);
  await page.waitForTimeout(800);
  const row = page.locator('.ns-trust');
  const box = row.locator('input');
  const was = await box.isChecked();
  const b = (await row.boundingBox())!;
  await row.evaluate((e) => {
    const over = e.previousElementSibling as HTMLElement;
    over.style.paddingBottom = `${parseFloat(getComputedStyle(over).paddingBottom) + 6}px`;
  });
  await page.waitForTimeout(60);
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2 + 2];
  assert.equal(Math.round((await row.boundingBox())!.y - b.y), 6, 'it moved a little');
  assert.ok(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.ns-trust') && !document.elementFromPoint(x, y)!.matches('input'), [x, y] as const), 'its words are under the pointer');
  await page.mouse.click(x, y);
  await page.waitForTimeout(100);
  assert.equal(await box.isChecked(), !was);
  await ctx.close();
});

for (const phone of [true, false]) for (const [what, from, to, line, want] of [
  ['a card that glided up', { sessions: TWO }, { sessions: { ...TWO, A: 'busy' } }, 'C', 'bbe90022 1'],
  ['a card that glided in', { sessions: { A: 'idle', B: 'busy' } }, { sessions: { A: 'waiting', B: 'busy' } }, undefined, 'bbe90020 1'],
] as Array<[string, Change, Change, string | undefined, string]>) test(`${phone ? 'phone' : 'desktop'}: ${what} takes the first press once it has stood there`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent, go } = await open(phone, false, from, line ? undefined : { at: '', for: '.rows .row' });
  if (line) await opened(page, line);
  await touched(page, phone);
  await page.waitForTimeout(800);
  go(to);
  await change(page, to);
  const yes = page.locator(`[data-need*="${want.split(' ')[0]}"] .ask-option`).first();
  // On a phone one that comes in by itself takes no finger for its first 0.75 s.
  await stood(yes, phone && !line ? 800 : 450);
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
  ['sessions that were interrupted', { sessions: { A: 'busy' }, interrupted: true }, '', '.need-open .card-interrupted .btn'],
  ['a decision in Jobs', { sessions: { A: 'busy' }, decision: 'Deploy?' }, '#jobs', '.jobs-page .card-decision .ask-option'],
  ['every notice at once', { sessions: { A: 'busy' }, notices: ['The build is green', 'The notes are drafted'] }, '', '.notices-clear'],
  ['the bar under the terminal', {}, '#bbe90020', '.ask-banner .ask-option', 'terminal'],
  ['the trust checkbox', { sessions: { A: 'busy' } }, '#new', '.ns-trust input'],
];
for (const phone of [true, false]) for (const [what, state, at, on, view, then] of PLACES) test(`${phone ? 'phone' : 'desktop'}, ${what}: only a press meant for it`, { skip, timeout: 60_000 }, () => inTime(async () => {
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
    const card = el.closest<HTMLElement>('.card, .ask-panel, .ask-banner, .ns-trust, section[aria-label="Notices"]')!;
    // As if by your own hand, or it would be taken back (web/stay.ts).
    dispatchEvent(new WheelEvent('wheel'));
    const over = document.createElement('div');
    over.style.cssText = `flex:none;height:${el.offsetHeight + 24}px`;
    // The bar under the terminal stands on the foot of the page: what comes under it lifts it.
    const lies = el.getBoundingClientRect().y;
    // (It's last seen at its old place right here.)
    (window as unknown as Times).last = performance.now();
    card.before(over);
    if (Math.abs(el.getBoundingClientRect().y - lies) < 2) card.after(over);
    const was = el.getBoundingClientRect();
    return { x: was.x + was.width / 2, y: was.y + was.height / 2 };
  }, on);
  const hits = () => page.evaluate(() => (window as unknown as { hits: number }).hits);
  const press = () => (phone ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
  // (A finger has the box's whole row: its label lies over it.)
  assert.ok(await page.evaluate(({ p, on }) => { const there = document.elementFromPoint(p.x, p.y); return !!there && (!!there.closest(on) || !!there.closest('label')?.querySelector(on)); }, { p, on }), 'it is there to press');
  const stood = await stands(page);
  await press();
  const given = await hits();
  await givesNone(page, () => Array(given).fill('hit'));
  // It says so, over no answer, and nothing moves for it.
  await page.waitForTimeout(150);
  const told = await line(page);
  const words = at === '#new' ? NOT_CHANGED : NOT_SENT;
  assert.deepEqual({ ...told, says: told.says.length }, { says: 1, over: [], heard: [words] });
  assert.ok(told.says[0]!.includes(words), told.says[0]);
  assert.equal(await stands(page), stood);
  await page.waitForTimeout(550);
  await press();
  assert.equal(await hits(), 1, 'it has stood there');
  await ctx.close();
}));

// You answer, and what the same session asks next stands on the very spot: whichever comes first, the reply to your answer
// or the word of the next request, and whether the card goes in between or not, a press meant for the first gives nothing for a second.
const BAR = { at: '#bbe90020', for: '.ask-banner .ask-option', view: 'terminal' };
const ASKED: Array<[where: string, open: Parameters<typeof open>[3], first: Change]> = [
  ['the Inbox', undefined, {}],
  ['the conversation', { at: '#bbe90020', for: '.gui .approval .ask-option' }, {}],
  ['a conversation with a queue', { at: '#bbe90020', for: '.gui .approval .ask-option' }, { queue: ['Then tag it', 'And tell support'] }],
  ['under the terminal', BAR, {}],
];
for (const phone of [true, false]) for (const [where, other, first] of ASKED) for (const [order, told, reply, gap] of [
  ['the reply first', 90, 0, false], ['the next request first', 60, 1700, false], ['its card gone in between', 60, 0, true],
] as Array<[string, number, number, boolean]>) for (const by of phone ? ['finger'] : ['mouse', 'digit'])
  test(`${phone ? 'phone' : 'desktop'}, ${where}, ${by}, ${order}: pressed again on the spot, what the session asks next gets no answer for a second, then it does`, { skip, timeout: 60_000 }, () => inTime(async () => {
    const { ctx, page, errors, go } = await open(phone, false, first, other);
    await touched(page, phone);
    await rest(page);
    const given: string[] = [];
    await page.route(/\/choose$/, async (route) => {
      given.push(route.request().postDataJSON().prompt);
      await new Promise((r) => setTimeout(r, given.length > 1 ? 0 : reply));
      await route.fulfill({ json: {} }).catch(() => {});
    });
    const next: Change = { ...first, asks: ' next', command: './keys/drop.sh' };
    // In the page, by its own clock: when each request was drawn, and when each press came down.
    await page.evaluate(({ told, gap, busy, next }) => {
      const t = Object.assign(window as unknown as Times & { push: (type: string, data: unknown) => void }, { stands: 0, presses: [] as number[] });
      const press = (e: Event) => {
        t.presses.push(e.timeStamp);
        if (t.presses.length > 1) return;
        if (gap) setTimeout(() => t.push('state', busy), told);
        setTimeout(() => t.push('state', next), told + (gap ? 120 : 0));
      };
      addEventListener('pointerdown', press, true);
      addEventListener('keydown', press, true);
      const look = () => {
        const on = document.querySelector('.need-open, .approval, .ask-banner');
        if (!on?.textContent?.includes('drop.sh')) return void requestAnimationFrame(look);
        requestAnimationFrame(() => (t.stands = performance.now()));
      };
      look();
    }, { told, gap, busy: stateOf({ ...first, sessions: { ...ONE, A: 'busy' } }), next: stateOf(next) });
    go(next);
    const one = (await answers(page))[0]!;
    const at = { x: one.x + Math.min(60, one.w / 2), y: one.y + one.h / 2 };
    const press = () => (by === 'finger' ? page.touchscreen.tap(at.x, at.y) : by === 'mouse' ? page.mouse.click(at.x, at.y) : page.keyboard.press('1'));
    if (by === 'digit') await page.locator(where === 'the Inbox' ? '.need-open .card-title' : '.ask-panel').first().focus();
    await page.waitForTimeout(700);
    const t = () => page.evaluate(() => { const { stands, presses } = window as unknown as { stands: number; presses: number[] }; return { stands, presses }; });
    const began = Date.now();
    await press();
    // (A digit sooner than 0.6 s after the last goes on with that one, whatever stands there.)
    for (const ms of by === 'digit' ? [800] : [520, 700, 950]) {
      await page.waitForTimeout(Math.max(0, began + ms - Date.now()));
      await press();
    }
    const seen = await t();
    const stood = seen.presses.slice(1).map((p) => Math.round(p - seen.stands));
    if (!seen.stands || stood.some((ms) => ms > 990)) {
      await ctx.close();
      throw new Late(stood.join(' '));
    }
    await page.waitForTimeout(100);
    assert.deepEqual(given, ['ask-A'], `pressed again as it had stood for ${stood.join(', ')} ms`);
    await page.waitForFunction((until) => performance.now() > until, seen.stands + 1100);
    await page.waitForTimeout(by === 'digit' ? 700 : 450);
    const now = (await answers(page))[0]!;
    if (by === 'digit') await page.locator(where === 'the Inbox' ? '.need-open .card-title' : '.ask-panel').first().focus();
    await page.waitForTimeout(50);
    const before = given.length;
    if (by === 'finger') await page.touchscreen.tap(now.x + 60, now.y + now.h / 2);
    else if (by === 'mouse') await page.mouse.click(now.x + 60, now.y + now.h / 2);
    else await page.keyboard.press('1');
    await until(() => given.length === before + 1, 'then it takes one');
    assert.equal(given.at(-1), 'ask-A next');
    assert.deepEqual(errors, []);
    await ctx.close();
  }));

// The same by the keyboard, which is on no answer then: after a pause it opens the quiet row it's on again, and answers nothing that has come into view since.
for (const key of ['Enter', 'Space']) for (const who of ['another session', 'the same session']) for (const ms of [10, 300, 590])
  test(`desktop, the Inbox: ${key} answers, ${who} asks ${ms} ms later, and ${key} again after a pause gives that no answer for a second`, { skip, timeout: 60_000 }, () => inTime(async () => {
    const { ctx, page, errors, go } = await open(false, false, {});
    await touched(page, false);
    await rest(page);
    const given: string[] = [];
    await page.route(/\/choose$/, async (route) => {
      given.push(route.request().postDataJSON().prompt);
      await route.fulfill({ json: {} }).catch(() => {});
    });
    const same = who === 'the same session';
    const next: Change = same ? { asks: ' next' } : { sessions: { ...ONE, A: 'busy', D: 'waiting' } };
    const asked = same ? 'ask-A next' : 'ask-D';
    // In the page, by its own clock: each press, where the keyboard was then, and since when the new request was in view.
    await page.evaluate(({ ms, next, asked }) => {
      const t = Object.assign(window as unknown as { push: (type: string, data: unknown) => void }, { view: 0, keys: [] as Array<{ at: number; row: boolean }> });
      addEventListener('keydown', (e) => {
        t.keys.push({ at: e.timeStamp, row: !!document.activeElement?.matches('a.row') });
        if (t.keys.length === 1) setTimeout(() => t.push('state', next), ms);
      }, true);
      const look = () => {
        if (!document.querySelector(`.need-open[data-asks^="${asked}"]`)) return void requestAnimationFrame(look);
        t.view = performance.now();
      };
      look();
    }, { ms, next: stateOf(next), asked });
    const seen = () => page.evaluate(() => { const { view, keys } = window as unknown as { view: number; keys: Array<{ at: number; row: boolean }> }; return { view, keys }; });
    await page.locator('.need-open .ask-option').first().focus();
    await page.waitForTimeout(700);
    go(next);
    const began = Date.now();
    await page.keyboard.press(key);
    await page.waitForTimeout(Math.max(0, began + 612 - Date.now()));
    await page.keyboard.press(key);
    await page.waitForTimeout(200);
    const { view, keys } = await seen();
    const [first, second] = keys as [typeof keys[0], typeof keys[0]];
    const pause = second.at - first.at;
    // Too soon it goes on with the first; too late the new request may be answered.
    if (pause <= 600 || pause > 990) {
      await ctx.close();
      throw new Late(String(Math.round(pause)));
    }
    const told = `${key} again after ${Math.round(pause)} ms, the request in view for ${view ? Math.round(second.at - view) : 'no'} ms`;
    if (process.env.AH_UI_SAYS) console.log(`TIME ${told}, on a row: ${second.row}, ${given.join()}`);
    assert.deepEqual(given, ['ask-A'], told);
    if (!same) assert.ok(second.row, 'the keyboard is on the row of the session you answered');
    // Space presses no link.
    assert.equal(new URL(page.url()).hash, second.row && key === 'Enter' ? '#bbe90020' : '', told);
    if (!new URL(page.url()).hash) {
      const answer = page.locator(`.need-open[data-asks^="${asked}"]:not([inert]) .ask-option`).first();
      await answer.waitFor();
      await answer.focus();
      await page.waitForTimeout(700);
      await page.keyboard.press(key);
      await until(() => given.length === 2, 'then it takes one');
      assert.equal(given[1], asked);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }));
