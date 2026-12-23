// An agent that has started and drawn nothing yet isn't idle. Without hooks its status is its output's,
// and a screen that only shows the line that started it was quiet: the session read idle, then working as
// the agent drew, though nobody had asked it anything. (The app's integration test, 2026-12-23: it asked
// for a relaunch in the idle moment, and the host refused it in the working one.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, windows } from './fake-agents.ts';
import { cleanup, http, startAh, until } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/transcript-agent.js', import.meta.url));

test('a relaunched agent that is slow to draw is working until it has, never idle first', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const go = join(dir, 'go');
  // Runs, and draws nothing until the file is there: an agent loading, on a busy machine.
  const run = `exec sh -c 'until [ -e ${go} ]; do sleep 0.05; done; exec ${process.execPath} ${fixture} "$@"' agent`;
  writeFileSync(go, '');
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'claude', name: 'Fixture', command: run, match: '^(sh|node|MainThread)$', feed: 'claude', resumeId: `${run} --resume {id}` }],
  }, dir);
  try {
    const first = await launch(ah, 'claude', join(ah.dir, 'files'));
    const row = async (uid: string) => (await windows(ah)).find((w) => w.uid === uid);
    const settled = (uid: string) => until(async () => ['idle', 'attention'].includes((await row(uid))?.status), 15_000, 'settled');
    await settled(first.uid);

    rmSync(go);
    const again = await http(ah, 'POST', `/api/sessions/${first.uid}/relaunch`, { body: {} });
    assert.equal(again.status, 200, again.body);
    const { uid, id } = again.json();
    await until(async () => (await row(uid))?.agent === 'claude', 10_000, 'its agent runs');
    // Three times what counts as quiet here, and well within the time an agent gets to draw.
    const seen = new Set<string>();
    for (const end = Date.now() + 3000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) seen.add((await row(uid)).status);
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-t', id), /READY/, 'nothing drawn yet');
    assert.deepEqual([...seen], ['busy']);
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/relaunch`, { body: {} })).json().code, 'busy', 'and what waits for idle still waits');

    writeFileSync(go, '');
    await until(async () => ah.tmux('capture-pane', '-p', '-t', id).includes('READY'), 10_000, 'drawn');
    await settled(uid);
    const next = await http(ah, 'POST', `/api/sessions/${uid}/relaunch`, { body: {} });
    assert.equal(next.status, 200, `once the list says so, it goes: ${next.body}`);
  } finally {
    await cleanup(ah);
  }
});
