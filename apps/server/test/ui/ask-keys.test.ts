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
import { chromium, type Browser, type Page } from 'playwright-core';
import { cleanup, startAh, until, type Ah } from '../helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

// The next prompt is on screen the moment one is answered, in its place. With $2, the first waits for that file.
const AGENT = `#!/bin/bash
log=$1; n=1
[ -n "$2" ] && { printf 'READY\\n'; until [ -e "$2" ]; do sleep 0.05; done; }
while true; do
  printf '\\033[2J\\033[H Bash command\\n\\n   rm -rf build-%s\\n   Remove a build folder\\n\\n Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n' $n
  IFS= read -rsn1 key
  printf '%s:%s\\n' $n "$key" >> "$log"
  n=$((n+1))
done
`;

let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-askkeys-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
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
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** The session of a new stand-in, on screen in Chat, with what it was answered. */
async function asking(name: string, gate = '') {
  const log = join(scratch, `${name}.log`);
  writeFileSync(log, '');
  ah.tmux('new-window', '-t', 'it', '-n', name, `claude ${log} ${gate}`);
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('.side-session', { hasText: name }).first().click({ timeout: 30_000 });
  return { page, answers: () => readFileSync(log, 'utf8').split('\n').filter(Boolean) };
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
    await page.waitForFunction(() => document.activeElement?.classList.contains('ask-panel'), null, { timeout: 10_000 });
    // Read, then answered.
    await page.waitForTimeout(700);
    if (key !== '1') await page.keyboard.press('ArrowDown');
    const press = async () => {
      if (!held) return page.keyboard.press(key);
      await page.keyboard.down(key);
    };
    await press();
    await until(async () => answers().length > 0, 10_000, 'the first answer');
    await on(page, 2).waitFor();
    // The keyboard is wherever it's worst: back on the question, as Reply would put it.
    for (let i = 0; i < 12; i++) {
      await panel.evaluate((el, yes) => (yes ? el.querySelector<HTMLElement>('.ask-option') : (el as HTMLElement))?.focus(), key !== '1');
      await press();
      await page.waitForTimeout(held ? 50 : 200);
    }
    if (held) await page.keyboard.up(key);
    await page.waitForTimeout(500);
    assert.deepEqual(answers(), ['1:1'], 'only the first');
    // After a pause the same key is an answer again.
    await page.waitForTimeout(700);
    await page.keyboard.press(key);
    await until(async () => answers().length > 1, 10_000, 'the second answer');
    assert.deepEqual(answers(), ['1:1', '2:1']);
    await page.context().close();
  });
}

test('a click answers what it is on, at once, each time; so does a screen reader, whose click has no press', { skip, timeout: 60_000 }, async () => {
  const { page, answers } = await asking('zz-click');
  await on(page, 1).getByRole('button', { name: /^Yes/ }).click({ timeout: 30_000 });
  await until(async () => answers().length > 0, 10_000, 'the first answer');
  await on(page, 2).getByRole('button', { name: /^No/ }).click();
  await until(async () => answers().length > 1, 10_000, 'the second answer');
  await page.waitForTimeout(700);
  await on(page, 3).getByRole('button', { name: /^Yes/ }).evaluate((el: HTMLElement) => el.click());
  await until(async () => answers().length > 2, 10_000, 'the third answer');
  assert.deepEqual(answers(), ['1:1', '2:2', '3:1']);
  await page.context().close();
});

test('a message being typed as the agent asks is not its answer, and stays in the box', { skip, timeout: 60_000 }, async () => {
  const gate = join(scratch, 'go');
  const { page, answers } = await asking('zz-typing', gate);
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
  await page.locator('.toast', { hasText: 'just asked something' }).waitFor();
  await page.waitForTimeout(700);
  assert.deepEqual(answers(), []);
  assert.equal((await box.inputValue()).trim(), '1');
  // Sent again, having seen it: now it's the answer.
  await page.keyboard.press('Enter');
  await until(async () => answers().length > 0, 10_000, 'the answer');
  assert.deepEqual(answers(), ['1:1']);
  await page.context().close();
});
