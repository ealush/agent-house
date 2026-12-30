// Undo for what was just deleted: a finding, a Space's task. The host deletes at once and puts back
// the very same one; a page that goes leaves it deleted. Real page, a disposable host, a stand-in
// GitHub (test/ui/reviewHost.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { http } from '../helpers.ts';
import { asOlderHost } from './olderHost.ts';
import { chrome, reviewHost, shotsDir, type ReviewHost } from './reviewHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_UNDO_SHOTS');
const WIDE = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
let host: ReviewHost;

before(async () => {
  if (skip) return;
  host = await reviewHost();
  assert.equal((await http(host.ah, 'POST', '/api/spaces', { body: { name: 'Harbour' } })).status, 201);
});

after(async () => {
  if (host) await host.stop();
});

const findingsAt = () => `/api/review/stacks/${host.stackId}/findings`;
const findings = async () => (await http(host.ah, 'GET', findingsAt())).json() as { id: number; title: string }[];
const tasks = async () => (await http(host.ah, 'GET', '/api/fleet/tasks')).json().tasks as { id: string; title: string }[];
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.locator('.toast').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
const undo = (page: Page, text: string) => page.locator('.toast', { hasText: text }).getByRole('button', { name: 'Undo' });

/** Three findings on the second layer, none left from before. */
async function three() {
  for (const f of await findings()) await http(host.ah, 'DELETE', `${findingsAt()}/${f.id}`);
  for (const title of ['First', 'Second', 'Third']) {
    const made = await http(host.ah, 'POST', findingsAt(), { body: { ownerPr: 2, title, body: `Why: ${title}`, severity: 'should', path: 'c.ts', lineStart: 1 } });
    assert.equal(made.status, 200, made.body);
  }
  return findings();
}

/** The layer's findings on the page, and the second one's Remove in view. */
async function atFindings(options: typeof WIDE | typeof PHONE) {
  const { ctx, page, errors } = await host.open(options, `review/${host.stackId}/2`);
  page.setDefaultTimeout(10_000);
  if (options === PHONE) await page.getByRole('tab', { name: /^Overview/ }).tap();
  else await page.getByRole('button', { name: /open finding/ }).click();
  const row = (title: string) => page.locator('.finding').filter({ has: page.locator('.finding-title', { hasText: title }) });
  await row('Second').locator('.finding-title').click();
  return { ctx, page, errors, row, remove: row('Second').getByRole('button', { name: 'Remove', exact: true }) };
}

for (const [name, options] of [['desktop', WIDE], ['phone', PHONE]] as const)
  test(`${name}: a removed finding comes back by Undo, the same one in the same place`, { skip, timeout: 60_000 }, async () => {
    const was = await three();
    const { ctx, page, errors, row, remove } = await atFindings(options);
    await remove.click();
    await row('Second').waitFor({ state: 'detached' });
    assert.deepEqual((await findings()).map((f) => f.title), ['First', 'Third'], 'deleted on the host already');
    await undo(page, 'Finding removed').waitFor();
    await shot(page, `finding-${name}`);
    // At twice the text size, all of it is still on the screen.
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    const button = (await undo(page, 'Finding removed').boundingBox())!;
    const toast = (await page.locator('.toast', { hasText: 'Finding removed' }).boundingBox())!;
    assert.ok(toast.x >= 0 && toast.y >= 0 && toast.x + toast.width <= options.viewport.width && toast.y + toast.height <= options.viewport.height, JSON.stringify(toast));
    assert.ok(button.x + button.width <= toast.x + toast.width && button.y + button.height <= toast.y + toast.height, 'Undo is inside it');
    await shot(page, `finding-${name}-large`);
    await undo(page, 'Finding removed').click();
    await row('Second').waitFor();
    assert.deepEqual(await page.locator('.finding-title').allInnerTexts(), ['First', 'Second', 'Third']);
    assert.deepEqual(await findings(), was, 'every field, its number included');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

test('a page closed before Undo leaves the finding deleted, and one that cannot be put back says so', { skip, timeout: 60_000 }, async () => {
  await three();
  const { ctx, page, row, remove } = await atFindings(WIDE);
  await remove.click();
  await undo(page, 'Finding removed').waitFor();
  await ctx.setOffline(true);
  await undo(page, 'Finding removed').click();
  await page.locator('.toast.error', { hasText: "Couldn't put it back" }).waitFor();
  assert.equal(await row('Second').count(), 0);
  await ctx.close();
  assert.deepEqual((await findings()).map((f) => f.title), ['First', 'Third']);
});

test('the keyboard: Undo has the focus, waits while it does, and Enter puts it back', { skip, timeout: 60_000 }, async () => {
  const was = await three();
  const { ctx, page, row, remove } = await atFindings(WIDE);
  await remove.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-announce="status"]')].some((e) => /Finding removed\. You can undo it\./.test(e.textContent ?? '')));
  await undo(page, 'Finding removed').waitFor();
  await page.waitForFunction(() => document.activeElement?.matches('.toast-undo'));
  await page.waitForTimeout(6500); // Longer than an Undo stays by itself.
  await page.keyboard.press('Enter');
  await row('Second').waitFor();
  assert.deepEqual(await findings(), was);
  await ctx.close();
});

/** Harbour's tasks, open. */
async function atTasks(page: Page) {
  page.setDefaultTimeout(10_000);
  await page.locator('.title-pick').click();
  await page.getByRole('menuitemradio', { name: 'Harbour' }).click();
  await page.getByRole('button', { name: 'Harbour Space' }).click();
  await page.getByRole('menuitem', { name: 'Tasks' }).click();
  return page.locator('dialog.space-tool-sheet[open]');
}

test('a deleted task comes back by Undo, the same one in the same place', { skip, timeout: 60_000 }, async () => {
  for (const title of ['One', 'Two', 'Three']) assert.ok((await http(host.ah, 'POST', '/api/fleet/tasks', { body: { title, space: 'Harbour', description: `About ${title}` } })).status < 300);
  const was = await tasks();
  const { ctx, page, errors } = await host.open(WIDE, 'inbox');
  const sheet = await atTasks(page);
  const names = () => sheet.locator('.space-task-row .name').allInnerTexts();
  await sheet.locator('.space-task-row', { hasText: 'Two' }).waitFor();
  const order = await names();
  await sheet.getByRole('button', { name: 'Two: To do' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await sheet.locator('.space-task-row', { hasText: 'Two' }).waitFor({ state: 'detached' });
  assert.equal((await tasks()).length, was.length - 1);
  await undo(page, 'Task deleted').waitFor();
  await shot(page, 'task');
  await undo(page, 'Task deleted').click();
  await sheet.locator('.space-task-row', { hasText: 'Two' }).waitFor();
  assert.deepEqual(await names(), order);
  assert.deepEqual(await tasks(), was, 'every field, its id and times included');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('an older host, which cannot put it back: deleted as ever, and nothing offers Undo', { skip, timeout: 60_000 }, async () => {
  await three();
  await http(host.ah, 'POST', '/api/fleet/tasks', { body: { title: 'Older', space: 'Harbour' } });
  const { ctx, page, errors } = await host.open(WIDE, 'inbox');
  await asOlderHost(page, 'undoDelete');
  const said: string[] = [];
  await page.exposeFunction('heard', (text: string) => void said.push(text));
  await page.addInitScript(() => new MutationObserver(() => document.querySelectorAll('.toast, [data-announce]').forEach((e) => e.textContent && (window as any).heard(e.textContent))).observe(document, { subtree: true, childList: true, characterData: true }));
  await page.reload();
  const sheet = await atTasks(page);
  await sheet.getByRole('button', { name: 'Older: To do' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await sheet.locator('.space-task-row', { hasText: 'Older' }).waitFor({ state: 'detached' });
  await page.goto(`http://localhost:${host.ah.port}/#review/${host.stackId}/2`);
  await page.reload();
  await page.getByRole('button', { name: /open finding/ }).click();
  const row = page.locator('.finding', { hasText: 'Second' });
  await row.locator('.finding-title').click();
  await row.getByRole('button', { name: 'Remove', exact: true }).click();
  await row.waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  assert.deepEqual(said.filter((t) => /undo|deleted|removed/i.test(t)), []);
  assert.deepEqual((await findings()).map((f) => f.title), ['First', 'Third']);
  assert.ok(!(await tasks()).some((t) => t.title === 'Older'));
  assert.deepEqual(errors, []);
  await page.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});

test('the host: put back once, and only what was just deleted', { skip, timeout: 30_000 }, async () => {
  const [first] = await three();
  const at = `${findingsAt()}/${first.id}`;
  assert.equal((await http(host.ah, 'POST', `${at}/restore`)).status, 404, 'not deleted');
  await http(host.ah, 'DELETE', at);
  const both = await Promise.all([http(host.ah, 'POST', `${at}/restore`), http(host.ah, 'POST', `${at}/restore`)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 404]);
  assert.equal((await findings()).filter((f) => f.id === first.id).length, 1);
  assert.equal((await http(host.ah, 'POST', '/api/fleet/tasks/tk-00000000/restore')).status, 404);
});
