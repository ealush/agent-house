// A tap answers the request you've had before you, never the one that took its place under your finger
// (web/standing.ts): real page → disposable host → a stand-in agent that asks one permission right after
// another and writes down every key it gets. Two presses in a row are one answer, in Chat and in the
// terminal, with a finger and with a mouse; and what an agent decides to ask you (jobs) the same.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';
import { state, tool } from '../hosts-bed.ts';
import { chrome } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';

// The next prompt is on screen the moment one is answered, in its place; with $3 the agent works that many
// seconds first. "plain" has no rows to pick, so ah shows an Approve and a Deny; "questions" asks two, then
// whether to send them.
const AGENT = `#!/bin/bash
log=$1; n=1; rows='\\n ❯ 1. Yes\\n   2. No\\n'; [ "$2" = plain ] && rows='\\n'
foot='\\n────────────\\n  4. Chat about this\\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel\\n'
while true; do
  if [ "$2" = questions ]; then
    case $((n % 3)) in
      1) printf '\\033[2J\\033[H←  ☐ Color  ☐ Size  ✔ Submit  →\\nPick a color\\n❯ 1. Red\\n  2. Green\\n  3. Type something.'"$foot" ;;
      2) printf '\\033[2J\\033[H←  ☒ Color  ☐ Size  ✔ Submit  →\\nPick a size\\n❯ 1. Small\\n  2. Large\\n  3. Type something.'"$foot" ;;
      0) printf '\\033[2J\\033[H←  ☒ Color  ☒ Size  ✔ Submit  →\\nReview your answers\\n ● Pick a color\\n   → Red\\n ● Pick a size\\n   → Small\\nReady to submit your answers?\\n❯ 1. Submit answers\\n  2. Cancel\\n' ;;
    esac
  else
    printf '\\033[2J\\033[H Bash command\\n\\n   rm -rf build-%s\\n   Remove a build folder\\n\\n Do you want to proceed?'"$rows" $n
  fi
  IFS= read -rsn1 key
  printf '%s:%s\\n' $n "$key" >> "$log"
  n=$((n+1))
  [ -n "$3" ] && { printf '\\033[2J\\033[H✻ Working… (esc to interrupt)\\n'; sleep $3; }
done
`;

let ah: Ah;
let browser: Browser;
let scratch: string;
let dist: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-asktap-'));
  dist = process.env.AH_UI_DIST ?? join(scratch, 'dist');
  if (!process.env.AH_UI_DIST) execFileSync(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), AGENT);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' } });
  } finally {
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved.dist;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'zz-idle');
  browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  // An agent whose terminal just went can still be writing its last line here (cleanup, in helpers.ts).
  if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The session of a new stand-in, on screen, with what it was answered. */
async function asking(name: string, { view = 'gui', asks = 'rows', works = '', phone = false } = {}) {
  const log = join(scratch, `${name}.log`);
  writeFileSync(log, '');
  ah.tmux('new-window', '-t', 'it', '-n', name, `claude ${log} ${asks} ${works}`);
  const row = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === name);
  await until(async () => !!(await row())?.askId, 20_000, 'its first prompt');
  const page = await (await browser.newContext(phone ? { ...devices['iPhone 15 Pro'] } : { viewport: { width: 1440, height: 900 } })).newPage();
  await page.addInitScript((v) => localStorage.setItem('ah.view', v), view);
  await page.goto(`http://localhost:${ah.port}/#${(await row()).uid}`, { waitUntil: 'domcontentloaded' });
  const press = (x: number, y: number) => (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  return { page, row, press, answers: () => readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}

/** Prompt n is the one on screen: the last one stays until the host has seen the next. */
const shows = (page: Page, n: number) => page.waitForFunction((n) => [...document.querySelectorAll('.ask-banner, .approval')].some((e) => e.textContent!.includes(`build-${n}`)), n, { polling: 'raf', timeout: 20_000 });
/** The yes of the prompt on screen. */
const yes = (page: Page) => page.locator('button:visible').filter({ hasText: /^\s*(1\s*)?(Yes|Approve)\s*$/ }).first();
/** Where to press for prompt n, once it has been there long enough to read. The host says which one is up: the bar under a terminal needn't. */
const middle = async ({ page, row }: Awaited<ReturnType<typeof asking>>, n: number) => {
  await until(async () => (await row())?.ask?.text?.includes(`build-${n}`), 20_000, `prompt ${n}`);
  await yes(page).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(600);
  const b = (await yes(page).boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2] as const;
};

for (const view of ['gui', 'terminal'])
  for (const phone of [false, true])
    for (const asks of ['rows', 'plain'])
      test(`${view === 'gui' ? 'Chat' : 'Terminal'}, ${phone ? 'phone' : 'computer'}, ${asks === 'plain' ? 'Approve' : 'a picker'}: two presses in a row are one answer, and one is answered at once`, { skip, timeout: 60_000 }, async () => {
        const it = await asking(`zz-${view}-${phone ? 'p' : 'd'}-${asks}`, { view, asks, phone });
        const { page, press, answers } = it;
        for (const gap of [80, 150, 250]) {
          const had = answers().length;
          const [x, y] = await middle(it, had + 1);
          const from = Date.now();
          await press(x, y);
          await page.waitForTimeout(Math.max(0, gap - (Date.now() - from)));
          await press(x, y);
          await until(() => answers().length > had, 5000, 'the first press answers');
          await page.waitForTimeout(900);
          assert.equal(answers().length, had + 1, `presses ${gap} ms apart: ${answers().slice(had).join(' ')}`);
        }
        // A request that has stood takes your press at once.
        const had = answers().length;
        const [x, y] = await middle(it, had + 1);
        const sent = page.waitForRequest((r) => /\/(choose|answer)$/.test(r.url()), { timeout: 5000 });
        const from = Date.now();
        await press(x, y);
        await sent;
        // What the page adds; how long the host then takes to type it isn't this rule's.
        assert.ok(Date.now() - from < 350, `sent ${Date.now() - from} ms after the press`);
        await until(() => answers().length > had, 5000, 'one press answers');
        await page.context().close();
      });

for (const [view, asks] of [['gui', 'rows'], ['terminal', 'plain']])
  test(`${view === 'gui' ? 'Chat' : 'Terminal'}: a request that just came doesn’t feel a press, so none looks taken`, { skip, timeout: 60_000 }, async () => {
    const { page } = await asking(`zz-new-${view}`, { view, asks });
    // From the frame its yes is drawn in, each frame: what a press on it would reach.
    const { first, felt } = await page.evaluate(() => new Promise<{ first: boolean; felt: number }>((done) => {
      let since = 0;
      let first = false;
      const look = (now: number) => {
        const yes = [...document.querySelectorAll<HTMLElement>('.approval button, .ask-banner button')].find((b) => /^\s*(1\s*)?(Yes|Approve)\s*$/.test(b.textContent!) && b.offsetWidth);
        if (yes) {
          const r = yes.getBoundingClientRect();
          const on = yes.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          if (!since) [since, first] = [now, on];
          if (on) return done({ first, felt: now - since });
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }));
    assert.equal(first, false, 'not as it comes');
    assert.ok(felt > 300 && felt < 2000, `felt ${Math.round(felt)} ms after it was drawn`);
    await page.context().close();
  });

test('answered on another device as you tap: your tap isn’t for the prompt that came in its place', { skip, timeout: 60_000 }, async () => {
  const it = await asking('zz-elsewhere', { phone: true });
  const { page, row, press, answers } = it;
  const [x, y] = await middle(it, 1);
  const { uid, askId } = await row();
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '1', prompt: askId } })).status, 200);
  await shows(page, 2);
  await press(x, y);
  await page.waitForTimeout(900);
  assert.deepEqual(answers(), ['1:1']);
  await press(x, y);
  await until(() => answers().length > 1, 5000, 'the next tap, once it has stood');
  await page.context().close();
});

test('Inbox: a second tap answers neither the same session’s next prompt nor the card that comes in its place', { skip, timeout: 60_000 }, async () => {
  const one = await asking('zz-inbox-one', { phone: true });
  const two = await asking('zz-inbox-two', { phone: true });
  await one.page.context().close();
  const { page, press } = two;
  await page.goto(`http://localhost:${ah.port}/#`, { waitUntil: 'domcontentloaded' });
  // The other cases' sessions wait here as well, and the first card may be one of theirs.
  const answered = () => readdirSync(scratch).filter((f) => f.endsWith('.log')).reduce((n, f) => n + readFileSync(join(scratch, f), 'utf8').split('\n').filter(Boolean).length, 0);
  const first = page.locator('.card-needs button:visible').filter({ hasText: /^\s*(1\s*)?Yes\s*$/ }).first();
  await first.waitFor({ timeout: 20_000 });
  const at = page.url();
  for (const gap of [150, 250]) {
    await page.waitForTimeout(900);
    const had = answered();
    const b = (await first.boundingBox())!;
    const from = Date.now();
    await press(b.x + b.width / 2, b.y + b.height / 2);
    await page.waitForTimeout(Math.max(0, gap - (Date.now() - from)));
    await press(b.x + b.width / 2, b.y + b.height / 2);
    await until(() => answered() > had, 5000, 'the first tap answers');
    await page.waitForTimeout(900);
    assert.equal(answered(), had + 1, `taps ${gap} ms apart`);
    assert.equal(page.url(), at, 'nor did it open the session');
  }
  await page.context().close();
});

test('questions: the press that answers the last isn’t the one that sends them all', { skip, timeout: 60_000 }, async () => {
  const { page, press, answers } = await asking('zz-questions', { asks: 'questions', phone: true });
  const choice = (label: string) => page.locator('.approval button:visible').filter({ hasText: label }).first();
  for (const label of ['Red', 'Small']) {
    await choice(label).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(600);
    await choice(label).tap();
  }
  // As soon as it's there, and right on it.
  const send = await page.waitForFunction(() => {
    const b = [...document.querySelectorAll('.approval button')].find((b) => b.textContent!.includes('Submit answers'))?.getBoundingClientRect();
    return b && [b.x + b.width / 2, b.y + b.height / 2];
  }, null, { polling: 'raf', timeout: 10_000 });
  await press(...((await send.jsonValue()) as [number, number]));
  await page.waitForTimeout(900);
  assert.deepEqual(answers(), ['1:1', '2:1'], 'not sent');
  await choice('Submit answers').tap();
  await until(() => answers().length > 2, 5000, 'sent by the next press');
  await page.context().close();
});

test('jobs: a second press on an answer isn’t for the decision that moved up into its place', { skip, timeout: 60_000 }, async () => {
  const bed = await startBed({}, { AH_DIST: dist });
  try {
    const w = await launch(bed, 'claude', bed.project, 'Storage layer');
    for (const question of ['Which one first?', 'And which one then?']) {
      const { error, text } = await tool(bed, w.uid, 'ask_user', { question, options: ['Postgres', 'SQLite'] });
      assert.equal(error, false, text);
    }
    const left = async () => (await state(bed)).jobs.waiting.length;
    await until(async () => (await left()) === 2, 10_000, 'both wait');
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
    await page.goto(`http://localhost:${bed.port}/#jobs`, { waitUntil: 'networkidle' });
    const first = page.locator('.card-decision').first();
    await first.waitFor();
    await page.waitForTimeout(700);
    const b = (await first.locator('.decision-options .ask-option').first().boundingBox())!;
    const press = () => page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await press();
    // As soon as the next one is where the first was.
    await page.waitForFunction(() => document.querySelectorAll('.card-decision').length === 1, null, { polling: 'raf', timeout: 10_000 });
    await press();
    await page.waitForTimeout(900);
    assert.equal(await left(), 1, 'the second still waits');
    await press();
    await until(async () => (await left()) === 0, 5000, 'and takes the next press');
    await page.context().close();
  } finally {
    await cleanup(bed);
  }
});
