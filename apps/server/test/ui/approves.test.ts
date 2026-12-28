// What an answer approves stands open above the answers, wherever a request is answered: real page →
// disposable host → a stand-in agent whose permission prompt is only on its screen. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Locator } from 'playwright-core';
import { ASKS } from './asks.ts';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { stood } from './stood.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

const ANSWERS = [' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)'];
/** Codex draws no line over a request: its heading stands under an empty row. */
const CODEX = ['', '› 1. Yes, proceed (y)', "  2. Yes, and don't ask again for commands that start with `./keys/rotate.sh --all` (p)", '  3. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel'];
const LONG = Array.from({ length: 5 }, (_, i) => `   ./keys/rotate.sh --step ${i + 1} --because "the old key of service ${i + 1} ran out"`);
const PROMPTS: Record<string, { screen: string[]; shows: RegExp[] }> = {
  command: { screen: [' Bash command', '   ./keys/rotate.sh', '   Rotate the keys', ' Do you want to proceed?'], shows: [/^\$ \.\/keys\/rotate\.sh\nRotate the keys$/] },
  // A command's own row with Codex's mark: what's over it is still the command.
  marked: { screen: [' Bash command', '   rm -rf ~/work', '   $ ls', ' Do you want to proceed?'], shows: [/^\$ rm -rf ~\/work\n\$ ls$/] },
  codex: { screen: ['  Would you like to run the following command?', '  Reason: it needs the network', '  $ ./keys/rotate.sh --all'], shows: [/^\$ \.\/keys\/rotate\.sh --all$/] },
  edit: { screen: [' Edit file', ' src/app.tsx', '╌'.repeat(40), ' 1 -  const a = 1;', ' 1 +  const a = 2;', '╌'.repeat(40), ' Do you want to make this edit to app.tsx?'], shows: [/src\/app\.tsx/, /1 \+ {2}const a = 2;/] },
  tool: { screen: [' Tool use', '   github - create_issue(title: "x")', ' Do you want to proceed?'], shows: [/create_issue\(title: "x"\)/] },
  long: { screen: [' Bash command', ...LONG, ' Do you want to proceed?'], shows: [/--step 1 /, /--step 5 /] },
  gone: { screen: [...Array.from({ length: 60 }, (_, i) => `   echo ${i}`), ' Do you want to proceed?'], shows: [/echo 59/] },
  // As server/fixtures/plan has a real one: more of it is a scroll away.
  plan: { screen: ['   Ready to code?', '   1. Move the sessions  ↓', `  ${'─'.repeat(40)}`, '   Would you like to proceed?'], shows: [] },
};

let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-approves-'));
  let dist = process.env.AH_UI_DIST ?? '';
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), `#!/bin/bash\n${ASKS}draw() { printf '\\033[2J\\033[H'; case $file in */gone) cols=$(wide);; */plan) cols=$(wide); printf '▔%.0s' $(seq $cols); echo;; */codex) cols=$(wide); echo;; *) edge;; esac; cat "$file"; }\nfile=$1; ask\nsleep 600\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  copyFileSync(join(bin, 'claude'), join(bin, 'codex'));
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
  ah.tmux('new-session', '-d', '-s', 'it', '-n', 'zz-idle', '-x', '120', '-y', '40');
  for (const [name, { screen }] of Object.entries(PROMPTS)) {
    writeFileSync(join(scratch, name), [...screen, ...(name === 'codex' ? CODEX : ANSWERS)].join('\n') + '\n');
    ah.tmux('new-window', '-t', 'it', '-n', `asks-${name}`, `${name === 'codex' ? 'codex' : 'claude'} ${join(scratch, name)}`);
  }
  const waiting = async () => (await http(ah, 'GET', '/api/state')).json().windows.filter((w: { status: string }) => w.status === 'waiting').length;
  await until(async () => (await waiting()) === Object.keys(PROMPTS).length, 40_000, 'every prompt is read');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const uidOf = async (name: string): Promise<string> => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { name: string }) => w.name === `asks-${name}`).uid;

/** The page at `at` ("inbox", or a session's uid), in Chat or the terminal. */
async function open(at: string, view: 'gui' | 'terminal', options: BrowserContextOptions = { viewport: { width: 1440, height: 900 } }) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  await page.addInitScript((v) => localStorage.setItem('ah.view', v), view);
  await page.goto(`http://localhost:${ah.port}/#${at}`, { waitUntil: 'domcontentloaded' });
  return { ctx, page };
}

/** It's in the card, on show, over the first answer and under anything else, and nothing hides it. */
async function stands(card: Locator, name: string, where: string) {
  const block = card.locator('.ask-command');
  await block.waitFor({ timeout: 15_000 });
  const text = (await block.innerText()).trim();
  for (const shows of PROMPTS[name].shows) assert.match(text, shows, `${name}, ${where}`);
  assert.equal(await block.evaluate((el) => !!el.closest('details')), false, 'not folded');
  await card.locator('.ask-option').first().waitFor();
  // All of it in one look. As its terminal opens, the window gets another size: until the agent has drawn itself for that, the
  // host can't tell that all of the request is there, says so for a moment, and the answers are drawn anew as that comes and goes.
  const at = await card.evaluate((el) => {
    const box = (e: Element | null) => e && (({ top, bottom, width }) => ({ top, bottom, width }))(e.getBoundingClientRect());
    return { block: box(el.querySelector('.ask-command'))!, all: box(el.querySelector('.ask-options'))!, answers: [...el.querySelectorAll('.ask-option')].map((e) => box(e)!), rest: box(el.querySelector('.ask-raw summary')) };
  });
  const yes = at.answers[0];
  assert.ok(at.block.width > 0 && at.block.bottom <= yes.top, `${name}, ${where}: above the answers`);
  // A column, never a bar across the card, and every answer as wide as it, the Yes too.
  assert.ok(at.all.width > 0 && at.all.width <= 480 && at.answers.every((a) => Math.abs(a.width - at.all.width) <= 1), `${name}, ${where}: ${at.all.width} px of answers, each ${at.answers.map((a) => a.width).join(', ')}`);
  // The rest of the screen is under the answers, folded: nothing stands between them and what they approve.
  if (at.rest) assert.ok(at.rest.top > yes.top, `${name}, ${where}: the terminal text is below`);
  assert.doesNotMatch(await card.innerText(), /\(esc\)/i, "a key of its own window isn't a key here");
}

test('in the Inbox, in a session and over the terminal, what a Yes approves is open above it', { skip, timeout: 120_000 }, async () => {
  const inbox = await open('inbox', 'gui');
  for (const name of ['command', 'marked', 'codex', 'edit', 'tool']) {
    const line = inbox.page.locator('.requests [aria-expanded="false"]', { hasText: `asks-${name}` });
    const card = inbox.page.locator('.requests article', { hasText: `asks-${name}` });
    await line.or(card).first().waitFor();
    if (await line.count()) await line.click();
    await stands(card, name, 'Inbox');
    for (const view of ['gui', 'terminal'] as const) {
      const { ctx, page } = await open(await uidOf(name), view);
      await stands(page.locator(view === 'gui' ? '.ask-panel' : '.ask-banner').first(), name, view);
      await ctx.close();
    }
  }
  await inbox.ctx.close();
});

test('more than eight lines says so and opens; a beginning that scrolled away is said too', { skip, timeout: 90_000 }, async () => {
  const long = await open(await uidOf('long'), 'gui', devices['iPhone 13']);
  const all = long.page.getByRole('button', { name: /^Show all/ });
  await all.waitFor();
  const block = long.page.locator('.ask-command');
  assert.match(await block.innerText(), /--step 5 /);
  const closed = (await block.boundingBox())!.height;
  // The conversation still comes in over it.
  await stood(all);
  await all.tap();
  await long.page.getByRole('button', { name: 'Show less' }).waitFor();
  assert.ok((await block.boundingBox())!.height > closed, 'it opened');
  assert.equal(await long.page.locator('.ask-cut').count(), 0, 'nothing is missing');
  await long.ctx.close();

  const gone = await open(await uidOf('gone'), 'gui');
  await gone.page.locator('.approval .ask-cut', { hasText: 'Part of this may be missing' }).waitFor();
  assert.match(await gone.page.locator('.approval .ask-command').innerText(), /echo 59/, 'what there is of it');
  assert.equal(await gone.page.locator('.approval .ask-option', { hasText: 'Yes' }).count(), 1, 'and its yes is yours to give');
  await gone.ctx.close();
  // So with a plan longer than its window.
  for (const [at, view, card] of [[await uidOf('plan'), 'gui', '.approval'], [await uidOf('plan'), 'terminal', '.ask-banner']] as const) {
    const plan = await open(at, view);
    await plan.page.locator(`${card} .ask-cut`, { hasText: 'Part of this may be missing' }).waitFor();
    assert.equal(await plan.page.locator(`${card} .ask-option`, { hasText: 'Yes' }).count(), 1, view);
    await plan.ctx.close();
  }
});
