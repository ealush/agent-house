// Notes in the real page (web/NotesView.tsx, web/notes.ts) against a real host: written in
// the browser and kept on the host; a note from another device arrives on its own; two
// devices changing one note apart are both kept and the person chooses; a phone walks
// list → note → back. AH_UI_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type Page } from 'playwright-core';
import { cleanup, http, until } from '../helpers.ts';
import { launch, startBed, transcriptOf } from '../fake-agents.ts';
import { openLevel } from './menus.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_UI_SHOTS;

/** A phone has no sidebar: Notes is in the tab bar's More. */
async function openNotes(page: Page) {
  await page.locator('.tabbar').getByRole('button', { name: 'More', exact: true }).tap();
  await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: 'Notes' }).tap();
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'), null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, name) });
}

let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;

const hostNotes = async () => (await http(ah, 'GET', '/api/notes?since=0')).json().notes as Array<{ id: string; title: string; markdown: string; revision: number; deleted: boolean; project: { host: string; path: string } | null; exports: Array<{ path: string }>; sessions?: Array<{ uid: string; host: string; title: string; via: string }> }>;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  // The bed's own folder as the browsable root: its projects, and its uploads folder, so a note's pictures show.
  ah = await startBed({ files: { roots: [tmpdir()] } }, { AH_DIST: dist });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

test('desktop: a note written in the page is kept on the host; one from another device arrives; a conflict keeps both', { skip, timeout: 120_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });

  await page.locator('.nav-item', { hasText: 'Notes' }).click();
  await page.locator('h1.page-title', { hasText: 'Notes' }).waitFor();
  await page.getByText('No notes yet').waitFor();
  await shot(page, 'notes-1-empty.png');

  // With no notes the one New note is the empty page's own.
  assert.equal(await page.locator('.page-head').getByRole('button', { name: 'New note' }).count(), 0);
  await page.locator('.empty-state').getByRole('button', { name: 'New note' }).click();
  const text = page.getByRole('textbox', { name: 'Note', exact: true });
  await text.waitFor();
  await text.pressSequentially('# Release plan\n\n- cut the branch');
  await text.press('Enter');
  await text.pressSequentially('write the notes');
  // Return carried the list on.
  assert.equal(await text.inputValue(), '# Release plan\n\n- cut the branch\n- write the notes');
  await page.locator('.note-row', { hasText: 'Release plan' }).waitFor();
  const [made] = await until(async () => {
    const n = await hostNotes();
    return n.length === 1 && n[0].markdown.endsWith('write the notes') ? n : null;
  }, 10_000, 'the note on the host');
  await page.locator('.note-foot', { hasText: 'Saved' }).waitFor();
  assert.match(page.url(), new RegExp(`#notes/${made.id}$`));
  await shot(page, 'notes-2-editor.png');

  await page.getByRole('radio', { name: 'Preview' }).click();
  await page.locator('.note-preview h1', { hasText: 'Release plan' }).waitFor();
  assert.equal(await page.locator('.note-preview li').count(), 2);
  await shot(page, 'notes-3-preview.png');
  await page.getByRole('radio', { name: 'Edit' }).click();

  // Another device writes a note: the stream's cursor moves and the page pulls it.
  const other = randomUUID();
  const put = await http(ah, 'PUT', `/api/notes/${other}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'From the phone', markdown: 'Jotted on the train.', project: null } });
  assert.equal(put.status, 201, put.body);
  await page.locator('.note-row', { hasText: 'From the phone' }).waitFor({ timeout: 10_000 });

  // Changed apart: this page can't reach the host while the phone writes.
  await page.route('**/api/notes/**', (r) => r.abort());
  await text.click();
  await text.press('End');
  await text.pressSequentially(' (laptop)');
  await page.waitForTimeout(1600);
  const revision = (await hostNotes()).find((n) => n.id === made.id)!.revision;
  const theirs = await http(ah, 'PUT', `/api/notes/${made.id}`, { body: { baseRevision: revision, writeId: randomUUID(), title: '', markdown: '# Release plan\n\n- cut the branch\n- tag it (phone)', project: null } });
  assert.equal(theirs.status, 200, theirs.body);
  await page.unroute('**/api/notes/**');
  const banner = page.locator('.note-conflict');
  await banner.waitFor({ timeout: 15_000 });
  assert.match(await banner.innerText(), /Changed on another device too/);
  await banner.locator('summary').click();
  await shot(page, 'notes-4-conflict.png');
  await banner.getByRole('button', { name: 'Keep both' }).click();
  await banner.waitFor({ state: 'detached' });
  assert.equal(await text.inputValue(), '# Release plan\n\n- cut the branch\n- tag it (phone)');
  await page.locator('.note-row', { hasText: "this device's version" }).waitFor();
  await until(async () => (await hostNotes()).some((n) => n.markdown.endsWith('write the notes (laptop)') && !n.deleted), 10_000, "this device's version on the host");

  // The palette finds a note by name.
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('From the phone');
  await page.getByRole('option', { name: /From the phone/ }).waitFor();
  await shot(page, 'notes-5-palette.png');
  await page.keyboard.press('Enter');
  await until(async () => (await text.inputValue()) === 'Jotted on the train.', 5000, 'the palette opened the note');

  // Delete asks first, and leaves a tombstone on the host.
  await page.locator('.note-bar').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await page.locator('.note-row', { hasText: 'From the phone' }).waitFor({ state: 'detached' });
  await until(async () => (await hostNotes()).find((n) => n.id === other)?.deleted, 10_000, 'tombstone');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: the list, a note, and back to the list', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ ...devices['iPhone 15'], defaultBrowserType: undefined } as Parameters<Browser['newContext']>[0]);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await openNotes(page);
  await page.locator('.note-row', { hasText: 'Release plan' }).first().waitFor();
  await shot(page, 'notes-6-phone-list.png');
  await page.locator('.note-row', { hasText: 'Release plan' }).first().click();
  const text = page.getByRole('textbox', { name: 'Note', exact: true });
  await text.waitFor();
  assert.equal(await page.locator('h1.page-title').count(), 0, 'the note takes the screen');
  await shot(page, 'notes-7-phone-note.png');
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  await page.locator('h1.page-title', { hasText: 'Notes' }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("a finger's list: a long title has two lines, a short one its one, on a phone and an iPad", { skip, timeout: 90_000 }, async () => {
  const long = 'Fix the invoice renderer timing out for customers with more than a thousand lines, and what they said about it on the call';
  for (const title of [long, 'Tea']) assert.equal((await http(ah, 'PUT', `/api/notes/${randomUUID()}`, { body: { baseRevision: 0, writeId: randomUUID(), title, markdown: 'Words', project: null } })).status, 201);
  for (const [name, options] of [['phone', devices['iPhone 15']], ['iPad', { ...devices['iPad Pro 11'], viewport: { width: 820, height: 1180 } }]] as const) {
    const ctx = await browser.newContext({ ...options, defaultBrowserType: undefined } as Parameters<Browser['newContext']>[0]);
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#notes`, { waitUntil: 'networkidle' });
    const row = (title: string) => page.locator('.notes-list .note-row', { hasText: title }).first();
    await row(long).waitFor();
    const lines = (title: string) => row(title).locator('.list-row-title').evaluate((el) => Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)));
    assert.equal(await lines(long), 2, `${name}, the long one`);
    assert.equal(await lines('Tea'), 1, `${name}, the short one`);
    const [box, words] = [(await row(long).boundingBox())!, (await row(long).locator('.list-row-title').boundingBox())!];
    assert.ok(words.y >= box.y + 6 && words.y + words.height <= box.y + box.height - 6, `${name}: its row holds both`);
    await ctx.close();
  }
});

test('desktop: a note filed under a project, sent to its agent, put in a box, saved as a file, and a session started from it', { skip, timeout: 150_000 }, async () => {
  const agent = await launch(ah, 'claude', ah.project, 'Implement');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#notes`, { waitUntil: 'networkidle' });
  await page.locator('.page-head').getByRole('button', { name: 'New note' }).click();
  const text = page.getByRole('textbox', { name: 'Note', exact: true });
  await text.waitFor();
  await text.fill('# Parser fix\n\nThe parser drops trailing commas. Keep them.');
  const more = page.locator('.note-bar').getByRole('button', { name: 'More' });

  // Filed under the project: listed under it, and on the host with it.
  await more.click();
  await shot(page, 'notes-8-menu.png');
  await page.getByRole('menuitem', { name: /File under a Space/ }).click();
  const filing = page.getByRole('dialog', { name: 'Space' });
  await filing.getByRole('combobox').selectOption({ label: 'proj' });
  await filing.getByRole('button', { name: 'Done' }).click();
  await page.locator('.notes-group', { hasText: 'proj' }).locator('.note-row', { hasText: 'Parser fix' }).waitFor();
  const note = await until(async () => (await hostNotes()).find((n) => n.markdown.startsWith('# Parser fix') && n.project?.path === ah.project), 10_000, 'filed on the host');

  // Sent to the project's agent, which is chosen for you.
  await page.locator('.note-bar').getByRole('button', { name: 'Send to an agent' }).click();
  const send = page.getByRole('dialog', { name: 'Send to an agent' });
  assert.match(await send.getByRole('combobox').locator('option:checked').innerText(), /Implement/);
  await shot(page, 'notes-9-send.png');
  await send.getByRole('button', { name: /^Send/ }).click();
  await send.waitFor({ state: 'detached' });
  await until(async () => (await transcriptOf(ah, agent.uid))?.includes('drops trailing commas'), 15_000, 'the note at the agent');
  // The note says where it went: the session's glyph and name in its row, the session in its footer.
  await page.locator('.note-row', { hasText: 'Parser fix' }).locator('.note-went', { hasText: 'Implement' }).waitFor();
  await page.locator('.note-foot').getByRole('button', { name: 'In Implement' }).waitFor();
  await until(async () => (await hostNotes()).find((n) => n.id === note.id)?.sessions?.[0]?.uid === agent.uid, 10_000, 'the host keeps it with the note');
  await shot(page, 'notes-9b-went-to.png');
  assert.equal((await hostNotes()).find((n) => n.id === note.id)!.markdown, note.markdown, 'handing it on leaves the note as it was');

  // Saved as a file; again, the host's suggestion for a name not taken.
  for (const name of ['parser-fix.md', 'parser-fix (1).md']) {
    await more.click();
    await page.getByRole('menuitem', { name: 'Save as file…' }).click();
    const save = page.getByRole('dialog', { name: 'Save as file' });
    assert.equal(await save.getByRole('textbox').inputValue(), 'parser-fix.md');
    await save.getByRole('button', { name: /^Save/ }).click();
    if (name !== 'parser-fix.md') {
      await save.getByText('parser-fix.md is already there.').waitFor();
      await shot(page, 'notes-10-file-exists.png');
      await save.getByRole('button', { name: `Use ${name}` }).click();
      await save.getByRole('button', { name: /^Save/ }).click();
    }
    await save.waitFor({ state: 'detached' });
    assert.equal(readFileSync(join(ah.project, name), 'utf8'), note.markdown);
  }
  await page.locator('.note-foot', { hasText: 'Saved as' }).waitFor();

  // Put in the box: a draft is there already, so it asks; Add Below keeps both and opens the session.
  await http(ah, 'PUT', `/api/sessions/${agent.uid}/draft`, { body: { text: 'Before that:', device: 'test', client: 'test' } });
  await more.click();
  await page.getByRole('menuitem', { name: /Put in a session's box/ }).click();
  const box = page.getByRole('dialog', { name: "Put in a session's box" });
  await box.getByRole('button', { name: /^Put in Box/ }).click();
  await box.getByText('has a draft in its box').waitFor();
  await shot(page, 'notes-11-box-ask.png');
  await box.getByRole('button', { name: /^Add Below/ }).click();
  await until(async () => (await http(ah, 'GET', `/api/sessions/${agent.uid}/draft`)).json().draft?.text === `Before that:\n\n${note.markdown}`, 10_000, 'both in the box');
  // The session opens, where the draft is.
  await page.waitForURL(new RegExp(`#${agent.uid}$`));

  // Back to the note: New session there, the note its first message.
  await page.locator('.nav-item', { hasText: 'Notes' }).click();
  await page.locator('.note-row', { hasText: 'Parser fix' }).click();
  await page.locator('.note-bar').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /Start a session from this/ }).click();
  const prompt = page.locator('#ns-prompt');
  await prompt.waitFor();
  assert.equal(await prompt.inputValue(), note.markdown);
  await shot(page, 'notes-12-new-session.png');
  // Started: the note says so, here and on the host, and its footer opens the new session.
  await page.locator('.new-session').getByRole('button', { name: /^Start/ }).click();
  const started = await until(async () => {
    const at = decodeURIComponent(new URL(page.url()).hash.slice(1));
    return /^[\w-]{4,40}$/.test(at) && at !== agent.uid && at;
  }, 20_000, 'the new session opens');
  const recorded = await until(async () => {
    const s = (await hostNotes()).find((n) => n.id === note.id)?.sessions;
    return s?.[0]?.uid === started && s;
  }, 10_000, 'the host keeps the session started from it');
  assert.deepEqual(recorded.map((x) => [x.uid, x.via]), [[started, 'start'], [agent.uid, 'handoff']]);
  await page.locator('.nav-item', { hasText: 'Notes' }).click();
  await page.locator('.note-row', { hasText: 'Parser fix' }).click();
  await page.locator('.note-foot button.note-went').click();
  await page.waitForURL(new RegExp(`#${started}$`));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a note carries files: @ completion in its Space, a picture as a tile and a chip, its path kept, shown in Preview and handed on', { skip, timeout: 120_000 }, async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  mkdirSync(join(ah.project, 'docs'), { recursive: true });
  writeFileSync(join(ah.project, 'docs', 'plan.md'), '# the plan');
  const agent = await launch(ah, 'claude', ah.project, 'Pictures');
  const id = randomUUID();
  const hostname = (await http(ah, 'GET', '/api/state')).json().hostname;
  const put = await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'With a picture', markdown: '', project: { host: hostname, path: ah.project } } });
  assert.equal(put.status, 201, put.body);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#notes/${id}`, { waitUntil: 'networkidle' });
  const text = page.getByRole('textbox', { name: 'Note', exact: true });
  await text.waitFor();

  // @ lists the Space's files as you type; Enter takes one, and it's a chip once it's there.
  await text.click();
  await text.pressSequentially('See @pla');
  const list = page.getByRole('listbox', { name: 'Files' });
  await list.getByRole('option', { name: /plan\.md/ }).waitFor();
  await shot(page, 'notes-13-complete.png');
  await text.press('Enter');
  assert.equal(await text.inputValue(), 'See @docs/plan.md ');
  await page.locator('.note-input .mention-chip:not(.attached)', { hasText: '@docs/plan.md' }).waitFor();

  // A picture picked: a tile, and a chip where the caret was; the note keeps its path on the host.
  await page.locator('.note-bar input[type=file]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
  await page.locator('.note-input .composer-file.image:not(.uploading)').waitFor();
  assert.equal(await text.inputValue(), 'See @docs/plan.md @shot.png ');
  await until(() => page.locator('.note-input .composer-file img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0 && img.src.includes('/api/fs/file')), 10_000, 'its tile from the host');
  await page.locator('.note-input .mention-chip.attached', { hasText: '@shot.png' }).waitFor();
  const kept = await until(async () => (await hostNotes()).find((n) => n.id === id && /\/ah\/uploads\/\S+-shot\.png/.test(n.markdown)), 10_000, 'the path on the host');
  assert.match(kept.markdown, /^See @docs\/plan\.md \/\S+\/ah\/uploads\/\S+-shot\.png $/);
  await text.press('End');
  await text.pressSequentially('is it red?');
  await until(async () => (await hostNotes()).find((n) => n.id === id && n.markdown.endsWith('.png is it red?')), 10_000, 'typed after the chip');
  await shot(page, 'notes-14-picture.png');

  // Opened again: still a chip and a tile, from the path.
  await page.reload({ waitUntil: 'networkidle' });
  await text.waitFor();
  assert.equal(await text.inputValue(), 'See @docs/plan.md @shot.png is it red?');
  await page.locator('.note-input .mention-chip.attached', { hasText: '@shot.png' }).waitFor();

  // Preview: the picture over the words, and both chips in them.
  await page.getByRole('radio', { name: 'Preview' }).click();
  await until(() => page.locator('.note-pictures .pic img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), 10_000, 'the picture in the preview');
  await page.locator('.note-preview .mention-chip', { hasText: '@shot.png' }).waitFor();
  await page.locator('.note-preview .mention-chip', { hasText: '@docs/plan.md' }).waitFor();
  await shot(page, 'notes-15-preview.png');
  await page.getByRole('radio', { name: 'Edit' }).click();

  // Handed to an agent: it gets the path, as a message with the picture attached would.
  await page.locator('.note-bar').getByRole('button', { name: 'Send to an agent' }).click();
  const send = page.getByRole('dialog', { name: 'Send to an agent' });
  await send.getByRole('combobox').selectOption(agent.uid);
  await send.getByRole('button', { name: /^Send/ }).click();
  await send.waitFor({ state: 'detached' });
  await until(async () => /\/ah\/uploads\/\S+-shot\.png is it red\?/.test((await transcriptOf(ah, agent.uid)) ?? ''), 15_000, 'the path at the agent');

  // A session started from it: the picture is attached there too, a tile and a chip where it was.
  await page.locator('.note-bar').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /Start a session from this/ }).click();
  const prompt = page.locator('#ns-prompt');
  await prompt.waitFor();
  assert.equal(await prompt.inputValue(), 'See @docs/plan.md @shot.png is it red?');
  await page.locator('.ns-prompt .composer-file.image').waitFor();
  await page.locator('.ns-prompt .mention-chip.attached', { hasText: '@shot.png' }).waitFor();
  await shot(page, 'notes-16-new-session.png');
  await page.keyboard.press('Escape');
  await prompt.waitFor({ state: 'detached' });

  // Its tile's ×: the chip goes, and the path with it.
  await page.locator('.note-input .composer-file').getByRole('button', { name: 'Remove shot.png' }).click();
  await until(async () => (await hostNotes()).find((n) => n.id === id && n.markdown === 'See @docs/plan.md is it red?'), 10_000, 'the path gone');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: a note's preview shows its words while the markdown renderer can't load, and renders once it can", { skip, timeout: 120_000 }, async () => {
  const id = randomUUID();
  const put = await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: '', markdown: '# Offline plan\n\n- **reconnect** first', project: null } });
  assert.equal(put.status, 201, put.body);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // Inside #350's window: a chunk that fails right after a reload doesn't reload again. A phone
  // offline, Tailscale reconnecting, or a deploy just now: the renderer's chunk doesn't come.
  await ctx.addInitScript(() => sessionStorage.setItem('ah.chunkReload', String(Date.now())));
  let blocked = 0;
  await ctx.route(/\/assets\/MarkdownView-[\w-]+\.js$/, (r) => (blocked++, r.abort()));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#notes/${id}`, { waitUntil: 'networkidle' });
  await page.getByRole('radio', { name: 'Preview' }).click();
  const preview = page.locator('.note-preview');
  await preview.getByText('# Offline plan').waitFor();
  assert.ok(blocked > 0, 'the renderer was asked for, and refused');
  assert.equal(await preview.locator('h1').count(), 0, 'its words as written');
  assert.equal(await page.getByText('Something broke').count(), 0, 'the page goes on');
  // Back: the renderer comes, and the note is drawn.
  await ctx.unroute(/\/assets\/MarkdownView-[\w-]+\.js$/);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await preview.locator('h1', { hasText: 'Offline plan' }).waitFor({ timeout: 15_000 });
  assert.equal(await preview.locator('strong', { hasText: 'reconnect' }).count(), 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("a note's preview reads as a Markdown file does: a task's box in its bullet's place, code on its own ground", { skip, timeout: 60_000 }, async () => {
  const id = randomUUID();
  assert.equal((await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'Tasks', markdown: '- [x] Cut the branch\n- [ ] Tell support\n\nSome `code`.\n\n```ts\nconst a = 1;\n```\n', project: null } })).status, 201);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#notes/${id}`, { waitUntil: 'networkidle' });
  await page.getByRole('radio', { name: 'Preview' }).click();
  await page.locator('.note-preview pre').waitFor();
  const seen = await page.locator('.note-preview').evaluate((e) => {
    const css = (q: string) => getComputedStyle(e.querySelector(q)!);
    const words = document.createRange();
    words.selectNodeContents(e.querySelector('p')!);
    return { bullet: css('.task-list-item').listStyleType, box: e.querySelector('input')!.getBoundingClientRect().left - words.getBoundingClientRect().left, code: css('p code').backgroundColor, block: css('pre').backgroundColor };
  });
  assert.equal(seen.bullet, 'none');
  assert.ok(seen.box >= -1 && seen.box <= 4, `the box starts ${seen.box} px in, at the text's edge`);
  for (const at of ['code', 'block'] as const) assert.notEqual(seen[at], 'rgba(0, 0, 0, 0)', at);
  await ctx.close();
});

/** A finger on a row, through CDP as iOS sends it: held, or dragged left by `dist`. */
async function finger(page: Page, row: import('playwright-core').Locator, o: { hold?: boolean; dist?: number }) {
  const cdp = await page.context().newCDPSession(page);
  const b = (await row.boundingBox())!;
  const y = b.y + b.height / 2;
  if (o.hold) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + 80, y, id: 1 }] });
    await page.waitForTimeout(650);
  } else {
    const x0 = b.x + b.width - 30;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y, id: 1 }] });
    for (let i = 1; i <= 12; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 - (o.dist! * i) / 12, y, id: 1 }] });
      await page.waitForTimeout(20);
    }
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(400);
  await cdp.detach();
}

/** What has the keyboard when a tap's click is done: iOS raises it only for a focus made inside the tap. */
async function focusAtTap(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { focusAtTap: string[] };
    w.focusAtTap = [];
    window.addEventListener('click', () => w.focusAtTap.push((document.activeElement as HTMLElement | null)?.tagName ?? ''), { once: true });
  });
  return async () => (await page.evaluate(() => (window as unknown as { focusAtTap: string[] }).focusAtTap))[0];
}

test("phone: a note row held lifts into the note's menu, swiped left it deletes (asking first), and New note has the keyboard within the tap", { skip, timeout: 90_000 }, async () => {
  const ids: string[] = [];
  for (const [title, markdown] of [['Hold me', 'Held words'], ['Swipe me', 'Swiped words']]) {
    ids.push(randomUUID());
    const put = await http(ah, 'PUT', `/api/notes/${ids.at(-1)}`, { body: { baseRevision: 0, writeId: randomUUID(), title, markdown, project: null } });
    assert.equal(put.status, 201, put.body);
  }
  const ctx = await browser.newContext({ ...devices['iPhone 15'], permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/#notes`, { waitUntil: 'networkidle' });
  const held = page.locator('.note-row', { hasText: 'Hold me' });
  await held.waitFor();

  // Held: its menu, and the lift opens nothing.
  await finger(page, held, { hold: true });
  const menu = page.locator('.press-menu');
  await menu.waitFor();
  assert.match(page.url(), /#notes$/);
  for (const name of ['Open', 'Send to an agent…', "Put in a session's box…", 'Start a session from this…', 'Save as file…', 'File under a Space…', 'Copy text', 'Duplicate', 'Delete']) await menu.getByRole('menuitem', { name }).waitFor();
  await shot(page, 'notes-8-phone-hold.png');
  // An item that needs the note opens it, with its sheet.
  await menu.getByRole('menuitem', { name: 'Send to an agent…' }).tap();
  await page.getByRole('dialog', { name: 'Send to an agent' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Note', exact: true }).inputValue(), 'Held words');
  await page.getByRole('dialog', { name: 'Send to an agent' }).getByRole('button', { name: 'Close' }).tap();
  await page.locator('.note-bar').getByRole('button', { name: 'Notes', exact: true }).tap();

  // Copy text, as the app's note menu: the note's Markdown, and it says so.
  await finger(page, held, { hold: true });
  await menu.getByRole('menuitem', { name: 'Copy text' }).tap();
  await page.locator('.toast', { hasText: 'Copied the note' }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Held words');

  // Swiped left: Delete, which asks first; a full swipe too.
  const swiped = page.locator('.note-row', { hasText: 'Swipe me' });
  await finger(page, swiped, { dist: 140 });
  const open = page.locator('.swipe.open');
  await open.getByRole('button', { name: 'Delete' }).waitFor();
  assert.match(page.url(), /#notes$/, 'a swipe opens nothing');
  await shot(page, 'notes-9-phone-swipe.png');
  await open.getByRole('button', { name: 'Delete' }).tap();
  const ask = page.getByRole('dialog').filter({ hasText: 'Delete “Swipe me”?' });
  await ask.getByRole('button', { name: 'Delete' }).tap();
  await swiped.waitFor({ state: 'detached' });
  await until(async () => (await hostNotes()).find((n) => n.id === ids[1])?.deleted, 10_000, 'tombstone');

  // New note: something that takes typing has the focus by the time the tap is done.
  const atTap = await focusAtTap(page);
  await page.locator('.page-head').getByRole('button', { name: 'New note' }).tap();
  assert.match(await atTap(), /^(INPUT|TEXTAREA)$/, 'focused inside the tap');
  await until(() => page.evaluate(() => document.activeElement?.classList.contains('note-text')), 5000, 'the note has the keyboard');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a note opens as a pane beside a session, is written in there, closes as a pane, and a new pane can choose it', { skip, timeout: 120_000 }, async () => {
  const buddy = await launch(ah, 'claude', ah.project, 'Pane buddy');
  const id = randomUUID();
  const put = await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'Side note', markdown: 'Beside the session', project: null } });
  assert.equal(put.status, 201, put.body);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  // The session last open: the note goes beside it.
  await page.goto(`http://localhost:${ah.port}/#${buddy.uid}`, { waitUntil: 'networkidle' });
  await page.locator('.term .xterm, .gui').first().waitFor();
  await page.goto(`http://localhost:${ah.port}/#notes/${id}`, { waitUntil: 'networkidle' });
  await page.locator('.note-bar').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Open as new pane' }).click();

  const panes = page.locator('.workspace .pane');
  await until(async () => (await panes.count()) === 2, 10_000, 'two panes');
  const notePane = page.locator('.workspace .pane', { has: page.locator('.note-editor') });
  const text = notePane.getByRole('textbox', { name: 'Note', exact: true });
  await text.waitFor();
  assert.equal(await text.inputValue(), 'Beside the session');
  await page.locator('.workspace .pane', { hasText: 'Pane buddy' }).first().waitFor();
  await shot(page, 'notes-10-pane.png');
  await text.click();
  await text.press('End');
  await text.pressSequentially(', in a pane');
  await until(async () => (await hostNotes()).find((n) => n.id === id)?.markdown === 'Beside the session, in a pane', 10_000, 'written from the pane');

  // Its menu closes the pane: the session alone again.
  await notePane.locator('.note-bar').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Close Pane' }).click();
  await until(async () => (await page.locator('.workspace .pane').count()) === 0, 5000, 'no split');
  await page.locator('.term .xterm, .gui').first().waitFor();

  // A new pane's chooser lists notes too.
  await page.getByRole('button', { name: 'More' }).first().click();
  await openLevel(page, 'Split');
  await page.getByRole('menuitem', { name: 'Split right' }).click();
  const chooser = page.locator('.pane-picker');
  await chooser.getByRole('option', { name: /Side note/ }).click();
  await notePane.getByRole('textbox', { name: 'Note', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("desktop: the list doesn't reorder while you write; each note opens with its caret where you left it", { skip, timeout: 90_000 }, async () => {
  const older = randomUUID();
  const newer = randomUUID();
  for (const [id, title] of [[older, 'Older note'], [newer, 'Newer note']]) {
    const put = await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title, markdown: 'one two three four five six seven', project: null } });
    assert.equal(put.status, 201, put.body);
    await new Promise((r) => setTimeout(r, 1100));
  }
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#notes/${older}`, { waitUntil: 'networkidle' });
  const order = () => page.locator('.notes-list .note-row .name').allInnerTexts();
  const text = page.getByRole('textbox', { name: 'Note', exact: true });
  await text.waitFor();
  const before = await order();
  assert.ok(before.indexOf('Newer note') < before.indexOf('Older note'), `newest made first: ${before}`);
  // Written in: it stays where it was.
  await text.click();
  await text.press('End');
  await text.pressSequentially(' eight');
  await until(async () => (await hostNotes()).find((n) => n.id === older)?.markdown.endsWith('eight'), 10_000, 'saved');
  await page.waitForTimeout(500);
  assert.deepEqual(await order(), before);

  // The caret: put at "three", away to the other note, and back.
  await text.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 13));
  await text.dispatchEvent('select');
  await page.locator('.note-row', { hasText: 'Newer note' }).click();
  await until(async () => (await text.inputValue()) === 'one two three four five six seven', 5000, 'the other note');
  await page.locator('.note-row', { hasText: 'Older note' }).click();
  await until(async () => (await text.inputValue()).endsWith('eight'), 5000, 'back');
  assert.deepEqual(await text.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]), [8, 13]);
  // And after a reload.
  await page.reload({ waitUntil: 'networkidle' });
  await text.waitFor();
  assert.deepEqual(await text.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]), [8, 13]);
  // An address to another page leaves Notes, and nothing brings you back to a note.
  await page.evaluate(() => (location.hash = 'usage'));
  await page.locator('h1.page-title', { hasText: 'Usage' }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => location.hash), '#usage');
  await ctx.close();
});

test("desktop: Send to… offers ended sessions too; a send the host can't vouch for is the same hand-off when asked again later; Put in Box goes Above", { skip, timeout: 120_000 }, async () => {
  const live = await launch(ah, 'claude', ah.project, 'Still here');
  const gone = await launch(ah, 'claude', ah.project, 'Long gone');
  await http(ah, 'POST', `/api/sessions/${gone.uid}/terminate`);
  await until(async () => (await http(ah, 'GET', '/api/state')).json().history.some((h: { title: string; kind: string }) => h.title === 'Long gone' && h.kind === 'ended'), 15_000, 'ended');
  const id = randomUUID();
  await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'Hand me', markdown: 'Do the thing.', project: null } });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const posted: Array<{ id: string; target: string; resend?: boolean }> = [];
  await page.route('**/api/notes/handoffs**', async (route) => {
    const r = route.request();
    if (r.method() === 'POST') {
      const body = r.postDataJSON();
      posted.push(body);
      return route.fulfill({ json: { id: body.id, noteId: id, revision: 1, target: body.target, outcome: body.resend ? 'delivered' : 'uncertain', queueId: null, resumed: false, error: null, replay: false, at: Date.now() / 1000 } });
    }
    // Asked by its id later: still not sure.
    const hid = r.url().split('/').pop()!;
    return route.fulfill({ json: { id: hid, noteId: id, revision: 1, target: posted.at(-1)?.target, outcome: 'uncertain', queueId: null, resumed: false, error: null, replay: false, at: Date.now() / 1000 } });
  });
  await page.goto(`http://localhost:${ah.port}/#notes/${id}`, { waitUntil: 'networkidle' });
  await page.locator('.note-bar').getByRole('button', { name: 'Send to an agent' }).click();
  const dialog = page.getByRole('dialog', { name: 'Send to an agent' });
  const select = dialog.getByLabel('Session');
  const ended = await select.locator('option', { hasText: 'Long gone' }).getAttribute('value');
  assert.ok(ended, 'an ended session is offered');
  assert.match(await select.locator('option', { hasText: 'Long gone' }).innerText(), /ended, resumed to take it/);
  await select.selectOption(ended!);
  await dialog.getByRole('button', { name: 'Send' }).click();
  await dialog.getByText('Not sure it arrived.').waitFor();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await dialog.waitFor({ state: 'detached' });

  // Later, and after a reload: the same session, said to be unsure, and Send It Again is the same hand-off.
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.note-bar').getByRole('button', { name: 'Send to an agent' }).click();
  await dialog.getByText('Not sure it arrived.').waitFor();
  assert.equal(await select.inputValue(), ended);
  await dialog.getByRole('button', { name: 'Send It Again' }).click();
  await page.locator('.toast', { hasText: 'Sent to Long gone' }).waitFor();
  assert.equal(posted.length, 2);
  assert.deepEqual([posted[1].id, posted[1].target, posted[1].resend], [posted[0].id, ended, true], 'the same hand-off, sent again on purpose');

  // Put in a session's box, with a draft there: Above, Below or Replace.
  await http(ah, 'PUT', `/api/sessions/${live.uid}/draft`, { body: { text: 'My draft.', device: 'test', client: 'test' } });
  await page.locator('.note-bar').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: "Put in a session's box…" }).click();
  const box = page.getByRole('dialog', { name: "Put in a session's box" });
  await box.getByLabel('Session').selectOption(live.uid);
  await box.getByRole('button', { name: 'Put in Box' }).click();
  await box.getByRole('button', { name: 'Add Above' }).click();
  await until(async () => (await http(ah, 'GET', `/api/sessions/${live.uid}/draft`)).json()?.draft?.text === 'Do the thing.\n\nMy draft.', 5000, 'the note above the draft');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: a note opens on its text, named by its first line, and takes a title from its menu', { skip, timeout: 60_000 }, async () => {
  const id = randomUUID();
  const put = await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: '', markdown: 'Buy rope\nand tar', project: null, createdAt: Math.floor(Date.now() / 1000) } });
  assert.equal(put.status, 201, put.body);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#notes/${id}`, { waitUntil: 'networkidle' });
  const editor = page.locator('.note-editor');
  const text = page.getByRole('textbox', { name: 'Note', exact: true });
  await text.waitFor();
  const title = editor.getByRole('textbox', { name: 'Title' });
  assert.equal(await title.count(), 0, 'no empty title over it');

  await editor.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Add title' }).click();
  await until(async () => title.evaluate((el) => el === document.activeElement), 5000, 'the title has the keyboard');
  await page.keyboard.type('Chandlery');
  await page.locator('.note-row', { hasText: 'Chandlery' }).waitFor();
  await page.keyboard.press('Enter');
  assert.ok(await text.evaluate((el) => el === document.activeElement), 'Enter goes on to the text');
  await until(async () => (await hostNotes()).find((n) => n.id === id)?.title === 'Chandlery', 10_000, 'the title on the host');

  // Emptied, it goes once you leave it, and the first line names the note again.
  await title.fill('');
  assert.equal(await title.count(), 1, 'there while you are in it');
  await text.focus();
  await title.waitFor({ state: 'detached' });
  await page.locator('.note-row', { hasText: 'Buy rope' }).waitFor();
  await ctx.close();
});

test("a long title is shown whole, on a phone and a desktop, also where the browser can't size a field by its text; it stays one line of words", { skip, timeout: 90_000 }, async () => {
  const id = randomUUID();
  const long = 'Fix the invoice renderer timing out for customers with more than 1,284 lines, and what the northwind-industries-holdings.example.com people said about it on the call';
  const put = await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: long, markdown: 'Ask for the slowest file.', project: null, createdAt: Math.floor(Date.now() / 1000) } });
  assert.equal(put.status, 201, put.body);
  for (const [name, options] of [['phone', { ...devices['iPhone 15'], defaultBrowserType: undefined }], ['desktop', { viewport: { width: 1280, height: 800 } }]] as const) for (const old of [false, true]) {
    const at = `${name}${old ? ', an older browser' : ''}`;
    const ctx = await browser.newContext(options as Parameters<Browser['newContext']>[0]);
    const page = await ctx.newPage();
    if (old) await page.addInitScript(() => {
      const supports = CSS.supports.bind(CSS);
      CSS.supports = ((what: string, value?: string) => what !== 'field-sizing' && (value === undefined ? supports(what) : supports(what, value))) as typeof CSS.supports;
      document.addEventListener('DOMContentLoaded', () => document.head.append(Object.assign(document.createElement('style'), { textContent: '.note-title { field-sizing: fixed !important; }' })));
    });
    await page.goto(`http://localhost:${ah.port}/#notes/${id}`, { waitUntil: 'domcontentloaded' });
    const title = page.locator('.note-editor').getByRole('textbox', { name: 'Title' });
    await title.waitFor();
    assert.equal(await title.inputValue(), long);
    const room = () => title.evaluate((el) => ({ hidden: Math.max(el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth), high: el.clientHeight, size: parseFloat(getComputedStyle(el).fontSize) }));
    const whole = await room();
    if (!old) await shot(page, `notes-title-${name}.png`);
    assert.ok(whole.hidden <= 1, `${at}: nothing of it is cut: ${JSON.stringify(whole)}`);
    assert.ok(whole.high > whole.size * 2, `${at}: on more than one line: ${JSON.stringify(whole)}`);
    // Shorter, its box is one line again; pasted lines are words of it; Enter goes on to the text.
    await title.fill('Invoices');
    const one = await room();
    assert.ok(one.hidden <= 1 && one.high < one.size * 2.2, `${at}: one line: ${JSON.stringify(one)}`);
    await title.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
    await page.keyboard.insertText('Slow\nold\n');
    assert.equal(await title.inputValue(), 'Slow old Invoices', at);
    assert.equal(await title.evaluate((el: HTMLTextAreaElement) => el.selectionStart), 9, `${at}: the caret is after what went in`);
    await page.keyboard.press('Enter');
    assert.ok(await page.getByRole('textbox', { name: 'Note', exact: true }).evaluate((el) => el === document.activeElement), `${at}: Enter goes on to the text`);
    await title.fill(long);
    await until(async () => (await hostNotes()).find((n) => n.id === id)?.title === long, 10_000, 'the title on the host');
    await ctx.close();
  }
});

test('phone: a note says Saving… then Saved, Offline while the host is away, and Back sends it at once', { skip, timeout: 90_000 }, async () => {
  const id = randomUUID();
  const put = await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: 'Packing list', markdown: '- passport', project: null, createdAt: Math.floor(Date.now() / 1000) } });
  assert.equal(put.status, 201, put.body);
  const ctx = await browser.newContext({ ...devices['iPhone 15'], defaultBrowserType: undefined } as Parameters<Browser['newContext']>[0]);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
  await openNotes(page);
  await page.locator('.note-row', { hasText: 'Packing list' }).click();
  const text = page.getByRole('textbox', { name: 'Note', exact: true });
  await text.waitFor();
  const word = page.locator('.note-foot .note-sync');
  await word.filter({ hasText: /^Saved$/ }).waitFor();

  // Typing: Saving… until the host has it, then Saved.
  await text.press('End');
  await text.pressSequentially('\nboarding pass');
  await word.filter({ hasText: 'Saving…' }).waitFor({ timeout: 1000 });
  await word.filter({ hasText: /^Saved$/ }).waitFor();
  await shot(page, 'notes-8-phone-saved.png');

  // The host away: the note says it's kept on this device, and Saved once the host is back.
  await ctx.route('**/api/notes**', (r) => r.abort('connectionrefused'));
  await text.pressSequentially('\ncharger');
  await word.filter({ hasText: 'Offline' }).waitFor({ timeout: 10_000 });
  await shot(page, 'notes-9-phone-offline.png');
  await ctx.unroute('**/api/notes**');
  await until(async () => (await hostNotes()).find((n) => n.id === id)?.markdown.endsWith('charger') ?? false, 15_000, 'the offline edit on the host');
  await word.filter({ hasText: /^Saved$/ }).waitFor();

  // Back straight after typing: the edit is on the host at once (not after the pause), and a toast says it's saved.
  await text.pressSequentially('\numbrella');
  const done = Date.now();
  await page.locator('.note-editor [data-back]').click();
  await page.locator('.toast', { hasText: 'Saved' }).waitFor({ timeout: 2000 });
  await until(async () => (await hostNotes()).find((n) => n.id === id)?.markdown.endsWith('umbrella') ?? false, 5000, 'the edit on the host');
  assert.ok(Date.now() - done < 1000, `on the host ${Date.now() - done} ms after Back, not after the pause`);
  await page.locator('h1.page-title', { hasText: 'Notes' }).waitFor();
  await shot(page, 'notes-10-phone-done.png');
  assert.deepEqual(errors, []);
  await ctx.close();
});

for (const phone of [true, false])
  test(`${phone ? 'phone' : 'desktop'}: a note's microphone is in the box's right corner`, { skip, timeout: 60_000 }, async () => {
    const ctx = await browser.newContext(phone ? devices['iPhone 15 Pro'] : { viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => { (window as unknown as Record<string, unknown>).SpeechRecognition = class { start() {} stop() {} }; });
    const page = await ctx.newPage();
    const id = randomUUID();
    await http(ah, 'PUT', `/api/notes/${id}`, { body: { baseRevision: 0, writeId: randomUUID(), title: '', markdown: `# Spoken ${phone}` } });
    await page.goto(`http://localhost:${ah.port}/`, { waitUntil: 'networkidle' });
    if (phone) await openNotes(page);
    else await page.locator('.nav-item', { hasText: 'Notes' }).click();
    // A finger: the touch rules hold only while the last press was one.
    await page.locator('.note-row', { hasText: `Spoken ${phone}` })[phone ? 'tap' : 'click']();
    const mic = page.locator('.note-mic');
    await mic.waitFor();
    // Where the mark is drawn, not only its button.
    const [right, bottom] = await mic.evaluate((el) => {
      const m = el.querySelector('svg')!.getBoundingClientRect(), box = el.closest('.note-box')!.getBoundingClientRect();
      return [box.right - m.right, box.bottom - m.bottom];
    });
    assert.ok(right >= 8 && right <= 28 && bottom >= 8 && bottom <= 28, `${Math.round(right)} px from the right, ${Math.round(bottom)} from the foot`);
    await ctx.close();
  });
