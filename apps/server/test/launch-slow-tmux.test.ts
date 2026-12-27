// tmux has a new window before ah hears which one it is. A pass in between found a window
// without a uid and gave it one of its own, over the one the launch had chosen: the session that
// was just started vanished, and its window went on as another (found 2026-12-20, on a busy machine).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAh, cleanup, http } from './helpers.ts';

test('a new session keeps its uid when tmux is slow to answer for its window', { timeout: 60_000 }, async () => {
  // Every window is made at once and answered for 3 s later: a few passes go by.
  const bin = mkdtempSync(join(tmpdir(), 'ah-slow-'));
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\n'${real}' "$@"\nrc=$?\ncase " $* " in *" source-file "*) sleep 3 ;; esac\nexit $rc\n`);
  chmodSync(join(bin, 'tmux'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const ah = await startAh({ auth: { mode: 'off' } }).finally(() => (process.env.PATH = path));
  try {
    const windows = async () => (await http(ah, 'GET', '/api/state')).json().windows;
    const made: string[] = [];
    // The first makes its tmux session too; the second is one more window in it.
    for (const label of ['Orbit', '-fix: "it" #1']) {
      const r = await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: `${ah.dir}/files`, label } });
      assert.equal(r.status, 201, r.body);
      const { id, uid } = r.json();
      made.push(uid);
      assert.equal(ah.tmux('show-options', '-wv', '-t', id, '@ah-uid').trim(), uid, 'its window is still its own');
      const w = (await windows()).find((x: any) => x.id === id);
      assert.deepEqual([w?.uid, w?.title], [uid, label], 'and the state says so, by the name it was given');
    }
    const history = (await http(ah, 'GET', '/api/state')).json().history;
    assert.deepEqual(history, [], 'no other session was made of it, and ended');
    assert.equal((await windows()).filter((w: any) => made.includes(w.uid)).length, 2);
  } finally {
    await cleanup(ah);
  }
});
