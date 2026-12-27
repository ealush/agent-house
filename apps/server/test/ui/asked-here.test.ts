// What a session asks you itself (`ask_user`, `ah ask`) stands in that session's chat too, not in the Inbox alone
// (docs/spec/13-conductor.md, "A session asks you"): the same card at the foot, answered by the same route.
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
    dist = mkdtempSync(join(tmpdir(), 'ah-asked-'));
    await build({ configFile: join(root, 'vite.config.ts'), logLevel: 'error', build: { outDir: dist } });
  }
  browser = withoutWorker(await chromium.launch({ executablePath }));
});
after(async () => {
  await browser?.close();
  if (dist && !process.env.AH_UI_DIST) rmSync(dist, { recursive: true, force: true });
});

const now = Math.floor(Date.now() / 1000);
const [ORBIT, ATLAS] = ['bbe90020', 'bbe90021'];
type Question = { id: string; title: string; body?: string; options?: string[]; uid?: string; ago?: number };
type Over = { id: string; title: string; event?: string; text: string; ago?: number };
type Now = { asks?: Question[]; over?: Over[]; /** Orbit is at a prompt of its own, by its name if it isn't the first. */ prompt?: boolean | string; /** The command it asks for, as its card has it, and those open in its chat. */ runs?: { asks: string; /** With the note that part of it may be missing. */ noted?: boolean; open: string[] }; /** Its messages. */ messages?: number; draft?: string };
const WHERE: Question = { id: 'jr-where', title: 'Where should the nightly copy go?', body: 'Both have room. The notes are at https://orbit.example/notes/12', options: ['The studio disk', 'The atlas share'], ago: 60 };
const WHEN: Question = { id: 'jr-when', title: 'When should it run?', options: ['At night', 'At noon'], ago: 30 };

function stateOf(c: Now) {
  const state = fixture('state');
  const one = state.windows[0];
  Object.assign(state, { review: null, interruptions: null, history: [], notices: null });
  state.jobs = {
    next: [], running: [], uncertain: [],
    waiting: (c.asks ?? []).map((q) => ({ id: `jb-${q.id}`, runId: q.id, name: q.title, title: q.title, body: q.body ?? '', askedAt: now - (q.ago ?? 0), options: q.options, freeText: true, from: { uid: q.uid ?? ORBIT, title: 'Orbit', agent: 'claude' } })),
    over: (c.over ?? []).map((o) => ({ runId: o.id, uid: ORBIT, at: now - (o.ago ?? 0), text: o.text, from: { kind: o.event ? 'event' : 'answer', event: o.event, question: o.title, run: o.id, session: ORBIT, title: 'Agent House', by: 'ah' } })),
  };
  state.windows = [[ORBIT, 'Orbit'], [ATLAS, 'Atlas']].map(([uid, title], i) => {
    const waits = i === 0 && (c.prompt || !!c.runs);
    return {
      ...one, uid, id: `@2${i}`, name: title, title, agent: 'claude', launch: 'claude', feed: 'claude', harnessId: uid, status: waits ? 'waiting' : i ? 'idle' : 'busy', limit: null, queued: 0, unsent: 0, draft: null, supervision: null, pinned: false,
      lastActive: now - 60, busySince: i || waits ? null : now - 5, turnSince: now - 300, askId: waits ? (typeof c.prompt === 'string' ? c.prompt : 'own') : null, answerable: !!waits,
      ask: waits ? { kind: 'command', text: `Bash command\n\n  ./${typeof c.prompt === 'string' ? c.prompt : 'copy'}.sh\n  Copy it\n\nDo you want to proceed?`, options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }] } : null,
      ...(waits && c.runs ? {
        detail: c.runs.noted ? null : `$ ${c.runs.asks}`,
        ask: { kind: c.runs.noted ? 'tool' : 'command', cut: !!c.runs.noted, text: `${c.runs.noted ? '(Part of this may be missing: read it in the terminal.)\n' : ''}Bash command\n${c.runs.asks.split('\n').map((l) => `  ${l}`).join('\n')}\n  Tidy up\nDo you want to proceed?`, options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }] },
      } : {}),
    };
  });
  return state;
}
const said = (seq: number, role: string, text: string, from?: unknown) => ({ seq, id: String(seq), role, step: 'message', at: (now - 700 + seq) * 1000, parts: [{ type: 'text', text }], ...(from ? { from } : {}) });
const feedOf = (n: number) => ({ type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false, entries: Array.from({ length: n }, (_, i) => said(i + 1, i % 2 ? 'assistant' : 'user', `Message ${i + 1}. Enough words here to take a line or two, on a phone at least.`)) });

async function open(first: Now, { at = `#${ORBIT}`, view = 'gui', phone = false, refuses = null as null | { status: number; code: string; after?: number } } = {}) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let is = first;
  const posts: Array<{ path: string; body: any }> = [];
  await overHttp(page);
  await page.addInitScript(({ feed, view }) => {
    localStorage.setItem('ah.view', view);
    const w = window as unknown as { push: (type: string, data: unknown) => void };
    const lists: EventTarget[] = [];
    const feeds: EventTarget[] = [];
    w.push = (type, data) => (type === 'state' ? lists : feeds).forEach((f) => f.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })));
    window.EventSource = class extends EventTarget {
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
    } as unknown as typeof EventSource;
  }, { feed: first.runs ? { ...feedOf(3), entries: [...feedOf(3).entries, { ...said(4, 'assistant', ''), parts: first.runs.open.map((command, i) => ({ type: 'tool_call', call: { id: `c${i}`, name: 'Bash', args: { command } } })) }] } : feedOf(first.messages ?? 16), view });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'ah.test') return route.abort();
    const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
    if (existsSync(path)) return route.fulfill({ path });
    const api = url.pathname;
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      if (/\/(decide|send|choose|answer|input)$/.test(api)) posts.push({ path: api, body });
      if (api.endsWith('/decide') && refuses) {
        await new Promise((r) => setTimeout(r, refuses.after ?? 0));
        return route.fulfill({ status: refuses.status, json: { error: 'it is cancelled', code: refuses.code } });
      }
    }
    return route.fulfill({ json: api.endsWith('/state') ? stateOf(is) : api.endsWith('/auth/status') ? fixture('auth-status') : api.endsWith('/capabilities') ? fixture('capabilities')
      : api.endsWith('/draft') ? { text: is.draft ?? '', device: null, rev: 1, at: now }
      : /\/(queue|projects|commands|files|chats|worktrees|complete|subscriptions)$/.test(api) || api === '/api/prompts' ? [] : api.endsWith('/prompts') ? { prompts: [] } : api.endsWith('/commits') ? { commits: [] } : api.endsWith('/snapshots') ? { snapshots: [] } : api.endsWith('/spaces') ? { spaces: [], projects: [], folders: [] } : {} });
  });
  await page.goto(`https://ah.test/${at}`);
  const go = async (to: Now) => {
    is = to;
    await page.evaluate((s) => (window as any).push('state', s), stateOf(to));
  };
  const entry = (e: { seq: number }) => page.evaluate((e) => (window as any).push('append', { type: 'append', entries: [e], head: e.seq }), e);
  const says = (seq: number, role: string, text: string, from?: unknown) => entry(said(seq, role, text, from));
  return { ctx, page, errors, posts, go, says, entry };
}

const until = async (is: () => boolean, what: string) => {
  for (const end = Date.now() + 8000; !is(); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, what);
};
const card = (page: Page, title: string) => page.locator('.gui .card-decision', { hasText: title });
const y = (page: Page, sel: string) => page.locator(sel).first().evaluate((e) => Math.round(e.getBoundingClientRect().y));
const box = (page: Page) => page.locator('.composer [contenteditable="true"], .composer textarea').first();
const focused = (page: Page) => page.evaluate(() => { const a = document.activeElement; return a?.closest('.composer') ? 'box' : a?.closest('.card-decision') ? 'card' : (a?.tagName ?? ''); });

for (const phone of [false, true]) {
  const on = phone ? 'phone' : 'desktop';

  test(`${on}: a question stands in the chat of the session that asks, over the box, and in no other`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors, posts, go } = await open({ asks: [WHERE] }, { phone });
    try {
      const c = card(page, WHERE.title);
      await stood(c);
      assert.equal(await c.locator('.ask-option').count(), 2);
      assert.equal(await c.locator('a[href="https://orbit.example/notes/12"]').count(), 1, 'its link works');
      assert.ok(await c.locator('input').isVisible(), 'your own words');
      const foot = await c.evaluate((e) => ({ bottom: e.getBoundingClientRect().bottom, box: document.querySelector('.composer')!.getBoundingClientRect().top }));
      assert.ok(foot.bottom <= foot.box + 1, `all of it over the box: ${JSON.stringify(foot)}`);
      await c.locator('.ask-option', { hasText: 'The atlas share' }).click();
      await page.waitForFunction(() => true);
      assert.deepEqual(posts, [{ path: `/api/jobs/runs/${WHERE.id}/decide`, body: { choice: 'The atlas share' } }]);
      await go({ over: [{ id: WHERE.id, title: WHERE.title, text: 'The atlas share' }] });
      await c.waitFor({ state: 'detached' });
      const pair = page.locator('.msg.from.ah.answer');
      assert.match((await pair.innerText()).replace(/\s+/g, ' '), /You answered.*Where should the nightly copy go\?.*The atlas share/);
      assert.deepEqual(errors, []);
      const other = await open({ asks: [WHERE] }, { phone, at: `#${ATLAS}` });
      await other.page.locator('.gui .msg').first().waitFor();
      assert.equal(await other.page.locator('.card-decision').count(), 0, 'not in another session’s chat');
      await other.ctx.close();
    } finally {
      await ctx.close();
    }
  });
}

for (const phone of [false, true]) test(`${phone ? 'phone' : 'desktop'}: the whole question can be read, in the chat and in the Inbox; two open at once show the older one's beginning`, { skip, timeout: 60_000 }, async () => {
  const LONG: Question = { ...WHERE, title: 'Where should the nightly copy go, now that the old disk is full and the lab moves to the new building in March?' };
  for (const at of [`#${ORBIT}`, '#']) {
    const { ctx, page } = await open({ asks: [LONG] }, { phone, at });
    try {
      const title = page.locator('.card-decision .card-title');
      await title.waitFor();
      assert.ok(await title.evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1), `${at}: not cut`);
      if (phone) assert.ok(await title.evaluate((e) => e.getBoundingClientRect().height > 50), `${at}: on several lines`);
    } finally {
      await ctx.close();
    }
  }
  const { ctx, page } = await open({ asks: [WHERE, { ...WHEN, options: ['At night', 'At noon', 'By hand'], body: 'It takes twenty minutes.' }] }, { phone });
  try {
    await page.locator('.gui .msg').first().waitFor();
    await page.waitForTimeout(500);
    const head = await page.locator('.gui .card-title').first().evaluate((e) => ({ y: e.getBoundingClientRect().y, under: document.querySelector('.session-head')!.getBoundingClientRect().bottom }));
    assert.ok(head.y >= head.under - 1, JSON.stringify(head));
  } finally {
    await ctx.close();
  }
});

for (const phone of [false, true]) test(`${phone ? 'phone' : 'desktop'}: you answer, and the session's next question comes: pressed again too soon to have been read, it gets no answer`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, posts, go } = await open({ asks: [WHERE] }, { phone });
  try {
    await stood(card(page, WHERE.title));
    const press = async (title: string) => {
      const b = (await card(page, title).locator('.ask-option').first().boundingBox())!;
      const at = [b.x + 40, b.y + b.height / 2] as const;
      return phone ? page.touchscreen.tap(...at) : page.mouse.click(...at);
    };
    await press(WHERE.title);
    await go({ asks: [WHEN] });
    await card(page, WHEN.title).waitFor();
    const came = Date.now();
    await page.waitForTimeout(550);
    await press(WHEN.title);
    const late = Date.now() - came;
    await page.waitForTimeout(100);
    assert.ok(late < 950, `pressed in time: ${late} ms`);
    assert.deepEqual(posts.map((p) => p.path.split('/').at(-2)), [WHERE.id], `it had stood for ${late} ms`);
    await page.waitForTimeout(Math.max(0, came + 1200 - Date.now()));
    await press(WHEN.title);
    await page.waitForTimeout(150);
    assert.deepEqual(posts.map((p) => p.path.split('/').at(-2)), [WHERE.id, WHEN.id], 'then it takes one');
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

for (const phone of [false, true]) test(`${phone ? 'phone' : 'desktop'}: you answer in words, and what it asks next comes: the same words sent again within the second are held, stay in the box, and it says so`, { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, posts, go } = await open({ prompt: true }, { phone });
  try {
    await stood(page.locator('.gui .approval .ask-option').first());
    const send = async () => {
      if (!phone) return page.keyboard.press('Enter');
      await page.locator('.composer .send-btn').tap();
    };
    await box(page).click();
    await page.waitForTimeout(1100);
    await page.keyboard.type('1');
    await send();
    await until(() => posts.length === 1, 'the answer');
    await go({});
    await page.locator('.gui .approval').first().waitFor({ state: 'detached' });
    await go({ prompt: 'drop' });
    await page.locator('.gui .approval', { hasText: 'drop.sh' }).waitFor();
    const came = Date.now();
    await page.keyboard.type('1');
    await page.waitForTimeout(Math.max(0, came + 600 - Date.now()));
    await send();
    const late = Date.now() - came;
    await page.waitForTimeout(150);
    assert.ok(late < 950, `sent in time: ${late} ms`);
    assert.deepEqual(posts.map((p) => [p.path.split('/').at(-1), p.body.text]), [['send', '1']], `it had stood for ${late} ms`);
    assert.equal(await box(page).inputValue(), '1', 'the words stay');
    await page.locator('.toast', { hasText: 'just asked something' }).waitFor();
    await page.waitForTimeout(Math.max(0, came + 1300 - Date.now()));
    await send();
    await until(() => posts.length === 2, 'then it goes');
    assert.equal(posts[1]!.body.prompt, 'drop', 'for the one that stands there');
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

test('answered in the Inbox it goes in the chat, and once the agent has read it it’s said once', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go, says } = await open({ asks: [WHERE, WHEN] });
  try {
    await stood(card(page, WHEN.title));
    assert.deepEqual(await page.locator('.gui .card-decision .card-title').allInnerTexts(), [WHERE.title, WHEN.title], 'the oldest first');
    const over = [{ id: WHERE.id, title: WHERE.title, text: 'The studio disk' }];
    await go({ asks: [WHEN], over });
    await card(page, WHERE.title).waitFor({ state: 'detached' });
    assert.equal(await page.locator('.msg.from.ah.answer').count(), 1);
    await says(17, 'user', 'The studio disk', { kind: 'answer', question: WHERE.title, run: WHERE.id, session: ORBIT, title: 'Agent House', by: 'ah' });
    await page.locator('.msg.from.ah.answer[data-seq="17"]').waitFor();
    assert.equal(await page.locator('.msg.from.ah.answer').count(), 1, 'the conversation’s own, and no second');
  } finally {
    await ctx.close();
  }
});

test('one taken back is said in one line, before what you say next', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go, entry } = await open({ asks: [WHERE] });
  try {
    await stood(card(page, WHERE.title));
    await go({ over: [{ id: WHERE.id, title: WHERE.title, event: 'withdrawn', text: 'It was taken back before you answered.', ago: 5 }] });
    const line = page.locator('.msg.from.ah.event');
    await line.waitFor();
    assert.match((await line.innerText()).replace(/\s+/g, ' '), /Question withdrawn.*Where should the nightly copy go\?/);
    assert.doesNotMatch(await line.innerText(), /taken back/, 'folded');
    // The agent's turn is one: the line stands after it, and before what comes next.
    await entry({ ...said(17, 'user', 'Then I go on.'), at: (now + 5) * 1000 });
    await page.locator('.msg.user', { hasText: 'Then I go on.' }).waitFor();
    assert.ok((await y(page, '.msg.from.ah.event')) < (await page.locator('.msg.user', { hasText: 'Then I go on.' }).evaluate((e) => e.getBoundingClientRect().y)));
  } finally {
    await ctx.close();
  }
});

test('it takes no key and not the keyboard: what you write is a message, and no answer', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, posts, go } = await open({});
  try {
    await box(page).click();
    await page.keyboard.type('Before ');
    await go({ asks: [WHERE] });
    await stood(card(page, WHERE.title));
    assert.equal(await focused(page), 'box');
    await page.keyboard.type('1');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    assert.deepEqual(posts.map((p) => [p.path.split('/').at(-1), p.body.text]), [['send', 'Before 1']]);
    assert.equal(await card(page, WHERE.title).count(), 1, 'still open');
  } finally {
    await ctx.close();
  }
});

test('answered by the keyboard, it hands it to the box, and a second Enter sends nothing there', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, posts, go } = await open({ asks: [WHERE], draft: 'a message begun' });
  try {
    const c = card(page, WHERE.title);
    await stood(c);
    await c.locator('input').click();
    await page.keyboard.type('Neither, the lab');
    await page.waitForTimeout(700);
    await page.keyboard.press('Enter');
    await go({});
    await c.waitFor({ state: 'detached' });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    assert.deepEqual(posts.map((p) => p.path.split('/').at(-1)), ['decide']);
    assert.deepEqual(posts[0].body, { text: 'Neither, the lab' });
    assert.equal(await focused(page), 'box');
  } finally {
    await ctx.close();
  }
});

test('the session’s own request stays nearest the box and doesn’t move when a question comes or goes', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go } = await open({ prompt: true });
  try {
    await stood(page.locator('.gui .approval .ask-option').first());
    const at = await y(page, '.gui .approval .ask-option');
    for (const asks of [[WHERE], [WHERE, WHEN], [WHEN], []]) {
      await go({ prompt: true, asks });
      await page.waitForFunction((n) => document.querySelectorAll('.gui .card-decision').length === n, asks.length);
      await page.waitForTimeout(100);
      assert.equal(await y(page, '.gui .approval .ask-option'), at, `${asks.length} questions`);
      assert.equal(await page.locator('.gui .approval ~ .asks-you').count(), 0, 'over it');
    }
  } finally {
    await ctx.close();
  }
});

test('a question in sight stays where it is while the agent goes on, and while another comes or goes', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go, says } = await open({ asks: [WHERE] });
  try {
    const sel = '.gui .card-decision .ask-option';
    await stood(page.locator(sel).first());
    const at = await y(page, sel);
    for (let i = 0; i < 4; i++) {
      await says(17 + i, 'assistant', 'One more thing it says while it works. '.repeat(6));
      await page.waitForTimeout(150);
      assert.equal(await y(page, sel), at, `message ${i + 1}`);
    }
    await go({ asks: [WHERE, WHEN] });
    await card(page, WHEN.title).waitFor();
    await page.waitForTimeout(150);
    assert.equal(await y(page, sel), at, 'another came');
    const more = page.locator('.gui-latest.ask');
    if (await more.count()) {
      await more.click();
      await page.waitForFunction((t) => [...document.querySelectorAll('.gui .card-decision')].some((c) => c.textContent!.includes(t) && c.getBoundingClientRect().bottom <= document.querySelector('.composer')!.getBoundingClientRect().top + 1), WHEN.title);
    } else assert.fail('nothing says there is another below');
  } finally {
    await ctx.close();
  }
});

test('read above, "Question" leads to it', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go } = await open({ messages: 40 });
  try {
    await page.locator('.gui .msg').last().waitFor();
    await page.mouse.move(700, 400);
    await page.mouse.wheel(0, -1500);
    await page.waitForTimeout(700);
    const at = await page.locator('.gui-scroll').evaluate((e) => e.scrollTop);
    await go({ messages: 40, asks: [WHERE] });
    const button = page.locator('.gui-latest.ask');
    await button.waitFor();
    assert.equal(await page.locator('.gui-scroll').evaluate((e) => e.scrollTop), at, 'you go on reading');
    await button.click();
    await button.waitFor({ state: 'detached' });
    await stood(card(page, WHERE.title));
  } finally {
    await ctx.close();
  }
});

test('refused, the card stays and says why; words begun are still there after another session', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open({ asks: [WHERE] }, { refuses: { status: 500, code: 'internal' } });
  try {
    const c = card(page, WHERE.title);
    await stood(c);
    await c.locator('input').fill('Neither, the l');
    await page.evaluate((u) => (location.hash = u), ATLAS);
    await c.waitFor({ state: 'detached' });
    await page.evaluate((u) => (location.hash = u), ORBIT);
    await stood(c);
    assert.equal(await c.locator('input').inputValue(), 'Neither, the l');
    await c.locator('.ask-option').first().click();
    await c.locator('.form-error').waitFor();
    assert.ok(await c.locator('.ask-option').first().isEnabled());
  } finally {
    await ctx.close();
  }
});

test('in the terminal one line leads to it, and the request’s own bar stays where it is', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go } = await open({ prompt: true }, { view: 'terminal' });
  try {
    await stood(page.locator('.ask-banner .ask-option').first());
    const at = await y(page, '.ask-banner .ask-option');
    await go({ prompt: true, asks: [WHERE] });
    const line = page.locator('.asks-line');
    await line.waitFor();
    assert.equal((await line.innerText()).trim(), 'It asks you something');
    assert.equal(await page.locator('.card-decision').count(), 0);
    await page.waitForTimeout(150);
    assert.equal(await y(page, '.ask-banner .ask-option'), at);
    await go({ asks: [WHERE] });
    await line.click();
    await stood(card(page, WHERE.title));
  } finally {
    await ctx.close();
  }
});

const FIRST = { status: 409, code: 'not_waiting' };
const words = async (page: Page) => page.evaluate(() => { const b = document.querySelector<HTMLTextAreaElement>('.composer textarea'); return (b ? b.value : document.querySelector<HTMLElement>('.composer [contenteditable="true"]')!.innerText).trim(); });
const says = async (c: ReturnType<typeof card>) => (await c.innerText()).replace(/\s+/g, ' ');
const BY_YOU = { id: WHERE.id, title: WHERE.title, text: 'The studio disk' };

for (const [order, after] of [['the refusal first', 0], ['the news of it first', 500]] as const) {
  test(`somebody was first: your own words go in the empty box and nothing sends them, and the card says what counted (${order})`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, posts, go } = await open({ asks: [WHERE] }, { refuses: { ...FIRST, after } });
    try {
      const c = card(page, WHERE.title);
      await stood(c);
      await c.locator('input').click();
      await page.keyboard.type('Neither, the lab');
      await page.waitForTimeout(700);
      await page.keyboard.press('Enter');
      if (!after) await c.getByText('Your answer didn’t count').waitFor();
      await go({ over: [BY_YOU] });
      await c.getByText('Your answer didn’t count').waitFor();
      assert.match(await says(c), /You answered it first, somewhere else: The studio disk Your answer didn’t count\. It’s in this session’s message box/);
      assert.equal(await words(page), 'Neither, the lab');
      assert.equal(await focused(page), 'card', 'not in the box, where Enter sends');
      await page.waitForTimeout(700);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      assert.deepEqual(posts.map((p) => p.path.split('/').at(-1)), ['decide'], 'an impatient Enter sends nothing');
      await c.getByRole('button', { name: 'Close' }).click();
      await c.waitFor({ state: 'detached' });
      assert.equal(await words(page), 'Neither, the lab', 'closing it takes nothing from the box');
    } finally {
      await ctx.close();
    }
  });
}

test('somebody was first, and the box has words of its own: yours stay on the card to copy, the box as it was', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go } = await open({ asks: [WHERE] }, { refuses: FIRST });
  try {
    const c = card(page, WHERE.title);
    await stood(c);
    await box(page).click();
    await page.keyboard.type('a message begun');
    await c.locator('input').fill('Neither, the lab');
    await stood(c.getByRole('button', { name: 'Answer', exact: true }));
    await c.getByRole('button', { name: 'Answer', exact: true }).click();
    await go({ over: [{ ...BY_YOU, event: 'answered', text: 'The atlas share' }] });
    await c.getByText('Your answer didn’t count').waitFor();
    assert.match(await says(c), /It was answered first, not by you: The atlas share Your answer didn’t count: Neither, the lab Copy Close/);
    assert.equal(await words(page), 'a message begun');
  } finally {
    await ctx.close();
  }
});

test('in the Inbox too: words sent or only begun stay on the card, and the sent ones go in the box once you’re in the chat', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, go } = await open({ asks: [WHERE, WHEN] }, { at: '', refuses: FIRST });
  try {
    const c = page.locator('.mission-inbox .card-decision', { hasText: WHERE.title });
    await stood(c);
    await c.locator('input').fill('Neither, the lab');
    await stood(c.getByRole('button', { name: 'Answer', exact: true }));
    await c.getByRole('button', { name: 'Answer', exact: true }).click();
    await go({ asks: [WHEN], over: [{ ...BY_YOU, event: 'closed', text: 'x' }] });
    await c.getByText('Your answer didn’t count').waitFor();
    assert.match(await says(c), /It was dismissed first, without an answer\. Your answer didn’t count: Neither, the lab Copy Close/);
    assert.match(await page.locator('.mission-inbox').innerText(), /Needs you\s*1\b/, 'it’s no longer one that needs you');
    await page.evaluate((u) => (location.hash = u), ORBIT);
    await card(page, WHERE.title).getByText('message box').waitFor();
    assert.equal(await words(page), 'Neither, the lab');
    const other = card(page, WHEN.title);
    await stood(other);
    await other.locator('input').fill('In the morn');
    await go({ over: [{ ...BY_YOU, event: 'closed', text: 'x' }, { id: WHEN.id, title: WHEN.title, text: 'At noon' }] });
    await other.getByText('You had begun').waitFor();
    assert.match(await says(other), /You answered it first, somewhere else: At noon You had begun: In the morn Copy Close/);
    assert.equal(await words(page), 'Neither, the lab');
  } finally {
    await ctx.close();
  }
});

test('an option pressed too late says which counted; the same one as counted says nothing', { skip, timeout: 60_000 }, async () => {
  for (const [pressed, stays] of [['The atlas share', true], ['The studio disk', false]] as const) {
    const { ctx, page, go } = await open({ asks: [WHERE] }, { refuses: FIRST });
    try {
      const c = card(page, WHERE.title);
      await stood(c);
      await c.locator('.ask-option', { hasText: pressed }).click();
      await c.getByText('Your answer didn’t count').waitFor();
      await go({ over: [BY_YOU] });
      if (stays) await c.getByText('You answered it first').waitFor();
      else await c.waitFor({ state: 'detached' });
      if (stays) assert.match(await says(c), /somewhere else: The studio disk Your answer didn’t count: The atlas share Close/);
      assert.equal(await words(page), '', 'an option is no message');
    } finally {
      await ctx.close();
    }
  }
});

// The newest call that's open was left out of the chat as the one on the card, whatever the card said: beside one with the same letters, the
// asked one read as running, and the one that ran was nowhere. And the card made one row of two, as soon as the first was 45 letters long.
test('a command stands on its card as drawn, and leaves the chat only where the card says it to the letter', { skip, timeout: 90_000 }, async () => {
  const [asked, twin] = [`echo ${'x'.repeat(40)} # tidy up\nrm -rf ~/work`, `echo ${'x'.repeat(40)} # tidy up rm -rf ~/work`];
  const [runs, waits] = ['Running a command', 'Run a command'];
  for (const [what, now, stay] of [
    ['the twin began last', { asks: asked, open: [asked, twin] }, [runs]],
    ['the twin began first', { asks: asked, open: [twin, asked] }, [runs]],
    ['alone', { asks: asked, open: [asked] }, []],
    ['both, with the note', { asks: asked, noted: true, open: [asked, twin] }, [waits, waits]],
    ['said as its window drew it', { asks: 'ls docs\n--all', open: ['ls docs --all'] }, [waits]],
  ] as const) {
    const { ctx, page, errors } = await open({ runs: { ...now, open: [...now.open] } });
    try {
      const drawn = page.locator('.gui .ask-command');
      await drawn.first().waitFor();
      assert.equal((await drawn.innerText()).replace(/^\$ /, '').split('\n').slice(0, 2).join('\n'), now.asks, `${what}: its card`);
      await page.waitForFunction((n) => document.querySelectorAll('.gui .tool-label').length === n, stay.length);
      assert.deepEqual(await page.locator('.gui .tool-label').allInnerTexts(), [...stay], what);
      const line = await page.locator('.side-session', { hasText: 'Orbit' }).first().innerText();
      assert.ok(!line.includes(twin), `${what}: its row in the list: ${line}`);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  }
});
