// A session is unread once a turn of it has finished and nobody looked: one that has only just
// started has nothing to read, however late its hook speaks. Through the real hook
// (bin/ah-hook.js), as Claude Code runs it, on a host with its own tmux.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, until } from './helpers.ts';
import { launch, startBed, windows } from './fake-agents.ts';

const HOOK = fileURLToPath(new URL('../bin/ah-hook.js', import.meta.url));

test('a session that has only started is not unread; an answer stays unread over a clear or a resume until someone looks', { timeout: 60_000 }, async () => {
  const ah = await startBed();
  try {
    const { uid, id } = await launch(ah, 'claude', ah.project);
    const [pane, pid] = ah.tmux('display-message', '-p', '-t', id, '#{pane_id} #{pid}').trim().split(' ');
    const env: NodeJS.ProcessEnv = { ...ah.env, TMUX: `${join(ah.dir, 'tmux', `tmux-${process.getuid!()}`, 'default')},${pid},0`, TMUX_PANE: pane };
    const hook = (event: string, more: object = {}) => {
      const r = spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: 'c1', hook_event_name: event, ...more }), env, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    const opt = (name: string) => ah.tmux('show-options', '-w', '-v', '-q', '-t', id, name).trim();
    /** Someone last looked `ago` seconds before now: every hook from here on speaks later than that. */
    const looked = (ago: number) => ah.tmux('set-option', '-w', '-t', id, '@ah-seen', String(Math.floor(Date.now() / 1000) - ago));
    /** What the host says of it, once it has read what the hook just wrote. */
    const says = async (want: string, why: string) => {
      let last = '';
      await until(async () => {
        const w = (await windows(ah)).find((x) => x.uid === uid);
        last = w?.harnessId === opt('@ah-harness-id') ? w.status : '';
        return last === want;
      }, 8_000, why).catch(() => assert.equal(last, want, why));
    };

    looked(5);
    hook('SessionStart', { source: 'startup' });
    await says('idle', 'only started: nothing to read');

    hook('UserPromptSubmit');
    hook('Stop');
    await says('attention', 'a turn finished and nobody looked');
    // Claude Code ends the conversation and starts the next one.
    hook('SessionEnd', { reason: 'clear' });
    hook('SessionStart', { source: 'clear', session_id: 'c2' });
    await says('attention', 'cleared before anyone read it: still unread');
    hook('SessionStart', { source: 'resume', session_id: 'c3' });
    await says('attention', 'resumed: still unread');

    looked(-1);
    await says('idle', 'someone looked');
    await new Promise((r) => setTimeout(r, 2100));
    hook('SessionStart', { source: 'resume', session_id: 'c4' });
    await says('idle', 'read, then resumed: nothing new to read');
  } finally {
    await cleanup(ah);
  }
});
