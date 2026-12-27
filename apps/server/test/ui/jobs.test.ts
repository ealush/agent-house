// Jobs in the real page: a scheduled workflow's decision shows in the Inbox and on the
// Jobs page; Go ahead runs its follow-up; a job made from the page starts an agent.
// AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, say, startBed, transcriptOf, windows } from '../fake-agents.ts';
import { openLevel } from './menus.ts';
import { withoutWorker } from './withoutWorker.ts';
import { pressed } from './stood.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, name) });
}

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  ah = await startBed({}, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

test('desktop: a workflow decision in the Inbox, Go ahead sends the follow-up; Jobs makes a job', { skip, timeout: 120_000 }, async () => {
  const impl = await launch(ah, 'claude', ah.project, 'Implement');
  await say(ah, impl.uid, 'Implement the parser');
  const job = (await http(ah, 'POST', '/api/jobs', { body: { name: 'Review findings', action: { kind: 'decide', title: 'Send the review to the implementer?', body: 'The reviewer found: the parser drops trailing commas.', then: { kind: 'send', target: impl.uid, text: 'A reviewer found: the parser drops trailing commas. Fix it.' } }, trigger: { kind: 'manual' } } })).json();
  await http(ah, 'POST', `/api/jobs/${job.id}/run`);
  await until(async () => (await http(ah, 'GET', '/api/state')).json().jobs?.waiting?.length === 1, 10000, 'decision waiting');

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  const card = page.locator('.card-decision', { hasText: 'Send the review to the implementer?' });
  await card.waitFor();
  assert.match(await card.innerText(), /drops trailing commas/);
  // What needs you is counted once, at the Inbox.
  assert.equal(await page.locator('.nav-item', { hasText: 'Inbox' }).locator('.count').innerText(), '1');
  assert.equal(await page.locator('.nav-item', { hasText: 'Jobs' }).innerText(), 'Jobs');
  await shot(page, 'jobs-1-inbox-decision.png');
  // Its two answers are the halves of one column, as a request's are.
  const [go, stop] = await Promise.all(['Go ahead', 'Stop here'].map(async (name) => (await card.getByRole('button', { name }).boundingBox())!));
  assert.ok(Math.abs(go.width - stop.width) <= 1 && Math.abs(go.y - stop.y) <= 1 && Math.abs(stop.x + stop.width - go.x - 480) <= 1, `Go ahead ${go.width}, Stop here ${stop.width}`);
  await card.getByRole('button', { name: 'Go ahead' }).click();
  await until(async () => (await transcriptOf(ah, impl.uid))?.includes('Fix it.'), 15000, 'follow-up at the implementer');
  await card.waitFor({ state: 'detached' });

  await page.keyboard.press('Control+Shift+6');
  await page.locator('h1.page-title', { hasText: 'Jobs' }).waitFor();
  await page.getByRole('button', { name: 'New job' }).click();
  await page.getByLabel('What to ask').fill('Run the tests and report');
  // It's named by what it asks; another name is in Options.
  await page.getByText('Options', { exact: true }).click();
  await page.getByLabel('Name').fill('Nightly tests');
  await page.getByRole('combobox', { name: 'Project' }).selectOption({ label: 'Another folder…' });
  await page.getByLabel('Folder').fill(ah.project);
  await shot(page, 'jobs-2-new.png');
  await page.getByRole('button', { name: 'Start' }).click();
  await page.locator('.job-row', { hasText: 'Nightly tests' }).waitFor();
  await until(async () => (await windows(ah)).filter((w) => w.agent === 'claude').length === 2, 15000, 'the job started an agent');
  await page.locator('.job-row', { hasText: 'Review findings' }).locator('.job-open').click();
  await page.locator('.job-runs li', { hasText: 'Done' }).first().waitFor();
  await shot(page, 'jobs-3-page.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});

const hostJob = async (id: string) => (await http(ah, 'GET', `/api/jobs/${id}`)).json();

test('desktop: a job of any kind is edited in place (what the form shows changes, the rest is kept); a new one asks you first; Cancel asks', { skip, timeout: 120_000 }, async () => {
  const target = (await windows(ah)).find((w) => w.agent === 'claude' && w.title === 'Implement') ?? (await launch(ah, 'claude', ah.project, 'Implement'));
  const made = await http(ah, 'POST', '/api/jobs', { body: { name: 'Morning sync', action: { kind: 'send', target: target.uid, text: 'Pull main and rerun the checks.' }, trigger: { kind: 'cron', expr: '30 9 * * 1-5', tz: 'UTC' }, policy: { retries: 2, concurrencyKey: 'sync' } } });
  assert.equal(made.status, 201, made.body);
  const { id } = made.json();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#jobs`, { waitUntil: 'networkidle' });

  // At rest a row says its name, when it runs and what's next, in words; its actions come with the pointer.
  const row = page.locator('.job-row', { hasText: 'Morning sync' });
  assert.match(await row.innerText(), /Weekdays at 9:30/);
  assert.ok(!(await page.locator('.jobs-list').innerText()).includes('* *'), 'no cron on the page');
  const acts = row.locator('.job-acts');
  await page.mouse.move(0, 0);
  assert.equal(await acts.evaluate((e) => getComputedStyle(e).opacity), '0');
  await row.hover();
  assert.equal(await acts.evaluate((e) => getComputedStyle(e).opacity), '1');

  // Edit, from the row's menu (a right click): the form as the job is.
  const choose = async (item: string) => {
    await row.click({ button: 'right' });
    await page.getByRole('menu', { name: 'Morning sync' }).getByRole('menuitem', { name: item }).click();
  };
  await choose('Edit…');
  const editor = page.getByRole('dialog', { name: 'Edit job' });
  await editor.waitFor();
  assert.equal(await editor.getByLabel('Does').inputValue(), 'send');
  assert.equal(await editor.getByLabel('Session', { exact: true }).inputValue(), target.uid);
  assert.equal(await editor.getByLabel('Message', { exact: true }).inputValue(), 'Pull main and rerun the checks.');
  assert.equal(await editor.getByLabel('When', { exact: true }).inputValue(), 'weekdays');
  assert.equal(await editor.getByLabel('Time', { exact: true }).inputValue(), '09:30');
  assert.equal(await editor.getByLabel('Retries', { exact: true }).inputValue(), '2');
  await shot(page, 'jobs-4-edit.png');
  await editor.getByLabel('Message', { exact: true }).fill('Pull main, rerun the checks, report.');
  await editor.getByLabel('Time', { exact: true }).fill('08:45');
  await editor.getByRole('button', { name: 'Save' }).click();
  await editor.waitFor({ state: 'detached' });
  await page.locator('.toast', { hasText: 'Saved “Morning sync”' }).waitFor();
  const saved = await hostJob(id);
  assert.deepEqual(saved.action, { kind: 'send', target: target.uid, text: 'Pull main, rerun the checks, report.' });
  assert.deepEqual(saved.trigger, { kind: 'cron', expr: '45 8 * * 1-5', tz: 'UTC' });
  assert.equal(saved.policy.retries, 2);
  assert.equal(saved.policy.concurrencyKey, 'sync', "kept: the form doesn't show it");

  // New: ask me first, then message a session, only when I run it.
  await page.getByRole('button', { name: 'New job' }).click();
  const fresh = page.getByRole('dialog', { name: 'New job' });
  await fresh.getByLabel('Does').selectOption('decide');
  await fresh.getByLabel('What to ask you').fill('Ship the release?');
  await fresh.getByLabel('More about it').fill('The checks are green.');
  await fresh.getByLabel('If you go ahead').selectOption('send');
  await fresh.getByLabel('When', { exact: true }).selectOption('manual');
  await fresh.getByRole('status').filter({ hasText: 'Choose a session to message.' }).waitFor();
  assert.ok(await fresh.getByRole('button', { name: 'Schedule' }).isDisabled(), "not while something's missing");
  await fresh.getByLabel('Session', { exact: true }).selectOption(target.uid);
  await fresh.getByLabel('Message', { exact: true }).fill('Tag it and push.');
  await shot(page, 'jobs-5-new-decide.png');
  await fresh.getByRole('button', { name: 'Schedule' }).click();
  await page.locator('.toast', { hasText: 'Added “Ship the release?”' }).waitFor();
  const asked = ((await http(ah, 'GET', '/api/jobs')).json().jobs as Array<{ name: string; action: unknown; trigger: unknown }>).find((j) => j.name === 'Ship the release?')!;
  assert.deepEqual(asked.action, { kind: 'decide', title: 'Ship the release?', body: 'The checks are green.', then: { kind: 'send', target: target.uid, text: 'Tag it and push.' } });
  assert.deepEqual(asked.trigger, { kind: 'manual' });

  // On the row, P pauses and resumes it.
  await row.locator('.job-open').focus();
  await page.keyboard.press('p');
  await until(async () => (await hostJob(id)).state === 'paused', 5000, 'paused by its key');
  await row.getByText('Paused').waitFor();
  await page.keyboard.press('p');
  await until(async () => (await hostJob(id)).state === 'scheduled', 5000, 'resumed by its key');
  await row.getByText('Paused').waitFor({ state: 'detached' });

  // Cancel asks first: Keep it leaves it scheduled. The key asks as the menu does.
  await row.locator('.job-open').focus();
  await page.keyboard.press('Delete');
  const ask = page.getByRole('dialog').filter({ hasText: 'Cancel “Morning sync”?' });
  await ask.getByText("It won't run again").waitFor();
  await ask.getByRole('button', { name: 'Keep it' }).click();
  assert.equal((await hostJob(id)).state, 'scheduled');
  await choose('Cancel job…');
  await ask.getByRole('button', { name: 'Cancel job' }).click();
  await until(async () => (await hostJob(id)).state === 'cancelled', 5000, 'cancelled');
  // What's over is out of the way until asked for.
  await row.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: /^Finished/ }).click();
  await row.getByText('Cancelled').waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a decision's long text reads in full on Show all", { skip, timeout: 60_000 }, async () => {
  const body = `${'The reviewer went through every file. '.repeat(30)}THE END.`;
  const job = (await http(ah, 'POST', '/api/jobs', { body: { name: 'Long read', action: { kind: 'decide', title: 'Read all of this?', body }, trigger: { kind: 'manual' } } })).json();
  await http(ah, 'POST', `/api/jobs/${job.id}/run`);
  await until(async () => (await http(ah, 'GET', '/api/state')).json().jobs?.waiting?.some((w: { name: string }) => w.name === 'Long read'), 10000, 'decision waiting');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  const card = page.locator('.card-decision', { hasText: 'Read all of this?' });
  await card.waitFor();
  assert.ok(!(await card.innerText()).includes('THE END.'), 'cut at first');
  await card.getByRole('button', { name: 'Show all' }).click();
  assert.ok((await card.locator('.decision-body').innerText()).includes('THE END.'), 'all of it');
  await shot(page, 'jobs-6-decision-all.png');
  await card.getByRole('button', { name: 'Show less' }).click();
  assert.ok(!(await card.innerText()).includes('THE END.'));
  // That moved it: it ends something, so it's pressed once it stands there.
  await pressed(card.getByRole('button', { name: 'Stop here' }));
  await card.waitFor({ state: 'detached' });
  await ctx.close();
});

for (const width of [320, 390]) {
  test(`phone ${width}: a job's row keeps its name; what it does is in its menu; the editor fits the screen`, { skip, timeout: 60_000 }, async () => {
    await http(ah, 'POST', '/api/jobs', { body: { name: 'Weekly dependency upgrade and changelog', action: { kind: 'decide', title: 'Upgrade?' }, trigger: { kind: 'cron', expr: '0 9 * * 1-5', tz: 'UTC' } } });
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#jobs`, { waitUntil: 'networkidle' });
    const row = page.locator('.job-row', { hasText: 'Weekly dependency upgrade' }).first();
    await row.waitFor();
    assert.ok(await page.evaluate(() => document.scrollingElement!.scrollWidth <= document.documentElement.clientWidth + 1), 'no sideways scroll');
    const name = await row.locator('.name').boundingBox();
    const box = await row.boundingBox();
    assert.ok(name && box && name.width >= box.width * 0.5, `the name has the row (${name?.width} of ${box?.width})`);
    await shot(page, `jobs-phone-${width}.png`);
    await row.getByRole('button', { name: 'Weekly dependency upgrade and changelog: more' }).click();
    const menu = page.getByRole('menu', { name: 'Weekly dependency upgrade and changelog' });
    for (const item of ['Run now', 'Pause', 'Edit…', 'Cancel job…']) await menu.getByRole('menuitem', { name: item }).waitFor();
    assert.ok(await menu.getByRole('menuitem', { name: 'Cancel job…' }).evaluate((el) => el.previousElementSibling?.getAttribute('role') === 'separator'), "what can't be undone stands after a line");
    await shot(page, `jobs-phone-${width}-menu.png`);
    await menu.getByRole('menuitem', { name: 'Edit…' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit job' });
    await editor.waitFor();
    const d = await editor.boundingBox();
    assert.ok(d && d.x >= 0 && d.x + d.width <= width + 1, `the editor on the screen (${d?.x}, ${d?.width})`);
    await editor.getByRole('button', { name: 'Save' }).scrollIntoViewIfNeeded();
    assert.ok(await editor.getByRole('button', { name: 'Save' }).isVisible());
    await shot(page, `jobs-phone-${width}-edit.png`);
    await editor.getByRole('button', { name: 'Close' }).click();
    await editor.waitFor({ state: 'detached' });
    // What a new job is asked is the sheet's one big field, with no word beside it (a screen reader hears its name).
    await page.getByRole('button', { name: 'New job' }).click();
    const fresh = page.getByRole('dialog', { name: 'New job' });
    const ask = await fresh.getByRole('textbox', { name: 'What to ask' }).boundingBox();
    assert.ok(ask && ask.height >= 88 && ask.width >= width - 40, `the field has the sheet's width (${ask?.width} of ${width}, ${ask?.height} high)`);
    assert.equal(await fresh.getByText('Ask', { exact: true }).isVisible(), false);
    await shot(page, `jobs-phone-${width}-new.png`);
    await ctx.close();
  });
}

test("iPad: a long job's name has two lines, a short one its one", { skip, timeout: 60_000 }, async () => {
  const long = 'Fix the invoice renderer timing out for customers with more than a thousand lines, and measure what that saves';
  for (const name of [long, 'Tea']) await http(ah, 'POST', '/api/jobs', { body: { name, action: { kind: 'decide', title: 'Go?' }, trigger: { kind: 'cron', expr: '0 9 * * 1-5', tz: 'UTC' } } });
  const ctx = await browser.newContext({ ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#jobs`, { waitUntil: 'networkidle' });
  const lines = (name: string) => page.locator('.job-row .name', { hasText: name }).first().evaluate((el) => Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)));
  await page.locator('.job-row', { hasText: long }).first().waitFor();
  assert.deepEqual([await lines(long), await lines('Tea')], [2, 1]);
  await ctx.close();
});

test('Jobs: loading says nothing for a beat, then its shape; a failed load says so with Retry; none yet is an empty state with New job', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  let fail = true;
  await page.route('**/api/jobs', (r) => (r.request().method() === 'GET' && fail ? r.fulfill({ status: 500, json: { error: 'the jobs store is busy' } }) : r.fallback()));
  await page.goto(`http://localhost:${ah.port}/#jobs`, { waitUntil: 'networkidle' });
  const banner = page.getByRole('alert').filter({ hasText: 'the jobs store is busy' });
  await banner.waitFor();
  fail = false;
  await banner.getByRole('button', { name: 'Retry' }).click();
  await banner.waitFor({ state: 'detached' });
  await page.locator('.job-row').first().waitFor();
  await ctx.close();
});

test("Send later: a session's menu schedules a message to it for a time you pick; it shows in Jobs as a send job", { skip, timeout: 120_000 }, async () => {
  const impl = await launch(ah, 'claude', ah.project, 'Later target');
  await say(ah, impl.uid, 'Ready');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  // It has nothing to say, so the Inbox keeps it behind its "quiet" line; the sidebar lists it by name.
  await page.locator('.side-session', { hasText: 'Later target' }).click();
  await page.locator('.term, .gui').first().waitFor();
  await page.getByRole('button', { name: 'More' }).first().click();
  await openLevel(page, 'More');
  await page.getByRole('menuitem', { name: 'Send later…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Send later' });
  await dialog.getByLabel('Message').fill('Pull main and rerun the checks.');
  await shot(page, 'send-later.png');
  await dialog.getByRole('radio', { name: 'In an hour' }).click();
  await dialog.getByRole('button', { name: 'Schedule' }).click();
  await dialog.waitFor({ state: 'detached' });
  const job = (await (await http(ah, 'GET', '/api/jobs')).json()).jobs.find((j: { name: string }) => j.name.startsWith('Send to Later target'));
  assert.ok(job, 'the send job exists');
  assert.deepEqual(job.action, { kind: 'send', target: impl.uid, text: 'Pull main and rerun the checks.' });
  assert.equal(job.trigger.kind, 'at');
  assert.ok(Math.abs(job.trigger.at - (Date.now() / 1000 + 3600)) < 120);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a run ah can’t tell how it went says why, with both answers beside it, on a computer and a phone', { skip, timeout: 90_000 }, async () => {
  const { uid } = await launch(ah, 'claude', ah.project, 'Harbour tables');
  const ids = await Promise.all(['Nightly checks of the harbour and tide tables', 'Docs'].map(async (name) => (await http(ah, 'POST', '/api/jobs', { body: { name, action: { kind: 'send', target: uid, text: `SLOW 500 STOPPED ${name}` }, trigger: { kind: 'manual' } } })).json().id as string));
  for (const id of ids) await http(ah, 'POST', `/api/jobs/${id}/run`);
  await until(async () => (await http(ah, 'GET', '/api/state')).json().jobs?.uncertain?.length === 2, 40_000, 'both not sure');
  for (const [name, options] of [['desk', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 15']]] as const) {
    const ctx = await browser.newContext(options);
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#jobs`, { waitUntil: 'networkidle' });
    const row = page.locator('.job-unsure', { hasText: name === 'desk' ? 'Docs' : 'Nightly checks' });
    await row.waitFor();
    assert.match(await row.innerText(), /Its turn was stopped before it was done \(check the session, then send again or leave it\)\./);
    await shot(page, `jobs-unsure-${name}.png`);
    const [words, ...answers] = await Promise.all([row.locator('.grow'), row.getByRole('button', { name: 'Send again' }), row.getByRole('button', { name: 'Leave it' })].map(async (l) => (await l.boundingBox())!));
    assert.ok(words.width > 200, `room for the words: ${words.width}`);
    const width = page.viewportSize()!.width;
    for (const b of answers) assert.ok(b.x >= 0 && b.x + b.width <= width, 'whole on the screen');
    await row.getByRole('button', { name: 'Leave it' }).click();
    await row.waitFor({ state: 'detached' });
    await ctx.close();
  }
});

test('an answer that’s to another message too says so under it, on a computer and a phone', { skip, timeout: 90_000 }, async () => {
  const { uid } = await launch(ah, 'claude', ah.project, 'Tide tables');
  const { id } = (await http(ah, 'POST', '/api/jobs', { body: { name: 'Check the tide tables', action: { kind: 'send', target: uid, text: 'SLOW 300 JOINED Check every tide table against the harbour master’s own' }, trigger: { kind: 'manual' } } })).json();
  await http(ah, 'POST', `/api/jobs/${id}/run`);
  await until(async () => (await http(ah, 'GET', `/api/jobs/${id}`)).json().runs[0]?.state === 'succeeded', 40_000, 'done');
  for (const [name, options] of [['desk', { viewport: { width: 1440, height: 900 } }], ['phone', devices['iPhone 15']]] as const) {
    const ctx = await browser.newContext(options);
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#jobs`, { waitUntil: 'networkidle' });
    const over = page.locator('.jobs-over');
    if ((await over.count()) && (await over.getAttribute('aria-expanded')) === 'false') await over.click();
    await page.locator('.job-open', { hasText: 'Check the tide tables' }).click();
    const says = page.locator('.job-run-shared');
    await says.waitFor();
    assert.equal(await says.innerText(), 'Answered together with another message');
    await shot(page, `jobs-shared-${name}.png`);
    assert.ok(await says.evaluate((e) => e.scrollWidth <= e.clientWidth), 'whole, not cut');
    await ctx.close();
  }
});
