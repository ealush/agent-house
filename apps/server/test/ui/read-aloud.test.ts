// Read Aloud on the web, as the app's (VOX-04 · VOX-07): an agent's message, from its menu, said by the
// host's reading subscription a piece at a time (the next asked for as one plays), at this device's
// speed; a pill says what it's doing and stops it; the lock screen's controls (Media Session) and a
// kept-on screen while it reads. Real page → disposable host → a speech provider stand-in that reads
// text as a real WAV (voiceHost.ts). AH_VOICE_SHOTS=<dir> also writes the PR's screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { until } from '../helpers.ts';
import { chrome, desktop, phone, voiceHost, WIDTHS, type VoiceHost } from './voiceHost.ts';

const skip = chrome ? false : 'no Chromium';
const shots = process.env.AH_VOICE_SHOTS;
let host: VoiceHost;
let uid: string;
const ORPHEUS = 'canopylabs/orpheus-v1-english';

before(async () => {
  if (skip) return;
  host = await voiceHost();
  uid = await host.session('Reading');
  if (shots) mkdirSync(shots, { recursive: true });
});
after(async () => {
  if (host) await host.stop();
});

/** What the page plays and keeps awake: each piece's rate, the lock screen's state, the wake lock. */
const watch = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { rates: number[]; wake: string[] };
    w.rates = [];
    w.wake = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.startsWith('blob:')) w.rates.push(this.playbackRate);
      return play.call(this);
    };
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async () => {
          w.wake.push('on');
          const s = { released: false, release: async () => ((s.released = true), w.wake.push('off')) };
          return s;
        },
      },
    });
  });

async function openReply(page: Page, viewport: 'desktop' | 'phone' = 'desktop') {
  const reply = page.locator('.gui-feed > .msg.agent').last();
  await reply.waitFor({ timeout: 20_000 });
  if (viewport === 'phone') await reply.locator('p').first().tap();
  else {
    await reply.hover();
    await reply.getByRole('button', { name: 'More for this message' }).click();
  }
  const menu = page.getByRole('menu', { name: 'The agent’s message' });
  await menu.waitFor();
  return menu;
}

test('desktop: Read Aloud from a reply’s menu: read by the host a piece at a time at this device’s speed, a pill to stop it, the lock screen’s controls, the screen kept on', { skip, timeout: 120_000 }, async () => {
  await host.use({ reading: { subscriptionId: host.groq, model: ORPHEUS, voice: 'hannah', narration: 'warm' } });
  const { ctx, page, errors } = await host.open(desktop, uid);
  await watch(page);
  await page.addInitScript(() => localStorage.setItem('ah.readAloudSpeed', 'faster'));
  await page.reload();
  const spokeBefore = host.provider.spoken().length;
  const menu = await openReply(page);
  await menu.getByRole('menuitem', { name: 'Read Aloud' }).click();
  const pill = page.locator('.reading-pill');
  await pill.filter({ hasText: 'Reading Aloud' }).waitFor({ timeout: 10_000 });
  // The message, said without its marks: its words, its list, its code named.
  // As the provider gets them: the host puts the narration first ("[warm] ").
  const said = host.provider.spoken().slice(spokeBefore).map((t) => t.replace(/^\[\w+\] /, ''));
  // (This piece and the next are asked for together, so they can reach the provider in either order.)
  assert.ok(said.some((s) => s.startsWith('Step 30 is done. I read the module and moved the sort out of the render path.')), said.join(' | '));
  assert.ok(said.join(' ').includes('TypeScript code, 1 line.'), said.join(' | '));
  assert.ok(said.every((s) => s.length <= 193), 'each piece within what the reader takes (Orpheus, less the narration)');
  assert.ok(said.length <= 2, `this piece and the next, no more (${said.length})`);
  // At this device's speed, pitch kept; the lock screen knows it; the screen stays on.
  // (The first play is the press's blip of silence, which lets Safari play the rest.)
  assert.equal(await page.evaluate(() => (window as unknown as { rates: number[] }).rates.at(-1)), 1.2);
  assert.deepEqual(await page.evaluate(() => ({ title: navigator.mediaSession.metadata?.title, artist: navigator.mediaSession.metadata?.artist, state: navigator.mediaSession.playbackState })), { title: 'Reading Aloud', artist: 'Reading', state: 'playing' });
  assert.deepEqual(await page.evaluate(() => (window as unknown as { wake: string[] }).wake), ['on']);
  // Its menu says Stop Reading now; the pill's Stop ends it.
  const again = await openReply(page);
  await again.getByRole('menuitem', { name: 'Stop Reading' }).waitFor();
  await page.keyboard.press('Escape');
  await pill.getByRole('button', { name: 'Stop' }).click();
  await pill.waitFor({ state: 'detached', timeout: 3000 });
  await until(() => page.evaluate(() => (window as unknown as { wake: string[] }).wake.join(',') === 'on,off'), 3000, 'the screen let go');
  const asked = host.provider.spoken().length;
  await page.waitForTimeout(1500);
  assert.equal(host.provider.spoken().length, asked, 'nothing more asked once stopped');
  assert.equal(await page.evaluate(() => navigator.mediaSession.playbackState), 'none');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('desktop: read to its end the pill goes by itself; nobody reading says where to pick a voice; dictating, it won’t start', { skip, timeout: 120_000 }, async () => {
  await host.use({ reading: { subscriptionId: host.groq, model: ORPHEUS, voice: 'hannah', narration: 'warm' } });
  const { ctx, page, errors } = await host.open(desktop, uid);
  const pill = page.locator('.reading-pill');
  await (await openReply(page)).getByRole('menuitem', { name: 'Read Aloud' }).click();
  await pill.filter({ hasText: 'Reading Aloud' }).waitFor({ timeout: 10_000 });
  await pill.waitFor({ state: 'detached', timeout: 30_000 });

  await host.use({ reading: null });
  await (await openReply(page)).getByRole('menuitem', { name: 'Read Aloud' }).click();
  await page.locator('.toast').filter({ hasText: 'Pick a voice to read aloud in Settings → Voice' }).waitFor({ timeout: 5000 });
  await pill.waitFor({ state: 'detached', timeout: 2000 });

  await host.use({ reading: { subscriptionId: host.groq, model: ORPHEUS, voice: 'hannah', narration: 'warm' }, speech: { subscriptionId: host.groq, model: 'whisper-large-v3-turbo' } });
  // Read again, so the host hears it (the fake microphone): the browser's own recognizer ends at once on CI.
  await page.reload();
  await page.getByRole('button', { name: 'Dictate', exact: true }).waitFor({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Dictate', exact: true }).click();
  await page.getByRole('button', { name: 'Stop dictation' }).waitFor({ timeout: 5000 });
  await (await openReply(page)).getByRole('menuitem', { name: 'Read Aloud' }).click();
  await page.locator('.toast').filter({ hasText: 'Can’t read aloud while you’re dictating' }).waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Cancel Dictation' }).click();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('phone: a tap on a reply opens its menu with Read Aloud', { skip, timeout: 90_000 }, async () => {
  await host.use({ reading: { subscriptionId: host.groq, model: ORPHEUS, voice: 'hannah', narration: 'warm' } });
  const { ctx, page, errors } = await host.open(phone, uid);
  // The piece after the first is still on its way when it's stopped.
  let asked = 0;
  await page.route('**/api/voice/speak', (route) => (++asked === 1 ? route.continue() : undefined));
  const menu = await openReply(page, 'phone');
  await menu.getByRole('menuitem', { name: 'Read Aloud' }).click();
  await page.locator('.reading-pill').filter({ hasText: /Reading Aloud|Getting Audio/ }).waitFor({ timeout: 10_000 });
  await until(() => asked === 2, 10_000, 'the next piece asked for');
  await page.locator('.reading-pill').getByRole('button', { name: 'Stop' }).tap();
  await page.locator('.reading-pill').waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('screenshots for the PR: Read Aloud', { skip: skip || (!shots && 'set AH_VOICE_SHOTS'), timeout: 300_000 }, async () => {
  await host.use({ reading: { subscriptionId: host.groq, model: ORPHEUS, voice: 'hannah', narration: 'warm' } });
  for (const theme of ['light', 'dark'] as const)
    for (const [w, options] of WIDTHS) {
      const { ctx, page } = await host.open(options, uid, theme);
      const touch = !!options.hasTouch;
      const menu = await openReply(page, touch ? 'phone' : 'desktop');
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(shots!, `read-menu-${w}-${theme}.png`) });
      // (Run on the layer below for the PR's before, where the menu has no Read Aloud.)
      const read = menu.getByRole('menuitem', { name: 'Read Aloud' });
      if (await read.count()) {
        await read.click();
        await page.locator('.reading-pill').filter({ hasText: 'Reading Aloud' }).waitFor({ timeout: 10_000 });
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(shots!, `reading-${w}-${theme}.png`) });
        await page.locator('.reading-pill').getByRole('button', { name: 'Stop' }).click();
      }
      await ctx.close();
    }
});
