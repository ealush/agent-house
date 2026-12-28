// What a phone's screens stand on (docs/spec/11-design-system.md DS-4): lists on the ground, what
// you read or write (a conversation, a note, New session) on the surface, or a light palette's lighter
// background, one tone from the status bar to the home indicator; and what lies on it (your bubble,
// code, another session's card, a request) in a tone of its own; and a link's words and a chip's, which
// read on each of them, on a phone and a desktop. Read from painted pixels, light and dark. AH_UI_SHOTS=<dir> saves screenshots.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { readPixels } from './paint.ts';
import { withoutWorker } from './withoutWorker.ts';
import { projectHue } from '../../web/projectColor.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (file: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', file + '.json'), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable']
  .find((p): p is string => !!p && existsSync(p));
const skip = executablePath ? false : 'no Chromium';
const SHOTS = process.env.AH_UI_SHOTS;
const SIZE = { width: 390, height: 844 };
const DESKTOP = { width: 1200, height: 760 };
/** The same words with a link (and a chip: a file, a session), wherever one can stand in a conversation. */
const LINK = 'https://example.com/login';

let browser: Browser;
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';

before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-reading-ground-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = withoutWorker(await chromium.launch({ executablePath }));
});

after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const palettes: Array<{ id: string; mode: 'light' | 'dark'; colors: Record<string, string> }> = JSON.parse(readFileSync(join(root, '../../packages/design/palettes.json'), 'utf8')).palettes;
const now = Math.floor(Date.now() / 1000);
const state = fixture('state');
const base = { ...state.windows[0], agent: 'claude', launch: 'claude', feed: 'claude', status: 'idle', cwd: '/home/me/code/orbit', project: 'orbit', projectPath: '/home/me/code/orbit', branch: 'login-redirect', worktree: false, activity: now - 60, createdAt: now - 4000, contentAt: now - 60 };
const chat = { ...base, uid: 'a1b2c3d4', harnessId: 'a1b2c3d4', id: '@1', name: 'login', title: 'Fix the login redirect' };
const worker = { ...base, uid: 'b2c3d4e5', harnessId: 'b2c3d4e5', id: '@2', name: 'tests', title: 'Tests for the redirect', status: 'waiting', answerable: true, askId: 'q1', ask: { kind: 'command', text: 'pnpm test --run redirect' } };
state.windows = [chat, worker];
state.history = [];
state.notes = { cursor: 1, count: 1 };
const note = { id: '7b0c2f52-6f0f-4c42-9a55-0d6f6f0c1a11', title: 'Release plan', markdown: '# Release plan\n\n- cut the branch\n- write the notes\n\nShip on Thursday if the redirect holds.', revision: 1, cursor: 1, deleted: false, project: null, exports: [], sessions: [], createdAt: now - 9000, updatedAt: now - 600 };
const said = (seq: number, role: 'user' | 'assistant', text: string, from?: object) => ({ seq, id: String(seq), role, step: 'message', at: now - 600 + seq * 20, parts: [{ type: 'text', text }], ...(from ? { from } : {}) });
const feed = {
  type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false,
  entries: [
    said(1, 'user', 'After signing in I land on `/home`. It should take me back where I was. See @login.ts and [the ticket](' + LINK + '). Steps: [`setup.md`](' + LINK + ').'),
    said(2, 'assistant', 'The address is lost in `signIn()`: it always goes to `/`. I keep it now and go back to it.\n\n```ts\nconst next = safePath(query.next);\nredirect(next ?? "/");\n```\n\nAn address on another site is refused, so a link can\'t send you away. The rules are in [the login guide](' + LINK + '), and #b2c3d4e5 tests them.'),
    said(3, 'user', 'All 24 pass with `pnpm test`, two of them new, in @login.ts: [the run](' + LINK + '). Steps: [`setup.md`](' + LINK + ').', { kind: 'message', session: worker.uid, title: worker.title, agent: 'claude', role: 'worker' }),
    said(4, 'assistant', 'Both cases are covered. It is ready for you to look at. Steps: [`setup.md`](' + LINK + ').'),
  ],
};

async function phone(theme: string, desktop = false, first?: (page: Page) => Promise<unknown>) {
  const palette = palettes.find((p) => p.id === theme);
  const mode: 'light' | 'dark' = palette?.mode ?? (theme as 'light' | 'dark');
  const ctx = await browser.newContext({ viewport: desktop ? DESKTOP : SIZE, deviceScaleFactor: 2, isMobile: !desktop, hasTouch: !desktop, colorScheme: mode });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await overHttp(page);
  await page.addInitScript(({ state, feed, theme, palette }) => {
    localStorage.setItem('ah.view', 'gui');
    localStorage.setItem('ah.theme', palette ? 'palette' : theme);
    if (palette) localStorage.setItem('ah.palette', JSON.stringify(palette));
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const transcript = url.includes('/feed/');
        setTimeout(() => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent(transcript ? 'snapshot' : 'state', { data: JSON.stringify(transcript ? feed : state) }));
        }, 30);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, { state, feed, theme, palette });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    const json = api === '/api/fs/list' ? { entries: [{ name: 'login.ts', type: 'file' }] } : /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) ? [] : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/state') ? state :
      api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') :
      api === '/api/notes' ? { notes: [note], cursor: 1, more: false } : api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } :
      api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {};
    return route.fulfill({ json });
  });
  await first?.(page);
  await page.goto('https://ah.test/');
  await page.locator(desktop ? '.sidebar' : '.rows .row', { hasText: chat.title }).first().waitFor();
  return { ctx, page, errors };
}

/** What moves by the clock has stopped (a scroll-driven animation never does, nor a spinner). */
const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.timeline !== document.timeline || a.effect?.getComputedTiming().endTime === Infinity), null, { timeout: 5000 });

/** A colour of the theme, as it's painted. */
const tone = (page: Page, name: string) => page.evaluate((name) => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  // A session's page has its own, worked out for its room (rooms.ts).
  ctx.fillStyle = getComputedStyle((name === '--room' && document.querySelector('[data-colored]')) || document.documentElement).getPropertyValue(name);
  ctx.fillRect(0, 0, 1, 1);
  return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
}, name);

const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 1);

/** The screen's left edge from top to bottom, and what lies outside the app's box, all one tone. */
async function standsOn(page: Page, name: '--bg' | '--reading' | '--room', where: string, from = 0) {
  // A session's page has its project's color (rooms.ts), a part of its own.
  if (name === '--room') await page.locator('[data-colored]').waitFor();
  await settled(page);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${where.replaceAll(' ', '-')}-${await page.evaluate(() => JSON.parse(localStorage.getItem('ah.palette') ?? 'null')?.id ?? localStorage.getItem('ah.theme'))}.png`) });
  const want = await tone(page, name);
  const ys = [3, 24, 200, 420, 640, 800, 841].filter((y) => y >= from);
  const got = await readPixels(page, ys.map((y) => ({ x: 2, y })));
  for (const [i, y] of ys.entries()) assert.ok(near(got[i], want), `${where}: ${got[i]} at ${y} px down is ${name} (${want})`);
  // Behind a phone's status bar and home indicator is the document; Android colours its own bar by the meta.
  const outside = await page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const read = (c: string) => { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    return { html: read(getComputedStyle(document.documentElement).backgroundColor), root: read(getComputedStyle(document.getElementById('root')!).backgroundColor), bar: read(document.querySelector<HTMLMetaElement>('meta[name=theme-color]')!.content) };
  });
  for (const [part, color] of Object.entries(outside)) assert.ok(near(color, want), `${where}: ${part} is ${name} too (${color}, want ${want})`);
}

const light = (c: number[]) => { const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: number[], b: number[]) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// What's worked out from a palette is a part of its own (web/rooms.ts), kept from the last visit: the page never opens in one color and goes on in another.
test("a palette's worked-out colors are there from the first frame of the next visit, though their part never comes", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await phone('gruvbox-dark');
  const kept = (await page.waitForFunction(() => JSON.parse(localStorage.getItem('ah.palette.fitted') ?? 'null')?.colors)).jsonValue() as Promise<Record<string, string>>;
  const want = await kept;
  assert.ok(want['--reading'] && want['--project-0'], Object.keys(want).join(' '));
  const now = () => page.evaluate((names) => Object.fromEntries(names.map((n) => [n, document.documentElement.style.getPropertyValue(n)])), Object.keys(want));
  assert.deepEqual(await now(), want, 'the first visit, once that part is here');
  await page.addInitScript((names) => {
    const look = () => {
      if (!document.querySelector('#root > *')) return void requestAnimationFrame(look);
      (window as unknown as { first: unknown }).first = Object.fromEntries(names.map((n) => [n, document.documentElement.style.getPropertyValue(n)]));
    };
    look();
  }, Object.keys(want));
  // (Firefox and WebKit call a page loaded once what it asked for as it opened is here: not waited for.)
  await page.route(/\/rooms-[^/]*\.js$/, () => {});
  const asked = page.waitForRequest(/\/rooms-/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.rows .row', { hasText: chat.title }).first().waitFor();
  assert.deepEqual(await page.evaluate(() => (window as unknown as { first: unknown }).first), want, 'the first frame of the next');
  await asked;
  assert.deepEqual(await now(), want, 'and it stays');
  // Another palette has none of this one's.
  await page.addInitScript((p) => localStorage.setItem('ah.palette', JSON.stringify(p)), palettes.find((p) => p.id === 'nord'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.rows .row', { hasText: chat.title }).first().waitFor();
  assert.deepEqual(Object.entries(await now()).filter(([n, v]) => v === want[n] && !v.endsWith('%')), [], 'its colors (two palettes may have a share in common)');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Taken away by a deploy, say. main.tsx may load the new build for a part that's gone, and end its import as nothing: that isn't the part.
for (const [way, stays] of [['the page loads itself again', false], ['it did so just now', true], ['words you haven\'t sent', true], ['the host out of reach', true]] as const) test(`the part a palette's and a project's colors are worked out by is gone as the page opens, ${way}: nothing is said, and it ends in them once it can`, { skip, timeout: 60_000 }, async () => {
  const usual = await phone('gruvbox-dark');
  const want = (await (await usual.page.waitForFunction(() => JSON.parse(localStorage.getItem('ah.palette.fitted') ?? 'null')?.colors)).jsonValue()) as Record<string, string>;
  await usual.ctx.close();
  let [loads, gone] = [0, true];
  const { ctx, page, errors } = await phone('gruvbox-dark', false, async (page) => {
    page.on('request', (r) => { if (r.isNavigationRequest()) (loads++, gone &&= stays || loads === 1); });
    if (way === 'it did so just now') await page.addInitScript(() => sessionStorage.getItem('ah.chunkReload') ?? sessionStorage.setItem('ah.chunkReload', String(Date.now())));
    // A box of the page's own, written in as it opens.
    if (way === 'words you haven\'t sent') await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
      if (sessionStorage.getItem('wrote')) return;
      sessionStorage.setItem('wrote', 'yes');
      const box = Object.assign(document.createElement('textarea'), { id: 'mine' });
      document.body.append(box);
      box.value = 'Not sent yet';
      box.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }));
    await page.route(/\/rooms-[^/]*\.js$/, async (route) => {
      if (gone && way === 'words you haven\'t sent') await page.waitForFunction(() => document.getElementById('mine')).catch(() => {});
      return !gone ? route.fallback() : way === 'the host out of reach' ? route.abort() : route.fulfill({ status: 404, body: 'Not found' });
    });
    // Whether the host is there is asked of the page itself (hostReach.ts).
    if (way === 'the host out of reach') await page.route('https://ah.test/', (route) => (gone && !route.request().isNavigationRequest() ? route.abort() : route.fallback()));
  });
  const now = () => page.evaluate((names) => Object.fromEntries(names.map((n) => [n, document.documentElement.style.getPropertyValue(n)])), Object.keys(want));
  const row = page.locator('.rows .row', { hasText: chat.title });
  if (stays) {
    await row.tap();
    await page.locator('.gui .msg.from').waitFor();
    // Asked again half a minute on, or as the connection is back.
    await page.waitForTimeout(1000);
    assert.deepEqual([loads, (await now())['--reading'], await page.locator('[data-colored]').count()], [1, '', 0], 'open, in the palette\'s own colors');
    gone = false;
    await page.evaluate(() => {
      document.getElementById('mine')?.remove();
      // Half a minute on. (Chromium before 159 never asks for a file again on the same page, which is loaded anew for it then.)
      if (sessionStorage.getItem('ah.chunkReload')) sessionStorage.setItem('ah.chunkReload', '0');
      dispatchEvent(new Event('ah:host-back'));
    });
  }
  await page.waitForFunction((want) => Object.entries(want).every(([n, v]) => document.documentElement.style.getPropertyValue(n) === v), want, { timeout: 15_000 }).catch(() => {});
  assert.deepEqual(await now(), want);
  if (!stays) await row.tap();
  await page.locator('[data-colored]').waitFor({ timeout: 8000 });
  const cached = browser.browserType().name() === 'chromium' && Number(browser.version().split('.')[0]) < 159;
  const again = !stays || way === 'words you haven\'t sent' || cached;
  assert.equal(loads, again ? 2 : 1, 'times the page loaded');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// ah's own two, and two built-in palettes: those paint the document before the page loads (theme-boot.js).
for (const theme of ['light', 'dark', 'tokyo-night', 'catppuccin-latte']) {
  test(`phone, ${theme}: lists stand on the ground; a note and New session on the reading ground, a conversation on that with its project’s color`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await phone(theme);
    await standsOn(page, '--bg', 'inbox');

    await page.locator('.rows .row', { hasText: chat.title }).tap();
    await page.locator('.gui .msg.from').waitFor();
    await page.locator('.gui .code-snippet, .gui .md pre').first().waitFor();
    await standsOn(page, '--room', 'conversation');
    // Your words, code and another session's card, each against what it lies on (test/reading-tones.test.ts has the numbers).
    const ground = async (selector: string, inset: number) => {
      const box = (await page.locator(`.gui ${selector}`).first().boundingBox())!;
      return (await readPixels(page, [{ x: box.x + box.width / 2, y: box.y + inset }]))[0];
    };
    const on = { page: await tone(page, '--room'), bubble: await ground('.msg.user .bubble', 4), card: await ground('.from-card', 4) };
    for (const [what, tone, under] of [
      ['your bubble', on.bubble, on.page], ["another session's card", on.card, on.page],
      ['inline code', await ground('.msg.agent .md p code', 1.5), on.page], ['a code block', await ground('.md pre', 4), on.page],
      ['code in your bubble', await ground('.msg.user .bubble code', 1.5), on.bubble], ['code in a card', await ground('.from-card code', 1.5), on.card],
    ] as const) assert.ok(contrast(tone, under) >= 1.055, `${what} stands out: ${tone} on ${under} (${contrast(tone, under).toFixed(3)})`);

    // Back on the list, the ground again; then New session over it, and closed.
    await page.locator('.session-head [data-back]').tap();
    await page.locator('.rows .row', { hasText: chat.title }).waitFor();
    await standsOn(page, '--bg', 'inbox again');
    await page.getByRole('button', { name: 'New session' }).first().tap();
    await page.locator('.ns-screen').waitFor();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await standsOn(page, '--reading', 'new session');
    await page.locator('.ns-screen').getByRole('button', { name: /Close|Cancel/ }).first().tap();
    await page.locator('.ns-screen').waitFor({ state: 'detached' });

    // Notes: the list on the ground, the note on the surface.
    await page.locator('.tabbar').getByRole('button', { name: 'More', exact: true }).tap();
    await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: 'Notes' }).tap();
    await page.locator('.note-row', { hasText: 'Release plan' }).waitFor();
    await standsOn(page, '--bg', 'notes');
    await page.locator('.note-row', { hasText: 'Release plan' }).tap();
    await page.locator('.note-editor').waitFor();
    await standsOn(page, '--reading', 'note');

    // A session with a request open: its card, on the same ground.
    await page.evaluate((uid) => (location.hash = uid), worker.uid);
    const card = page.locator('.gui .approval').last();
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    // The conversation is at its end, so a reply's words lie under the glass header and show through it, a step or two of colour.
    await standsOn(page, '--room', 'request', 60);
    const box = (await card.boundingBox())!;
    const [asked, line] = await readPixels(page, [{ x: box.x + box.width / 2, y: box.y + 6 }, { x: box.x + box.width / 2, y: box.y + 0.25 }]);
    // By its own tone in dark; in light it's white, or near it, and a line goes round it.
    const off = Math.max(contrast(asked, on.page), contrast(line, on.page));
    assert.ok(off >= 1.2, `a request's card stands out: ${asked}, its line ${line}, on ${on.page} (${off.toFixed(3)})`);
    const command = (await card.locator('.ask-command').first().boundingBox({ timeout: 3000 }))!;
    const [block] = await readPixels(page, [{ x: command.x + command.width / 2, y: command.y + 4 }]);
    assert.ok(contrast(block, asked) >= 1.14, `the command stands out on it: ${block} on ${asked} (${contrast(block, asked).toFixed(3)})`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

// A value that changes on a session's page has all that's in it styled anew: in a long conversation that's what a switch costs.
for (const where of ['phone', 'desktop'] as const) test(`${where}: from one session to another a project's color is written only where it differs, and none of it stays in the Inbox`, { skip, timeout: 60_000 }, async (t) => {
  const more = [{ ...worker, uid: 'c3d4e5f6', harnessId: 'c3d4e5f6', id: '@3', name: 'other', title: 'The shop front', project: 'shop', ask: undefined, askId: undefined, status: 'idle' }, { ...worker, uid: 'd4e5f6a7', harnessId: 'd4e5f6a7', id: '@4', name: 'home', title: 'At home', project: 'Home', ask: undefined, askId: undefined, status: 'idle' }];
  assert.notEqual(projectHue('orbit'), projectHue('shop'));
  state.windows.push(...more);
  t.after(() => state.windows.splice(-more.length));
  const { ctx, page, errors } = await phone('dark', where === 'desktop');
  const go = async (uid: string, title: string) => {
    await page.evaluate((uid) => (location.hash = uid), uid);
    await page.locator('.session-head', { hasText: title }).waitFor();
    await page.locator('.gui .msg').first().waitFor();
    await settled(page);
  };
  /** How many of a room's values were written since it was asked last, on whatever element, and the frame's ground. */
  await page.evaluate(() => {
    const w = window as unknown as { wrote: string[] }, of = CSSStyleDeclaration.prototype;
    w.wrote = [];
    for (const way of ['setProperty', 'removeProperty'] as const) {
      const real = of[way] as (this: CSSStyleDeclaration, ...all: string[]) => string;
      Object.assign(of, { [way](this: CSSStyleDeclaration, ...all: string[]) {
        if (/^--(room|edge|reading|read-|phone-|ask)/.test(all[0]!)) w.wrote.push(all[0]!);
        return real.apply(this, all);
      } });
    }
  });
  const writes = () => page.evaluate(() => {
    const main = document.querySelector<HTMLElement>('main.main')!;
    return [(window as unknown as { wrote: string[] }).wrote.splice(0).length, main.hasAttribute('data-colored'), main.style.getPropertyValue('--room')] as const;
  });
  await go(chat.uid, chat.title);
  await page.locator('[data-colored]').waitFor();
  const [, , ours] = await writes();
  await go(worker.uid, worker.title);
  assert.deepEqual(await writes(), [0, true, ours], 'the same project: nothing is written');
  await go(more[0]!.uid, more[0]!.title);
  const [some, colored, theirs] = await writes();
  assert.ok(some > 0 && colored && theirs && theirs !== ours, `another's: ${theirs}, was ${ours}`);
  await go(more[1]!.uid, more[1]!.title);
  assert.deepEqual((await writes()).slice(1), [false, ''], 'in no project: none');
  await go(chat.uid, chat.title);
  assert.deepEqual((await writes()).slice(1), [true, ours], 'and back');
  // Left as the other: a tablet turned, a window made narrow.
  await page.setViewportSize(where === 'desktop' ? SIZE : DESKTOP);
  await settled(page);
  await page.evaluate(() => (location.hash = ''));
  await page.waitForFunction(() => !document.querySelector('.session-head'));
  const left = await page.evaluate(() => [document.documentElement, document.body, document.getElementById('root')!, document.querySelector<HTMLElement>('main.main')!].map((e) => ['--room-edge', '--room', '--read-bubble', '--phone-bubble', '--ask'].map((n) => (e === document.documentElement && n !== '--room-edge' && n !== '--room' ? '' : e.style.getPropertyValue(n))).join('')).join(''));
  assert.equal(left, '');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// The document's own color is one for all: a session that goes takes back what it said, never what the one that came says.
for (const [name, wide] of [['a tablet', { width: 1133, height: 744 }], ['a phone', null]] as const) test(`${name}: a split turned narrow, its other session, closed: the color behind the status bar and the browser's own bar is the page's`, { skip, timeout: 60_000 }, async (t) => {
  const shop = { ...worker, uid: 'c3d4e5f6', harnessId: 'c3d4e5f6', id: '@3', name: 'other', title: 'The shop front', project: 'shop', ask: undefined, askId: undefined, status: 'idle' };
  state.windows.push(shop);
  t.after(() => state.windows.splice(-1));
  const leaf = (sessionKey: string) => ({ type: 'session', sessionKey });
  const { ctx, page, errors } = await phone('dark');
  // It opens on a split you left here.
  if (wide) await page.setViewportSize(wide);
  await page.evaluate(({ uid, layout }) => {
    localStorage.setItem('ah.layout.v1', layout);
    location.hash = uid;
  }, { uid: chat.uid, layout: JSON.stringify({ type: 'split', direction: 'horizontal', ratio: 0.5, first: leaf(chat.uid), second: leaf(shop.uid) }) });
  await page.reload();
  /** The page's ground, as each thing round it is painted; a split side by side says none. */
  const around = async (what: string, split = false) => {
    await page.locator('.gui .msg').first().waitFor();
    await settled(page);
    await page.waitForTimeout(100);
    const [ground, ...those] = await page.evaluate(() => {
      const frame = document.querySelector('[data-colored]')!, bar = document.createElement('i');
      bar.style.color = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content;
      document.body.append(bar);
      const said = getComputedStyle(bar).color;
      bar.remove();
      return [getComputedStyle(frame).backgroundColor, ...[document.documentElement, document.body, document.getElementById('root')!].map((e) => getComputedStyle(e).backgroundColor), said];
    });
    if (split) assert.ok(!those.includes(ground!), `${what}: ${those.join(' ')} round two sessions, one on ${ground}`);
    else assert.deepEqual(those, those.map(() => ground), what);
    return ground;
  };
  const turn = async (size: { width: number; height: number }, narrow: boolean) => {
    await page.setViewportSize(size);
    await page.locator('.ws-tabs').waitFor({ state: narrow ? 'visible' : 'hidden' });
  };
  if (wide) {
    await page.locator('.pane').nth(1).waitFor();
    await around('side by side', true);
    // Two go at once, as one comes in a frame of another kind.
    await turn({ width: wide.height, height: wide.width }, true);
  }
  await page.locator('.ws-tabs').waitFor();
  const one = await around('narrow');
  await page.locator('.ws-tabs [role=tab]').nth(1).click();
  await page.locator('.session-head', { hasText: shop.title }).waitFor();
  const other = await around('its other session');
  assert.notEqual(other, one, 'in another color');
  if (wide) {
    await turn(wide, false);
    await page.locator('.pane').nth(1).waitFor();
    await around('side by side again', true);
    await turn({ width: wide.height, height: wide.width }, true);
    assert.equal(await around('narrow again'), other);
  }
  await page.getByRole('button', { name: 'Exit split' }).first().click();
  await page.locator('.ws-tabs').waitFor({ state: 'detached' });
  await around('closed');
  await page.evaluate((uid) => (location.hash = uid), worker.uid);
  await page.locator('.session-head', { hasText: worker.title }).waitFor();
  assert.equal(await around('another session'), one);
  await page.evaluate(() => (location.hash = ''));
  await page.waitForFunction(() => !document.querySelector('.session-head'));
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => [document.documentElement, document.body, document.getElementById('root')!].map((e) => e.style.getPropertyValue('--room-edge')).join('')), '', 'none of it stays in the Inbox');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// ah's own two, and the palettes whose accent is too faint for words on some ground (test/reading-tones.test.ts has every theme's numbers).
for (const theme of ['dark', 'light', 'gruvbox-light', 'solarized-light', 'solarized-dark', 'catppuccin-latte']) for (const where of ['phone', 'desktop'] as const) {
  test(`${where}, ${theme}: a link and a chip read in your bubble, in a reply and in another session's card, and a chip in the box you type in`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await phone(theme, where === 'desktop');
    await page.evaluate((uid) => (location.hash = uid), chat.uid);
    await page.locator('.gui .from-card .md a.file-chip').waitFor();
    const field = page.getByRole('textbox', { name: 'Message', exact: true });
    // What the empty box says, on the box as it's painted: beside the words, in their line.
    const inBox = (await field.boundingBox())!;
    const [boxed] = await readPixels(page, [{ x: inBox.x + inBox.width - 4, y: inBox.y + inBox.height / 2 }]);
    const hint = await field.evaluate((el) => getComputedStyle(el, '::placeholder').color);
    assert.match(hint, /^rgb\(/, 'solid, so what is under it is the box alone');
    const hinted = contrast(hint.match(/\d+/g)!.map(Number), boxed);
    assert.ok(hinted >= 4.5, `what the empty box says: ${hint} on ${boxed} is ${hinted.toFixed(2)}:1`);
    await field.fill('Look at @login.ts once more');
    const typed = page.locator('.composer .mention-chip');
    await typed.waitFor();
    await settled(page);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `links-${where}-${theme}.png`) });
    const inkOf = (selector: string) => page.locator(selector).first().evaluate((a) => getComputedStyle(a).color.match(/\d+/g)!.slice(0, 3).map(Number));
    for (const [what, inside, box] of [
      ['your bubble', '.msg.user .bubble', '.msg.user .bubble'], ['a reply', '.msg.agent .md', null], ["another session's card", '.from-card .md', '.from-card'],
    ] as const) {
      const link = `.gui ${inside} a:not(.mention-chip)`, chip = `.gui ${inside} a.mention-chip`;
      await page.locator(link).first().scrollIntoViewIfNeeded();
      const at = (await page.locator(box ? `.gui ${box}` : link).first().boundingBox())!;
      // Clear of the words: inside the box's top edge, or just before the link's line for one on the page.
      const [ground] = await readPixels(page, [box ? { x: at.x + at.width / 2, y: at.y + 4 } : { x: at.x + 1, y: at.y - 1 }]);
      const ink = await inkOf(link);
      assert.ok(contrast(ink, ground) >= 4.5, `a link in ${what}: ${ink} on ${ground} is ${contrast(ink, ground).toFixed(2)}:1`);
      await chipReads(chip, what, -2);
      // One that's code: on the same ground, with an edge. (Its first line: a narrow box can break it in two. In sight, not under the header.)
      const code = page.locator(`.gui ${inside} a > code`).first();
      await code.scrollIntoViewIfNeeded();
      const edge = await code.evaluate((el) => {
        const { x, y, width, height } = [...el.getClientRects()].find((r) => r.width > 8)!;
        return { x, y: y + height / 2, width, seen: el.contains(document.elementFromPoint(x + 3, y + height / 2)) };
      });
      const [fill, ...sides] = await readPixels(page, [3, -0.5, 0, 0.5, 1].map((dx) => ({ x: edge.x + dx, y: edge.y })));
      const words = await inkOf(`.gui ${inside} a > code`);
      assert.ok(contrast(words, fill) >= 4.5, `a link that's code in ${what}: ${words} on ${fill} is ${contrast(words, fill).toFixed(2)}:1`);
      assert.ok(edge.seen && Math.max(...sides.map((side) => contrast(side, fill))) >= 1.055, `and its edge is seen in ${what}: ${JSON.stringify(edge)}, ${sides.join(' ')} beside ${fill}`);
      // Its grey words, a time or a label.
      if (box) for (const grey of ['--muted', '--faint']) {
        const words: number[] = await page.locator(`.gui ${box}`).first().evaluate((e, name) => {
          const probe = e.appendChild(document.createElement('i'));
          probe.style.color = `var(${name})`;
          const color = getComputedStyle(probe).color.match(/\d+/g)!.slice(0, 3).map(Number);
          probe.remove();
          return color;
        }, grey);
        assert.ok(contrast(words, ground) >= 4.5, `${grey} in ${what}: ${words} on ${ground} is ${contrast(words, ground).toFixed(2)}:1`);
      }
    }
    // The quiet words round it: a project's name over its sessions in the sidebar, or the line under the phone's title.
    const quiet = page.locator(where === 'desktop' ? '.sidebar .side-label:visible' : '.session-location > bdi').first(), at = (await quiet.boundingBox())!;
    const [under] = await readPixels(page, [{ x: at.x - (where === 'desktop' ? -2 : 3), y: at.y + at.height / 2 }]);
    const said = await quiet.evaluate((e) => getComputedStyle(e).color);
    // rgb(1, 2, 3), or a mix: color(srgb 0.1 0.2 0.3 / 0.5), seen on what's under it.
    const [r, g, b, a = 1] = said.match(/[\d.]+/g)!.map(Number), scale = said.startsWith('color(') ? 255 : 1;
    const seen = [r, g, b].map((c, i) => Math.round(c * scale * a + under[i] * (1 - a)));
    assert.ok(contrast(seen, under) >= 4.5, `the quiet words round it: ${said} on ${under} is ${contrast(seen, under).toFixed(2)}:1`);
    // The box, with the caret in it and without.
    await chipReads('.composer .mention-chip', 'the box, typed in', 1);
    // Left by a key, as a person does: a conversation just opened takes back a caret that only went (Session.tsx claimKeyboard).
    await field.press('Tab');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await settled(page);
    await chipReads('.composer .mention-chip', 'the box', 1);
    assert.equal(await page.locator('.composer:focus-within').count(), 0, 'the box was read at rest');
    assert.deepEqual(errors, []);
    await ctx.close();

    /** Its words on its own fill, read just after them: in its padding, or in the box, where it has none, in the shadow round it. */
    async function chipReads(selector: string, what: string, past: number) {
      const b = (await page.locator(selector).first().boundingBox())!;
      const [fill] = await readPixels(page, [{ x: b.x + b.width + past, y: b.y + b.height / 2 }]);
      const ink = await inkOf(selector);
      // So faint a tint is painted a whole step of colour off, or none: the rule leaves room for it (test/reading-tones.test.ts).
      assert.ok(contrast(ink, fill) >= 4.5, `a chip in ${what}: ${ink} on ${fill} is ${contrast(ink, fill).toFixed(2)}:1`);
    }
  });
}
