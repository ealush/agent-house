// Every link in an answer says where it goes before its words: a pull request's chip its
// arrows, a review's chip its stack, a session's chip its agent's logo, a link to GitHub
// GitHub's mark, any other web page a globe, a mail address an envelope.
// Real page → disposable host → a stand-in GitHub (me/proj, #1 ← #2 ← #3 in review) and a
// stand-in agent whose answer has one of each (test/ui/reviewHost.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { devices } from 'playwright-core';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_LINK_MARK_SHOTS');
let host: ReviewHost;

const SAYS = [
  'Where things stand:',
  '',
  '| What | Where |',
  '| --- | --- |',
  '| The fix | https://github.com/me/proj/pull/2 |',
  '| Its review | {origin}/#review/{stack}/2 |',
  '| Upstream | https://github.com/someone/else/pull/5 |',
  '| The bug | https://github.com/someone/else/issues/41 |',
  '| The docs | [Release notes](https://example.com/releases) |',
  '| Who fixed it | #{self} |',
  '| Who to ask | sam@example.com |',
  '',
  '- The same race, upstream: https://github.com/someone/else/pull/5#issuecomment-1234567890',
].join('\n');

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: SAYS });
});

after(async () => {
  if (host) await host.stop();
});

for (const [name, options] of [
  ['desktop', { viewport: { width: 1280, height: 860 } }],
  ['phone', devices['iPhone 13']],
] as const) {
  for (const theme of ['dark', 'light'] as const) {
    test(`${name}, ${theme}: each link leads with the mark of where it goes`, { skip, timeout: 120_000 }, async () => {
      const { ctx, page, errors } = await host.open(options, host.agentUid!, theme);
      const answer = page.locator('.msg').filter({ hasText: 'Where things stand' }).last();
      const pull = answer.locator('a.pull-chip', { hasText: 'proj#2' });
      await pull.waitFor({ timeout: 20_000 });
      // A phone starts a long table with its first rows; the links in the others are there at a press.
      if (name === 'phone') await answer.getByRole('button', { name: '3 more rows' }).click();
      // The chips: a pull request's arrows, a review's stack, the words after them unchanged.
      assert.equal(await pull.locator('svg.icon').count(), 1);
      assert.equal((await pull.textContent())?.trim(), 'proj#2');
      const review = answer.locator('a.review-chip');
      await review.waitFor({ timeout: 20_000 });
      assert.equal(await review.locator('svg.icon').count(), 1);
      // A session: its agent's logo where the "#" was, then its name.
      const session = answer.locator('a.session-chip');
      await session.waitFor({ timeout: 20_000 });
      assert.match((await session.locator('img').getAttribute('src')) ?? '', /claude/);
      assert.equal((await session.textContent())?.trim(), 'Fixer');
      // GitHub's pages that aren't a review here: GitHub's mark, still GitHub's link.
      for (const href of ['https://github.com/someone/else/pull/5', 'https://github.com/someone/else/issues/41']) {
        const a = answer.locator(`a[href="${href}"]`);
        assert.equal(await a.locator('svg.link-mark').getAttribute('data-mark'), 'github', href);
        assert.equal((await a.textContent())?.trim(), href, 'its words are what they were');
        assert.equal(await a.getAttribute('target'), '_blank');
      }
      // Another page on the web: a globe, before the words someone gave it.
      const docs = answer.locator('a[href="https://example.com/releases"]');
      assert.equal(await docs.locator('svg.link-mark').getAttribute('data-mark'), 'globe');
      assert.equal((await docs.textContent())?.trim(), 'Release notes');
      // A mail address: an envelope.
      const mail = answer.locator('a[href="mailto:sam@example.com"]');
      assert.equal(await mail.locator('svg.link-mark').getAttribute('data-mark'), 'mail');
      assert.equal((await mail.textContent())?.trim(), 'sam@example.com');
      // The mark is the size of the words it leads, on their line.
      const box = await docs.locator('svg.link-mark').boundingBox();
      const size = await docs.evaluate((a) => parseFloat(getComputedStyle(a).fontSize));
      assert.ok(box && Math.abs(box.height - size * 0.95) < 1, `mark ${box?.height} for ${size}px words`);
      // An address too long for the rest of its line goes to the next one, and its mark goes with it.
      const [lead, first] = await answer.locator('li a').evaluate((a) => {
        const words = document.createRange();
        const text = document.createTreeWalker(a, NodeFilter.SHOW_TEXT).nextNode()!;
        words.setStart(text, 0);
        words.setEnd(text, 1);
        return [a.querySelector('svg.link-mark')!, words].map((x) => [...x.getClientRects()].at(-1)!).map((r) => ({ middle: r.top + r.height / 2, start: r.left, end: r.right }));
      });
      assert.ok(Math.abs(lead.middle - first.middle) < 8 && first.start - lead.end < 8, `the mark at ${lead.middle}, ${lead.end}, its words at ${first.middle}, ${first.start}`);
      if (shots) await answer.screenshot({ path: join(shots, `${name}-${theme}.png`) });
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
}
