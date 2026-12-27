// What's offered goes through: every dialog of packages/protocol/approve.json, drawn on a disposable host's own terminal,
// with its agent's hook and without. Where a session offers Approve (`answerable`) a yes is taken, on a screen that
// stands still; where it doesn't, a yes is refused and no key goes in. Both ask one rule (server/choices.ts `approves`).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, sleep, startAh, until, type Ah } from '../helpers.ts';

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
type Case = { name: string; approve: boolean; screen: string[]; hook: { kind: string; text: string } };
const CASES: Case[] = JSON.parse(readFileSync(path('../../../../packages/protocol/approve.json'), 'utf8'));
const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
let ah: Ah, n = 0;
before(async () => {
  const command = `exec ${process.execPath} ${path('../fixtures/drawn-dialog.js')} --at=220 keys.log one.txt one.txt`;
  ah = await startAh({ auth: { mode: 'off' }, idleAfter: 4, presets: [{ id: 'claude', name: 'Claude', command, match: '^node$', approveKeys: ['Enter'], denyKeys: ['Escape'], waitingPatterns: ['[Dd]o you want to'] }] }, dir);
});
after(() => cleanup(ah));

async function answered(c: Case, hooked: boolean): Promise<string> {
  const cwd = join(dir, 'files', `orbit${++n}`);
  mkdirSync(cwd, { recursive: true });
  // The line over a dialog is as wide as its window, whatever width the table draws it at.
  writeFileSync(join(cwd, 'one.txt'), c.screen.map((l) => (/^─{60}$/.test(l) ? '─'.repeat(220) : l)).join('\n'));
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd } })).json();
  try {
    ah.tmux('resize-window', '-t', id, '-x', '220', '-y', '60');
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    await until(async () => (await window())?.agent === 'claude', 20_000, 'agent detected');
    if (hooked) {
      const [socket, pid, pane] = ah.tmux('display-message', '-p', '-t', id, '#{socket_path} #{pid} #{pane_id}').trim().split(' ');
      const hook = (payload: object) => spawnSync(process.execPath, [path('../../bin/ah-hook.js'), 'claude'], { input: JSON.stringify({ session_id: `c${n}`, cwd, ...payload }), env: { ...process.env, TMUX: `${socket},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
      hook({ hook_event_name: 'UserPromptSubmit' });
      hook({ hook_event_name: 'PreToolUse', ...(c.hook.kind === 'command' ? { tool_name: 'Bash', tool_input: { command: c.hook.text } } : { tool_name: 'Edit', tool_input: { file_path: 'deploy.sh' } }), tool_use_id: 't1' });
      hook({ hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' });
    }
    const w = await until(async () => { const w = await window(); return w?.status === 'waiting' && (!hooked || w.statusSource === 'hook') ? w : null; }, 20_000, `${c.name}: waits`);
    const r = await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve', prompt: w.askId } });
    await sleep(250);
    const keys = existsSync(join(cwd, 'keys.log')) ? readFileSync(join(cwd, 'keys.log'), 'utf8').trim() : '';
    const at = `${c.name}${hooked ? '' : ', no hook'}: offered ${w.answerable}, ${r.status} ${r.status === 200 ? '' : r.body} ${keys || 'no key'}`;
    if (w.answerable !== (r.status === 200) || w.answerable !== /\\r/.test(keys) || (!w.answerable && keys)) return `WRONG ${at}`;
    if (hooked && c.approve && !w.answerable) return `WRONG, its alert has an Approve: ${at}`;
    return `${w.answerable ? 'offered' : 'not offered'}`;
  } finally {
    const r = await http(ah, 'DELETE', `/api/windows/${encodeURIComponent(id)}`);
    assert.equal(r.status, 200, r.body);
  }
}

/** So many dialogs a test: all of them in one took most of its time on a busy machine. */
const PART = 30;
for (const hooked of [true, false]) {
  const how = hooked ? 'reported by a hook' : 'known from the screen alone';
  const all: string[] = [];
  for (let from = 0; from < CASES.length; from += PART) {
    const todo = CASES.slice(from, from + PART);
    test(`Approve goes through wherever it's offered, and nowhere else: dialogs ${from + 1} to ${from + todo.length} of ${CASES.length}, ${how}`, { timeout: 110_000 }, async () => {
      const said: string[] = [];
      await Promise.all(Array.from({ length: 8 }, async () => { for (let c = todo.shift(); c; c = todo.shift()) said.push(await answered(c, hooked)); }));
      all.push(...said);
      assert.deepEqual(said.filter((s) => s.startsWith('WRONG')), []);
    });
  }
  test(`every dialog was asked, and both kinds were seen, ${how}`, () => {
    const count = (s: string) => all.filter((x) => x === s).length;
    console.log(`  offered ${count('offered')}, not offered ${count('not offered')}`);
    assert.equal(all.length, CASES.length);
    assert.ok(count('offered') > 5 && count('not offered') > 0, 'both kinds were seen');
  });
}
