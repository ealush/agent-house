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
  { id: 'garden', name: 'Garden', bytes: 1_440_000_000, lastUsedAt: now, worktrees: 2, estimated: true, parts: [{ kind: 'search', bytes: 1_100_000_000 }, { kind: 'copies', bytes: 340_000_000 }], sessionCount: 42 },
  { id: 'lantern', name: 'Lantern', bytes: 620_000_000, lastUsedAt: now - 86400_000, worktrees: 0, estimated: true, parts: [{ kind: 'search', bytes: 500_000_000 }, { kind: 'copies', bytes: 120_000_000 }], sessionCount: 18 },
  { id: 'paper', name: 'Paper Boat', bytes: 260_000_000, lastUsedAt: now, worktrees: 1, estimated: true, parts: [{ kind: 'search', bytes: 200_000_000 }, { kind: 'copies', bytes: 60_000_000 }], sessionCount: 9 },
];
const summary: StorageSummary = {
  host: 'Studio computer', state: 'ready', countedAt: now, partial: false, totalBytes: 3_180_000_000,
  availableBytes: 81_200_000_000, agentBytes: 3_200_000_000, freeDatabaseBytes: 80_000_000,
  parts: [{ kind: 'search', bytes: 1_800_000_000 }, { kind: 'archive', bytes: 0 }, { kind: 'copies', bytes: 800_000_000 }, { kind: 'attachments', bytes: 420_000_000 }, { kind: 'other', bytes: 160_000_000 }],
  projectCount: 3, projectBytes: 2_320_000_000, assignedParts: [{ kind: 'search', bytes: 1_800_000_000 }, { kind: 'copies', bytes: 520_000_000 }], automaticCleanup: false,
};
const sessions: StoredSession[] = ['Arrange the garden', 'A clearer welcome', 'Bring the colors together'].map((title, i) => ({ id: `session-${i}`, title, bytes: [640_000_000, 460_000_000, 340_000_000][i], lastUsedAt: now, estimated: true }));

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
    await panel.getByRole('button', { name: /Garden/ }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.fonts.check('14px "Rubik Variable"')), true);
    assert.equal(await panel.getByText('3.2 GB used by ah').count(), 1);
    assert.equal(await panel.getByText('Agents’ own files: 3.2 GB, not counted here').count(), 1);
    const small = await panel.locator('*').evaluateAll((elements) => elements.filter((el) => el.textContent?.trim() && getComputedStyle(el).fontSize !== '0px' && parseFloat(getComputedStyle(el).fontSize) < 12).map((el) => el.tagName));
    assert.deepEqual(small, [], 'readable phone type');
    const overflow = await panel.evaluate((el) => el.scrollWidth > el.clientWidth);
    assert.equal(overflow, false, 'no horizontal overflow');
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
    await panel.getByRole('button', { name: /Garden/ }).waitFor({ state: 'detached' });
    assert.equal(await panel.getByText('No matching projects or categories.').count(), 0);
    await search.fill('');
    await panel.getByLabel('Sort projects').selectOption('name');
    await panel.getByRole('button', { name: /Garden/ }).click();
    await panel.getByText('Arrange the garden', { exact: true }).waitFor();
    if (shots) await page.screenshot({ path: join(shots, `storage-project-${width}-${theme}.png`), fullPage: true });
    await panel.getByRole('button', { name: 'Storage', exact: true }).click();
    await panel.getByRole('button', { name: /Clean up automatically/ }).click();
    await panel.getByRole('heading', { name: 'Automatic cleanup' }).waitFor();
    assert.equal(await panel.getByText('Off', { exact: true }).count(), 1);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
}
