// Moving a session with its unfinished work, in the page, between two real hosts: what goes and what
// stays is said before the button, the work goes unless you say not, and what looks like a secret
// only when you tick it. AH_MOVE_SHOTS=<dir> saves pictures, light and dark, on a desktop and a phone.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions } from 'playwright-core';
import { http, signIn, sleep, until } from '../helpers.ts';
import { withHost } from '../fake-agents.ts';
import { startHouse, type House } from '../hosts-bed.ts';
import { openLevel } from './menus.ts';
import { withoutWorker } from './withoutWorker.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHROME = [process.env.AH_CHROMIUM, chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p): p is string => !!p && existsSync(p));
const skip = CHROME ? false : 'no Chromium or Chrome (set AH_CHROMIUM)';
const SHOTS = process.env.AH_MOVE_SHOTS;
const REMOTE = 'https://github.example/acme/orbit-api';

let h: House;
let browser: Browser;
let scratch: string;
let cookie: string;
let project: string;
const errors: string[] = [];
/** Its own name and settings, and none of this machine's: a runner has none. */
const git = (d: string, ...a: string[]) =>
  execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();

before(async () => {
  if (skip) return;
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'ah-move-')));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  const bare = join(scratch, 'orbit-api.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    h = await withHost('atlas', () => startHouse({ auth: true, farName: 'studio', env: { far: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${bare}.insteadOf`, GIT_CONFIG_VALUE_0: REMOTE } } }));
  } finally {
    if (saved === undefined) delete process.env.AH_DIST;
    else process.env.AH_DIST = saved;
  }
  // Named as it would be: its folder's name is on screen.
  project = join(dirname(h.project), 'orbit-api');
  cpSync(h.project, project, { recursive: true });
  writeFileSync(join(project, '.gitignore'), '.env\nnode_modules/\n');
  git(project, 'add', '.');
  git(project, 'commit', '-qm', 'ignore');
  git(project, 'remote', 'add', 'origin', REMOTE);
  git(project, 'config', `url.${bare}.pushInsteadOf`, REMOTE);
  git(project, 'push', '-q', 'origin', 'main');
  cookie = await signIn(h.hub);
  // The shells a House starts with aren't part of it.
  if (SHOTS) for (const w of (await http(h.hub, 'GET', '/api/state', { token: h.hub.localToken() })).json().windows) await http(h.hub, 'POST', `/api/sessions/${w.uid}/terminate`, { token: h.hub.localToken() });
  browser = withoutWorker(await chromium.launch({ executablePath: CHROME }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close();
  await h?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** A session in a worktree of its own with a commit that isn't pushed, changes, and two files that look like secrets. */
async function session(label: string) {
  const token = h.hub.localToken();
  const r = await http(h.hub, 'POST', '/api/windows', { token, body: { preset: 'claude', worktree: true, cwd: project, label } });
  assert.equal(r.status, 201, r.body);
  const uid = r.json().uid as string;
  const win = async () => (await http(h.hub, 'GET', '/api/state', { token })).json().windows.find((w: any) => w.uid === uid);
  await until(async () => (await win())?.harnessId, 20_000, 'up');
  const cwd = realpathSync(git(project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).at(-1)!.slice(9));
  writeFileSync(join(cwd, 'retry.ts'), 'export const tries = 3;\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', 'Retry a payment');
  writeFileSync(join(cwd, 'retry.ts'), 'export const tries = 5;\n');
  for (const [name, text] of [['notes.md', '# Payments\n'], ['.env', 'A=1\n'], ['.env.local', 'A=2\n'], ['deploy.pem', 'not one really']]) writeFileSync(join(cwd, name), text);
  assert.equal((await http(h.hub, 'POST', `/api/sessions/${uid}/send`, { token, body: { text: 'Review the payments refactor on this branch before I open the PR.' } })).status, 200);
  // Just sent, it reads as working for five seconds.
  await sleep(6000);
  await until(async () => ['idle', 'attention'].includes((await win())?.status), 20_000, 'answered');
  return { uid, cwd, win, there: join(realpathSync(join(h.far.dir, 'files')), '.worktrees', 'orbit-api', basename(cwd)) };
}

async function openMove(uid: string, o: BrowserContextOptions = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 }) {
  const ctx = await browser.newContext(o);
  const [name, ...value] = cookie.split('=');
  await ctx.addCookies([{ name, value: value.join('='), url: `http://localhost:${h.hub.port}` }]);
  await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  // In a picture, folders as they'd be at home.
  if (SHOTS) {
    const files = realpathSync(join(h.far.dir, 'files'));
    await page.route('**/api/sessions/*/move', async (r) => {
      const res = await r.fetch();
      await r.fulfill({ response: res, body: (await res.text()).replaceAll(files, '~/code') });
    });
  }
  await page.goto(`http://localhost:${h.hub.port}/#${uid}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.msg.user').first().waitFor();
  await page.getByRole('button', { name: /^(Session menu|More|Session actions|Menu)/ }).first().click();
  await openLevel(page, 'More');
  await page.getByRole('menuitem', { name: 'Move to Another Machine…' }).click();
  const dialog = page.locator('dialog[open]');
  const go = dialog.getByRole('button', { name: 'Move to studio' });
  const shot = async (label: string) => {
    if (!SHOTS) return;
    // No clock in it.
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('main *, .gui *')) if (!el.children.length && /^\d{1,2}:\d{2}\s?([AP]M)?$/.test(el.textContent?.trim() ?? '')) el.style.visibility = 'hidden';
    });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(SHOTS, `${label}-${scheme}.png`) });
    }
  };
  const ready = () => until(() => go.isEnabled(), 15_000, 'can be moved');
  // Asked again as it closes: nobody waits for that.
  const close = async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.context().close();
  };
  return { page, close, dialog, go, shot, ready, bring: dialog.getByLabel('Bring its unfinished work'), anyway: dialog.getByLabel('Move it anyway') };
}

test('its unfinished work goes unless you say not: what goes and stays is said, and a secret only goes ticked', { skip, timeout: 150_000 }, async () => {
  const { uid, cwd, there, win } = await session('Payments review');
  const { page, close, dialog, go, shot, ready, bring, anyway } = await openMove(uid);
  await bring.waitFor();
  await ready();
  const boxes = () => dialog.getByRole('checkbox').count();
  // Ticked from the start; the two that look like secrets aren't; and nothing else to agree to.
  assert.deepEqual([await bring.isChecked(), await dialog.getByLabel('.env.local').isChecked(), await dialog.getByLabel('deploy.pem').isChecked(), await anyway.count(), await boxes()], [true, false, false, 0, 3]);
  const text = await dialog.innerText();
  assert.ok(text.includes(`2 files of unfinished work and the commits that aren’t pushed go to studio, into a new clone of acme/orbit-api: ${basename(cwd)}.`), text);
  assert.ok(text.includes('The folder on atlas stays as it is, with .env in it: git ignores it, and the agent may need it. A copy of this work is kept there for 30 days.'), text);
  assert.match(text, /These look like secrets\. They stay on atlas unless you tick them\./);
  await shot('desktop');

  // Not brought: that it stays is to be agreed to, as before, and it's a tick away again.
  await bring.uncheck();
  await anyway.waitFor();
  assert.deepEqual([await go.isEnabled(), await boxes()], [false, 2]);
  assert.match(await dialog.innerText(), /uncommitted changes on atlas stay there/);
  await shot('desktop-not-brought');
  await bring.check();
  await dialog.getByText('These look like secrets').waitFor();

  // A folder you name takes none.
  const field = dialog.getByLabel('Folder on studio');
  await field.fill(join(h.far.dir, 'files'));
  await dialog.getByText(/^Its unfinished work stays on atlas/).waitFor();
  assert.deepEqual([await bring.count(), await go.isEnabled()], [0, false]);
  await field.fill('');
  await bring.waitFor();

  // One ticked: it's counted, and it's the one that goes.
  await dialog.getByLabel('.env.local').check();
  await dialog.getByText(/^3 files of unfinished work/).waitFor();
  await ready();
  await go.click();
  await page.locator('.toast', { hasText: 'Moved to studio' }).waitFor({ timeout: 60_000 });
  await until(async () => (await win())?.host?.id === h.farId, 20_000, 'there');
  assert.deepEqual([readFileSync(join(there, 'retry.ts'), 'utf8'), readFileSync(join(there, '.env.local'), 'utf8'), existsSync(join(there, 'deploy.pem')), existsSync(join(there, '.env'))], ['export const tries = 5;\n', 'A=2\n', false, false]);
  assert.ok(existsSync(join(cwd, 'deploy.pem')) && existsSync(join(cwd, '.env.local')));
  await close();
  assert.deepEqual(errors, []);
});

test('on a phone; and a secret in a commit that isn’t pushed is agreed to by itself', { skip, timeout: 150_000 }, async () => {
  const { uid, cwd } = await session('Rotate API keys');
  const phone = { ...devices['iPhone 15'], defaultBrowserType: undefined } as BrowserContextOptions;
  const one = await openMove(uid, phone);
  await one.bring.waitFor();
  await one.ready();
  await one.shot('phone');
  await one.close();
  git(cwd, 'add', '-f', 'deploy.pem');
  git(cwd, 'commit', '-qm', 'Deploy key');
  const two = await openMove(uid, phone);
  await two.anyway.waitFor();
  assert.match(await two.dialog.innerText(), /Commits that aren’t pushed have what looks like a secret in deploy\.pem\. .* the copy atlas keeps for 30 days/);
  assert.equal(await two.go.isEnabled(), false);
  await two.shot('phone-committed');
  await two.anyway.check();
  await two.ready();
  // What's agreed to is what's shown: another list, and it's asked again.
  await two.dialog.getByLabel('.env.local').check();
  await until(async () => !(await two.anyway.isChecked()), 10_000, 'asked again');
  await two.close();
  assert.deepEqual(errors, []);
});
