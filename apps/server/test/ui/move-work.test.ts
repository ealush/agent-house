// Moving a session with its unfinished work, in the page, between two real hosts: what goes and what
// stays is said before the button, the work goes unless you say not, and what looks like a secret
// only when you tick it. AH_MOVE_SHOTS=<dir> saves pictures, light and dark, on a desktop and a phone.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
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
/** While it's there, studio starts no session: one moving there stays on its way. */
let hold: string;
/** There once a session's start has been held. */
let held: string;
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
  // studio's tmux, which waits with a new window while it's told to: 12 s at most, as ah gives tmux 15.
  hold = join(scratch, 'hold');
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  const tmux = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  // ah gives it a window's command in a file (tmuxPrivately), so what's in the file is looked at too.
  held = join(scratch, 'held');
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh
opens() { case "$*" in *new-window*|*new-session*) return 0;; esac; for a in "$@"; do [ -f "$a" ] && grep -qE 'new-(window|session)' "$a" && return 0; done; return 1; }
if [ -e '${hold}' ] && opens "$@"; then : > '${held}'; n=0; while [ -e '${hold}' ] && [ $n -lt 120 ]; do sleep 0.1; n=$((n+1)); done; fi
exec '${tmux}' "$@"
`, { mode: 0o755 });
  const saved = process.env.AH_DIST;
  process.env.AH_DIST = dist;
  try {
    h = await withHost('atlas', () => startHouse({ auth: true, farName: 'studio', env: { far: { PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${bare}.insteadOf`, GIT_CONFIG_VALUE_0: REMOTE } } }));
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
  assert.equal((await http(h.hub, 'POST', `/api/sessions/${uid}/send`, { cookie, body: { text: 'Review the payments refactor on this branch before I open the PR.' } })).status, 200);
  // Just sent, it reads as working for five seconds.
  await sleep(6000);
  await until(async () => ['idle', 'attention'].includes((await win())?.status), 20_000, 'answered');
  return { uid, cwd, win, there: join(realpathSync(join(h.far.dir, 'files')), '.worktrees', 'orbit-api', basename(cwd)) };
}

const DESKTOP: BrowserContextOptions = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 };
const PHONE = { ...devices['iPhone 15'], defaultBrowserType: undefined } as BrowserContextOptions;

/** Light and dark. */
async function pictures(page: Page, label: string) {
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
}

/** The page at `hash`, signed in. */
async function pageAt(hash: string, o: BrowserContextOptions) {
  const ctx = await browser.newContext(o);
  const [name, ...value] = cookie.split('=');
  await ctx.addCookies([{ name, value: value.join('='), url: `http://localhost:${h.hub.port}` }]);
  await ctx.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  // In a picture, folders as they'd be at home.
  if (SHOTS) {
    const homes = [...new Set([join(h.far.dir, 'files'), dirname(h.project)].flatMap((d) => [d, realpathSync(d)]))];
    await page.route(/\/api\/(sessions\/[^/]+\/move|kept|hosts|dir\b.*)$/, async (r) => {
      const res = await r.fetch();
      await r.fulfill({ response: res, body: homes.reduce((t, d) => t.replaceAll(d, '~/code'), await res.text()) });
    });
  }
  // Asked again as it closes: nobody waits for that.
  const close = async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.context().close();
  };
  await page.goto(`http://localhost:${h.hub.port}/#${hash}`, { waitUntil: 'domcontentloaded' });
  return { page, close };
}

async function openMove(uid: string, o = DESKTOP) {
  const { page, close } = await pageAt(uid, o);
  await page.locator('.msg.user').first().waitFor();
  await page.getByRole('button', { name: /^(Session menu|More|Session actions|Menu)/ }).first().click();
  await openLevel(page, 'More');
  await page.getByRole('menuitem', { name: 'Move to Another Machine…' }).click();
  const dialog = page.locator('dialog[open]');
  const go = dialog.getByRole('button', { name: 'Move to studio' });
  const shot = (label: string) => pictures(page, label);
  const ready = () => until(() => go.isEnabled(), 15_000, 'can be moved');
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

  // Not brought: said as plainly, nothing more to agree to, and it's a tick away again.
  await bring.uncheck();
  await dialog.getByText(`The conversation and the commits that aren’t pushed go to studio, into a new clone of acme/orbit-api: ${basename(cwd)}.`).waitFor();
  await dialog.getByText('The folder on atlas stays as it is, with 4 uncommitted changes in it. So does .env: git ignores it, and the agent may need it.').waitFor();
  await ready();
  assert.deepEqual([await anyway.count(), await boxes(), await dialog.getByRole('listitem').count()], [0, 1, 0]);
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
  const one = await openMove(uid, PHONE);
  await one.bring.waitFor();
  await one.ready();
  await one.shot('phone');
  await one.close();
  git(cwd, 'add', '-f', 'deploy.pem');
  git(cwd, 'commit', '-qm', 'Deploy key');
  const two = await openMove(uid, PHONE);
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

test('Settings → Hosts: the copy a moved session left is under its machine, until when, and removed for good', { skip, timeout: 150_000 }, async () => {
  const { uid, cwd, win } = await session('Tidy the importer');
  const kept = join(h.hub.dir, 'state', 'ah', 'kept');
  const before = existsSync(kept) ? readdirSync(kept) : [];
  const move = (more: Record<string, unknown>) => http(h.hub, 'POST', `/api/sessions/${uid}/move`, { headers: { cookie }, body: { hostId: h.farId, prepare: true, bring: { secrets: [] }, ...more }, timeout: 120_000 } as any);
  const plan = await move({ preview: true });
  const out = await move({ acceptWarnings: true, accepted: plan.json().requirements.map((r: any) => r.state) });
  assert.equal(out.status, 200, out.body);
  await until(async () => (await win())?.host?.id === h.farId && existsSync(kept) && readdirSync(kept).length === before.length + 1, 20_000, 'moved, and its copy kept');
  const { page, close } = await pageAt('settings/hosts', DESKTOP);
  const at = (name: string) => page.locator(`.house-hosts [data-host="${name}"]`);
  const copy = at('atlas').locator('.host-kept li', { hasText: 'Tidy the importer' });
  await copy.waitFor();
  const until30 = new Date(Date.now() + 30 * 86_400_000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  assert.ok((await copy.innerText()).includes(`2 files, 1 commit, until ${until30}`), await copy.innerText());
  assert.equal(await at('studio').locator('.host-kept').count(), 0, 'nothing is kept there, and nothing said');
  await pictures(page, 'kept-desktop');
  // On a phone too, however long its folder's path.
  const phone = await pageAt('settings/hosts', PHONE);
  const there = phone.page.locator('.host-kept li', { hasText: 'Tidy the importer' });
  await there.waitFor();
  await there.scrollIntoViewIfNeeded();
  const [button, width] = [await there.getByRole('button').boundingBox(), phone.page.viewportSize()!.width];
  assert.ok(button && button.x > 0 && button.x + button.width <= width, `Remove is on the screen: ${JSON.stringify(button)} of ${width}`);
  await pictures(phone.page, 'kept-phone');
  await phone.close();
  // Asked once, and what's said is what goes.
  const remove = copy.getByRole('button', { name: 'Remove the copy of Tidy the importer' });
  const asked = page.locator('dialog[open]', { hasText: 'Remove the copy of “Tidy the importer”?' });
  await remove.click();
  await asked.getByText(/^This deletes what atlas kept of it: 2 files, 1 commit\. The folder it left stays: /).waitFor();
  await pictures(page, 'kept-remove-desktop');
  await asked.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(readdirSync(kept).length, before.length + 1);
  await remove.click();
  await asked.getByRole('button', { name: 'Remove' }).click();
  await copy.waitFor({ state: 'detached' });
  assert.deepEqual(readdirSync(kept).sort(), before.sort());
  assert.ok(existsSync(join(cwd, 'retry.ts')), 'the folder it left is as it was');
  await close();
  assert.deepEqual(errors, []);
});

test('a page open on it elsewhere says where it’s going, with nothing to resume, and then has it back', { skip, timeout: 150_000 }, async () => {
  for (const [label, o] of [['desktop', DESKTOP], ['phone', { ...PHONE, colorScheme: 'dark' }]] as const) {
    const { uid, win } = await session(`Users latency ${label}`);
    const { page, close } = await pageAt(uid, o);
    await page.locator('.msg.user').first().waitFor();
    // Everything it shows from here on, however briefly.
    await page.evaluate(() => {
      const all: Array<{ pill: string; ways: string[] }> = ((window as any).shown = []);
      const look = () => {
        const page = document.querySelector('.ended-session');
        const now = { pill: page?.querySelector('.pill.ended')?.textContent ?? 'up', ways: [...(page?.querySelectorAll('form button, textarea') ?? [])].map((b) => b.textContent || 'a box') };
        if (JSON.stringify(all.at(-1)) !== JSON.stringify(now)) all.push(now);
      };
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
      look();
    });
    // It stays on its way until the page has been seen: a quick move is over between two looks at it.
    rmSync(held, { force: true });
    writeFileSync(hold, '');
    const move = http(h.hub, 'POST', `/api/sessions/${uid}/move`, { headers: { cookie }, body: { hostId: h.farId, prepare: true, acceptWarnings: true }, timeout: 120_000 } as any);
    try {
      const never = async (why: string) => assert.fail(`${why}\nthe page showed ${JSON.stringify(await page.evaluate(() => (window as any).shown))}`);
      // An answer now is a move that was refused, or a page that never said it: either way there's nothing left to wait for.
      await Promise.race([
        page.getByText('Moving to studio… This can take a minute.').waitFor().catch((e) => never(e.message)),
        move.then(async (r) => {
          // A fast move can finish before the text wait resolves even though the page
          // did say it; the recorded sequence is the evidence, so check it first.
          for (let i = 0; i < 50; i++) {
            const shown = await page.evaluate(() => (window as any).shown);
            if (shown.some((s: any) => s.pill.startsWith('Moving to'))) return;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          await never(`the move ended before the page said it was on its way: ${r.status} ${r.body}`);
        }),
      ]);
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `on-its-way-${label}.png`) });
      await until(() => existsSync(held), 20_000, 'studio’s tmux held the start: without it, a quick move is over unseen');
    } finally {
      rmSync(hold, { force: true });
    }
    const out = await move;
    assert.equal(out.status, 200, out.body);
    await until(async () => (await win())?.host?.id === h.farId, 20_000, 'up there');
    await page.locator('.ended-session').waitFor({ state: 'detached' });
    await page.locator('.msg.user').first().waitFor();
    assert.deepEqual(await page.evaluate(() => (window as any).shown), [{ pill: 'up', ways: [] }, { pill: 'Moving to studio…', ways: [] }, { pill: 'up', ways: [] }]);
    await close();
  }
  assert.deepEqual(errors, []);
});
