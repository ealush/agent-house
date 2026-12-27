// A pull request from a fork (your own here: for somebody else's the page offers a review on GitHub), with one agent alone in the repository: the page picks no
// session for it, and never offers to have its branch rebased and pushed.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost((p) => (p.number === 1 ? { ...p, isCrossRepository: true, headRepositoryOwner: { login: 'contributor' }, author: { login: 'contributor' }, mergeable: 'CONFLICTING' } : p), { agent: true, viewer: 'contributor' });
  const f = await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/findings`, { body: { ownerPr: 1, title: 'Return 2', body: 'b should be 2.', severity: 'blocking' } });
  assert.equal(f.status, 200, f.body);
});

after(async () => {
  if (host) await host.stop();
});

test("a fork's pull request: you choose the session, the agent is told to push nothing, and only its author can rebase it", { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 900 } }, `review/${host.stackId}/1`);
  await page.getByText('Conflicts with main. It comes from a fork: only its author can rebase it.').waitFor({ timeout: 20_000 });
  assert.equal(await page.getByRole('button', { name: 'Ask the agent to rebase' }).count(), 0);
  await page.getByText('contributor:base').first().waitFor({ timeout: 20_000 });

  await page.getByRole('button', { name: /^Send 1 to / }).click();
  const dialog = page.locator('dialog.review-dispatch');
  const session = dialog.getByRole('combobox', { name: 'Session to send to' });
  await until(async () => /Fixer/.test((await session.textContent()) ?? ''), 20_000, 'the agent offered');
  assert.equal(await session.evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.textContent), 'Choose a session', 'the agent that happens to work here isn’t picked for you');
  const send = dialog.getByRole('button', { name: 'Send', exact: true });
  assert.equal(await send.isDisabled(), true, 'nor sent to');
  assert.match(await dialog.getByRole('textbox', { name: 'Message' }).inputValue(), /Push nothing, neither to the fork nor here/);
  await session.selectOption((await session.locator('option', { hasText: 'Fixer' }).first().getAttribute('value'))!);
  await send.click();
  await dialog.waitFor({ state: 'detached', timeout: 20_000 });
  await until(async () => /Push nothing/.test(host.agentInput()), 20_000, 'the agent got it');
  assert.doesNotMatch(host.agentInput(), /commit and push|git push/);
  assert.deepEqual(errors, []);
  await ctx.close();
});
