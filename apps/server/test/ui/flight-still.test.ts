// A message you send flies from the box up to its place (SES-10), and nothing else moves with it: the words above
// stand still as it flies and as the host's copy takes its place, and so do a request's answers under it. The flight
// starts below the conversation's end; the feed, following its end, went down to it and came back (44 px, twice).
//
// Every frame, from the first that has the message. Real page → disposable host → stand-in agents → Chromium.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed, transcriptFile, windows } from '../fake-agents.ts';
import { DEFAULT_PRESETS } from '../../server/config.ts';
import { chrome } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const COMPUTER = { viewport: { width: 1280, height: 800 } };
const PHONE = { ...devices['iPhone 15 Pro'] };
let ah: Awaited<ReturnType<typeof startBed>>;
let askingHost: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let uid: string;
let write: (type: 'user' | 'assistant', text: string) => void;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-flight-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  // One with a conversation behind it that asks before it runs a command, and goes on asking whatever is typed.
  const asks = join(scratch, 'asks.mjs');
  writeFileSync(
    asks,
    `import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
for (let n = 0; n < 20; n++) appendFileSync(join(dir, id + '.jsonl'), JSON.stringify({ type: n % 2 ? 'assistant' : 'user', uuid: 'm' + n, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: n % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: 'Message ' + n + '. ' + 'Some words to scroll past. '.repeat(8) }] } }) + '\\n');
await import(${JSON.stringify(new URL('../fixtures/picker.js', import.meta.url).href)});
`,
  );
  const { waitingPatterns } = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
  // Named claude: a session takes a conversation of its own agent only.
  const asking = { id: 'claude', name: 'Asks', command: `exec ${process.execPath} ${asks} permission ${scratch}/keys.log`, match: '^node$', waitingPatterns, questions: 'claude', feed: 'claude',
    // Its settings stand on a phone's one line too, beside your words.
    models: [{ id: 'opus', name: 'Opus 5.6', args: [], isDefault: true }, { id: 'sonnet', name: 'Sonnet 5.6', args: [] }] };
  ah = await startBed({}, { AH_DIST: dist });
  askingHost = await startBed({ presets: [asking] }, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  const w = await launch(ah, 'claude', ah.project, 'Orbit notes');
  uid = w.uid;
  await say(ah, uid, 'Hello');
  let n = 0;
  write = (type, text) => appendFileSync(transcriptFile(ah, w.harnessId)!, `${JSON.stringify({ type, uuid: `w-${++n}`, timestamp: new Date().toISOString(), sessionId: w.harnessId, message: { role: type, content: [{ type: 'text', text }] } })}\n`);
  for (let i = 0; i < 12; i++) write(i % 2 ? 'assistant' : 'user', `Message ${i}. ${'Some words to scroll past. '.repeat(8)}`);
  write('assistant', 'The last words.');
});
after(async () => {
  await browser?.close();
  if (askingHost) await cleanup(askingHost);
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

async function open(to: string, options: BrowserContextOptions, host = ah) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  page.setDefaultTimeout(20_000);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${host.port}/#${to}`, { waitUntil: 'networkidle' });
  await page.locator('.gui-feed .msg').last().waitFor();
  return { ctx, page };
}

type Frame = { at: number; stands: number; end: number; away: boolean; landed: boolean; flew: boolean; hidden: number };
/**
 * Sends `text`; for each frame from the first that has it, where the last of `what` stands, how far the conversation's
 * laid-out end is from the view's, and whether Latest shows. Until 250 ms past the landing, however long the host takes:
 * a busy one takes seconds. `ms`: until then at most, for a message that never lands, or whose landing doesn't matter.
 */
async function send(page: Page, text: string, what: string, ms = 15_000): Promise<Frame[]> {
  const box = page.locator('.composer textarea');
  await box.fill(text);
  await page.waitForTimeout(300);
  const seen = page.evaluate(
    ([text, what, ms]) =>
      new Promise<Frame[]>((done) => {
        const mark = document.querySelectorAll(what);
        const still = mark[mark.length - 1];
        const feed = document.querySelector<HTMLElement>('.gui-feed')!;
        const scroller = feed.parentElement!;
        const out: Frame[] = [];
        const began = performance.now();
        let sent = 0;
        let landed = 0;
        const look = () => {
          const now = performance.now();
          const mine = [...document.querySelectorAll('.msg.user')].filter((m) => m.textContent!.includes(text)).at(-1);
          if (mine) {
            sent ||= now;
            if (!landed && !mine.classList.contains('pending')) landed = now;
            out.push({
              at: Math.round(now - sent),
              stands: Math.round(still.getBoundingClientRect().top * 10) / 10,
              end: Math.round(feed.offsetHeight - scroller.clientHeight - scroller.scrollTop),
              away: !!document.querySelector('.gui-latest'),
              landed: !!landed,
              flew: !!mine.querySelector('.bubble')?.getAnimations().length && mine.classList.contains('flown'),
              hidden: Math.max(0, Math.round((mine.querySelector('.bubble') ?? mine).getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom)),
            });
          }
          if ((landed && now - landed > 250) || (sent && now - sent > ms) || now - began > ms + 10_000) done(out);
          else requestAnimationFrame(look);
        };
        look();
      }),
    [text, what, ms] as const,
  );
  // A finger's Return is a new line: it presses Send.
  if (await page.evaluate(() => matchMedia('(hover: none)').matches)) await page.locator('.send-btn').filter({ visible: true }).last().tap();
  else await box.press('Enter');
  return seen;
}
const places = (seen: Frame[]) => [...new Set(seen.map((f) => f.stands))];
const say1 = (seen: Frame[]) => seen.filter((f, i) => !i || f.stands !== seen[i - 1].stands).map((f) => `${f.at} ms: ${f.stands}`).join(', ');
/** Free to take a message as it's sent, not into its queue: past the moment a send counts as working. */
const idle = async () => {
  await until(async () => ['idle', 'attention'].includes((await windows(ah)).find((w) => w.uid === uid)?.status), 20_000, 'idle');
  await new Promise((r) => setTimeout(r, 5200));
  await until(async () => ['idle', 'attention'].includes((await windows(ah)).find((w) => w.uid === uid)?.status), 20_000, 'idle');
};

for (const [where, options, flies] of [
  ['computer', COMPUTER, true],
  ['phone', PHONE, true],
  ['computer, Reduce Motion', { ...COMPUTER, reducedMotion: 'reduce' }, false],
] as [string, BrowserContextOptions, boolean][]) {
  test(`${where}: the words above stand still while a message flies and as the host's copy lands`, { skip, timeout: 150_000 }, async () => {
    const { ctx, page } = await open(uid, options);
    for (let i = 1; i <= 3; i++) {
      await idle();
      const seen = await send(page, `SLOW 1500 ${where} ${i}`, '.msg.agent');
      assert.equal(seen.some((f) => f.flew), flies, 'it flew');
      assert.ok(seen.at(-1)!.landed, 'and landed');
      assert.equal(places(seen).length, 1, `send ${i}: the words above moved: ${say1(seen)}`);
      assert.ok(!seen.some((f) => f.away), 'at the end throughout');
      assert.deepEqual([...new Set(seen.map((f) => f.hidden))], [0], 'the message is seen whole all the way: nothing of it under the edge of the feed');
    }
    await ctx.close();
  });
}

// The host's copy often is here before its answer to the send: both stood in the conversation until that came, and
// the words above went up by a message. Every change of the page is looked at, not only those a frame caught.
for (const held of [0, 700]) {
  test(`the message sent and the host's copy of it never stand there together (the send's answer ${held ? `${held} ms late` : 'as it comes'})`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(uid, COMPUTER);
    await page.route('**/api/sessions/*/send', async (route) => {
      const response = await route.fetch();
      await new Promise((r) => setTimeout(r, held));
      await route.fulfill({ response });
    });
    await idle();
    const text = `SLOW 1500 once ${held}`;
    await page.evaluate((text) => {
      const most = { now: 0 };
      Object.assign(window, { most });
      const count = () => (most.now = Math.max(most.now, [...document.querySelectorAll('.gui-feed .msg.user')].filter((m) => m.textContent!.includes(text)).length));
      new MutationObserver(count).observe(document.querySelector('.gui-feed')!, { childList: true, subtree: true });
    }, text);
    const answered = page.waitForResponse('**/api/sessions/*/send');
    const seen = await send(page, text, '.msg.agent');
    assert.ok(seen.at(-1)!.landed, 'it landed');
    await answered;
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => (window as unknown as { most: { now: number } }).most.now), 1, 'one of it at a time');
    assert.equal(await page.locator('.msg.user', { hasText: text }).count(), 1, 'and it is still there');
    assert.equal(places(seen).length, 1, `the words above moved: ${say1(seen)}`);
    await ctx.close();
  });
}

for (const [where, options] of [['computer', COMPUTER], ['phone', PHONE]] as [string, BrowserContextOptions][]) {
  test(`${where}: a request's answers stand still while a message is sent over them`, { skip, timeout: 60_000 }, async () => {
    const { uid: asks } = (await http(askingHost, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${askingHost.dir}/files` } })).json();
    await until(async () => (await windows(askingHost)).find((w) => w.uid === asks)?.status === 'waiting', 20_000, 'the request');
    const { ctx, page } = await open(asks, options, askingHost);
    await page.locator('.approval .ask-option').last().waitFor();
    await page.waitForTimeout(700);
    const before = (await page.locator('.approval .ask-option').last().boundingBox())!.y;
    const seen = await send(page, `Not that one ${where}`, '.approval .ask-option', 900);
    assert.ok(seen.some((f) => f.flew), 'it flew');
    assert.deepEqual(places(seen), [Math.round(before * 10) / 10], `the last answer moved: ${say1(seen)}`);
    await ctx.close();
  });
}

test("phone: a request's answers stay as you come into the box and write a line; it opens at your words' second, and stays so", { skip, timeout: 60_000 }, async () => {
  const { uid: asks } = (await http(askingHost, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${askingHost.dir}/files` } })).json();
  await until(async () => (await windows(askingHost)).find((w) => w.uid === asks)?.status === 'waiting', 20_000, 'the request');
  const { ctx, page } = await open(asks, PHONE, askingHost);
  await page.locator('.approval .ask-option').last().waitFor();
  await page.waitForTimeout(700);
  // Where the last answer is, and how high the box, in every frame while something is done.
  const during = async (does: () => Promise<unknown>) => {
    await page.evaluate(() => {
      const seen = new Set<string>();
      const all = { seen, on: true };
      Object.assign(window, { all });
      const look = () => {
        const answer = [...document.querySelectorAll('.approval .ask-option')].at(-1)!.getBoundingClientRect();
        seen.add(`${Math.round(answer.top)} over ${Math.round(document.querySelector('form.composer')!.getBoundingClientRect().height)}`);
        if (all.on) requestAnimationFrame(look);
      };
      look();
    });
    await does();
    await page.waitForTimeout(700);
    return page.evaluate(() => { const { all } = window as unknown as { all: { seen: Set<string>; on: boolean } }; all.on = false; return [...all.seen]; });
  };
  const words = page.locator('.composer textarea');
  const [rest] = await during(async () => {});
  assert.match(rest!, / over 56$/, 'one line');
  assert.deepEqual(await during(() => words.tap()), [rest], 'come into');
  assert.ok(await words.evaluate((el) => el === document.activeElement), 'the keyboard is in your words');
  assert.deepEqual(await during(() => words.pressSequentially('Not that one')), [rest], 'a line written');
  // All of it at hand on that line: +, the settings, Send.
  for (const part of ['.composer-add', '.composer-options-btn', '.send-btn']) {
    const at = (await page.locator(`.composer ${part}`).boundingBox())!;
    assert.ok(at.width >= 44 && at.height >= 44, `${part}: ${at.width} by ${at.height}`);
    assert.ok(await page.evaluate(([x, y, part]) => !!document.elementFromPoint(x as number, y as number)?.closest(part as string), [at.x + at.width / 2, at.y + at.height / 2, part]), `${part} can be pressed`);
  }
  if (process.env.AH_BOX_SHOTS) await page.screenshot({ path: join(process.env.AH_BOX_SHOTS, 'phone-under-a-request.png') });
  assert.deepEqual(await during(() => page.locator('.composer textarea').blur()), [rest], 'left with a line in it');
  await words.fill('Not that one: look at the other folder first, then say what you would change there');
  await page.locator('.composer[data-open]').waitFor();
  const [grown, ...more] = await during(async () => {});
  assert.deepEqual(more, [], 'and stands still');
  assert.ok(Number(grown!.split(' ').at(-1)) > 56, `it opens at the second line: ${rest}, then ${grown}`);
  // The answers are free of it, however high it is.
  const clear = () => page.evaluate(() => {
    const top = document.querySelector('form.composer')!.getBoundingClientRect().top;
    return [...document.querySelectorAll('.approval .ask-option')].map((el) => el.getBoundingClientRect()).every((r) => r.bottom <= top && !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.ask-option'));
  });
  assert.ok(await clear(), 'every answer can be pressed over it');
  if (process.env.AH_BOX_SHOTS) await page.screenshot({ path: join(process.env.AH_BOX_SHOTS, 'phone-under-a-request-open.png') });
  await words.fill('Not that one');
  assert.equal(await page.locator('.composer[data-open]').count(), 1, 'open it stays, not to and fro at the line’s end');
  await ctx.close();
});

test("phone: the box goes back to one line as a long message leaves it, and the conversation goes to its end, no further", { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open(uid, PHONE);
  await idle();
  const seen = await send(page, `SLOW 1500 ${'a message over several lines of a phone '.repeat(4)}`.trim(), '.msg.agent');
  assert.ok(seen.some((f) => f.flew), 'it flew');
  assert.deepEqual([...new Set(seen.map((f) => f.end))], [0], 'the end of what is there, in every frame');
  await ctx.close();
});

test('words that arrive while a message flies are followed to their end, and no further', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open(uid, COMPUTER);
  await idle();
  const sent = send(page, 'SLOW 1500 more', '.msg.agent', 1500);
  // Looked for in every frame: a locator's wait pauses up to half a second between looks, and the bubble may stand for less.
  await page.waitForFunction(() => document.querySelector('.msg.user.pending'));
  write('assistant', 'Something said meanwhile. '.repeat(20));
  const seen = await sent;
  assert.ok(seen.some((f) => f.flew), 'it flew');
  assert.deepEqual([...new Set(seen.map((f) => f.end))], [0], 'the end of what is there, in every frame');
  assert.ok(!seen.some((f) => f.away), 'at the end throughout');
  await ctx.close();
});
