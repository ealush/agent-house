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
import { cleanup, http, signIn, until } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';
import { state, tool } from '../hosts-bed.ts';
import { chrome, shotsDir } from './reviewHost.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
// Sessions' credentials are read from their processes' environment (/proc), as test/cli.test.ts does.
const skip = process.platform !== 'linux' ? 'reads /proc' : chrome ? false : 'no Chromium';
const shots = shotsDir('AH_SAYS_SHOTS');
const LONG = 'The release notes mention the new sidebar and the faster search. Should they also cover the change to how sessions are restored after a restart, or keep that for the next release?';
/** Near the most a question may be (500 characters). */
const LONGEST = 'The notes list every change since the last version, small ones too, and readers told us they stop after the third. I could move the small ones to a page of their own, with a link from here, and keep the three that matter on this one. The page would need a name, and the old links to a change would have to lead to its new place. The other way is to leave them where they are and fold them under a line that says how many there are. Which of the two should I do?';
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
  ah = await startBed({ auth: {} }, { AH_DIST: dist, AH_HOSTNAME: 'studio' });
  // Its answers are yours only when you're signed in.
  ah.you = await signIn(ah);
  ({ uid } = await launch(ah, 'claude', ah.project, 'Release notes'));
  await say(ah, uid, 'Draft the release notes');
  await asked('Which version is this?', ['2.0', '1.9.1'], { choice: '2.0' });
  await asked(LONG, undefined, { text: WRITTEN });
  await asked('Post it to the forum too?', ['Yes', 'No'], { approve: false });
  await asked(LONGEST, ['Their own page', 'Stay'], { choice: 'Their own page' });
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
      const [cookie, ...value] = ah.you!.split('=');
      await ctx.addCookies([{ name: cookie, value: value.join('='), url: `http://localhost:${ah.port}` }]);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript((t) => {
        localStorage.setItem('ah.view', 'gui');
        localStorage.setItem('ah.theme', t);
      }, theme);
      await page.goto(`http://localhost:${ah.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
      const said = page.locator('.msg.from.ah');
      await until(async () => (await said.count()) === 4, 20_000, 'all four');
      if (shots) await page.screenshot({ path: join(shots, `${name}-${theme}.png`) });
      const bubbles = await page.locator('.msg.user .bubble').allTextContents();
      assert.deepEqual(bubbles.map((b) => b.trim()), ['Draft the release notes']);
      assert.doesNotMatch((await said.allTextContents()).join('\n'), /jr-[0-9a-f]|\[ah\]|The user/);

      // An answer: which question, and what you said, readable as it stands.
      const [chosen, written, closed, longest] = [said.nth(0), said.nth(1), said.nth(2), said.nth(3)];
      assert.deepEqual(await Promise.all(['.from-label', '.from-question', '.from-body'].map(async (c) => (await chosen.locator(c).innerText()).trim())), ['You answered', 'Which version is this?', '2.0']);
      // The head measures as on main (393 on a phone, 1180 on a computer): ah's own label
      // keeps its own width and doesn't stretch across the head.
      if (name === 'phone') await page.setViewportSize({ width: 393, height: 844 });
      const headLabel = chosen.locator('.from-label');
      assert.equal(await headLabel.evaluate((e) => getComputedStyle(e).flexGrow), '0', 'the label does not grow');
      const [labelBox, headBox] = await Promise.all([headLabel.boundingBox(), chosen.locator('.from-head').first().boundingBox()]);
      assert.ok(labelBox && headBox && labelBox.width < 150 && labelBox.width < headBox.width / 2, `label ${labelBox?.width} of head ${headBox?.width}`);
      assert.equal((await written.locator('.from-body').innerText()).trim(), WRITTEN);
      // The question reads whole, under its head, with nothing to press; your answer under it is the stronger.
      const whole = (l: typeof said) => l.locator('.from-question').evaluate((el) => el.scrollHeight <= el.clientHeight + 1);
      for (const card of [chosen, written]) {
        assert.equal(await whole(card), true);
        assert.equal(await card.locator('button.from-head, .from-head [aria-expanded]').count(), 0, 'nothing is hidden, so nothing unfolds');
      }
      const question = written.locator('.from-question');
      assert.equal(await question.innerText(), LONG);
      const [under, label, words] = await Promise.all(['.from-question', '.from-label', '.from-body'].map(async (c) => (await written.locator(c).boundingBox())!));
      assert.ok(under.y >= label.y + label.height - 1 && under.x < label.x, 'under the heading, the card’s full width');
      assert.ok(words.y >= under.y + under.height, 'and what you said under it');
      const card = (await written.locator('.from-card').boundingBox())!;
      assert.ok(card.y + card.height - (words.y + words.height) <= 12, 'which ends the card');
      const ink = (c: string) => written.locator(c).first().evaluate((el) => getComputedStyle(el).color);
      assert.notEqual(await ink('.from-question'), await ink('.from-body .md p'), 'the question is quieter than your answer');

      // One of many lines shows its first four until you ask.
      const asked = longest.locator('.from-question');
      const height = async () => (await asked.boundingBox())!.height;
      const line = await asked.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
      const folded = await height();
      const head = longest.getByRole('button', { name: /You answered/ });
      if (name === 'phone') assert.ok((await head.boundingBox())!.height >= 44, 'a finger’s height');
      if (await head.count()) {
        assert.equal(Math.round(folded / line), 4, 'four lines');
        assert.equal(await head.getAttribute('aria-expanded'), 'false');
        await head.click();
        assert.ok((await height()) >= folded + line * 1.9, 'the whole of it, never just one line more');
      }
      assert.equal(await whole(longest), true);
      if (shots) await page.screenshot({ path: join(shots, `${name}-${theme}-open.png`) });

      // What ah says of its own is a line: its words are there when you unfold it.
      assert.equal((await closed.locator('.from-label').innerText()).trim(), 'You closed a question');
      assert.equal((await closed.locator('.from-question').innerText()).trim(), 'Post it to the forum too?');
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
