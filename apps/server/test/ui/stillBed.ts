// What both halves of the standing-still suite open and press with (answers-stand-still.test.ts, answers-stand-still-over.test.ts): the page on states of its own, a finger at a point of it.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

export const root = fileURLToPath(new URL('../..', import.meta.url));
export const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
export const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
export const skip = executablePath ? false : 'no Chromium';

export let browser: Browser;
export let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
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

export type Times = { moved: number; down: number; /** When the finger came down, by its own clock. */ came: number; buzzes: number; /** When what lay there was last seen (`sees`). */ last: number; looks: unknown };
export type Status = 'waiting' | 'busy' | 'idle';
export type Change = {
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
export const now = Math.floor(Date.now() / 1000);
export const ANSWERS = [{ key: '1', label: 'Yes' }, { key: '2', label: "Yes, and don't ask again for ./keys commands" }, { key: '3', label: 'No, and tell Claude what to do differently (esc)' }];
export const TWO: Record<string, Status> = { A: 'waiting', B: 'busy', C: 'waiting', D: 'idle' };
export const ONE: Record<string, Status> = { ...TWO, C: 'idle' };

export function stateOf(c: Change) {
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
export const said = (seq: number, role: string, text: string) => ({ seq, id: String(seq), role, step: 'message', at: now - 700 + seq, parts: [{ type: 'text', text }] });
export const FEED = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: Array.from({ length: 16 }, (_, i) => said(i + 1, i % 2 ? 'assistant' : 'user', 'Enough words here to take a line or two, on a phone at least. '.repeat(2))) };

/** `at`: another page than the Inbox or a session, drawn once `for` shows. */
export async function open(phone: boolean, inSession: boolean, first: Change, other?: { at: string; for: string; view?: string }, by = browser) {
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
export const LONGER = './keys/rotate.sh --all --environment production --notify everyone --keep-old-pair-for 24h\n  && ./keys/check.sh';

/** How long the guard refuses an answer that has only just come under the finger (SETTLE_MS in web/askGuard.ts). */
export const SETTLE = 400;
/** From now on the page remembers when it last saw `there` (an expression): at every change and in every frame. */
export const sees = (page: Page, there: string) => page.evaluate((there) => {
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
export const pressedAfter = (page: Page) => page.evaluate(() => { const t = window as unknown as Times; return Math.round(t.came - t.last); });
export const TRIES = 6;
/** Its card is open: one of the first two, or by a press on its line. */
export const opened = async (page: Page, name: string) => {
  const line = page.locator('.need-line', { hasText: name });
  if (await line.count()) await line.click();
  await page.locator('.need-open', { hasText: name }).first().waitFor();
};
/** What a body throws to be done again: its press came too late to say anything. */
export class Late extends Error {}
/** `once` on a page of its own, again as long as it says it came too late. Red if none ever came in time. */
export const inTime = async (once: () => Promise<void>) => {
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
export const givesNone = async (page: Page, given: () => unknown[], ms?: number) => {
  ms ??= await pressedAfter(page);
  if (process.env.AH_UI_SAYS) console.log(`TIME ${ms} ms, ${given().length} given`);
  if (ms >= SETTLE) {
    await page.context().close();
    throw new Late(String(ms));
  }
  assert.deepEqual(given(), [], `pressed ${ms} ms after`);
};

/** Nothing on its way any more, and what's there has been there a while. */
export const rest = async (page: Page) => {
  await page.waitForFunction(() => performance.now() - Math.max((window as unknown as Times).moved, (window as unknown as Times).down) > 700, null, { polling: 100 });
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity));
};
/** A press on nothing, by what this device has: a finger makes some rows taller (`data-touch`). A tap in the corner would be Back's: a browser gives a finger what's next to it. */
export const touched = async (page: Page, phone: boolean) => {
  const at = page.url();
  // Until it knows a finger: a busy page may not be listening yet.
  if (phone) await page.waitForFunction(() => (['pointerdown', 'pointerup'].forEach((k) => document.body.dispatchEvent(new PointerEvent(k, { bubbles: true, pointerType: 'touch' }))), document.documentElement.hasAttribute('data-touch')), null, { polling: 100 });
  else await page.mouse.click(2, 2);
  assert.equal(page.url(), at, 'still on the page under test');
};
export const change = (page: Page, to: Change) => page.evaluate(({ state, entry }) => {
  const push = (window as unknown as { push: (type: string, data: unknown) => void }).push;
  push('state', state);
  if (entry) push('append', { type: 'append', entries: [entry], head: entry.seq });
}, { state: stateOf(to), entry: to.says ? said(99, 'assistant', to.says) : null });
/** What a press that wasn't taken says, where, and to whom it's read. */
export const NOT_SENT = 'Not sent: the page had just changed there.';
export const line = (page: Page) => page.evaluate(() => ({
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
export type Answer = { says: string; x: number; y: number; w: number; h: number };
/** Every answer on screen, by its session's place and its key, as `sent` has them. */
export const answers = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.ask-option')].map((b) => {
  const r = b.getBoundingClientRect();
  return { says: `${b.closest('[data-need]')?.getAttribute('data-need')?.split(/\W/).at(-1) ?? 'bbe90020'} ${/don't ask/.test(b.innerText) ? 2 : /No,/.test(b.innerText) ? 3 : 1}`, x: r.x, y: r.y, w: r.width, h: r.height, seen: r.y >= 0 && r.bottom < innerHeight - 90 };
}).filter((a) => a.seen)) as Promise<Answer[]>;
export const under = (list: Answer[], x: number, y: number) => list.find((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h)?.says;
/** The points of `from`'s answers where another one stands in `to`: one for each such pair. */
export const slid = (from: Answer[], to: Answer[]) => {
  const out = new Map<string, { x: number; y: number; was: string; is: string }>();
  for (const a of from) for (const k of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const [x, y] = [a.x + 60, a.y + a.h * k];
    const is = under(to, x, y);
    if (is && is !== a.says) out.set(`${a.says} ${is}`, { x, y, was: a.says, is });
  }
  return [...out.values()];
};

export const until = async (is: () => boolean, why: string) => {
  for (const end = Date.now() + 5000; !is(); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, why);
};
/** Something of `height` over the whole list, whatever it is. */
export const push = (page: Page, height: number) => page.evaluate(async (height) => {
  const at = document.querySelector('.inbox-lists')!;
  const over = document.querySelector<HTMLElement>('.over') ?? Object.assign(document.createElement('div'), { className: 'over' });
  // As if by your own hand, or it would be taken back (web/stay.ts).
  dispatchEvent(new WheelEvent('wheel'));
  over.style.height = `${height}px`;
  if (!over.isConnected) at.before(over);
  await new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f)));
}, height);

/** How far any answer has come from where it stood, in any frame from now on. */
export const watchFar = (page: Page) => page.evaluate(() => {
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
export const far = (page: Page) => page.evaluate(() => (window as unknown as { far: number }).far);
export const roomSays = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.need-gone')].filter((e) => e.checkVisibility()).map((e) => e.innerText.replace(/\s+/g, ' ').trim()));

/** The requests as they stand: open or a line, where its title is, and where its answers begin. */
export const needs = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.need-open, .need-line')].map((e) => {
  const title = e.querySelector<HTMLElement>('.card-title, .need-title')!;
  const r = title.getBoundingClientRect();
  return { title: title.innerText, open: e.matches('.need-open'), y: r.y + r.height / 2, answers: e.querySelector('.ask-options')?.getBoundingClientRect().y ?? null };
}));
/** All eight in their order, so none changes its name: those named wait, the others work. */
export const waits = (names: string): Change => ({ sessions: Object.fromEntries('ABCDEFGH'.split('').map((n) => [n, names.includes(n) ? 'waiting' : 'busy'])) });

export const ENGINES = [['Chromium', null, ''], ['Firefox', firefox, process.env.AH_FIREFOX], ['Safari', webkit, process.env.AH_WEBKIT]] as const;

// Two presses in a row on something over an answer: the first puts it away, whatever it is and however it goes, and the second is no answer.
export const own = (how: 'at once' | 'fades' | 'slides') => (page: Page, at: { x: number; y: number }) => page.evaluate(({ x, y, how }) => {
  const e = document.createElement('div');
  // A name of nobody's: it's no toast, sheet or menu.
  e.className = 'still-own';
  e.style.cssText = `position: fixed; z-index: 9999; left: ${x - 50}px; top: ${y - 20}px; width: 120px; height: 40px; background: #888`;
  e.onclick = () => (how === 'at once' ? e.remove() : how === 'fades' ? void setTimeout(() => e.remove(), 250) : void (e.style.left = '-400px'));
  document.body.append(e);
}, { ...at, how });
