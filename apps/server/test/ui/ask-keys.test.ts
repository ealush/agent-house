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
import { chromium, devices, type Browser, type Page, type Route } from 'playwright-core';
import { DEFAULT_PRESETS } from '../../server/config.ts';
import { PAUSE_MS } from '../../web/askGuard.ts';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { ASKS, olderHost } from './asks.ts';
import { withoutWorker } from './withoutWorker.ts';
import { overHttp } from './overHttp.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

// The next prompt is on screen the moment one is answered, in its place. With $2, the first waits for
// that file; with $3 "cut", its beginning is off the screen; with "plain", it has no rows to pick. With $4, it asks once, or, for a path there,
// goes on to its next question when that file comes. As "asker" it's on an older host (olderHost), which shows a plain Approve and Deny. (It has no Chat: there it's "claude", told of by one.)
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
  [ "$4" = once ] && { printf '\\033[2J\\033[HThe build folder is gone.\\n'; exec sleep 600; }
  [ -n "$4" ] && { printf '\\033[2J\\033[HThe build folder is gone.\\n'; until [ -e "$4" ]; do sleep 0.05; done; rm -f "$4"; }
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

/** In the page: once it's `dead`, its streams stay open and nothing they say arrives. With `held`, it arrives, in order, when that's let go. */
function deaf() {
  const w = window as { dead?: boolean; held?: Array<() => void>; letGo?: () => void };
  w.letGo = () => {
    const held = w.held ?? [];
    w.held = undefined;
    for (const say of held) say();
  };
  window.EventSource = class extends EventSource {
    constructor(url: string | URL, o?: EventSourceInit) {
      super(url, o);
      for (const name of ['state', 'patch', 'ping', 'snapshot', 'append']) this.addEventListener(name, (e) => {
        if (!w.dead && !w.held) return;
        e.stopImmediatePropagation();
        const { data, lastEventId, origin } = e as MessageEvent;
        w.held?.push(() => this.dispatchEvent(new MessageEvent(name, { data, lastEventId, origin })));
      });
    }
  };
}

/** Ends what other tests left waiting: the Inbox opens one request at a time, the rest are lines. */
function alone() {
  for (const w of ah.tmux('list-windows', '-t', 'it', '-F', '#{window_id} #{window_name}').split('\n')) if (w.includes(' zz-') && !w.endsWith(' zz-idle')) ah.tmux('kill-window', '-t', w.split(' ')[0]!);
}

/** The session of a new stand-in, on screen in Chat, with what it was answered. */
async function asking(name: string, { gate = '', view = 'gui', plain = false, cut = false, once = false, then = '', agent = plain ? 'asker' : 'claude', older = agent === 'asker', phone = false } = {}) {
  const log = join(scratch, `${name}.log`);
  writeFileSync(log, '');
  ah.tmux('new-window', '-t', 'it', '-n', name, `${agent} ${log} '${gate}' '${agent === 'asker' ? '' : plain ? 'plain' : cut ? 'cut' : ''}' '${once ? 'once' : then}'`);
  const page = await (await browser.newContext(phone ? { ...devices['iPhone 15 Pro'] } : { viewport: { width: 1440, height: 900 } })).newPage();
  if (older) await olderHost(page);
  await page.addInitScript((v) => localStorage.setItem('ah.view', v), view);
  await overHttp(page);
  await page.addInitScript(deaf);
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
  await page.locator(phone ? '.card-needs .card-title' : '.side-session', { hasText: name }).first().click({ timeout: 30_000 });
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

// You leave a question for another session: a digit meant for the message there is no answer to it, nor lost.
for (const [how, keys] of [['the command palette', 'Control+Shift+P'], ['Search or jump', 'Control+Shift+K']])
  for (const wait of [0, 60, 130])
    test(`1 pressed ${wait} ms after ${how} went to another session: no answer to the question left`, { skip, timeout: 60_000 }, async () => {
      const name = `zz-left-${how.length}-${wait}`;
      const other = `zz-quiet-${how.length}-${wait}`;
      // It asks nothing: what it waits for never comes.
      ah.tmux('new-window', '-t', 'it', '-n', other, `claude ${join(scratch, `${other}.log`)} '${join(scratch, 'never')}'`);
      const { page, answers } = await asking(name);
      const yes = on(page, 1).locator('.ask-option', { hasText: 'Yes' });
      await yes.waitFor({ timeout: 30_000 });
      await yes.focus();
      await page.waitForTimeout(PAUSE_MS + 100);
      await page.keyboard.press(keys);
      const dialog = page.locator('dialog.switcher[open]');
      await dialog.locator('input').fill(other);
      await dialog.locator('[aria-selected="true"]', { hasText: other }).waitFor();
      await page.waitForTimeout(PAUSE_MS + 100);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(wait);
      await page.keyboard.press('1');
      await page.locator('.side-session[aria-current]', { hasText: other }).waitFor({ timeout: 5000 });
      await page.waitForTimeout(PAUSE_MS + 600);
      assert.deepEqual(answers(), [], 'not answered');
      assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), '1', 'in the message there');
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

test('a yes refused because another request is up: the page asks what is so, and shows that one, though its stream is dead', { skip, timeout: 90_000 }, async () => {
  const { page, answers } = await asking('zz-dead');
  await on(page, 1).locator('.ask-option').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(STOOD);
  // Nothing more is heard, and nothing says so: a network that went away under an open connection.
  await page.evaluate(() => Object.assign(window, { dead: true }));
  // Answered from another device meanwhile.
  const { uid, askId } = (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.name === 'zz-dead');
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '1', prompt: askId } })).status, 200);
  await until(async () => { const w = (await http(ah, 'GET', '/api/state')).json().windows.find((x: any) => x.uid === uid); return w.askId && w.askId !== askId; }, 10_000, 'the next request');
  await page.waitForTimeout(1500);
  assert.equal(await on(page, 1).count(), 1, 'the page has not heard');
  const refused = page.waitForResponse((r) => r.url().endsWith('/choose'));
  await on(page, 1).locator('.ask-option', { hasText: 'Yes' }).click();
  assert.equal((await refused).status(), 409);
  await on(page, 2).waitFor({ timeout: 4000 });
  assert.equal(await on(page, 1).count(), 0);
  await page.waitForTimeout(1500);
  assert.deepEqual(await page.locator('.toast').allInnerTexts().then((t) => t.map((x) => x.trim())), ['It’s asking something else now. Your answer wasn’t sent.'], 'one line');
  assert.deepEqual(answers(), ['1:1'], 'and the yes went to neither');
  await page.context().close();
  ah.tmux('kill-window', '-t', 'it:zz-dead');
});

test('an answer names the request it was drawn for; refused while that one is still there, it says so in a line', { skip, timeout: 60_000 }, async () => {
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
  await page.locator('.toast', { hasText: 'It’s asking something else now. Your answer wasn’t sent.' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.toast').count(), 1, 'once');
  assert.deepEqual(sent, [{ key: '1', prompt: askId }]);
  await page.unroute('**/choose');
  await yes.click();
  await until(async () => answers().length > 0, 10_000, 'and it can be answered still');
  await page.context().close();
});

// Impatient: pressed again on the same spot, where the new request came a moment after the first press.
for (const [how, where, plain] of [
  ['mouse', 'chat', false],
  ['digit', 'chat', false],
  ['Enter', 'chat', false],
  ['Enter', 'chat', true],
  ['tap', 'inbox', false],
  ['tap', 'inbox', true],
  ['digit', 'inbox', false],
  ['mouse', 'terminal', false],
  ['mouse', 'terminal', true],
  ['digit', 'terminal', false],
  // Only a No here, where none of its answers is in sight: it rests as the others do.
  ['tap', 'inbox', 'no'],
  ['mouse', 'chat', 'no'],
  ['mouse', 'terminal', 'no'],
] as const) {
  const no = plain === 'no';
  test(`a ${no ? 'no' : 'yes'} refused, then ${how} again (${where}${no ? ', Deny alone' : plain ? ', Approve and Deny' : ''}): the request that took its place takes none for two seconds, looks so, and then does`, { skip, timeout: 90_000 }, async () => {
    const name = `zz-again-${how}-${where}${no ? '-no' : plain ? '-plain' : ''}`;
    const log = join(scratch, `${name}.log`);
    let page: Page;
    let answers = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
    if (where === 'inbox') {
      writeFileSync(log, '');
      ah.tmux('new-window', '-t', 'it', '-n', name, `${plain && !no ? 'asker' : 'claude'} ${log} '' '${no ? 'plain' : ''}'`);
      page = await (await browser.newContext(how === 'tap' ? { ...devices['iPhone 15 Pro'] } : { viewport: { width: 1440, height: 900 } })).newPage();
      if (plain && !no) await olderHost(page);
      await overHttp(page);
      await page.addInitScript(deaf);
      await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
    } else ({ page, answers } = await asking(name, { plain: no || (plain === true && where !== 'chat'), agent: no ? 'claude' : undefined, older: plain === true, view: where === 'terminal' ? 'terminal' : 'gui' }));
    const card = page.locator({ inbox: '.need-open', chat: '.approval', terminal: '.ask-banner' }[where], where === 'inbox' ? { has: page.locator('.card-title', { hasText: new RegExp(`${name}$`) }) } : {});
    if (where === 'inbox') {
      const line = page.locator('.need-line', { has: page.locator('.need-title', { hasText: new RegExp(`${name}$`) }) });
      await card.or(line).first().waitFor({ timeout: 30_000 });
      if (await line.count()) await line.click();
    }
    const yes = plain ? card.getByRole('button', { name: no ? 'Deny' : 'Approve', exact: true }) : card.locator('.ask-option', { hasText: 'Yes' });
    await yes.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(STOOD + PAUSE_MS);
    const spot = async () => {
      const b = (await yes.boundingBox())!;
      return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)] as const;
    };
    const [x, y] = await spot();
    const press = async () => {
      if (how === 'mouse') return page.mouse.click(x, y);
      if (how === 'tap') return page.touchscreen.tap(x, y);
      if (how === 'digit') return page.keyboard.press('1');
      // The keyboard is on the panel, on none of its answers: an arrow takes it to the first.
      if (!(await yes.evaluate((el) => el === document.activeElement))) await page.keyboard.press(plain ? 'ArrowLeft' : 'ArrowDown');
      return page.keyboard.press('Enter');
    };
    if (how === 'digit' || how === 'Enter') await (where === 'inbox' ? card.locator('.card-title') : card.locator('.ask-panel')).focus();
    await page.waitForTimeout(PAUSE_MS + 200);
    let sent = 0;
    page.on('request', (r) => r.method() === 'POST' && /\/(choose|answer)$/.test(r.url()) && sent++);
    await page.evaluate(() => Object.assign(window, { dead: true }));
    const { uid, askId } = (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.name === name);
    const elsewhere = plain ? ['answer', { answer: no ? 'deny' : 'approve', prompt: askId }] as const : ['choose', { key: '1', prompt: askId }] as const;
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/${elsewhere[0]}`, { body: elsewhere[1] })).status, 200);
    await until(async () => { const w = (await http(ah, 'GET', '/api/state')).json().windows.find((q: any) => q.uid === uid); return w.askId && w.askId !== askId; }, 10_000, 'the next request');
    // Timed in the page: a busy machine tells the test late.
    await page.evaluate(() => {
      const w = Object.assign(window, { rested: [] as number[] });
      const look = () => {
        const on = !!document.querySelector('[data-rests]');
        if (on !== (w.rested.length === 1)) w.rested.push(Date.now());
        if (w.rested.length < 2) requestAnimationFrame(look);
      };
      look();
    });
    const rested = () => page.evaluate(() => (window as unknown as { rested: number[] }).rested);
    await press();
    await card.filter({ hasText: 'build-2' }).waitFor({ timeout: 4000 });
    const came = (await rested())[0] ?? Date.now();
    const said = await page.locator('.toast', { hasText: 'It’s asking something else now. Your answer wasn’t sent.' }).waitFor({ timeout: 300 }).then(() => true, () => false);
    // It fades there: looked at until it has, for as long as a fade takes.
    const looks = await yes.evaluate(async (el) => {
      const look = () => [el.getAttribute('aria-disabled'), getComputedStyle(el).opacity];
      for (const end = performance.now() + 350; look()[1] !== '0.55' && performance.now() < end; ) await new Promise(requestAnimationFrame);
      return look();
    });
    if (process.env.AH_SHOTS) await page.screenshot({ path: join(process.env.AH_SHOTS, `${name}-rests.png`) });
    const at = await spot();
    let again = 0;
    // A key right after another belongs to what that one was for (askGuard.ts): each of these comes after a pause.
    for (const ms of how === 'digit' || how === 'Enter' ? [900, 1700] : [400, 700, 1000, 1500]) {
      await page.waitForTimeout(Math.max(0, came + ms - Date.now()));
      // A machine that has fallen behind presses too late to say anything.
      if (Date.now() - came > 1850) break;
      await press();
      again++;
    }
    assert.ok(again, 'pressed again in time');
    await page.waitForFunction(() => !document.querySelector('[data-rests]'), null, { timeout: 5000 });
    assert.deepEqual([sent, answers().length], [1, 1], `${again} more presses: none sent`);
    const [from, to] = await rested();
    assert.ok(to - from >= 1900 && to - from < 2600, `it rested ${to - from} ms`);
    assert.ok(said, 'one line says so at once');
    assert.deepEqual(looks, ['true', '0.55'], 'it looks so');
    if (process.env.AH_SHOTS) await page.screenshot({ path: join(process.env.AH_SHOTS, `${name}-rested.png`) });
    assert.deepEqual(await spot(), at, 'nothing moved');
    // (A button's look fades back.)
    await until(async () => (await yes.evaluate((el) => getComputedStyle(el).opacity)) === '1', 600, 'and looks it no more');
    await page.waitForTimeout(Math.max(PAUSE_MS + 100, came + 2500 - Date.now()));
    await press();
    await until(async () => answers().length === 2, 5000, 'and then it answers');
    assert.equal(sent, 2);
    await page.context().close();
    // Asking still, it would stand in every Inbox after this one.
    ah.tmux('kill-window', '-t', `it:${name}`);
    // Gone from the host's list too: going later, its card would leave under the next test's finger.
    await until(async () => !(await http(ah, 'GET', '/api/state')).json().windows.some((w: any) => w.name === name), 10_000, 'its session has gone');
  });
}

for (const [after, view, rests] of [[200, 'gui', true], [3000, 'gui', false], [3000, 'terminal', false]] as const) {
  test(`a yes refused because its request had gone, and a new one ${after} ms after its card went (${view === 'gui' ? 'chat' : 'terminal'}): ${rests ? 'a second press meant for the old one answers nothing' : 'it answers at once'}`, { skip, timeout: 60_000 }, async () => {
    const name = `zz-gone-${after}-${view}`;
    const next = join(scratch, `${name}.next`);
    const { page, answers } = await asking(name, { view, then: next });
    const card = page.locator(view === 'gui' ? '.approval' : '.ask-banner');
    const yes = card.locator('.ask-option', { hasText: 'Yes' });
    await yes.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(STOOD + PAUSE_MS);
    let sent = 0;
    page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/choose') && sent++);
    await page.evaluate(() => Object.assign(window, { held: [] }));
    const asked = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.name === name);
    const { uid, askId } = await asked();
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '1', prompt: askId } })).status, 200);
    await until(async () => !(await asked()).ask, 10_000, 'nothing asked');
    // The host is at its next request before the page hears of the old one's end. When that reaches the page is the page's own
    // time, not how long the agent, tmux and the host take: what it's told as it's refused is from before, and its stream is held.
    const between = (await http(ah, 'GET', '/api/state')).json();
    writeFileSync(next, '');
    await until(async () => (await asked()).ask?.text.includes('build-2'), 10_000, 'the next request, at the host');
    await page.route('**/api/state', async (route) => ((await page.evaluate(() => !!(window as any).held)) ? route.fulfill({ json: between }) : route.continue()));
    // In the page's own time: when the refusal came, the new card, and whether it ever rested.
    await page.evaluate(([sel, after]) => {
      const w = Object.assign(window, { seen: { refused: 0, shown: 0, rested: false } });
      const fetched = window.fetch;
      window.fetch = async (...a) => { const r = await fetched(...a); if (r.status === 409) w.seen.refused = performance.now(); return r; };
      let gone = false;
      const look = () => {
        if (!gone && w.seen.refused && !document.querySelector(sel)) (gone = true, setTimeout(() => (window as any).letGo(), after));
        if (!w.seen.shown && document.querySelector(sel)?.textContent?.includes('build-2')) w.seen.shown = performance.now();
        w.seen.rested ||= !!document.querySelector('[data-rests]');
        requestAnimationFrame(look);
      };
      look();
    }, [view === 'gui' ? '.approval' : '.ask-banner', after] as const);
    const seen = () => page.evaluate(() => ({ ...(window as any).seen, now: performance.now() }) as { refused: number; shown: number; rested: boolean; now: number });
    await yes.click();
    await card.filter({ hasText: 'build-2' }).waitFor({ timeout: 10_000 });
    const b = (await yes.boundingBox())!;
    const press = () => page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    const { refused, shown } = await seen();
    assert.ok(refused, 'it was refused');
    if (rests) {
      assert.ok(shown - refused < 1500, `it came in time: ${Math.round(shown - refused)} ms`);
      await press();
      const { now } = await seen();
      assert.ok(now - refused < 1950, `pressed in time: ${Math.round(now - refused)} ms`);
      await page.waitForTimeout(400);
      assert.deepEqual([sent, answers().length], [1, 1], 'nothing sent');
      assert.equal((await seen()).rested, true, 'and it looked so');
      // Two seconds from the refusal, not from when it came.
      await page.waitForTimeout(Math.max(0, refused + 2100 - (await seen()).now));
      assert.equal(await page.locator('[data-rests]').count(), 0);
    } else {
      assert.ok(shown - refused > 2000, `well after: ${Math.round(shown - refused)} ms`);
      await page.waitForTimeout(700);
    }
    await press();
    await until(async () => answers().length === 2, 3000, 'it answers');
    if (!rests) assert.equal((await seen()).rested, false, 'and never rested');
    await page.context().close();
    ah.tmux('kill-window', '-t', `it:${name}`);
  });
}

test('a yes refused, then away to another session and straight back: a digit pressed as you land answers nothing yet', { skip, timeout: 90_000 }, async () => {
  ah.tmux('new-window', '-t', 'it', '-n', 'zz-elsewhere', 'sleep 600');
  const { page, answers } = await asking('zz-landing');
  const side = (name: string) => page.locator('.side-session', { hasText: name }).first();
  await on(page, 1).locator('.ask-option').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(STOOD + PAUSE_MS);
  let sent = 0;
  page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/choose') && sent++);
  await page.evaluate(() => Object.assign(window, { dead: true }));
  const { uid, askId } = (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.name === 'zz-landing');
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '1', prompt: askId } })).status, 200);
  await until(async () => { const w = (await http(ah, 'GET', '/api/state')).json().windows.find((q: any) => q.uid === uid); return w.askId && w.askId !== askId; }, 10_000, 'the next request');
  await on(page, 1).locator('.ask-option', { hasText: 'Yes' }).click();
  await on(page, 2).waitFor({ timeout: 4000 });
  const came = Date.now();
  await side('zz-elsewhere').click();
  await on(page, 2).waitFor({ state: 'detached', timeout: 2000 });
  await side('zz-landing').click();
  await on(page, 2).waitFor({ timeout: 2000 });
  await page.locator('.approval .ask-panel').focus();
  await page.waitForTimeout(Math.max(0, PAUSE_MS + 100 - (Date.now() - came)));
  assert.ok(Date.now() - came < 1850, `back in time: ${Date.now() - came} ms`);
  await page.keyboard.press('1');
  await page.waitForTimeout(500);
  assert.deepEqual([sent, answers().length], [1, 1], 'nothing sent');
  await page.waitForTimeout(Math.max(PAUSE_MS + 100, came + 2500 - Date.now()));
  await page.keyboard.press('1');
  await until(async () => answers().length === 2, 5000, 'and then it answers');
  await page.context().close();
  for (const name of ['zz-landing', 'zz-elsewhere']) ah.tmux('kill-window', '-t', `it:${name}`);
});

for (const [how, unheard] of [
  ['turns the question away', (route) => route.abort()],
  ['takes the question and never answers', () => {}],
] as Array<[string, (route: Route) => unknown]>) {
  test(`a yes refused, and the host ${how} when asked what is so: one line, and it isn't asked again and again`, { skip, timeout: 60_000 }, async () => {
    const { page, answers } = await asking(`zz-${how.split(' ')[0]}`);
    const yes = on(page, 1).locator('.ask-option', { hasText: 'Yes' });
    await yes.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(STOOD);
    await page.evaluate(() => Object.assign(window, { dead: true }));
    let looks = 0;
    await page.route('**/api/state', (route) => {
      looks++;
      return unheard(route);
    });
    await page.route('**/choose', (route) => route.fulfill({ status: 409, json: { error: 'it is asking something else now', code: 'prompt_changed' } }));
    await yes.click();
    const line = page.locator('.toast', { hasText: 'It’s asking something else now. Your answer wasn’t sent.' });
    await line.waitFor({ timeout: 8000 });
    assert.equal(await page.locator('.toast').count(), 1, 'one line');
    await line.waitFor({ state: 'detached', timeout: 10_000 });
    await page.waitForTimeout(3000);
    assert.equal(await page.locator('.toast').count(), 0, 'and not again');
    assert.equal(looks, 2, 'asked twice, and no more');
    assert.deepEqual(answers(), []);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.context().close();
    ah.tmux('kill-window', '-t', `it:zz-${how.split(' ')[0]}`);
  });
}

test("a yes to a request that ended in the terminal: its card goes; while the host's list still has it, one line says it's over", { skip, timeout: 60_000 }, async () => {
  const { page, answers } = await asking('zz-ended', { once: true });
  const yes = on(page, 1).locator('.ask-option', { hasText: 'Yes' });
  await yes.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(STOOD);
  await page.evaluate(() => Object.assign(window, { dead: true }));
  const old = (await http(ah, 'GET', '/api/state')).json();
  const { uid, id } = old.windows.find((w: any) => w.name === 'zz-ended');
  ah.tmux('send-keys', '-t', id, '2');
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid).status !== 'waiting', 10_000, 'the request over');
  // The host's list a look behind, as it was while the request stood.
  await page.route('**/api/state', (route) => route.fulfill({ json: old }));
  const pressed = async () => {
    const answer = page.waitForResponse((r) => r.url().endsWith('/choose'));
    await yes.click();
    const said = await answer;
    assert.deepEqual([said.status(), (await said.json()).code], [409, 'not_waiting']);
  };
  await pressed();
  const line = page.locator('.toast', { hasText: 'It’s no longer waiting on that.' });
  await line.waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.toast').count(), 1, 'one line');
  await line.waitFor({ state: 'detached', timeout: 10_000 });
  // The list as it is now: the card goes, and nothing more is said.
  await page.unroute('**/api/state');
  await pressed();
  await on(page, 1).waitFor({ state: 'detached', timeout: 4000 });
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('.toast').count(), 0);
  assert.deepEqual(answers(), ['1:2'], 'only the answer given in the terminal');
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
  // Others wait too, and only the first two are open: this one opens from its line, which takes the keyboard to its title.
  const line = page.locator('.need-line', { hasText: 'zz-tap' });
  await card.or(line).first().waitFor({ timeout: 30_000 });
  if (await line.count()) await line.tap();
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

/** The request on `page`, which never hears of it from here, is answered elsewhere: the host has the next one, if there is one. */
async function answeredElsewhere(name: string, next: string | null) {
  const its = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.name === name);
  const w = await its();
  assert.equal((await http(ah, 'POST', `/api/sessions/${w.uid}/choose`, { body: { key: '1', prompt: w.askId } })).status, 200);
  await until(async () => { const now = await its(); return next ? now.askId && now.askId !== w.askId && now.ask?.text?.includes(next) : now.status !== 'waiting'; }, 15_000, `the host reads ${next ?? 'that it asks nothing'}`);
}

test('a number sent as the next request comes up is not its answer: it stays in the box, and says why', { skip, timeout: 60_000 }, async () => {
  const { page, answers } = await asking('zz-number-late');
  await on(page, 1).locator('.ask-option').first().waitFor({ timeout: 30_000 });
  const box = page.locator('.composer textarea');
  await box.click();
  await page.keyboard.type('1');
  await page.waitForTimeout(1000);
  // On its way as the first is answered elsewhere.
  await page.route('**/api/sessions/*/send', async (r) => {
    await answeredElsewhere('zz-number-late', 'build-2');
    await r.continue();
  }, { times: 1 });
  await page.keyboard.press('Enter');
  await page.locator('.failed-draft', { hasText: 'it asked something since' }).waitFor({ timeout: 30_000 });
  assert.deepEqual(answers(), ['1:1'], 'the one given elsewhere');
  assert.equal(await box.inputValue(), '1');
  // Read by now, and sent again: it's for the one that's there.
  await on(page, 2).locator('.ask-option').first().waitFor();
  await page.waitForTimeout(2500);
  await until(async () => (await page.keyboard.press('Enter'), await page.waitForTimeout(700), answers().length > 1), 10_000, 'the answer');
  assert.deepEqual(answers(), ['1:1', '2:1']);
  await page.context().close();
});

test('a number written for the request before is not sent to the one in its place, until you send it again', { skip, timeout: 60_000 }, async () => {
  const { page, answers } = await asking('zz-number-before');
  await on(page, 1).locator('.ask-option').first().waitFor({ timeout: 30_000 });
  const box = page.locator('.composer textarea');
  await box.click();
  await page.keyboard.type('1');
  await answeredElsewhere('zz-number-before', 'build-2');
  await on(page, 2).locator('.ask-option').first().waitFor();
  // Long enough to be read: it isn't held for coming too soon.
  await page.waitForTimeout(2500);
  await page.keyboard.press('Enter');
  await page.locator('.toast', { hasText: 'just asked something' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(500);
  assert.deepEqual(answers(), ['1:1']);
  assert.equal(await box.inputValue(), '1');
  await page.keyboard.press('Enter');
  await until(async () => answers().length > 1, 10_000, 'the answer');
  assert.deepEqual(answers(), ['1:1', '2:1']);
  await page.context().close();
});

for (const [away, leave, back] of [
  ['another session was looked at', (page: Page) => page.locator('.side-session', { hasText: 'zz-elsewhere' }).first().click(), (page: Page, name: string) => page.locator('.side-session', { hasText: name }).first().click()],
  ['the page was loaded again', (page: Page) => page.goto('about:blank'), (page: Page) => page.goBack({ waitUntil: 'domcontentloaded' })],
] as Array<[string, (page: Page) => Promise<unknown>, (page: Page, name: string) => Promise<unknown>]>)
  test(`a number written for the request before is held too when ${away} in between`, { skip, timeout: 90_000 }, async () => {
    const name = `zz-left-${away.includes('page') ? 'load' : 'look'}`;
    ah.tmux('new-window', '-t', 'it', '-n', 'zz-elsewhere', 'sleep 300');
    const { page, answers } = await asking(name);
    await on(page, 1).locator('.ask-option').first().waitFor({ timeout: 30_000 });
    const box = page.locator('.composer textarea');
    await box.click();
    await page.keyboard.type('1');
    // Long enough for the host to have it.
    await page.waitForTimeout(1500);
    await leave(page);
    await answeredElsewhere(name, 'build-2');
    await back(page, name);
    await on(page, 2).locator('.ask-option').first().waitFor({ timeout: 30_000 });
    await until(async () => (await box.inputValue()) === '1', 10_000, 'the draft is back');
    await page.waitForTimeout(2500);
    await box.click();
    await page.keyboard.press('Enter');
    await page.locator('.toast', { hasText: 'just asked something' }).waitFor({ timeout: 5000 });
    await page.waitForTimeout(500);
    assert.deepEqual(answers(), ['1:1'], 'the one given elsewhere');
    assert.equal(await box.inputValue(), '1');
    await page.keyboard.press('Enter');
    await until(async () => answers().length > 1, 10_000, 'the answer');
    assert.deepEqual(answers(), ['1:1', '2:1']);
    await page.context().close();
  });

test('a number written for a request still answers that one after the page was loaded again, with no word', { skip, timeout: 90_000 }, async () => {
  const { page, answers } = await asking('zz-same-load');
  await on(page, 1).locator('.ask-option').first().waitFor({ timeout: 30_000 });
  const box = page.locator('.composer textarea');
  await box.click();
  await page.keyboard.type('1');
  await page.waitForTimeout(1500);
  await page.goto('about:blank');
  await page.goBack({ waitUntil: 'domcontentloaded' });
  await on(page, 1).locator('.ask-option').first().waitFor({ timeout: 30_000 });
  await until(async () => (await box.inputValue()) === '1', 10_000, 'the draft is back');
  await page.waitForTimeout(2500);
  await box.click();
  await page.keyboard.press('Enter');
  await until(async () => answers().length > 0, 10_000, 'the answer').catch(async (e) => assert.fail(`${e.message}: ${await page.locator('.toast').allInnerTexts()}`));
  assert.deepEqual(answers(), ['1:1']);
  await page.context().close();
});

test('a number for a request that is gone is no message of one letter', { skip, timeout: 60_000 }, async () => {
  const { page } = await asking('zz-number-gone', { then: join(scratch, 'never') });
  await on(page, 1).locator('.ask-option').first().waitFor({ timeout: 30_000 });
  const box = page.locator('.composer textarea');
  await box.click();
  await page.keyboard.type('1');
  await answeredElsewhere('zz-number-gone', null);
  await on(page, 1).waitFor({ state: 'detached' });
  await page.waitForTimeout(700);
  const sent = page.waitForResponse('**/api/sessions/*/send');
  await page.keyboard.press('Enter');
  assert.equal((await sent).status(), 409);
  await page.locator('.failed-draft', { hasText: 'Not sent' }).waitFor();
  assert.equal(await box.inputValue(), '1');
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
        assert.ok(askId);
        assert.equal(sent[0].prompt, askId);
        await page.locator('.toast', { hasText: 'Your answer wasn’t sent.' }).waitFor({ timeout: 5000 });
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

for (const works of [false, true])
  test(`Enter pressed on and on over Approve in the Inbox opens nothing the keyboard is handed to; a click there does, and so does Enter after a pause${works ? ', also right after the card went' : ''}`, { skip, timeout: 60_000 }, async () => {
    alone();
    const name = works ? 'zz-handed-row' : 'zz-handed';
    // Its agent asks on at once, and the keyboard comes to that request's title; or it works for a while, and it's on its session's row.
    const goOn = works ? join(scratch, 'zz-handed-on') : '';
    const { page, answers } = await asking(name, { plain: true, then: goOn });
    const inbox = page.locator('.nav-item', { hasText: 'Inbox' }).first();
    const approve = page.locator('.card-needs', { hasText: name }).getByRole('button', { name: 'Approve', exact: true });
    /** Approve, and Enter again and again until the keyboard has been elsewhere in the list for a while; then until it's where it stays. */
    const mashed = async (n: number) => {
      await inbox.click();
      // What it asks after your answer rests a second.
      await page.locator('.need-open:not([inert])', { has: approve }).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(PAUSE_MS + 200);
      await approve.focus();
      const from = Date.now();
      for (let there = 0; there < n; ) {
        await page.keyboard.press('Enter');
        if (await page.evaluate(() => !!document.activeElement?.closest('.inbox-lists, a.side-session') && !document.activeElement.closest('.card-foot'))) there++;
        assert.equal(new URL(page.url()).hash, '', 'still the Inbox');
        assert.ok(Date.now() - from < 20_000, 'the keyboard was never handed on');
        await page.waitForTimeout(80);
      }
      await page.locator(works ? ':is(.inbox-lists a.row, a.side-session):focus' : '.need-open:not([inert]) .card-title:focus', { hasText: name }).waitFor({ timeout: 5000 });
    };
    const opened = () => page.waitForFunction(() => location.hash !== '', null, { timeout: 5000 });
    await mashed(6);
    await page.locator(':is(.inbox-lists *, a.side-session):focus').click();
    await opened();
    if (works) writeFileSync(goOn, '');
    await mashed(1);
    // Short enough that the second in which a pointer's press opens nothing there isn't over yet.
    await page.waitForTimeout(PAUSE_MS + 50);
    await page.keyboard.press('Enter');
    await opened();
    assert.deepEqual(answers(), ['1:', '2:'], 'each prompt answered once');
    await page.context().close();
  });

for (const [where, view] of [['the Inbox', 'gui'], ['Chat', 'gui'], ['the Terminal view', 'terminal']] as const) for (const phone of where === 'the Terminal view' ? [false] : [false, true])
  test(`a request seen in part keeps your yes in ${where}${phone ? ' on a phone' : ''}: it says that some may be missing, and the yes goes in`, { skip, timeout: 60_000 }, async () => {
    alone();
    const name = `zz-part-${where.split(' ').at(-1)!.toLowerCase()}${phone ? '-p' : ''}`;
    const { page, answers } = await asking(name, { view, cut: true, phone });
    if (where === 'the Inbox') await (phone ? page.goto(`http://localhost:${ah.port}/`) : page.locator('.nav-item', { hasText: 'Inbox' }).first().click());
    const card = page.locator(where === 'the Inbox' ? '.card-needs' : where === 'Chat' ? '.gui .approval' : '.ask-banner', where === 'the Inbox' ? { hasText: name } : {});
    await card.locator('.ask-cut', { hasText: 'Part of this may be missing. Read it in the terminal before you answer.' }).waitFor({ timeout: 30_000 });
    assert.deepEqual((await card.locator('.ask-option').allInnerTexts()).map((t) => t.replace(/^\d\s*|\s*\d$/g, '').trim()), ['Yes', 'No']);
    if (process.env.AH_SHOTS) await page.screenshot({ path: join(process.env.AH_SHOTS, `${name}.png`) });
    await page.waitForTimeout(1500);
    const yes = card.locator('.ask-option', { hasText: 'Yes' });
    await (phone ? yes.tap() : yes.click());
    await until(async () => answers().length > 0, 10_000, 'the yes');
    assert.deepEqual(answers(), ['1:1']);
    await page.context().close();
  });

for (const [where, view, how] of [['the Inbox', 'gui', 'unseen'], ['Chat', 'gui', 'unseen'], ['the Terminal view', 'terminal', 'unseen']] as const)
  test(`a request whose answers aren't in sight, and whose yes is Enter, has no Approve in ${where}: it says where, and Deny denies`, { skip, timeout: 60_000 }, async () => {
    const name = `zz-${how}-${where.split(' ').at(-1)!.toLowerCase()}`;
    if (where === 'the Inbox') alone();
    const { page, answers } = await asking(name, { view, plain: true, agent: 'claude' });
    if (where === 'the Inbox') await page.locator('.nav-item', { hasText: 'Inbox' }).first().click();
    const card = page.locator(where === 'the Inbox' ? '.card-needs' : where === 'Chat' ? '.gui .approval' : '.ask-banner', where === 'the Inbox' ? { hasText: name } : {});
    await card.getByText("Approve this one in its terminal: its answers aren't in sight here.").waitFor({ timeout: 30_000 });
    assert.equal(await card.getByRole('button', { name: /^(Approve|Yes|1)/ }).count(), 0, 'a button that is always refused');
    // Both in one look: the card may still glide to its place, and takes no press until it's there.
    const [deny, words] = await card.evaluate((c) => [[...c.querySelectorAll('button')].find((b) => b.textContent!.trim() === 'Deny')!, [...c.querySelectorAll('.ask-asked')].at(-1)!].map((e) => e.getBoundingClientRect().left) as [number, number]);
    assert.ok(Math.abs(deny - words) < 2, `Deny begins where the words over it do: at ${deny}, they at ${words}`);
    if (process.env.AH_SHOTS) for (const [size, viewport] of [['desk', { width: 1440, height: 900 }], ['phone', { width: 393, height: 852 }]] as const) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(700);
      await page.screenshot({ path: join(process.env.AH_SHOTS, `no-approve-${name.slice(10)}-${size}.png`) });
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

for (const [where, how, phone] of [['the Inbox', 'unseen', false], ['Chat', 'unseen', false], ['the Inbox', 'unseen', true], ['Chat', 'unseen', true]] as const)
  test(`where Approve is withheld, Open terminal goes to it: ${where}, no answers in sight, ${phone ? 'phone' : 'computer'}`, { skip, timeout: 60_000 }, async () => {
    alone();
    const name = `zz-to-${how}-${where.split(' ').at(-1)!.toLowerCase()}-${phone ? 'p' : 'd'}`;
    const log = join(scratch, `${name}.log`);
    writeFileSync(log, '');
    ah.tmux('new-window', '-t', 'it', '-n', name, `claude ${log} '' plain`);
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
    await go.click();
    await page.locator('.xterm-rows, .xterm-screen').first().waitFor({ timeout: 15_000 });
    await page.locator('.ask-banner').waitFor();
    if (!phone) await page.waitForFunction(() => !!document.activeElement?.closest('.xterm'), undefined, { timeout: 5000 });
    assert.equal(readFileSync(log, 'utf8'), '', 'nothing answered on the way');
    await page.context().close();
  });

// Codex leaves lines out by its own sign; of the other nothing is known: both say so, and both keep your yes.
for (const agent of ['codex', 'bare'])
  test(`${agent}: a request that may not be whole says so and keeps its yes, on a computer and a phone`, { skip, timeout: 60_000 }, async () => {
    alone();
    const name = `zz-where-${agent}`;
    ah.tmux('new-window', '-t', 'it', '-n', name, `${agent} ${join(scratch, `${name}.log`)}`);
    for (const phone of [false, true]) {
      const page = await (await browser.newContext(phone ? { ...devices['iPhone 15 Pro'] } : { viewport: { width: 1440, height: 900 } })).newPage();
      await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
      const card = page.locator('.card-needs', { hasText: name });
      await card.locator('.ask-cut', { hasText: 'Part of this may be missing.' }).waitFor({ timeout: 30_000 });
      assert.equal(await card.locator('.ask-option', { hasText: /Yes/ }).count(), 1);
      assert.equal(await card.locator('.ask-option', { hasText: /No/ }).count(), 1);
      await page.context().close();
    }
  });
