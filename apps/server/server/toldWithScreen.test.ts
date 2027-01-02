// What a request asks is read off the screen, and what its agent's hook told proves it (permission.ts). A pass
// lists the windows first and reads their screens after: a request told of and drawn in between has to come
// with what was told, or it stands there as one its hooks can't tell of, and its supervisor is refused.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PRESETS, type Config } from './config.ts';
import { ensureMigrated } from './db.ts';
import { toldOf } from './permission.ts';
import { Registry } from './registry.ts';
import { buildWindows } from './sessions.ts';
import { guarded } from './supervision.ts';

const HOOK = fileURLToPath(new URL('../bin/ah-hook.js', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'told-'));
const bin = join(dir, 'bin');
mkdirSync(bin);
mkdirSync(join(dir, 'tmux'));
const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
const [armed, go] = [join(dir, 'armed'), join(dir, 'go')];
// Armed, the list is taken, and then the agent asks: its answer arrives once the request stands there.
writeFileSync(join(bin, 'tmux'), `#!/bin/bash
case "$*" in *list-windows*) if [ -e '${armed}' ]; then
  rm '${armed}'
  listed=$('${real}' "$@"; echo .)
  touch '${go}'
  for i in $(seq 200); do '${real}' capture-pane -p -t asks: | grep -q '2. No' && break; sleep 0.05; done
  printf '%s' "\${listed%.}"
  exit
fi;; esac
exec '${real}' "$@"
`, { mode: 0o755 });
// As cli.test.ts has it: its hook names the call, then the request stands under a rule as wide as the window.
writeFileSync(join(bin, 'claude'), `#!/bin/bash
while [ ! -e '${go}' ]; do sleep 0.02; done
echo '{"session_id":"c1","hook_event_name":"PermissionRequest","tool_name":"Bash","tool_input":{"command":"rm -rf build"}}' | '${process.execPath}' '${HOOK}' claude
rule() { printf "%.0s$1" $(seq 80); echo; }
rule ─; printf ' Bash command\\n Remove the build folder\\n'; rule ╌; printf ' rm -rf build\\n'; rule ╌; printf ' Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'
sleep 600
`, { mode: 0o755 });

const env = process.env;
for (const name of Object.keys(env)) if (/^(?:AH_|TMUX)/.test(name)) delete env[name];
Object.assign(env, { TMUX_TMPDIR: join(dir, 'tmux'), PATH: `${bin}:${env.PATH}` });
after(() => {
  try { execFileSync(real, ['kill-server'], { stdio: 'ignore' }); } catch {}
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a request told of and drawn while a pass is under way comes with what was told of it', { timeout: 30_000 }, async () => {
  const db = join(dir, 'ah.db');
  await ensureMigrated(db);
  const registry = new Registry(db);
  execFileSync(real, ['-f', '/dev/null', 'new-session', '-d', '-s', 'asks', '-x', '80', '-y', '24', join(bin, 'claude')]);
  writeFileSync(armed, '');
  const [w] = await buildWindows({ presets: DEFAULT_PRESETS, idleAfter: 4, projectRoots: [] } as unknown as Config, new Map(), registry);
  assert.ok(existsSync(go), 'it asked while the windows were listed');
  assert.deepEqual([w.agent, w.status], ['claude', 'waiting']);
  assert.match(w.ask?.text ?? '', /rm -rf build/);
  assert.equal(toldOf(w.ask)?.proven, true, 'its hook told this very command');
  assert.equal(guarded(w.ask, toldOf(w.ask), { tells: true }), null, 'so its supervisor may go on');
});
