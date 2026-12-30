// Quotes stand in the message box where you write (web/quotesInBox.ts, quoteField.ts): the real page
// against a disposable host and the session tests' stand-in. The rules themselves are message.test.ts's;
// here: the drag, the keys, the clipboard, undo, an input method, and a draft there and back, in every
// engine there is (AH_FIREFOX, AH_WEBKIT). AH_SESSION_SHOTS=<dir> also writes the PR's pictures.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, firefox, webkit, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { startAh, cleanup, http, until, type Ah } from '../helpers.ts';
import { bare } from './bare.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_SESSION_SHOTS;
const agent = fileURLToPath(new URL('../fixtures/session-agent.js', import.meta.url));
const ENGINES = [['Chromium', chromium, chrome], ['Firefox', firefox, process.env.AH_FIREFOX], ['Safari', webkit, process.env.AH_WEBKIT]] as const;
let ah: Ah;
let browser: Browser;
let scratch: string;

const phone: BrowserContextOptions = { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } };
const narrow: BrowserContextOptions = { viewport: { width: 393, height: 852 } };

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-quotes-'));
  const dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [{ id: 'claude', name: 'Session test', command: `exec ${process.execPath} ${agent}`, match: '^node$', feed: 'claude', waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['Escape'], interruptKeys: ['Escape'] }],
    });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  if (shots) mkdirSync(shots, { recursive: true });
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const state = async () => (await http(ah, 'GET', '/api/state')).json();
const windowOf = async (uid: string) => (await state()).windows.find((w: { uid: string }) => w.uid === uid);

/** A new session with the stand-in's long conversation behind it, ready. */
async function session(label: string, preset = 'claude'): Promise<string> {
  // A folder each: the stand-in's transcripts are found by folder, and each session must read its own.
  const cwd = `${ah.dir}/files/${label.replace(/\W/g, '-')}`;
  mkdirSync(cwd, { recursive: true });
  const created = await http(ah, 'POST', '/api/windows', { body: { preset, cwd, label } });
  assert.equal(created.status, 201, created.body);
  const uid = created.json().uid;
  await until(async () => ['idle', 'attention'].includes((await windowOf(uid))?.status) && (await windowOf(uid))?.harnessId, 20_000, `${label} ready`);
  return uid;
}

async function say(uid: string, text: string) {
  const sent = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text, enter: true } });
  assert.ok(sent.status < 300, sent.body);
}

async function open(options: BrowserContextOptions, uid: string, theme: 'light' | 'dark' = 'light', on = browser) {
  for (const previous of on.contexts()) await previous.close();
  const ctx = await on.newContext({ ...options, colorScheme: theme });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((theme) => {
    localStorage.setItem('ah.view', 'gui');
    localStorage.setItem('ah.theme', theme);
  }, theme);
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
  return { ctx, page, errors };
}

const field = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
const cards = (page: Page) => page.locator('.composer .snippet.quote');
const nextSend = (page: Page) => page.waitForRequest((r) => r.method() === 'POST' && /\/send$/.test(r.url()), { timeout: 15_000 }).then((r) => (r.postDataJSON() as { text: string }).text);
const quote = (page: Page, uid: string, body: string) => page.evaluate(([uid, body]) => window.dispatchEvent(new CustomEvent('ah:snippet', { detail: { uid, kind: 'quote', body } })), [uid, body]);
/** What the box says, whole: what Select All and Copy give, with the caret put back where it was. */
async function said(page: Page) {
  const at = await field(page).evaluate((el: HTMLTextAreaElement) => {
    const w = window as unknown as { copied?: string };
    if (w.copied === undefined) window.addEventListener('copy', (e) => void (w.copied = e.clipboardData!.getData('text/plain')));
    w.copied = '';
    return [el.selectionStart, el.selectionEnd];
  });
  await field(page).press('Control+a');
  await page.keyboard.press('Control+c');
  // Plain words are the browser's own copy, which says nothing here.
  return field(page).evaluate((el: HTMLTextAreaElement, at) => (el.setSelectionRange(at[0], at[1]), (window as unknown as { copied: string }).copied || el.value), at);
}
const press = async (page: Page, key: string, times = 1) => {
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
};

/** A finger across a block of the last reply, to the right. */
async function swipe(page: Page, words: string) {
  const block = page.locator('.gui .msg').last().locator('.md p, .md li', { hasText: words }).last();
  await block.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const r = (await block.boundingBox())!;
  const [x, y] = [r.x + 60, r.y + Math.min(r.height / 2, 12)];
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', dx = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }] });
  await touch('touchStart');
  for (let dx = 8; dx <= 104; dx += 8) await touch('touchMove', dx);
  await touch('touchEnd');
}

/** Each card and each line of your words in the box, from the top: where it starts and ends. */
const layout = (page: Page) =>
  page.locator('.composer .mention-layer').evaluate((layer) => {
    const out: { what: string; top: number; bottom: number }[] = [];
    for (const card of layer.querySelectorAll('.snippet')) {
      const r = card.getBoundingClientRect();
      out.push({ what: 'card', top: r.top, bottom: r.bottom });
    }
    for (const node of layer.childNodes) {
      if (node.nodeType !== 3 || !node.textContent!.replace(/[\u200b\s]/g, '')) continue;
      const range = document.createRange();
      const from = node.textContent!.search(/\S/);
      range.setStart(node, from);
      range.setEnd(node, node.textContent!.trimEnd().length);
      const r = range.getBoundingClientRect();
      out.push({ what: node.textContent!.trim(), top: r.top, bottom: r.bottom });
    }
    return out.sort((a, b) => a.top - b.top);
  });

test('phone: drag a paragraph to reply, write, drag another, write: each reply under its quote, sent in that order', { skip, timeout: 90_000 }, async () => {
  const uid = await session('orbit');
  const { ctx, page, errors } = await open(phone, uid);
  await swipe(page, 'is done. I read the module');
  await cards(page).first().waitFor({ timeout: 5_000 });
  await until(() => field(page).evaluate((el) => document.activeElement === el), 5_000, 'the keyboard in the box');
  await page.keyboard.type('Good, that was the slow part.');
  await swipe(page, 'Added a test');
  await until(async () => (await cards(page).count()) === 2, 5_000, 'the second quote');
  await page.keyboard.type('Does it cover an empty list?');
  const rows = await layout(page);
  assert.deepEqual(rows.map((r) => r.what), ['card', 'Good, that was the slow part.', 'card', 'Does it cover an empty list?']);
  for (const [i, r] of rows.entries()) if (i) assert.ok(r.top >= rows[i - 1].bottom - 1, `one under the other: ${JSON.stringify(rows)}`);
  if (shots) await page.locator('.composer').last().screenshot({ path: join(shots, 'phone-box.png') });
  const sent = nextSend(page);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  assert.equal(await sent, '> Step 30 is done. I read the module and moved the sort out of the render path.\n\nGood, that was the slow part.\n\n> Added a test for it\n\nDoes it cover an empty list?');
  await cards(page).first().waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('pictures: an answer to each of two paragraphs, on a phone and a desktop, light and dark', { skip: skip || (shots ? false : 'no AH_SESSION_SHOTS'), timeout: 120_000 }, async () => {
  const uid = await session('atlas');
  for (const [size, options] of [['phone', phone], ['desktop', { viewport: { width: 1180, height: 820 } }]] as const)
    for (const theme of ['light', 'dark'] as const) {
      const { ctx, page } = await open({ ...options, deviceScaleFactor: 2 }, uid, theme);
      await field(page).focus();
      await press(page, 'Control+a');
      await press(page, 'Backspace');
      for (const [body, words] of [['Step 30 is done. I read the module and moved the sort out of the render path.', 'Good, that was the slow part.'], ['Added a test for it', 'Does it cover an empty list?']]) {
        await quote(page, uid, body);
        // Before, the words under the quotes: a line each.
        if (process.env.AH_OLD_BOX && (await field(page).inputValue())) await press(page, 'Shift+Enter');
        await page.keyboard.type(words);
      }
      await page.waitForTimeout(500);
      await page.locator('.composer').last().screenshot({ path: join(shots!, `${process.env.AH_OLD_BOX ? 'before' : 'after'}-${size}-${theme}.png`) });
      await ctx.close();
    }
});

for (const [engine, kind, path] of ENGINES)
  test(`${engine}: a swipe right on your own message quotes it at the caret, never bare; a diagonal drag lets go and commits nothing`, { skip: skip || (path ? false : `no ${engine}`), timeout: 120_000 }, async (t) => {
    const mine = engine === 'Chromium' ? null : withoutWorker(await kind.launch({ executablePath: path }));
    t.after(() => mine?.close());
    const uid = await session(`own quote ${engine}`);
    const { ctx, page, errors } = await open(phone, uid, 'light', mine ?? browser);
    const bubble = page.locator('.gui-feed > .msg.user .bubble').last();
    await bubble.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    // The finger as pointer events, so every engine takes the same path through swipeQuote.ts:
    // sideways past the arm, then more down than sideways, then up.
    const drag = (points: Array<[number, number]>) =>
      bubble.evaluate((el, pts) => {
        const r = el.getBoundingClientRect();
        const [x, y] = [r.x + 40, r.y + Math.min(r.height / 2, 12)];
        const fire = (type: string, dx: number, dy: number) =>
          el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: x + dx, clientY: y + dy }));
        fire('pointerdown', 0, 0);
        for (const [dx, dy] of pts) fire('pointermove', dx, dy);
        const badge = !!document.querySelector('.swipe-badge');
        const transform = (el as HTMLElement).style.transform;
        fire('pointerup', pts.at(-1)![0], pts.at(-1)![1]);
        return { badge, transform };
      }, points);
    const diagonal = await drag([...Array.from({ length: 9 }, (_, i) => [10 * (i + 1), 0] as [number, number]), ...Array.from({ length: 6 }, (_, i) => [90, 20 * (i + 1)] as [number, number])]);
    assert.deepEqual(diagonal, { badge: false, transform: '' }, 'more down than sideways: it let go, badge gone, bubble back');
    await page.waitForTimeout(400);
    assert.equal(await cards(page).count(), 0, 'letting go committed nothing');
    assert.equal(await page.locator('.snippet.pill[data-kind="reuse"]').count(), 0);
    const straight = await drag(Array.from({ length: 9 }, (_, i) => [10 * (i + 1), i] as [number, number]));
    assert.equal(straight.badge, true, 'a true swipe arms, its badge standing');
    await cards(page).first().waitFor({ timeout: 5_000 });
    assert.match(await cards(page).first().innerText(), /Please do step 30\./, 'your own message, quoted');
    assert.equal(await page.locator('.snippet.pill[data-kind="reuse"]').count(), 0, 'never bare as a reused prompt');
    await page.keyboard.type('again, please');
    const sent = nextSend(page);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    assert.equal(await sent, '> Please do step 30.\n\nagain, please', 'sent as quoted lines over the new words');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

const A = 'The first paragraph of the plan, which is long enough to be cut in the box, and then some.';
const B = 'The second paragraph.';
const whole = `> ${A}\n\nyes to this\n\n> ${B}\n\nnot this`;
type Row = [name: string, keys: (page: Page, uid: string) => Promise<unknown>, says: string];
const both = async (page: Page, uid: string) => {
  await quote(page, uid, A);
  await page.keyboard.type('yes to this');
  await quote(page, uid, B);
  await page.keyboard.type('not this');
};
const over = async (page: Page, uid: string) => {
  await page.keyboard.type('over');
  await quote(page, uid, B);
};
const ROWS: Row[] = [
  ['quote, write, quote, write', both, whole],
  ['the caret back over a quote with the arrows, and writing there', async (p, uid) => (await both(p, uid), await press(p, 'ArrowLeft', 9), await p.keyboard.type('!')), whole.replace('yes to this', 'yes to this!')],
  ['and forward over it', async (p, uid) => (await both(p, uid), await press(p, 'ArrowLeft', 9), await press(p, 'ArrowRight'), await p.keyboard.type('!')), whole.replace('not this', '!not this')],
  ['arrow up over a quote', async (p, uid) => (await both(p, uid), await press(p, 'ArrowUp'), await press(p, 'End'), await p.keyboard.type('!')), whole.replace('yes to this', 'yes to this!')],
  ['and down again', async (p, uid) => (await both(p, uid), await press(p, 'ArrowUp'), await press(p, 'ArrowDown'), await press(p, 'End'), await p.keyboard.type('!')), `${whole}!`],
  ['writing over a quote that begins the message', async (p, uid) => (await quote(p, uid, B), await p.keyboard.type('x'), await press(p, 'Control+Home'), await p.keyboard.type('hello')), `hello\n\n> ${B}\n\nx`],
  ['the caret in the middle of a line: the quote goes under it', async (p, uid) => (await p.keyboard.type('one two'), await press(p, 'ArrowLeft', 3), await quote(p, uid, B), await p.keyboard.type('x')), `one two\n\n> ${B}\n\nx`],
  ['select all and type over it', async (p, uid) => (await both(p, uid), await press(p, 'Control+a'), await p.keyboard.type('new')), 'new'],
  // Firefox has no undo for a box that was emptied, plain words neither (so before quotes stood in it): some words stay there.
  ['the quotes and the last words cut, undo', async (p, uid) => (await both(p, uid), await press(p, 'Control+Home'), await p.keyboard.type('stays'), await press(p, 'Control+Shift+End'), await press(p, 'Control+x'), assert.equal(await said(p), 'stays'), await press(p, 'Control+z')), `stays\n\n${whole}`],
  ['select all, cut, undo', async (p, uid) => (await both(p, uid), await press(p, 'Control+a'), await press(p, 'Control+x'), assert.equal(await said(p), ''), await press(p, 'Control+z')), whole],
  ['cut and paste: the quotes are quotes again', async (p, uid) => (await both(p, uid), await press(p, 'Control+a'), await press(p, 'Control+x'), await press(p, 'Control+v'), assert.equal(await cards(p).count(), 2)), whole],
  ['a quote picked with the shift arrows goes whole, and undo brings it back', async (p, uid) => (await both(p, uid), await press(p, 'Home'), await press(p, 'Shift+ArrowLeft', 2), await press(p, 'Backspace'), assert.equal((await said(p)).includes('second'), false), await press(p, 'Control+z')), whole],
  ['Backspace marks it, and a second takes it out', async (p, uid) => {
    await over(p, uid);
    await press(p, 'Backspace');
    await p.locator('.snippet.quote[data-marked]').waitFor({ timeout: 3_000 });
    assert.match(await field(p).inputValue(), /^over\n.*The second/, 'still there');
    await press(p, 'Backspace');
  }, 'over'],
  ['undo brings it back in its place, and you write on under it', async (p, uid) => (await over(p, uid), await press(p, 'Backspace', 2), await press(p, 'Control+z'), await cards(p).waitFor({ timeout: 3_000 }), await press(p, 'Control+End'), await p.keyboard.type('x')), `over\n\n> ${B}\n\nx`],
  ['Delete at the end of the line over it, twice', async (p, uid) => (await over(p, uid), await p.keyboard.type('under'), await press(p, 'ArrowUp'), await press(p, 'End'), await press(p, 'Delete', 2)), 'over\nunder'],
  ['its × takes it out, and joins your words with a line break', async (p, uid) => (await over(p, uid), await p.keyboard.type('under'), await cards(p).getByRole('button', { name: 'Remove Quoted reply' }).click(), await p.keyboard.type('!')), 'over!\nunder'],
  ['a quote taken out, the box emptied, and the first letter after that', async (p, uid) => (await over(p, uid), await press(p, 'Backspace', 2), await press(p, 'Control+a'), await press(p, 'Backspace'), await p.keyboard.type('over')), 'over'],
  ['two lines under a quote', async (p, uid) => (await quote(p, uid, B), await p.keyboard.type('one'), await press(p, 'Shift+Enter'), await p.keyboard.type('two')), `> ${B}\n\none\ntwo`],
  ['Hebrew over and under an English quote', async (p, uid) => (await p.keyboard.type('שלום לך'), await quote(p, uid, B), await p.keyboard.type('כן, בדיוק'), await press(p, 'Home'), await p.keyboard.type('א')), `שלום לך\n\n> ${B}\n\nאכן, בדיוק`],
  ['your own "> " lines stay words while you write', async (p) => p.keyboard.type('> mine'), '> mine'],
];

for (const [engine, kind, path] of ENGINES)
  test(`${engine}: the caret, the keys, copy, cut and undo go on working through the whole message, over its quotes`, { skip: skip || (path ? false : `no ${engine}`), timeout: 170_000 }, async (t) => {
    const mine = engine === 'Chromium' ? null : withoutWorker(await kind.launch({ executablePath: path }));
    t.after(() => mine?.close());
    const uid = await session(`atlas ${engine}`);
    const { ctx, page, errors } = await open(narrow, uid, 'light', mine ?? browser);
    page.setDefaultTimeout(8_000);
    const wrong: string[] = [];
    for (const [name, keys, says] of ROWS) {
      if (engine === 'Firefox' && name === 'select all, cut, undo') continue;
      await field(page).focus();
      await press(page, 'Control+a');
      await press(page, 'Backspace');
      await until(async () => (await field(page).inputValue()) === '', 3_000, 'an empty box');
      try {
        await keys(page, uid);
        const got = await said(page);
        if (got !== says) wrong.push(`${name}: ${JSON.stringify(got)}, not ${JSON.stringify(says)}`);
      } catch (e) {
        wrong.push(`${name}: ${(e as Error).message.split('\n').slice(0, 4).join(' ')}`);
      }
    }
    assert.deepEqual(wrong, [], `${wrong.length} of ${ROWS.length} wrong`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('a draft with quotes: the same after a reload, on another device, from the queue and from what you sent before', { skip, timeout: 120_000 }, async () => {
  const uid = await session('studio');
  let { ctx, page, errors } = await open(narrow, uid);
  const same = async (where: string) => {
    await until(async () => (await cards(page).count()) === 2, 15_000, `both quotes ${where}`);
    assert.equal(await said(page), whole, where);
  };
  await field(page).focus();
  // What reads quotes loads once the page is idle, on a slow computer after the first words: a draft saved before it is
  // here goes without naming its quote (the rows on that part arriving late). So one is drawn first, and let go of.
  await quote(page, uid, B);
  await cards(page).first().waitFor({ timeout: 15_000 });
  await press(page, 'Control+a');
  await press(page, 'Backspace');
  const kept = page.waitForRequest((r) => r.method() === 'PUT' && /\/draft$/.test(r.url()) && r.postDataJSON()?.text === whole, { timeout: 15_000 });
  await both(page, uid);
  assert.deepEqual((await kept).postDataJSON().parts, [{ kind: 'quote', body: A }], 'an older box still draws the first as a card');
  await until(async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft?.text === whole, 10_000, 'the draft on the host');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await same('after a reload');
  // Another device: a page of its own, with nothing kept from this one.
  await ctx.close();
  ({ ctx, page, errors } = await open(phone, uid));
  await same('on another device');
  // Queued behind a working agent, then taken out to edit.
  await say(uid, 'SLOW 60000');
  await until(async () => (await windowOf(uid)).status === 'busy', 15_000, 'the agent works');
  const sent = nextSend(page);
  await page.getByRole('button', { name: /^(Send|Queue)/ }).first().click();
  assert.equal(await sent, whole);
  await page.locator('button.queue-fold').click();
  // The list may be open before the host has the message: its buttons come then, and take no press in their first moment.
  const change = page.locator('.queue-rows').getByRole('button', { name: /^Change/ }).first();
  await bare(change);
  await change.click();
  await same('from the queue');
  // Sent before, called back with the arrow.
  await field(page).focus();
  await press(page, 'Control+a');
  await press(page, 'Backspace');
  await press(page, 'ArrowUp');
  await same('from what you sent before');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('an input method goes on under a quote, and over one that begins the message', { skip, timeout: 60_000 }, async () => {
  const uid = await session('vela');
  const { ctx, page, errors } = await open(narrow, uid);
  const cdp = await ctx.newCDPSession(page);
  const compose = async (steps: string[], word: string) => {
    for (const text of steps) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    await cdp.send('Input.insertText', { text: word });
  };
  await quote(page, uid, B);
  await compose(['に', 'にほ', 'にほん'], '日本');
  await page.keyboard.type('!');
  assert.equal(await said(page), `> ${B}\n\n日本!`);
  await press(page, 'Control+Home');
  await compose(['う', 'うえ'], '上');
  await page.keyboard.type('x');
  assert.equal(await said(page), `上x\n\n> ${B}\n\n日本!`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a long message with quotes scrolls inside the box, each card on its lines; a long quote stays short there and goes whole', { skip, timeout: 60_000 }, async () => {
  const uid = await session('lyra');
  const { ctx, page, errors } = await open(narrow, uid);
  const long = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of a long answer, with some more words in it.`).join('\n');
  await field(page).focus();
  for (const body of [long, B, `${B} Again.`]) {
    await quote(page, uid, body);
    await page.keyboard.type('What I say to it, in a line that is long enough to be wrapped once on a phone.');
  }
  const box = (await page.locator('.composer textarea').boundingBox())!;
  const rows = await layout(page);
  assert.equal(rows.filter((r) => r.what === 'card').length, 3);
  for (const [i, r] of rows.entries()) if (i) assert.ok(r.top >= rows[i - 1].bottom - 1, `one under the other: ${JSON.stringify(rows)}`);
  assert.ok(Math.max(...rows.filter((r) => r.what === 'card').map((r) => r.bottom - r.top)) < 70, 'a long quote is short');
  const last = rows.at(-1)!;
  assert.ok(last.top >= box.y - 1 && last.bottom <= box.y + box.height + 1, `where you write is in sight: ${JSON.stringify({ last, box })}`);
  assert.ok((await said(page)).includes('> Line 30 of a long answer'), 'and it goes whole');
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** A session whose box has a draft with a file and a quote in it, the late part that draws them (web/quotes.ts) answered by `late`. */
async function lateDraft(label: string, late: () => Promise<boolean>) {
  const uid = await session(label);
  writeFileSync(`${ah.dir}/files/${label}/notes.txt`, 'made up');
  const text = `Read @notes.txt first.\n\n> ${B}\n\ntwo`;
  await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { body: { text, device: 'iPhone', client: 'app-1' } });
  for (const previous of browser.contexts()) await previous.close();
  const ctx = await browser.newContext(narrow);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let asked = 0;
  await page.route(/\/assets\/(quotes|MentionLayer)-[^/]*\.js$/, async (route) => (asked++, (await late()) ? route.continue() : route.abort()));
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await until(async () => (await field(page).inputValue()) === text, 15_000, 'every word of the draft meanwhile');
  await until(async () => asked > 0, 10_000, 'the part asked for');
  return { uid, ctx, page, errors, text };
}
/** Whether the box's words can be read: its own letters, or the layer's over them. */
const readable = (page: Page) =>
  field(page).evaluate((el) => {
    const seen = (e: Element) => !/^rgba\(.*, 0\)$|^transparent$/.test(getComputedStyle(e).webkitTextFillColor);
    const layer = el.parentElement!.querySelector('.mention-layer');
    return { own: seen(el), layer: !!layer && seen(layer) && layer.textContent!.includes('first.') };
  });

test('the part that draws chips and quotes held back: the words stay readable, a quote dragged in meanwhile takes the keyboard and its place', { skip, timeout: 60_000 }, async () => {
  let go = () => {};
  const held = new Promise<boolean>((resolve) => (go = () => resolve(true)));
  const { uid, ctx, page, errors, text } = await lateDraft('cygnus', () => held);
  assert.deepEqual(await readable(page), { own: true, layer: false });
  await field(page).focus();
  await press(page, 'Control+End');
  await page.keyboard.type(' more');
  assert.equal(await said(page), `${text} more`);
  await field(page).blur();
  await quote(page, uid, A);
  await until(() => field(page).evaluate((el) => document.activeElement === el), 2_000, 'the keyboard, without waiting for it');
  await page.waitForTimeout(2_000);
  assert.deepEqual(await readable(page), { own: true, layer: false }, 'two seconds on');
  go();
  await until(async () => (await cards(page).count()) === 2 && (await page.locator('.composer .mention-chip').count()) === 1, 10_000, 'both cards and the file');
  assert.deepEqual(await readable(page), { own: false, layer: true });
  await page.keyboard.type('three');
  assert.equal(await said(page), `${text} more\n\n> ${A}\n\nthree`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a quote before that part is there: in the text at once, what you type goes under it, wherever the part arrives', { skip, timeout: 90_000 }, async () => {
  const uid = await session('delphinus');
  for (const previous of browser.contexts()) await previous.close();
  const ctx = await browser.newContext(narrow);
  await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const got: string[] = [];
  const steps: ((p: Page) => Promise<unknown>)[] = [];
  for (const [body, words] of [[A, 'yes to this'], [B, 'not this']]) {
    steps.push((p) => quote(p, uid, body));
    for (const letter of words) steps.push((p) => p.keyboard.type(letter));
  }
  // After the first quote, in its first word, before and after the second, in the last word, and not at all.
  for (const arrives of [1, 4, 12, 13, 17, null]) {
    const page = await ctx.newPage();
    let go = (_: boolean) => {};
    const held = new Promise<boolean>((resolve) => (go = resolve));
    await page.route(/\/assets\/quotes-[^/]*\.js$/, async (route) => ((await held) ? route.continue() : route.abort()));
    await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
    await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
    for (const [i, step] of steps.entries()) {
      await step(page);
      // In the same turn as the drop: no key can come between.
      if (i === 0) got.push(`${arrives}: ${(await field(page).inputValue()).includes(A.slice(0, 12)) ? 'at once' : 'LATE'}`);
      if (i + 1 !== arrives) continue;
      go(true);
      await until(async () => (await cards(page).count()) > 0, 10_000, `cards, after ${arrives}`);
    }
    got.push(await said(page));
    if (arrives === null) {
      go(false);
      const sent = nextSend(page);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      got.push(await sent);
    } else {
      assert.equal(await cards(page).count(), 2);
      await press(page, 'Control+a');
      await press(page, 'Backspace');
    }
    await page.close();
  }
  assert.deepEqual(got, [1, 4, 12, 13, 17, null].flatMap((n) => [`${n}: at once`, whole, ...(n === null ? [whole] : [])]));
  await ctx.close();
});

for (const when of ['before', 'after'] as const)
  test(`that part arriving ${when} the words are saved: ${when === 'before' ? 'one save goes, with the quote' : 'nothing goes again, which could bring back a draft sent or cleared elsewhere'}`, { skip, timeout: 60_000 }, async () => {
    const uid = await session(`eridanus ${when}`);
    for (const previous of browser.contexts()) await previous.close();
    const ctx = await browser.newContext(narrow);
    await ctx.addInitScript((longer) => {
      localStorage.setItem('ah.view', 'gui');
      // The wait before a save (700 ms, useDraftSync.ts), long enough here for that part to come within it on any computer.
      const set = window.setTimeout;
      if (longer) window.setTimeout = ((f: TimerHandler, ms?: number, ...rest: unknown[]) => set(f, ms === 700 ? 5_000 : ms, ...rest)) as typeof window.setTimeout;
    }, when === 'before');
    const page = await ctx.newPage();
    let go = () => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    await page.route(/\/assets\/quotes-[^/]*\.js$/, async (route) => (await held, route.continue()));
    const saves: unknown[] = [];
    page.on('request', (r) => r.method() === 'PUT' && /\/draft$/.test(r.url()) && saves.push(r.postDataJSON().text === whole ? (r.postDataJSON().parts ?? 'none') : r.postDataJSON().text));
    await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
    await page.locator('.gui .msg').first().waitFor({ timeout: 20_000 });
    await field(page).focus();
    await both(page, uid);
    const draft = async () => (await http(ah, 'GET', `/api/sessions/${uid}/draft`)).json().draft;
    if (when === 'after') await until(async () => (await draft())?.text === whole, 10_000, 'the words on the host, without waiting for that part');
    go();
    await until(async () => (await cards(page).count()) === 2, 10_000, 'both cards');
    if (when === 'before') {
      assert.deepEqual(saves, [], 'not saved yet');
      await until(async () => (await draft())?.text === whole, 10_000, 'the draft on the host');
    }
    await page.waitForTimeout(2_000);
    assert.deepEqual(saves, [when === 'before' ? [{ kind: 'quote', body: A }] : 'none']);
    assert.equal((await draft()).text, whole);
    assert.equal(await said(page), whole, 'what you wrote stays in the box');
    await ctx.close();
  });

test('that part arriving under an input method: its words go on, and the card comes once they are in', { skip, timeout: 60_000 }, async () => {
  let go = () => {};
  const held = new Promise<boolean>((resolve) => (go = () => resolve(true)));
  const { uid, ctx, page, errors, text } = await lateDraft('dorado', () => held);
  const cdp = await ctx.newCDPSession(page);
  const compose = (text: string) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await field(page).focus();
  await press(page, 'Control+End');
  await quote(page, uid, A);
  await compose('に');
  go();
  // The file's chip is drawn by the same part: it's here.
  await page.locator('.composer .mention-chip').waitFor({ timeout: 10_000 });
  assert.equal(await cards(page).count(), 0, 'nothing moves under words not in yet');
  await compose('にほん');
  await cdp.send('Input.insertText', { text: '日本' });
  await until(async () => (await cards(page).count()) === 2, 5_000, 'both cards');
  await page.keyboard.type('!');
  assert.equal(await said(page), `${text}\n\n> ${A}\n\n日本!`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the part that draws chips and quotes refused: the words stay readable, and what you type goes with them', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors, text } = await lateDraft('corvus', async () => false);
  await field(page).focus();
  await press(page, 'Control+End');
  await page.keyboard.type(' and more');
  await page.waitForTimeout(1_000);
  assert.deepEqual(await readable(page), { own: true, layer: false });
  const sent = nextSend(page);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  assert.equal(await sent, `${text} and more`);
  assert.deepEqual(errors, []);
  await ctx.close();
});
