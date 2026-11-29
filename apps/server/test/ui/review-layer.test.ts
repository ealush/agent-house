// A layer read as a reviewer reads it: findings you can reword, and close where the agent
// left them. Real page →
// disposable host → a stand-in GitHub (test/ui/reviewHost.ts). No production state.
import '../scratch.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_REVIEW_LAYER_SHOTS');
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost();
});

after(async () => {
  if (host) await host.stop();
});

const finding = async (o: Record<string, unknown>) => (await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/findings`, { body: { ownerPr: 2, severity: 'should', ...o } })).json() as { id: number };
const findings = async () => (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}/findings`)).json() as { id: number; title: string; body: string; state: string }[];

test('desktop: a finding with the agent closes from where it is, and any finding can be reworded', { skip, timeout: 120_000 }, async () => {
  const sent = await finding({ title: 'Refresh the description', body: 'The numbers are stale.' });
  await http(host.ah, 'PATCH', `/api/review/stacks/${host.stackId}/findings/${sent.id}`, { body: { state: 'sent' } });
  const open = await finding({ title: 'Rename it', body: 'Too vague.' });
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/2`);
  const list = page.getByRole('region', { name: 'Findings' });
  await list.locator('.finding-title', { hasText: 'Refresh the description' }).click();
  // The agent fixed it without a push (a description, a reply): Fixed, without reopening it first.
  await list.getByRole('button', { name: 'Fixed', exact: true }).click();
  await until(async () => (await findings()).find((f) => f.id === sent.id)?.state === 'addressed', 20_000, 'marked fixed');

  await list.locator('.finding-title', { hasText: 'Rename it' }).click();
  await list.getByRole('button', { name: 'Edit', exact: true }).click();
  const words = list.getByRole('textbox', { name: 'The finding: the first line is the title' });
  assert.equal(await words.inputValue(), 'Rename it\nToo vague.');
  await words.fill('Rename it to planAffected\nIt says what it returns.');
  if (shots) await page.screenshot({ path: join(shots, 'desktop-finding-edit.png') });
  await list.getByRole('button', { name: 'Save', exact: true }).click();
  await until(async () => (await findings()).find((f) => f.id === open.id)?.title === 'Rename it to planAffected', 20_000, 'reworded');
  assert.equal((await findings()).find((f) => f.id === open.id)?.body, 'It says what it returns.');
  await list.locator('.finding-title', { hasText: 'Rename it to planAffected' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});
