// "Copy details" where something failed, in the real page: a send the host answers 500
// with words that must never be copied (a path, a name), the button on its toast and on
// the not-sent outline, and a long reason's button inside the notice Details opens.
// Chromium, Firefox and WebKit: the copy must land in each (Chromium's real clipboard;
// the others' writeText captured, as their headless clipboard can't be granted).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { firefox, webkit, type Browser, type Page } from 'playwright-core';
import { chrome, reviewHost, type ReviewHost } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const skip = chrome ? false : 'no Chromium';
let host: ReviewHost;
const others = new Map<string, Browser>();

before(async () => {
  if (skip) return;
  host = await reviewHost(undefined, { agent: true });
  for (const [name, type, path] of [['Firefox', firefox, process.env.AH_FIREFOX || firefox.executablePath()], ['WebKit', webkit, process.env.AH_WEBKIT || webkit.executablePath()]] as const)
    if (path && existsSync(path)) others.set(name, withoutWorker(await type.launch({ executablePath: path })));
});

after(async () => {
  for (const b of others.values()) await b.close();
  if (host) await host.stop();
});

/** What the copy landed as: the real clipboard in Chromium, the captured write elsewhere. */
const copiedText = (page: Page, real: boolean) =>
  page.evaluate((real) => (real ? navigator.clipboard.readText() : (window as unknown as { __copied?: string }).__copied ?? ''), real);

for (const name of ['Chromium', 'Firefox', 'WebKit']) {
  test(`${name}: a 500 send: Copy details on the toast and the outline, and nothing of the host's words in it`, { skip, timeout: 120_000 }, async (t) => {
    if (name !== 'Chromium' && !others.has(name)) return t.skip(`no ${name}`);
    const real = name === 'Chromium';
    const { ctx, page, errors } = await host.open(
      { viewport: { width: 1280, height: 900 }, ...(real ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}) },
      host.agentUid!,
      'light',
      real ? undefined : others.get(name),
    );
    page.setDefaultTimeout(15_000);
    if (!real) {
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (t: string) => { (window as unknown as { __copied?: string }).__copied = t; },
            readText: async () => (window as unknown as { __copied?: string }).__copied ?? '',
          },
        });
      });
    }
    let answer = { status: 503, json: { error: "Can't reach studio: /home/sam/secret broke", code: 'host_unavailable' } };
    await page.route('**/api/sessions/*/send', (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.json) }) : route.continue(),
    );
    const box = page.getByRole('form', { name: 'Message composer' });
    const input = box.getByRole('textbox', { name: 'Message', exact: true });
    await input.waitFor();
    await input.fill('words that must not be copied either');
    await input.press('Enter');

    const toast = page.locator('.toast.error', { hasText: "Couldn't send" });
    await toast.waitFor();
    const copy = toast.getByRole('button', { name: 'Copy details' });
    await copy.waitFor();
    // Nothing moves when it says Copied: the button keeps its width, the toast its height.
    const beforeBox = await copy.boundingBox();
    const toastBefore = await toast.boundingBox();
    await copy.click();
    await toast.getByRole('button', { name: 'Copied' }).waitFor();
    const afterBox = await toast.getByRole('button', { name: 'Copied' }).boundingBox();
    const toastAfter = await toast.boundingBox();
    assert.ok(Math.abs(beforeBox!.width - afterBox!.width) <= 1, `button width ${beforeBox!.width} -> ${afterBox!.width}`);
    assert.ok(Math.abs(toastBefore!.height - toastAfter!.height) <= 1, `toast height ${toastBefore!.height} -> ${toastAfter!.height}`);
    const copied = await copiedText(page, real);
    assert.match(copied, /^Agent House: a message couldn't go\nWhen: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\nCode: host_unavailable \(503\)$/m);
    for (const leak of ['studio', '/home/', 'secret', 'words that must not', 'Where:'])
      assert.ok(!copied.includes(leak), `${leak} leaked into:\n${copied}`);
    // The toast stands: copying didn't put it away.
    assert.equal(await toast.count(), 1);

    // The outline keeps the refusal, so its own button copies the same block.
    const outline = page.locator('.msg.user.not-sent');
    await outline.waitFor();
    await outline.getByRole('button', { name: 'Copy details' }).click();
    await outline.getByRole('button', { name: 'Copied' }).waitFor();
    assert.match(await copiedText(page, real), /Code: host_unavailable \(503\)/);

    // A long reason: the toast's one action is Details, and the button is inside it.
    // Its time is the failure's, however long Details stands before it's opened.
    answer = { status: 500, json: { error: `it broke at /home/sam/secret\n${'output '.repeat(40)}`, code: 'internal' } };
    await input.fill('again');
    const failedAt = Date.now();
    await input.press('Enter');
    const long = page.locator('.toast.error', { hasText: "Couldn't send" }).last();
    await long.getByRole('button', { name: 'Details' }).waitFor();
    await page.waitForTimeout(2600);
    await long.getByRole('button', { name: 'Details' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    assert.equal(await long.getByRole('button', { name: 'Copy details' }).count(), 0, 'not on the toast itself');
    await dialog.locator('button.btn.ghost', { hasText: 'Copy details' }).click();
    await dialog.locator('button.btn.ghost', { hasText: 'Copied' }).waitFor();
    const copiedLong = await copiedText(page, real);
    assert.ok(copiedLong.includes('Code: internal (500)'), copiedLong);
    assert.ok(!copiedLong.includes('/home/') && !copiedLong.includes('output'), copiedLong);
    const when = /When: (.+) UTC/.exec(copiedLong)?.[1];
    const copiedAt = Date.parse(`${when!.replace(' ', 'T')}Z`);
    assert.ok(copiedAt >= failedAt - 1000 && copiedAt <= failedAt + 2000, `copied time ${when} is the failure's, not Details-open's (${new Date(failedAt).toISOString()})`);
    await dialog.getByRole('button', { name: 'OK' }).click();

    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('a refusal with a reason explains itself: no Copy details', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 900 } }, host.agentUid!);
  page.setDefaultTimeout(15_000);
  await page.route('**/api/sessions/*/send', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'that message is no longer queued', code: 'queue_item_gone' }) })
      : route.continue(),
  );
  const input = page.getByRole('form', { name: 'Message composer' }).getByRole('textbox', { name: 'Message', exact: true });
  await input.waitFor();
  await input.fill('refused plainly');
  await input.press('Enter');
  const toast = page.locator('.toast.error', { hasText: "Couldn't send" });
  await toast.waitFor();
  await page.waitForTimeout(1000); // Long enough for a late button to have attached.
  assert.equal(await page.getByRole('button', { name: 'Copy details' }).count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('"Can\'t reach" has no Copy details in this version, and nothing jumps there', { skip, timeout: 90_000 }, async () => {
  const { ctx, page, errors } = await host.open({ viewport: { width: 1280, height: 900 } }, 'inbox');
  page.setDefaultTimeout(15_000);
  await page.locator('.page-title').waitFor();
  await ctx.route('**/api/auth/status', (route) => route.abort());
  await page.reload();
  await page.getByRole('heading', { name: /Can.t reach/ }).waitFor();
  const again = page.getByRole('button', { name: 'Try again' });
  const beforeY = (await again.boundingBox())!.y;
  await page.waitForTimeout(1500);
  assert.equal(await page.getByRole('button', { name: 'Copy details' }).count(), 0);
  assert.ok(Math.abs((await again.boundingBox())!.y - beforeY) <= 1, 'Try again stands still');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const width of [390, 320]) {
  test(`phone ${width}: the not-sent row's old controls keep their line, the cross with them`, { skip, timeout: 90_000 }, async () => {
    const { ctx, page, errors } = await host.open({ viewport: { width, height: 844 } }, host.agentUid!);
    page.setDefaultTimeout(15_000);
    await page.route('**/api/sessions/*/send', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: "Can't reach studio", code: 'host_unavailable' }) })
        : route.continue(),
    );
    const input = page.getByRole('form', { name: 'Message composer' }).getByRole('textbox', { name: 'Message', exact: true });
    await input.waitFor();
    await input.fill('phone words');
    await input.press('Enter');
    const acts = page.locator('.not-sent-acts');
    await acts.waitFor();
    await acts.getByRole('button', { name: 'Copy details' }).waitFor();
    const y = async (name: string) => (await acts.getByRole('button', { name }).boundingBox())!.y;
    const [again, change, copy, cross] = [await y('Send again'), await y('Change it'), await y('Copy details'), await y('Delete unsent message')];
    assert.ok(Math.abs(again - change) <= 2 && Math.abs(again - cross) <= 2, `old controls one line at ${width}: again ${again}, change ${change}, cross ${cross}`);
    assert.ok(copy >= again - 2, `Copy details on their line or under it at ${width}: copy ${copy}, again ${again}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}
