// Reading a layer in Review: where it opens, what a failed read says, how you find your way
// through its files. Real page → disposable host → a stand-in GitHub (test/ui/reviewHost.ts).
// No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { devices, type Locator } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, markReviewed, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_REVIEW_READING_SHOTS');
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost();
});

after(async () => {
  if (host) await host.stop();
});

const stack = async () => (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}`)).json() as { layers: { pr: number; status: string; current: unknown }[] };
/** Which of a tab list's tabs is on, once it settles. */
const on = async (list: import('playwright-core').Locator, name: string | RegExp, why: string) => until(async () => (await list.getByRole('tab', { name, selected: true }).count()) === 1, 10_000, why);
const fetched = (...prs: number[]) => until(async () => (await stack()).layers.filter((l) => prs.includes(l.pr) && l.current).length === prs.length, 20_000, `${prs.map((p) => `#${p}`).join(', ')} fetched`);

/** #2 reviewed at its head, then its agent pushed a fix: c.ts's line 1 changed since your review. */
async function cameBack() {
  await fetched(2, 3);
  if ((await stack()).layers.find((l) => l.pr === 2)?.status === 'rereview') return;
  assert.equal(await markReviewed(host.ah, host.stackId, 2), 200);
  await host.push(2, 'c.ts', 'export const c = () => 2;\n');
  await until(async () => (await stack()).layers.find((l) => l.pr === 2)?.status === 'rereview', 20_000, '#2 came back');
}

/** What the diff shows: a button that says it. */
const scope = (page: import('playwright-core').Page, name: string) => page.locator('.scope-btn', { hasText: name });

test('phone: a layer that came back opens on what changed since your review; a first read on its code', { skip, timeout: 120_000 }, async () => {
  await cameBack();

  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/2`, 'dark');
  const tabs = page.getByRole('tablist', { name: 'Layer' });
  await tabs.waitFor({ timeout: 20_000 });
  await on(tabs, 'Changes', 'a re-review starts on the diff');
  // What came back, said once where you read it, right over the lines that changed; who and when is on Overview.
  const back = page.locator('.layer-verdict-bar', { hasText: /\d+ lines? since your review/ });
  await back.waitFor();
  assert.equal(await page.getByText(/since (your )?review/i).count(), 1, 'said once');
  await tabs.getByRole('tab', { name: /^Overview/ }).tap();
  await page.locator('.layer-tab .layer-band', { hasText: /since your review/ }).waitFor();
  await tabs.getByRole('tab', { name: /^Changes/ }).tap();
  await page.locator('.layer-diff .dl.add', { hasText: 'export const c = () => 2;' }).waitFor({ timeout: 20_000 });
  if (shots) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, 'phone-rereview-dark.png') }));

  // The next layer is a first read: the whole of it.
  await page.getByRole('button', { name: /^Next layer/ }).tap();
  await until(async () => /\/3$/.test(page.url()), 20_000, 'on #3');
  await on(tabs, 'Changes', 'a first read starts on the code');
  // What it compares, its files and wrapping are in the bar's ···, so the code is near the top.
  await page.locator('.review-diff .dl').first().waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('.phone-scope').count(), 0, 'the pull request itself goes unsaid');
  await page.locator('.merge-bar').getByRole('button', { name: 'More', exact: true }).tap();
  assert.equal(await page.getByRole('menuitemradio', { name: 'This PR' }).getAttribute('aria-checked'), 'true');
  // Code scrolls sideways in its file until you ask for it wrapped.
  const wrap = page.getByRole('menuitemcheckbox', { name: 'Wrap long lines' });
  assert.equal(await wrap.getAttribute('aria-checked'), 'false');
  await wrap.tap();
  await until(async () => (await page.locator('.layer-diff.no-wrap').count()) === 0, 5000, 'wrapped');
  // And back: the one that came back opens on its diff again.
  await page.getByRole('button', { name: /^Previous layer/ }).tap();
  await until(async () => /\/2$/.test(page.url()), 20_000, 'on #2');
  await on(tabs, 'Changes', 'back on the diff');
  await back.waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

// GitHub or the host failing a read: said as a failure, with Try again, never as "nothing here".
const fail = (route: import('playwright-core').Route) => route.fulfill({ status: 502, json: { error: 'GitHub had trouble answering' } });

test('desktop: a list that could not be read says so and tries again, instead of "Nothing to review yet"', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, 'review');
  await page.route('**/api/review/stacks', fail);
  await page.route('**/api/review/repos', fail);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const failed = page.getByRole('alert').filter({ hasText: "Couldn't read your reviews" });
  await failed.waitFor({ timeout: 20_000 });
  assert.match(await failed.innerText(), /GitHub had trouble answering/);
  assert.equal(await page.getByText('Nothing to review yet.').count(), 0, 'a failure is not an empty list');
  if (shots) await page.screenshot({ path: join(shots, 'desktop-list-failed.png') });
  await page.unroute('**/api/review/stacks');
  await page.unroute('**/api/review/repos');
  await failed.getByRole('button', { name: 'Try again' }).click();
  await page.locator('.stack-row').filter({ hasText: 'proj' }).waitFor({ timeout: 20_000 });
  await failed.waitFor({ state: 'detached', timeout: 20_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: findings, conversation and history that could not be read say so, and Try again reads them', { skip, timeout: 120_000 }, async () => {
  await fetched(3);
  await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/findings`, { body: { ownerPr: 3, severity: 'should', title: 'Name the trunk' } });
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/3`);
  await page.route(`**/stacks/${host.stackId}/findings`, fail);
  await page.route('**/layers/3/context', fail);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const findings = page.getByRole('region', { name: 'Findings' });
  const noFindings = findings.getByRole('alert').filter({ hasText: "Couldn't read the findings" });
  await noFindings.waitFor({ timeout: 20_000 });
  assert.equal(await findings.getByText(/No findings yet/).count(), 0, 'a failure is not "no findings"');
  // The card, the conversation and the history each say GitHub didn't answer, not "Reading…".
  const about = page.getByRole('region', { name: 'About this pull request' });
  await about.getByRole('alert').filter({ hasText: "Couldn't read it on GitHub" }).waitFor();
  await page.getByRole('tab', { name: /Conversation/ }).click();
  const talk = page.getByRole('alert').filter({ hasText: "Couldn't read the conversation" });
  await talk.waitFor();
  assert.equal(await page.getByText('Reading the conversation on GitHub…').count(), 0);
  if (shots) await page.screenshot({ path: join(shots, 'desktop-context-failed.png') });
  await page.getByRole('tab', { name: /History/ }).click();
  await page.getByRole('alert').filter({ hasText: "Couldn't read its history" }).waitFor();

  await page.unroute('**/layers/3/context');
  await page.unroute(`**/stacks/${host.stackId}/findings`);
  await page.getByRole('alert').filter({ hasText: "Couldn't read its history" }).getByRole('button', { name: 'Try again' }).click();
  await page.locator('.history-day').first().waitFor({ timeout: 20_000 });
  await page.getByRole('tab', { name: /Changes/ }).click();
  await noFindings.getByRole('button', { name: 'Try again' }).click();
  await findings.locator('.finding-title', { hasText: 'Name the trunk' }).waitFor({ timeout: 20_000 });
  assert.equal(await page.getByRole('alert').filter({ hasText: "Couldn't read" }).count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: when GitHub itself fails to answer, the layer says it couldn\'t read GitHub, not that GitHub had nothing to say', { skip, timeout: 120_000 }, async () => {
  await fetched(1);
  host.gh((st) => (st.contextDown = true));
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/1`);
  const about = page.getByRole('region', { name: 'About this pull request' });
  const failed = about.getByRole('alert').filter({ hasText: "Couldn't read it on GitHub" });
  await failed.waitFor({ timeout: 20_000 });
  assert.match(await failed.innerText(), /GitHub had trouble answering|502/);
  assert.equal(await about.getByText('GitHub had nothing to say about it.').count(), 0, 'a failure is not "nothing to say"');
  await page.getByRole('tab', { name: /Conversation/ }).click();
  await page.getByRole('alert').filter({ hasText: "Couldn't read the conversation" }).waitFor();
  if (shots) await page.screenshot({ path: join(shots, 'desktop-github-down.png') });
  // GitHub answers again: Try again reads it.
  host.gh((st) => (st.contextDown = false));
  await page.getByRole('tab', { name: /Changes/ }).click();
  await failed.getByRole('button', { name: 'Try again' }).click();
  // Read, and there's no description: nothing stands over the diff at all.
  await about.waitFor({ state: 'detached', timeout: 20_000 });
  // Nothing on GitHub (no failure) isn't said as one in the conversation either.
  await page.getByRole('tab', { name: /Conversation/ }).click();
  await page.getByText('GitHub has nothing on this pull request.').waitFor({ timeout: 10_000 });
  assert.equal(await page.getByText("Couldn't read the conversation on GitHub.").count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a stack that stops refreshing keeps what it read and says so', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/3`);
  await page.locator('.layer.phone').waitFor({ timeout: 20_000 });
  await page.route(`**/api/review/stacks/${host.stackId}`, fail);
  // The next refresh (every 15 s, or the host's watcher) fails: a toast says so with Try again (as the
  // page's other failures do), and what was read stays, marked old where it is.
  const told = page.locator('.toast', { hasText: "Couldn't refresh the stack" });
  await told.waitFor({ timeout: 30_000 });
  const stale = page.locator('.read-stale', { hasText: 'Showing what was read before' });
  await stale.waitFor();
  // Said once, through the toast (announce()'s region), not again by an alert of its own on the page.
  assert.equal(await page.locator('[role=alert]:not([data-announce])', { hasText: "Couldn't refresh the stack" }).count(), 0, 'no second alert');
  assert.equal(await page.locator('.layer.phone header.layer-head h2').innerText(), 'Document c', 'the layer is still there');
  if (shots) await page.screenshot({ path: join(shots, 'phone-stack-stale.png') });
  await page.unroute(`**/api/review/stacks/${host.stackId}`);
  await told.getByRole('button', { name: 'Try again' }).tap();
  await stale.waitFor({ state: 'detached', timeout: 20_000 });
  await told.waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a reviewer question that failed is asked again with its own layer and evidence, after moving on', { skip, timeout: 120_000 }, async () => {
  await fetched(2, 3);
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/2`);
  // A model to ask (the reviewer needs one), and an answer that fails the first time.
  await page.route('**/api/subscriptions', (route) => route.fulfill({ json: [{ id: 'm1', name: 'Model', baseUrl: 'http://x', model: 'm', hasKey: true, keyHint: '…', isDefault: true, envName: null }] }));
  const asked: { pr: number | null; text: string; context: unknown[] }[] = [];
  let failing = true;
  await page.route(`**/stacks/${host.stackId}/chat`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    asked.push(body);
    if (failing) return route.fulfill({ status: 502, json: { error: 'The model had trouble answering' } });
    const msg = (id: number, role: string, text: string) => ({ id, role, text, at: 1, pr: body.pr, context: [] });
    return route.fulfill({ json: { asked: msg(1, 'user', body.text), message: msg(2, 'assistant', 'It returns 2 now.'), followups: [], findings: [] } });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Discuss c.ts with the reviewer' }).click();
  const box = page.getByRole('complementary', { name: 'Reviewer' }).getByRole('textbox');
  await box.fill('Why does it return 1?');
  await box.press('Enter');
  const retry = page.locator('.sidechat-msg .msg-meta.failed').getByRole('button', { name: 'Retry' });
  await retry.waitFor({ timeout: 20_000 });
  assert.deepEqual(asked[0], { text: 'Why does it return 1?', pr: 2, context: [{ kind: 'file', pr: 2, path: 'c.ts' }] });

  // On to #3, nothing attached there: the retry still asks about #2 and its file.
  await page.evaluate((id) => (location.hash = `#review/${id}/3`), host.stackId);
  await page.locator('header.layer-head h2', { hasText: 'Document c' }).waitFor({ timeout: 20_000 });
  failing = false;
  await retry.click();
  await page.getByText('It returns 2 now.').waitFor({ timeout: 20_000 });
  assert.equal(asked.length, 2);
  assert.deepEqual(asked[1], asked[0], 'the same question, about the same layer and evidence');
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** A layer with its reviewer asked something while the conversation is still being read; the read and the answer come when let go. */
async function askedEarly(answer: 'ok' | 'fails', list: { messages: unknown[]; findings: unknown[] }) {
  await fetched(2);
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, 'review');
  await page.route('**/api/subscriptions', (route) => route.fulfill({ json: [{ id: 'm1', name: 'Model', baseUrl: 'http://x', model: 'm', hasKey: true, keyHint: '…', isDefault: true, envName: null }] }));
  const gate = () => {
    let open = () => {};
    return { shut: new Promise<void>((r) => (open = r)), open: () => open() };
  };
  const [read, reply] = [gate(), gate()];
  let answered = false;
  await page.route(`**/stacks/${host.stackId}/chat`, async (route) => {
    const method = route.request().method();
    if (method === 'DELETE') return route.fulfill({ json: { ok: true } });
    if (method === 'GET') {
      // Read before it was asked: a list read after the answer has both, as the host's has.
      const late = answered && !list.messages.includes(QUESTION);
      await read.shut;
      return route.fulfill({ json: { messages: late ? [...list.messages, QUESTION, ANSWER] : list.messages, findings: late ? [...list.findings, CARD] : list.findings, subscriptionId: null } });
    }
    await reply.shut;
    answered = answer === 'ok';
    return answer === 'fails' ? route.fulfill({ status: 502, json: { error: 'The model had trouble answering' } }) : route.fulfill({ json: { asked: QUESTION, message: ANSWER, followups: [], findings: [CARD] } });
  });
  await page.goto(`http://localhost:${host.ah.port}/#review/${host.stackId}/2`);
  await page.getByRole('button', { name: 'Discuss c.ts with the reviewer' }).click({ timeout: 20_000 });
  const panel = page.getByRole('complementary', { name: 'Reviewer' });
  await panel.getByRole('textbox').fill(QUESTION.text);
  await panel.getByRole('textbox').press('Enter');
  await panel.getByText(QUESTION.text).waitFor({ timeout: 20_000 });
  const counts = async () => ({ question: await panel.getByText(QUESTION.text).count(), answer: await panel.getByText(ANSWER.text).count(), card: await panel.getByText(CARD.title).count() });
  return { ctx, page, panel, errors, read, reply, counts };
}
const said = (id: number, role: string, text: string) => ({ id, role, text, at: 1, pr: 2, context: [] });
const [EARLIER, QUESTION, ANSWER] = [said(1, 'user', 'Asked last week'), said(11, 'user', 'Why does it return 1?'), said(12, 'assistant', 'It was a stand-in.')];
const CARD = { id: 5, ownerPr: 2, foundOnPr: 2, title: 'Return the real count', body: '', severity: 'should', state: 'proposed', source: 'reviewer', path: null, lineStart: null, lineEnd: null, ghUrl: null, ghThread: false, note: null, messageId: 12, dispatchId: null, createdAt: 1, stateBy: null, stateAt: 1, stateHead: null };

test('desktop: a question asked before the conversation was read stays, with its Retry, once it is read', { skip, timeout: 120_000 }, async () => {
  const { ctx, panel, errors, read, reply, counts } = await askedEarly('fails', { messages: [EARLIER], findings: [] });
  reply.open();
  const retry = panel.locator('.msg-meta.failed').getByRole('button', { name: 'Retry' });
  await retry.waitFor({ timeout: 20_000 });
  read.open();
  await panel.getByText(EARLIER.text).waitFor({ timeout: 20_000 });
  assert.equal(await retry.count(), 1, 'still there to ask again');
  assert.equal((await counts()).question, 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: an answer that came before the conversation was read stays with its findings; one the list has already is there once', { skip, timeout: 120_000 }, async () => {
  const first = await askedEarly('ok', { messages: [EARLIER], findings: [] });
  first.reply.open();
  await first.panel.getByText(CARD.title).waitFor({ timeout: 20_000 });
  first.read.open();
  await first.panel.getByText(EARLIER.text).waitFor({ timeout: 20_000 });
  assert.deepEqual(await first.counts(), { question: 1, answer: 1, card: 1 });
  assert.deepEqual(first.errors, []);
  await first.ctx.close();

  const after = await askedEarly('ok', { messages: [EARLIER, QUESTION, ANSWER], findings: [CARD] });
  after.read.open();
  await after.panel.getByText(ANSWER.text).waitFor({ timeout: 20_000 });
  after.reply.open();
  await until(async () => (await after.counts()).question === 1, 10_000, 'the question once');
  assert.deepEqual(await after.counts(), { question: 1, answer: 1, card: 1 });
  assert.deepEqual(after.errors, []);
  await after.ctx.close();
});

test('desktop: a conversation read before Clear does not come back after it', { skip, timeout: 120_000 }, async () => {
  const { ctx, page, panel, errors, read, reply, counts } = await askedEarly('ok', { messages: [EARLIER], findings: [] });
  reply.open();
  await panel.getByText(CARD.title).waitFor({ timeout: 20_000 });
  await panel.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'Clear', exact: true }).click();
  await panel.getByText(ANSWER.text).waitFor({ state: 'detached', timeout: 20_000 });
  const landed = page.waitForResponse((r) => r.url().endsWith(`/stacks/${host.stackId}/chat`) && r.request().method() === 'GET', { timeout: 20_000 });
  read.open();
  await landed;
  await page.waitForTimeout(500);
  assert.equal(await panel.getByText(EARLIER.text).count(), 0);
  assert.deepEqual(await counts(), { question: 0, answer: 0, card: 0 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: the Enter on Discuss, held or pressed again, doesn't ask the reviewer what was half written", { skip, timeout: 120_000 }, async () => {
  await fetched(2);
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/2`);
  await page.route('**/api/subscriptions', (route) => route.fulfill({ json: [{ id: 'm1', name: 'Model', baseUrl: 'http://x', model: 'm', hasKey: true, keyHint: '…', isDefault: true, envName: null }] }));
  const asked: string[] = [];
  await page.route(`**/stacks/${host.stackId}/chat`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    asked.push(route.request().postDataJSON().text);
    return route.fulfill({ status: 502, json: { error: 'The model had trouble answering' } });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  const discuss = page.getByRole('button', { name: 'Discuss c.ts with the reviewer' });
  await discuss.click();
  const box = page.getByRole('complementary', { name: 'Reviewer' }).getByRole('textbox');
  await box.fill('Why does it');
  for (const ms of [120, 0]) {
    await discuss.focus();
    await page.waitForTimeout(700);
    if (ms) await page.keyboard.press('Enter'), await page.waitForTimeout(ms), await page.keyboard.press('Enter');
    else {
      await page.keyboard.down('Enter');
      await page.waitForTimeout(330);
      for (let i = 0; i < 20; i++) await page.keyboard.down('Enter'), await page.waitForTimeout(33);
      await page.keyboard.up('Enter');
    }
    await page.waitForTimeout(400);
    assert.deepEqual([asked, await box.inputValue()], [[], 'Why does it'], ms ? `again after ${ms} ms` : 'held');
    assert.ok(await box.evaluate((el) => el === document.activeElement), 'the keyboard is in its box');
  }
  await page.waitForTimeout(700);
  await page.keyboard.press('Enter');
  for (const end = Date.now() + 5000; !asked.length && Date.now() < end; ) await page.waitForTimeout(50);
  assert.deepEqual(asked, ['Why does it'], 'pressed later, it asks');
  assert.deepEqual(errors.filter((e) => !/502/.test(e)), []);
  await ctx.close();
});

test("desktop: the reviewer's box takes a long paste as a chip, sent before the question, as a session's box does", { skip, timeout: 120_000 }, async () => {
  await fetched(2);
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/2`);
  await page.route('**/api/subscriptions', (route) => route.fulfill({ json: [{ id: 'm1', name: 'Model', baseUrl: 'http://x', model: 'm', hasKey: true, keyHint: '…', isDefault: true, envName: null }] }));
  const asked: { text: string }[] = [];
  await page.route(`**/stacks/${host.stackId}/chat`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    asked.push(body);
    const msg = (id: number, role: string, text: string) => ({ id, role, text, at: 1, pr: body.pr, context: [] });
    return route.fulfill({ json: { asked: msg(1, 'user', body.text), message: msg(2, 'assistant', 'That log says the build is fine.'), followups: [], findings: [] } });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Discuss c.ts with the reviewer' }).click();
  const side = page.getByRole('complementary', { name: 'Reviewer' });
  const box = side.getByRole('textbox');
  const log = Array.from({ length: 9 }, (_, i) => `build step ${i + 1} ok`).join('\n');
  await box.evaluate((el, log) => {
    const data = new DataTransfer();
    data.setData('text/plain', log);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, log);
  await side.locator('.snippet.pill[data-kind="paste"]').waitFor();
  assert.equal(await box.inputValue(), '', 'the paste is a chip, not a wall in the box');
  await box.fill('Is this log fine?');
  await box.press('Enter');
  await page.getByText('That log says the build is fine.').waitFor({ timeout: 20_000 });
  assert.equal(asked[0].text, `${log}\n\nIs this log fine?`);
  assert.equal(await side.locator('.snippet').count(), 0, 'the chip went with it');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [name, options] of [['phone', devices['iPhone 15 Pro']], ['desktop', { viewport: { width: 1440, height: 900 } }]] as const)
  test(`${name}: comments that could not be read on GitHub are said as that, with why, and Try again brings them in`, { skip, timeout: 120_000 }, async () => {
    await fetched(3);
    const said = `Is this the whole guide? (${name})`;
    host.gh((st) => {
      st.threadsDown = true;
      st.threads = [{ id: `PRRT_${name}`, isResolved: false, isOutdated: false, path: 'README.md', line: 1, startLine: null, comments: { nodes: [{ author: { login: 'sam' }, body: said, url: '', createdAt: '2026-11-27T10:00:00Z' }] } }];
    });
    const { ctx, page, errors } = await host.open(options, `review/${host.stackId}/3`);
    await page.locator('.review-diff .dl').first().waitFor({ timeout: 20_000 });
    if (name === 'phone') await page.getByRole('tab', { name: /^Overview/ }).tap();
    else await page.getByRole('button', { name: 'Layer', exact: true }).click();
    await page.getByRole(name === 'phone' ? 'button' : 'menuitem', { name: 'Bring in GitHub threads' }).click({ timeout: 10_000 });
    const failed = page.locator('.toast', { hasText: "Couldn't read GitHub's comments" });
    // (A read GitHub had trouble with is tried once more by the host, a moment later.)
    await failed.waitFor({ timeout: 10_000 });
    assert.match(await failed.innerText(), /GitHub had trouble answering \(HTTP 502\)/);
    assert.equal(await page.getByText('No new threads on GitHub').count(), 0, 'a failure is not "none"');
    if (shots) await page.waitForTimeout(400).then(() => page.screenshot({ path: join(shots, `${name}-import-failed.png`) }));
    host.gh((st) => (st.threadsDown = false));
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.locator('.toast', { hasText: '1 thread from GitHub' }).waitFor({ timeout: 20_000 });
    assert.equal(await failed.count(), 0, 'the failure is gone');
    const { body } = await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}/findings`);
    assert.ok(body.includes(said), 'it is among the findings');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

for (const [name, options] of [['phone', devices['iPhone 15 Pro']], ['desktop', { viewport: { width: 1440, height: 900 } }]] as const)
  test(`${name}: checks that could not be read on GitHub are said as that, with why, and Try again reads them`, { skip, timeout: 120_000 }, async () => {
    await fetched(3);
    host.gh((st) => (st.checksDown = true));
    const { ctx, page, errors } = await host.open(options, `review/${host.stackId}/3`);
    await page.locator('.review-diff .dl').first().waitFor({ timeout: 20_000 });
    if (name === 'phone') await page.getByRole('tab', { name: /^Overview/ }).tap();
    await page.locator('button.glance-pill[aria-expanded]').first().click({ timeout: 10_000 });
    const tray = page.locator('.checks-tray');
    await tray.getByText("Couldn't read its checks.").waitFor({ timeout: 10_000 });
    assert.match(await tray.innerText(), /GitHub had trouble answering \(HTTP 502\)/);
    if (shots) await page.waitForTimeout(400).then(() => page.screenshot({ path: join(shots, `${name}-checks-failed.png`) }));
    const head = ((await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}`)).json() as { layers: { pr: number; headSha: string }[] }).layers.find((l) => l.pr === 3)!.headSha;
    host.gh((st) => Object.assign(st, { checksDown: false, checkRuns: { [head]: [{ id: 7, name: 'unit tests', status: 'completed', conclusion: 'success', html_url: 'https://github.com/me/proj/actions/runs/7/job/7' }] } }));
    await tray.getByRole('button', { name: 'Try again' }).click();
    await tray.getByText('unit tests').waitFor({ timeout: 10_000 });
    assert.equal(await tray.getByText("Couldn't read its checks.").count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('phone: resolving a GitHub thread asks what to reply, and a failed reply keeps what you wrote', { skip, timeout: 120_000 }, async () => {
  await fetched(3);
  host.gh((st) => {
    st.threads = [{ id: 'PRRT_doc1', isResolved: false, isOutdated: false, path: 'README.md', line: 1, startLine: null, comments: { nodes: [{ author: { login: 'sam' }, body: 'Say what c returns.', url: 'https://github.com/me/proj/pull/3#discussion_r1', createdAt: '2026-11-27T10:00:00Z' }] } }];
  });
  assert.equal((await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/layers/3/threads`)).status, 200);
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/3`, 'dark');
  const card = page.locator('li.finding', { hasText: 'Say what c returns.' });
  // The layer opens on its code, with what's open a tap away.
  await page.getByRole('button', { name: /open finding/ }).tap();
  await card.locator('.finding-title').tap();
  await card.getByRole('button', { name: 'Resolve on GitHub' }).tap();
  const dialog = page.getByRole('dialog', { name: /Reply and resolve/ });
  await dialog.waitFor();
  const reply = dialog.getByRole('textbox', { name: 'Your reply' });
  // The first try fails: the dialog stays, with your words in it.
  await page.route('**/findings/*/resolve', (route) => route.fulfill({ status: 502, json: { error: 'GitHub had trouble answering' } }));
  await reply.fill('It returns 1; the guide says so now.');
  if (shots) await page.waitForTimeout(400).then(() => page.screenshot({ path: join(shots, 'phone-resolve-reply.png') }));
  await dialog.getByRole('button', { name: 'Reply and resolve' }).tap();
  await dialog.getByRole('alert').filter({ hasText: 'GitHub had trouble answering' }).waitFor({ timeout: 20_000 });
  assert.equal(await reply.inputValue(), 'It returns 1; the guide says so now.');
  await page.unroute('**/findings/*/resolve');
  await dialog.getByRole('button', { name: 'Reply and resolve' }).tap();
  await dialog.waitFor({ state: 'detached', timeout: 20_000 });
  await until(async () => /addPullRequestReviewThreadReply.*-f id=PRRT_doc1 -f body=It returns 1; the guide says so now\./.test(host.ghLog()) && /resolveReviewThread.*-f id=PRRT_doc1/.test(host.ghLog()), 20_000, 'replied and resolved on GitHub');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: reply and resolve keeps your words when a selection is dragged out over its backdrop, and leaves as it came", { skip, timeout: 120_000 }, async () => {
  await fetched(3);
  host.gh((st) => {
    st.threads = [{ id: 'PRRT_doc2', isResolved: false, isOutdated: false, path: 'README.md', line: 1, startLine: null, comments: { nodes: [{ author: { login: 'sam' }, body: 'Name the default.', url: 'https://github.com/me/proj/pull/3#discussion_r2', createdAt: '2026-11-27T10:00:00Z' }] } }];
  });
  assert.equal((await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/layers/3/threads`)).status, 200);
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/3`);
  const card = page.locator('li.finding', { hasText: 'Name the default.' });
  await page.getByRole('button', { name: /open finding/ }).click();
  await card.locator('.finding-title').click();
  const resolve = card.getByRole('button', { name: 'Resolve on GitHub' });
  await resolve.click();
  const dialog = page.getByRole('dialog', { name: /Reply and resolve/ });
  await dialog.waitFor();
  const reply = dialog.getByRole('textbox', { name: 'Your reply' });
  await reply.fill('The default is 1, named in the guide.');
  // Selecting the words and letting go past the dialog's edge, over the backdrop, isn't a click on it.
  const box = (await reply.boundingBox())!;
  await page.mouse.move(box.x + box.width - 10, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 20, box.y + 12, { steps: 4 });
  await page.mouse.move(8, 8, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.ok(await dialog.isVisible(), 'still open');
  assert.equal(await reply.inputValue(), 'The default is 1, named in the guide.');
  // Escape: it fades out as every dialog does, then focus is back where it was.
  await reply.press('Escape');
  await until(async () => (await dialog.evaluate((d) => d.getAnimations().length).catch(() => 0)) > 0 || !(await dialog.count()), 2000, 'an exit');
  await dialog.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await resolve.evaluate((b) => b === document.activeElement), true, 'focus back on Resolve on GitHub');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a diff line says what it is without colour: a sign you can see, a name a screen reader reads, one Tab stop a file', { skip, timeout: 120_000 }, async () => {
  await cameBack();
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 }, forcedColors: 'active' }, `review/${host.stackId}/2`);
  const diff = page.locator('.layer-diff .review-diff');
  const removed = diff.getByRole('button', { name: 'Removed line 1: export const c = () => 1;' });
  const added = diff.getByRole('button', { name: 'Added line 1: export const c = () => 2;' });
  await added.waitFor({ timeout: 20_000 });
  // A sign beside each changed line, the way a patch writes it.
  // (Read once drawn: a file's section is skipped, its text with it, until the frame after it's added.)
  await until(async () => (await removed.locator('.sign').innerText()) === '−', 5000, 'the sign drawn');
  assert.equal(await added.locator('.sign').innerText(), '+');
  assert.equal(await diff.locator('.dl.pickable[tabindex="0"]').count(), 1, 'one Tab stop for the file; the arrows move between its lines');
  if (shots) await page.screenshot({ path: join(shots, 'desktop-diff-signs-forced-colors.png') });
  // The arrows walk the lines; Space picks one, as Enter does.
  await removed.focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await added.evaluate((el) => el === document.activeElement), true);
  assert.equal(await added.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Space');
  assert.equal(await added.getAttribute('aria-pressed'), 'true');
  await diff.locator('form.comment-box textarea').waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** #3 with a long file (folded at first) and a finding deep in it. */
async function deepFinding() {
  await fetched(3);
  const has = (await (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}/findings`)).json()).some((f: { title: string }) => f.title === 'Name the bound');
  if (has) return;
  await host.push(3, 'big.ts', Array.from({ length: 450 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n');
  await until(async () => (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}/layers/3/diff?mode=this`)).body.includes('big.ts'), 20_000, '#3 has big.ts');
  await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/findings`, { body: { ownerPr: 3, severity: 'blocking', title: 'Name the bound', path: 'big.ts', lineStart: 420, lineEnd: 420 } });
}

test('phone: a finding opens the diff at its line, unfolding its file', { skip, timeout: 120_000 }, async () => {
  await deepFinding();
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/3`);
  await page.getByRole('button', { name: '1 blocking' }).tap();
  const card = page.locator('li.finding', { hasText: 'Name the bound' });
  if (shots) {
    await card.getByText('Name the bound').first().tap();
    await card.locator('.finding-actions').waitFor({ timeout: 10_000 });
    await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, 'phone-finding-actions.png') }));
  }
  await card.getByRole('button', { name: 'Show big.ts:420 in the diff' }).tap();
  await until(async () => (await page.getByRole('tablist', { name: 'Layer' }).getByRole('tab', { name: 'Changes', selected: true }).count()) === 1, 10_000, 'on the diff');
  const line = page.locator('.review-diff section[data-path="big.ts"] .dl[data-n="420"]');
  await line.waitFor({ timeout: 20_000 });
  await until(async () => line.evaluate((el) => el === document.activeElement), 10_000, 'the line has focus');
  const box = (await line.boundingBox())!;
  assert.ok(box.y > 0 && box.y + box.height < 844, `the line is on screen (${Math.round(box.y)})`);
  if (shots) await page.waitForTimeout(600).then(() => page.screenshot({ path: join(shots, 'phone-finding-jump.png') }));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a layer keeps its place as its page fills: nothing moves from under your finger', { skip, timeout: 120_000 }, async (t) => {
  // A stack of its own: what other tests leave on theirs (comments, files) makes a layer longer than the screen.
  const own = await reviewHost();
  t.after(() => own.stop());
  await until(async () => (await http(own.ah, 'GET', `/api/review/stacks/${own.stackId}/layers/3/diff?mode=this`)).body.includes('README.md'), 20_000, '#3 is read');
  const { ctx, page, errors } = await own.open(devices['iPhone 15 Pro'], `review/${own.stackId}/3`);
  await page.locator('.review-diff .dl').first().waitFor({ timeout: 20_000 });
  const tabs = page.getByRole('tablist', { name: 'Layer' });
  // Where its header, tabs and what it waits on are, and whether the page is longer than the screen.
  const at = () => page.evaluate(() => {
    const top = (s: string) => Math.round(document.querySelector(s)?.getBoundingClientRect().top ?? NaN);
    const scroller = document.querySelector('.review-stack')!;
    return { head: top('.layer-head'), tabs: top('.layer.phone > .view-tabs'), scrolled: scroller.scrollTop, long: scroller.scrollHeight > scroller.clientHeight + 1 };
  });
  // Read once its file is drawn: the frame it's added in, it counts as the 600px review.css guesses for one.
  await until(async () => !(await at()).long, 10_000, 'a one-line change fits the screen');
  const short = await at();
  await tabs.getByRole('tab', { name: /^Overview/ }).tap();
  await until(async () => (await at()).long, 10_000, 'Overview longer than the screen');
  assert.deepEqual(await at(), { ...short, long: true }, 'everything over it stays where it was');
  assert.ok(short.head >= 0, `the header is on the screen whole: ${short.head}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: what you press the moment a layer is drawn counts', { skip, timeout: 120_000 }, async () => {
  await deepFinding();
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], 'review');
  // Pressed as soon as it's in the page, before anything the page does once it has drawn itself.
  await page.evaluate((hash) => {
    const seen = new MutationObserver(() => {
      const badge = [...document.querySelectorAll<HTMLElement>('button.glance-pill')].find((b) => b.textContent === '1 blocking');
      if (!badge) return;
      seen.disconnect();
      badge.click();
      document.body.dataset.pressed = '1';
    });
    seen.observe(document.body, { subtree: true, childList: true });
    location.hash = hash;
  }, `review/${host.stackId}/3`);
  await page.locator('body[data-pressed]').waitFor({ timeout: 20_000 });
  await page.locator('li.finding', { hasText: 'Name the bound' }).waitFor({ timeout: 10_000 });
  await on(page.getByRole('tablist', { name: 'Layer' }), /^Overview/, 'on the findings');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: the blocking-findings badge opens the findings, and a finding opens its line from any scope', { skip, timeout: 120_000 }, async () => {
  await deepFinding();
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/3`);
  // Not on show until asked for: the page opens on the code.
  const badge = page.getByRole('button', { name: '1 blocking' });
  await badge.waitFor({ timeout: 20_000 });
  assert.equal(await page.getByRole('region', { name: 'Findings' }).count(), 0);
  await badge.click();
  assert.equal(await badge.getAttribute('aria-expanded'), 'true');
  const card = page.locator('li.finding', { hasText: 'Name the bound' });
  await card.waitFor();
  // From trunk shows big.ts too; Since review wouldn't: jump from the cumulative scope works, by its line on the new side.
  await scope(page, 'This PR').click();
  await page.getByRole('menuitemradio', { name: 'From trunk' }).click();
  await card.getByRole('button', { name: 'Show big.ts:420 in the diff' }).click();
  const line = page.locator('.review-diff section[data-path="big.ts"] .dl[data-n="420"]');
  await until(async () => (await line.count()) === 1 && (await line.evaluate((el) => el === document.activeElement)), 20_000, 'the line has focus');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: Overview says what changed, by folder and size, and a file opens in the diff', { skip, timeout: 120_000 }, async () => {
  await deepFinding();
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/3`, 'dark');
  await page.getByRole('tablist', { name: 'Layer' }).getByRole('tab', { name: /^Overview/ }).tap();
  const changed = page.getByRole('region', { name: 'What changed' });
  await changed.waitFor({ timeout: 20_000 });
  // The biggest first: big.ts (+450) before README.md (+1).
  assert.deepEqual(await changed.locator('.inv-file .inv-name').allInnerTexts(), ['big.ts', 'README.md']);
  if (shots) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, 'phone-what-changed.png') }));
  await changed.getByRole('button', { name: /^README\.md/ }).tap();
  await until(async () => (await page.getByRole('tablist', { name: 'Layer' }).getByRole('tab', { name: 'Changes', selected: true }).count()) === 1, 10_000, 'on the diff');
  const head = page.locator('.review-diff section[data-path="README.md"] .diff-file');
  await until(async () => head.evaluate((el) => el === document.activeElement), 10_000, "README.md's header has focus");
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const [name, options] of [['phone', devices['iPhone 15 Pro']], ['iPad', { ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } }], ['desktop', { viewport: { width: 1440, height: 900 } }]] as const)
  test(`${name}: a press anywhere on a file's Viewed ticks it, one on its name folds it, also while its row stands at the top`, { skip, timeout: 120_000 }, async () => {
    const { ctx, page, errors } = await host.open(options, `review/${host.stackId}/2`);
    const open = page.locator('.review-diff section[data-path]', { has: page.locator('.dl') }).first();
    await open.waitFor({ timeout: 20_000 });
    const file = page.locator(`.review-diff section[data-path="${await open.getAttribute('data-path')}"]`);
    const row = file.locator('.diff-file-row');
    const box = file.getByRole('checkbox', { name: /^Viewed / });
    // Where a finger or the pointer lands: at coordinates, never on an element, which would skip what lies over it.
    const press = async (x: number, y: number) => (name === 'desktop' ? page.mouse.click(x, y) : page.touchscreen.tap(x, y));
    /** Of 42 points inside the label, those that reach something else. */
    const missed = () => file.locator('.viewed-box').evaluate((label) => {
      const r = label.getBoundingClientRect();
      const out: string[] = [];
      for (let i = 0; i < 6; i++) for (let j = 0; j < 7; j++) {
        const on = document.elementFromPoint(r.left + (r.width * (i + 0.5)) / 6, r.top + (r.height * (j + 0.5)) / 7);
        if (!on || !label.contains(on)) out.push(on?.className ?? 'nothing');
      }
      return out;
    });
    const middle = async (l: Locator) => { const b = (await l.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
    await row.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    assert.deepEqual(await missed(), []);
    const lines = await file.locator('.dl').count();
    await press(...(await middle(file.locator('.viewed-box'))));
    await until(async () => box.isChecked(), 3000, 'ticked');
    assert.equal(await file.locator('.dl').count(), 0, 'and folded');
    await press(...(await middle(file.locator('.viewed-box'))));
    await until(async () => !(await box.isChecked()), 3000, 'unticked');
    assert.equal(await file.locator('.dl').count(), lines);
    await press(...(await middle(file.locator('.file-path'))));
    await until(async () => (await file.locator('.dl').count()) === 0, 3000, 'its name folds it');
    assert.equal(await box.isChecked(), false, 'and is no tick');
    await press(...(await middle(file.locator('.file-path'))));
    await until(async () => (await file.locator('.dl').count()) === lines, 3000, 'and opens it');
    // Read on, its row stays at the top, over the lines, and is pressed there as well.
    await file.evaluate((section) => {
      const head = section.querySelector('.diff-file-row')!;
      // Room to read on, however short the layer is.
      section.parentElement!.style.paddingBottom = '100vh';
      let s: HTMLElement | null = section.parentElement;
      while (s && !(s.scrollHeight > s.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
      for (let i = 0; s && i < 400 && head.getBoundingClientRect().top - section.getBoundingClientRect().top <= 12; i++) s.scrollTop += 4;
    });
    await page.waitForTimeout(300);
    assert.ok((await row.boundingBox())!.y - (await file.boundingBox())!.y > 12, 'its lines have gone under it');
    assert.deepEqual(await missed(), [], 'while it stands at the top');
    if (shots) await page.screenshot({ path: join(shots, `viewed-${name}.png`) });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('desktop: Viewed folds a file and counts it, the Files menu jumps to one, and a new head starts over', { skip, timeout: 120_000 }, async () => {
  await deepFinding();
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/3`);
  const diff = page.locator('.layer-diff');
  // What you've viewed is counted on the Files button.
  const seen = (n: number) => diff.getByRole('button', { name: new RegExp(`^Files\\s*, ${n} of 2 viewed`) });
  await seen(0).waitFor({ timeout: 20_000 });
  // The scopes are the app's, always three; Wrap turns line wrapping off and is remembered.
  await scope(page, 'This PR').click();
  assert.deepEqual((await page.getByRole('menuitemradio').allInnerTexts()).map((t) => t.trim()), ['Since review', 'This PR', 'From trunk']);
  await page.keyboard.press('Escape');
  const more = page.locator('header.layer-head').getByRole('button', { name: 'Layer', exact: true });
  const wrap = page.getByRole('menuitemcheckbox', { name: 'Wrap long lines' });
  await more.click();
  assert.equal(await wrap.getAttribute('aria-checked'), 'true');
  await wrap.click();
  assert.equal(await diff.evaluate((e) => e.classList.contains('no-wrap')), true);
  if (shots) {
    await page.waitForTimeout(400).then(() => page.screenshot({ path: join(shots, 'desktop-wrap-off.png') }));
  }
  await page.reload();
  await more.waitFor({ timeout: 20_000 });
  await more.click();
  assert.equal(await wrap.getAttribute('aria-checked'), 'false');
  await wrap.click();
  const readme = diff.locator('section[data-path="README.md"]');
  assert.equal(await readme.locator('.dl').count() > 0, true, 'README.md starts open');
  await readme.getByRole('checkbox', { name: 'Viewed README.md' }).check();
  assert.equal(await readme.locator('.dl').count(), 0, 'a viewed file folds');
  await seen(1).waitFor();
  if (shots) await page.screenshot({ path: join(shots, 'desktop-viewed.png') });
  // Kept for this head while the tab lives.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await seen(1).waitFor({ timeout: 20_000 });
  // The Files menu: in the diff's order, with what you've viewed; picking one brings its header up.
  await diff.getByRole('button', { name: 'Files' }).click();
  const menu = page.getByRole('menu', { name: 'Files' });
  await menu.waitFor();
  const inDiff = await diff.locator('section[data-path]').evaluateAll((all) => all.map((el) => el.getAttribute('data-path')));
  assert.deepEqual(await menu.getByRole('menuitem').locator('.grow').allTextContents(), inDiff, 'the menu goes down as the diff does');
  await menu.getByRole('menuitem', { name: /big\.ts/ }).click();
  await until(async () => diff.locator('section[data-path="big.ts"] .diff-file').evaluate((el) => el === document.activeElement), 10_000, "big.ts's header has focus");
  // A new revision: nothing of it has been viewed yet.
  await host.push(3, 'README.md', '# c\n\nIt returns 1.\n');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await seen(0).waitFor({ timeout: 20_000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

/** Where a file's header sits against what it should stay under, scrolled to the middle of its lines. */
async function pinned(page: import('playwright-core').Page, under: () => Promise<number>) {
  const block = page.locator('.review-diff section[data-path="big.ts"]');
  const row = block.locator('.diff-file-row');
  if ((await row.locator('.diff-file').getAttribute('aria-expanded')) === 'false') await row.locator('.diff-file').click();
  await block.locator('.dl[data-n="200"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(150);
  const top = (await row.boundingBox())!.y;
  return { top, under: await under() };
}

test('desktop: a long file shows its first 300 lines, then all on asking, and its header stays pinned under the diff bar', { skip, timeout: 120_000 }, async () => {
  await deepFinding();
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/3`);
  const block = page.locator('.review-diff section[data-path="big.ts"]');
  await block.waitFor({ timeout: 20_000 });
  await block.locator('.diff-file').click();
  assert.equal(await block.locator('.dl').count(), 300, 'the first 300 lines');
  const p = await pinned(page, async () => {
    const b = (await page.locator('.layer-diff .diff-bar').boundingBox())!;
    return b.y + b.height;
  });
  assert.ok(Math.abs(p.top - p.under) <= 2, `big.ts's header is pinned under the diff bar (header at ${p.top}, bar ends at ${p.under})`);
  if (shots) await page.screenshot({ path: join(shots, 'desktop-pinned-header.png') });
  await block.getByRole('button', { name: 'Show all 450 lines (150 more)' }).click();
  assert.equal(await block.locator('.dl').count(), 450);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a long file’s header stays pinned under the title bar while you read it', { skip, timeout: 120_000 }, async () => {
  await deepFinding();
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/3`);
  await page.getByRole('tablist', { name: 'Layer' }).getByRole('tab', { name: 'Changes' }).tap();
  await page.locator('.review-diff section[data-path="big.ts"]').waitFor({ timeout: 20_000 });
  const p = await pinned(page, async () => 0);
  assert.ok(p.top >= 0 && p.top < 80, `big.ts's header is at the top of the screen (${Math.round(p.top)})`);
  if (shots) await page.waitForTimeout(400).then(() => page.screenshot({ path: join(shots, 'phone-pinned-header.png') }));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the reviewer sheet is a modal dialog: it takes focus to the question, keeps Tab inside, and gives focus back', { skip, timeout: 120_000 }, async () => {
  await fetched(3);
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/3`);
  await page.route('**/api/subscriptions', (route) => route.fulfill({ json: [{ id: 'm1', name: 'Model', baseUrl: 'http://x', model: 'm', hasKey: true, keyHint: '…', isDefault: true, envName: null }] }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  const opener = page.getByRole('button', { name: 'Reviewer', exact: true });
  await opener.tap();
  const sheet = page.getByRole('dialog', { name: 'Reviewer' });
  await sheet.waitFor({ timeout: 10_000 });
  const question = sheet.getByRole('textbox');
  await until(async () => question.evaluate((el) => el === document.activeElement), 10_000, 'the question has focus');
  // The page under it is out of reach: Tab goes round the sheet (and out to the browser's own
  // controls, as a modal dialog's does), never to the page under it.
  assert.equal(await sheet.evaluate((el) => el.matches(':modal')), true);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    const where = await sheet.evaluate((el) => (el.contains(document.activeElement) ? 'sheet' : document.activeElement === document.body ? 'browser' : (document.activeElement?.outerHTML.slice(0, 80) ?? 'none')));
    assert.ok(where === 'sheet' || where === 'browser', `Tab ${i + 1} went to the page under the sheet: ${where}`);
  }
  if (shots) await page.waitForTimeout(400).then(() => page.screenshot({ path: join(shots, 'phone-reviewer-modal.png') }));
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached', timeout: 10_000 });
  await until(async () => opener.evaluate((el) => el === document.activeElement), 10_000, 'focus is back on the Reviewer button');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: with no model to ask, the reviewer sheet gives focus to where you add one', { skip, timeout: 120_000 }, async () => {
  await fetched(3);
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/3`);
  await page.route('**/api/subscriptions', (route) => route.fulfill({ json: [] }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Reviewer', exact: true }).tap();
  const sheet = page.getByRole('dialog', { name: 'Reviewer' });
  const add = sheet.getByRole('link', { name: /Add one under Settings/ });
  await add.waitFor({ timeout: 10_000 });
  // The question can't be asked (it's disabled): focus doesn't fall out of the sheet to the page.
  await until(async () => add.evaluate((el) => el === document.activeElement), 10_000, 'the Settings link has focus');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// The app's orbit-api #102 (test/reviewArchitecture.test.ts has the same): a new route, a new export it uses, a dropped import.
const ORBIT = `diff --git a/src/routes/users.ts b/src/routes/users.ts
--- a/src/routes/users.ts
+++ b/src/routes/users.ts
@@ -1,6 +1,9 @@
 import { db } from '../db';
-import { cache } from '../cache';
+import { ttlCache } from '../ttl';
 export async function listUsers() {
   return db.query('select * from users');
 }
+export function forgetUsers(ids: string[]) {
+  for (const id of ids) ttlCache.delete(id);
+}
-export function oldHelper() {}
diff --git a/src/routes/teams.ts b/src/routes/teams.ts
new file mode 100644
--- /dev/null
+++ b/src/routes/teams.ts
@@ -0,0 +1,7 @@
+import { forgetUsers } from './users';
+import express from 'express';
+export const teams = express.Router();
+teams.post('/teams/:id/leave', async (req, res) => {
+  forgetUsers([req.params.id]);
+  await fetch('https://audit.example.com/leave');
+});
`;

/** #2's This PR diff answered with ORBIT, at #2's real head. */
async function orbit(page: import('playwright-core').Page) {
  const head = (await stack()).layers.find((l) => l.pr === 2) as unknown as { current: { headSha: string } };
  await page.route('**/layers/2/diff?mode=this*', (route) => route.fulfill({ json: { kind: 'patch', text: ORBIT, truncated: false, from: 'base', to: head.current.headSha } }));
  return head.current.headSha;
}

test('desktop: Architecture reads the layer’s diff: parts, dependencies before and after, claims with their lines', { skip, timeout: 120_000 }, async () => {
  await fetched(2);
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}/2`);
  const head = await orbit(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  // A re-review opens on Since review: Architecture reads This PR, on asking.
  await page.getByRole('tablist', { name: 'Layer' }).getByRole('tab', { name: /Architecture/ }).click();
  const arch = page.getByRole('region', { name: 'Architecture' });
  await arch.waitFor({ timeout: 20_000 });
  const fromWhole = arch.getByRole('button', { name: "Read it from this layer's whole change" });
  if (await fromWhole.count()) await fromWhole.click();
  await arch.getByText(`at ${head.slice(0, 7)}`).waitFor({ timeout: 20_000 });
  assert.match(await arch.locator('.arch-parts').innerText(), /src\/routes/);
  const diagram = arch.getByRole('figure', { name: /Dependencies/ });
  assert.match(await diagram.innerText(), /teams\.ts/);
  // Before the layer: no teams.ts, and users.ts still used cache.
  await arch.getByRole('radiogroup', { name: 'Show the dependencies' }).getByRole('radio', { name: 'Before' }).click();
  assert.doesNotMatch(await diagram.locator('.arch-node').allInnerTexts().then((t) => t.join(' ')), /teams\.ts/);
  assert.match(await diagram.locator('figcaption').innerText(), /users\.ts no longer uses cache[\s\S]*users\.ts uses db/);
  await arch.getByRole('radiogroup', { name: 'Show the dependencies' }).getByRole('radio', { name: 'After' }).click();
  assert.match(await diagram.locator('figcaption').innerText(), /teams\.ts now uses users\.ts/);
  const route = arch.locator('.arch-claim', { hasText: 'Route POST /teams/:id/leave' });
  assert.match(await route.innerText(), /In the diff/);
  assert.match(await arch.locator('.arch-claim', { hasText: 'Reaches the network' }).innerText(), /Likely/);
  if (shots) await page.screenshot({ path: join(shots, 'desktop-architecture.png') });
  // A claim's line opens in the diff.
  await route.getByRole('button', { name: /^Go to teams\.ts:4/ }).click();
  const line = page.locator('.review-diff section[data-path="src/routes/teams.ts"] .dl[data-n="4"]');
  await until(async () => (await line.count()) === 1 && (await line.evaluate((el) => el === document.activeElement)), 20_000, 'the route line has focus');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: Architecture sits in the overview, and a removed line opens in the diff too', { skip, timeout: 120_000 }, async () => {
  await fetched(2);
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/2`, 'dark');
  await orbit(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('tablist', { name: 'Layer' }).getByRole('tab', { name: /Overview/ }).tap();
  const arch = page.getByRole('region', { name: 'Architecture' });
  await arch.waitFor({ timeout: 20_000 });
  const fromWhole = arch.getByRole('button', { name: "Read it from this layer's whole change" });
  if (await fromWhole.count()) await fromWhole.tap();
  await arch.locator('.arch-claim', { hasText: 'Route POST' }).waitFor({ timeout: 20_000 });
  if (shots) await page.waitForTimeout(300).then(async () => (await arch.scrollIntoViewIfNeeded(), page.screenshot({ path: join(shots, 'phone-architecture.png') })));
  // users.ts drops oldHelper: that removed line (6 on the old side), in the diff.
  await arch.locator('.arch-claim', { hasText: 'oldHelper is gone from users.ts' }).getByRole('button', { name: /^Go to users\.ts:6, removed/ }).tap();
  await until(async () => (await page.getByRole('tablist', { name: 'Layer' }).getByRole('tab', { name: 'Changes', selected: true }).count()) === 1, 10_000, 'on the diff');
  const line = page.locator('.review-diff section[data-path="src/routes/users.ts"] .dl.del[data-o="6"]');
  await until(async () => (await line.count()) === 1 && (await line.evaluate((el) => el === document.activeElement)), 20_000, 'the line has focus');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: over a layer’s title, where you are in the stack on every tab, and a tap to another', { skip, timeout: 120_000 }, async () => {
  // Back from its agent: the most this row ever says.
  await cameBack();
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], `review/${host.stackId}/2`, 'dark');
  const tabs = page.getByRole('tablist', { name: 'Layer' });
  const where = page.locator('.layer-picker');
  for (const tab of ['Changes', 'Conversation']) {
    await tabs.getByRole('tab', { name: new RegExp(`^${tab}`) }).tap();
    await where.waitFor({ timeout: 20_000 });
    assert.match(await where.innerText(), /2 of 3 · on #1/);
    assert.ok(((await where.boundingBox())?.height ?? 0) >= 24, 'a finger-sized target');
  }
  // The code starts within 200px of the top, under a line that says what it waits for too.
  await tabs.getByRole('tab', { name: /^Changes/ }).tap();
  await page.locator('.review-diff .dl').first().waitFor({ timeout: 20_000 });
  await page.locator('.layer-verdict-bar', { hasText: /\d+ lines? since your review/ }).waitFor({ timeout: 20_000 });
  const measure = () => page.evaluate(() => {
    const down = document.querySelector('.review-stack')!.scrollTop;
    const code = document.querySelector('.review-diff .dl')!.getBoundingClientRect().top + down;
    // What takes the room, for the one who reads this when it fails.
    const over = [...document.querySelectorAll<HTMLElement>('.review-stack *')].flatMap((e) => {
      const r = e.getBoundingClientRect();
      return r.height >= 16 && r.bottom + down <= code && e.className ? [`${e.tagName.toLowerCase()}.${String(e.className).replace(/ /g, '.')} ${Math.round(r.top + down)}+${Math.round(r.height)}`] : [];
    });
    return { code, over };
  });
  // Once the page stands still: while the tab's content changes it's elsewhere for a frame.
  let { code, over } = await measure();
  await until(async () => {
    const was = code;
    await page.waitForTimeout(100);
    ({ code, over } = await measure());
    return code === was;
  }, 5000, 'the page stands still');
  assert.ok(code <= 200, `the code starts at ${Math.round(code)}px, under ${over.join(', ')}`);
  // The row says what goes first too. What the layer sits on is said over the title.
  const row = await page.locator('.layer-verdict-bar').innerText();
  assert.match(row, /#1/);
  assert.doesNotMatch(row, /targets/);
  // One bar at the bottom: the layer's own, with the tabs a Back away.
  assert.equal(await page.locator('.tabdock').isVisible(), false);
  const bar = (await page.locator('.layer-bar').boundingBox())!;
  const left = page.viewportSize()!.height - bar.y - bar.height;
  assert.ok(left >= 8 && left <= 24, `at the bottom of the screen, however short the diff (${Math.round(left)}px off it)`);
  await where.tap();
  const layers = page.getByRole('menu', { name: 'Layers in this stack' }).getByRole('menuitemradio');
  // The top layer is at the top, and this one is marked.
  assert.deepEqual(await layers.evaluateAll((l) => l.map((b) => b.getAttribute('aria-checked'))), ['false', 'true', 'false']);
  if (shots) await page.waitForTimeout(300).then(() => page.screenshot({ path: join(shots, 'phone-layer-picker.png') }));
  await layers.first().tap();
  await until(async () => /\/3$/.test(page.url()), 20_000, 'on #3');
  // Opened by a link, there's nothing behind it: Back is still the stack's page, which has the tabs.
  await page.locator('header.layer-head [data-back]').tap();
  await until(async () => page.url().endsWith(`#review/${host.stackId}`), 20_000, "the stack's page");
  await page.locator('.tabdock').waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: Back from a layer opened on its stack’s page is that page, however many layers you went through, then the list', { skip, timeout: 120_000 }, async () => {
  // With nothing waiting on it: a stack that came back from its agent opens straight at that layer.
  await fetched(2);
  assert.equal(await markReviewed(host.ah, host.stackId, 2), 200);
  const { ctx, page, errors } = await host.open(devices['iPhone 15 Pro'], 'review', 'dark');
  const at = (hash: string, why: string) => until(async () => page.url().endsWith(hash), 20_000, why);
  await page.locator('.stack-row').first().tap();
  await at(`#review/${host.stackId}`, "the stack's page");
  await page.locator('.review-stack.phone').getByRole('button', { name: /Add c/ }).first().tap();
  await at('/2', 'on #2');
  await page.locator('.layer-picker').tap();
  await page.getByRole('menu', { name: 'Layers in this stack' }).getByRole('menuitemradio').first().tap();
  await at('/3', 'on #3');
  await page.locator('header.layer-head [data-back]').tap();
  await at(`#review/${host.stackId}`, "the stack's page again");
  await page.getByRole('button', { name: 'All stacks' }).tap();
  await at('#review', 'the list');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('iPad: what a layer draws small answers a finger 20px over and under its middle', { skip, timeout: 120_000 }, async () => {
  await fetched(3);
  const { ctx, page, errors } = await host.open(devices['iPad Pro 11'], `review/${host.stackId}/3`, 'dark');
  await page.locator('.review-diff .diff-block').first().waitFor({ timeout: 20_000 });
  for (const small of [
    page.locator('header.layer-head [data-back]'),
    page.locator('header.layer-head').getByRole('button', { name: 'Reviewer', exact: true }),
    page.locator('header.layer-head').getByRole('button', { name: 'Mark reviewed' }),
    page.getByRole('tab', { name: /^Conversation/ }),
    page.getByRole('tab', { name: /^History/ }),
    page.getByRole('button', { name: /^Files/ }),
  ]) {
    const got = await small.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      return { name: el.getAttribute('aria-label') ?? el.textContent, over: el.contains(document.elementFromPoint(x, y - 20)), under: el.contains(document.elementFromPoint(x, y + 20)) };
    });
    assert.deepEqual(got, { name: got.name, over: true, under: true });
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: picking a line in a 40-file patch measures only what it must, not every line of every file', { skip, timeout: 180_000 }, async () => {
  await fetched(3);
  const file = (k: number) => `diff --git a/src/f${k}.ts b/src/f${k}.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/f${k}.ts\n@@ -0,0 +1,350 @@\n` + Array.from({ length: 350 }, (_, i) => `+export const v${k}_${i} = ${i};`).join('\n') + '\n';
  const text = Array.from({ length: 40 }, (_, k) => file(k)).join('');
  const { ctx, page, errors } = await host.open({ viewport: { width: 1440, height: 900 } }, `review/${host.stackId}`);
  await page.route('**/layers/3/diff?*', (r) => r.fulfill({ json: { kind: 'patch', text, truncated: false, from: 'a', to: 'b' } }));
  await page.evaluate((id) => (location.hash = `#review/${id}/3`), host.stackId);
  await page.locator('section[data-path="src/f39.ts"] .dl').first().waitFor({ timeout: 60_000 });
  const line = page.locator('section[data-path="src/f0.ts"] .dl').nth(5);
  await line.scrollIntoViewIfNeeded();
  // Every getClientRects() on a line in a file off screen lays that whole file out
  // (content-visibility: auto): the ~300 ms of style and layout a pick took.
  await page.evaluate(() => {
    const w = window as unknown as { rects: number };
    w.rects = 0;
    const real = Element.prototype.getClientRects;
    Element.prototype.getClientRects = function (this: Element) {
      w.rects++;
      return real.call(this);
    };
  });
  await line.click();
  await page.locator('section[data-path="src/f0.ts"] form.comment-box textarea').waitFor();
  await page.waitForTimeout(300);
  const rects = await page.evaluate(() => (window as unknown as { rects: number }).rects);
  assert.ok(rects < 100, `a pick measured ${rects} elements`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a list keeps the keyboard when its focused item goes: the one in its place takes focus, not the page', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 800 } }, 'review');
  await page.locator('.review-list').waitFor({ timeout: 20_000 });
  // A list as the app's are (data-rove): its second item focused, then gone.
  await page.evaluate(() => {
    const ol = document.createElement('ol');
    ol.dataset.rove = 'true';
    ol.id = 'probe';
    for (const n of ['one', 'two', 'three']) {
      const b = document.createElement('button');
      b.textContent = n;
      ol.append(b);
    }
    document.querySelector('.review-list')!.prepend(ol);
  });
  await page.locator('#probe button', { hasText: 'two' }).focus();
  await page.evaluate(() => document.querySelector('#probe button:nth-child(2)')!.remove());
  await until(async () => (await page.evaluate(() => document.activeElement?.textContent)) === 'three', 5_000, 'focus on the item in its place');
  // The last one gone: the one before it.
  await page.evaluate(() => document.querySelector('#probe button:last-child')!.remove());
  await until(async () => (await page.evaluate(() => document.activeElement?.textContent)) === 'one', 5_000, 'focus on the one before');
  assert.deepEqual(errors, []);
  await ctx.close();
});
