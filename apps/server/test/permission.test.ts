// A permission prompt end to end: the real hook, fed what Claude Code 2.1.358 sent it, over the
// screens that version drew (server/fixtures/permission).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, sleep, startAh, until } from './helpers.ts';

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const screen = (name: string) => path(`../server/fixtures/permission/claude-2.1.358-${name}.txt`);
const keys = (log: string) => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('KEY:')).map((l) => JSON.parse(l.slice(4))).join('') : '');
/** As recorded: Claude Code's Notification names no agent and no call, whoever it's for. */
const PROMPT = { hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' };

async function session(size: string, ...screens: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const command = ['exec', process.execPath, path('./fixtures/drawn-dialog.js'), log, ...screens.map(screen)].join(' ');
  const ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Claude', command, match: '^node$', approveKeys: ['Enter'], denyKeys: ['Escape'] }] }, dir);
  try {
    const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(made.status, 201, made.body);
    const { id, uid } = made.json();
    const [x, y] = size.split('x');
    ah.tmux('resize-window', '-t', id, '-x', x, '-y', y);
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    await until(async () => (await window())?.agent === 'claude', 15_000, 'agent detected');
    const [socket, pid, pane, panePid] = ah.tmux('display-message', '-p', '-t', id, '#{socket_path} #{pid} #{pane_id} #{pane_pid}').trim().split(' ');
    const env: NodeJS.ProcessEnv = { ...process.env, TMUX: `${socket},${pid},0`, TMUX_PANE: pane };
    const hook = (payload: object) => {
      const r = spawnSync(process.execPath, [path('../bin/ah-hook.js'), 'claude'], { input: JSON.stringify({ session_id: 'c1', cwd: '/home/me/code/billing', ...payload }), env, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    return { ah, id, uid, log, window, hook, next: () => process.kill(Number(panePid), 'SIGUSR2') };
  } catch (err) {
    await cleanup(ah);
    throw err;
  }
}

/** The main agent starts one in the background, runs a harmless command itself, and stops. */
function turn(hook: (payload: object) => void) {
  const ls = { tool_name: 'Bash', tool_input: { command: 'date; ls -la' }, tool_use_id: 'toolu_01main' };
  hook({ hook_event_name: 'UserPromptSubmit' });
  hook({ hook_event_name: 'PreToolUse', ...ls });
  hook({ hook_event_name: 'PostToolUse', ...ls });
  hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'sleep 12; …' }, tool_use_id: 'toolu_02sub', agent_id: 'a5a5a851ee351839a', agent_type: 'general-purpose' });
  hook({ hook_event_name: 'Stop' });
}

test("what a yes approves is the subagent's command on screen, not the main agent's finished one", async () => {
  const { ah, uid, log, window, hook } = await session('100x45', 'subagent-100x45');
  try {
    turn(hook);
    hook(PROMPT);
    const w = await until(async () => {
      const w = await window();
      return w?.status === 'waiting' ? w : null;
    }, 10_000, 'needs you');
    assert.doesNotMatch(JSON.stringify([w.ask, w.detail]), /date; ls/);
    assert.match(w.ask.text, /rm -rf\n/);
    assert.match(w.detail, /^\$ sleep 12; cd /, 'what an installed app shows as the command');
    assert.equal(w.answerable, true);
    const yes = await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve', prompt: w.askId } });
    assert.equal(yes.status, 200, yes.body);
    await until(() => keys(log) === '\r', 5000, 'answered');
  } finally {
    await cleanup(ah);
  }
});

test('a prompt taller than its pane says its beginning is missing, names no other command, and takes no message for a yes', async () => {
  const { ah, uid, log, window, hook } = await session('49x10', 'subagent-49x10');
  try {
    turn(hook);
    hook(PROMPT);
    const w = await until(async () => {
      const w = await window();
      return w?.status === 'waiting' && w.ask?.cut ? w : null;
    }, 10_000, 'cut');
    assert.doesNotMatch(JSON.stringify([w.ask, w.detail]), /date; ls/);
    assert.match(w.ask.text, /scrolled off/);
    assert.equal(w.detail, null);
    await sleep(2500);
    assert.equal((await window()).status, 'waiting', 'a dialog clipped by its pane is still a dialog, quiet or not');
    const sent = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'and then the docs' } });
    assert.equal(sent.json().outcome, 'queued', sent.body);
    await sleep(1500);
    assert.equal(keys(log), '', "nothing typed: a message's Enter would have been a yes");
  } finally {
    await cleanup(ah);
  }
});
