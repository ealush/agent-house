// A link in what needs you opens its page, on a computer and on a phone, and does nothing else: no answer, no row
// opened, the keyboard where it was (web/Coded.tsx, web/links.ts, web/pressAnswers.ts).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const executablePath = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const skip = executablePath ? false : 'no Chromium here';
/** AH_LINK_SHOTS=<folder>: the pictures for a pull request. */
const SHOTS = process.env.AH_LINK_SHOTS;

let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
let browser: Browser;
before(async () => {
  if (skip) return;
  if (!dist) {
    dist = mkdtempSync(join(tmpdir(), 'ah-links-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const now = Math.floor(Date.now() / 1000);
const NOTES = 'https://orbit.example/notes/12';
const DRAFT = 'https://orbit.example/artifact/HnSJQWAXegQAzbAYmA0123456789?from=atlas';
const DRAFT_READS = 'orbit.example/artifact/HnSJQWAXegQAzbAYm…';
/** Long enough to be cut at 600 signs, in the middle of its last link. */
const BODY = `The draft is at ${DRAFT}. In code it stays as it is: \`curl https://orbit.example/raw\`.\n${'It says what changed, and for whom. '.repeat(13)}`.slice(0, 580) + ` ${NOTES}/a-page-with-a-long-name (the older one).`;
const OPTIONS = [{ label: 'Yes, publish it' }, { label: `Not yet, see ${NOTES}` }];

function state() {
  const s = fixture('state');
  const one = s.windows[0];
  Object.assign(s, { review: null, interruptions: null, history: [], hostname: 'studio' });
  s.jobs = { next: [], running: [], uncertain: [], waiting: [{ id: 'j', runId: 'r', name: 'Nightly', title: `Publish ${NOTES}?`, body: BODY, askedAt: now, options: ['Publish', 'Not yet'], freeText: true }] };
  s.notices = { open: [{ id: 'n', text: `The page is up: ${NOTES}.`, level: 'info', at: now, from: null }], count: 1 };
  s.windows = [{
    ...one, uid: 'bbe90020', id: '@20', name: 'Release notes', title: 'Release notes', agent: 'claude', launch: 'claude', feed: 'claude', harnessId: 'bbe90020', status: 'waiting', limit: null, queued: 0, unsent: 0, draft: null,
    supervision: null, pinned: false, lastActive: now - 60, busySince: null, turnSince: now - 300, askId: 'ask', answerable: true, ask: { kind: 'choice', text: 'Which?', dialog: { question: `Is ${DRAFT} the one to publish?`, multiSelect: false, options: OPTIONS, total: 1, answered: 0 } },
  }];
  // Two that ask are open: the job's question is a line then.
  s.windows.push({ ...s.windows[0], uid: 'bbe90021', id: '@21', name: 'Later', title: 'Later', harnessId: 'bbe90021', lastActive: now - 30, askId: 'later', ask: { ...s.windows[0].ask, dialog: { ...s.windows[0].ask.dialog, question: 'Shall it wait?', options: [{ label: 'Yes' }, { label: 'No' }] } } });
  return s;
}

async function open(options: BrowserContextOptions, theme: 'light' | 'dark' = 'light') {
  const ctx = await browser.newContext({ ...options, colorScheme: theme });
  const page = await ctx.newPage();
  await overHttp(page);
  page.setDefaultTimeout(8000);
  const sent: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((theme) => {
    localStorage.setItem('ah.theme', theme);
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        if (!url.includes('/feed/')) setTimeout(async () => this.dispatchEvent(new MessageEvent('state', { data: await (await fetch('/api/state')).text() })), 10);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, theme);
  await ctx.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.fulfill({ contentType: 'text/html', body: 'There' });
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (route.request().method() === 'POST' && /\/(choose|answer|decide|dismiss|questions?|send)$/.test(api)) sent.push(api);
    return route.fulfill({ json: api.endsWith('/state') ? state() : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : /\/(projects|commands|files|chats|worktrees|subscriptions|queue)$/.test(api) ? [] : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
  });
  await page.goto('https://ah.test/');
  await page.locator('.card-decision, .need-line').first().waitFor();
  await page.waitForTimeout(900);
  return { ctx, page, sent, errors };
}

/** Opens each card that needs you: more than one can stand open. */
async function openAll(page: Page) {
  for (let line = page.locator('.need-line').first(); await line.count(); ) await line.click();
  await page.waitForTimeout(700);
}

const DEVICES: Array<[string, BrowserContextOptions, (l: Locator) => Promise<void>]> = [
  ['desktop', { viewport: { width: 1440, height: 1000 } }, (l) => l.click()],
  ['phone', { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }, (l) => l.tap()],
];

for (const [device, options, press] of DEVICES) {
  test(`${device}: a link in a question, its text, a notice or an agent's question opens its page, and nothing else happens`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, sent, errors } = await open(options);
    assert.equal(await page.locator('.need-line').count(), 1, 'two cards open, one line');
    assert.equal(await page.locator('.need-line a').count(), 0, 'a line opens its card, wherever it is pressed');
    await openAll(page);
    const card = page.locator('.card-decision');
    // What you're writing, half way.
    const mine = card.getByRole('textbox');
    await mine.fill('Only the se');
    await mine.focus();
    const places: Array<[string, Locator, string, string]> = [
      ['the title', card.locator('.card-title a'), NOTES, 'orbit.example/notes/12'],
      ['its text', card.locator('.decision-body a').first(), DRAFT, DRAFT_READS],
      ['a notice', page.locator('.notice a'), NOTES, 'orbit.example/notes/12'],
      ["the agent's question", page.locator('.ask-question legend a').first(), DRAFT, DRAFT_READS],
    ];
    for (const [where, link, url, reads] of places) {
      assert.equal(await link.innerText(), reads, `${where}: it says where it goes`);
      const opens = ctx.waitForEvent('page');
      await press(link);
      const there = await opens;
      await there.waitForLoadState();
      assert.equal(there.url(), url, where);
      assert.equal(await there.evaluate(() => window.opener), null, `${where}: that page can't reach this one`);
      await there.close();
      assert.ok(await mine.evaluate((el) => el === document.activeElement), `${where}: the keyboard is still in the box`);
    }
    // Who had the keyboard nowhere has it nowhere, and no digit answers.
    await mine.blur();
    for (const [where, link] of places) {
      const opens = ctx.waitForEvent('page');
      await press(link);
      await (await opens).close();
      await page.keyboard.press('1');
      assert.ok(await page.evaluate(() => document.activeElement === document.body), `${where}: the keyboard went nowhere`);
    }
    assert.deepEqual(sent, [], 'nothing was answered');
    assert.equal(new URL(page.url()).hash, '', 'nor a session opened');
    assert.equal(await mine.inputValue(), 'Only the se');
    // Where a press answers, and in code, an address is words.
    assert.equal(await page.locator('.ask-row a, .ask-option a, code a').count(), 0);
    assert.match(await page.locator('.ask-row').nth(1).innerText(), /see https:\/\/orbit\.example\/notes\/12/);
    // Cut at 600 signs it ends before the link there, and has it once it's all shown.
    assert.equal(await card.locator('.decision-body a').count(), 1);
    await press(card.getByRole('button', { name: 'Show all' }));
    assert.deepEqual(await card.locator('.decision-body a').evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href)), [DRAFT, `${NOTES}/a-page-with-a-long-name`]);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('by keyboard: Tab goes from a question to its link, and Enter opens it and answers nothing', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(DEVICES[0][1]);
  await openAll(page);
  await page.locator('.card-decision .card-title').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLAnchorElement).href), NOTES);
  const opens = ctx.waitForEvent('page');
  await page.keyboard.press('Enter');
  assert.equal((await opens).url(), NOTES);
  assert.deepEqual(sent, []);
  await ctx.close();
});

test('pictures', { skip: SHOTS ? false : 'only for a pull request' }, async () => {
  for (const [device, options] of DEVICES)
    for (const theme of ['light', 'dark'] as const) {
      const { ctx, page } = await open(options, theme);
      await openAll(page);
      await page.screenshot({ path: join(SHOTS!, `${device}-${theme}.png`) });
      await ctx.close();
    }
});
