// A registered outside agent in the real page, before the registry core serves one: the
// feed and the owner API are answered here with the shapes the reader is built for
// (`external`/`message` beside a claimed name; GET /api/external/agents), so the card, the
// agent's page and the approval card are drawn and pressed as they will be. The claimed
// name beside it keeps its dashed frame and its doubt, unchanged. AH_UI_SHOTS=<dir> saves
// screenshots, light and dark, phone and desktop.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup, signIn, until } from '../helpers.ts';
import { launch, say, startBed } from '../fake-agents.ts';
import { chrome, shotsDir } from './reviewHost.ts';
import { withoutWorker } from './withoutWorker.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_UI_SHOTS');
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
let uid: string;

const entry = (seq: number, text: string, from: Record<string, unknown>) => ({
  seq,
  id: `e${seq}`,
  role: 'user',
  step: 'message',
  at: Date.now() - (4 - seq) * 60_000,
  parts: [{ type: 'text', text }],
  from,
});
const feed = {
  type: 'snapshot',
  reason: 'initial',
  harness: 'claude',
  floor: 1,
  head: 3,
  hasOlder: false,
  entries: [
    entry(1, 'The reader slice is ready to look at.', {
      kind: 'message', event: 'unknown', session: 'a1', title: 'Sender unknown', claims: 'Cosmo',
      type: 'muse', intent: 'question', avatar: '/api/avatars/v1/muse-question.png',
      external: 'xa-0123abcd', message: 'xm-4567efgh',
    }),
    entry(2, 'Same name, no key behind it.', {
      kind: 'message', event: 'unknown', session: 'a1', title: 'Sender unknown', claims: 'Cosmo',
      type: 'muse', intent: 'idle', avatar: '/api/avatars/v1/muse-idle.png',
    }),
    entry(3, 'And nobody named at all.', { kind: 'message', event: 'unknown', session: 'a1', title: 'Sender unknown' }),
  ],
};
const agents = {
  pending: [{
    id: 'xr-1', name: 'Carti', avatarType: 'muse', about: 'Shoham’s Muse, asking to message the chief.',
    fingerprint: 'SHA256:9f2c1ab4', source: 'the command line', askedSpaceIds: ['ah'], permissions: ['message sessions', 'receive replies'], expiresAt: Date.now() + 86_400_000,
    wasRevoked: true,
  }],
  agents: [
    { id: 'xa-0123abcd', name: 'Cosmo', avatarType: 'muse', about: 'Evyatar’s Muse.', state: 'active', fingerprint: 'SHA256:77aa10c3', lastSeenAt: Date.now(), spaceIds: [], allSpaces: true },
    { id: 'xa-old', name: 'Old', avatarType: 'muse', state: 'revoked', fingerprint: 'SHA256:00old', spaceIds: [], allSpaces: false },
  ],
  spaces: [{ id: 'ah', name: 'Ah' }, { id: 'home', name: 'Home' }],
  claimed: { open: true, flipAt: 1803859200 },
};

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-outside-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--logLevel', 'error'], { cwd: root, stdio: 'inherit' });
  }
  // Outside agents on, so the host announces them and the Inbox asks (the answers are mocked below).
  ah = await startBed({ auth: {} }, { AH_DIST: dist, AH_HOSTNAME: 'studio', AH_EXTERNAL_AGENTS: '1' });
  ah.you = await signIn(ah);
  ({ uid } = await launch(ah, 'claude', ah.project, 'Outside agents'));
  await say(ah, uid, 'Look at the outside agent');
  browser = withoutWorker(await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }));
});

after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

/** The page, signed in, with the feed and the owner API answered as the registry will. */
async function open(options: BrowserContextOptions): Promise<{ page: Page; decided: () => unknown[]; close: () => Promise<void> }> {
  const ctx = await browser.newContext(options);
  const [cookie, ...value] = ah.you!.split('=');
  await ctx.addCookies([{ name: cookie, value: value.join('='), url: `http://localhost:${ah.port}` }]);
  // No live socket: streams fall back to HTTP, where the routes below answer them.
  await ctx.routeWebSocket('**/ws/live**', (ws) => ws.close());
  const page = await ctx.newPage();
  const decided: unknown[] = [];
  await page.route('**/feed/stream*', (r) =>
    r.fulfill({ contentType: 'text/event-stream', body: `event: snapshot\ndata: ${JSON.stringify(feed)}\n\n` }),
  );
  await page.route('**/api/external/**', (r) => {
    const req = r.request();
    if (req.method() === 'GET') return r.fulfill({ contentType: 'application/json', body: JSON.stringify(agents) });
    if (new URL(req.url()).pathname === '/api/external/codes')
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ code: 'xac_test-code', expiresAt: Math.floor(Date.now() / 1000) + 600 }) });
    decided.push({ url: new URL(req.url()).pathname, method: req.method(), body: req.postDataJSON() });
    return r.fulfill({ contentType: 'application/json', body: '{}' });
  });
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  return { page, decided: () => decided, close: () => ctx.close() };
}

const shot = async (page: Page, what: string) => {
  await page.addStyleTag({ content: '.msg-time, .turn-at { visibility: hidden }' });
  await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().map((x) => x.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 1000))]));
  if (shots) await page.screenshot({ path: join(shots, `outside-${what}.png`) });
};

for (const [name, options] of [
  ['desktop', { viewport: { width: 1180, height: 820 } }],
  ['phone', devices['iPhone 13']],
] as [string, BrowserContextOptions][]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${name} ${colorScheme}: a registered outside agent, its page, and the approval card`, { skip, timeout: 120_000 }, async () => {
      const { page, decided, close } = await open({ ...options, colorScheme });
      try {
        await page.goto(`http://localhost:${ah.port}/#${uid}`);
        const registered = page.locator('.msg.from.outside', { hasText: 'The reader slice is ready' });
        await registered.waitFor({ timeout: 20_000 });
        assert.match(await registered.innerText(), /Cosmo\s+outside agent/);
        assert.doesNotMatch(await registered.innerText(), /name not verified/);
        const frame = await registered.locator('.from-card').evaluate((e) => getComputedStyle(e).borderTopStyle);
        assert.equal(frame, 'solid', 'a solid, quiet frame');
        const pic = registered.locator('img.claimed-avatar:visible').first();
        await pic.waitFor({ timeout: 20_000 });
        await until(() => pic.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0), 10_000, 'the picture loads');

        // The same name claimed unsigned: dashed, doubted, opens nothing. As before.
        const claimed = page.locator('.msg.from', { hasText: 'Same name, no key' });
        assert.match(await claimed.innerText(), /Cosmo\s+name not verified/);
        assert.equal(await claimed.locator('.from-card').evaluate((e) => getComputedStyle(e).borderTopStyle), 'dashed');
        assert.equal(await claimed.locator('button.outside-name').count(), 0);
        assert.match(await page.locator('.msg.from', { hasText: 'nobody named' }).innerText(), /^Sender unknown/);
        await shot(page, `conversation-${name}-${colorScheme}`);

        // Its name opens its page.
        await registered.locator('button.outside-name').click();
        const dialog = page.locator('dialog.outside-page');
        await dialog.waitFor({ timeout: 20_000 });
        await until(async () => (await dialog.innerText()).includes('Evyatar’s Muse.'), 10_000, 'the agent page read the owner API');
        assert.match(await dialog.innerText(), /Cosmo\s+outside agent/);
        assert.match(await dialog.innerText(), /All spaces \(including future\)/);
        await shot(page, `page-${name}-${colorScheme}`);
        await dialog.getByRole('button', { name: 'Close' }).click();

        // The Inbox card: asked-for Space marked, none pre-ticked; approving sends the ticks.
        await page.goto(`http://localhost:${ah.port}/#sessions`);
        const card = page.locator('.outside-ask', { hasText: 'Carti' });
        await card.waitFor({ timeout: 20_000 });
        assert.match(await page.locator('body').innerText(), /Needs you/);
        assert.match(await card.innerText(), /Carti wants to join Agent House\s+outside agent/);
        assert.match(await card.innerText(), /Until you approve, it cannot send anything/);
        assert.match(await card.innerText(), /Requested: message sessions, receive replies/);
        assert.match(await card.innerText(), /This request expires/);
        assert.match(await card.innerText(), /unsigned words claiming the name are refused/);
        assert.match(await card.innerText(), /was revoked here before/);
        assert.match(await card.innerText(), /inherits none of the old agent/);
        assert.match(await card.innerText(), /Claimed senders are still open on this host until 1 March 2027/);
        assert.match(await card.innerText(), /Ah\s+· asked for/);
        assert.equal(await card.locator('input[type=checkbox]:checked').count(), 0, 'none pre-ticked');
        await shot(page, `approval-${name}-${colorScheme}`);
        await card.getByLabel(/All spaces \(including future\)/).check();
        await shot(page, `approval-all-${name}-${colorScheme}`);
        await card.getByRole('button', { name: 'Approve' }).click();
        await until(() => decided().length === 1, 10_000, 'approved');
        assert.deepEqual(decided(), [{ url: '/api/external/requests/xr-1/approve', method: 'POST', body: { spaceIds: [], allSpaces: true } }]);
        await until(async () => (await card.count()) === 0, 10_000, 'the card is gone once decided');

        // Settings → Outside agents: list, edit Spaces back from all/future, revoke,
        // a revoked agent's rekey state, and a fresh registration code.
        await page.goto(`http://localhost:${ah.port}/#settings/outside-agents`);
        const panel = page.locator('.outside-settings');
        await panel.waitFor({ timeout: 20_000 });
        await until(async () => (await panel.innerText()).includes('All spaces (including future)'), 10_000, 'settings lists the grant');
        assert.match(await panel.innerText(), /Old[\s\S]*Revoked: its key is retired/);
        assert.match(await panel.innerText(), /registers again with a new key/);
        const cosmo = panel.locator('[data-outside-agent="xa-0123abcd"]');
        await cosmo.getByLabel(/All spaces \(including future\)/).uncheck();
        await cosmo.getByLabel(/Home/).check();
        await shot(page, `settings-${name}-${colorScheme}`);
        await cosmo.getByRole('button', { name: 'Save Spaces' }).click();
        await until(() => decided().length === 2, 10_000, 'spaces saved');
        assert.deepEqual(decided()[1], { url: '/api/external/agents/xa-0123abcd/grants', method: 'PUT', body: { spaceIds: ['home'], allSpaces: false } });
        await cosmo.getByRole('button', { name: 'Revoke access…' }).click();
        await cosmo.getByRole('button', { name: 'Revoke Cosmo for good' }).click();
        await until(() => decided().length === 3, 10_000, 'revoked');
        assert.deepEqual(decided()[2], { url: '/api/external/agents/xa-0123abcd/revoke', method: 'POST', body: null });
        await panel.getByRole('button', { name: 'New registration code' }).click();
        await until(async () => (await panel.innerText()).includes('xac_test-code'), 10_000, 'a rekey code');
      } finally {
        await close();
      }
    });
  }
}
