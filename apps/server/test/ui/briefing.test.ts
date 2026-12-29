// A day's record, served by stand-ins over the built page. No real host or sessions.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser } from 'playwright-core';
import { build } from 'vite';
import { overHttp } from './overHttp.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const engines = [['Chromium', chromium, chrome], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()]] as const;
const browsers = new Map<string, Browser>();
let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
let made = '';
const date = new Date('2026-12-29T16:00:00Z');
const from = Date.parse('2026-12-29T00:00:00Z') / 1000;
const PROMPTS = [
  'Show me the plan before you touch the router',
  'Tighten the spacing on the narrow phone header and keep the back button at 44 px',
  'Message from Chief',
  'Add a regression test for the daylight saving boundary',
  'Rename the index migration before pushing the branch',
  'Trim the idle retry interval to thirty seconds',
  'Drop the old fallback once every browser passes',
];
const record = (n: number, turns = 1) => ({
  uid: `atlas-${n}`, title: n % 2 ? `Orbit ${n}` : `Atlas ${n}`, agent: n % 2 ? 'claude' : 'codex', project: n % 2 ? 'Orbit' : 'Atlas', ended: n === 1, available: true,
  turns: Array.from({ length: turns }, (_, i) => ({ id: n * 100 + i + 1, turn: turns - i, createdAt: from + 14 * 3600 + 40 * 60 - i * 600,
    promptExcerpt: PROMPTS[(n + i) % PROMPTS.length],
    changes: i === 1 ? { files: 3, insertions: 24, deletions: 6 } : i === 3 ? { files: 1, insertions: 12, deletions: 0 } : null,
  })),
});
type Recorded = ReturnType<typeof record>;

before(async () => {
  if (dist) return;
  dist = made = mkdtempSync(join(tmpdir(), 'ah-briefing-page-'));
  await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
});
after(async () => { for (const b of browsers.values()) await b.close(); if (made) rmSync(made, { recursive: true, force: true }); });

async function at(engine: (typeof engines)[number], { width = 1440, theme = 'light', sessions = [record(0, 7)], yesterday = [] as Recorded[], feature = true, start = 'briefing', needs = 0, now = date, hang = false } = {}) {
  const [name, type, path] = engine;
  if (!browsers.has(name)) browsers.set(name, withoutWorker(await type.launch({ executablePath: path })));
  const context = await browsers.get(name)!.newContext({ viewport: { width, height: 860 }, timezoneId: 'UTC', colorScheme: theme as 'light' | 'dark' });
  const page = await context.newPage();
  await page.clock.install({ time: now });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const base = fixture('state');
  const features = { ...base.features, briefing: feature ? 1 : 0 };
  const windows = Array.from({ length: needs }, (_, n) => ({ ...base.windows[0], uid: `orbit-needs-${n}`, title: `Orbit ${n}`, status: 'waiting', agent: 'claude', project: 'Orbit', detail: 'A question stays in the Inbox' }));
  const state = { ...base, features, windows, jobs: null, review: null, interruptions: null };
  let current: Recorded[] = sessions;
  let failNext = false;
  let hangNext = hang;
  let hold: { wait: Promise<void>; arrived: () => void; release: () => void } | null = null;
  const asked: string[] = [];
  await overHttp(page);
  await page.addInitScript(({ state, theme }) => {
    localStorage.setItem('ah.theme', theme);
    localStorage.setItem('ah.view', 'gui');
    window.EventSource = class extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor() { super(); setTimeout(() => { this.dispatchEvent(new Event('open')); this.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(state) })); }, 10); }
      close() { this.readyState = 2; }
    } as unknown as typeof EventSource;
  }, { state, theme });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    if (url.pathname === '/api/briefing') {
      asked.push(url.search);
      if (hold) {
        const currentHold = hold;
        hold = null;
        currentHold.arrived();
        await currentHold.wait;
      }
      if (hangNext) return new Promise(() => {});
      if (failNext) return route.fulfill({ status: 500, json: { error: 'Temporary failure' } });
      const reqFrom = Number(url.searchParams.get('from'));
      const list = reqFrom === from ? current : reqFrom === from - 86400 ? yesterday : [];
      return route.fulfill({ json: { from: reqFrom, to: Number(url.searchParams.get('to')), retention: { days: 7, turns: 50 }, sessions: list } });
    }
    const json = url.pathname.endsWith('/auth/status') ? fixture('auth-status') : url.pathname.endsWith('/state') ? state :
      url.pathname.endsWith('/capabilities') ? { ...fixture('capabilities'), features } : url.pathname.endsWith('/history') ? { items: [] } :
      url.pathname.endsWith('/prompts') ? [] : url.pathname.endsWith('/jobs') ? { jobs: [] } : url.pathname.endsWith('/spaces') ? { spaces: [], projects: [] } : { tasks: [], notes: [], snapshots: [], commits: [], prompts: [] };
    return route.fulfill({ json }).catch(() => {});
  });
  await page.goto(`https://ah.test/#${start === 'inbox' ? '' : start}`);
  if (start === 'briefing') await page.locator('.briefing-page').waitFor();
  if (start === 'briefing' && feature && !hang) await page.getByRole('button', { name: 'Yesterday', exact: true }).waitFor();
  return {
    page, asked,
    set: (s: Recorded[]) => { current = s; },
    setFail: (v: boolean) => { failNext = v; },
    setHang: (v: boolean) => { hangNext = v; },
    holdNext: () => {
      let arrived!: () => void;
      let release!: () => void;
      const inFlight = new Promise<void>((r) => { arrived = r; });
      const wait = new Promise<void>((r) => { release = r; });
      hold = { wait, arrived, release };
      return { inFlight, release };
    },
    end: async () => { assert.deepEqual(errors, []); await context.close(); },
  };
}

for (const engine of engines) describe(engine[0], { skip: !engine[2] || !existsSync(engine[2]) ? `no ${engine[0]}` : false }, () => {
  test('what needs you is one line to the whole Inbox; a forgotten session keeps its record without a false link', async () => {
    const { page, end } = await at(engine, { needs: 2, sessions: [{ ...record(0), title: 'Session no longer kept', available: false }] });
    assert.equal(await page.getByRole('link', { name: '2 need you', exact: true }).getAttribute('href'), '#all');
    assert.equal(await page.locator('.briefing-session a').count(), 0);
    assert.equal(await page.locator('.briefing-turn').count(), 1);
    assert.doesNotMatch(await page.locator('.briefing-page').innerText(), /A question stays in the Inbox/);
    await end();
  });

  test('newest five, disclosure, inline counts right after words, muted Message from lines; keyboard stops only on headings and N more', async () => {
    const withBlank = record(1, 7);
    withBlank.turns.splice(2, 0, { id: 9999, turn: 99, createdAt: from + 14 * 3600 + 25 * 60, promptExcerpt: '   ', changes: null });
    const { page, end } = await at(engine, { sessions: [withBlank, record(0)] });
    const group = page.getByRole('region', { name: 'Orbit 1' });
    assert.equal(await group.locator('.briefing-turn').count(), 5);
    assert.match(await group.innerText(), /Ended/);
    assert.doesNotMatch(await page.locator('.briefing-page').innerText(), /before start|Prompt not recorded|No words|0 files/i);
    assert.equal(await group.locator('.briefing-turn').first().locator('.briefing-changes').count(), 0, 'newest turn shows no count');
    assert.equal(await group.locator('.briefing-turn').nth(1).locator('.briefing-changes').innerText(), '· 3 files +24 −6');
    assert.equal(await group.locator('.briefing-turn').nth(3).locator('.briefing-changes').innerText(), '· 1 file +12');
    // Count stands right after the words (not pushed to the far edge at 1440px).
    const pBox = await group.locator('.briefing-turn').nth(1).locator('.briefing-prompt').boundingBox();
    const cBox = await group.locator('.briefing-turn').nth(1).locator('.briefing-changes').boundingBox();
    assert.ok(pBox && cBox && cBox.x - (pBox.x + pBox.width) < 32, `count too far from prompt: gap=${cBox && pBox ? cBox.x - (pBox.x + pBox.width) : 'none'}`);
    // "Message from …" lines stand in the muted color (same as time, quieter than a person's own words).
    const [msgColor, ownColor, mutedColor] = await group.evaluate((el) => {
      const prompts = [...el.querySelectorAll('.briefing-prompt')];
      const msg = prompts.find((p) => p.textContent?.startsWith('Message from '))!;
      const own = prompts.find((p) => !p.textContent?.startsWith('Message from '))!;
      const time = el.querySelector('time')!;
      return [getComputedStyle(msg).color, getComputedStyle(own).color, getComputedStyle(time).color];
    });
    assert.equal(msgColor, mutedColor, 'Message from line uses muted color');
    assert.notEqual(msgColor, ownColor, 'Message from line is quieter than person words');
    // Turn links stay pressable by pointer, but keyboard stops are only headings and "N more".
    assert.equal(await group.locator('.briefing-turn').first().getAttribute('tabindex'), '-1');
    const heading1 = group.locator('a.list-row-main');
    const moreBtn = group.getByRole('button', { name: '2 more' });
    const heading2 = page.getByRole('region', { name: 'Atlas 0' }).locator('a.list-row-main');
    await heading1.focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await moreBtn.evaluate((el) => el === document.activeElement), true, 'ArrowDown jumps from heading to 2 more');
    await page.keyboard.press('ArrowDown');
    assert.equal(await heading2.evaluate((el) => el === document.activeElement), true, 'ArrowDown jumps from 2 more to next heading');
    await moreBtn.click();
    assert.equal(await group.locator('.briefing-turn').count(), 7);
    await group.locator('.briefing-turn').first().click();
    assert.match(new URL(page.url()).hash, /atlas-1\?view=gui/);
    await end();
  });

  test('Back from a conversation restores day, unfolded sessions and scroll place; Read again keeps what is shown', async () => {
    const yesterday = Array.from({ length: 12 }, (_, n) => record(n, n === 0 ? 7 : 3));
    const { page, setFail, holdNext, end } = await at(engine, { sessions: [record(0, 2)], yesterday });
    await page.getByRole('button', { name: 'Yesterday', exact: true }).click();
    await page.getByRole('region', { name: 'Orbit 1', exact: true }).waitFor();
    const firstGroup = page.getByRole('region', { name: 'Atlas 0', exact: true });
    await firstGroup.getByRole('button', { name: '2 more' }).click();
    assert.equal(await firstGroup.locator('.briefing-turn').count(), 7);
    await page.locator('.briefing-page').evaluate((el) => { el.scrollTop = 260; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
    // Open a conversation, then go Back: day, unfolded rows and scroll position return.
    await page.getByRole('region', { name: 'Orbit 1', exact: true }).locator('.briefing-turn').first().click();
    await page.waitForFunction(() => location.hash.includes('atlas-1'));
    await page.goBack();
    await page.locator('.briefing-page').waitFor();
    assert.match(await page.locator('.page-head .tagline').innerText(), /December 28/);
    assert.equal(await page.getByRole('region', { name: 'Atlas 0', exact: true }).locator('.briefing-turn').count(), 7, 'unfolded session stays unfolded on Back');
    await page.waitForFunction(() => (document.querySelector('.briefing-page')?.scrollTop ?? 0) >= 240);
    // A failed refresh shows Read again without dropping the list; hold the retry answer and check the list stays visible while held.
    setFail(true);
    await page.clock.fastForward(30_001);
    await page.locator('.briefing-error').waitFor();
    assert.equal(await page.locator('.briefing-session').count(), 12, 'list stays visible on refresh failure');
    setFail(false);
    const held = holdNext();
    await page.getByRole('button', { name: 'Read again', exact: true }).click();
    await held.inFlight;
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.locator('.briefing-session').count(), 12, 'Read again keeps shown list while the second read is held');
    held.release();
    await page.waitForFunction(() => !document.querySelector('.briefing-error'));
    assert.equal(await page.locator('.briefing-session').count(), 12);
    await end();
  });

  test('a read that never answers times out and shows the error line', async () => {
    const { page, setHang, end } = await at(engine, { hang: true });
    await page.clock.fastForward(15_001);
    await page.locator('.briefing-error').waitFor();
    assert.match(await page.locator('.briefing-error').innerText(), /Couldn’t read Briefing/);
    setHang(false);
    await page.getByRole('button', { name: 'Read again', exact: true }).click();
    await page.getByRole('region', { name: 'Atlas 0', exact: true }).waitFor();
    await end();
  });

  test('the day stands still while numbers, title and Ended fill in; new turns wait behind a new line, and retention shows only before the window', async () => {
    const { page, asked, set, end } = await at(engine);
    assert.equal(await page.locator('.briefing-note').count(), 0, 'no retention note on today');
    const updatedAtlas = record(0, 7);
    updatedAtlas.title = 'Atlas renamed';
    updatedAtlas.ended = true;
    updatedAtlas.turns[0].changes = { files: 2, insertions: 15, deletions: 1 };
    set([record(1), updatedAtlas]);
    await page.clock.fastForward(30_001);
    await page.getByRole('button', { name: '1 new', exact: true }).waitFor();
    assert.deepEqual(await page.locator('.briefing-session').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label'))), ['Atlas renamed']);
    const atlasGroup = page.getByRole('region', { name: 'Atlas renamed' });
    assert.match(await atlasGroup.innerText(), /Ended/);
    assert.equal(await atlasGroup.locator('.briefing-turn').first().locator('.briefing-changes').innerText(), '· 2 files +15 −1');
    await page.getByRole('button', { name: '1 new', exact: true }).click();
    assert.deepEqual(await page.locator('.briefing-session').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label'))), ['Orbit 1', 'Atlas renamed']);
    await page.getByRole('button', { name: 'Yesterday', exact: true }).click();
    await page.getByText('Nothing recorded this day.', { exact: true }).waitFor();
    assert.equal(await page.locator('.briefing-note').count(), 0, 'no retention note within 7 days');
    const params = new URLSearchParams(asked.at(-1));
    assert.equal(Number(params.get('from')), from - 86400);
    assert.equal(Number(params.get('to')), from);
    // Step back past the 7-day retention window: one plain line appears.
    for (let step = 0; step < 7; step++) {
      await page.getByRole('button', { name: 'Previous day', exact: true }).click();
      await page.waitForFunction((want) => !document.querySelector('.briefing-page .hint')?.textContent?.includes('Reading') && document.querySelectorAll('.briefing-note').length === want, step === 6 ? 1 : 0);
    }
    assert.match(await page.locator('.briefing-note').innerText(), /7 days.*50 turns/);
    await end();
  });

  test('left open over midnight on Today: shows the date while still open, and moves to the new day on return', async () => {
    const { page, asked, end } = await at(engine, { now: new Date('2026-12-29T23:59:45Z') });
    assert.equal(await page.locator('.page-head .tagline').innerText(), 'Today');
    // Clock crosses midnight while still visible: keeps Dec 29's list, but says the date instead of "Today".
    await page.clock.fastForward(30_001);
    await page.waitForFunction(() => document.querySelector('.page-head .tagline')?.textContent !== 'Today');
    assert.match(await page.locator('.page-head .tagline').innerText(), /December 29/);
    assert.equal(await page.locator('.briefing-session').count(), 1);
    // Coming back to the tab (visibilitychange) moves to the new day (Dec 30) and asks for it.
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(() => document.querySelector('.page-head .tagline')?.textContent === 'Today');
    await page.getByText('Nothing yet today.', { exact: true }).waitFor();
    const params = new URLSearchParams(asked.at(-1));
    assert.equal(Number(params.get('from')), from + 86400);
    assert.equal(Number(params.get('to')), from + 2 * 86400);
    await end();
  });

  for (const width of [393, 1440]) test(`${width}: hidden without the feature; cold Inbox never asks for Briefing, and Inbox is first`, async () => {
    const { page, asked, end } = await at(engine, { width, feature: false, start: 'inbox' });
    const nav = page.locator(width < 500 ? '.tabbar' : '.side-nav');
    // With the state: until it's here the sidebar shows every page.
    await page.locator('h1.page-title', { hasText: 'Inbox' }).waitFor();
    assert.equal(await nav.getByRole('button', { name: 'Briefing', exact: true }).count(), 0);
    assert.deepEqual(asked, []);
    assert.match(await nav.locator('button').first().innerText(), /Inbox/);
    await end();
  });

  if (engine[0] === 'Chromium') for (const width of [393, 1440]) for (const theme of ['light', 'dark']) for (const count of [0, 1, 12]) test(`picture: ${width}, ${theme}, ${count} sessions`, async () => {
    const { page, end } = await at(engine, { width, theme, sessions: Array.from({ length: count }, (_, n) => record(n, n === 0 ? 7 : n === 1 ? 3 : 2)) });
    assert.equal(await page.locator('.briefing-session').count(), count);
    if (!count) await page.getByText('Nothing yet today.', { exact: true }).waitFor();
    else {
      // Heading subtitle must stay visible (not collapsed in narrow column flex) and its mark aligns with the turn rows.
      const subBox = await page.locator('.briefing-session .list-row-sub').first().boundingBox();
      assert.ok(subBox && subBox.height >= 12, `session subtitle collapsed at ${width}px`);
      const leadBox = await page.locator('.briefing-session .list-row-lead').first().boundingBox();
      const timeBox = await page.locator('.briefing-session .briefing-turn time').first().boundingBox();
      assert.ok(leadBox && timeBox && Math.abs(leadBox.x - timeBox.x) <= 2, `session mark misaligned with turn time at ${width}px: ${leadBox?.x} vs ${timeBox?.x}`);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const nav = page.locator(width < 500 ? '.tabbar' : '.side-nav');
    assert.deepEqual((await nav.locator(':scope > button').allTextContents()).slice(0, 2).map((s) => s.trim()), ['Inbox', 'Briefing']);
    await page.addStyleTag({ content: '.side-host { visibility: hidden !important; }' });
    await page.evaluate(() => document.fonts.ready);
    if (process.env.AH_BRIEFING_SHOTS) {
      mkdirSync(process.env.AH_BRIEFING_SHOTS, { recursive: true });
      await page.screenshot({ path: join(process.env.AH_BRIEFING_SHOTS, `${width}-${theme}-${count}.png`) });
    }
    await end();
  });
});
