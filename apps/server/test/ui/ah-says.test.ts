// What ah types into a session itself, in the real page: your answer to its question reads as an
// answer (which question, what you said) and the rest is a line, on the left under ah's mark,
// never your bubble (server/envelope.ts). AH_SAYS_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';
import { state, tool } from '../hosts-bed.ts';
import { chrome, shotsDir } from './reviewHost.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
// Sessions' credentials are read from their processes' environment (/proc), as test/cli.test.ts does.
const skip = process.platform !== 'linux' ? 'reads /proc' : chrome ? false : 'no Chromium';
const shots = shotsDir('AH_SAYS_SHOTS');
const LONG = 'The release notes mention the new sidebar and the faster search. Should they also cover the change to how sessions are restored after a restart, or keep that for the next release?';
const WRITTEN = 'Keep it for the next release.\nMention the faster search first.';
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let uid: string;

type Entry = { from?: { kind: string; event?: string } };
const told = async () => ((await http(ah, 'GET', `/api/sessions/${uid}/feed?limit=50`)).json().entries as Entry[]).filter((e) => e.from);
/** Asked by the session's own tool, answered by you, and heard. */
async function asked(question: string, options: string[] | undefined, answer: object): Promise<void> {
  const before = (await told()).length;
  const r = await tool(ah, uid, 'ask_user', { question, ...(options ? { options } : {}) });
  assert.equal(r.error, false, r.text);
  const run = await until(async () => (await state(ah)).jobs.waiting[0]?.runId, 10_000, 'it waits on you');
  assert.equal((await http(ah, 'POST', `/api/jobs/runs/${run}/decide`, { body: answer })).status, 200);
  await until(async () => (await told()).length === before + 1, 30_000, 'heard');
}

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-says-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist, AH_HOSTNAME: 'studio' });
  ({ uid } = await launch(ah, 'claude', ah.project, 'Release notes'));
  await say(ah, uid, 'Draft the release notes');
  await asked('Which version is this?', ['2.0', '1.9.1'], { choice: '2.0' });
  await asked(LONG, undefined, { text: WRITTEN });
  await asked('Post it to the forum too?', ['Yes', 'No'], { approve: false });
  browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

for (const [name, options] of [
  ['desktop', { viewport: { width: 1180, height: 820 } }],
  ['phone', devices['iPhone 13']],
] as [string, BrowserContextOptions][]) {
  for (const theme of ['light', 'dark']) {
    test(`${name} ${theme}: your answer is an answer, ah's notes are lines, and neither is your bubble`, { skip, timeout: 120_000 }, async () => {
      const ctx = await browser.newContext(options);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript((t) => {
        localStorage.setItem('ah.view', 'gui');
        localStorage.setItem('ah.theme', t);
      }, theme);
      await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
      const said = page.locator('.msg.from.ah');
      await until(async () => (await said.count()) === 3, 20_000, 'all three');
      if (shots) await page.screenshot({ path: join(shots, `${name}-${theme}.png`) });
      const bubbles = await page.locator('.msg.user .bubble').allTextContents();
      assert.deepEqual(bubbles.map((b) => b.trim()), ['Draft the release notes']);
      assert.doesNotMatch((await said.allTextContents()).join('\n'), /jr-[0-9a-f]|\[ah\]|The user/);

      // An answer: which question, and what you said, readable as it stands.
      const [chosen, written, closed] = [said.nth(0), said.nth(1), said.nth(2)];
      assert.deepEqual(await Promise.all(['.from-label', '.from-what', '.from-body'].map(async (c) => (await chosen.locator(c).innerText()).trim())), ['You answered', 'Which version is this?', '2.0']);
      assert.equal((await written.locator('.from-body').innerText()).trim(), WRITTEN);
      // A long question is one line until you ask for it whole.
      const question = written.locator('.from-what');
      const height = async () => (await question.boundingBox())!.height;
      const folded = await height();
      assert.ok(folded < 30, `one line: ${folded}px`);
      const head = written.getByRole('button', { name: /You answered/ });
      assert.equal(await head.getAttribute('aria-expanded'), 'false');
      if (name === 'phone') assert.ok((await head.boundingBox())!.height >= 44, 'a finger’s height');
      await head.click();
      assert.ok((await height()) > folded * 1.5, 'the whole question');
      assert.equal(await question.innerText(), LONG);
      const [under, label] = [(await question.boundingBox())!, (await written.locator('.from-label').boundingBox())!];
      assert.ok(under.y >= label.y + label.height - 1 && under.x < label.x, 'under the heading, the card’s full width');
      if (shots) await page.screenshot({ path: join(shots, `${name}-${theme}-open.png`) });

      // What ah says of its own is a line: its words are there when you unfold it.
      assert.equal((await closed.locator('.from-label').innerText()).trim(), 'You closed a question');
      assert.equal((await closed.locator('.from-what').innerText()).trim(), 'Post it to the forum too?');
      assert.equal(await closed.locator('.from-body').count(), 0);
      await closed.getByRole('button', { name: /You closed a question/ }).click();
      assert.match(await closed.locator('.from-body').innerText(), /was closed without an answer/);
      // On the left, inside the page.
      const box = (await written.boundingBox())!;
      assert.ok(box.x + box.width <= page.viewportSize()!.width, 'nothing past the edge');
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
}
