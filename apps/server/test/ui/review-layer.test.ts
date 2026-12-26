// A layer read as a reviewer reads it: its title in full beside the actions, its role from
// the PR title, and findings you can reword and close where the agent left them. Real page →
// disposable host → a stand-in GitHub (test/ui/reviewHost.ts). No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { devices, type Locator } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { contrast } from '../../web/statusColors.ts';
import { readPixels } from './paint.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_REVIEW_LAYER_SHOTS');
const LONG = 'feat(vest): add opt-in suite.changed() so a field and its dependents revalidate together (F2)';
let host: ReviewHost;

before(async () => {
  if (skip) return;
  // Someone else's PRs (gh is robin, they're me's): a PR no session made gets its review on GitHub.
  host = await reviewHost((p) => (p.number === 2 ? { ...p, title: LONG } : p), { viewer: 'robin' });
});

after(async () => {
  if (host) await host.stop();
});

const finding = async (o: Record<string, unknown>) => (await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/findings`, { body: { ownerPr: 2, severity: 'should', ...o } })).json() as { id: number };
const findings = async () => (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}/findings`)).json() as { id: number; title: string; body: string; state: string }[];

test("a stack's next layer: a long title has the width, its button under it; a short one has it beside", { skip, timeout: 120_000 }, async () => {
  for (const [name, options] of [['phone', devices['iPhone 15 Pro']], ['iPad', { ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } }]] as const) {
    const { ctx, page, errors } = await host.open(options, `review/${host.stackId}`);
    const next = page.locator('section.up-next');
    await next.getByRole('button', { name: /^Review / }).waitFor({ timeout: 20_000 });
    // What's next is a pull request by its title, whatever this stack's own is; only the room is asked about here.
    const at = (title: string) => next.evaluate((el, title) => {
      el.className = 'up-next todo';
      el.querySelector('h2')!.textContent = title;
      const [words, button, page] = [el.querySelector('.grow')!, el.querySelector('.btn')!, el].map((e) => e.getBoundingClientRect());
      return { under: button.top >= words.bottom, beside: button.top < words.bottom && button.left >= words.right, share: words.width / page.width, buttons: new Set([...el.querySelectorAll('.btn')].map((b) => Math.round(b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2))).size };
    }, title);
    const short = await at('Add b');
    assert.ok(short.beside && short.buttons === 1, `${name}, short: ${JSON.stringify(short)}`);
    const long = await at('Cache the users query for thirty seconds, drop it when a team changes, and measure what that saves for tenants with many members');
    assert.ok(long.under && long.share > 0.8 && long.buttons === 1, `${name}, long: ${JSON.stringify(long)}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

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
  // The button that waits for GitHub's word on whose it is: the header is whole with it.
  await page.locator('header.layer-head .btn.second').waitFor({ timeout: 20_000 });
  const box = (await title.boundingBox())!;
  assert.ok(box.width > 500, `the title has room (${Math.round(box.width)}px)`);
  // Nothing in the header sits on it.
  for (const b of await page.locator('header.layer-head button, header.layer-head a').all()) {
    const r = await b.boundingBox();
    if (!r) continue;
    const overlaps = r.x < box.x + box.width && box.x < r.x + r.width && r.y < box.y + box.height && box.y < r.y + r.height;
    assert.ok(!overlaps, `${(await b.getAttribute('aria-label')) || (await b.innerText())} (${JSON.stringify(r)}) overlaps the title (${JSON.stringify(box)})`);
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
  // The page opens on the code; what it says about the findings opens them.
  await page.getByRole('button', { name: /open finding/ }).click();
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
  // A save the host can't take leaves the words in their box and says why, there.
  const route = `**/api/review/stacks/${host.stackId}/findings/${open.id}`;
  await page.route(route, (r) => r.fulfill({ status: 500, json: { error: 'The disk is full' } }));
  await list.getByRole('button', { name: 'Save', exact: true }).click();
  await list.getByRole('alert').filter({ hasText: "Couldn't save it: The disk is full" }).waitFor({ timeout: 5000 });
  assert.equal(await words.inputValue(), 'Rename it to planAffected\nIt says what it returns.');
  await page.unroute(route);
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

// What a layer's context answers without GitHub: GitHub's half stands in through the page's
// own route, the way the checks test above does.
const CONTEXT = {
  pr: 2,
  url: 'https://github.com/me/proj/pull/2',
  github: {
    title: LONG,
    url: 'https://github.com/me/proj/pull/2',
    body: 'Adds `suite.changed()`, built on #1.\n\n## Plan\nThis is F2 of the relationships work.',
    draft: false,
    state: 'OPEN',
    author: { login: 'pat', avatar: null, bot: false },
    createdAt: '2026-10-03T09:48:06Z',
    updatedAt: '2026-11-28T09:00:00Z',
    labels: [{ name: 'feature', color: '2EA44F' }],
    refs: [
      { number: 12, title: 'Dependents never revalidate', state: 'OPEN', url: 'https://github.com/me/proj/issues/12', kind: 'issue', closes: true },
      { number: 1, title: 'Add b', state: 'OPEN', url: 'https://github.com/me/proj/pull/1', kind: 'pr', closes: false },
    ],
    decision: null,
    reviews: [{ who: 'sam', state: 'CHANGES_REQUESTED', at: '2026-11-02T12:00:00Z' }],
    commits: 2,
    comments: 2,
    threads: { total: 1, open: 1 },
    discussions: [{ id: 'T1', resolved: false, outdated: false, path: 'c.ts', line: 1, startLine: null, comments: [{ author: 'sam', body: 'Should this return 2?', url: 'https://gh/t1', at: '2026-11-02T12:00:00Z' }] }],
    earlier: 0,
  },
  events: [
    { source: 'github', at: '2026-10-03T12:00:00Z', kind: 'comment', who: 'vercel', bot: true, text: 'commented', body: 'Deployment ready for proj', url: 'https://gh/c1', state: null, ref: null },
    { source: 'github', at: '2026-10-04T12:00:00Z', kind: 'comment', who: 'pat', bot: false, text: 'commented', body: 'Rebased on the new baseline.', url: 'https://gh/c2', state: null, ref: null },
    { source: 'github', at: '2026-11-02T12:00:00Z', kind: 'review', who: 'sam', bot: false, text: 'requested changes', body: 'One question inline.', url: 'https://gh/r1', state: 'CHANGES_REQUESTED', ref: null },
    { source: 'review', at: '2026-11-03T12:00:00Z', kind: 'revision', who: null, bot: false, text: 'Review read it at abc1234: 1 file, +1 −0', body: '', url: null, state: 'abc1234', ref: null },
  ],
};

test('desktop: a layer says who opened it, when and why, where it sits, what was said and what happened, without GitHub', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/2`);
  await page.route('**/layers/2/context', (route) => route.fulfill({ json: CONTEXT }));
  await page.reload();
  const about = page.getByRole('region', { name: 'About this pull request' });
  // Who and when, beside its number and branches under the title.
  const under = page.locator('header.layer-head .layer-sub');
  await under.getByText('opened it').waitFor({ timeout: 20_000 });
  const meta = await under.innerText();
  assert.match(meta, /pat/);
  assert.match(meta, /Oct 3, 2026/);
  assert.match(meta, /feat → base/);
  // The code starts within 200px of the top.
  const code = (await page.locator('.review-diff .diff-block').first().boundingBox())!;
  const top = (await page.locator('header.layer-head').boundingBox())!.y;
  assert.ok(code.y - top <= 200, `the code starts at ${Math.round(code.y - top)}px`);
  // Why: its first line, which opens the rest: the issue it closes, and the layer it names opens here, not on GitHub.
  await about.getByRole('button', { name: 'Adds suite.changed(), built on #1.' }).click();
  assert.match(await about.locator('.ctx-refs').innerText(), /Closes[\s\S]*#12[\s\S]*Dependents never revalidate/);
  assert.equal(await about.locator('.gh-label').innerText(), 'feature');
  await about.getByText('This is F2 of the relationships work.').waitFor();
  // Where: the rail beside it, from the top layer down to the trunk, with this one marked; said nowhere else.
  const rail = page.getByRole('navigation', { name: 'Layers', exact: true });
  const names = await rail.locator('li button').evaluateAll((l) => l.map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-current')]));
  assert.equal(names.length, 3);
  assert.match(names[0][0]!, /Document c/);
  assert.equal(names[1][1], 'page');
  assert.match(names[2][0]!, /Add b/);
  assert.equal(await rail.locator('.rail-trunk').innerText(), 'main');
  if (shots) await page.screenshot({ path: join(shots, 'desktop-layer-context.png') });

  // What was said: the open thread first, people before bots, a bot folded to a line.
  await page.getByRole('tablist', { name: 'Layer' }).getByRole('tab', { name: /^Conversation/ }).click();
  const talk = page.locator('.talk');
  await talk.getByText('Should this return 2?').waitFor();
  assert.match(await talk.locator('.talk-reviews').innerText(), /sam requested changes/);
  const said = await talk.locator('.talk-list').last().locator('.talk-item').allInnerTexts();
  assert.deepEqual(said.map((t) => t.split('\n')[0].trim().split(/\s+/)[0]), ['pat', 'sam', 'vercel']);
  assert.equal(await talk.locator('.bot-line').count(), 1);
  if (shots) await page.screenshot({ path: join(shots, 'desktop-layer-conversation.png') });

  // What happened: GitHub's timeline and Review's own, newest day first.
  await page.getByRole('tab', { name: /History/ }).click();
  const days = await page.locator('.history-day .card-label').allTextContents();
  assert.deepEqual(days, ['Nov 3, 2026', 'Nov 2, 2026', 'Oct 4, 2026', 'Oct 3, 2026']);
  assert.match(await page.locator('.history').innerText(), /Review read it at abc1234[\s\S]*Review/);

  // A layer it names, opened from the card.
  await page.getByRole('tab', { name: /Changes/ }).click();
  await about.locator('.ref-chip.in-stack').click();
  await until(async () => /\/1$/.test(page.url()), 20_000, 'on #1');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('iPad: a long name in the line under a layer’s title ends in dots, and what follows it is in sight', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 820, height: 1180 } }, `review/${host.stackId}/2`);
  const login = 'bartholomew-fitzgerald-of-northwind-industries-holdings';
  await page.route('**/layers/2/context', (route) => route.fulfill({ json: { ...CONTEXT, github: { ...CONTEXT.github, author: { ...CONTEXT.github.author, login } } } }));
  await page.reload();
  const under = page.locator('header.layer-head .layer-sub');
  await under.getByText('opened it').waitFor({ timeout: 20_000 });
  const line = await under.evaluate((el) => {
    const edge = el.getBoundingClientRect().right;
    const who = el.querySelector<HTMLElement>('.opened-by')!;
    return { over: [...el.children].map((c) => Math.round(c.getBoundingClientRect().right - edge)), cut: who.scrollWidth > who.clientWidth, dots: getComputedStyle(who).textOverflow };
  });
  assert.ok(line.over.every((n) => n <= 0), `nothing past the line's end: ${JSON.stringify(line)}`);
  assert.ok(!line.cut || line.dots === 'ellipsis', JSON.stringify(line));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: one thing in a layer's history is one event, at the time as the rest of ah writes it; the reviewer's first questions wait till they're known to belong, clear of their title", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: 'UTC' }, `review/${host.stackId}/1`);
  await page.route('**/layers/1/context', (route) => route.fulfill({ json: { ...CONTEXT, pr: 1, events: [{ ...CONTEXT.events[0], at: '2026-11-03T15:04:00Z' }] } }));
  await page.reload();
  await page.getByRole('tab', { name: /History/ }).click();
  const history = page.locator('.history');
  await history.locator('.history-day').waitFor({ timeout: 20_000 });
  assert.match(await history.locator('.history-bar').innerText(), /^1 event(,|$)/);
  assert.equal((await history.locator('.history-when').innerText()).replace(/\s/g, ' '), '3:04 PM');
  // They wait for what decides them, a model and what was said before, instead of standing there to be swapped.
  let known!: () => void;
  const held = new Promise<void>((r) => (known = r));
  await page.route('**/api/subscriptions', async (route) => {
    await held;
    await route.fulfill({ json: [{ id: 'm1', name: 'Model', baseUrl: 'http://x', model: 'm', hasKey: true, keyHint: '…', isDefault: true, envName: null }] });
  });
  await page.getByRole('button', { name: 'Reviewer', exact: true }).click();
  await page.getByRole('complementary', { name: 'Reviewer' }).getByRole('textbox').waitFor();
  const title = page.locator('.sidechat-empty .title');
  assert.equal(await title.count(), 0, 'nothing to be swapped while it isn’t known');
  known();
  await title.waitFor();
  const gap = await page.locator('.sidechat-empty').evaluate((e) => e.querySelector('.sugg')!.getBoundingClientRect().top - e.querySelector('.title')!.getBoundingClientRect().bottom);
  assert.ok(gap >= 8, `${gap} px between the title and the first question`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a stack opens on what it is for, who started it, how big it is and where each layer stands', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}`);
  await page.route('**/layers/1/context', (route) => route.fulfill({ json: { ...CONTEXT, pr: 1, github: { ...CONTEXT.github, author: { login: 'robin', avatar: null, bot: false } } } }));
  await page.reload();
  const about = page.getByRole('region', { name: 'About this stack' });
  await about.getByText('started it').waitFor({ timeout: 20_000 });
  assert.match(await about.locator('.ctx-meta').innerText(), /robin started it Oct 3, 2026[\s\S]*\d+ files \+\d+ −\d+[\s\S]*\d of 3 reviewed/);
  // Merging the stack stands with what's next, not across the page from it.
  const [first, merge] = await page.locator('section.up-next .btn').evaluateAll((all) => all.map((b) => ({ words: (b as HTMLElement).innerText, ...b.getBoundingClientRect().toJSON() })));
  assert.equal(merge.words, 'Merge the stack…');
  assert.ok(merge.left - first.right <= 24 && Math.abs(merge.y + merge.height / 2 - (first.y + first.height / 2)) < 2, JSON.stringify({ first, merge }));
  assert.equal(await page.getByRole('button', { name: 'Merge the stack…' }).count(), 1);
  const layers = page.getByRole('navigation', { name: 'Layers', exact: true }).getByRole('listitem');
  assert.equal(await layers.count(), 3);
  if (shots) await page.screenshot({ path: join(shots, 'desktop-stack-about.png') });
  // Its next step takes only a press meant for it (web/still.ts): not one where something pushed it to.
  await page.waitForTimeout(700);
  const p = await page.locator('section.up-next').evaluate((box) => {
    const button = box.querySelector<HTMLElement>('.btn')!;
    const t = window as unknown as { hits: number };
    t.hits = 0;
    button.addEventListener('click', (e) => (t.hits++, e.stopPropagation()));
    const over = document.createElement('div');
    over.style.height = '70px';
    box.before(over);
    const r = button.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  const hits = () => page.evaluate(() => (window as unknown as { hits: number }).hits);
  await page.mouse.click(p.x, p.y);
  assert.equal(await hits(), 0, 'it only just came there');
  assert.match(await page.locator('section.up-next').evaluate((el) => getComputedStyle(el, '::after').content), /Not sent: the page had just changed there\./, 'and says so');
  await page.waitForTimeout(700);
  await page.mouse.click(p.x, p.y);
  assert.equal(await hits(), 1, 'it has stood there');
  // The top layer is at the top.
  await layers.nth(0).getByRole('button').click();
  await until(async () => /\/3$/.test(page.url()), 20_000, 'on #3');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [on, device] of [['phone', devices['iPhone 15 Pro']], ['iPad', { ...devices['iPad Air'], viewport: { width: 820, height: 1180 } }], ['desktop', { viewport: { width: 1440, height: 900 } }]] as const) {
  test(`${on}: a stack's page stands still while who started it and what it's for are read, and has both at once when you come back`, { skip, timeout: 90_000 }, async () => {
    const { ctx, page, errors } = await host.open(device, 'inbox');
    page.setDefaultTimeout(15_000);
    const answer: { who: () => void; plan: () => void } = { who: () => {}, plan: () => {} };
    let asked = 0;
    // A narrow page cuts a long name; beside the numbers there's room for a usual one.
    const login = on === 'desktop' ? 'robin' : 'robin-of-the-northern-harbour-lights';
    const holds = [new Promise<void>((r) => (answer.who = r)), new Promise<void>((r) => (answer.plan = r))];
    // The second time, neither is answered.
    await page.route('**/layers/1/context', async (route) => {
      await holds[0];
      await route.fulfill({ json: { ...CONTEXT, pr: 1, github: { ...CONTEXT.github, author: { login, avatar: null, bot: false } } } });
    });
    await page.route(`**/stacks/${host.stackId}/plan`, async (route) => {
      if (asked++) return;
      await holds[1];
      await route.fulfill({ json: { path: null, text: 'Keeps the list for 30 s.\n\nAnd drops it when a team changes.' } });
    });
    const go = (hash: string) => page.evaluate((to) => void (location.hash = to), hash);
    await go(`#review/${host.stackId}`);
    const about = page.getByRole('region', { name: 'About this stack' });
    const next = page.locator('section.up-next');
    const details = page.locator('details.stack-details');
    const top = async (l: Locator) => Math.round(await l.evaluate((el) => el.getBoundingClientRect().top));
    await next.waitFor();
    await page.waitForTimeout(600);
    const was = await top(next);
    answer.who();
    await about.getByText(login).waitFor();
    assert.equal(await top(next), was, 'what to do next stays put as the name comes');
    const mid = (l: Locator) => l.evaluate((el) => (el.getBoundingClientRect().top + el.getBoundingClientRect().bottom) / 2);
    assert.ok(Math.abs((await mid(about.locator('.avatar'))) - (await mid(about.locator('.started')))) < 3, 'the initial and the name are on one line');
    // What stands under the description comes with it, not before to be pushed down.
    assert.equal(await details.count(), 0);
    answer.plan();
    await details.waitFor();
    assert.ok((await top(details)) > (await about.getByText('And drops it').boundingBox())!.y);
    assert.equal(await top(next), was);

    await go(`#review/${host.stackId}/2`);
    await about.waitFor({ state: 'detached' });
    await page.goBack();
    await about.waitFor();
    assert.match((await about.textContent())!, /started it[\s\S]*Keeps the list for 30 s/, 'both there with the page');
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test("phone: the dot between two of a stack's facts goes with the line's break, never left at its end or its start", { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}`);
  await page.route('**/layers/1/context', (route) => route.fulfill({ json: { ...CONTEXT, pr: 1, github: { ...CONTEXT.github, author: { login: 'robin', avatar: null, bot: false } } } }));
  await page.reload();
  const facts = page.getByRole('region', { name: 'About this stack' }).locator('.ctx-meta');
  await facts.getByText('started it').waitFor({ timeout: 20_000 });
  const lines = await facts.evaluate((p) => {
    const edge = p.getBoundingClientRect().left;
    const all = [...p.children].filter((el) => !el.matches('.avatar, .btn')).map((el) => ({ says: el.textContent!.trim(), top: Math.round(el.getBoundingClientRect().top), left: Math.round(el.getBoundingClientRect().left - edge), dot: getComputedStyle(el, '::before').content.includes('·') }));
    return { all, cut: /^inset\((\S+ ){3}0px\)$/.test(getComputedStyle(p).clipPath) };
  });
  assert.equal(lines.all.some((x) => x.says === '·'), false, 'a dot is never a thing of its own that a line can end on');
  const wrapped = lines.all.filter((x, i) => i > 0 && x.top > lines.all[i - 1].top + 8);
  assert.ok(wrapped.length > 0, `they take more than a line here: ${JSON.stringify(lines.all)}`);
  for (const x of wrapped) assert.equal(x.left, 0, `${x.says} starts its line at the edge`);
  assert.ok(lines.cut, "a dot before a line's first is past the edge, and cut there");
  assert.equal(lines.all.filter((x) => x.dot).length, 2, 'both have their dot');
  if (shots) await page.screenshot({ path: join(shots, 'phone-stack-about.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a PR no session here made gets its review on GitHub: changes requested, and the layer waits on its author', { skip, timeout: 120_000 }, async () => {
  // Nobody here made it or fixes it: the review goes to its author.
  await http(host.ah, 'PATCH', `/api/review/stacks/${host.stackId}`, { body: { ownerUid: null, originUid: null } });
  const f = await finding({ ownerPr: 3, title: 'Name the trunk in the guide', body: 'It says main twice.' });
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/3`);
  await page.getByRole('button', { name: /Request changes \(\d+\)/ }).click();
  const dialog = page.locator('dialog.gh-review');
  await dialog.getByRole('heading', { name: /Review .* on GitHub/ }).waitFor();
  assert.equal(await dialog.getByRole('radio', { name: /Request changes/ }).isChecked(), true, 'open findings start it on Request changes');
  assert.equal(await dialog.getByRole('checkbox').first().isChecked(), true);
  await dialog.getByRole('textbox', { name: 'What to say on GitHub' }).fill('One fix before it lands.');
  if (shots) await page.screenshot({ path: join(shots, 'desktop-review-on-github.png') });
  await dialog.locator('button[type="submit"]').click();
  await until(async () => host.reviews().some((r: { event?: string; body?: string }) => r.event === 'REQUEST_CHANGES' && /One fix before it lands/.test(r.body ?? '')), 20_000, 'posted to GitHub');
  // The layer waits on its author now, and says so.
  await page.getByText(/Changes requested on GitHub.*back here when its author pushes/).waitFor({ timeout: 20_000 });
  assert.equal((await findings()).find((x) => x.id === f.id)?.state, 'sent');
  if (shots) await page.screenshot({ path: join(shots, 'desktop-waiting-on-author.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: moving to another layer never shows the last one's diff under it", { skip, timeout: 120_000 }, async () => {
  await until(async () => (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}`)).json().layers.filter((l: { pr: number; current?: unknown }) => [1, 2].includes(l.pr) && l.current).length === 2, 20_000, '#1 and #2 fetched');
  const patch = (file: string) => `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+export const x = 1;\n`;
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/1`);
  await page.route('**/layers/1/diff?*', (route) => route.fulfill({ json: { kind: 'patch', text: patch('only-in-one.ts'), truncated: false, from: 'a', to: 'b' } }));
  // #2's diff is slow to come.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/layers/2/diff?*', async (route) => {
    await held;
    await route.fulfill({ json: { kind: 'patch', text: patch('only-in-two.ts'), truncated: false, from: 'c', to: 'd' } });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  const files = page.locator('.layer-diff .diff-file');
  await files.filter({ hasText: 'only-in-one.ts' }).waitFor({ timeout: 20_000 });
  await page.evaluate((id) => (location.hash = `#review/${id}/2`), host.stackId);
  await page.locator('.layer-diff.is-loading, .layer-diff .panel-msg', { hasText: /Loading diff/ }).first().waitFor({ timeout: 10_000 });
  // While #2's comes, nothing of #1's is there to read, or to file a finding on as #2's.
  for (let i = 0; i < 5; i++) {
    assert.equal(await files.filter({ hasText: 'only-in-one.ts' }).count(), 0, "#1's diff under #2");
    await page.waitForTimeout(200);
  }
  release();
  await files.filter({ hasText: 'only-in-two.ts' }).waitFor({ timeout: 10_000 });
  assert.equal(await files.filter({ hasText: 'only-in-one.ts' }).count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: j / k and ⌘⌥↑ / ⌘⌥↓ (Ctrl+Alt) walk the layers the way the rail shows them, but not while typing', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/1`);
  const at = (pr: number) => page.waitForFunction((n) => location.hash.endsWith(`/${n}`), pr, { timeout: 10_000 });
  await page.locator('.layer-main, .layer-diff').first().waitFor({ timeout: 20_000 });
  await page.keyboard.press('Control+Alt+ArrowUp');
  await at(2);
  await page.keyboard.press('j');
  await at(3);
  await page.keyboard.press('Control+Alt+ArrowDown');
  await at(2);
  await page.keyboard.press('k');
  await at(1);
  // In a text box the keys are the box's.
  await page.evaluate(() => {
    const t = document.createElement('textarea');
    t.id = 'typing';
    document.body.append(t);
    t.focus();
  });
  await page.keyboard.press('Control+Alt+ArrowUp');
  await page.waitForTimeout(400);
  assert.ok(page.url().endsWith('/1'), `typing in a box keeps the layer`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const where of ['phone', 'desktop'] as const)
  test(`${where}: a link in a pull request's words that leads nowhere from here is plain words; the rest go where GitHub's do`, { skip, timeout: 120_000 }, async () => {
    const body = [
      'Read [the guide](docs/guide.md), [the one beside it](./b.md), [the one above](../c.md) and [Node](nodejs.org), as [checked below](#checked).',
      'Built on [the first part](/me/proj/pull/1), [a mirror](//example.com/x) and [the plan](https://example.com/plan). Ask sam@example.com.[^1]',
      '![a drawing](docs/flow.png)',
      '[^1]: Or anyone.',
    ].join('\n\n');
    const { ctx, page, errors } = await host.open(where === 'phone' ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 860 } }, `review/${host.stackId}/2`);
    await page.route('**/layers/2/context', (route) => route.fulfill({ json: { ...CONTEXT, github: { ...CONTEXT.github, body }, events: [{ ...CONTEXT.events[1], body: 'See [the notes](docs/notes.md) and [the log](https://example.com/log).' }] } }));
    await page.reload();
    if (where === 'phone') await page.getByRole('tab', { name: 'Overview' }).click();
    else await page.getByTitle('Read the description').click();
    const words = page.locator('.gh-md').filter({ hasText: 'the guide' }).first();
    await words.waitFor({ timeout: 20_000 });
    assert.deepEqual(await words.locator('a').evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute('href')])), [
      ['the first part', 'https://github.com/me/proj/pull/1'],
      ['a mirror', '//example.com/x'],
      ['the plan', 'https://example.com/plan'],
      ['sam@example.com', 'mailto:sam@example.com'],
    ]);
    const said = await words.innerText();
    for (const w of ['Read the guide, the one beside it, the one above and Node, as checked below.', 'a drawing', 'Or anyone.']) assert.ok(said.includes(w), `${w} in: ${said}`);
    assert.ok(!said.includes('↩'), said);
    if (shots) await page.screenshot({ path: join(shots, `dead-links-${where}.png`) });
    await page.getByRole('tab', { name: /^Conversation/ }).click();
    const comment = page.locator('.gh-md').filter({ hasText: 'the notes' }).first();
    await comment.waitFor({ timeout: 10_000 });
    assert.deepEqual(await comment.locator('a').allTextContents(), ['the log']);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test("phone: a dead link is plain words in the briefing, in what the reviewer says and in the plan too, and a live one has its mark", { skip, timeout: 120_000 }, async () => {
  const says = (what: string) => `${what}: see [the guide](docs/guide.md), [the file](/home/me/plan.md) and [below](#checked), then [the site](https://example.com/${what}) or [Sam](mailto:sam@example.com).[^1]\n\n[^1]: A note.`;
  const { ctx, page, errors } = await host.open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, `review/${host.stackId}/2`);
  await page.route(`**/api/review/stacks/${host.stackId}`, async (route) => {
    const res = await route.fetch();
    const stack = await res.json();
    stack.layers.find((l: { pr: number }) => l.pr === 2).current.summary = says('briefing');
    stack.planPath = '/home/me/plan.md';
    await route.fulfill({ response: res, json: stack });
  });
  await page.route('**/stacks/*/chat', (route) => route.fulfill({ json: { messages: [{ id: 1, role: 'user', text: 'Where?', at: 1, pr: 2, context: [] }, { id: 2, role: 'assistant', text: says('reviewer'), at: 2, pr: 2, context: [] }], findings: [], subscriptionId: null } }));
  await page.route('**/stacks/*/plan', (route) => route.fulfill({ json: { path: '/home/me/plan.md', text: says('plan') } }));
  await page.reload();
  const reads = async (within: string, what: string) => {
    const words = page.locator(`${within} .md`).filter({ hasText: `${what}: see` }).first();
    await words.waitFor({ timeout: 20_000 });
    assert.deepEqual(await words.locator('a').evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute('href'), a.querySelector('svg.link-mark')?.getAttribute('data-mark')])), [
      ['the site', `https://example.com/${what}`, 'globe'],
      ['Sam', 'mailto:sam@example.com', 'mail'],
    ], what);
    const said = await words.innerText();
    assert.ok(said.includes('see the guide, the file and below, then') && !said.includes('↩'), said);
    if (shots) await page.screenshot({ path: join(shots, `dead-links-${what}.png`) });
  };
  await page.getByRole('tab', { name: 'Overview' }).click();
  await reads('.briefing', 'briefing');
  await page.locator('.bar-reviewer').click();
  await reads('.sidechat-bubble', 'reviewer');
  await page.goto(`http://localhost:${host.ah.port}/#review/${host.stackId}`);
  await page.reload();
  // The stack's page quotes the plan's file: its paths are the host's, not GitHub's.
  const quoted = page.locator('.stack-purpose .gh-md');
  await quoted.waitFor({ timeout: 20_000 });
  assert.deepEqual(await quoted.locator('a').allTextContents(), ['the site', 'Sam']);
  await page.getByText('Stack details').click();
  await page.getByRole('button', { name: 'Read', exact: true }).click({ timeout: 10_000 });
  await reads('.plan-text', 'plan');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Every built-in palette whose accent is too faint for words on one of these (test/reading-tones.test.ts has every theme's numbers).
const palettes = (JSON.parse(readFileSync(new URL('../../../../packages/design/palettes.json', import.meta.url), 'utf8')).palettes as { id: string }[])
  .filter((p) => ['catppuccin-latte', 'dracula', 'gruvbox-light', 'one-dark', 'solarized-dark', 'solarized-light'].includes(p.id));
const hex = (c: number[]) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');

test("desktop: a link you're on in a pull request's words, and a picture there, stay while the page changes", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 860 } }, `review/${host.stackId}/2`);
  const body = 'Built on [the plan](https://example.com/).\n\n![the chart](https://github.com/user-attachments/assets/1)';
  await page.route('**/layers/2/context', (route) => route.fulfill({ json: { ...CONTEXT, github: { ...CONTEXT.github, body } } }));
  await page.route('**/image?src=*', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"/>' }));
  await page.reload();
  await page.getByTitle('Read the description').click();
  const [link, chart] = [await page.getByRole('link', { name: 'the plan', exact: true }).elementHandle(), await page.locator('.ctx-desc img').elementHandle()];
  await link!.focus();
  const count = page.getByRole('button', { name: /open finding/ });
  const before = (await count.count()) ? await count.first().innerText() : '';
  const added = await finding({ title: 'One that comes while you read', body: '' });
  await until(async () => (await count.count()) > 0 && (await count.first().innerText()) !== before, 20_000, 'the page shows the new finding');
  assert.equal(await link!.evaluate((el) => el === document.activeElement), true, 'you are still on the link');
  assert.equal(await chart!.evaluate((el) => el.isConnected), true, 'the picture is the same one');
  await http(host.ah, 'DELETE', `/api/review/stacks/${host.stackId}/findings/${added.id}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const where of ['phone', 'desktop'] as const)
  test(`${where}: a link reads in a pull request's words, in a fold of them and in what's said on it, in every palette`, { skip, timeout: 120_000 }, async () => {
    const link = (words: string) => `[${words}](https://example.com/)`;
    const fold = (words: string) => `\n\n<details open><summary>More</summary>\n\nSee ${link(words)}.\n\n</details>`;
    const [bot, person] = CONTEXT.events;
    const said = {
      ...CONTEXT,
      github: { ...CONTEXT.github, body: `Built on ${link('the plan')}.${fold('the folded plan')}` },
      events: [{ ...person, body: `Read ${link('the comment')}.\n\n| Case | Where |\n|---|---|\n| Sign in | ${link('the table')} |${fold('the folded log')}` }, { ...bot, body: `Deployed to ${link('the preview')}.` }],
    };
    const { ctx, page, errors } = await host.open(where === 'phone' ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 860 } }, `review/${host.stackId}/2`, 'palette');
    await page.route('**/layers/2/context', (route) => route.fulfill({ json: said }));
    for (const palette of palettes) {
      const reads = async (words: string) => {
        const a = page.getByRole('link', { name: words, exact: true });
        await a.waitFor({ timeout: 10_000 });
        await a.scrollIntoViewIfNeeded();
        const box = (await a.boundingBox())!;
        const [ground] = await readPixels(page, [{ x: box.x + 1, y: box.y - 1 }]);
        const ink = await a.evaluate((el) => getComputedStyle(el).color.match(/\d+/g)!.slice(0, 3).map(Number));
        const at = contrast(hex(ink), hex(ground));
        assert.ok(at >= 4.5, `${palette.id}: ${words} is ${hex(ink)} on ${hex(ground)}, ${at.toFixed(2)}:1`);
      };
      await page.evaluate((p) => localStorage.setItem('ah.palette', JSON.stringify(p)), palette);
      await page.reload();
      if (where === 'phone') await page.getByRole('tab', { name: 'Overview' }).click();
      else await page.getByTitle('Read the description').click();
      for (const words of ['the plan', 'the folded plan']) await reads(words);
      if (shots) await page.screenshot({ path: join(shots, `links-${where}-${palette.id}-description.png`) });
      await page.getByRole('tab', { name: /^Conversation/ }).click();
      await page.locator('.bot-line').click();
      for (const words of ['the comment', 'the table', 'the folded log', 'the preview']) await reads(words);
      if (shots) await page.screenshot({ path: join(shots, `links-${where}-${palette.id}-conversation.png`) });
      if (where === 'phone') {
        // The reviewer's sheet over it, on the surface.
        await page.locator('.bar-reviewer').click();
        await reads('Add one under Settings → Subscriptions');
      }
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });
