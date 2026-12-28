// The keyboard is taken to an answer by the keyboard, or by a click that gave it (web/pressAnswers.ts). A mouse that only
// came down on one (slid off, another button, a drag called off) gives nothing, and the words you go on typing are
// still the message's: their first space or Enter used to press that answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit, type Browser, type Locator, type Page } from 'playwright-core';
import { build } from 'vite';
import { withoutWorker } from './withoutWorker.ts';
import { stood } from './stood.ts';
import { overHttp } from './overHttp.ts';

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
type Change = { sessions?: Record<string, Status>; decision?: string; notices?: string[]; /** The session its notices are from. */ from?: string; approve?: boolean; pick?: boolean; one?: boolean; /** Its answers have letters. */ lettered?: boolean; /** A list without numbers, of more than nine. */ long?: boolean; chat?: boolean };
const now = Math.floor(Date.now() / 1000);
const ANSWERS = [{ key: '1', label: 'Yes' }, { key: '2', label: "Yes, and don't ask again for ./keys commands" }, { key: '3', label: 'No, and tell Claude what to do differently (esc)' }];
/** Codex's, whose answers have letters. */
const LETTERED = [{ key: 'y', label: 'Yes, proceed' }, { key: 'p', label: "Yes, and don't ask again for commands that start with `./keys`" }, { key: 'a', label: 'Always allow' }, { key: 'n', label: 'No, use something else' }, { key: 'esc', label: 'No, and tell Codex what to do differently' }];
const LONGER = Array.from({ length: 11 }, (_, i) => ({ key: `nav:${i}`, label: `Harbour ${i + 1}` }));
const OPTIONS = [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }];

function stateOf(c: Change) {
  const state = fixture('state');
  const one = state.windows[0];
  Object.assign(state, { review: null, interruptions: null, history: [] });
  state.jobs = c.decision ? { next: [], running: [], uncertain: [], waiting: [{ id: 'j', runId: 'r', name: 'Nightly', title: c.decision, body: 'It would go out.', askedAt: now, options: ['Deploy', 'Skip'], freeText: true }] } : null;
  state.notices = c.notices?.length ? { open: c.notices.map((text, i) => ({ id: text, text, level: 'info', at: now - i, from: c.from ? { uid: c.from, title: 'B', agent: 'claude' } : null })), count: c.notices.length } : null;
  const ask = c.approve ? { kind: 'approval', text: 'May I go on?' } : c.one ? { kind: 'choice', text: 'Which?', dialog: { question: 'Which key?', multiSelect: false, options: OPTIONS, total: 1, answered: 0 } } : c.pick ? { kind: 'choice', text: 'Which?', dialog: { question: 'Which of these?', multiSelect: true, options: OPTIONS, total: 1, answered: 0 } }
    : { kind: 'command', text: 'Bash command\n\n  ./keys/rotate.sh\n  Rotate the keys\n\nDo you want to proceed?', options: c.long ? LONGER : c.lettered ? LETTERED : ANSWERS };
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
async function open(engine: string, first: Change, at: string, wait: string, view = 'gui', refuses = false, touch = false) {
  const ctx = await (await engineOf(engine)).newContext({ viewport: { width: 1440, height: 900 }, hasTouch: touch });
  const page = await ctx.newPage();
  await overHttp(page);
  page.setDefaultTimeout(8000);
  const sent: string[] = [];
  await page.addInitScript(({ feed, view, chat }) => {
    localStorage.setItem('ah.view', view);
    if (chat) localStorage.setItem('ah.panel', 'chat');
    const live: Events[] = [];
    class Events extends EventTarget {
      static CLOSED = 2;
      readyState = 1;
      constructor(url: string) {
        super();
        const talk = url.includes('/feed/');
        if (!talk) live.push(this);
        setTimeout(async () => {
          this.dispatchEvent(new Event('open'));
          this.dispatchEvent(new MessageEvent(talk ? 'snapshot' : 'state', { data: talk ? JSON.stringify(feed) : told(await (await fetch('/api/state')).json()) }));
        }, 10);
      }
      close() { this.readyState = 2; }
    }
    window.EventSource = Events as unknown as typeof EventSource;
    // As the host sends a command its hook told of: which of the rows is the command, and so which are words about it.
    const told = (state: { windows: Array<{ ask?: { kind: string; text: string } | null; detail?: string | null }> }) => {
      for (const w of state.windows) {
        const rows = w.ask?.kind === 'command' ? /^Bash command\n\n([^]*?)\n\nDo you/.exec(w.ask.text)?.[1].split('\n').map((l) => l.trim()) : null;
        if (rows) w.detail = `$ ${(rows.length === 2 ? rows.slice(0, 1) : rows).join('\n')}`;
      }
      return JSON.stringify(state);
    };
    // What the host says next.
    (window as any).says = (state: any) => live.forEach((e) => e.dispatchEvent(new MessageEvent('state', { data: told(state) })));
  }, { feed: FEED, view, chat: first.chat });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    const answers = route.request().method() === 'POST' && /\/(choose|answer|decide|dismiss|questions?|send|chat)$/.test(api);
    if (answers) sent.push(api.split('/').at(-1)!);
    if (answers && refuses) return route.fulfill({ status: 500, json: { error: 'It went wrong' } });
    if (api.endsWith('/chat')) return route.fulfill({ json: answers ? { message: { role: 'assistant', text: 'So it is.', at: now }, followups: [] } : { messages: [{ id: 1, role: 'user', text: 'Is it safe?', at: now - 60 }, { id: 2, role: 'assistant', text: 'Rotate the keys first.', at: now - 50 }], subscriptionId: null } });
    if (first.chat && api.endsWith('/subscriptions')) return route.fulfill({ json: [{ id: 's', name: 'Studio', baseUrl: '', model: 'm', hasKey: true, keyHint: '', isDefault: true, envName: '' }] });
    return route.fulfill({ json: api.endsWith('/state') ? stateOf(first) : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/draft') ? { text: '', device: null, rev: 1, at: now } : /\/(projects|commands|files|chats|worktrees|complete|subscriptions|queue)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
  });
  await page.goto(`https://ah.test/${at}`);
  // (The side chat shows a message's buttons once you're over it.)
  await page.locator(wait).first().waitFor({ state: 'attached' });
  await page.waitForTimeout(900);
  return { ctx, page, sent };
}
/** What has the keyboard, and whether a key pressed an answer. */
const watch = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { byKey: string[]; had: Element | null };
  Object.assign(w, { byKey: [], had: document.activeElement, kept: [] });
  // A space nobody took scrolls the page.
  addEventListener('keydown', (e) => e.key === ' ' && e.defaultPrevented && (w as any).kept.push((e.target as HTMLElement).className));
  addEventListener('click', (e) => e.detail === 0 && w.byKey.push((e.target as HTMLElement).innerText || (e.target as HTMLElement).tagName), true);
});
const kept = (page: Page) => page.evaluate(() => { const w = window as unknown as { byKey: string[]; had: Element | null }; return { byKey: w.byKey, taken: (w as any).kept as string[], nowhere: w.had === document.body, same: document.activeElement === w.had, on: document.activeElement?.outerHTML.slice(0, 160), was: w.had?.outerHTML.slice(0, 160) }; });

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
  ['a question', { one: true }, '#bbe90020', '.gui .approval .ask-row', MESSAGE],
  ['a question with several answers', { pick: true }, '#bbe90020', '.gui .approval .ask-row', MESSAGE],
  ['the Inbox', {}, '', '.need-open .ask-option', null],
  ['a decision', { sessions: { A: 'busy' }, decision: 'Deploy?' }, '', '.need-open .card-decision .ask-option', '.need-open .card-decision textarea, .need-open .card-decision input'],
  ['the notices', { sessions: { A: 'busy' }, notices: ['The build is green', 'The notes are drafted'] }, '', '.notices-clear', null],
  ['the bar under the terminal', {}, '#bbe90020', '.ask-banner .ask-option', null, 'terminal'],
  ['the trust checkbox', { sessions: { A: 'busy' } }, '#new', '.ns-trust input', 'textarea'],
  ['a session, writing in its side chat', { chat: true }, '#bbe90020', '.gui .approval .ask-option', '.sidechat-field textarea'],
  ['the side chat’s own “Send to session”', { sessions: { A: 'busy' }, chat: true }, '#bbe90020', '.sidechat-msg.assistant .msg-actions .btn:last-child', '.sidechat-field textarea'],
];
/**
 * One press of the mouse, or of a finger, on an answer that has stood still. Not `click()` or `tap()`: when that has to try again it scrolls the page and
 * presses at once, on what has just moved, which gives no answer (web/still.ts).
 */
const clicks = async (page: Page, answer: Locator, finger = false) => {
  await stood(answer);
  const r = (await answer.boundingBox())!;
  const at = [r.x + r.width / 2, r.y + r.height / 2] as const;
  await (finger ? page.touchscreen.tap(...at) : page.mouse.click(...at));
};

/** For an answer that must come: a busy machine may take longer over it than the short wait before this. (None at all, or one too many, is for the line after it to say.) */
const answered = async (sent: string[], times: number) => {
  for (const end = Date.now() + 5_000; sent.length < times && Date.now() < end; ) await new Promise((r) => setTimeout(r, 25));
};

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
    if (answer.includes('sidechat')) await page.locator('.sidechat-bubble').last().hover();
    await page.waitForTimeout(150);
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
    assert.ok(after.same, `${way}: the keyboard went from ${after.was} to ${after.on}`);
    if (!write && view !== 'terminal') assert.deepEqual([after.nowhere, after.taken], [true, []], `${way}: with the keyboard nowhere, a space scrolls the page`);
    if (write) assert.equal(await box.inputValue(), `Then we ta${says}g it`, way);
    assert.deepEqual(sent, [], way);
    assert.equal(await ticks(page), ticked, way);
  }
  // Its words: nothing is pressed there, and a digit in what you go on writing is a digit.
  const words = await page.evaluate((answer) => {
    const card = document.querySelector(answer)!.closest('.need-open, .ask-banner, .approval, .ns-trust, section[aria-label="Notices"], .sidechat-msg')!;
    const el = [...card.querySelectorAll('.ask-text, .ask-asked, .ask-desc, .card-kind, .decision-body, .notice p, .ns-trust-says > span, .sidechat-bubble p')].find((e) => e.getBoundingClientRect().height > 8)!;
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    return { x: r.x, y: r.y + r.height / 2, w: r.width, says: el.textContent!.trim() };
  }, answer);
  if (!at.includes('new')) {
    await watch(page);
    // One in the same breath, one later; and the middle button pastes nothing there.
    await page.mouse.click(words.x + 12, words.y);
    await page.keyboard.type(' 2');
    if (write) says += ' 2';
    await page.mouse.click(words.x + 12, words.y, { button: 'middle' });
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
  assert.deepEqual(sent, own ? ['decide'] : write?.includes('sidechat') ? ['chat'] : write === MESSAGE ? ['send'] : [], 'Enter');
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}: what the keyboard and a click do with answers is as it was`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  // By the arrows and Space; the ring is there for them, and not for a press.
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
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], 'Space gives it');
    await ctx.close();
  }
  // A click still gives the answer; in a form, the keyboard goes on from what was picked, without a ring.
  {
    const { ctx, page, sent } = await open(name, { pick: true }, '#bbe90020', '.gui .approval .ask-row');
    await clicks(page, page.locator('.gui .ask-row').nth(1));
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
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose']);
    await ctx.close();
  }
  // The host didn't take the answer you clicked while you were writing: the next space is the message's, not that answer again.
  {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option', 'gui', true);
    await page.locator(MESSAGE).first().click();
    await page.keyboard.type('Then');
    await clicks(page, page.locator('.gui .ask-option').first());
    await page.waitForTimeout(700);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    await page.keyboard.type(' tag it', { delay: 20 });
    await page.waitForTimeout(150);
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], 'sent once');
    assert.equal(await page.locator(MESSAGE).first().inputValue(), 'Then tag it');
    await ctx.close();
  }
});

for (const [name, , path] of ENGINES) test(`${name}: an answer the host refused isn't given again by the next key, wherever the keyboard was`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const on = (page: Page) => page.evaluate(() => document.activeElement?.closest('.ask-option')?.textContent ?? null);
  // On the first answer, by the arrows.
  {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option', 'gui', true);
    await page.evaluate(() => (document.querySelector('.gui .ask-panel') as HTMLElement).focus());
    await page.keyboard.press('ArrowDown');
    const first = await on(page);
    assert.match(first!, /Yes/);
    const second = page.locator('.gui .ask-option').nth(1);
    const r = (await second.boundingBox())!;
    await page.mouse.move(r.x + 60, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + 60, r.y - 200, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    assert.equal(await on(page), null, 'slid off the second: on no answer');
    assert.deepEqual(sent, []);
    await clicks(page, second);
    await page.waitForTimeout(700);
    assert.equal(await on(page), null, 'on no answer');
    for (const key of ['Space', 'Enter', '2']) (await page.keyboard.press(key), await page.waitForTimeout(650));
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], 'sent once');
    // The arrows go to a choice again, and there a key gives it.
    await page.keyboard.press('ArrowDown');
    assert.equal(await on(page), first);
    await page.waitForTimeout(650);
    await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    await answered(sent, 2);
    assert.deepEqual(sent, ['choose', 'choose']);
    await ctx.close();
  }
  // In a card with no panel: a decision.
  {
    const { ctx, page, sent } = await open(name, { sessions: { A: 'busy' }, decision: 'Deploy?' }, '', '.need-open .card-decision .ask-option', 'gui', true);
    await page.locator('.need-open .card-decision .ask-option').nth(1).focus();
    await clicks(page, page.locator('.need-open .card-decision .ask-option').first());
    await page.waitForTimeout(700);
    for (const key of ['Space', 'Enter', '1']) (await page.keyboard.press(key), await page.waitForTimeout(100));
    assert.deepEqual(sent, ['decide'], 'sent once');
    await ctx.close();
  }
});

for (const [name, , path] of ENGINES) test(`${name}: another request comes while the button is down, and a digit in the same breath`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const again = { ...stateOf({}) };
  again.windows = again.windows.map((w: object) => ({ ...w, askId: 'ask-next', ask: { kind: 'command', text: 'Bash command\n\n  ./keys/publish.sh\n  Publish the keys\n\nDo you want to proceed?', options: ANSWERS.slice(0, 2) } }));
  for (const where of ['.gui .approval .ask-option', '.gui .approval .ask-desc']) for (const writing of [true, false]) {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', where);
    const box = page.locator(MESSAGE).first();
    if (writing) {
      await box.click();
      await page.keyboard.type('Take');
    } else {
      // A session just opened takes the keyboard back by itself for its first 1.5 s (Session.tsx claimKeyboard).
      await page.waitForTimeout(1200);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    }
    const r = (await page.locator(where).first().boundingBox())!;
    await page.mouse.move(r.x + 20, r.y + r.height / 2);
    // Its next request in the very task of the press, before anything a timer puts back.
    await page.evaluate((next) => addEventListener('mousedown', () => (window as any).says(next), { once: true }), again);
    await page.mouse.down();
    await page.locator('.gui .approval', { hasText: 'publish.sh' }).waitFor();
    await page.mouse.up();
    await page.keyboard.type(' 2');
    await page.waitForTimeout(700);
    await page.keyboard.type(' 2');
    await page.waitForTimeout(100);
    assert.deepEqual(sent, [], where);
    assert.equal(await page.evaluate(() => !!document.activeElement!.closest('.ask-panel')), false, where);
    if (writing) assert.equal(await box.inputValue(), 'Take 2 2');
    assert.equal(await page.locator('.gui .ask-panel').getAttribute('tabindex'), '-1', 'it can still be given the keyboard');
    await ctx.close();
  }
  // A digit before any timer has run.
  const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-desc');
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    const key = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }));
    addEventListener('mousedown', () => (key(), Promise.resolve().then(key)));
    document.addEventListener('selectionchange', key);
    addEventListener('focusin', key);
    addEventListener('mouseup', key);
  });
  const r = (await page.locator('.gui .ask-desc').first().boundingBox())!;
  await page.mouse.move(r.x + 20, r.y + r.height / 2);
  await Promise.all([page.mouse.down(), page.keyboard.press('2'), page.mouse.up(), page.keyboard.press('2')]);
  await page.waitForTimeout(200);
  assert.deepEqual(sent, []);
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}, the Inbox: Escape after a press that gave nothing leaves the keyboard on no answer`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, {}, '', '.need-open .ask-option');
  await watch(page);
  for (const [way, press] of WAYS) {
    const r = (await page.locator('.need-open .ask-option').nth(1).boundingBox())!;
    await press(page, r.x + r.width / 2, r.y + r.height / 2);
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => !!document.activeElement!.closest('.ask-panel')), false, way);
    await page.keyboard.type(' so 2', { delay: 20 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.deepEqual([sent, (await kept(page)).byKey.filter((t) => /Yes|No/.test(t))], [[], []], way);
  }
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}: once the answer you clicked is taken, you write the next message, wherever the keyboard was`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  for (const was of ['nowhere', 'the message', 'an answer']) {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option');
    // A session just opened takes the keyboard back by itself for its first 1.5 s (Session.tsx claimKeyboard).
    await page.waitForTimeout(1200);
    if (was === 'the message') await page.locator(MESSAGE).first().click();
    else if (was === 'an answer') await page.locator('.gui .ask-option').nth(1).focus();
    else await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.waitForTimeout(100);
    await clicks(page, page.locator('.gui .ask-option').first());
    await page.waitForTimeout(100);
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], was);
    await page.evaluate((next) => (window as any).says(next), stateOf({ sessions: { A: 'busy' } }));
    await page.locator('.gui .approval').waitFor({ state: 'detached' });
    await page.waitForTimeout(200);
    await page.keyboard.type('Next, 2 of them');
    assert.equal(await page.locator(MESSAGE).first().inputValue(), 'Next, 2 of them', was);
    await ctx.close();
  }
});

for (const [name, , path] of ENGINES) test(`${name}: the keyboard is on the card already, and a press on its words takes the answer keys away, from a choice with a ring too`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const words = async (page: Page, on: string) => {
    const r = (await page.locator(on).first().boundingBox())!;
    return [r.x + 12, r.y + r.height / 2] as const;
  };
  const type = async (page: Page) => (await page.keyboard.type('Take 2 of them', { delay: 15 }), await page.waitForTimeout(700), await page.keyboard.type('2'), await page.waitForTimeout(100));
  /** Opened by its address, the message box has the keyboard; Reply takes it to the question. */
  const reply = async (page: Page) => (await page.waitForTimeout(1200), await page.keyboard.press('Control+Alt+r'), await page.waitForTimeout(100));
  // By Reply, on the card itself.
  for (const slides of [false, true]) {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option');
    await reply(page);
    assert.equal(await page.evaluate(() => document.activeElement!.matches('.ask-panel')), true, 'it has the keyboard');
    if (slides) await WAYS[0][1](page, ...(await words(page, '.gui .ask-option')));
    else await page.mouse.click(...(await words(page, '.gui .ask-desc')));
    const digits = () => page.locator('.gui .ask-option kbd').first().evaluate((e) => getComputedStyle(e).opacity);
    assert.equal(await digits(), '0', 'no digit shows that would answer nothing');
    await type(page);
    assert.deepEqual(sent, [], slides ? 'slid off' : 'its words');
    // An arrow brings them back.
    await page.keyboard.press('ArrowDown');
    assert.equal(await digits(), '1');
    await page.waitForTimeout(650);
    await page.keyboard.press('2');
    await page.waitForTimeout(100);
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose']);
    await ctx.close();
  }
  // A question's words.
  for (const at of ['#bbe90020', '']) for (const one of [true, false]) {
    const { ctx, page, sent } = await open(name, one ? { one } : { pick: true }, at, '.ask-panel .ask-text');
    await page.waitForTimeout(1200);
    await page.evaluate(() => (document.querySelector('.gui .ask-panel, .need-open .ask-panel') as HTMLElement).focus());
    await page.mouse.click(...(await words(page, '.ask-panel .ask-text')));
    await type(page);
    assert.deepEqual([sent, await page.locator('.ask-row[aria-checked=true]').count()], [[], 0], `its words ${at} ${one}`);
    await ctx.close();
  }
  // On a choice by an arrow, with its ring.
  {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option');
    await reply(page);
    await page.keyboard.press('ArrowDown');
    await page.mouse.click(...(await words(page, '.gui .ask-desc')));
    await page.waitForTimeout(700);
    await page.keyboard.press('2');
    await page.waitForTimeout(100);
    assert.deepEqual(sent, [], 'the press took the ring away, and the keys with it');
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(650);
    await page.keyboard.press('2');
    await page.waitForTimeout(100);
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], 'an arrow brings them back');
    await ctx.close();
  }
  // In the Inbox a digit answers from anywhere on the card: after a press on its words or title line, and after an answer the host refused, it doesn't.
  for (const spot of ['.need-open .ask-desc', '.need-open .card-from', '.need-open .ask-option']) {
    const { ctx, page, sent } = await open(name, {}, '', '.need-open .ask-option', 'gui', true);
    await page.evaluate(() => (document.querySelector('.need-open .ask-panel') as HTMLElement).focus());
    await page.mouse.click(...(await words(page, spot)));
    await page.waitForTimeout(700);
    await type(page);
    assert.deepEqual(sent, spot.includes('option') ? ['choose'] : [], spot);
    await ctx.close();
  }
});

for (const [name, , path] of ENGINES) test(`${name}: a press beside the card takes the keyboard from it for good, whatever the host says that moment`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option');
  await page.waitForTimeout(1200);
  await page.keyboard.press('Control+Alt+r');
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => document.activeElement!.matches('.ask-panel')), true, 'it has the keyboard');
  const next = stateOf({});
  next.windows[0].title = 'Another name';
  await page.evaluate((next) => {
    // On a busy page the next frame comes late.
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (then) => frame(() => setTimeout(() => then(performance.now()), 150));
    addEventListener('focusout', () => setTimeout(() => (window as any).says(next), 20), { once: true });
  }, next);
  // Ground that can't have the keyboard itself, as a message can.
  const at = await page.evaluate(() => {
    for (let y = 60; y < innerHeight; y += 12) for (let x = innerWidth - 12; x > 300; x -= 24) {
      const el = document.elementFromPoint(x, y);
      if (el && !el.closest('[tabindex], a, button, input, textarea, summary, .ask-panel, .approval')) return { x, y };
    }
    return null;
  });
  assert.ok(at, 'there is empty ground');
  await page.mouse.click(at.x, at.y);
  await page.getByText('Another name').first().waitFor();
  assert.equal(await page.evaluate(() => !!document.activeElement!.closest('.ask-panel')), false);
  await page.keyboard.type('2');
  await page.waitForTimeout(100);
  assert.deepEqual(sent, []);
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}: after a mouse's answer the next request gets no digits until an arrow, however the keyboard had come to the card`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 90_000 }, async () => {
  const second = (sessions: Record<string, Status>, ask: string) => {
    const next = stateOf({ sessions });
    for (const w of next.windows) if (w.status === 'waiting') Object.assign(w, { askId: `ask-${ask}`, ask: { kind: 'command', text: `Bash command\n\n  ./keys/${ask}.sh\n  Next\n\nDo you want to proceed?`, options: ANSWERS.slice(0, 2) } });
    return next;
  };
  for (const by of ['pointer', 'arrow', 'Tab']) for (const at of ['#bbe90020', '']) {
    const inbox = !at;
    const { ctx, page, sent } = await open(name, { sessions: { A: 'waiting', B: inbox ? 'waiting' : 'busy' } }, at, '.ask-panel .ask-option');
    await page.waitForTimeout(1200);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.waitForTimeout(100);
    if (by === 'arrow') {
      await page.locator('.ask-panel').first().focus();
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(650);
    }
    // By Tab to the second, and the press on that very one.
    if (by === 'Tab') (await tabTo(page, inbox ? '.need-open .ask-option' : '.gui .approval .ask-option'), await page.waitForTimeout(650));
    await clicks(page, page.locator('.ask-panel .ask-option').nth(by === 'Tab' ? 1 : 0));
    await page.waitForTimeout(100);
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose']);
    // The same session asks again; in the Inbox, then its next card.
    for (const next of [second({ A: 'waiting', B: inbox ? 'waiting' : 'busy' }, 'publish'), ...(inbox ? [second({ A: 'busy', B: 'waiting' }, 'archive')] : [])]) {
      await page.evaluate((next) => (window as any).says(next), next);
      const asks = next.windows.find((w: { status: string }) => w.status === 'waiting').ask.text.match(/keys\/\w+\.sh/)[0];
      await page.locator('.approval, .need-open', { hasText: asks }).first().waitFor();
      await page.waitForTimeout(900);
      await page.keyboard.type('Take 2 of them', { delay: 15 });
      await page.waitForTimeout(100);
      await answered(sent, 1);
      assert.deepEqual(sent, ['choose'], `${by} ${at}`);
    }
    if (by === 'arrow' && !inbox) {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(650);
      await page.keyboard.press('2');
      await page.waitForTimeout(100);
      await answered(sent, 2);
      assert.deepEqual(sent, ['choose', 'choose'], 'an arrow wakes them');
    }
    await ctx.close();
  }
});

for (const [name, , path] of ENGINES) test(`${name}: a waiting session opened by a pointer has the keyboard in its message box, by a key on its question`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const sessions = { A: 'busy', B: 'waiting' } as const;
  const row = '.side-session:has-text("B")';
  const onAsk = (page: Page) => page.evaluate(() => !!document.activeElement!.closest('.ask-panel'));
  for (const wait of [0, 500, 2000]) {
    const { ctx, page, sent } = await open(name, { sessions }, '#bbe90020', row);
    await page.waitForTimeout(1200);
    await page.locator(row).first().click();
    if (wait) await page.waitForTimeout(wait);
    else await page.locator('.gui .ask-option').first().waitFor();
    await page.keyboard.type('Take 2 of them', { delay: 15 });
    await page.waitForTimeout(2000);
    await page.keyboard.type(' 2');
    await page.waitForTimeout(100);
    assert.deepEqual(sent, [], `after ${wait} ms`);
    // (Words typed while the page still changes may be lost: not this rule's.)
    if (wait) assert.equal(await page.locator(MESSAGE).first().inputValue(), 'Take 2 of them 2', `after ${wait} ms`);
    await ctx.close();
  }
  // By Enter on its row, and by a screen reader, which presses it with no pointer.
  for (const how of ['Enter', 'a screen reader']) {
    const { ctx, page, sent } = await open(name, { sessions }, '#bbe90020', row);
    await page.waitForTimeout(1200);
    await page.locator(row).first().focus();
    if (how === 'Enter') await page.keyboard.press('Enter');
    else await page.locator(row).first().evaluate((el: HTMLElement) => el.click());
    await page.locator('.gui .ask-option').first().waitFor();
    await page.waitForTimeout(1800);
    assert.equal(await onAsk(page), true, how);
    await page.keyboard.press('2');
    await page.waitForTimeout(100);
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], how);
    await ctx.close();
  }
  // From the message box, Reply goes to the question.
  {
    const { ctx, page } = await open(name, { sessions }, '#bbe90020', row);
    await page.waitForTimeout(1200);
    await page.locator(row).first().click();
    await page.waitForTimeout(1800);
    assert.equal(await onAsk(page), false);
    await page.keyboard.press('Control+Alt+r');
    await page.waitForTimeout(200);
    assert.equal(await onAsk(page), true, 'Reply');
    await ctx.close();
  }
});

const WAITING = { A: 'busy', B: 'waiting' } as const;
const TO_B = '#bbe90021';
const OPENINGS: Array<[string, Change, string, (page: Page) => Promise<unknown>]> = [
  ['the sidebar', { sessions: WAITING }, '#bbe90020', (page) => page.locator('.side-session:has-text("B")').first().click()],
  ['its card in the Inbox', { sessions: WAITING }, '', (page) => page.locator('.need-open a.card-title').first().click()],
  ['a notice', { sessions: WAITING, notices: ['The keys are old'], from: 'bbe90021' }, '', (page) => page.locator('section[aria-label="Notices"] .notice', { hasText: 'The keys are old' }).getByRole('button', { name: /Open|B/ }).first().click()],
  // As a link or a notification changes the address of a page that's open.
  ['a link', { sessions: WAITING }, '#bbe90020', (page) => page.evaluate((to) => void (location.hash = to), TO_B)],
  ['a reload', { sessions: WAITING }, TO_B, (page) => page.reload()],
];
for (const [name, , path] of ENGINES) for (const [way, state, at, go] of OPENINGS) test(`${name}: opened by ${way} and answered by the mouse, the next request isn't answered by what you write`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, state, at, '.side-session:has-text("B")');
  await page.waitForTimeout(1200);
  await go(page);
  const yes = page.locator('.gui .approval .ask-option').first();
  await yes.waitFor();
  await page.waitForTimeout(1800);
  const inBox = await page.evaluate(() => document.activeElement!.matches('.composer textarea'));
  await clicks(page, yes);
  await page.waitForTimeout(100);
  await answered(sent, 1);
  assert.deepEqual(sent, ['choose']);
  const next = stateOf(state);
  Object.assign(next.windows[1], { askId: 'ask-next', ask: { kind: 'command', text: 'Bash command\n\n  ./keys/publish.sh\n  Publish the keys\n\nDo you want to proceed?', options: ANSWERS } });
  await page.evaluate((next) => (window as any).says(next), next);
  await page.locator('.gui .approval', { hasText: 'publish.sh' }).waitFor();
  await page.waitForTimeout(1500);
  await page.keyboard.type('Take 2 of them', { delay: 15 });
  await page.waitForTimeout(100);
  await answered(sent, 1);
  assert.deepEqual(sent, ['choose']);
  assert.equal(await page.locator(MESSAGE).first().inputValue(), 'Take 2 of them');
  assert.equal(inBox, true, 'the message box had the keyboard once it was open');
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}, the Inbox: who only pointed gets the next question's title, on a busy page too, and no digit there until a Tab or an arrow`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 90_000 }, async () => {
  const next = stateOf({ sessions: { A: 'waiting' } });
  Object.assign(next.windows[0], { askId: 'ask-publish', ask: { kind: 'command', text: 'Bash command\n\n  ./keys/publish.sh\n  Next\n\nDo you want to proceed?', options: ANSWERS.slice(0, 2) } });
  // (Down goes to the session's own row, under its card: and up again.)
  for (const busy of [false, true]) for (const key of ['Tab', 'ArrowUp', ...(busy ? [] : ['ArrowDown ArrowUp'])]) {
    const why = `${busy ? 'busy' : 'calm'}, ${key}`;
    const { ctx, page, sent } = await open(name, { sessions: { A: 'waiting' } }, '', '.need-open .ask-option');
    // Whatever waits as long as a card does runs in one go, as on a page that was busy when it came due.
    if (busy) await page.evaluate(() => {
      const real = window.setTimeout;
      let due: Array<() => void> = [];
      window.setTimeout = ((f: () => void, ms = 0, ...rest: unknown[]) => {
        if (ms <= 300 || ms > 400) return real(f, ms, ...rest);
        if (due.push(f) === 1) real(() => due.splice(0).forEach((g) => g()), ms + 20);
        return 0;
      }) as typeof window.setTimeout;
    });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await clicks(page, page.locator('.need-open .ask-option').first());
    await page.waitForTimeout(100);
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], why);
    await page.evaluate((next) => (window as any).says(next), next);
    await page.locator('.need-open:not([inert])', { hasText: 'publish.sh' }).waitFor();
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => document.activeElement!.className), 'card-title', why);
    await page.keyboard.type('Take 2 of them', { delay: 15 });
    await page.waitForTimeout(700);
    await page.keyboard.press('2');
    await page.waitForTimeout(100);
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], `${why}: words and a digit`);
    const digit = () => page.locator('.need-open .ask-option kbd').first().evaluate((e) => getComputedStyle(e).opacity);
    assert.equal(await digit(), '0', `${why}: no digit shows that would answer nothing`);
    for (const k of key.split(' ')) await page.keyboard.press(k);
    await page.waitForTimeout(700);
    await page.keyboard.press('2');
    await page.waitForTimeout(100);
    await answered(sent, 2);
    assert.deepEqual(sent, ['choose', 'choose'], `${why}: asked for by a key`);
    await ctx.close();
  }
});

for (const [name, , path] of ENGINES) test(`${name}: the button held on a card's words, a session opened a moment ago doesn't take the keyboard from under it`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page } = await open(name, { sessions: { B: 'busy', A: 'waiting' }, one: true }, '#bbe90020', MESSAGE);
  await page.waitForTimeout(900);
  await page.locator('a.side-session[href*="bbe90021"]').first().click();
  const said = page.locator('.gui .ask-panel .ask-text').first();
  await said.waitFor();
  const at = () => page.evaluate(() => document.activeElement?.tagName);
  // While one page changes to the next a press is on neither.
  const changing = () => page.evaluate(() => 'vtRun' in document.documentElement.dataset);
  for (let i = 0; i < 40 && ((await at()) !== 'TEXTAREA' || (await changing())); i++) await page.waitForTimeout(25);
  assert.equal(await at(), 'TEXTAREA', 'opened, it has the keyboard');
  await page.evaluate(() => {
    const w = window as unknown as { took: string[] };
    w.took = [];
    addEventListener('focusin', (e) => w.took.push((e.target as Element).tagName), true);
    addEventListener('mousedown', (e) => w.took.push((e.target as Element).closest('.ask-panel') ? 'pressed on the card' : 'pressed beside it'), true);
  });
  const r = (await said.boundingBox())!;
  await page.mouse.move(r.x + 12, r.y + r.height / 2);
  await page.mouse.down();
  assert.equal(await at(), 'BODY', 'the press took it');
  // Longer than a session sees to it that it has the keyboard.
  await page.waitForTimeout(1700);
  assert.deepEqual(await page.evaluate(() => (window as unknown as { took: string[] }).took), ['pressed on the card'], 'and nothing took the keyboard');
  await page.mouse.up();
  await page.waitForTimeout(150);
  assert.equal(await at(), 'TEXTAREA', 'let go of, it is back');
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}: a key right behind a press that gave nothing takes the keyboard where it goes, on a busy page too`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  for (const key of ['Tab', 'Shift+Tab', 'Control+Alt+r']) {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option');
    await page.waitForTimeout(1200);
    await page.evaluate(() => {
      (document.activeElement as HTMLElement).blur();
      // What is to run right after the button comes up waits, as on a page that's busy then.
      const real = window.setTimeout;
      let up = false;
      window.addEventListener('pointerup', () => ((up = true), real(() => (up = false), 30)), true);
      window.setTimeout = ((f: () => void, ms = 0, ...rest: unknown[]) => real(f, up && !ms ? 200 : ms, ...rest)) as typeof window.setTimeout;
    });
    const second = (await page.locator('.gui .approval .ask-option').nth(1).boundingBox())!;
    await page.mouse.move(second.x + 30, second.y + second.height / 2);
    await page.mouse.down();
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await page.keyboard.press(key);
    await page.waitForTimeout(40);
    const at = () => page.evaluate(() => { const a = document.activeElement!; return `${a.tagName}.${a.className} ${a.closest('.ask-option')?.textContent ?? ''}`; });
    const went = await at();
    await page.waitForTimeout(700);
    assert.equal(await at(), went, `${key}: it stays where the key took it`);
    if (key === 'Control+Alt+r') await page.keyboard.press('2');
    else if (went.includes('ask-option')) await page.keyboard.press('Space');
    else assert.notEqual(name, 'Chromium', `${key} goes to an answer: ${went}`);
    await page.waitForTimeout(150);
    if (key === 'Control+Alt+r' || went.includes('ask-option')) await answered(sent, 1);
    assert.deepEqual(sent, key === 'Control+Alt+r' || went.includes('ask-option') ? ['choose'] : [], `${key}: ${went}`);
    await ctx.close();
  }
});

for (const [name, , path] of ENGINES) for (const view of ['gui', 'terminal']) test(`${name}, ${view === 'gui' ? 'the conversation' : 'under the terminal'}: by Reply, an answer by the mouse makes the next request's digits quiet, one by a key doesn't`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 90_000 }, async () => {
  const next = stateOf({});
  Object.assign(next.windows[0], { askId: 'ask-next', ask: { kind: 'command', text: 'Bash command\n\n  ./keys/publish.sh\n  Publish the keys\n\nDo you want to proceed?', options: ANSWERS } });
  // (What it asks next after your answer rests a second, for keys too.)
  for (const [by, wait] of [['mouse', 0], ['mouse', 700], ['key', 1200]] as const) {
    const why = `${by}, after ${wait} ms`;
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.ask-panel .ask-option', view);
    await page.waitForTimeout(1200);
    await page.keyboard.press('Control+Alt+r');
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => document.activeElement!.matches('.ask-panel')), true, `${why}: Reply goes to the question`);
    if (by === 'mouse') await clicks(page, page.locator('.ask-panel .ask-option').first());
    else await page.keyboard.press('1');
    await page.waitForTimeout(100);
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], why);
    await page.evaluate((next) => (window as any).says(next), next);
    await page.locator(view === 'gui' ? '.approval' : '.ask-banner', { hasText: /publish/i }).first().waitFor();
    await page.waitForTimeout(wait);
    if (by === 'mouse') {
      await page.keyboard.type('Take 2 of them', { delay: 15 });
      await page.waitForTimeout(700);
      await page.keyboard.press('2');
      await page.waitForTimeout(100);
      await answered(sent, 1);
      assert.deepEqual(sent, ['choose'], why);
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(700);
    }
    await page.keyboard.press('2');
    await page.waitForTimeout(100);
    await answered(sent, 2);
    assert.deepEqual(sent, ['choose', 'choose'], `${why}: asked for by a key`);
    await ctx.close();
  }
});

for (const [name, , path] of ENGINES) test(`${name}: Reply wakes the digits a mouse made quiet, and the next mouse's answer makes them quiet again`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 90_000 }, async () => {
  const asks = (word: string) => {
    const next = stateOf({});
    Object.assign(next.windows[0], { askId: `ask-${word}`, ask: { kind: 'command', text: `Bash command\n\n  ./keys/${word}.sh\n  ${word} the keys\n\nDo you want to proceed?`, options: ANSWERS } });
    return next;
  };
  for (const first of ['its words', 'an answer']) for (const times of [1, 2]) {
    const why = `${first}, Reply ${times}×`;
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option');
    const says = async (word: string) => {
      await page.evaluate((next) => (window as any).says(next), asks(word));
      await page.locator('.gui .approval', { hasText: `${word}.sh` }).waitFor();
      await page.waitForTimeout(700);
    };
    const digit = () => page.locator('.gui .ask-option kbd').first().evaluate((e) => getComputedStyle(e).opacity);
    const reply = async () => (await page.keyboard.press('Control+Alt+r'), await page.waitForTimeout(100));
    await page.waitForTimeout(1200);
    await reply();
    const given: string[] = [];
    if (first === 'an answer') {
      await clicks(page, page.locator('.gui .ask-option').first());
      given.push('choose');
      await says('publish');
    } else {
      const r = (await page.locator('.gui .ask-desc').first().boundingBox())!;
      await page.mouse.click(r.x + 12, r.y + r.height / 2);
    }
    assert.equal(await digit(), '0', `${why}: quiet`);
    for (let n = 0; n < times; n++) await reply();
    assert.equal(await digit(), '1', `${why}: awake`);
    await page.waitForTimeout(700);
    await page.keyboard.press('2');
    await page.waitForTimeout(100);
    given.push('choose');
    assert.deepEqual(sent, given, `${why}: answers, once`);
    // The next one takes keys, as after any answer by a key; until a mouse answers it.
    await says('rotate-again');
    assert.equal(await digit(), '1', `${why}: still awake after a key's answer`);
    await clicks(page, page.locator('.gui .ask-option').first());
    given.push('choose');
    await says('archive');
    assert.equal(await digit(), '0', `${why}: quiet again`);
    await page.keyboard.press('2');
    await page.waitForTimeout(100);
    assert.deepEqual(sent, given, `${why}: and gives nothing`);
    await ctx.close();
  }
});

/** What the keyboard is on that a space or Enter would press, with nothing to show it. */
const unseen = (page: Page) => page.evaluate(() => {
  const at = document.activeElement!;
  // (The switch a tap is felt by is out of sight, and gives nothing: haptic.ts.)
  if (at.matches('input[switch]') || !at.matches('button, a[href], summary, input:is([type="checkbox"], [type="radio"]), [role="radio"], [role="checkbox"]')) return null;
  return [at, at.closest('label')].some((e) => e && getComputedStyle(e).outlineStyle !== 'none') ? null : at.textContent || at.tagName;
});
/** Tab, from the top of its card, to an answer there: the second, where there are two. */
async function tabTo(page: Page, answer: string) {
  await page.evaluate((answer) => {
    const card = document.querySelector(answer)!.closest('.need-open, .ask-banner, .approval, .ns-trust, section[aria-label="Notices"]')!;
    const start = Object.assign(document.createElement('span'), { tabIndex: -1, id: 'start' });
    card.prepend(start);
    start.focus();
  }, answer);
  const to = Math.min(2, await page.locator(answer).count()) - 1;
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    if (await page.locator(answer).nth(to).evaluate((e) => e === document.activeElement)) break;
    // A question's rows are one stop: the arrows go on from there.
    if (await page.evaluate((answer) => document.activeElement!.matches(answer), answer) && (await page.locator(answer).nth(to).getAttribute('tabindex')) === '-1') { await page.keyboard.press('ArrowDown'); break; }
  }
  await page.evaluate(() => document.querySelector('#start')!.remove());
  assert.ok(await page.locator(answer).nth(to).evaluate((e) => e === document.activeElement), 'the keyboard is on an answer');
  assert.equal(await unseen(page), null, 'with its ring');
}
const next = (word: string) => {
  const state = stateOf({});
  Object.assign(state.windows[0], { askId: `ask-${word}`, ask: { kind: 'command', text: `Bash command\n\n  ./keys/${word}.sh\n  ${word} the keys\n\nDo you want to proceed?`, options: ANSWERS } });
  return state;
};
const TABBED = PLACES.filter(([what]) => !what.includes('side chat'));
for (const [name, , path] of ENGINES) for (const [what, state, at, answer, , view] of TABBED) test(`${name}, ${what}: Tab to an answer, then a press that gave nothing: no key gives one until Tab or an arrow`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, state, at, answer, view);
  await page.waitForTimeout(1200);
  const words: typeof WAYS[number] = ['on its words', async (page) => {
    const r = await page.evaluate((answer) => {
      const card = document.querySelector(answer)!.closest('.need-open, .ask-banner, .approval, section[aria-label="Notices"]')!;
      const r = [...card.querySelectorAll('.ask-text, .ask-asked, .ask-desc, .card-kind, .decision-body, .notice p')].find((e) => e.getBoundingClientRect().height > 8)!.getBoundingClientRect();
      return { x: r.x + 12, y: r.y + r.height / 2 };
    }, answer);
    await page.mouse.click(r.x, r.y);
  }];
  for (const [way, press] of at === '#new' ? WAYS : [...WAYS, words]) {
    await tabTo(page, answer);
    await page.waitForTimeout(700);
    await watch(page);
    const r = (await page.locator(answer).first().boundingBox())!;
    await press(page, r.x + r.width / 2, r.y + r.height / 2);
    // (WebKit's right button ticks a box by itself, with no key.)
    const ticked = await ticks(page);
    assert.equal(await unseen(page), null, `${way}: the keyboard is on nothing you can't see`);
    await page.keyboard.type(' 2 so', { delay: 15 });
    await page.waitForTimeout(650);
    await page.keyboard.type('2 ', { delay: 15 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.deepEqual([(await kept(page)).byKey, sent, await ticks(page)], [[], [], ticked], way);
  }
  if (what === 'a session' || what === 'the Inbox' || view === 'terminal') {
    // Nor what's asked next.
    await page.evaluate((next) => (window as any).says(next), next('publish'));
    await page.locator('.gui .approval, .need-open, .ask-banner', { hasText: 'publish.sh' }).first().waitFor();
    await page.waitForTimeout(700);
    await page.keyboard.type('2 ', { delay: 15 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.deepEqual(sent, [], 'what is asked next');
    // By Tab again, a key gives it.
    await tabTo(page, answer);
    await page.waitForTimeout(700);
    await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], 'the one it is on, with its ring');
  }
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}: Tab to an answer, then a finger: no key gives one until Tab or an arrow`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  // On the card's words; and on another answer, which the host didn't take.
  for (const [on, gives] of [['.gui .ask-desc', []], ['.gui .ask-option', ['choose']]] as const) {
    const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option', 'gui', true, true);
    await page.waitForTimeout(1200);
    await tabTo(page, '.gui .approval .ask-option');
    await page.waitForTimeout(700);
    const r = (await page.locator(on).first().boundingBox())!;
    await page.touchscreen.tap(r.x + 12, r.y + r.height / 2);
    await page.waitForTimeout(700);
    assert.equal(await unseen(page), null, on);
    await page.keyboard.type(' 2 so', { delay: 15 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.deepEqual(sent, gives, on);
    await ctx.close();
  }
});

// What a form's pick, the menu of other ways and "Show all" do with the keyboard is the page's doing: none of it leaves
// it where what you write next is an answer.
const asking = (ask: unknown, askId: string) => {
  const state = stateOf({});
  Object.assign(state.windows[0], { askId, ask });
  return state;
};
const TWO_QUESTIONS = { kind: 'choice', text: 'Which?', questions: [{ question: 'Which key?', multiSelect: false, options: OPTIONS }, { question: 'Which door?', multiSelect: false, options: OPTIONS }] };
const LONG = { kind: 'command', text: `Bash command\n\n  ${Array.from({ length: 14 }, (_, i) => `./keys/rotate-${i}.sh`).join('\n  ')}\n\nDo you want to proceed?`, options: ANSWERS };
const NEXT = { kind: 'command', text: 'Bash command\n\n  ./keys/publish.sh\n  Publish the keys\n\nDo you want to proceed?', options: ANSWERS };
const shows = async (page: Page, state: unknown, words: string | RegExp) => {
  await page.evaluate((next) => (window as any).says(next), state);
  await page.locator('.gui .approval', { hasText: words }).waitFor();
  await page.waitForTimeout(900);
};
const writes = async (page: Page) => {
  await page.keyboard.type('Take 2 of them', { delay: 25 });
  await page.waitForTimeout(700);
  await page.keyboard.type(' 2 ', { delay: 25 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
};

for (const [name, , path] of ENGINES) for (const by of ['mouse', 'finger']) test(`${name}: the last pick of a form by the ${by}: what you write next doesn't send it, ${by === 'finger' ? 'a press on Submit' : 'Ctrl+Enter'} does`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option', 'gui', false, by === 'finger');
  await shows(page, asking(TWO_QUESTIONS, 'ask-two'), 'Which door?');
  const press = async (sel: string) => { const e = page.locator(sel); await e.scrollIntoViewIfNeeded(); await clicks(page, e, by === 'finger'); await page.waitForTimeout(300); };
  await press('.gui [data-q="0"] .ask-row >> nth=0');
  await press('.gui [data-q="1"] .ask-row >> nth=1');
  await writes(page);
  assert.deepEqual(sent, []);
  if (by === 'finger') await press('.gui .ask-submit');
  else await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(150);
  assert.equal(sent.length, 1);
  await ctx.close();
});

for (const [name, , path] of ENGINES) for (const how of ['the button again', 'Escape', 'the ground']) test(`${name}: by Reply, then More ways to answer opened by the mouse and closed by ${how}: what you write next is no answer`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, { one: true }, '#bbe90020', '.gui .approval .ask-row');
  await page.keyboard.press('Control+Alt+r');
  await page.waitForTimeout(500);
  const more = page.locator('.gui .ask-way-out');
  await more.click();
  await page.getByRole('menuitem').first().waitFor();
  await page.waitForTimeout(400);
  const b = (await more.boundingBox())!;
  if (how === 'Escape') await page.keyboard.press('Escape');
  else await page.mouse.click(how === 'the ground' ? 700 : b.x + b.width / 2, how === 'the ground' ? 120 : b.y + b.height / 2);
  await page.getByRole('menuitem').first().waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  await page.keyboard.type('2', { delay: 25 });
  await page.waitForTimeout(150);
  assert.deepEqual(sent, []);
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(500);
  await page.keyboard.press('2');
  await page.waitForTimeout(150);
  assert.equal(sent.length, 1, 'after an arrow a digit answers');
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}: by Reply, then Show all by the mouse: what you write as the next request comes is no answer`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option');
  await shows(page, asking(LONG, 'ask-long'), 'rotate-3');
  await page.keyboard.press('Control+Alt+r');
  await page.waitForTimeout(500);
  await page.locator('.gui .ask-all').click();
  await page.waitForTimeout(300);
  await shows(page, asking(NEXT, 'ask-next'), 'publish');
  await writes(page);
  assert.deepEqual(sent, []);
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}: a finger's pick, then the next request: what you write is no answer to it`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, { pick: true }, '#bbe90020', '.gui .approval .ask-row', 'gui', false, true);
  await clicks(page, page.locator('.gui .ask-row').first(), true);
  await page.waitForTimeout(400);
  await shows(page, asking(NEXT, 'ask-next'), 'publish');
  await writes(page);
  assert.deepEqual(sent, []);
  await ctx.close();
});

/** From now on the page notes when `there` (an expression) first holds, and how long after that each key comes down: `keysAfter`, by its own clock. */
const notes = (page: Page, there: string) => page.evaluate((there) => {
  const w = window as any;
  const is = (0, eval)(`() => ${there}`) as () => boolean;
  w.keysAfter = [];
  let since = Infinity;
  const look = () => (is() ? (since = performance.now()) : requestAnimationFrame(look));
  look();
  addEventListener('keydown', (e) => !e.altKey && !e.ctrlKey && w.keysAfter.push(Math.round(e.timeStamp - since)), true);
}, there);
const ASKS = `!!document.querySelector('.gui .approval .ask-option')`;
class Late extends Error {}
/** `once` on a page of its own, again when its key wasn't early after all: a busy computer hears it later than it was sent. Red if it never was. */
const inTime = async (once: () => Promise<void>) => {
  const late: string[] = [];
  while (late.length < 6) {
    try {
      return await once();
    } catch (e) {
      if (!(e instanceof Late)) throw e;
      late.push(e.message);
    }
  }
  assert.fail(`never early enough: ${late.join(', ')} ms`);
};
/** The first key noted was to come before the 0.4 s were over (a frame's length on either side is nobody's). `apart`: and the second this soon after it. */
const early = async (page: Page, apart = Infinity): Promise<string> => {
  const [first, second]: number[] = await page.evaluate(() => (window as any).keysAfter);
  assert.ok(first !== undefined, 'a key came down');
  if (first > 380 || (second ?? first) - first > apart) {
    await page.context().close();
    throw new Late(`${first} and ${second}`);
  }
  return `pressed ${first} ms after it came`;
};

// Alt+Down goes to a waiting session: what's asked there is new to you, and a digit right behind it is for nobody.
for (const [name, , path] of ENGINES) test(`${name}: gone to a waiting session by a key, a digit answers once it has stood there for 0.4 s, and not sooner`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 90_000 }, async () => {
  // By the page's own clock: on a busy computer the key comes later than it was sent. One that was to be too early and wasn't is tried again.
  for (const [wait, given] of [[0, 0], [40, 0], [100, 0], [250, 0], [340, 0], [700, 1], [1000, 1]] as const) for (let tries = 1; ; tries++) {
    const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', B: 'waiting' } }, '#bbe90020', '.composer textarea');
    await page.evaluate(() => {
      const w = window as any;
      const look = () => (document.querySelector('.gui .approval .ask-option') ? (w.seen = performance.now()) : requestAnimationFrame(look));
      look();
      addEventListener('keydown', (e) => e.key === '1' && (w.after ??= e.timeStamp - w.seen), true);
    });
    await page.keyboard.press('Alt+ArrowDown');
    await page.locator('.gui .approval .ask-option').first().waitFor();
    await page.waitForTimeout(wait);
    await page.keyboard.press('1');
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => (window as any).after as number);
    // (A frame's length on either side of the 400 ms is nobody's.)
    if (!given && after > 380) {
      await ctx.close();
      assert.ok(tries < 6, `the computer is too busy: ${wait} ms became ${after} six times`);
      continue;
    }
    assert.equal(sent.length, given, `${Math.round(after)} ms after it came in sight`);
    if (!given) {
      // Not lost for good: asked again after a pause, it answers.
      await page.waitForTimeout(800);
      await page.keyboard.press('1');
      await page.waitForTimeout(200);
      await answered(sent, 1);
      assert.deepEqual(sent, ['choose'], `${wait} ms, and again a pause later`);
    }
    await ctx.close();
    break;
  }
});

// Before the question has the keyboard nothing has it: a digit then isn't the beginning of a message, which would keep the next one from the question as well.
for (const [name, , path] of ENGINES) for (const behind of [0, 30, 60]) test(`${name}: gone to a waiting session by a key, a digit ${behind} ms behind it is for nobody, and the next one answers; letters are a message, all of them`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  for (const keys of ['1', 'hey']) {
    const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', B: 'waiting' } }, '#bbe90020', '.composer textarea');
    await page.keyboard.press('Alt+ArrowDown');
    if (behind) await page.waitForTimeout(behind);
    await page.keyboard.type(keys);
    await page.locator('.gui .approval .ask-option').first().waitFor();
    await page.waitForTimeout(1000);
    assert.deepEqual(sent, []);
    const box = page.locator('.composer textarea').first();
    if (keys === 'hey') {
      // Sooner than the question or not.
      assert.equal(await box.inputValue(), 'hey');
    } else {
      assert.equal(await box.inputValue(), '', 'nothing is written');
      await page.keyboard.press('1');
      await answered(sent, 1);
      assert.deepEqual(sent, ['choose'], 'the next one answers');
    }
    await ctx.close();
  }
});

// Two rules decide on the keys right behind the Enter that goes there: they aren't for the session you left, nor a message sent (askGuard.ts, `cameWith`), and answer nothing you can't have read.
for (const [name, , path] of ENGINES) for (const [how, keys] of [['the command palette', 'Control+Shift+P'], ['Search or jump', 'Control+Shift+K']] as const) for (const seen of [false, true]) test(`${name}: gone to a waiting session through ${how}, a letter, a digit and Enter right behind it${seen ? ', once its request is in sight,' : ''} answer nothing, there or in the message left`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 90_000 }, async () => {
  // Held for 0.8 s, as a busy machine holds the change of page, the digit is no longer one burst with that Enter: only the 0.4 s keep it out.
  const rows: Array<[behind: string[], held: number]> = [[['1'], 0], [['x', '1'], 0], [['Enter'], 0], [['Enter', '1'], 0]];
  if (seen) rows.push([[], 0], [['1'], 800]);
  for (const [behind, held] of rows) await inTime(async () => {
    const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', Orbit: 'waiting' } }, '#bbe90020', '.composer textarea');
    // This host keeps the messages begun, as the real one does.
    const kept: Record<string, { text: string; at: number; device: string; client: string } | null> = {};
    await page.route('**/draft', (route) => {
      const uid = new URL(route.request().url()).pathname.split('/').at(-2)!;
      if (route.request().method() === 'PUT') {
        const { text, device, client } = route.request().postDataJSON();
        kept[uid] = text ? { text, device, client, at: Date.now() } : null;
      }
      return route.fulfill({ json: { draft: kept[uid] ?? null } });
    });
    const box = page.locator('.composer textarea');
    await box.fill('half a message');
    await page.keyboard.press(keys);
    const dialog = page.locator('dialog.switcher[open]:not([data-leaving])');
    await dialog.locator('input').fill('Orbit');
    await dialog.locator('[aria-selected="true"]', { hasText: 'Orbit' }).waitFor();
    await page.waitForTimeout(700);
    if (held) await page.evaluate((held) => {
      const start = document.startViewTransition?.bind(document);
      if (start) document.startViewTransition = ((cb: () => void) => start(() => new Promise<void>((r) => setTimeout(() => r(cb()), held)))) as typeof document.startViewTransition;
    }, held);
    await notes(page, ASKS);
    await page.keyboard.press('Enter');
    // `seen`: its request is there already, but hasn't been for 0.4 s.
    // (Asked every frame: a locator looks only twice a second once it has waited a while.)
    if (seen) await page.waitForFunction(ASKS);
    for (const key of behind) await page.keyboard.press(key);
    await page.locator('.gui .approval .ask-option').first().waitFor();
    await page.waitForTimeout(250);
    const after = await page.evaluate(() => (window as any).keysAfter.at(-1) as number | null);
    if (behind.length && after !== null && after > 380) {
      await ctx.close();
      throw new Late(`${after}`);
    }
    const what = `Enter${behind.map((k) => `, ${k}`).join('')}${seen ? ', the request in sight' : ''}${held ? `, held ${held} ms` : ''}`;
    assert.deepEqual(sent, [], what);
    // Nor later by itself; and after a pause a digit answers, once.
    await page.waitForTimeout(700);
    assert.deepEqual(sent, [], `${what}: nor later`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(650);
    await page.locator('.gui .approval .ask-panel').focus();
    await page.keyboard.press('1');
    await answered(sent, 1);
    assert.deepEqual(sent, ['choose'], `${what}: then a digit answers`);
    await page.keyboard.press('Alt+ArrowUp');
    await page.waitForFunction(() => location.hash.includes('bbe90020'));
    await page.locator('.gui .approval').waitFor({ state: 'detached' });
    await page.waitForTimeout(500);
    assert.deepEqual([await box.inputValue(), kept.bbe90020?.text], ['half a message', 'half a message'], `${what}: the message left is as it was`);
    await ctx.close();
  });
});

// The 0.4 s are the request's, not its drawing's: a spinner or a clock in it never keeps a key out.
for (const [name, , path] of ENGINES) for (const named of [true, false]) test(`${name}: a request ${named ? '' : 'an older host has no name for, '}drawn anew ten times a second still takes a digit once it has stood there`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', B: 'waiting' } }, '#bbe90020', '.composer textarea');
  const drawn = (i: number) => {
    const state = stateOf({ sessions: { A: 'idle', B: 'waiting' } });
    Object.assign(state.windows[1], { askId: named ? 'ask-B' : null, ask: { ...NEXT, text: NEXT.text.replace('Publish the keys', `Publish the keys (${i} s)`) } });
    return state;
  };
  await page.evaluate((s) => (window as any).says(s), drawn(0));
  await page.keyboard.press('Alt+ArrowDown');
  await page.locator('.gui .approval .ask-option').first().waitFor();
  await page.evaluate((all) => { let i = 0; setInterval(() => (window as any).says(all[i++ % all.length]), 100); }, Array.from({ length: 30 }, (_, i) => drawn(i + 1)));
  // Without a name only the words tell two requests apart, so a digit that crosses with a redraw may be for the one before:
  // refused, as ever (1 in 20 on a busy page). Never the next one too.
  for (let tries = named ? 1 : 3; tries && !sent.length; tries--) {
    await page.waitForTimeout(900);
    await page.keyboard.press('1');
    await page.waitForTimeout(250);
  }
  await answered(sent, 1);
  assert.deepEqual(sent, ['choose']);
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}, the Inbox: a digit too early for a card you just opened shows nothing: the keyboard stays where it was`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(name, { sessions: { A: 'waiting', B: 'waiting', C: 'waiting' } }, '', '.need-line');
  const line = page.locator('.need-line').first();
  await notes(page, `document.querySelectorAll('.need-open')[2]?.querySelector('.ask-option')`);
  await line.focus();
  await line.evaluate((e: HTMLElement) => e.click());
  await page.locator('.need-open').nth(2).locator('.ask-option').first().waitFor();
  const at = () => page.evaluate(() => { const e = document.activeElement!; return `${e.closest('[data-need]')?.getAttribute('data-need')} ${e.className}`; });
  const was = await at();
  assert.match(was, /card-title/);
  await page.keyboard.press('1');
  await page.waitForTimeout(100);
  assert.deepEqual(sent, [], await early(page));
  assert.equal(await at(), was);
  await page.waitForTimeout(800);
  await page.keyboard.press('1');
  await page.waitForTimeout(150);
  await answered(sent, 1);
  assert.deepEqual(sent, ['choose'], 'after a pause it answers');
  await ctx.close();
}));

// The answer under the keyboard is the same one, whatever moves in the words above it.
for (const [name, , path] of ENGINES) for (const key of ['Enter', 'Space']) test(`${name}: ${key} on an answer takes while the request's words move ten times a second`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', B: 'waiting' } }, '#bbe90020', '.composer textarea');
  const drawn = (i: number) => {
    const state = stateOf({ sessions: { A: 'idle', B: 'waiting' } });
    Object.assign(state.windows[1], { askId: 'ask-B', ask: { ...NEXT, text: NEXT.text.replace('Publish the keys', `Publish the keys (${i} s)`) } });
    return state;
  };
  await page.evaluate((s) => (window as any).says(s), drawn(0));
  await page.keyboard.press('Alt+ArrowDown');
  await page.locator('.gui .approval .ask-option').first().waitFor();
  await page.waitForTimeout(700);
  await page.locator('.gui .approval .ask-option').first().focus();
  await page.evaluate((all) => { let i = 0; setInterval(() => (window as any).says(all[i++ % all.length]), 100); }, Array.from({ length: 30 }, (_, i) => drawn(i + 1)));
  await page.waitForTimeout(700);
  await page.keyboard.press(key, { delay: 150 });
  await page.waitForTimeout(250);
  await answered(sent, 1);
  assert.deepEqual(sent, ['choose']);
  await ctx.close();
});

// Two sessions may ask the same in the same words: the second one's request has only just come.
for (const [name, , path] of ENGINES) for (const named of [true, false]) test(`${name}: from one waiting session to another that asks the same${named ? '' : ', on an older host without names'}, a digit in the same breath gives nothing`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', B: 'waiting' } }, '#bbe90020', '.composer textarea');
  const both = stateOf({ sessions: { A: 'waiting', B: 'waiting' } });
  for (const w of both.windows.slice(0, 2)) Object.assign(w, { askId: named ? 'the-same' : null, ask: NEXT });
  await page.evaluate((s) => (window as any).says(s), both);
  await page.locator('.gui .approval .ask-option').first().waitFor();
  await page.waitForTimeout(900);
  const was = await page.evaluate(() => location.hash);
  await notes(page, `location.hash !== ${JSON.stringify(was)}`);
  await page.keyboard.press('Alt+ArrowDown');
  await page.waitForFunction((h) => location.hash !== h, was);
  await page.waitForTimeout(60);
  await page.keyboard.press('1');
  await page.waitForTimeout(250);
  assert.deepEqual(sent, [], await early(page));
  await page.waitForTimeout(800);
  await page.keyboard.press('1');
  await page.waitForTimeout(250);
  await answered(sent, 1);
  assert.deepEqual(sent, ['choose'], 'after a pause it answers');
  await ctx.close();
}));

// A question has the keyboard and letters are no answer to it: they were for nobody, a whole message at the speed people type.
for (const [name, , path] of ENGINES) for (const [when, by] of [['at a person\'s speed', 'Alt+ArrowDown'], ['after reading the question', 'Alt+ArrowDown'], ['by Reply', 'Control+Alt+r']] as const) test(`${name}: a message begun on a question, ${when}, is in the box from its first letter, digits and all, and answers nothing`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', B: 'waiting' } }, by === 'Alt+ArrowDown' ? '#bbe90020' : '#bbe90021', '.composer textarea');
  await page.keyboard.press(by);
  await page.waitForFunction(() => document.activeElement?.matches('.gui .approval .ask-panel'));
  if (when === 'after reading the question') await page.waitForTimeout(2500);
  await page.keyboard.type('Take 2 of them, 1 now', { delay: 70 });
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.composer textarea').first().inputValue(), 'Take 2 of them, 1 now');
  assert.deepEqual(sent, []);
  // Back to the question, its digits answer.
  await page.keyboard.press('Control+Alt+r');
  await page.waitForFunction(() => document.activeElement?.matches('.gui .approval .ask-panel'));
  await page.waitForTimeout(800);
  await page.keyboard.press('1');
  await answered(sent, 1);
  assert.deepEqual(sent, ['choose']);
  await ctx.close();
});

const MESSAGES = ['yes but use pnpm', 'please wait', 'always ask me first', 'no, use yarn', 'hold on'];
for (const [name, , path] of ENGINES) for (const slow of [true, false]) test(`${name}: on answers that have letters, a message typed ${slow ? 'after reading the question' : 'at once'} is all in the box and gives none of them`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 90_000 }, async () => {
  const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', B: 'waiting' }, lettered: true }, '#bbe90020', '.composer textarea');
  const box = page.locator('.composer textarea').first();
  for (const words of MESSAGES) {
    await page.keyboard.press('Alt+ArrowDown');
    if (slow) {
      await page.waitForFunction(() => document.activeElement?.matches('.gui .approval .ask-panel'));
      await page.waitForTimeout(1200);
    }
    await page.keyboard.type(words, { delay: slow ? 70 : 0 });
    await page.locator('.gui .approval .ask-option').first().waitFor();
    await page.waitForTimeout(500);
    assert.deepEqual([await box.inputValue(), sent], [words, []]);
    await box.fill('');
    await page.keyboard.press('Alt+ArrowUp');
    await page.locator('.gui .approval').waitFor({ state: 'detached' });
    await page.waitForTimeout(700);
  }
  await ctx.close();
});

for (const [name, , path] of ENGINES) for (const [place, view, at] of [['the conversation', 'gui', '#bbe90020'], ['under the terminal', 'terminal', '#bbe90020'], ['the Inbox', 'gui', '']] as const) test(`${name}, ${place}: answers that have letters show their digits, and take them from the question; a letter only once the keyboard is on an answer`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 90_000 }, async () => {
  // One browser for all of them.
  await engineOf(name);
  await Promise.all(([['2', 'p'], ['4', 'n'], ['5', 'esc'], ['ArrowDown y', 'y'], ['Tab y', 'y'], ['ArrowDown p', 'p'], ['Escape', null]] as const).map(async ([keys, gives]) => {
    const where = `${place}, ${keys}`;
    const { ctx, page, sent } = await open(name, { lettered: true }, at, '.ask-panel .ask-option', view);
    const given: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/choose')) given.push(JSON.parse(r.postData()!).key); });
    await page.waitForTimeout(1200);
    const panel = page.locator('.ask-panel').first();
    assert.deepEqual(await panel.locator('kbd').allInnerTexts(), ['1', '2', '3', '4', '5'], where);
    await panel.focus();
    await page.waitForTimeout(700);
    if (place !== 'the conversation') {
      // No message box beside it: a letter is for nobody.
      for (const letter of ['y', 'p', 'a', 'n']) await page.keyboard.press(letter, { delay: 20 });
      await page.waitForTimeout(700);
      assert.deepEqual(sent, [], `${where}: a letter`);
    }
    for (const key of keys.split(' ')) await page.keyboard.press(key), await page.waitForTimeout(700);
    assert.deepEqual(given, gives ? [gives] : [], where);
    await ctx.close();
  }));
});

for (const [name, , path] of ENGINES) test(`${name}: a list of more than nine answers without numbers counts them all, and a digit gives the one it stands on`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page } = await open(name, { long: true }, '#bbe90020', '.gui .approval .ask-option');
  const given: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/choose')) given.push(JSON.parse(r.postData()!).key); });
  await page.waitForTimeout(1200);
  assert.deepEqual(await page.locator('.gui .approval kbd').allInnerTexts(), LONGER.map((_, i) => `${i + 1}`));
  await page.locator('.gui .approval .ask-panel').focus();
  await page.waitForTimeout(700);
  await page.keyboard.press('9');
  await page.waitForTimeout(300);
  assert.deepEqual(given, ['nav:8']);
  await ctx.close();
});

for (const [name, , path] of ENGINES) test(`${name}: Reply's own key held a little long, its Ctrl and Alt let go first, writes nothing`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, {}, '#bbe90020', '.gui .approval .ask-option');
  await page.waitForTimeout(1200);
  for (const key of ['Control', 'Alt', 'r']) await page.keyboard.down(key);
  await page.waitForFunction(() => document.activeElement?.matches('.gui .approval .ask-panel'));
  for (const key of ['Alt', 'Control']) await page.keyboard.up(key);
  for (let i = 0; i < 4; i++) await page.keyboard.down('r'), await page.waitForTimeout(40);
  await page.keyboard.up('r');
  await page.waitForTimeout(300);
  const box = page.locator('.composer textarea').first();
  assert.deepEqual([await box.inputValue(), sent], ['', []]);
  // Pressed anew it's a message.
  await page.keyboard.type('red');
  assert.equal(await box.inputValue(), 'red');
  await ctx.close();
});

// Pressed too early, and again, and again: the first one after 0.4 s is taken. Words that begin with an answer's digit are for no answer.
for (const [name, , path] of ENGINES) for (const [what, key, sends] of [['a digit', '2', 'choose'], ['the shortcut for Approve', 'Control+Alt+Enter', 'answer']] as const) test(`${name}: ${what} pressed again and again from 0.1 s after a request came is taken as soon as 0.4 s are over`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 90_000 }, async () => {
  for (const every of [270, 450, 550]) {
    const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', B: 'waiting' } }, '#bbe90020', '.composer textarea');
    await page.evaluate(() => {
      const w = window as any;
      w.after = [];
      const look = () => (document.querySelector('.gui .approval .ask-option') ? (w.seen = performance.now()) : requestAnimationFrame(look));
      look();
      addEventListener('keydown', (e) => (e.key === '2' || (e.key === 'Enter' && e.altKey)) && w.after.push(e.timeStamp - w.seen), true);
    });
    await page.keyboard.press('Alt+ArrowDown');
    await page.locator('.gui .approval .ask-option').first().waitFor();
    await page.waitForTimeout(100);
    const until = Date.now() + 5000;
    while (!sent.length && Date.now() < until) {
      await page.keyboard.press(key);
      await page.waitForTimeout(every);
    }
    const after: number[] = await page.evaluate(() => (window as any).after);
    assert.deepEqual(sent, [sends], `every ${every} ms: ${after.map(Math.round)}`);
    // (A frame on either side of the 400 ms is nobody's.)
    assert.ok(after.at(-1)! > 380, `${after.map(Math.round)}`);
    assert.ok(after.slice(0, -1).every((t) => t < 420), `every ${every} ms, a later one was needed: ${after.map(Math.round)}`);
    await ctx.close();
  }
});

for (const [name, , path] of ENGINES) for (const words of ['Take 2 of them', '22 things']) test(`${name}: "${words}" written as a request comes answers nothing`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  for (const start of [100, 330]) await inTime(async () => {
    const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', B: 'waiting' } }, '#bbe90020', '.composer textarea');
    await notes(page, ASKS);
    await page.keyboard.press('Alt+ArrowDown');
    await page.locator('.gui .approval .ask-option').first().waitFor();
    await page.waitForTimeout(start);
    await page.keyboard.type(words, { delay: 90 });
    await page.waitForTimeout(250);
    // (The two 2s more than 0.25 s apart are a known price, no fault.)
    assert.deepEqual(sent, [], await early(page, words.startsWith('22') ? 230 : Infinity));
    await ctx.close();
  });
});

// On such a host an answer's own words may move too: it's known by its key and its letters.
for (const [name, , path] of ENGINES) for (const how of ['Alt+Down', 'Reply']) test(`${name}, by ${how}: on an older host without names, a digit is taken while an answer's own words move ten times a second`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, () => inTime(async () => {
  const { ctx, page, sent } = await open(name, { sessions: { A: how === 'Reply' ? 'waiting' : 'idle', B: 'waiting' } }, '#bbe90020', '.composer textarea');
  const drawn = (i: number) => {
    const state = stateOf({ sessions: { A: how === 'Reply' ? 'waiting' : 'idle', B: 'waiting' } });
    for (const w of state.windows.slice(how === 'Reply' ? 0 : 1, 2)) Object.assign(w, { askId: null, ask: { ...NEXT, options: ANSWERS.map((o) => ({ ...o, label: `${o.label} (${i})` })) } });
    return state;
  };
  await page.evaluate((s) => (window as any).says(s), drawn(0));
  await notes(page, ASKS);
  if (how === 'Alt+Down') await page.keyboard.press('Alt+ArrowDown');
  await page.locator('.gui .approval .ask-option').first().waitFor();
  await page.evaluate((all) => { let i = 0; setInterval(() => (window as any).says(all[i++ % all.length]), 100); }, Array.from({ length: 30 }, (_, i) => drawn(i + 1)));
  if (how === 'Reply') {
    await page.waitForTimeout(700);
    await page.keyboard.press('Control+Alt+r');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => !!document.activeElement!.closest('.ask-panel')), true, 'Reply goes to the question');
  } else {
    // Too early is too early here as well.
    await page.keyboard.press('2');
    await page.waitForTimeout(150);
    assert.deepEqual(sent, [], await early(page));
  }
  // (Three tries, for the one that crosses with a redraw.)
  for (let tries = 3; tries && !sent.length; tries--) {
    await page.waitForTimeout(950);
    await page.keyboard.press('2');
    await page.waitForTimeout(200);
  }
  await answered(sent, 1);
  assert.deepEqual(sent, ['choose']);
  await ctx.close();
}));

// The next request's answers are never the last one's buttons, though they say the same.
for (const [name, , path] of ENGINES) for (const named of [true, false]) test(`${name}: the next request with the same answers doesn't find the keyboard on its Yes${named ? '' : ', on an older host without names'}`, { skip: path && existsSync(path) ? false : `no ${name}`, timeout: 60_000 }, async () => {
  const { ctx, page, sent } = await open(name, { sessions: { A: 'idle', B: 'waiting' } }, '#bbe90020', '.composer textarea');
  const asks = (n: number) => {
    const state = stateOf({ sessions: { A: 'idle', B: 'waiting' } });
    Object.assign(state.windows[1], { askId: named ? `ask-${n}` : null, ask: { ...NEXT, text: NEXT.text.replace('publish.sh', `publish-${n}.sh`) } });
    return state;
  };
  await page.evaluate((s) => (window as any).says(s), asks(1));
  await page.keyboard.press('Alt+ArrowDown');
  await page.locator('.gui .approval .ask-option').first().waitFor();
  await page.waitForTimeout(700);
  await page.locator('.gui .approval .ask-option').first().focus();
  await page.evaluate((s) => (window as any).says(s), asks(2));
  await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => document.activeElement?.matches('.ask-option') ?? false), false);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  assert.deepEqual(sent, []);
  await ctx.close();
});
