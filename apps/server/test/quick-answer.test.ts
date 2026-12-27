// A review's message answered between two of the watcher's looks (a look waits for GitHub) is over
// when the agent says so, through ah's real hook: it stayed "Fixing" for half an hour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Ah, cleanup, http, startAh, until } from './helpers.ts';
import { pr, world } from './reviewWorld.ts';

/** #1 in review on a host of its own, and an agent at its prompt for its messages. */
async function withLayer(run: (h: { ah: Ah; uid: string; stack: string; layer: () => Promise<any>; win: () => Promise<any>; asked: () => number; said: () => string[] }) => Promise<void>) {
  const w = await world();
  w.g('checkout', '-q', '-b', 'one');
  await w.commit('b.ts', 'export const b = 1;\n', 'one');
  writeFileSync(w.stateFile, JSON.stringify({ prs: [pr(1, 'one', 'main', w.publish('one', 1), { title: 'Add b' })], threads: [], remote: w.remote }));
  // GitHub takes a second and a half a call, as it may.
  renameSync(join(w.bin, 'gh'), join(w.bin, 'gh-now'));
  writeFileSync(join(w.bin, 'gh'), `#!/bin/sh\necho asked >> "${w.stateFile}.asked"\nsleep 1.5\nexec "${join(w.bin, 'gh-now')}" "$@"\n`, { mode: 0o755 });
  const asked = () => readFileSync(`${w.stateFile}.asked`, 'utf8').length;
  const saved = { PATH: process.env.PATH, AH_GH_STATE: process.env.AH_GH_STATE };
  Object.assign(process.env, { PATH: `${w.bin}:${saved.PATH}`, AH_GH_STATE: w.stateFile });
  const agent = fileURLToPath(new URL('./fixtures/quick-agent.js', import.meta.url));
  const ah = await startAh({ auth: { mode: 'off' }, projectRoots: [w.local], idleAfter: 1, presets: [{ id: 'claude', name: 'Quick', command: `exec env QUICK_LOG=${w.stateFile}.said ${process.execPath} ${agent}`, match: ['node'] }] } as never);
  try {
    const stack = (await http(ah, 'POST', '/api/review/stacks', { body: { root: w.local, pr: 1 } })).json();
    const layer = async () => (await http(ah, 'GET', `/api/review/stacks/${stack.id}`)).json().layers[0];
    await until(async () => (await layer()).current, 30_000, '#1 fetched');
    const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: w.local, label: 'Quick' } })).json();
    const win = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((x: { uid: string }) => x.uid === uid);
    await until(async () => ['idle', 'attention'].includes((await win())?.status), 30_000, 'the agent is at its prompt');
    await run({ ah, uid, stack: stack.id, layer, win, asked, said: () => readFileSync(`${w.stateFile}.said`, 'utf8').trim().split('\n') });
  } finally {
    Object.assign(process.env, saved);
    if (saved.AH_GH_STATE === undefined) delete process.env.AH_GH_STATE;
    await cleanup(ah);
  }
}

test('an answer that comes while the watcher waits for GitHub ends the wait for it', { timeout: 220_000 }, () =>
  withLayer(async ({ ah, uid, stack, layer, win, asked, said }) => {
    const ended = async () => Number(ah.tmux('show-options', '-w', '-v', '-q', '-t', (await win()).id, '@ah-done-at').trim() || 0);
    const send = async (text: string) => {
      const at = Math.floor(Date.now() / 1000);
      const r = await http(ah, 'POST', `/api/review/stacks/${stack}/layers/1/dispatch`, { body: { text, targetUid: uid } });
      assert.equal(r.status, 200, r.body);
      await until(async () => (await ended()) >= at, 20_000, 'answered');
      return r.json().dispatch.id as number;
    };
    await send('Is b used?');
    const before = asked();
    await until(() => asked() > before, 60_000, 'the watcher asks GitHub about the first');
    const second = await send('And a?');
    await until(async () => { const { dispatch: d } = await layer(); return d.id === second && d.state === 'no-push'; }, 60_000, 'the second is over: finished without a push');
    // Two at once: the second waits for the first's turn, and the end of that one isn't its own.
    const both: number[] = [];
    for (const name of ['one', 'two']) both.push((await http(ah, 'POST', `/api/review/stacks/${stack}/layers/1/dispatch`, { body: { text: `WAIT ${name}`, targetUid: uid } })).json().dispatch.id);
    await until(async () => { const { dispatch: d } = await layer(); return d.id === both[1] && d.state === 'no-push'; }, 60_000, 'the last of two is over');
    assert.deepEqual(said(), ['at once', 'at once', 'one', 'two'], 'and not before its agent answered it');
  }));

test('a message in the conversation whose hook is late isn’t over by the end of the turn before it', { timeout: 150_000 }, () =>
  withLayer(async ({ ah, uid, stack, layer, said }) => {
    const both: number[] = [];
    for (const text of ['WAIT one', 'LATE two']) both.push((await http(ah, 'POST', `/api/review/stacks/${stack}/layers/1/dispatch`, { body: { text, targetUid: uid } })).json().dispatch.id);
    await until(async () => { const { dispatch: d } = await layer(); return d.id === both[1] && d.state === 'no-push'; }, 90_000, 'the last of two is over');
    assert.deepEqual(said(), ['one', 'two'], 'not before its agent answered it');
  }));
