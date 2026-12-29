// A project's setup on a real host, for the tests of its page (checkout-setup.test.ts, checkout-setup-press.test.ts): the host, a browser and
// what they both do there. AH_SETUP_SHOTS=<dir> saves screenshots.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { ensureMigrated } from '../../server/db.ts';
import { bedDir, fakePresets, withHost } from '../fake-agents.ts';
import { cleanup, http, startAh, until, type Ah } from '../helpers.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
export const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
export const SHOTS = process.env.AH_SETUP_SHOTS;
export const DESKTOP = { width: 1440, height: 900 };
export const PHONE = { width: 390, height: 844 };
export const TOKEN = `ghp_${'a1B2'.repeat(9)}`;
/** What pnpm 12 says of a package its registry doesn't have, but for the registry's name. */
export const NOT_FOUND = `Error: ERR_PNPM_FETCH_404

  × installing dependencies
  ╰─▶ Failed to resolve dependency tree: GET https://registry.example/harbor-tariffs: Not Found - 404
      
      Failed to resolve harbor-tariffs@^2.1.0
  help: harbor-tariffs is not in the npm registry, or you have no permission to fetch it.

        No authorization header was set for the request.
`;
export const WHY = 'Failed to resolve dependency tree: GET https://registry.example/harbor-tariffs: Not Found - 404';
/** Its key is in the button's name. */
export const SAVE = /^Save/;

export let ah: Ah;
export let project: string;
export let browser: Browser;
let scratch: string;
export const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: project, encoding: 'utf8' }).trim();
export const propose = (setup?: string, env?: Record<string, string>) => {
  mkdirSync(join(project, '.ah'), { recursive: true });
  writeFileSync(join(project, '.ah', 'workspace.json'), JSON.stringify({ setup, env }));
};
/** As a yes to an agent that asked would have it, which is another test's (trust-once). */
export async function trust() {
  await ah.stop();
  const db = new DatabaseSync(join(ah.dir, 'state', 'ah', 'ah.db'), { timeout: 5000 });
  db.prepare('INSERT INTO "TrustedProject" (project, how, at) VALUES (?, ?, 1)').run(join(project, '.git'), 'yes');
  db.close();
  ah = await withHost('desk', () => ah.restart());
}

/** The host and the browser: for each file's own `before`, since those of one file don't wait for each other. */
export async function up() {
  scratch = mkdtempSync(join(tmpdir(), 'ah-setup-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const bed = bedDir();
  // A name as projects have them, not one that always fits.
  // Its `pnpm` stands before any other, also for a shell whose start-up files set the path anew.
  writeFileSync(join(bed.bin, 'pnpm'), `#!/bin/sh\ncat <<'END'\n${NOT_FOUND}\nEND\nexit 1\n`);
  chmodSync(join(bed.bin, 'pnpm'), 0o755);
  mkdirSync(join(bed.dir, 'home'), { recursive: true });
  writeFileSync(join(bed.dir, 'home', '.bash_profile'), `PATH='${bed.bin}':"$PATH"\nPS1='$ '\n[ -e ~/asks ] && read -p 'Update now? ' x\n`);
  project = join(dirname(bed.project), 'harbor-billing-service');
  renameSync(bed.project, project);
  writeFileSync(join(project, '.gitignore'), '.env*\n*.log\nmade\n');
  writeFileSync(join(project, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  git('add', '.');
  git('commit', '-qm', 'a lockfile');
  writeFileSync(join(project, '.env.local'), `TOKEN=${TOKEN}\n`);
  writeFileSync(join(project, 'debug.log'), 'nothing much\n'.repeat(200));
  const file = join(bed.dir, 'state', 'ah', 'ah.db');
  mkdirSync(join(bed.dir, 'state', 'ah'), { recursive: true });
  await ensureMigrated(file);
  // For this file's own process, and so for a host it starts again too.
  process.env.AH_DIST = dist;
  ah = await withHost('desk', () => startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: fakePresets(bed.bin) }, bed.dir));
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
}

export async function down() {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}

export async function device() {
  const ctx = await browser.newContext({ viewport: DESKTOP });
  await ctx.addInitScript((at) => {
    localStorage.setItem('ah.lastCwd.desk', at);
    localStorage.setItem('ah.lastPreset', 'claude');
    localStorage.setItem('ah.view', 'gui');
  }, project);
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const answers: Record<string, any>[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PUT' && new URL(r.url()).pathname === '/api/checkouts/setup') answers.push(r.postDataJSON());
  });
  return { page, answers };
}
export const form = (page: Page) => page.locator('.new-session');
export const line = (page: Page) => form(page).locator('.ns-settings').getByRole('button', { name: /^Setup / });
export const lineSays = async (page: Page) => (await line(page).innerText()).replace(/\s+/g, ' ').trim();
export const sheet = (page: Page) => page.getByRole('dialog', { name: 'Setup', exact: true });
export const command = (page: Page) => sheet(page).getByRole('textbox', { name: 'Command' });
/** What stands first on the page. */
export const first = async (page: Page) => (await sheet(page).locator('.setup-page > p').first().innerText()).trim();
/** The line is there whole: none of it is under its box's edge. */
export const whole = async (page: Page) => assert.ok(await command(page).evaluate((el) => el.clientHeight >= el.scrollHeight && el.clientHeight > 20), 'the whole line shows');
/** What went wrong and the buttons are in sight, however long the page is. */
export const inSight = async (page: Page, what: ReturnType<typeof sheet>) => {
  // Until it has stood there for a second nothing takes a press.
  await sheet(page).locator('.actions .primary:not([data-rests])').waitFor();
  const [at, box] = [(await what.boundingBox())!, (await sheet(page).boundingBox())!];
  assert.ok(at.y >= box.y && at.y + at.height <= box.y + box.height + 0.5, `${JSON.stringify(at)} is in ${JSON.stringify(box)}`);
  assert.ok(await what.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), 'and nothing covers it');
};
export const save = (page: Page) => sheet(page).getByRole('button', { name: SAVE }).click();
/** Its page opens at its chip, whatever opened it, with the command, the files and the buttons in sight as it opens. */
export async function atItsChip(page: Page) {
  // Come to rest: it grows into its place.
  await sheet(page).evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))));
  const [chip, box] = [(await line(page).boundingBox())!, (await sheet(page).boundingBox())!];
  assert.ok(Math.abs(box.x - chip.x) <= 1, `beside its chip: ${JSON.stringify([chip, box])}`);
  assert.ok(box.y <= chip.y + chip.height + 10 && box.y >= 0 && box.y + box.height <= DESKTOP.height - 14, `at it, and in the window: ${JSON.stringify([chip, box])}`);
  const body = sheet(page).locator('.setup-page');
  assert.ok(await body.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), 'nothing to scroll');
  for (const it of [command(page), sheet(page).getByRole('checkbox').last(), sheet(page).locator('.actions .primary')]) await inSight(page, it);
  return { chip, box };
}
/** Once it and its buttons stand where they stay: another width draws it anew, on a busy computer some time after. */
export async function atRest(it: Locator) {
  let [was, same] = ['', 0];
  await until(async () => {
    const now = await it.evaluate((el) => JSON.stringify([innerWidth, ...[el, ...el.querySelectorAll('button')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })]), undefined, { timeout: 2000 }).catch(() => '');
    same = now && now === was ? same + 1 : 0;
    was = now;
    return same >= 4;
  }, 15_000, 'it stands still');
}
export async function openNew(page: Page) {
  await page.goto('about:blank');
  await page.goto(`http://localhost:${ah.port}/#new`, { waitUntil: 'domcontentloaded' });
  await form(page).waitFor();
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('.new-session .send-btn')?.disabled === false);
}
export async function start(page: Page) {
  // Where the setup's page has just closed over it, a press is taken a second later.
  await sheet(page).waitFor({ state: 'detached' });
  const button = form(page).getByRole('button', { name: /^Start/ });
  await rested(button);
  await button.click();
  await page.waitForFunction(() => /^#[\w-]{6,}$/.test(location.hash) && location.hash !== '#new', undefined, { timeout: 30_000 }).catch(async () => {
    assert.fail(`no session was opened: ${JSON.stringify([await button.innerText(), await form(page).innerText()])}`);
  });
}
export const theme = (page: Page, to: string) => page.evaluate((t) => { localStorage.setItem('ah.theme', t); window.dispatchEvent(new StorageEvent('storage', { key: 'ah.theme', newValue: t })); document.documentElement.dataset.theme = t; }, to);
/** In both palettes, on a computer and on a phone. */
export async function shoot(page: Page, name: string, /** Opens again what a change of size closed. */ again = async () => {}) {
  if (!SHOTS) return;
  for (const look of ['light', 'dark']) {
    await theme(page, look);
    for (const [kind, viewport] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(700);
      await again();
      await page.screenshot({ path: join(SHOTS, `${name}-${kind}-${look}.png`) });
    }
  }
  await theme(page, 'light');
  await page.setViewportSize(DESKTOP);
  await page.waitForTimeout(300);
}
export const newest = () => git('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).pop()!.slice(9);

/** Twice at the same place, or the same key twice, the second `ms` after the first: what a quick finger does, whatever comes up there meanwhile. */
export async function twice(page: Page, at: Locator | string, ms: number) {
  if (typeof at === 'string') {
    await page.keyboard.press(at);
    await page.waitForTimeout(ms);
    return page.keyboard.press(at);
  }
  const box = (await at.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.click(x, y);
  await page.waitForTimeout(ms);
  await page.mouse.click(x, y);
}
/**
 * From now on the page itself notes when the setup's page goes and when a press begins; answers how long after it the last one came.
 * On a busy computer one that was to come after 300 ms can come after more than a second, and then it counts, as it should.
 */
export async function timed(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const at = ((window as any).setupTimes = { gone: 0, pressed: 0 });
    const watch = new MutationObserver(() => {
      if (document.querySelector('.setup-form')) return;
      at.gone = performance.now();
      watch.disconnect();
    });
    watch.observe(document.documentElement, { childList: true, subtree: true });
    for (const kind of ['pointerdown', 'keydown']) window.addEventListener(kind, () => (at.pressed = performance.now()), true);
  });
  return () => page.evaluate(() => { const at = (window as any).setupTimes; return Math.round(at.pressed - at.gone); });
}
/** It can be pressed: it has stood there long enough. */
export const rested = (button: Locator) => button.and(button.page().locator(':not([data-rests]):enabled')).waitFor();
