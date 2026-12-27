// Words typed in a small dialog or box when the request they go with fails: they stay where they
// were typed, with why, in one line, and go with the next press. Real page, a disposable host, a
// stand-in GitHub and agent (test/ui/reviewHost.ts); the failures are answered here. A finding's
// own words are in review-layer.test.ts, a merge that stops partway in review-merge.test.ts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devices, type Page } from 'playwright-core';
import { http, until } from '../helpers.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_WORDS_SHOTS');
const WIDE = { viewport: { width: 1440, height: 900 } };
let host: ReviewHost;
let cwd: string;

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true });
  cwd = (await http(host.ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === host.agentUid).cwd;
  const made = await http(host.ah, 'POST', `/api/review/stacks/${host.stackId}/findings`, { body: { ownerPr: 2, severity: 'blocking', title: 'The tide table is read twice' } });
  assert.equal(made.status, 200, made.body);
});

after(async () => {
  if (host) await host.stop();
});

type Small = {
  /** The dialog's title, the button that sends, and what it says before why. */
  title: string;
  send: string;
  failed: string;
  /** Where it is, and what opens it. */
  at: () => string;
  open: (page: Page) => Promise<void>;
  /** The request its words go with. */
  asks: [method: string, path: RegExp];
  words: string;
  /** What the host answers the second time, where the test's own can't do it. */
  then?: () => unknown;
  before?: (page: Page) => Promise<void>;
};

const menu = (button: string | RegExp, item: string) => async (page: Page) => {
  await page.getByRole('button', { name: button }).first().click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
};
const detail = (button: string) => async (page: Page) => {
  const more = page.locator('details.stack-details');
  await more.waitFor();
  if (!(await more.evaluate((d: HTMLDetailsElement) => d.open))) await more.locator('summary').click();
  await more.getByRole('button', { name: button }).click();
};
const stack = () => `review/${host.stackId}`;

/** A second machine in this House, for its name. */
const twoMachines = async (page: Page) => {
  await page.route((u) => u.pathname === '/api/hosts', async (route) => {
    const res = await route.fetch();
    const said = await res.json();
    await route.fulfill({ response: res, json: { ...said, hosts: [...said.hosts, { ...said.hosts[0], id: 'harbour', name: 'harbour', kind: 'peer', online: true }] } });
  });
};

/** A folder on show in the session's Files: this host may not read the checkout's. */
const aFolder = async (page: Page) => {
  await page.addInitScript(() => localStorage.setItem('ah.panel', 'files'));
  await page.route((u) => u.pathname === '/api/fs/list', (route) => route.fulfill({ json: { path: '/home/me/harbour', parent: null, roots: ['/home/me/harbour'], entries: [{ name: 'tides', type: 'dir', size: 0, mtime: 0 }] } }));
};

/** Tokens are made where sign-in is on; this host has it off. */
const signedIn = async (page: Page) => {
  await page.route((u) => u.pathname === '/api/auth/overview', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), enabled: true } });
  });
};

const SMALL: Small[] = [
  { title: 'Rename stack', send: 'Rename', failed: "Couldn't rename the stack", at: stack, open: menu('More for the stack', 'Rename…'), asks: ['PATCH', /^\/api\/review\/stacks\/[^/]+$/], words: 'Tide tables, second reading' },
  { title: 'Plan file', send: 'Use it', failed: "Couldn't use that plan", at: stack, open: detail('Choose a file…'), asks: ['PATCH', /^\/api\/review\/stacks\/[^/]+$/], words: '/home/me/harbour/PLAN.md', then: async () => (await http(host.ah, 'GET', `/api/review/stacks/${host.stackId}`)).json() },
  { title: 'Pin a decision', send: 'Pin', failed: "Couldn't pin it", at: stack, open: detail('Pin a decision…'), asks: ['POST', /\/decisions$/], words: 'High water is always local time' },
  { title: 'Label #2', send: 'Save', failed: "Couldn't label it", at: () => `${stack()}/2`, open: menu(/^(Layer|More)$/, 'Label this layer…'), asks: ['PATCH', /\/layers\/2$/], words: 'tides' },
  { title: 'Waive this blocking finding?', send: 'Waive', failed: "Couldn't waive it", at: () => `${stack()}/2`, open: async (page) => {
    await page.getByRole('button', { name: /^1 blocking/ }).first().click();
    await page.locator('.finding-title', { hasText: 'The tide table is read twice' }).first().click();
    await page.getByRole('button', { name: 'Waive…' }).first().click();
  }, asks: ['PATCH', /\/findings\/\d+$/], words: 'The second read is the check' },
  { title: 'New folder', send: 'Create', failed: "Couldn't make it", at: () => host.agentUid!, open: async (page) => {
    await page.getByText('tides', { exact: true }).first().waitFor();
    await page.getByRole('button', { name: 'New folder' }).click();
  }, asks: ['POST', /\/api\/fs\/mkdir$/], words: 'tide-notes', before: aFolder, then: () => ({ path: '/home/me/harbour/tide-notes' }) },
  { title: 'New API token', send: 'Make token', failed: "Couldn't make it", at: () => 'settings/security', open: (page) => page.getByRole('button', { name: 'New token…' }).click(), asks: ['POST', /^\/api\/auth\/tokens$/], words: 'nightly backup', before: signedIn, then: () => ({ token: 'a-token-of-this-test' }) },
  { title: 'Rename harbour', send: 'Rename', failed: "Couldn't rename it", at: () => 'settings/hosts', open: menu('Actions for harbour', 'Rename…'), asks: ['PATCH', /^\/api\/hosts\/harbour$/], words: 'the machine by the window', before: twoMachines, then: () => ({}) },
];

for (const d of SMALL) {
  test(`${d.title}: a request that fails leaves the dialog open with its words and why; the next press sends them`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page, errors } = await host.open(WIDE, 'inbox');
    page.setDefaultTimeout(10_000);
    await d.before?.(page);
    const sent: string[] = [];
    await page.route((u) => d.asks[1].test(u.pathname), async (route) => {
      if (route.request().method() !== d.asks[0]) return route.fallback();
      sent.push(route.request().postData() ?? '');
      if (sent.length === 1) return route.fulfill({ status: 500, json: { error: 'The disk is full' } });
      return d.then ? route.fulfill({ json: await d.then() }) : route.continue();
    });
    await page.goto(`http://localhost:${host.ah.port}/#${d.at()}`);
    if (d.before) await page.reload();
    await d.open(page);
    const dialog = page.locator('dialog.ask').filter({ hasText: d.title });
    await dialog.getByRole('textbox').fill(d.words);
    await dialog.getByRole('button', { name: d.send, exact: true }).click();
    const said = dialog.getByRole('alert');
    await said.waitFor({ timeout: 5000 });
    assert.equal(await said.innerText(), `${d.failed}: The disk is full`);
    assert.equal(await dialog.getByRole('textbox').inputValue(), d.words);
    assert.equal(await page.locator('dialog[open]').count(), 1, 'said once, in the dialog that has the words');
    if (shots) await dialog.screenshot({ path: join(shots, `${d.title.replace(/\W+/g, '-').toLowerCase()}.png`) });
    await dialog.getByRole('button', { name: d.send, exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(sent.length, 2);
    assert.ok(sent[1].includes(d.words), sent[1]);
    assert.deepEqual(errors, [], 'nothing left uncaught');
    // The page may be asking again: an answer still being read as it closes fails the whole file.
    await page.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  });
}

test('a dialog put away while its request was still going says so when it fails', { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(WIDE, stack());
  page.setDefaultTimeout(10_000);
  let answer!: () => void;
  const held = new Promise<void>((r) => (answer = r));
  await page.route((u) => /^\/api\/review\/stacks\/[^/]+$/.test(u.pathname), async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    await held;
    await route.fulfill({ status: 500, json: { error: 'The disk is full' } });
  });
  await menu('More for the stack', 'Rename…')(page);
  const dialog = page.locator('dialog.ask').filter({ hasText: 'Rename stack' });
  await dialog.getByRole('textbox').fill('Slack water');
  await dialog.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  answer();
  await page.locator('.toast', { hasText: "Couldn't rename the stack" }).filter({ hasText: 'The disk is full' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("Reject: a pull request that couldn't be closed leaves the dialog open with your comment", { skip, timeout: 60_000 }, async () => {
  const { ctx, page, errors } = await host.open(WIDE, `${stack()}/2`);
  page.setDefaultTimeout(10_000);
  await page.route((u) => /\/layers\/2\/close$/.test(u.pathname), (route) => route.fulfill({ status: 502, json: { error: 'GitHub is not answering' } }));
  await menu(/^(Layer|More)$/, 'Reject #2…')(page);
  const dialog = page.locator('dialog.review-reject');
  await dialog.getByText('Close #2 on GitHub').click();
  await dialog.locator('textarea').fill('Superseded by the harbour tables.');
  await dialog.getByRole('button', { name: 'Close #2' }).click();
  const said = dialog.getByRole('alert');
  await said.waitFor({ timeout: 5000 });
  assert.equal(await said.innerText(), "Couldn't close the pull request: GitHub is not answering");
  assert.equal(await dialog.locator('textarea').inputValue(), 'Superseded by the harbour tables.');
  if (shots) await dialog.screenshot({ path: join(shots, 'reject.png') });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("a comment on a line that doesn't reach the agent stays in its box and says why; the next press sends it", { skip, timeout: 60_000 }, async () => {
  const [tracked] = execFileSync('git', ['-C', cwd, 'ls-files'], { encoding: 'utf8' }).split('\n');
  appendFileSync(join(cwd, tracked), 'export const highWater = 9;\n');
  const { ctx, page, errors } = await host.open(WIDE, 'inbox');
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => localStorage.setItem('ah.panel', 'diff'));
  const sent: string[] = [];
  await page.route((u) => u.pathname === `/api/sessions/${host.agentUid}/send`, (route) => {
    sent.push(route.request().postData() ?? '');
    return sent.length === 1 ? route.fulfill({ status: 500, json: { error: 'tmux is not answering' } }) : route.continue();
  });
  await page.goto(`http://localhost:${host.ah.port}/#${host.agentUid}`);
  await page.reload();
  await page.locator('.dl', { hasText: 'highWater' }).click();
  const box = page.locator('.comment-box');
  await box.locator('textarea').fill('Which harbour?');
  await box.getByRole('button', { name: 'Send to agent' }).click();
  await box.getByRole('alert').filter({ hasText: "Couldn't send it: tmux is not answering" }).waitFor({ timeout: 5000 });
  assert.equal(await box.locator('textarea').inputValue(), 'Which harbour?');
  if (shots) await page.locator('.comment-box').screenshot({ path: join(shots, 'comment.png') });
  await box.getByRole('button', { name: 'Send to agent' }).click();
  await box.waitFor({ state: 'detached' });
  await until(async () => host.agentInput().includes('Which harbour?'), 10_000, 'the comment at the agent');
  assert.deepEqual(errors, [], 'nothing left uncaught');
  await ctx.close();
});

for (const [on, device] of [['desktop', WIDE], ['phone', devices['iPhone 15 Pro']]] as const) {
  test(`${on}: a comment half-written on a layer's line is there when you come back, and on no other layer`, { skip, timeout: 90_000 }, async () => {
    const { ctx, page, errors } = await host.open(device, stack());
    page.setDefaultTimeout(15_000);
    const phone = on === 'phone';
    const layer = (n: number) => page.evaluate((to) => void (location.hash = to), `#review/${host.stackId}/${n}`);
    const line = page.locator('.review-diff .dl.add').first();
    const box = page.locator('.review-diff .comment-box');
    await layer(2);
    await line.click();
    if (phone) await page.getByRole('button', { name: 'Comment / Send' }).click();
    await box.locator('textarea').fill('Why read it twice?');
    await box.getByRole('radio', { name: 'Nit' }).click();
const picked = page.locator('.review-diff .dl[aria-pressed=true]');
    const at = await picked.getAttribute('aria-label');

    await page.goBack();
    await box.waitFor({ state: 'detached' });
    await page.goForward();
    await box.waitFor();
    assert.equal(await box.locator('textarea').inputValue(), 'Why read it twice?');
    assert.equal(await box.getByRole('radio', { name: 'Nit' }).getAttribute('aria-checked'), 'true');
    assert.equal(await picked.getAttribute('aria-label'), at, 'on its line');
    assert.equal(await box.locator('textarea').evaluate((el) => el === document.activeElement), false, 'it waits there: no keyboard comes up by itself');

    // Nor does it go with the page.
    await page.reload();
    await box.waitFor();
    assert.equal(await box.locator('textarea').inputValue(), 'Why read it twice?', 'after a reload');
    assert.equal(await box.getByRole('radio', { name: 'Nit' }).getAttribute('aria-checked'), 'true');
    assert.equal(await picked.getAttribute('aria-label'), at);

    // Another layer has none of it.
    await layer(1);
    await until(async () => page.url().endsWith('/1'), 5000, 'on #1');
    await line.waitFor();
    await box.waitFor({ state: 'detached' });
    await line.click();
    if (phone) await page.getByRole('button', { name: 'Comment / Send' }).click();
    assert.equal(await box.locator('textarea').inputValue(), '');

    // Queued, it's gone from its box for good.
    await layer(2);
    await box.waitFor();
    await box.getByRole('button', { name: 'Queue comment' }).click();
    await box.waitFor({ state: 'detached' });
    await layer(1);
    await until(async () => page.url().endsWith('/1'), 5000, 'on #1 again');
    await line.waitFor();
    await layer(2);
    await line.waitFor();
    assert.equal(await box.count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test("the session's changes: a comment stays with its line while the agent edits, and quotes it; left half-written it's there when you come back", { skip, timeout: 120_000 }, async () => {
  const file = join(cwd, 'tides.ts');
  const write = (...lines: string[]) => writeFileSync(file, lines.map((l) => `${l}\n`).join(''));
  write('export const first = 0;');
  execFileSync('git', ['-C', cwd, 'add', 'tides.ts']);
  write('export const first = 0;', 'export const springTide = 9;', 'export const neapTide = 1;');
  const { ctx, page, errors } = await host.open(WIDE, 'inbox');
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => localStorage.setItem('ah.panel', 'diff'));
  let read = 0;
  page.on('response', (r) => void (new URL(r.url()).pathname === `/api/sessions/${host.agentUid}/changes` && read++));
  // The clock is the test's: the panel reads the changes every 10 s.
  await page.clock.install();
  await page.goto(`http://localhost:${host.ah.port}/#${host.agentUid}`);
  await page.reload();
  const sent: string[] = [];
  page.on('request', (r) => void (new URL(r.url()).pathname === `/api/sessions/${host.agentUid}/send` && sent.push(r.postDataJSON().text)));
  const line = (words: string) => page.locator('.dl', { hasText: words });
  const box = page.locator('.comment-box');
  const words = box.locator('textarea');
  const over = () => box.evaluate((el) => el.previousElementSibling!.querySelector('.code')!.textContent);
  const tick = async () => {
    await page.clock.runFor(11_000);
    await page.waitForTimeout(700);
  };

  // An agent adds a line above while you write.
  await line('neapTide').click();
  await words.fill('Which harbour is this?');
  write('export const first = 0;', 'export const slack = 2;', 'export const springTide = 9;', 'export const neapTide = 1;');
  await tick();
  assert.equal(await over(), 'export const neapTide = 1;', 'still under the line you chose');
  await box.getByRole('button', { name: 'Send to agent' }).click();
  await box.waitFor({ state: 'detached' });
  assert.deepEqual(sent, ['Comment on tides.ts:3:\n> export const neapTide = 1;\n\nWhich harbour is this?'], 'it quotes the line you saw');
  await line('slack').waitFor();

  // Left half-written, its line moved meanwhile: there, on it, and it doesn't take the focus.
  const away = async (meanwhile: () => void) => {
    await page.evaluate(() => void (location.hash = '#inbox'));
    await box.waitFor({ state: 'detached' });
    meanwhile();
    await page.goBack();
    await line('first').waitFor();
  };
  await line('springTide').click();
  await words.fill('Metres or feet?');
  await away(() => write('export const first = 0;', 'export const slack = 2;', 'export const ebb = 3;', 'export const springTide = 9;'));
  await box.waitFor();
  assert.equal(await over(), 'export const springTide = 9;');
  assert.equal(await words.inputValue(), 'Metres or feet?');
  assert.equal(await words.evaluate((el) => el === document.activeElement), false);

  // Its line gone: no box anywhere, and the words are in the next one you open.
  await away(() => write('export const first = 0;', 'export const slack = 2;'));
  await page.waitForTimeout(500);
  assert.equal(await box.count(), 0);
  await line('slack').click();
  assert.equal(await words.inputValue(), 'Metres or feet?');

  // Closed, the changes are read again at once. Cancelled, the words are gone.
  const before = read;
  write('export const first = 0;', 'export const slack = 2;', 'export const flood = 4;');
  await box.getByRole('button', { name: 'Cancel' }).click();
  await line('flood').waitFor();
  assert.ok(read > before);
  await line('slack').click();
  assert.equal(await words.inputValue(), '');
  assert.deepEqual(errors, []);
  await ctx.close();
});
