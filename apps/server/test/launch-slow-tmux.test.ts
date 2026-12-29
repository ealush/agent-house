// tmux has a new window before ah hears which one it is. A pass in between found a window
// without a uid and gave it one of its own, over the one the launch had chosen: the session that
// was just started vanished, and its window went on as another (found 2026-12-20, on a busy machine).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAh, cleanup, echoAgent, http, until } from './helpers.ts';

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

// Before 3.7, tmux's new window is first a copy of its server, in the server's folder, and only then goes to its own
// (spawn.c). A look at just that moment had the session in the wrong folder; one that ended then came back there.
test("a session is in its own folder from its first moment, and comes back to it, also when it ended while tmux still had it in the server's", { timeout: 60_000 }, async () => {
  const bin = mkdtempSync(join(tmpdir(), 'ah-young-'));
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  // What tmux 3.6 says of a window in that moment, for as long as the file `young` is there.
  writeFileSync(
    join(bin, 'tmux'),
    `#!/bin/sh
if [ -e '${bin}/young' ]; then
  for a do
    shift
    b=$(printf '%s.' "$a" | sed -e 's|#{pane_current_command}|tmux|' -e 's|#{pane_current_path}|${bin}|')
    set -- "$@" "\${b%.}"
  done
fi
exec '${real}' "$@"
`,
  );
  chmodSync(join(bin, 'tmux'), 0o755);
  const agent = echoAgent(bin, 'fake-agent');
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const ah = await startAh({
    auth: { mode: 'off' },
    presets: [{ id: 'fake-agent', name: 'Fake Agent', command: agent, resume: agent, resumeId: agent, match: '^fake-agent$' }],
  }).finally(() => (process.env.PATH = path));
  try {
    const folder = join(ah.dir, 'files', 'orbit');
    mkdirSync(folder, { recursive: true });
    const windowOf = async (uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
    writeFileSync(join(bin, 'young'), '');
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'fake-agent', cwd: folder, label: 'Orbit' } });
    assert.equal(made.status, 201, made.body);
    const { id, uid } = made.json();
    assert.equal((await windowOf(uid))?.cwd, folder, 'at once');

    ah.tmux('kill-window', '-t', id);
    await until(async () => !(await windowOf(uid)), 10_000, 'ended');
    rmSync(join(bin, 'young'));
    const resumed = await http(ah, 'POST', `/api/sessions/${uid}/resume`);
    assert.equal(resumed.status, 201, resumed.body);
    await until(async () => !!(await windowOf(uid)), 10_000, 'resumed');
    assert.equal(ah.tmux('display-message', '-p', '-t', resumed.json().id, '#{pane_start_path}').trim(), folder, 'it goes on in its own folder');
  } finally {
    await cleanup(ah);
  }
});
