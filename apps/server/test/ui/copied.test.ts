// "Copied" on a button: a second press while it stands starts its time anew, and leaving takes the
// timer with it (web/useBriefly.ts). A sign-in's code is in signin.test.ts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';
import { copies, saysCopied } from './copies.ts';
import { openLevel } from './menus.ts';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true, says: 'The fix is up. Run it:\n\n```sh\npnpm test\n```' });
});

after(async () => {
  if (host) await host.stop();
});

/** A page of a host other devices reach, at its made-up address. */
async function at(hash: string): Promise<{ page: Page; done: () => Promise<void> }> {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 900 } }, hash, 'light');
  await ctx.addInitScript(copies);
  await page.route('**/api/auth/overview', async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...(await answer.json()), enabled: true, address: 'https://box.example.ts.net' } });
  });
  await page.reload();
  return { page, done: async () => { assert.deepEqual(errors, []); await page.unrouteAll({ behavior: 'wait' }); await ctx.close(); } };
}

test('in a session: a code block, a message and the scrollback', { skip, timeout: 90_000 }, async () => {
  const { page, done } = await at(host.agentUid!);
  await saysCopied(page.locator('.msg .code-copy').first(), 1200);
  await saysCopied(page.locator('.msg-copy').first(), 1200);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await openLevel(page, 'More');
  await page.getByRole('menuitem', { name: 'Scrollback as text' }).click();
  await saysCopied(page.locator('.capture-head button').first(), 2000);
  await done();
});

test('in Settings: the address, and the command that joins a machine, whose timer goes with its sheet', { skip, timeout: 90_000 }, async () => {
  const { page, done } = await at('settings/security');
  await saysCopied(page.getByRole('button', { name: 'Copy the address' }), 2000);
  await page.evaluate(() => (location.hash = 'settings/hosts'));
  await page.getByRole('button', { name: /^Add a machine/ }).click();
  const copy = page.locator('.add-machine .new-token button');
  await saysCopied(copy, 2000);
  const running = () => page.evaluate(() => [...(window as unknown as { timers: Map<number, number> }).timers.values()].filter((ms) => ms === 2000).length);
  const others = await running();
  await copy.click();
  await page.waitForFunction(() => document.querySelector('.add-machine .new-token button')?.textContent === 'Copied');
  assert.equal(await running(), others + 1, 'its time runs');
  await page.keyboard.press('Escape');
  await page.locator('.add-machine').waitFor({ state: 'detached' });
  assert.equal(await running(), others, 'and ends with the sheet');
  await done();
});
