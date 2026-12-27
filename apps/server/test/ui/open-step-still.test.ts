// A step that's open unfolds when you open it, or as it comes in while you watch. Drawn again with its conversation
// (another session and back, the terminal and back) it's simply open: it used to unfold each time, and push
// everything under it down as the page came in.
//
// Real page → disposable host (stand-in agents) → Chromium. No production state.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { cleanup } from '../helpers.ts';
import { launch, say, startBed, transcriptFile } from '../fake-agents.ts';
import { chrome } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;
const uids: string[] = [];
let plan: (uid: string, id: string, then: string) => void;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-step-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  [ah, browser] = await Promise.all([startBed({}, { AH_DIST: dist }), chromium.launch({ executablePath: chrome })]);
  const files = new Map<string, { file: string; id: string }>();
  let n = 0;
  plan = (uid, id, then) => {
    const { file, id: sessionId } = files.get(uid)!;
    const line = (type: 'assistant' | 'user', content: object[]) => appendFileSync(file, `${JSON.stringify({ type, uuid: `plan-${n}`, timestamp: new Date(Date.now() + ++n).toISOString(), sessionId, message: { role: type, content } })}\n`);
    line('assistant', [{ type: 'tool_use', id, name: 'TodoWrite', input: { todos: ['Read the notes', 'Sort them', 'Write it up', 'Check the links'].map((content) => ({ content, activeForm: content, status: 'pending' })) } }]);
    line('user', [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: false }]);
    line('assistant', [{ type: 'text', text: then }]);
  };
  await Promise.all(
    ['First', 'Second'].map(async (label, i) => {
      const w = await launch(ah, 'claude', ah.project, label);
      await say(ah, w.uid, 'Plan it');
      files.set(w.uid, { file: transcriptFile(ah, w.harnessId)!, id: w.harnessId });
      uids[i] = w.uid;
      plan(w.uid, `t${i}`, 'That is the plan.');
    }),
  );
});
after(async () => {
  await browser?.close();
  if (ah) await cleanup(ah);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect!.getComputedTiming().endTime === Infinity));

/** Whatever `act` draws: the open step's height, and where the words under it are in the conversation, in each frame from the first that has them. */
async function frames(page: Page, act: () => Promise<unknown>) {
  const seen = page.evaluate(
    () =>
      new Promise<{ step: number; words: number }[]>((done) => {
        const old = new Set(document.querySelectorAll('.tool-body'));
        const out: { step: number; words: number }[] = [];
        const look = () => {
          const step = [...document.querySelectorAll<HTMLElement>('.tool-body')].find((e) => !old.has(e));
          if (step) {
            const words = step.closest('.turn')!.lastElementChild as HTMLElement;
            // Laid out, not drawn: the page itself comes in from the side.
            out.push({ step: step.offsetHeight, words: words.offsetTop });
          }
          if (out.length < 30) requestAnimationFrame(look);
          else done(out);
        };
        look();
      }),
  );
  await act();
  return seen;
}
/** Every height and place there was. One of each: nothing moved. */
const kinds = (seen: { step: number; words: number }[]) => [...new Set(seen.map((s) => `${s.step} ${s.words}`))];

async function open(options: BrowserContextOptions) {
  const ctx = await browser.newContext(options);
  const page = await ctx.newPage();
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${uids[0]}`, { waitUntil: 'networkidle' });
  await page.locator('.tool-body').waitFor();
  await settled(page);
  // Ten times as long: whatever unfolds is seen unfolding, on a busy machine too.
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
  return { ctx, page };
}

for (const [where, options] of [
  ['computer', { viewport: { width: 1280, height: 800 } }],
  ['phone', { ...devices['iPhone 15 Pro'] }],
  ['computer, Reduce Motion', { viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' }],
] as [string, BrowserContextOptions][]) {
  test(`${where}: a session with an open step comes as it is, each time`, { skip, timeout: 60_000 }, async () => {
    const { ctx, page } = await open(options);
    for (const uid of [uids[1], uids[0], uids[1]]) {
      const seen = kinds(await frames(page, () => page.evaluate((to) => void (location.hash = to), uid)));
      assert.equal(seen.length, 1, `the step's height and the place of the words under it: ${seen.join(', ')}`);
      assert.ok(parseInt(seen[0], 10) > 60, `and it's open: ${seen}`);
      await settled(page);
    }
    await ctx.close();
  });
}

test('it still unfolds when you open it, and when it comes in while you watch, and not again after the terminal', { skip, timeout: 60_000 }, async () => {
  const { ctx, page } = await open({ viewport: { width: 1280, height: 800 } });
  const head = page.locator('.tool-head');
  await head.click();
  await page.locator('.tool-body').waitFor({ state: 'detached' });
  assert.ok(kinds(await frames(page, () => head.click())).length > 3, 'opened by hand');
  assert.ok(kinds(await frames(page, async () => plan(uids[0], 'live', 'And that is the next one.'))).length > 3, 'come in just now');
  await page.locator('.tool-body').nth(1).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.tool-body.pressed, .tool-body.arrives').length === 0);
  await page.locator(".view-toggle.labels [aria-pressed='false']").click();
  await page.locator('.gui').waitFor({ state: 'detached' });
  await settled(page);
  assert.equal(kinds(await frames(page, () => page.locator(".view-toggle.labels [aria-pressed='false']").click())).length, 1, 'back from the terminal');
  await ctx.close();
});
