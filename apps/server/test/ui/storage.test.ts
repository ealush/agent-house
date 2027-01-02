// The real Settings component with invented storage data. API accounting has its own disposable-host tests.
// AH_STORAGE_SHOTS writes the review pictures without any machine or owner data.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright-core';
import { cleanup, startAh, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';
import type { ProjectSummary, StorageSummary, StoredSession } from '../../server/storage/model.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const chrome = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/google-chrome-stable'].find((p) => p && existsSync(p));
const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_STORAGE_SHOTS;
let ah: Ah;
let browser: Browser;
const now = Date.now();
const projects: ProjectSummary[] = [
  { id: 'atlas', name: 'Atlas', bytes: 1_440_000_000, lastUsedAt: now, worktrees: 2, estimated: true, parts: [{ kind: 'search', bytes: 1_100_000_000 }, { kind: 'copies', bytes: 340_000_000 }], sessionCount: 42 },
  { id: 'orbit', name: 'Orbit', bytes: 620_000_000, lastUsedAt: now - 86400_000, worktrees: 0, estimated: true, parts: [{ kind: 'search', bytes: 500_000_000 }, { kind: 'copies', bytes: 120_000_000 }], sessionCount: 18 },
  { id: 'compass', name: 'Compass', bytes: 260_000_000, lastUsedAt: now, worktrees: 1, estimated: true, parts: [{ kind: 'search', bytes: 200_000_000 }, { kind: 'copies', bytes: 60_000_000 }], sessionCount: 9 },
];
const summary: StorageSummary = {
  host: 'Studio computer', state: 'ready', countedAt: now, partial: false, unreadableCount: 0, unreadableParts: [], agentPartial: false, totalBytes: 3_180_000_000,
  availableBytes: 81_200_000_000, agentBytes: 3_200_000_000, freeDatabaseBytes: 80_000_000,
  parts: [{ kind: 'search', bytes: 1_800_000_000 }, { kind: 'archive', bytes: 0 }, { kind: 'copies', bytes: 800_000_000 }, { kind: 'attachments', bytes: 420_000_000 }, { kind: 'other', bytes: 160_000_000 }],
  projectCount: 3, projectBytes: 2_320_000_000, assignedParts: [{ kind: 'search', bytes: 1_800_000_000 }, { kind: 'copies', bytes: 520_000_000 }], automaticCleanup: false,
};
const sessions: StoredSession[] = ['Improve the image pipeline', 'Trace the slow import', 'Refresh the layout tokens'].map((title, i) => ({ id: `session-${i}`, title, bytes: [640_000_000, 460_000_000, 340_000_000][i], lastUsedAt: now, estimated: true }));

before(async () => {
  if (skip) return;
  const dist = process.env.AH_UI_DIST;
  if (!dist) execFileSync(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  const saved = process.env.AH_DIST;
  const savedName = process.env.AH_HOSTNAME;
  process.env.AH_HOSTNAME = 'studio';
  if (dist) process.env.AH_DIST = dist;
  try { ah = await startAh({ auth: { mode: 'off' }, title: 'Studio computer' }, undefined, { tmux: false }); }
  finally {
    if (saved === undefined) delete process.env.AH_DIST; else process.env.AH_DIST = saved;
    if (savedName === undefined) delete process.env.AH_HOSTNAME; else process.env.AH_HOSTNAME = savedName;
  }
  browser = withoutWorker(await chromium.launch({ executablePath: chrome }));
  if (shots) mkdirSync(shots, { recursive: true });
});
after(async () => { await browser?.close(); if (ah) await cleanup(ah); });

const widths: Array<[string, BrowserContextOptions]> = [
  ['phone', { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }],
  ['ipad', { viewport: { width: 1024, height: 1000 }, hasTouch: true }],
  ['computer', { viewport: { width: 1440, height: 1080 } }],
];
for (const [width, options] of widths) for (const theme of ['light', 'dark'] as const) {
  test(`${width}, ${theme}: the real Storage page, project detail, search and sort`, { skip, timeout: 60_000 }, async () => {
    const ctx = await browser.newContext({ ...options, colorScheme: theme });
    await ctx.addInitScript((theme) => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', theme); }, theme);
    const writes: string[] = [];
    await ctx.route('**/api/storage**', async (route) => {
      const request = route.request();
      if (request.method() !== 'GET') writes.push(request.method());
      const url = new URL(request.url());
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const page = { countedAt: now, state: 'ready' };
      const items = projects.filter((p) => p.name.toLowerCase().includes(q));
      if (url.searchParams.get('sort') === 'name') items.sort((a, b) => a.name.localeCompare(b.name));
      const body = url.pathname === '/api/storage' ? summary
        : url.pathname === '/api/storage/projects' ? { ...page, items, total: items.length }
        : url.pathname.startsWith('/api/storage/projects/') ? { ...page, project: projects[0], items: sessions, total: sessions.length }
        : { ...page, items: [{ id: 'attachment', name: 'Color study.png', kind: 'attachments', bytes: 42_000_000, changedAt: now, assigned: false }], total: 1 };
      await route.fulfill({ json: body });
    });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://localhost:${ah.port}/#settings/storage`, { waitUntil: 'networkidle' });
    const panel = page.locator('.storage-panel');
    await panel.getByRole('button', { name: /Atlas/ }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.fonts.check('14px "Rubik Variable"')), true);
    assert.equal(await panel.getByText('3.2 GB used by ah').count(), 1);
    assert.equal(await panel.getByText('Conversations · 1.8 GB').count(), 1);
    assert.equal(await panel.getByText(/^Search ·/).count(), 0);
    assert.equal(await panel.getByText('Counted just now').count(), 1);
    assert.equal(await panel.getByText('620 MB').count(), 1);
    assert.equal(await panel.getByText('Agents’ own files: 3.2 GB, not counted here').count(), 1);
    // No dead buttons for features not built yet.
    assert.equal(await panel.getByText(/Clean up automatically|Archive now|Remove project/).count(), 0);
    const small = await panel.locator('*').evaluateAll((elements) => elements.filter((el) => el.textContent?.trim() && getComputedStyle(el).fontSize !== '0px' && parseFloat(getComputedStyle(el).fontSize) < 12).map((el) => el.tagName));
    assert.deepEqual(small, [], 'readable type (>= 12px)');
    const overflow = await panel.evaluate((el) => el.scrollWidth > el.clientWidth);
    assert.equal(overflow, false, 'no horizontal overflow');
    if (width === 'phone') {
      const tinyTargets = await panel.locator('button, select, input').evaluateAll((els) =>
        els.filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.height < 43.5;
        }).map((el) => `${el.tagName}:${el.getBoundingClientRect().height.toFixed(1)}`),
      );
      assert.deepEqual(tinyTargets, [], 'phone targets >= 44px');
    }
    if (shots) {
      await page.screenshot({ path: join(shots, `storage-${width}-${theme}.png`), fullPage: true });
      if (width === 'phone') {
        await panel.getByRole('button', { name: /Other shared data/ }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shots, `storage-list-${width}-${theme}.png`), fullPage: true });
      }
    }
    const search = panel.getByRole('searchbox');
    await search.fill('Attachments');
    await panel.getByRole('button', { name: /Attachments/ }).waitFor();
    await panel.getByRole('button', { name: /Atlas/ }).waitFor({ state: 'detached' });
    assert.equal(await panel.getByText('No matching projects or categories.').count(), 0);
    await search.fill('');
    await panel.getByLabel('Sort projects').selectOption('name');
    await panel.getByRole('button', { name: /Atlas/ }).click();
    await panel.getByText('Improve the image pipeline', { exact: true }).waitFor();
    assert.equal(await panel.getByText('Conversations · 1.1 GB').count(), 1);
    assert.equal(await panel.getByText('640 MB').count(), 1);
    assert.equal(await panel.getByText(/Archive now|Remove project/).count(), 0);
    if (shots) await page.screenshot({ path: join(shots, `storage-project-${width}-${theme}.png`), fullPage: true });
    await panel.getByRole('button', { name: 'Storage', exact: true }).click();
    await panel.getByRole('button', { name: /Orbit/ }).waitFor();
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

test('unreadable folders are called out rather than shown as 0 B', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  await ctx.addInitScript(() => { localStorage.setItem('ah.view', 'gui'); });
  const partialSummary: StorageSummary = {
    ...summary,
    state: 'partial',
    partial: true,
    unreadableCount: 2,
    unreadableParts: ['attachments'],
    agentPartial: true,
    agentBytes: 0,
    parts: [{ kind: 'search', bytes: 1_800_000_000 }, { kind: 'archive', bytes: 0 }, { kind: 'copies', bytes: 0 }, { kind: 'attachments', bytes: 0 }, { kind: 'other', bytes: 160_000_000 }],
  };
  await ctx.route('**/api/storage**', async (route) => {
    const url = new URL(route.request().url());
    const body = url.pathname === '/api/storage' ? partialSummary
      : url.pathname === '/api/storage/projects' ? { items: [], total: 0, countedAt: now, state: 'partial' }
      : { items: [], total: 0, countedAt: now, state: 'partial' };
    await route.fulfill({ json: body });
  });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#settings/storage`, { waitUntil: 'networkidle' });
  const panel = page.locator('.storage-panel');
  await panel.getByText('2 folders could not be read. Totals are incomplete.').waitFor();
  assert.equal(await panel.getByText('Agents’ own files: could not be read, not counted here').count(), 1);
  const attachBtn = panel.getByRole('button', { name: /Attachments/ });
  assert.match(await attachBtn.innerText(), /Could not read/);
  assert.doesNotMatch(await attachBtn.innerText(), /\b0 B\b/);
  await ctx.close();
});

test('a joined machine shows its own numbers or says when it cannot', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  await ctx.addInitScript(() => { localStorage.setItem('ah.view', 'gui'); });
  const baseState = await (await fetch(`http://localhost:${ah.port}/api/state`)).json();
  const stateWithMachines = {
    ...baseState,
    executionHosts: [
      { id: 'local-1', name: 'Studio computer', kind: 'local', online: true, draining: false },
      { id: 'far-ok', name: 'Workshop Mac', kind: 'runner', online: true, draining: false },
      { id: 'far-old', name: 'Older laptop', kind: 'runner', online: true, draining: false },
    ],
  };
  await ctx.routeWebSocket('**/ws/live**', (ws) => ws.close());
  await ctx.route('**/api/hello**', async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    if (json.features) delete json.features.live;
    await route.fulfill({ json });
  });
  await ctx.route('**/api/state**', (route) => route.fulfill({ json: stateWithMachines }));
  await ctx.route('**/api/events**', (route) =>
    route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: state\ndata: ${JSON.stringify(stateWithMachines)}\n\n` }),
  );
  await ctx.route('**/api/storage**', async (route) => {
    const url = new URL(route.request().url());
    const host = url.searchParams.get('host');
    if (host === 'far-old') return route.fulfill({ status: 501, json: { error: 'Older laptop needs a newer ah for its storage', code: 'unsupported_on_host' } });
    if (host === 'far-ok') {
      const body = url.pathname === '/api/storage'
        ? { ...summary, host: 'Workshop Mac', totalBytes: 850_000_000, availableBytes: 240_000_000_000 }
        : { items: [{ ...projects[1], id: 'far-orbit', name: 'Nebula', bytes: 410_000_000 }], total: 1, countedAt: now, state: 'ready' };
      return route.fulfill({ json: body });
    }
    const body = url.pathname === '/api/storage' ? summary : { items: projects, total: projects.length, countedAt: now, state: 'ready' };
    await route.fulfill({ json: body });
  });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#settings/storage`, { waitUntil: 'networkidle' });
  const panel = page.locator('.storage-panel');
  await panel.getByRole('button', { name: /Atlas/ }).waitFor();
  const picker = panel.locator('#storage-machine');
  await picker.selectOption('far-ok');
  await panel.getByText('850 MB used by ah').waitFor();
  await panel.getByRole('button', { name: /Nebula/ }).waitFor();
  await picker.selectOption('far-old');
  await panel.getByText('Older laptop needs a newer ah for its storage').waitFor();
  assert.equal(await panel.getByText('Counting storage in the background…').count(), 0);
  await ctx.unrouteAll({ behavior: 'wait' });
  await ctx.close();
});

test('a host without the storage feature hides the page on desktop and phone', { skip, timeout: 60_000 }, async () => {
  const baseState = await (await fetch(`http://localhost:${ah.port}/api/state`)).json();
  const stateWithoutStorage = { ...baseState, features: { ...baseState.features } };
  delete stateWithoutStorage.features.storage;
  delete stateWithoutStorage.features.live;
  for (const [label, opts] of [['desktop', { viewport: { width: 1280, height: 900 } }], ['phone', { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }]] as const) {
    const ctx = await browser.newContext({ ...opts, colorScheme: 'light' });
    await ctx.addInitScript(() => { localStorage.setItem('ah.view', 'gui'); });
    const storageCalls: string[] = [];
    await ctx.routeWebSocket('**/ws/live**', (ws) => ws.close());
  await ctx.route('**/api/hello**', async (route) => {
      const res = await route.fetch();
      const json = await res.json();
      if (json.features) { delete json.features.storage; delete json.features.live; }
      await route.fulfill({ json });
    });
    await ctx.route('**/api/state**', (route) => route.fulfill({ json: stateWithoutStorage }));
    await ctx.route('**/api/events**', (route) =>
      route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: state\ndata: ${JSON.stringify(stateWithoutStorage)}\n\n` }),
    );
    await ctx.route('**/api/storage**', async (route) => {
      storageCalls.push(route.request().url());
      await route.fulfill({ status: 404, json: { error: 'not found' } });
    });
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#settings/storage`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.storage-panel').count(), 0, `${label}: storage panel hidden`);
    assert.equal(await page.getByRole('button', { name: 'Storage', exact: true }).count(), 0, `${label}: no Storage nav button`);
    if (label === 'phone') assert.equal(await page.locator('.sheet-title', { hasText: 'Storage' }).count(), 0, 'phone: no Storage sheet title');
    assert.deepEqual(storageCalls, [], `${label}: zero /api/storage requests`);
    await ctx.unrouteAll({ behavior: 'wait' });
    await ctx.close();
  }
});

test('retries automatically after an error without pressing anything and keeps prior data beside a later error', { skip, timeout: 60_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  await ctx.addInitScript(() => { localStorage.setItem('ah.view', 'gui'); });
  let calls = 0;
  await ctx.route('**/api/storage**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/storage') {
      calls++;
      if (calls === 1) return route.fulfill({ status: 503, json: { error: 'Host unreachable for a moment.' } });
      if (calls === 3) return route.fulfill({ status: 503, json: { error: 'Connection dropped briefly.' } });
      return route.fulfill({ json: summary });
    }
    return route.fulfill({ json: { items: projects, total: projects.length, countedAt: now, state: 'ready' } });
  });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${ah.port}/#settings/storage`, { waitUntil: 'networkidle' });
  const panel = page.locator('.storage-panel');
  await panel.getByText('Host unreachable for a moment.').waitFor();
  assert.equal(calls, 1);
  // Second attempt succeeds automatically after the 10 s retry without any user press.
  await panel.getByRole('button', { name: /Atlas/ }).waitFor({ timeout: 20_000 });
  assert.equal(await panel.getByText('3.2 GB used by ah').count(), 1);
  assert.equal(await panel.getByText('Host unreachable for a moment.').count(), 0);
  // Coming back into view reloads immediately; a failed refresh keeps prior numbers with the error beside them.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await panel.getByText('Connection dropped briefly.').waitFor();
  assert.equal(await panel.getByText('3.2 GB used by ah').count(), 1, 'prior summary stays visible');
  assert.equal(await panel.getByRole('button', { name: /Atlas/ }).count(), 1, 'prior projects stay visible');
  // Next visibility refresh succeeds and clears the error.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await panel.getByText('Connection dropped briefly.').waitFor({ state: 'detached' });
  assert.equal(await panel.getByText('3.2 GB used by ah').count(), 1);
  await ctx.close();
});

const ageShots = process.env.AH_STORAGE_AGE_SHOTS;
const ageWidths: Array<[string, BrowserContextOptions]> = [
  ['phone', { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }],
  ['computer', { viewport: { width: 1280, height: 900 } }],
];
const ageFiles = [
  { id: 'f1', name: '2026-10-14T09-12-00-000Z-harbor-sketch.png', kind: 'attachments', bytes: 18_400_000, changedAt: now - 45 * 86_400_000, assigned: false },
  { id: 'f2', name: '2026-10-20T16-40-11-000Z-layout-notes.pdf', kind: 'attachments', bytes: 9_600_000, changedAt: now - 39 * 86_400_000, assigned: false },
  { id: 'f3', name: '2026-12-28T11-05-00-000Z-color-study.png', kind: 'attachments', bytes: 4_200_000, changedAt: now - 2 * 86_400_000, assigned: false },
];
for (const [width, options] of ageWidths) for (const theme of ['light', 'dark'] as const) {
  test(`${width}, ${theme}: Storage → Attachments automatic age cleanup preview, turn-on, shorten and turn-off`, { skip, timeout: 60_000 }, async () => {
    if (ageShots) mkdirSync(ageShots, { recursive: true });
    const ctx = await browser.newContext({ ...options, colorScheme: theme });
    await ctx.addInitScript((t) => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', t); }, theme);
    let setting: { days: number | null; lastRunAt: number; lastRemoved: number; lastBytes: number } = { days: null, lastRunAt: 0, lastRemoved: 0, lastBytes: 0 };
    let attachTotal = 420_000_000;
    const puts: Array<{ days: number | null; confirm?: boolean }> = [];
    await ctx.route('**/api/storage**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/api/storage/attachments') {
        if (req.method() === 'PUT') {
          const body = req.postDataJSON() as { days: number | null; confirm?: boolean };
          puts.push(body);
          const tighter = body.days !== null && (setting.days === null || body.days < setting.days);
          if (tighter && body.confirm !== true) return route.fulfill({ status: 400, json: { error: 'confirm before turning on or shortening automatic removal' } });
          if (body.days === null) {
            setting = { ...setting, days: null };
            return route.fulfill({ json: { ...setting, removed: 0, bytes: 0 } });
          }
          if (!tighter) {
            setting = { ...setting, days: body.days };
            return route.fulfill({ json: { ...setting, removed: 0, bytes: 0 } });
          }
          const pruned = body.days === 7 && setting.days === 30 ? { files: 37, bytes: 52_000_000 } : { files: 214, bytes: 340_000_000 };
          attachTotal = Math.max(0, attachTotal - pruned.bytes);
          setting = { days: body.days, lastRunAt: now, lastRemoved: pruned.files, lastBytes: pruned.bytes };
          return route.fulfill({ json: { ...setting, removed: pruned.files, bytes: pruned.bytes } });
        }
        const days = Number(url.searchParams.get('days')) || setting.days || 30;
        const preview = setting.days === 30 && days === 7
          ? { days: 7, files: 37, bytes: 52_000_000, held: null }
          : days === 7
            ? { days: 7, files: 251, bytes: 385_000_000, held: null }
            : { days, files: 214, bytes: 340_000_000, held: null };
        return route.fulfill({ json: { ...setting, preview } });
      }
      if (url.pathname === '/api/storage') {
        const parts = summary.parts.map((p) => (p.kind === 'attachments' ? { ...p, bytes: attachTotal } : p));
        return route.fulfill({ json: { ...summary, parts, automaticCleanup: setting.days !== null } });
      }
      if (url.pathname === '/api/storage/files/attachments') return route.fulfill({ json: { items: ageFiles, total: ageFiles.length, countedAt: now, state: 'ready' } });
      return route.fulfill({ json: { items: projects, total: projects.length, countedAt: now, state: 'ready' } });
    });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://localhost:${ah.port}/#settings/storage/files/attachments`, { waitUntil: 'networkidle' });
    const panel = page.locator('.storage-panel');
    await panel.getByText('Remove old attachments').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await panel.getByText('Off. Files stay until you remove them.').waitFor();
    await panel.getByText(/214 files, 340 MB, sent more than a month ago\./).waitFor();
    await panel.getByText(/Files waiting in a draft, queue, note or job stay\. The text of your conversations stays\./).waitFor();
    const btn = panel.getByRole('button', { name: 'Remove Them and Keep Doing So' });
    await btn.waitFor();
    const overflow = await panel.evaluate((el) => el.scrollWidth > el.clientWidth);
    assert.equal(overflow, false, 'no horizontal overflow before turn-on');
    if (width === 'phone') {
      const tiny = await panel.locator('button, select, input').evaluateAll((els) =>
        els.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 43.5; })
          .map((el) => `${el.tagName}:${el.getBoundingClientRect().height.toFixed(1)}`),
      );
      assert.deepEqual(tiny, [], 'phone targets >= 44px');
    }
    if (ageShots) await page.screenshot({ path: join(ageShots, `attachments-before-${width}-${theme}.png`), fullPage: true });

    // Changing choice before enabling updates the preview without saving.
    const select = panel.locator('#storage-age-select');
    await select.selectOption('7');
    await panel.getByText(/251 files, 385 MB, sent more than a week ago\./).waitFor();
    assert.deepEqual(puts, []);
    await select.selectOption('30');
    await panel.getByText(/214 files, 340 MB, sent more than a month ago\./).waitFor();

    // Turning on saves with confirm: true and switches to the active status line.
    await btn.click();
    await panel.getByText('On: after a month. Last time 214 files, 340 MB.').waitFor();
    assert.equal(await btn.count(), 0);
    assert.deepEqual(puts, [{ days: 30, confirm: true }]);
    if (ageShots) await page.screenshot({ path: join(ageShots, `attachments-after-${width}-${theme}.png`), fullPage: true });

    // Choosing a shorter time while ON shows its preview and button without acting yet; row still says On: after a month.
    await select.selectOption('7');
    await panel.getByText(/37 files, 52 MB, sent more than a week ago\./).waitFor();
    await panel.getByText('On: after a month. Last time 214 files, 340 MB.').waitFor();
    await btn.waitFor();
    assert.equal(puts.length, 1, 'shortening waits for confirmation');
    if (ageShots && width === 'computer' && theme === 'light') {
      await page.screenshot({ path: join(ageShots, 'attachments-shorten-computer-light.png'), fullPage: true });
    }
    await btn.click();
    await panel.getByText('On: after a week. Last time 37 files, 52 MB.').waitFor();
    assert.deepEqual(puts[1], { days: 7, confirm: true });

    // Choosing a longer time changes immediately without confirmation.
    await select.selectOption('30');
    await panel.getByText('On: after a month. Last time 37 files, 52 MB.').waitFor();
    assert.deepEqual(puts[2], { days: 30 });

    // Turning off saves null immediately and shows Off.
    await select.selectOption('');
    await panel.getByText('Off. Files stay until you remove them.').waitFor();
    assert.equal(await select.inputValue(), '');
    assert.deepEqual(puts[3], { days: null });
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}

const convShots: Array<[string, 'light' | 'dark', BrowserContextOptions]> = [
  ['computer', 'light', { viewport: { width: 1280, height: 900 } }],
  ['computer', 'dark', { viewport: { width: 1280, height: 900 } }],
  ['phone', 'light', { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }],
  ['phone', 'dark', { ...devices['iPhone 15 Pro'], viewport: { width: 390, height: 844 } }],
];
for (const [width, theme, options] of convShots) {
  test(`${width}, ${theme}: a removed upload picture in a conversation shows "Removed after a month" while other missing pictures stay unchanged`, { skip, timeout: 60_000 }, async () => {
    if (ageShots) mkdirSync(ageShots, { recursive: true });
    const ctx = await browser.newContext({ ...options, colorScheme: theme });
    await ctx.addInitScript((t) => { localStorage.setItem('ah.view', 'gui'); localStorage.setItem('ah.theme', t); }, theme);
    const gonePath = '/home/studio/.cache/ah/uploads/2026-01-01T00-00-00-000Z-harbor-sketch.png';
    const otherPath = '/home/studio/.cache/ah/uploads/plain-missing.png';
    const baseState = await (await fetch(`http://localhost:${ah.port}/api/state`)).json();
    const fakeWindow = {
      uid: 'conv-age-1', id: '@9', name: 'Harbor review', label: 'Harbor review', title: 'Harbor review',
      preset: 'claude', agent: 'claude', launch: 'claude', feed: 'claude',
      harness: 'claude', harnessId: 'conv-age-1', cwd: '/home/studio/atlas', status: 'idle',
      alive: true, unread: false, pinned: false, queued: 0, activityAt: Math.floor(now / 1000),
    };
    const stateWithConv = { ...baseState, windows: [fakeWindow] };
    await ctx.routeWebSocket('**/ws/live**', (ws) => ws.close());
    await ctx.route('**/api/state**', (route) => route.fulfill({ json: stateWithConv }));
    await ctx.route('**/api/events**', (route) =>
      route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: state\ndata: ${JSON.stringify(stateWithConv)}\n\n` }),
    );
    await ctx.route('**/api/sessions/*/feed/stream**', (route) => {
      const feed = {
        type: 'snapshot', harness: 'claude', reason: 'initial', hasOlder: false,
        entries: [
          { id: 'u1', seq: 1, step: 'message', role: 'user', at: now - 40 * 86_400_000, parts: [{ type: 'text', text: `Check the spacing on the harbor header:\n${gonePath}` }] },
          { id: 'a1', seq: 2, step: 'message', role: 'assistant', at: now - 40 * 86_400_000 + 30_000, parts: [{ type: 'text', text: 'The top margin is 4 px tighter than the sidebar cards. Tightening the header padding to 16 px brings both columns in line.' }] },
          { id: 'u2', seq: 3, step: 'message', role: 'user', at: now - 2 * 86_400_000, parts: [{ type: 'text', text: `Another missing picture:\n${otherPath}` }] },
        ],
      };
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: snapshot\ndata: ${JSON.stringify(feed)}\n\n` });
    });
    await ctx.route('**/api/fs/file**', (route) => {
      const p = new URL(route.request().url()).searchParams.get('path') ?? '';
      if (p === gonePath) return route.fulfill({ status: 404, json: { error: 'Removed after a month', code: 'upload_removed' } });
      return route.fulfill({ status: 404, json: { error: 'no such file' } });
    });
    const page = await ctx.newPage();
    await page.goto(`http://localhost:${ah.port}/#conv-age-1`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.getByText('Removed after a month').waitFor({ timeout: 15_000 });
    assert.equal(await page.getByText('Removed after a month').count(), 1, 'only the aged upload shows Removed after a month');
    // Any other missing one says it isn't there, and never that age removal took it.
    await page.getByText('Picture not found').waitFor({ timeout: 15_000 });
    assert.equal(await page.getByText('Picture not found').count(), 1, 'another missing picture says it is not there');
    if (ageShots) await page.screenshot({ path: join(ageShots, `conversation-removed-${width}-${theme}.png`) });
    await ctx.close();
  });
}
