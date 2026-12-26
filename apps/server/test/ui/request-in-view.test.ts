// A request comes fully into view when you're at the end of the conversation, also the one that takes an
// answered one's place, and Latest never lies over it: real page → disposable host → a stand-in with a
// long conversation behind it that asks two questions, then whether to send the answers. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser } from 'playwright-core';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { DEFAULT_PRESETS } from '../../server/config.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
/** How the host knows a prompt on Claude's screen: a review and a permission are seen by these alone. */
const { waitingPatterns } = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';

let ah: Ah;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-inview-'));
  const agent = join(scratch, 'agent.mjs');
  writeFileSync(
    agent,
    `import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
for (let n = 0; n < 30; n++) appendFileSync(join(dir, id + '.jsonl'), JSON.stringify({ type: n % 2 ? 'assistant' : 'user', uuid: 'm' + n, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: n % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: 'Message ' + n + ', with enough words in it to take a line or two on a phone.' }] } }) + '\\n');
await import(${JSON.stringify(new URL('../fixtures/picker.js', import.meta.url).href)});
`,
  );
  // One that wants to run a command: the call is in its transcript, without a result, and the prompt is on its screen.
  const runs = join(scratch, 'runs.mjs');
  writeFileSync(
    runs,
    `import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
const id = randomUUID();
const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(dir, { recursive: true });
const says = (n, type, content) => appendFileSync(join(dir, id + '.jsonl'), JSON.stringify({ type, uuid: 'm' + n, sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content } }) + '\\n');
for (let n = 0; n < 30; n++) says(n, n % 2 ? 'assistant' : 'user', [{ type: 'text', text: 'Message ' + n + '. ' + 'Some words to scroll past. '.repeat(8) }]);
says(30, 'assistant', [{ type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: './keys/rotate.sh', description: 'Rotate the keys' } }]);
const draw = () => process.stdout.write('\\x1b[2J\\x1b[H' + '─'.repeat(process.stdout.columns) + '\\r\\n Bash command\\r\\n   ./keys/rotate.sh\\r\\n   Rotate the keys\\r\\n Do you want to proceed?\\r\\n ❯ 1. Yes\\r\\n   2. No\\r\\n');
draw();
process.stdout.on('resize', draw);
setInterval(() => {}, 1e6);
`,
  );
  let dist = process.env.AH_UI_DIST ?? '';
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Asks on', command: `exec ${process.execPath} ${agent} question ${scratch}/keys.log`, match: '^node$', waitingPatterns, questions: 'claude', feed: 'claude' }, { id: 'runs', name: 'Runs', command: `exec ${process.execPath} ${runs}`, match: '^node$', waitingPatterns, questions: 'claude', feed: 'claude' }] });
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test('phone: each question, and the one about sending them, comes fully into view with nothing over it', { skip, timeout: 90_000 }, async () => {
  const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } })).json();
  await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid)?.ask?.dialog, 20_000, 'the first question');
  const page = await (await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 700 } })).newPage();
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  const card = page.locator('.approval .ask-panel');
  /** Settled: where the card is, and what of the feed can be seen. */
  const inView = async (what: string) => {
    await card.getByText(what).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(700);
    const at = await page.locator('.gui-scroll').evaluate((el) => {
      const cs = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const ask = document.querySelector('.approval .ask-panel')!.getBoundingClientRect();
      return { top: ask.top - box.top - (parseFloat(cs.scrollPaddingTop) || 0), below: box.bottom - (parseFloat(cs.scrollPaddingBottom) || 0) - ask.bottom, height: ask.height };
    });
    assert.ok(at.top >= -1 && at.below >= -1, `"${what}" fully in view: ${JSON.stringify(at)}`);
    assert.equal(await page.locator('.gui-latest').count(), 0, `nothing over "${what}"`);
  };
  await inView('Pick a color');
  await card.locator('.ask-row', { hasText: 'Red' }).tap();
  await inView('Pick toppings');
  await card.locator('.ask-row', { hasText: 'Cheese' }).tap();
  await card.locator('.ask-submit').tap();
  await inView('Ready to submit your answers?');
  assert.match(await card.innerText(), /Pick a color\s+Red\s+Pick toppings\s+Cheese/, 'what will be sent');
});

for (const [size, options] of [['phone', { ...devices['iPhone 13'] }], ['desktop', { viewport: { width: 1280, height: 720 } }]] as const)
  test(`${size}: a command waiting for a yes is said once, by its card, or by Question when that is scrolled away`, { skip, timeout: 60_000 }, async () => {
    const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'runs', cwd: `${ah.dir}/files` } })).json();
    await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid)?.status === 'waiting', 20_000, 'the prompt');
    const page = await (await browser.newContext(options)).newPage();
    await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
    await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
    await page.locator('.approval .ask-panel').getByText('./keys/rotate.sh').first().waitFor({ timeout: 20_000 });
    await page.locator('.gui .msg', { hasText: 'Message 29' }).waitFor();
    assert.doesNotMatch(await page.locator('.gui-feed').innerText(), /Running a command/, 'nothing runs before the yes');
    assert.doesNotMatch(await page.locator('.session-head').innerText(), /needs you/i, 'the title keeps its room');
    await page.locator('.gui-scroll').evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
      el.scrollTop = 200;
    });
    const there = page.getByRole('button', { name: "Jump to the agent's pending question" });
    await there.waitFor();
    assert.equal((await there.innerText()).trim(), 'Question');
    assert.doesNotMatch(await page.locator('.session-head').innerText(), /needs you/i);
    await there.click();
    await there.waitFor({ state: 'detached' });
    await page.close();
  });
