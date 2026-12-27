// A layer you never reviewed, whose fix came after somebody else's words about it: it opens whole,
// and nothing on it is "since your review". Real page → disposable host → a stand-in GitHub.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { devices } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, markReviewed, reviewHost, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;
type L = { pr: number; status: string; current: unknown; reviewed: unknown; dispatch: { state: string; phase?: string } | null };
const stack = async (): Promise<{ syncedAt: number; layers: L[] }> => (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}`)).json();
const at = async (n: number): Promise<L> => (await stack()).layers.find((l) => l.pr === n)!;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true });
  await until(async () => (await at(1)).current && (await at(2)).current, 20_000, 'both fetched');
  // #1 you reviewed; #2 you never opened. A session, by the secret in its own environment, asks for a change to each.
  assert.equal(await markReviewed(host.ah, host.stackId, 1), 200);
  const w = (await http(host.ah, 'GET', '/api/state')).json().windows.find((x: { uid: string }) => x.uid === host.agentUid);
  const pid = host.ah.tmux('display-message', '-p', '-t', w.id, '#{pane_pid}').trim();
  const secret = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find((e) => e.startsWith('AH_SESSION_TOKEN='))!.slice(17);
  const headers = { 'x-ah-session': host.agentUid!, 'x-ah-session-token': secret };
  // Each fix is pushed once its message is typed in: what's pushed while it waits is an earlier turn's.
  // #1's is the newer: its card stands open in the Inbox, and #2's is a folded line under it.
  for (const [n, file, text] of [[2, 'd.ts', 'export const d = 2;\n'], [1, 'b.ts', 'export const b = 2;\n']] as const) {
    const sent = await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/layers/${n}/dispatch`, { token: host.ah.localToken(), headers, body: { text: 'Return 2', targetUid: host.agentUid } });
    assert.equal(sent.status, 200, sent.body);
    await until(async () => (await at(n)).dispatch?.phase !== 'queued', 40_000, `#${n}'s message, typed in`);
    // One that had to wait: the host has seen it typed in once it has read the stack again. It looks every few seconds.
    const typed = Date.now() / 1000;
    if (sent.json().outcome === 'queued') await until(async () => (await stack()).syncedAt > typed || (await at(n)).dispatch?.phase === 'working', 40_000, `#${n}'s message, seen by the host`);
    await host.push(n, file, text);
  }
  await until(async () => (await at(1)).status === 'rereview' && (await at(2)).status === 'rereview', 20_000, 'both came back');
});
after(async () => {
  if (host) await host.stop();
});

for (const [name, device] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 15 Pro']]] as const)
  test(`${name}: a fix for a layer you never reviewed opens the whole layer, and says you haven't reviewed it`, { skip, timeout: 90_000 }, async () => {
    assert.equal((await at(2)).reviewed, null);
    const { ctx, page, errors } = await host.open(device, `review/${host.stackId}/2`);
    await page.locator('.review-diff .dl.add', { hasText: 'export const d = 2;' }).waitFor({ timeout: 20_000 });
    // c.ts was there before the words were sent: a page that starts on the fix leaves it out.
    await page.locator('.review-diff .dl.add', { hasText: 'export const c = () => 1;' }).waitFor({ timeout: 10_000 });
    assert.equal(await page.locator('.layer').getByText(/since your review/i).count(), 0);
    if (name === 'phone') await page.locator('.layer-verdict-bar', { hasText: 'Pushed · not reviewed yet' }).waitFor();
    // The one you did review still starts on what changed since.
    await page.evaluate((h) => (location.hash = h), `review/${host.stackId}/1`);
    await page.locator('.review-diff .dl.add', { hasText: 'export const b = 2;' }).waitFor({ timeout: 20_000 });
    await page.locator('.review-diff .dl.del', { hasText: 'export const b = 1;' }).waitFor();
    // The Inbox tells the two apart, open and folded.
    await page.evaluate(() => (location.hash = 'inbox'));
    const never = "Pushed fixes · you haven't reviewed this layer yet";
    const card = (title: string, says: string) => page.locator('.card-review', { hasText: title }).locator('.card-kind', { hasText: says });
    await card('Add b', 'Updated since your review').waitFor({ timeout: 20_000 });
    const folded = page.locator('.need-line', { hasText: 'Add c' });
    await folded.locator('.need-ask', { hasText: never }).waitFor();
    await folded.click();
    await card('Add c', never).waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  });
