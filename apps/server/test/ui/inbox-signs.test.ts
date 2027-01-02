// Everything that waits on you in the Inbox stands alike (docs/spec/03-attention.md ATT-2): a session's request, a review, a job's
// question and sessions cut off, open or a line, each with its sign on the same round ground, its words on one edge, and none over others.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';
import { filterSays } from './filterMenu.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const skip = !executablePath && 'no Chromium';
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
let browser: Browser;
before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-signs-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const now = Math.floor(Date.now() / 1000);
const saved = (i: number, title: string, more = {}) => ({ ref: `h${i}`, host: 'studio', kind: 'saved', harness: 'claude', harnessId: null, title, cwd: '/home/me/orbit', project: 'orbit', space: null, model: null, at: now - 600, pinned: false, worktree: null, fork: null, ...more });
/** One of each kind, or nothing running and three to go on with. */
function stateOf(empty: boolean) {
  const state = fixture('state');
  const one = state.windows[0];
  Object.assign(state, { notices: null, review: null, interruptions: null, jobs: { next: [], running: [], uncertain: [], waiting: [] } });
  if (empty) return { ...state, windows: [], history: [saved(1, 'Users latency'), saved(2, 'The setup guide'), saved(3, 'Icons')] };
  const cut = { cause: 'host_restart', at: now - 240, lastSeenAt: now - 300, midTurn: true, incident: 'i' };
  return {
    ...state,
    history: [saved(1, 'Users latency', { interrupted: cut }), saved(2, 'A guide to setting it all up, from an empty machine on', { interrupted: cut })],
    interruptions: { count: 2, midTurn: 2, incidents: [{ id: 'i', cause: 'host_restart', at: cut.at, count: 2, midTurn: 2 }] },
    review: { fixing: [], branches: [], sessions: [], alerts: [{ kind: 'ready', stackId: 's', stackTitle: 'Logins', pr: 108, role: '', title: 'Sign in twice', at: now - 180 }] },
    jobs: { ...state.jobs, waiting: [{ id: 'j', runId: 'r', name: 'Nightly', title: 'Publish the notes for the next version, or wait for Monday?', body: 'They cover eleven changes.', askedAt: now - 360, options: ['Publish', 'Not yet'], freeText: true }] },
    windows: [{ ...one, uid: 'bbe90020A', id: '@A', name: 'Rotate keys', title: 'Rotate keys', agent: 'claude', launch: 'claude', feed: 'claude', harnessId: 'bbe90020A', project: 'orbit', status: 'waiting', limit: null, queued: 0, unsent: 0, draft: null, supervision: null, pinned: false,
      lastActive: now - 60, busySince: null, turnSince: now - 300, answerable: true, askId: 'ask-A', ask: { kind: 'command', cut: false, text: 'Bash command\n  ./keys/rotate.sh\n  Rotate the staging keys\nDo you want to proceed?', options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }] } },
    { ...one, uid: 'bbe90020B', id: '@B', name: 'Tidy the logs', title: 'Tidy the logs', agent: 'claude', launch: 'claude', feed: 'claude', harnessId: 'bbe90020B', project: 'orbit', status: 'busy', limit: null, queued: 0, unsent: 0, draft: null, supervision: null, pinned: false,
      lastActive: now - 5, busySince: now - 313, turnSince: now - 313, answerable: false, askId: null, ask: null }],
  };
}
async function open(width: number, empty = false, also?: (state: ReturnType<typeof stateOf>) => void, side = true) {
  const phone = width < 600;
  const answer = () => {
    const state = stateOf(empty);
    also?.(state);
    return state;
  };
  const ctx = await browser.newContext(phone ? { viewport: { width, height: 1400 }, isMobile: true, hasTouch: true } : { viewport: { width, height: 1400 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  await overHttp(page);
  if (!side) await page.addInitScript(() => localStorage.setItem('ah.side', '0'));
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        if (!url.includes('/feed/')) setTimeout(async () => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent('state', { data: await (await fetch('/api/state')).text() }));
        }, 10);
      }
      close() { this.readyState = 2; }
    } as unknown as typeof EventSource;
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    return route.fulfill({ json: api.endsWith('/state') ? answer() : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities') : api === '/api/prompts' ? [] : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
  });
  await page.goto('https://ah.test/');
  await page.locator(empty ? '.empty-state' : '.need-open').first().waitFor();
  await page.waitForTimeout(600);
  return { ctx, page };
}
/** Every run of words in there, by the lines it's drawn on, as far as its box shows them. */
const words = (page: Page, within: string) => page.evaluate((within) => [...document.querySelectorAll(within)].flatMap((box) => {
  const found: { says: string; of: number; x: number; y: number; r: number; b: number }[] = [];
  const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  let of = 0;
  for (let n = walk.nextNode(); n; n = walk.nextNode(), of++) {
    if (!n.textContent!.trim() || !n.parentElement!.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || n.parentElement!.closest('.sr-only')) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    for (const { x, y, right, bottom } of range.getClientRects()) {
      const l = { x, y, r: right, b: bottom };
      for (let up = n.parentElement!; up !== box; up = up.parentElement!) if (getComputedStyle(up).overflowX !== 'visible') {
        const c = up.getBoundingClientRect();
        Object.assign(l, { x: Math.max(l.x, c.x), y: Math.max(l.y, c.y), r: Math.min(l.r, c.right), b: Math.min(l.b, c.bottom) });
      }
      if (l.r - l.x > 2 && l.b - l.y > 2) found.push({ says: n.textContent!.trim().slice(0, 40), of, ...l });
    }
  }
  return found;
}), within);
const over = (all: Awaited<ReturnType<typeof words>>) => all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.of !== b.of && Math.min(a.r, b.r) - Math.max(a.x, b.x) > 2 && Math.min(a.b, b.b) - Math.max(a.y, b.y) > 6).map((b) => `"${a.says}" and "${b.says}"`));

const KINDS = ['.card-interrupted', '.card-review', '.card-decision', '.need-open:has(.ask-option):not(:has(.card-decision))'];
for (const width of [393, 1180, 1440]) {
  test(`${width} wide: each kind that waits on you has the same sign and one edge for its words, open or a line`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(width);
    const signs = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.requests .need-open, .requests .need-line')].map((e) => {
      const [sign, title, card] = [e.querySelector('.session-disc, .chip')!, e.querySelector('.card-title, .need-title')!, e.closest('.requests')!].map((x) => x.getBoundingClientRect());
      const range = document.createRange();
      range.selectNodeContents(e.querySelector('.card-title, .need-title')!);
      return { size: [sign!.width, sign!.height], sign: Math.round(sign!.x - card!.x), title: Math.round(range.getBoundingClientRect().x - card!.x), up: title!.y - sign!.y };
    }));
    assert.deepEqual(over(await words(page, '.requests')), [], 'words over words, as it opens');
    const lines = await signs();
    assert.equal(lines.length, 4);
    for (const s of lines) assert.deepEqual([s.size, s.sign, s.title], [lines[0]!.size, lines[0]!.sign, lines[0]!.title], JSON.stringify(lines));
    // The rest opens too, one after another.
    while (await page.locator('.need-line').count()) {
      await page.locator('.need-line').first().click();
      await page.waitForTimeout(500);
    }
    for (const kind of KINDS) assert.equal(await page.locator(kind).count(), 1, `${kind} is open`);
    assert.deepEqual(over(await words(page, '.requests')), [], 'words over words, all open');
    const opened = await signs();
    for (const s of opened) assert.deepEqual([s.size, s.sign, s.title], [lines[0]!.size, lines[0]!.sign, lines[0]!.title], JSON.stringify(opened));
    // What's said under a title starts where the title does, whoever says it.
    const under = await page.evaluate(() => ['.card-interrupted .decision-body', '.card-review .card-kind', '.card-decision .card-from', '.card-decision .decision-body', '.ask-summary > :is(.card-kind, .ask-asked, .ask-desc)'].map((s) => {
      const range = document.createRange();
      const e = [...document.querySelectorAll<HTMLElement>(`.requests ${s}`)].find((e) => e.checkVisibility() && e.innerText.trim())!;
      range.selectNodeContents(e);
      return [s, Math.round(range.getBoundingClientRect().x - e.closest('.requests')!.getBoundingClientRect().x)];
    }));
    for (const [s, x] of under) assert.equal(x, lines[0]!.title, `${s} starts at ${x}, titles at ${lines[0]!.title}`);
    // … and right under it.
    // (Its lines, without the room for its link's focus ring.)
    const [title, from] = (await Promise.all(['.card-title', '.card-from'].map((e) => page.locator(`.card-decision ${e}`).evaluate((el) => { const [r, s] = [el.getBoundingClientRect(), getComputedStyle(el)]; const top = parseFloat(s.paddingTop); return { y: r.y + top, height: r.height - top - parseFloat(s.paddingBottom) }; })))) as { y: number; height: number }[];
    assert.ok(Math.abs(from!.y - title!.y - title!.height) <= 2, `the job's name is ${from!.y - title!.y - title!.height} px under its question`);
    // A question is as wide as the card lets it be.
    const asked = (await page.locator('.card-decision .card-title').boundingBox())!;
    assert.ok(asked.width > 150, `the job's question has ${asked.width} px`);
    if (process.env.AH_UI_SHOTS) await page.screenshot({ path: join(process.env.AH_UI_SHOTS, `inbox-signs-${width}.png`) });
    await ctx.close();
  });
  test(`${width} wide: a session at work says so to a screen reader, though what's drawn is its ring and its time`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(width);
    const row = page.locator('.session-entry-link', { hasText: 'Tidy the logs' });
    assert.match(await row.ariaSnapshot(), /working\W+5m/);
    const dot = (await row.locator('.status-mark .dot').boundingBox())!;
    assert.ok(dot.width <= 1 && dot.height <= 1, 'the dot itself is not drawn');
    await ctx.close();
  });
  // (With the sidebar closed: beside it the page has no list, and its rows are sidebar-space.test.ts's.)
  test(`${width} wide: a row says itself what its session does, and the line over the lists how many`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(width, false, (state) => {
      const works = state.windows[1];
      Object.assign(works, { detail: '$ pnpm test --shard 2' });
      for (const [i, title] of ['Sort the photos', 'Name the icons'].entries())
        state.windows.push({ ...works, uid: `bbe90020${i}`, id: `@C${i}`, name: title, title, harnessId: `bbe90020${i}`, status: 'attention', busySince: null, turnSince: null, detail: null, reply: { role: 'assistant', text: 'All of them have one now.', at: now - 400 }, lastActive: now - 400 });
    }, false);
    const rows = page.locator('.inbox-lists .session-entry-link', { hasText: /Sort the photos|Name the icons/ });
    assert.equal(await rows.count(), 2);
    for (const row of await rows.all()) {
      const dot = (await row.locator('.status-mark .dot').boundingBox())!;
      assert.ok(dot.width >= 6 && dot.height >= 6, 'a dot: finished, and you haven’t seen it');
      assert.match(await row.ariaSnapshot(), /done/, 'a screen reader has it');
      assert.equal(await row.locator('.name').evaluate((e) => getComputedStyle(e).fontWeight), '600');
    }
    assert.deepEqual((await filterSays(page)).slice(0, 3), ['All', 'Working 1', 'Finished 2']);
    const [doing, quiet] = await Promise.all(['.sub .doing', '.sub'].map((s) => page.locator(`.session-entry-link:has(.doing) ${s}`).first().evaluate((e) => getComputedStyle(e).color)));
    assert.notEqual(doing, quiet, 'what one is doing reads a step stronger');
    if (process.env.AH_UI_SHOTS) await page.screenshot({ path: join(process.env.AH_UI_SHOTS, `inbox-less-${width}.png`) });
    await ctx.close();
  });
  test(`${width} wide: with nothing running the page's words and what to go on with are in its middle`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(width, true);
    assert.deepEqual(over(await words(page, '.mission-inbox')), []);
    const [state, main] = (await Promise.all(['.empty-state', '.mission-inbox'].map((s) => page.locator(s).first().boundingBox()))) as { x: number; width: number }[];
    const middle = (b: { x: number; width: number }) => b.x + b.width / 2;
    // (The page's own margins differ a little: its title hangs in from the edge.)
    assert.ok(Math.abs(middle(state!) - middle(main!)) <= 16, `its middle is at ${middle(state!)}, the page's at ${middle(main!)}`);
    assert.equal(await page.locator('.empty-recent .session-disc').count(), 3);
    assert.equal(await page.getByText('No one is at work.').count(), 0);
    await ctx.close();
  });
}
