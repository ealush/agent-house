// A key held down or pressed again never answers a question that has just appeared, nor does a message
// being typed: real page → disposable host → a stand-in agent that asks one permission after another and
// writes down every key it gets. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Locator, type Page } from 'playwright-core';
import { DEFAULT_PRESETS } from '../../server/config.ts';
import { PAUSE_MS } from '../../web/askGuard.ts';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { ASKS, olderHost } from './asks.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

// The next prompt is on screen the moment one is answered, in its place. With $2, the first waits for
// that file; with $3 "cut", its beginning is off the screen; with "plain", it has no rows to pick. As "asker" it's on an older host (olderHost), which shows a plain Approve and Deny.
const AGENT = `#!/bin/bash
${ASKS}log=$1; n=1; how=$3; rows='\\n ❯ 1. Yes\\n   2. No\\n'; [ "$3" = plain ] && rows='\\n'; [ "$3" = cut ] && rows="$rows ↑ 7 more lines\\n"
[ -n "$2" ] && { printf 'READY\\n'; until [ -e "$2" ]; do sleep 0.05; done; }
draw() {
  printf '\\033[2J\\033[H'; if [ "$how" = cut ]; then cols=$(wide); else edge; fi
  printf ' Bash command\\n\\n   rm -rf build-%s\\n   Remove a build folder\\n\\n Do you want to proceed?'"$rows" $n
}
while true; do
  ask
  printf '%s:%s\\n' $n "$key" >> "$log"
  n=$((n+1))
done
`;

/** Codex, whose terminal is too short for its command: it says how many lines it leaves out. */
const CODEX = `#!/bin/bash
printf '\\033[2J\\033[H\\n  Would you like to run the following command?\\n\\n  $ ./rotate.sh --step 1\\n  [… 9 lines] ^a view all\\n    ./rotate.sh --step 11\\n\\n› 1. Yes, proceed (y)\\n  2. No, and tell Codex what to do differently (esc)\\n\\n  Press enter to confirm or esc to cancel'
read -rsn1 key
sleep 600
`;

let ah: Ah;
let browser: Browser;
let scratch: string;
let dist: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-askkeys-'));
  dist = process.env.AH_UI_DIST ?? '';
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), AGENT);
  chmodSync(join(bin, 'claude'), 0o755);
  for (const [name, does] of [['asker', AGENT], ['bare', AGENT], ['codex', CODEX]] as const) {
    writeFileSync(join(bin, name), does);
    chmodSync(join(bin, name), 0o755);
  }
  const saved = { dist: process.env.AH_DIST, path: process.env.PATH };
  process.env.AH_DIST = dist;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  try {
    ah = await startAh({ auth: { mode: 'off' }, presets: [...DEFAULT_PRESETS, { id: 'asker', name: 'Asker', command: 'asker', waitingPatterns: ['Do you want to proceed'], questions: 'claude', approveKeys: ['Enter'], denyKeys: ['n'] }, { id: 'bare', name: 'Bare', command: 'bare', waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['n'] }] });
  } finally {
    process.env.PATH = saved.path;
    if (saved.dist === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved.dist;
  }
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'zz-idle');
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  // An agent whose terminal just went can still be writing its last line here (cleanup, in helpers.ts).
  if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The session of a new stand-in, on screen in Chat, with what it was answered. */
/** Ends what other tests left waiting: the Inbox opens one request at a time, the rest are lines. */
function alone() {
  for (const w of ah.tmux('list-windows', '-t', 'it', '-F', '#{window_id} #{window_name}').split('\n')) if (w.includes(' zz-') && !w.endsWith(' zz-idle')) ah.tmux('kill-window', '-t', w.split(' ')[0]!);
}

async function asking(name: string, { gate = '', view = 'gui', plain = false, cut = false, agent = plain ? 'asker' : 'claude' } = {}) {
  const log = join(scratch, `${name}.log`);
  writeFileSync(log, '');
  ah.tmux('new-window', '-t', 'it', '-n', name, `${agent} ${log} '${gate}' ${agent === 'asker' ? '' : plain ? 'plain' : cut ? 'cut' : ''}`);
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  if (agent === 'asker') await olderHost(page);
  await page.addInitScript((v) => localStorage.setItem('ah.view', v), view);
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('.side-session', { hasText: name }).first().click({ timeout: 30_000 });
  return { page, answers: () => readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}

/** Press on and on, through the gap between two prompts too, until the next one has been there a good
 *  while: waiting for it would be the very pause that makes the next press a new one. The longest pause
 *  there was, so a slow machine's own can be told from a fault. */
async function mash(page: Page, press: () => Promise<void>, focus: () => Promise<boolean>, next: () => boolean | Promise<boolean>, every: number): Promise<string> {
  const from = Date.now();
  let last = from;
  let longest = 0;
  for (let there = 0; there < 10; ) {
    const began = Date.now();
    const up = await focus();
    // Asked while it presses, and the wait is what's left of `every`: a slow machine's round trips mustn't
    // add up to a pause, after which a press is a new one and may answer.
    const [is] = await Promise.all([up && next(), press().then(() => {
      longest = Math.max(longest, Date.now() - last);
      last = Date.now();
    })]);
    if (is) there++;
    if (Date.now() - from > 25_000) {
      if (process.env.AH_SHOTS) await page.screenshot({ path: join(process.env.AH_SHOTS, 'ask-keys-gone.png') });
      assert.fail(`the next prompt never came up: ${await page.locator('.ask-banner, .card-needs').allInnerTexts()} | ${await page.locator('.toast').allInnerTexts()}`);
    }
    await page.waitForTimeout(Math.max(0, every - (Date.now() - began)));
  }
  return `longest pause ${longest} ms`;
}

const on = (page: Page, n: number) => page.locator('.approval', { hasText: `build-${n}` });

for (const [how, key, held] of [
  ['1 held down', '1', true],
  ['1 pressed over and over', '1', false],
  ['Enter held down on Yes', 'Enter', true],
  ['Enter pressed over and over on Yes', 'Enter', false],
  ['Space pressed over and over on Yes', ' ', false],
] as const) {
  test(`${how}: it answers the question it was pressed for, and not the next`, { skip, timeout: 60_000 }, async () => {
    const name = `zz-${how.replace(/\W+/g, '-')}`;
    const { page, answers } = await asking(name);
    await on(page, 1).locator('.ask-option').first().waitFor({ timeout: 30_000 });
    const panel = page.locator('.approval .ask-panel');
    // Opened by its address, the message box has the keyboard; Reply takes it to the question.
    await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA', null, { timeout: 10_000 });
    await page.waitForTimeout(1500);
    await page.keyboard.press('Control+Alt+r');
    await page.waitForFunction(() => document.activeElement?.classList.contains('ask-panel'), null, { timeout: 10_000 });
    // Read, then answered.
    await page.waitForTimeout(700);
    if (key !== '1') await page.keyboard.press('ArrowDown');
    const press = async () => {
      if (!held) return page.keyboard.press(key);
      await page.keyboard.down(key);
    };
    await press();
    // The keyboard is wherever it's worst: back on the question, as Reply would put it.
    const focus = () => panel.evaluateAll((all, yes) => ((yes ? all[0]?.querySelector<HTMLElement>('.ask-option') : (all[0] as HTMLElement | undefined))?.focus(), all.length > 0), key !== '1');
    const paced = await mash(page, press, focus, () => on(page, 2).isVisible(), held ? 50 : 150);
    if (held) await page.keyboard.up(key);
    await page.waitForTimeout(500);
    assert.deepEqual(answers(), ['1:1'], `only the first (${paced})`);
    // After a pause the same key is an answer again.
    await page.waitForTimeout(700);
    await page.keyboard.press(key);
    await until(async () => answers().length > 1, 10_000, 'the second answer');
    assert.deepEqual(answers(), ['1:1', '2:1']);
    await page.context().close();
  });
}

for (const [where, view] of [['the Inbox', 'gui'], ['the Terminal view', 'terminal']] as const) {
  test(`Enter pressed over and over on Approve in ${where} answers one prompt, not the next`, { skip, timeout: 60_000 }, async () => {
    const name = `zz-plain-${view}`;
    // The Inbox opens one request at a time. Were others waiting, the next one of theirs would open in the
    // gap between two prompts, and this one come back as a line without an Approve to press.
    if (view === 'gui') alone();
    const { page, answers } = await asking(name, { view, plain: true });
    if (view === 'gui') await page.locator('.nav-item', { hasText: 'Inbox' }).first().click();
    const card = view === 'gui' ? page.locator('.card-needs', { hasText: name }) : page.locator('.ask-banner');
    const approve = card.getByRole('button', { name: 'Approve', exact: true });
    const asks = (n: number) => until(async () => ah.tmux('capture-pane', '-p', '-t', `it:${name}`).includes(`build-${n}`), 20_000, `prompt ${n}`);
    await asks(1);
    await approve.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(700);
    // As its card goes, the Inbox hands the keyboard to the next row, and an Enter on its way would leave the page.
    if (view === 'gui') await page.evaluate(() => addEventListener('click', (e) => (e.target as Element).closest('.session-entry-link') && (e.preventDefault(), e.stopPropagation()), true));
    await approve.focus();
    await page.keyboard.press('Enter');
    // While it's gone the keyboard is nowhere.
    const focus = () => approve.evaluateAll((all) => (all.length ? (all[0] as HTMLElement).focus() : (document.activeElement as HTMLElement | null)?.blur(), all.length > 0));
    // The next prompt is up once the page shows it. The agent's screen has it sooner, on a busy machine by
    // seconds, and until then every press is on the first one's card, which the host refuses.
    const next = () => card.filter({ hasText: 'build-2' }).isVisible();
    const paced = await mash(page, () => page.keyboard.press('Enter'), focus, next, 150);
    await page.waitForTimeout(700);
    assert.equal(answers().length, 1, `only the first: ${answers().join(' ')} (${paced})`);
    // Read, then answered.
    await approve.focus();
    await page.keyboard.press('Enter');
    await until(async () => answers().length > 1, 10_000, 'the second answer');
    await page.context().close();
  });
}

// What it's on, it has had before it: a request takes no press for the first 400 ms it stands (ask-tap.test.ts).
const STOOD = 500;

test('a click answers what has stood under it, at once, each time; so does a screen reader, whose click has no press', { skip, timeout: 60_000 }, async () => {
  const { page, answers } = await asking('zz-click');
  await on(page, 1).waitFor({ timeout: 30_000 });
  await page.waitForTimeout(STOOD);
  await on(page, 1).locator('.ask-option', { hasText: 'Yes' }).click({ timeout: 30_000 });
  await until(async () => answers().length > 0, 10_000, 'the first answer');
  await on(page, 2).waitFor();
  await page.waitForTimeout(STOOD);
  await on(page, 2).locator('.ask-option', { hasText: 'No' }).click();
  await until(async () => answers().length > 1, 10_000, 'the second answer');
  await page.waitForTimeout(700);
  await on(page, 3).locator('.ask-option', { hasText: 'Yes' }).evaluate((el: HTMLElement) => el.click());
  await until(async () => answers().length > 2, 10_000, 'the third answer');
  assert.deepEqual(answers(), ['1:1', '2:2', '3:1']);
  await page.context().close();
});

// Escape gives the keyboard back at once, on the very answer it was on (web/letGo.ts): sooner than you can see it.
for (const [what, key, plain] of [['Enter', 'Enter'], ['Space', ' '], ['1', '1'], ['Enter on a plain Approve under the terminal', 'Enter', true]] as [string, string, boolean?][])
  test(`${what} pressed right after Escape on a dialog isn't an answer; pressed after a pause, it is`, { skip, timeout: 60_000 }, async () => {
    const { page, answers } = await asking(`zz-escape-${plain ? 'plain' : what}`, plain ? { view: 'terminal', plain } : {});
    const yes = plain ? page.locator('.ask-banner').getByRole('button', { name: 'Approve' }) : on(page, 1).locator('.ask-option', { hasText: 'Yes' });
    await yes.waitFor({ timeout: 30_000 });
    await yes.focus();
    await page.keyboard.press('Control+Shift+P');
    const dialog = page.locator('dialog.switcher[open]');
    await dialog.waitFor();
    await page.waitForTimeout(PAUSE_MS + 100);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(40);
    assert.equal(await yes.evaluate((el) => el === document.activeElement), true, 'the keyboard is back on it');
    await page.keyboard.press(key);
    await dialog.waitFor({ state: 'detached' });
    await page.waitForTimeout(PAUSE_MS + 200);
    assert.deepEqual(answers(), [], 'not answered');
    await page.keyboard.press(key);
    await until(async () => answers().length > 0, 5000, 'the answer after a pause');
    assert.equal(answers()[0], plain ? '1:' : '1:1');
    await page.context().close();
  });

// Closed with the mouse, it gives the keyboard back as soon. And a shortcut, or "1" sent from the message
// box, needs no keyboard on the question at all: behind a dialog still going, the question wasn't on top.
for (const [how, plain] of [['1 and Enter on the question after a click beside the dialog', false], ['Enter on Approve after a click beside the dialog', true], ['1 sent from the message box after Escape', false]] as const)
  test(`${how}: no answer while the dialog goes`, { skip, timeout: 60_000 }, async () => {
    const words = how.includes('message box');
    const { page, answers } = await asking(`zz-going-${words ? 'words' : plain ? 'plain' : 'keys'}`, plain ? { view: 'terminal', plain } : {});
    const yes = plain ? page.locator('.ask-banner').getByRole('button', { name: 'Approve' }) : on(page, 1).locator('.ask-option', { hasText: 'Yes' });
    await yes.waitFor({ timeout: 30_000 });
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    // The message box takes the keyboard as the session opens: only then is it ours to put.
    if (!plain) await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA', null, { timeout: 10_000 });
    if (words) await box.click();
    else await yes.focus();
    await page.waitForTimeout(PAUSE_MS + 100);
    await page.keyboard.press('Control+Shift+P');
    const dialog = page.locator('dialog.switcher[open]');
    await dialog.waitFor();
    await page.waitForTimeout(PAUSE_MS + 100);
    if (words) await page.keyboard.press('Escape');
    else await page.mouse.click(1420, 880);
    if (words || !plain) await page.keyboard.press('1');
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'detached' });
    await page.waitForTimeout(PAUSE_MS + 200);
    assert.deepEqual(answers(), [], 'not answered');
    if (words) assert.equal(await box.inputValue(), '1', 'it was written in the box, and stays there');
    await page.keyboard.press(words || plain ? 'Enter' : '1');
    await until(async () => answers().length > 0, 5000, 'the answer after a pause');
    await page.context().close();
  });

test('an answer names the request it was drawn for; refused because that one has gone, it says nothing', { skip, timeout: 60_000 }, async () => {
  const { page, answers } = await asking('zz-named');
  const yes = on(page, 1).locator('.ask-option', { hasText: 'Yes' });
  await yes.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(STOOD);
  const { askId } = (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.name === 'zz-named');
  assert.ok(askId, 'the host names its request');
  // What a host answers when the agent has moved on.
  const sent: any[] = [];
  await page.route('**/choose', (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: 'it is asking something else now', code: 'prompt_changed' } });
  });
  await yes.click();
  await until(async () => sent.length > 0, 5000, 'the answer sent');
  await page.waitForTimeout(500);
  assert.deepEqual(sent, [{ key: '1', prompt: askId }]);
  assert.equal(await page.locator('.toast').count(), 0, 'no error');
  await page.unroute('**/choose');
  await yes.click();
  await until(async () => answers().length > 0, 10_000, 'and it can be answered still');
  await page.context().close();
});

test('phone: a tap on Yes in the Inbox answers at once, though the keyboard was never in the card', { skip, timeout: 60_000 }, async () => {
  const log = join(scratch, 'zz-tap.log');
  writeFileSync(log, '');
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-tap', `claude ${log}`);
  const page = await (await browser.newContext({ ...devices['iPhone 15 Pro'] })).newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('.card-needs', { hasText: 'zz-tap' });
  const yes = card.locator('.ask-option', { hasText: 'Yes' });
  // Others wait too, and only the first is open: this one opens from its line, which takes the keyboard to its title.
  const line = page.locator('.need-line', { hasText: 'zz-tap' });
  await line.tap({ timeout: 30_000 });
  await yes.waitFor();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  assert.equal(await card.evaluate((el) => el.contains(document.activeElement)), false, 'the keyboard is elsewhere');
  await yes.tap();
  await until(async () => readFileSync(log, 'utf8').startsWith('1:1\n'), 5000, 'the answer');
  await page.context().close();
});

test('a message being typed as the agent asks is not its answer, and stays in the box', { skip, timeout: 60_000 }, async () => {
  const gate = join(scratch, 'go');
  const { page, answers } = await asking('zz-typing', { gate });
  const box = page.locator('.composer textarea');
  await box.click({ timeout: 30_000 });
  await page.keyboard.type('1');
  writeFileSync(gate, '');
  // Still typing when it comes up.
  for (let i = 0; !(await on(page, 1).isVisible()); i++) {
    assert.ok(i < 150, 'it never asked');
    await page.keyboard.type(' ');
    await page.waitForTimeout(100);
  }
  assert.equal(await box.evaluate((el) => el === document.activeElement), true, 'the box keeps the keyboard');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  assert.deepEqual(answers(), []);
  await page.locator('.toast', { hasText: 'just asked something' }).waitFor();
  assert.equal((await box.inputValue()).trim(), '1');
  // Sent again, having seen it: now it's the answer.
  await page.keyboard.press('Enter');
  await until(async () => answers().length > 0, 10_000, 'the answer');
  assert.deepEqual(answers(), ['1:1']);
  await page.context().close();
});

test('words being composed (Japanese, a phone) as the agent asks are not its answer either', { skip, timeout: 60_000 }, async () => {
  const gate = join(scratch, 'go-ime');
  const { page, answers } = await asking('zz-composing', { gate });
  const box = page.locator('.composer textarea');
  await box.click({ timeout: 30_000 });
  // As an input method writes: the page hears of the text, and of no key.
  const ime = await page.context().newCDPSession(page);
  const compose = (text: string) => ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await compose('1');
  writeFileSync(gate, '');
  for (let i = 0; !(await on(page, 1).isVisible()); i++) {
    assert.ok(i < 150, 'it never asked');
    await compose(i % 2 ? '1' : '1 ');
    await page.waitForTimeout(100);
  }
  await ime.send('Input.insertText', { text: '1' });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  assert.deepEqual(answers(), []);
  await page.locator('.toast', { hasText: 'just asked something' }).waitFor();
  assert.equal((await box.inputValue()).trim(), '1');
  await page.keyboard.press('Enter');
  await until(async () => answers().length > 0, 10_000, 'the answer');
  assert.deepEqual(answers(), ['1:1']);
  await page.context().close();
});

test('Space held while another prompt takes its place answers neither; held long on one, it answers that one as it is let go', { skip, timeout: 60_000 }, async () => {
  const { page, answers } = await asking('zz-holding', { view: 'terminal', plain: true });
  const approve = page.locator('.ask-banner').getByRole('button', { name: 'Approve', exact: true });
  const asks = (n: number) => until(async () => ah.tmux('capture-pane', '-p', '-t', 'it:zz-holding').includes(`build-${n}`), 20_000, `prompt ${n}`);
  const second = () => until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: any) => w.name === 'zz-holding' && w.askId && w.ask?.text?.includes('build-2')), 10_000, 'the host reads the second');
  await asks(1);
  await approve.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(700);
  await approve.focus();
  await page.keyboard.down(' ');
  // Answered from somewhere else meanwhile. (Its button is drawn anew, and the browser forgets the key;
  // where one stays, test/askGuard.test.ts has it.)
  ah.tmux('send-keys', '-t', 'it:zz-holding', 'x');
  await asks(2);
  await second();
  await page.waitForTimeout(900);
  await approve.focus();
  await page.keyboard.up(' ');
  await page.waitForTimeout(700);
  assert.deepEqual(answers(), ['1:x'], 'that press was not for this prompt');
  await approve.focus();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.down(' ');
    await page.waitForTimeout(80);
  }
  assert.equal(answers().length, 1, 'nothing while it is down');
  await page.keyboard.up(' ');
  await until(async () => answers().length > 1, 10_000, 'let go, it is a press');
  await page.waitForTimeout(500);
  assert.equal(answers().length, 2, 'and one press');
  await page.context().close();
});

// Two questions at once, as a form or one after another: the number held for the first is the first's.
const QUESTIONS = [
  { question: 'Pick a color', header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] },
  { question: 'Pick toppings', header: 'Toppings', multiSelect: true, options: [{ label: 'Cheese' }, { label: 'Olives' }, { label: 'Basil' }] },
];
for (const [how, mode, questions] of [
  ['both on the card', 'question', QUESTIONS],
  ['one at a time', 'question2', [{ ...QUESTIONS[0], question: 'Pick a planet' }]],
] as const) {
  test(`1 held down on the first of two questions, ${how}: it doesn't answer the second`, { skip, timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
    const saved = process.env.AH_DIST;
    process.env.AH_DIST = dist;
    const fixture = fileURLToPath(new URL('../fixtures/picker.js', import.meta.url));
    const presets = [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${fixture} ${mode} ${dir}/keys.log`, match: '^node$', questions: 'claude', feed: 'claude' }];
    const host = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets }, dir).finally(() => {
      if (saved === undefined) delete process.env.AH_DIST;
      else process.env.AH_DIST = saved;
    });
    try {
      const { id, uid } = (await http(host, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${host.dir}/files` } })).json();
      const window = async () => (await http(host, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
      await until(async () => (await window())?.agent === 'test-claude', 15_000, 'agent detected');
      const says = { '@ah-harness': 'test-claude', '@ah-state': 'waiting', '@ah-state-at': String(Math.floor(Date.now() / 1000)), '@ah-ask': JSON.stringify({ kind: 'choice', text: 'Pick a color', questions }) };
      for (const [option, value] of Object.entries(says)) host.tmux('set-option', '-w', '-t', id, option, value);
      await until(async () => (await window())?.ask?.dialog?.question === 'Pick a color', 10_000, 'the question');
      const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
      await page.goto(`http://localhost:${host.port}/`, { waitUntil: 'domcontentloaded' });
      const card = page.locator('.card-needs');
      const row = (label: string) => card.locator('.ask-row', { hasText: label });
      const ticked = () => card.locator('.ask-row.on', { hasText: /Cheese|Olives|Basil/ }).count();
      await row('Red').waitFor({ timeout: 30_000 });
      await page.waitForTimeout(700);
      await row('Red').focus();
      let most = 0;
      for (let i = 0; i < 25; i++) {
        await page.keyboard.down('1');
        await page.waitForTimeout(80);
        most = Math.max(most, await ticked());
        // Where the keyboard goes by itself, or where you'd put it.
        if (await row('Cheese').count()) await row('Cheese').focus();
      }
      // The second is on screen while the key is still down, however long it took to come.
      await row('Cheese').waitFor({ timeout: 10_000 });
      await row('Cheese').focus();
      for (let i = 0; i < 5; i++) {
        await page.keyboard.down('1');
        await page.waitForTimeout(80);
        most = Math.max(most, await ticked());
      }
      await page.keyboard.up('1');
      assert.equal(most, 0, 'nothing picked for the second question');
      await page.waitForTimeout(700);
      await row('Cheese').focus();
      await page.keyboard.press('2');
      await until(async () => (await ticked()) === 1, 5000, 'its own number answers it');
      if (mode === 'question') {
        // Sent whole, its answers are row numbers: they name the request they were picked for.
        const { askId } = await window();
        const sent: any[] = [];
        await page.route('**/questions', (route) => {
          sent.push(route.request().postDataJSON());
          return route.fulfill({ status: 409, json: { error: 'the question on screen has changed; answer it again', code: 'prompt_changed' } });
        });
        await card.locator('.ask-submit').click();
        await until(async () => sent.length > 0, 5000, 'the answers sent');
        await page.waitForTimeout(500);
        assert.ok(askId);
        assert.equal(sent[0].prompt, askId);
        assert.equal(await page.locator('.toast').count(), 0, 'no error');
      }
      assert.equal(await card.locator('.ask-row.on', { hasText: 'Olives' }).count(), 1);
      // A click from outside the card brings the keyboard to it and answers at once.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await row('Basil').click();
      await until(async () => (await ticked()) === 2, 5000, 'a click answers');
      if (mode === 'question2') {
        // In the conversation, the ways out that aren't answers are behind one button; a digit in there is no answer.
        await page.evaluate(() => localStorage.setItem('ah.view', 'gui'));
        await page.goto('about:blank');
        await page.goto(`http://localhost:${host.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
        const panel = page.locator('.gui .ask-panel');
        const more = panel.getByRole('button', { name: 'More ways to answer' });
        await more.waitFor({ timeout: 20_000 });
        // Opened by its address, the message box has the keyboard; Reply takes it to the question.
        await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA', null, { timeout: 10_000 });
        await page.waitForTimeout(700);
        await page.keyboard.press('Control+Alt+r');
        await page.waitForFunction(() => document.activeElement?.classList.contains('ask-panel'), null, { timeout: 10_000 });
        await more.click();
        const menu = page.getByRole('menu', { name: 'More ways to answer' });
        await menu.getByRole('menuitem', { name: 'Answer in terminal' }).waitFor();
        await page.keyboard.press('1');
        assert.equal(await panel.locator('.ask-row.on').count(), 0);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
        await until(() => more.evaluate((e) => e === document.activeElement), 5000, 'the keyboard back on the button');
        // The same with a keyboard at a phone's width, where the menu is a sheet.
        await page.setViewportSize({ width: 393, height: 852 });
        await more.click();
        const sheet = page.locator('.action-sheet');
        await sheet.getByRole('menuitem', { name: 'Answer in terminal' }).waitFor();
        await page.keyboard.press('1');
        assert.equal(await panel.locator('.ask-row.on').count(), 0);
        await page.keyboard.press('Escape');
        await sheet.waitFor({ state: 'detached', timeout: 5000 });
        await until(() => more.evaluate((e) => e === document.activeElement), 5000, 'the keyboard back on the button, from the sheet');
        await panel.locator('.ask-row').first().waitFor();
        await page.setViewportSize({ width: 1440, height: 900 });
        await more.click();
        const declined = page.waitForResponse((r) => r.url().endsWith('/questions'));
        await menu.getByRole('menuitem', { name: 'Chat about this' }).click();
        const answer = await declined;
        const { askId } = await window();
        assert.ok(askId);
        assert.deepEqual(answer.request().postDataJSON(), { chat: true, question: 'Pick toppings', prompt: askId });
        assert.equal(answer.status(), 200, await answer.text());
        const typed = () => readFileSync(join(dir, 'keys.log'), 'utf8');
        await until(() => typed().trimEnd().endsWith(`KEY:${JSON.stringify('\x1b')}`), 5000, 'the dialog closed without an answer');
        await until(() => page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'), 5000, 'the keyboard in the message box');
      }
      await page.context().close();
    } finally {
      await cleanup(host);
    }
  });
}

test('Enter pressed on and on over Approve in the Inbox opens nothing the keyboard is handed to; a click there does, and so does Enter after a pause', { skip, timeout: 60_000 }, async () => {
  for (const w of ah.tmux('list-windows', '-t', 'it', '-F', '#{window_id} #{window_name}').split('\n')) if (w.includes(' zz-') && !w.endsWith(' zz-idle')) ah.tmux('kill-window', '-t', w.split(' ')[0]);
  const { page, answers } = await asking('zz-handed', { plain: true });
  const inbox = page.locator('.nav-item', { hasText: 'Inbox' }).first();
  const approve = page.locator('.card-needs', { hasText: 'zz-handed' }).getByRole('button', { name: 'Approve', exact: true });
  /** Approve, and Enter again and again until the keyboard has been elsewhere in the list for a while. */
  const mashed = async (n: number) => {
    await inbox.click();
    await approve.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(PAUSE_MS + 200);
    await approve.focus();
    const from = Date.now();
    for (let there = 0; there < n; ) {
      await page.keyboard.press('Enter');
      if (await page.evaluate(() => !!document.activeElement?.closest('.inbox-lists') && !document.activeElement.closest('.card-foot'))) there++;
      assert.equal(new URL(page.url()).hash, '', 'still the Inbox');
      assert.ok(Date.now() - from < 20_000, 'the keyboard was never handed on');
      await page.waitForTimeout(80);
    }
  };
  const opened = () => page.waitForFunction(() => location.hash !== '', null, { timeout: 5000 });
  await mashed(6);
  await page.locator('.inbox-lists :focus').click();
  await opened();
  await mashed(1);
  await page.waitForTimeout(PAUSE_MS + 200);
  await page.keyboard.press('Enter');
  await opened();
  assert.deepEqual(answers(), ['1:', '2:'], 'each prompt answered once');
  await page.context().close();
});

for (const [where, view, how] of [['the Inbox', 'gui', 'unseen'], ['Chat', 'gui', 'unseen'], ['the Terminal view', 'terminal', 'unseen'], ['the Inbox', 'gui', 'cutoff'], ['Chat', 'gui', 'cutoff'], ['the Terminal view', 'terminal', 'cutoff']] as const)
  test(`a request ${how === 'cutoff' ? 'cut off the screen' : "whose answers aren't in sight, and whose yes is Enter,"} has no Approve in ${where}: it says where, and Deny denies`, { skip, timeout: 60_000 }, async () => {
    const name = `zz-${how}-${where.split(' ').at(-1)!.toLowerCase()}`;
    if (where === 'the Inbox') alone();
    const { page, answers } = await asking(name, { view, plain: how === 'unseen', cut: how === 'cutoff', agent: 'claude' });
    if (where === 'the Inbox') await page.locator('.nav-item', { hasText: 'Inbox' }).first().click();
    const card = page.locator(where === 'the Inbox' ? '.card-needs' : where === 'Chat' ? '.gui .approval' : '.ask-banner', where === 'the Inbox' ? { hasText: name } : {});
    await card.getByText(how === 'cutoff' ? 'Open its terminal wider to see the whole request, then approve it there: only part of it is in sight here.' : "Approve this one in its terminal: its answers aren't in sight here.").waitFor({ timeout: 30_000 });
    assert.equal(await card.getByRole('button', { name: /^(Approve|Yes|1)/ }).count(), 0, 'a button that is always refused');
    const left = async (l: Locator) => (await l.boundingBox())!.x;
    assert.ok(Math.abs(await left(card.getByRole('button', { name: 'Deny', exact: true })) - await left(card.locator('.ask-asked').last())) < 2, 'Deny begins where the words over it do');
    if (process.env.AH_SHOTS) for (const [size, viewport] of [['desk', { width: 1440, height: 900 }], ['phone', { width: 393, height: 852 }]] as const) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(700);
      await page.screenshot({ path: join(process.env.AH_SHOTS, `no-approve-${how === 'cutoff' ? 'cut-' : ''}${name.slice(10)}-${size}.png`) });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    const terminal = card.getByRole('button', { name: 'Open terminal', exact: true });
    assert.equal(await terminal.count(), where === 'the Terminal view' ? 0 : 1, 'a way there, unless you are there');
    assert.equal(await card.getByText('Part of this may be missing').count(), 0, 'one sentence says it');
    await page.waitForTimeout(700);
    await card.getByRole('button', { name: 'Deny', exact: true }).click();
    await until(async () => answers().length > 0, 10_000, 'the no');
    assert.deepEqual(answers(), ['1:\x1b']);
    await page.context().close();
  });

for (const [where, how, phone] of [['the Inbox', 'unseen', false], ['the Inbox', 'cutoff', false], ['Chat', 'unseen', false], ['the Inbox', 'cutoff', true], ['Chat', 'cutoff', true]] as const)
  test(`where Approve is withheld, Open terminal goes to it: ${where}, ${how === 'cutoff' ? 'cut off' : 'no answers in sight'}, ${phone ? 'phone' : 'computer'}`, { skip, timeout: 60_000 }, async () => {
    alone();
    const name = `zz-to-${how}-${where.split(' ').at(-1)!.toLowerCase()}-${phone ? 'p' : 'd'}`;
    const log = join(scratch, `${name}.log`);
    writeFileSync(log, '');
    ah.tmux('new-window', '-t', 'it', '-n', name, `claude ${log} '' ${how === 'cutoff' ? 'cut' : 'plain'}`);
    const page = await (await browser.newContext(phone ? { ...devices['iPhone 15 Pro'] } : { viewport: { width: 1440, height: 900 } })).newPage();
    await page.addInitScript(() => localStorage.getItem('ah.view') ?? localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
    let card = page.locator('.card-needs', { hasText: name });
    await card.waitFor({ timeout: 30_000 });
    if (where === 'Chat') {
      await card.locator('.card-title').click();
      card = page.locator('.gui .approval');
    }
    const [deny, go] = [card.getByRole('button', { name: 'Deny', exact: true }), card.getByRole('button', { name: 'Open terminal', exact: true })];
    await go.waitFor();
    // In one look: Chat still settles as it opens.
    const [a, b] = await deny.evaluate((el) => [el, el.nextElementSibling!].map((x) => { const { x: left, y, height } = x.getBoundingClientRect(); return { x: left, y, height }; }));
    assert.ok(a.x < b.x && Math.abs(a.y - b.y) < 1 && Math.abs(a.height - b.height) < 1, `Deny first, beside it, as tall: ${JSON.stringify([a, b])}`);
    if (phone) assert.ok(a.height >= 44, `${a.height} px for a finger`);
    if (how === 'cutoff') await card.getByText(`${phone ? 'Scroll up in its terminal' : 'Open its terminal wider'} to see the whole request, then approve it there: only part of it is in sight here.`).waitFor();
    await go.click();
    await page.locator('.xterm-rows, .xterm-screen').first().waitFor({ timeout: 15_000 });
    await page.locator('.ask-banner').waitFor();
    if (!phone) await page.waitForFunction(() => !!document.activeElement?.closest('.xterm'), undefined, { timeout: 5000 });
    assert.equal(readFileSync(log, 'utf8'), '', 'nothing answered on the way');
    await page.context().close();
  });

// Nobody has seen these scroll to their beginning under a finger, nor is a wider window known to be enough: no page promises either.
for (const [agent, why] of [['codex', 'only part of it is in sight here'], ['bare', 'part of it may be missing here']] as const)
  test(`${agent}: a phone sends you to a computer, a computer to its terminal`, { skip, timeout: 60_000 }, async () => {
    alone();
    const name = `zz-where-${agent}`;
    ah.tmux('new-window', '-t', 'it', '-n', name, `${agent} ${join(scratch, `${name}.log`)}`);
    for (const phone of [false, true]) {
      const page = await (await browser.newContext(phone ? { ...devices['iPhone 15 Pro'] } : { viewport: { width: 1440, height: 900 } })).newPage();
      await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
      const card = page.locator('.card-needs', { hasText: name });
      await card.getByText(phone ? `See the whole request and approve it on a computer: ${why}.` : `See the whole request in its terminal, then approve it there: ${why}.`, { exact: true }).waitFor({ timeout: 30_000 });
      assert.equal(await card.getByRole('button', { name: /^(Approve|Yes|Y)/ }).count(), 0, 'no yes');
      assert.equal(await card.getByRole('button', { name: 'Deny', exact: true }).count(), 1);
      assert.equal(await card.getByRole('button', { name: 'Open terminal', exact: true }).count(), phone ? 0 : 1);
      if (process.env.AH_SHOTS) await page.screenshot({ path: join(process.env.AH_SHOTS, `where-${agent}-${phone ? 'phone' : 'desk'}.png`) });
      await page.context().close();
    }
  });
