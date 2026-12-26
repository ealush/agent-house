// The keyboard is taken to an answer by the keyboard, or by a click that gave it (web/pressAnswers.ts). A mouse that only
// came down on one (slid off, another button, a drag called off) gives nothing, and the words you go on typing are
// still the message's: their first space or Enter used to press that answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(root, '../../packages/protocol/fixtures', `${name}.json`), 'utf8'));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
const ENGINES = [['Chromium', chromium, chrome], ['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()]] as const;

let dist = process.env.AH_UI_DIST ? resolve(root, process.env.AH_UI_DIST) : '';
const open_ = new Map<string, Browser>();
before(async () => {
  if (dist) return;
  dist = mkdtempSync(join(tmpdir(), 'ah-press-'));
  await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
});
after(async () => {
  for (const b of open_.values()) await b.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});
const engineOf = async (name: string) => {
  const [, engine, executablePath] = ENGINES.find((e) => e[0] === name)!;
  if (!open_.has(name)) open_.set(name, withoutWorker(await engine.launch({ executablePath })));
  return open_.get(name)!;
};

type Status = 'waiting' | 'busy' | 'idle';
type Change = { sessions?: Record<string, Status>; decision?: string; notices?: string[]; approve?: boolean; pick?: boolean };
const now = Math.floor(Date.now() / 1000);
const ANSWERS = [{ key: '1', label: 'Yes' }, { key: '2', label: "Yes, and don't ask again for ./keys commands" }, { key: '3', label: 'No, and tell Claude what to do differently (esc)' }];
const OPTIONS = [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }];

function stateOf(c: Change) {
  const state = fixture('state');
  const one = state.windows[0];
  Object.assign(state, { review: null, interruptions: null, history: [] });
  state.jobs = c.decision ? { next: [], running: [], uncertain: [], waiting: [{ id: 'j', runId: 'r', name: 'Nightly', title: c.decision, body: 'It would go out.', askedAt: now, options: ['Deploy', 'Skip'], freeText: true }] } : null;
  state.notices = c.notices?.length ? { open: c.notices.map((text, i) => ({ id: text, text, level: 'info', at: now - i, from: null })), count: c.notices.length } : null;
  const ask = c.approve ? { kind: 'approval', text: 'May I go on?' } : c.pick ? { kind: 'choice', text: 'Which?', dialog: { question: 'Which of these?', multiSelect: true, options: OPTIONS, total: 1, answered: 0 } }
    : { kind: 'command', text: 'Bash command\n\n  ./keys/rotate.sh\n  Rotate the keys\n\nDo you want to proceed?', options: ANSWERS };
  state.windows = Object.entries(c.sessions ?? { A: 'waiting' }).map(([name, status], i) => ({
    ...one, uid: `bbe9002${i}`, id: `@2${i}`, name, title: name, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: `bbe9002${i}`, status, limit: null,
    queued: 0, unsent: 0, draft: null, supervision: null, pinned: false, lastActive: now - 60 * (i + 1), busySince: status === 'busy' ? now - 5 : null, turnSince: status === 'idle' ? null : now - 300,
    askId: status === 'waiting' ? `ask-${name}` : null, answerable: status === 'waiting', ask: status === 'waiting' ? ask : null,
  }));
  return state;
}
const said = (seq: number, role: string, text: string) => ({ seq, id: String(seq), role, step: 'message', at: now - 700 + seq, parts: [{ type: 'text', text }] });
const FEED = { type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: Array.from({ length: 16 }, (_, i) => said(i + 1, i % 2 ? 'assistant' : 'user', 'Enough words here to take a line or two, on a phone at least. '.repeat(2))) };

/** `refuses`: the host takes no answer. */
async function open(engine: string, first: Change, at: string, wait: string, view = 'gui', refuses = false) {
  const ctx = await (await engineOf(engine)).newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const sent: string[] = [];
  await page.addInitScript(({ feed, view }) => {
    localStorage.setItem('ah.view', view);
    class Events extends EventTarget {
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
    }
    window.EventSource = Events as unknown as typeof EventSource;
  }, { feed: FEED, view });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    const answers = route.request().method() === 'POST' && /\/(choose|answer|decide|dismiss|questions?)$/.test(api);
    if (answers) sent.push(api.split('/').at(-1)!);
    if (answers && refuses) return route.fulfill({ status: 500, json: { error: 'It went wrong' } });
    return route.fulfill({ json: api.endsWith('/state') ? stateOf(first) : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/draft') ? { text: '', device: null, rev: 1, at: now } : /\/(projects|commands|files|chats|worktrees|complete|subscriptions|queue)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
  });
  await page.goto(`https://ah.test/${at}`);
  await page.locator(wait).first().waitFor();
  await page.waitForTimeout(900);
  return { ctx, page, sent };
}
/** What has the keyboard, and whether a key pressed an answer. */
const watch = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { byKey: string[]; had: Element | null };
  Object.assign(w, { byKey: [], had: document.activeElement });
  addEventListener('click', (e) => e.detail === 0 && w.byKey.push((e.target as HTMLElement).innerText || (e.target as HTMLElement).tagName), true);
});
const kept = (page: Page) => page.evaluate(() => { const w = window as unknown as { byKey: string[]; had: Element | null }; return { byKey: w.byKey, same: document.activeElement === w.had, on: `${document.activeElement?.tagName}.${document.activeElement?.className}` }; });

/** Whether the trust box is ticked, where there is one. */
const ticks = (page: Page) => page.evaluate(() => document.querySelector<HTMLInputElement>('.ns-trust input')?.checked);

const WAYS: Array<[string, (page: Page, x: number, y: number) => Promise<void>]> = [
  ['slid off', async (page, x, y) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 6, y - 120, { steps: 4 }); await page.mouse.up(); }],
  ['pressed by the right button', async (page, x, y) => page.mouse.click(x, y, { button: 'right' })],
  ['pressed by the middle button', async (page, x, y) => page.mouse.click(x, y, { button: 'middle' })],
  ['a drag called off', async (page, x, y) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y + 4, { steps: 4 });
    await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerType: 'mouse' })));
    await page.mouse.move(x + 6, y - 120, { steps: 2 });
    await page.mouse.up();
  }],
];
const MESSAGE = '.composer textarea';
/** Each place with answers, and what you write in there, if there's anything. */
const PLACES: Array<[what: string, state: Change, at: string, answer: string, write: string | null, view?: string]> = [
  ['a session', {}, '#bbe90020', '.gui .approval .ask-option', MESSAGE],
  ['a session, Approve or Deny', { approve: true }, '#bbe90020', '.gui .approval .btn', MESSAGE],
  ['the Inbox', {}, '', '.need-open .ask-option', null],
  ['a decision', { sessions: { A: 'busy' }, decision: 'Deploy?' }, '', '.need-open .card-decision .ask-option', '.need-open .card-decision textarea, .need-open .card-decision input'],
  ['the notices', { sessions: { A: 'busy' }, notices: ['The build is green', 'The notes are drafted'] }, '', '.notices-clear', null],
  ['the bar under the terminal', {}, '#bbe90020', '.ask-banner .ask-option', null, 'terminal'],
  ['the trust checkbox', { sessions: { A: 'busy' } }, '#new', '.ns-trust input', 'textarea'],
];
for (const [name, , path] of ENGINES) for (const [what, state, at, answer, write, view] of PLACES) test(`${name}, ${what}: a press that gave nothing leaves the keyboard where it was`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, state, at, answer, view);
  const box = page.locator(write ?? 'nothing').first();
  let says = '';
  if (write) {
    await box.click();
    await page.keyboard.type('Then we tag it');
    // In the middle of its words: the caret stays there too.
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  }
  for (const [way, press] of WAYS) {
    const r = (await page.locator(answer).first().boundingBox())!;
    await watch(page);
    const ticked = await ticks(page);
    await press(page, r.x + r.width / 2, r.y + r.height / 2);
    await page.waitForTimeout(700);
    await page.keyboard.type(' so', { delay: 20 });
    if (write) says += ' so';
    await page.waitForTimeout(80);
    const after = await kept(page);
    assert.deepEqual(after.byKey, [], `${way}: a key pressed it`);
    assert.ok(after.same, `${way}: the keyboard went to ${after.on}`);
    if (write) assert.equal(await box.inputValue(), `Then we ta${says}g it`, way);
    assert.deepEqual(sent, [], way);
    assert.equal(await ticks(page), ticked, way);
  }
  // Its words: nothing is pressed there, and a digit in what you go on writing is a digit.
  const words = await page.evaluate((answer) => {
    const card = document.querySelector(answer)!.closest('.need-open, .ask-banner, .approval, .ns-trust, section[aria-label="Notices"]')!;
    const el = [...card.querySelectorAll('.ask-asked, .ask-desc, .card-kind, .decision-body, .notice p, .ns-trust-says > span')].find((e) => e.getBoundingClientRect().height > 8)!;
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    return { x: r.x, y: r.y + r.height / 2, w: r.width, says: el.textContent!.trim() };
  }, answer);
  if (!at.includes('new')) {
    await watch(page);
    await page.mouse.click(words.x + 12, words.y);
    await page.waitForTimeout(500);
    await page.keyboard.type(' 2', { delay: 20 });
    if (write) says += ' 2';
    await page.waitForTimeout(80);
    const after = await kept(page);
    assert.deepEqual([after.byKey, sent], [[], []], 'a digit after a press on its words');
    assert.ok(after.same, `its words: the keyboard went to ${after.on}`);
    if (write) assert.equal(await box.inputValue(), `Then we ta${says}g it`);
    // They can be selected.
    await page.mouse.move(words.x + 1, words.y);
    await page.mouse.down();
    await page.mouse.move(words.x + words.w + 2, words.y, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(50);
    assert.equal((await page.evaluate(() => getSelection()!.toString())).trim(), words.says);
    await page.keyboard.type('2');
    await page.waitForTimeout(80);
    assert.deepEqual([(await kept(page)).byKey, sent], [[], []], 'a digit after selecting its words');
    if (write) await box.click();
  }
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  // (In a decision's own field it sends the words you wrote there.)
  const own = !!write?.includes('.card-decision');
  assert.deepEqual([...new Set((await kept(page)).byKey)], own ? ['Answer'] : [], 'Enter');
  assert.deepEqual(sent, own ? ['decide'] : [], 'Enter');
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}: what the keyboard and a click do with answers is as it was`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  // By Tab, the arrows and a digit; the ring is there for them, and not for a press.
  {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option');
    await page.evaluate(() => (document.querySelector('.gui .ask-panel') as HTMLElement).focus());
    await page.keyboard.press('ArrowDown');
    const ring = () => page.evaluate(() => [document.activeElement?.className.includes('ask-option'), getComputedStyle(document.activeElement!).outlineStyle]);
    assert.deepEqual(await ring(), [true, 'solid'], 'an arrow lands on an answer, with its ring');
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(700);
    await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    assert.deepEqual(sent, ['choose'], 'Space gives it');
    await ctx.close();
  }
  // A click still gives the answer; in a form, the keyboard goes on from what was picked, without a ring.
  {
    const { ctx, page, sent } = await open(name, { pick: true }, '#bbe90020', '.gui .approval .ask-row');
    await page.locator('.gui .ask-row').nth(1).click();
    const on = await page.evaluate(() => [document.activeElement?.closest('.ask-panel') !== null, getComputedStyle(document.activeElement!).outlineStyle]);
    assert.deepEqual(on, [true, 'none']);
    await page.waitForTimeout(700);
    await page.keyboard.press('1');
    assert.deepEqual(await page.locator('.gui .ask-row').evaluateAll((all) => all.map((e) => e.getAttribute('aria-checked') ?? '')).then((a) => a.slice(0, 3)), ['true', 'true', 'false'], 'its keys go on');
    assert.deepEqual(sent, []);
    await ctx.close();
  }
  // A screen reader presses with no mouse at all.
  {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option');
    await page.evaluate(() => (document.querySelector('.gui .ask-option') as HTMLElement).click());
    await page.waitForTimeout(150);
    assert.deepEqual(sent, ['choose']);
    await ctx.close();
  }
  // The host didn't take the answer you clicked while you were writing: the next space is the message's, not that answer again.
  {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option', 'gui', true);
    await page.locator(MESSAGE).first().click();
    await page.keyboard.type('Then');
    await page.locator('.gui .ask-option').first().click();
    await page.waitForTimeout(700);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    await page.keyboard.type(' tag it', { delay: 20 });
    await page.waitForTimeout(150);
    assert.deepEqual(sent, ['choose'], 'sent once');
    assert.equal(await page.locator(MESSAGE).first().inputValue(), 'Then tag it');
    await ctx.close();
  }
});
