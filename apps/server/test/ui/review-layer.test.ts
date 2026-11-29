// A layer read as a reviewer reads it: its title in full beside the actions, its role from
// the PR title, and findings you can reword and close where the agent left them. Real page →
// disposable host → a stand-in GitHub (test/ui/reviewHost.ts). No production state.
import '../scratch.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_REVIEW_LAYER_SHOTS');
const LONG = 'feat(vest): add opt-in suite.changed() so a field and its dependents revalidate together (F2)';
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost((p) => (p.number === 2 ? { ...p, title: LONG } : p));
});

after(async () => {
  if (host) await host.stop();
});

const finding = async (o: Record<string, unknown>) => (await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/findings`, { body: { ownerPr: 2, severity: 'should', ...o } })).json() as { id: number };
const findings = async () => (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}/findings`)).json() as { id: number; title: string; body: string; state: string }[];

test('desktop: CI checks put failures first and mute skipped and neutral runs', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/2`);
  await page.route('**/layers/2/checks', (route) => route.fulfill({
    json: {
      head: 'a'.repeat(40),
      passedAbove: null,
      runs: ['skipped', 'success', 'neutral', 'in_progress', 'failure', 'queued', 'timed_out'].map((state, id) => ({
        id, name: state, status: ['in_progress', 'queued'].includes(state) ? state : 'completed',
        conclusion: ['in_progress', 'queued'].includes(state) ? null : state, url: null, runId: null,
      })),
    },
  }));
  await page.getByRole('button', { name: '1 check pass', exact: true }).click();
  const tray = page.getByRole('region', { name: 'CI checks', exact: true });
  await tray.locator('.check-run').first().waitFor();
  assert.deepEqual(await tray.locator('.check-name').allTextContents(), ['failure', 'timed_out', 'in_progress', 'queued', 'success', 'skipped', 'neutral']);
  assert.equal(await tray.locator('.check-dot.bad').count(), 2);
  assert.equal(await tray.locator('.check-dot.run').count(), 2);
  assert.equal(await tray.locator('.check-dot.ok').count(), 1);
  assert.equal(await tray.locator('.check-dot.muted').count(), 2);
  for (const dot of await tray.locator('.check-dot.muted').all()) {
    assert.equal(await dot.evaluate((el) => getComputedStyle(el).backgroundColor), await dot.evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--muted)';
      el.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    }));
  }
  if (shots) await page.screenshot({ path: join(shots, 'desktop-ci-checks.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the layer’s title is whole beside the actions, with the role its PR title gives it', { skip, timeout: 120_000 }, async () => {
  // A laptop's width with the reviewer open: where the title used to be squeezed to a few letters.
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/2`);
  const title = page.locator('header.layer-head h2');
  await title.waitFor({ timeout: 20_000 });
  assert.equal(await title.innerText(), LONG);
  assert.equal(await page.locator('header.layer-head .role-chip').innerText(), 'F2');
  const box = (await title.boundingBox())!;
  assert.ok(box.width > 500, `the title has room (${Math.round(box.width)}px)`);
  // Nothing in the header sits on it.
  for (const b of await page.locator('header.layer-head button, header.layer-head a').all()) {
    const r = await b.boundingBox();
    if (!r) continue;
    const overlaps = r.x < box.x + box.width && box.x < r.x + r.width && r.y < box.y + box.height && box.y < r.y + r.height;
    assert.ok(!overlaps, `${await b.innerText()} overlaps the title`);
  }
  // The send button names the agent, not its session's whole title.
  if (shots) await page.screenshot({ path: join(shots, 'desktop-layer-title.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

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

test('desktop: Up next reviews the stack through before the bottom layer, ready, is up to merge', { skip, timeout: 120_000 }, async () => {
  // #1 reviewed with its gates open: ready to merge, while #2 and #3 haven't been read.
  await until(async () => !!(await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}`)).json().layers.find((l: { pr: number }) => l.pr === 1)?.current, 20_000, '#1 fetched');
  assert.equal((await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/layers/1/approve`, { body: {} })).status, 200);
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}`);
  const next = page.locator('section.up-next');
  await next.waitFor({ timeout: 20_000 });
  // #2 (F2, from its title) is next, to read or, after the test above, with a finding to send: not #1's merge.
  await until(async () => /F2/.test(await next.innerText()), 20_000, 'Up next is F2');
  assert.doesNotMatch(await next.innerText(), /ready to merge/);
  if (shots) await page.screenshot({ path: join(shots, 'desktop-up-next.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});
