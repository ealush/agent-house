// What the page says of findings sent to an agent, for each place their message can be.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { devices } from 'playwright-core';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_REVIEW_SIZE_SHOTS');
let host: ReviewHost;
before(async () => {
  if (!skip) host = await reviewHost();
});
after(async () => {
  if (host) await host.stop();
});

for (const [name, options] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 15 Pro']]] as const)
  test(`${name}: findings with an agent say where their message is, and when the agent needs your answer`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, errors } = await host.open(options, 'review');
    let dispatch: Record<string, unknown> = {};
    await page.route(new RegExp(`/api/review/stacks/${host.stackId}(\\?.*)?$`), async (r) => {
      const res = await r.fetch();
      const stack = await res.json();
      Object.assign(stack.layers.find((l: { pr: number }) => l.pr === 2), {
        status: 'fixing',
        dispatch: { id: 1, pr: 2, kind: 'fix', targetUid: 'u', targetTitle: 'Fixer', targetAgent: 'claude', sentAt: Math.floor(Date.now() / 1000), doneAt: null, findings: [1, 2], text: 'x', ...dispatch },
      });
      await r.fulfill({ response: res, json: stack });
    });
    for (const [is, says, rail] of [
      [{ state: 'sent', phase: 'queued', asks: true }, 'Claude Code needs your answer first · 2 findings wait', 'Needs your answer'],
      [{ state: 'sent', phase: 'queued' }, '2 findings with Claude Code · queued', 'Queued for Claude Code'],
      [{ state: 'sent', phase: 'delivered' }, '2 findings with Claude Code · delivered', 'Sent to Claude Code'],
      [{ state: 'working', phase: 'working' }, '2 findings with Claude Code · working on it', 'Claude Code is fixing 2'],
      [{ state: 'working', phase: 'working', asks: true }, 'Claude Code needs your answer · 2 findings with it', 'Needs your answer'],
      [{ state: 'working' }, '2 findings with Claude Code · working on it', 'Claude Code is fixing 2'], // a host that says no more
    ] as const) {
      dispatch = is;
      await page.goto(`http://localhost:${host.ah.port}/#review/${host.stackId}/2`);
      await page.reload();
      const band = page.locator('.layer-band');
      await band.waitFor({ timeout: 20_000 });
      const line = (await band.innerText()).replace(/\s+/g, ' ');
      assert.ok(line.startsWith(`${says} · sent `), line);
      // The stack beside it says the same.
      if (name === 'desktop') assert.ok((await page.locator('.rail-row.on').innerText()).includes(rail), await page.locator('.rail-row.on').innerText());
      if (name === 'desktop' && 'asks' in is) assert.equal(await page.locator('.rail-row.on .rail-facts').evaluate((e) => [e, ...e.querySelectorAll('span')].some((x) => x.scrollWidth > x.clientWidth && getComputedStyle(x).textOverflow === 'ellipsis')), false, 'whole, not cut');
      if (shots && 'asks' in is) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, `${name}-${is.phase}-asks.png`) }));
    }
    assert.deepEqual(errors, []);
    await page.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  });
