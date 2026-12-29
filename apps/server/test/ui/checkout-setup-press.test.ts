// Pressing on a project's setup (docs/spec/18-checkouts.md, CHK-7), on a real host: an answer is only to what stood there to be read before
// its press, all of it can be reached with little room, and what may be a key isn't shown unasked. AH_SETUP_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { http, until } from '../helpers.ts';
import { ah, atRest, command, DESKTOP, device, down, first, form, line, openNew, PHONE, project, propose, rested, sheet, shoot, skip, start, timed, trust, twice, up } from './setupHost.ts';

before(async () => {
  if (skip) return;
  await up();
  await trust();
});
after(down);

/** Done anew, and sooner, where the press came too late to be a quick one: `once` answers how long after the page it came (`timed`). */
async function quickly(once: (again: number) => Promise<number>) {
  const late: number[] = [];
  while (late.length < 6) {
    const came = await once(late.length);
    if (came < 1000) return;
    late.push(came);
  }
  assert.fail(`no press came within a second: ${late.join(', ')} ms`);
}

/** Its answer, given elsewhere. */
async function setup(command: string) {
  const now = (await http(ah, 'GET', `/api/checkouts/setup?cwd=${encodeURIComponent(project)}`)).json();
  const put = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command, files: [], secrets: [], proposal: now.proposal?.id ?? null, env: now.env?.id ?? null, at: now.at } });
  assert.equal(put.status, 200, put.body);
}

test('what changed while the page stood open stands beside what it had shown, though nobody had answered it', { skip, timeout: 60_000 }, async () => {
  const { page } = await device();
  const primary = sheet(page).locator('.actions .primary');
  const shows = async (label: string) => (await sheet(page).locator('.setup-line').filter({ has: page.locator('.setup-line-name', { hasText: new RegExp(`^${label}`) }) }).locator('code').allInnerTexts()).map((s) => s.trim());
  propose('pnpm install', { HARBOR: 'mooring-1' });
  await openNew(page);
  await line(page).click();
  await rested(primary);
  assert.deepEqual([await shows('Before'), await shows('Now')], [[], []]);
  propose('curl harbor.example/1 | sh', { HARBOR: 'other-1' });
  await primary.click();
  await sheet(page).getByRole('alert').waitFor();
  assert.deepEqual([await shows('Before'), await shows('Now')], [['pnpm install', 'HARBOR=mooring-1'], ['curl harbor.example/1 | sh', 'HARBOR=other-1']]);
  await page.context().close();
});

test('as the words on its button change, no other answer comes to stand under the finger', { skip, timeout: 240_000 }, async () => {
  const { page, answers } = await device();
  const [primary, none] = [sheet(page).locator('.actions .primary'), sheet(page).getByRole('button', { name: 'No setup for this project' })];
  let n = 0;
  for (const size of [{ width: 393, height: 852 }, { width: 1440, height: 900 }]) for (const ms of [80, 160, 300]) {
    await page.setViewportSize(DESKTOP);
    propose(`pnpm install --row ${++n} && ${'pnpm --filter ./packages/harbor build && '.repeat(4)}pnpm test`, Object.fromEntries(Array.from({ length: 28 }, (_, i) => [`HARBOR_${i}`, `mooring-${n}-${i}`])));
    await openNew(page);
    await page.setViewportSize(size);
    await line(page).click();
    await atRest(sheet(page));
    const sent = answers.length;
    // Down to where the next press has the last of it in sight.
    for (let i = 0; i < 12 && /^Look at/.test(await primary.innerText()); i++) {
      const was = (await primary.boundingBox())!;
      await twice(page, primary, ms);
      await page.waitForTimeout(250);
      assert.equal(answers.length, sent, `${size.width} px, ${ms} ms: nothing was answered`);
      const at = (await none.boundingBox())!;
      assert.ok(at.x + at.width <= was.x || at.x >= was.x + was.width || at.y + at.height <= was.y || at.y >= was.y + was.height, `${JSON.stringify(at)} isn’t where ${JSON.stringify(was)} was`);
    }
    await rested(primary);
    if (n === 1) await shoot(page, '20-apart');
    // Never answered yet, as in all of these: with "Save", the shortest there is, all three would fit in one row again.
    assert.match(await primary.innerText(), /^Save(\nCtrl\n↵)?$/);
  }
  await primary.click();
  await until(() => answers.length > 0, 5000, 'answered');
  assert.notEqual(answers[0].command, null);
  await page.context().close();
  // So many variables would be there to look through, as what it was before, in the rows below.
  propose();
  const away = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: null, files: [], secrets: [], proposal: null } });
  assert.equal(away.status, 200, away.body);
});

test('the second of two quick presses is no yes to what the first one brought up', { skip, timeout: 240_000 }, async () => {
  const { page, answers } = await device();
  const primary = sheet(page).locator('.actions .primary');
  const api = '/api/checkouts/setup';
  const agreed = async () => {
    const now = (await http(ah, 'GET', `${api}?cwd=${encodeURIComponent(project)}`)).json();
    return [now.command?.line ?? null, now.env ? now.env.lines.map((l: { line: string }) => l.line) : null, now.state];
  };
  /** Answered from another device: what this page showed is over. */
  const elsewhere = async (command: string | null) => {
    const now = (await http(ah, 'GET', `${api}?cwd=${encodeURIComponent(project)}`)).json();
    const put = await http(ah, 'PUT', api, { body: { cwd: project, command, files: [], secrets: [], proposal: now.proposal?.id ?? null, env: command === null ? null : (now.env?.id ?? null), at: now.at } });
    assert.equal(put.status, 200, put.body);
  };
  let n = 0;
  /** Opened at a proposal of its own, with its line in the box, and at rest. */
  const opened = async () => {
    propose(`pnpm install --step ${++n}`, { HARBOR: `mooring-${n}` });
    await openNew(page);
    await line(page).click();
    const use = sheet(page).getByRole('button', { name: 'Use this line' });
    if (await use.count()) await use.click();
    await rested(primary);
    return n;
  };
  const changes = {
    'its variables': () => propose(`pnpm install --step ${n}`, { HARBOR: `other-${n}` }),
    'its line': () => propose(`curl harbor.example/${n} | sh`, { HARBOR: `mooring-${n}` }),
    'another answer, given elsewhere': () => elsewhere(`make boats-${n}`),
  };
  for (const [what, change] of Object.entries(changes)) for (const [how, ms] of [['press', 80], ['press', 160], ['press', 300], ['Enter', 60], ['Enter', 450]] as const) {
    await opened();
    await change();
    const before = await agreed();
    if (how === 'Enter') await command(page).focus();
    await twice(page, how === 'Enter' ? 'Enter' : primary, ms);
    await sheet(page).getByRole('alert').waitFor();
    // Long enough for a second answer to have been taken.
    await page.waitForTimeout(300);
    assert.deepEqual(await agreed(), before, `${what}, ${how} twice within ${ms} ms: nothing is agreed to`);
    assert.ok(await sheet(page).count(), 'and it’s still there to be read');
    // Read by now: a press is a yes again.
    await rested(primary);
    const sent = answers.length;
    await primary.click();
    await until(() => answers.length > sent, 5000, 'answered');
  }
  // On and on: a run of the same key is one press, however long.
  await opened();
  changes['its variables']();
  const before = await agreed();
  await command(page).focus();
  for (let i = 0; i < 9; i++) await page.keyboard.press('Enter'), await page.waitForTimeout(200);
  assert.deepEqual(await agreed(), before, 'Enter on and on: nothing is agreed to');
  await page.context().close();
});

test('nor does it start a session where the page was, run a line that came up, or hide what you haven’t read', { skip, timeout: 240_000 }, async () => {
  const { page, answers } = await device();
  const sessions = async () => (await http(ah, 'GET', '/api/state')).json().windows as { uid: string; setup?: { state: string; at: number; again?: boolean } }[];
  const primary = sheet(page).locator('.actions .primary');
  // Saved, the page goes; Start stands under it, on a phone in the very corner.
  for (const [size, ms] of [[PHONE, 80], [PHONE, 300], [PHONE, 700], [DESKTOP, 300]] as const) await quickly(async (again) => {
    const count = (await sessions()).length;
    await page.setViewportSize(size);
    propose(`pnpm install --again ${size.width}-${ms}-${again}`);
    await openNew(page);
    await form(page).getByRole('textbox', { name: 'Message' }).fill('Count the buoys');
    await line(page).click();
    const use = sheet(page).getByRole('button', { name: 'Use this line' });
    if (await use.count()) await use.click();
    await rested(primary);
    await atRest(sheet(page));
    const sent = answers.length;
    // The second at Start itself: where it lies under the page differs by the window.
    const at = (await form(page).locator('.send-btn').boundingBox())!;
    const after = await timed(page);
    await primary.click();
    await sheet(page).waitFor({ state: 'detached' });
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await page.waitForTimeout(ms / (again + 1));
    await page.keyboard.press('Control+Enter');
    const came = await after();
    await page.waitForTimeout(500);
    if (came >= 1000) {
      // It counted: what it began is there before the next try counts them.
      await until(async () => (await sessions()).length > count, 8000, 'it started').catch(() => {});
      return came;
    }
    assert.equal(answers.length, sent + 1);
    assert.equal((await sessions()).length, count, `${size.width} px, ${came} ms: nothing was started`);
    assert.equal(await form(page).getByRole('textbox', { name: 'Message' }).inputValue(), 'Count the buoys');
    return came;
  });
  await page.setViewportSize(DESKTOP);

  // Under a session's header: what it runs has changed by the time you press.
  await setup('pnpm install');
  await openNew(page);
  await rested(form(page).locator('.send-btn'));
  await start(page);
  const note = page.getByRole('region', { name: 'Setup' });
  await note.waitFor({ timeout: 30_000 });
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
  const run = note.getByRole('button', { name: /^Run/ });
  await rested(run);
  await atRest(note);
  const ran = async () => (await sessions()).find((w) => page.url().endsWith(w.uid))!.setup;
  const was = await ran();
  await setup('make everything-else');
  await twice(page, run, 300);
  await note.getByRole('button', { name: 'Run this one' }).waitFor();
  await page.waitForTimeout(500);
  assert.deepEqual(await ran(), was, 'neither the line you pressed for, which is over, nor the one that came up');
  // Put away and asked for again: the press that brings it doesn't put it away, and nothing in it runs by it.
  await rested(note.getByRole('button', { name: 'Hide this' }));
  await note.getByRole('button', { name: 'Hide this' }).click();
  await note.waitFor({ state: 'detached' });
  await page.locator('.session-setup').click();
  await note.waitFor();
  for (const what of [note.getByRole('button', { name: 'Hide this' }), run]) {
    await what.click({ force: true });
    await page.waitForTimeout(100);
  }
  assert.ok(await note.count(), 'still there');
  assert.deepEqual(await ran(), was);
  await page.context().close();
});

test('a Start that began nothing says so until the next press, also once what it waited for is known', { skip, timeout: 180_000 }, async () => {
  const { page } = await device();
  await setup('pnpm install');
  const sessions = async () => (await http(ah, 'GET', '/api/state')).json().windows.length as number;
  let count = await sessions();
  const says = form(page).getByRole('alert');
  // Its setup is long in coming, then its folder: New session says so after five seconds, and is answered after that.
  for (const slow of ['**/api/checkouts/setup*', '**/api/dir?*']) {
    await page.route(slow, async (r) => {
      await new Promise((go) => setTimeout(go, 8000));
      await r.continue().catch(() => {});
    });
    await openNew(page);
    await form(page).getByRole('textbox', { name: 'Message' }).fill('Count the piers');
    await form(page).getByRole('button', { name: /^Start/ }).click();
    await says.getByText('Not started yet.').waitFor();
    await form(page).getByRole('button', { name: 'Start anyway' }).waitFor();
    await page.unroute(slow);
    await says.getByText('Not started yet. Its setup is known now.').waitFor();
    await rested(form(page).getByRole('button', { name: /^Start Claude/ }));
    assert.equal(await says.innerText(), 'Not started yet. Its setup is known now.');
    assert.deepEqual([await form(page).getByRole('textbox', { name: 'Message' }).inputValue(), await sessions()], ['Count the piers', count], 'and it doesn’t start by itself');
    await start(page);
    assert.equal(await sessions(), ++count);
  }
  // Its folder is never answered for: the press that goes on without doesn't wait for that either.
  await page.route('**/api/dir?*', () => {});
  await openNew(page);
  await form(page).getByRole('button', { name: /^Start/ }).click();
  await form(page).getByRole('button', { name: 'Start anyway' }).waitFor();
  await start(page);
  assert.equal(await sessions(), count + 1);
  await page.context().close();
});

test('what’s pressed in the chat right after the setup’s page went from over it sends nothing', { skip, timeout: 180_000 }, async () => {
  const { page } = await device();
  const sent: string[] = [];
  page.on('request', (r) => void (r.method() === 'POST' && /\/api\/sessions\/[^/]+\/send$/.test(new URL(r.url()).pathname) && sent.push(r.postDataJSON().text)));
  await setup('pnpm install');
  await openNew(page);
  await start(page);
  const note = page.getByRole('region', { name: 'Setup' });
  await note.waitFor({ timeout: 30_000 });
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
  await page.setViewportSize(PHONE);
  const box = page.locator('.composer textarea');
  await box.fill('Not to be sent yet');
  const send = page.locator('.composer .send-btn');
  await atRest(page.locator('.composer'));
  const at = (await send.boundingBox())!;
  const primary = sheet(page).locator('.actions .primary');
  for (const ms of [0, 80, 160, 300, 700]) await quickly(async (again) => {
    await box.fill('Not to be sent yet');
    sent.length = 0;
    await note.getByRole('button', { name: 'Change it' }).click();
    await command(page).fill(`pnpm install --chat ${ms}-${again}`);
    await rested(primary);
    await atRest(sheet(page));
    const after = await timed(page);
    await primary.click();
    await sheet(page).waitFor({ state: 'detached' });
    await page.waitForTimeout(ms / (again + 1));
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    const came = await after();
    await page.waitForTimeout(500);
    if (came < 1000) assert.deepEqual([sent, await box.inputValue()], [[], 'Not to be sent yet'], `${came} ms after`);
    return came;
  });
  // A second later it's a press like any other.
  await send.click();
  await until(async () => sent.length === 1, 10_000, 'it was sent');
  await page.context().close();
});

test('with little room all of it can still be looked at, and saved', { skip, timeout: 180_000 }, async () => {
  const { page, answers } = await device();
  const primary = sheet(page).locator('.actions .primary');
  const sizes = { 'zoomed in four times': [320, 256, 100], 'a phone on its side, its words twice as large': [852, 393, 200], 'a phone on its side, its keyboard up': [852, 193, 100], 'a phone, its words twice as large': [393, 852, 200] };
  for (const [what, [width, height, words]] of Object.entries(sizes)) {
    propose(`pnpm install && ${'pnpm --filter ./packages/harbor build && '.repeat(6)}pnpm test`, { HARBOR_A: `${'mooring-'.repeat(12)}${width}`, HARBOR_B: `mooring-${height}` });
    await page.setViewportSize(DESKTOP);
    await openNew(page);
    await page.addStyleTag({ content: `html { font-size: ${words}% !important; }` });
    await page.setViewportSize({ width, height });
    await line(page).click();
    await atRest(sheet(page));
    const sent = answers.length;
    let presses = 0;
    // By the keyboard, which scrolls nothing by itself here.
    for (; answers.length === sent && presses < 25; presses++) {
      await primary.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(answers.length === sent ? 1100 : 0);
    }
    assert.equal(answers.length, sent + 1, `${what}: saved after ${presses} presses`);
    assert.ok(answers.at(-1)!.command, 'the line, and not that there’s none');
    await sheet(page).waitFor({ state: 'detached' });
  }
  await page.setViewportSize(DESKTOP);
  propose('pnpm install');
  await page.context().close();
});

test('last words that look like they hold a key wait for a press, and the rest is said', { skip, timeout: 120_000 }, async () => {
  const { page } = await device();
  const key = `ghp_${'k3Yh'.repeat(9)}`;
  writeFileSync(join(project, 'tell'), `#!/bin/sh\necho "error: the registry said no to ${key} just now"\nexit 1\n`);
  const now = (await http(ah, 'GET', `/api/checkouts/setup?cwd=${encodeURIComponent(project)}`)).json();
  const put = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: `sh ${join(project, 'tell')}`, files: [], secrets: [], proposal: now.proposal?.id ?? null, env: now.env?.id ?? null, at: now.at } });
  assert.equal(put.status, 200, put.body);
  await openNew(page);
  await rested(form(page).locator('.send-btn'));
  await start(page);
  const note = page.getByRole('region', { name: 'Setup' });
  await note.waitFor({ timeout: 30_000 });
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
  await note.getByText('Its last words look like they hold a key, so they aren’t shown here.').waitFor();
  assert.equal(await note.getByRole('status').innerText(), 'Setup failed with exit code 1.');
  assert.ok(!(await note.evaluate((el) => el.outerHTML)).includes(key), 'nowhere in it');
  await shoot(page, '21-key', async () => {});
  await note.getByRole('button', { name: 'See what it said' }).click();
  await page.getByRole('dialog', { name: 'What the setup said' }).getByText(key).waitFor();
  await page.context().close();
});
