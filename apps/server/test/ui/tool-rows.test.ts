// What an agent does, in words (docs/gui.md): Codex runs commands from a script of its own,
// and waits for a slow one with more calls. The page shows one row for one command: what it is, how
// it stands in words and shape, its time when it's done, and the command and script on a tap.
// AH_TOOL_SHOTS=<dir> saves screenshots.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { cleanup } from '../helpers.ts';
import { launch, say, startBed, transcriptFile } from '../fake-agents.ts';
import { chrome, shotsDir } from './reviewHost.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const skip = chrome ? false : 'no Chromium';
const shots = shotsDir('AH_TOOL_SHOTS');
let ah: Awaited<ReturnType<typeof startBed>>;
let browser: Browser;
let scratch: string;

before(async () => {
  if (skip) return;
  scratch = mkdtempSync(join(tmpdir(), 'ah-ui-'));
  let dist = process.env.AH_UI_DIST;
  if (!dist) {
    dist = join(scratch, 'dist');
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
  }
  [ah, browser] = await Promise.all([startBed({}, { AH_DIST: dist }), chromium.launch({ executablePath: chrome })]);
});
after(async () => {
  if (skip) return;
  await browser?.close();
  if (ah) await cleanup(ah);
  rmSync(scratch, { recursive: true, force: true });
});

test('a Codex command is one row in words, from running to done; its time, what it ran and the script are a tap away, and finished ones in a row are one line', { skip, timeout: 90_000 }, async () => {
  const w = await launch(ah, 'codex', ah.project, 'Simulators');
  await say(ah, w.uid, 'Which simulators are here?');
  const file = transcriptFile(ah, w.harnessId)!;
  const start = Date.now();
  const write = (at: number, payload: object) => appendFileSync(file, `${JSON.stringify({ timestamp: new Date(start + at * 1000).toISOString(), type: 'response_item', payload })}\n`);
  const head = (what: string) => ({ type: 'input_text', text: `Script ${what}\nWall time 1.0 seconds\nOutput:\n` });
  const text = (t: string) => ({ type: 'input_text', text: t });

  const ctx = await browser.newContext({ viewport: { width: 1180, height: 760 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://localhost:${ah.port}/#${w.uid}`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Chat', exact: true }).or(page.getByRole('radio', { name: 'Chat', exact: true })).or(page.getByRole('tab', { name: 'Chat', exact: true })).first().click();
  await page.locator('.msg.agent').last().waitFor();

  const rows = page.locator('.tool');
  const script = 'text(await tools.exec_command({cmd:"xcrun simctl list runtimes",justification:"Read the simulators installed?"}))';
  write(0, { type: 'custom_tool_call', name: 'exec', call_id: 'c1', input: script });
  write(1, { type: 'custom_tool_call_output', call_id: 'c1', output: [head('running with cell ID 51')] });
  write(1, { type: 'function_call', name: 'wait', call_id: 'w1', arguments: '{"cell_id":"51","yield_time_ms":10000}' });
  await rows.first().waitFor();
  await page.waitForTimeout(600);
  assert.equal(await rows.count(), 1, 'the wait is no row of its own');
  const said = await rows.first().innerText();
  assert.doesNotMatch(said, /exec_command|await|cell_id|tools\./);
  assert.match(said, /a command/);
  assert.match(said, /Read the simulators installed\?/);

  write(6, { type: 'function_call_output', call_id: 'w1', output: [head('completed'), text('{"exit_code":0,"output":"iOS 27.0"}')] });
  write(7, { type: 'custom_tool_call', name: 'exec', call_id: 'c2', input: 'text(await tools.exec_command({cmd:"false"}))' });
  write(8, { type: 'custom_tool_call_output', call_id: 'c2', output: [head('completed'), text('{"exit_code":1,"output":""}')] });
  await page.locator('.tool.done', { hasText: 'Ran a command' }).waitFor();
  assert.doesNotMatch(await rows.first().innerText(), /Done/, 'its mark says so');
  assert.match(await rows.first().innerText(), /^Ran a command/);
  await page.locator('.tool.error', { hasText: 'Failed' }).waitFor();
  const shape = (n: number) => rows.nth(n).locator('.tool-dot').evaluate((el) => ({ ...(({ width, height, transform }) => ({ width, height, transform }))(getComputedStyle(el)) }));
  assert.notDeepEqual(await shape(0), await shape(1), 'done and failed differ in shape');

  await rows.first().locator('.tool-head').click();
  await rows.first().getByText('$ xcrun simctl list runtimes').waitFor();
  await rows.first().getByText('iOS 27.0').waitFor();
  // Opened, it's one ground: neither what ran nor what it printed is a box of its own.
  const boxes = await rows.first().locator('.tool-body .code-block').evaluateAll((els) => els.map((el) => { const c = getComputedStyle(el); return `${c.borderTopWidth} ${c.backgroundColor}`; }));
  assert.deepEqual([...new Set(boxes)], ['0px rgba(0, 0, 0, 0)']);
  assert.ok(boxes.length >= 2, 'the command and its output');
  await rows.first().locator('.tool-head').getByText('6s', { exact: true }).waitFor();
  assert.equal(await rows.first().getByText('tools.exec_command').isVisible(), false);
  if (shots) await page.screenshot({ path: join(shots, 'tools-done.png') });
  await rows.first().getByText('As the agent called it').click();
  await rows.first().getByText('tools.exec_command').waitFor();

  // Two more that finish: one line, listed by a click; the one that failed stays a row, and the one opened stays open.
  for (const [id, at] of [['c3', 9], ['c4', 11]] as const) {
    write(at, { type: 'custom_tool_call', name: 'exec', call_id: id, input: `text(await tools.exec_command({cmd:"echo ${id}"}))` });
    write(at + 1, { type: 'custom_tool_call_output', call_id: id, output: [head('completed'), text('{"exit_code":0,"output":"ok"}')] });
  }
  write(13, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Two are here.' }] });
  await page.getByText('Two are here.').waitFor();
  const fold = page.locator('.tool-fold');
  await fold.filter({ hasText: 'Ran 2 commands' }).waitFor();
  assert.equal(await rows.count(), 2, 'the one opened and the one that failed');
  await rows.first().locator('.tool-head').getByText('6s', { exact: true }).waitFor();
  await fold.click();
  assert.equal(await rows.count(), 4);
  await rows.nth(2).getByText('echo c3').waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a Claude command you said No to reads "Run a command · Refused", never that it ran or failed, alone and among finished ones', { skip, timeout: 60_000 }, async () => {
  const w = await launch(ah, 'claude', ah.project, 'Refused');
  await say(ah, w.uid, 'Rotate the keys');
  const file = transcriptFile(ah, w.harnessId)!;
  let n = 0;
  const line = (type: 'assistant' | 'user', content: object[], extra: object = {}) =>
    appendFileSync(file, `${JSON.stringify({ type, uuid: `refused-${n}`, timestamp: new Date(Date.now() + ++n * 1000).toISOString(), sessionId: w.harnessId, message: { role: type, content }, ...extra })}\n`);
  const call = (id: string, command: string, result: object, extra: object = {}) => {
    line('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command } }]);
    line('user', [{ type: 'tool_result', tool_use_id: id, ...result }], extra);
  };
  call('r1', './keys/rotate.sh', { content: "The user doesn't want to proceed with this tool use.", is_error: true }, { toolDenialKind: 'user-rejected', toolUseResult: 'User rejected tool use' });
  call('r2', 'false', { content: 'Exit code 1', is_error: true });
  call('r3', 'echo one', { content: 'one', is_error: false });
  line('assistant', [{ type: 'text', text: 'I left the keys alone.' }]);

  const ctx = await browser.newContext({ viewport: { width: 1180, height: 760 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => localStorage.setItem('ah.view', 'gui'));
  await page.goto(`http://localhost:${ah.port}/#${w.uid}`, { waitUntil: 'networkidle' });
  await page.getByText('I left the keys alone.').waitFor();
  const row = (command: string) => page.locator('.tool', { hasText: command });
  const words = async (command: string) => (await row(command).locator('.tool-head').innerText()).replace(/\s+/g, ' ');
  assert.match(await words('rotate.sh'), /^Run a command .*rotate\.sh Refused/);
  assert.equal(await row('rotate.sh').locator('.tool-dot').getAttribute('aria-label'), 'Refused');
  assert.match(await words('false'), /^Ran a command false Failed/, 'one that ran and failed still says so');
  if (shots) await page.locator('.tool-group').last().screenshot({ path: join(shots, 'tools-refused.png') });

  // With steps hidden the whole run is one line: the refused one is counted by itself.
  await page.evaluate(() => localStorage.setItem('ah.steps', 'hidden'));
  await page.reload({ waitUntil: 'networkidle' });
  const fold = page.locator('.tool-fold').last();
  await fold.waitFor();
  assert.match((await fold.innerText()).replace(/\s+/g, ' '), /^Ran 2 commands 1 failed 1 refused/);
  await ctx.close();
});
