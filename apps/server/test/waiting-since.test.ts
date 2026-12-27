import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startAh, cleanup, http, until, sleep } from './helpers.ts';

// An agent without hooks: it draws whatever file `screen` says, as a real one draws its prompt,
// breaking its lines itself at the window's width.
const AGENT = `const fs = require('fs');
let was;
const fit = (l) => l.split(' ').reduce((rows, w) => ((rows.at(-1) + ' ' + w).length > process.stdout.columns - 2 ? rows.push('  ' + w) : rows.push(rows.pop() + ' ' + w), rows), ['']).map((r) => r.slice(1)).join('\\n');
setInterval(() => {
  let s = '';
  try { s = fs.readFileSync('screen', 'utf8'); } catch {}
  if (s !== was) process.stdout.write('\\x1b[2J\\x1b[H' + (was = s).split('\\n').map(fit).join('\\n'));
}, 50);
process.stdout.on('resize', () => (was = undefined));`;
const asks = (command: string) => `Bash command\n  ${command}\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n`;

test('a waiting session says since when, through a narrower window and a restart of ah, until it is answered', async () => {
  let ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'asker', name: 'Asker', command: `exec ${process.execPath} agent.js`, match: '^node$', waitingPatterns: ['Do you want to proceed\\?'] }] });
  const first = ah;
  try {
    const cwd = `${ah.dir}/files`;
    writeFileSync(`${cwd}/agent.js`, AGENT);
    const draw = (s: string) => writeFileSync(`${cwd}/screen`, s);
    draw('Working on it\n');
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'asker', cwd } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    const win = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    const waiting = (command: string) => until(async () => {
      const w = await win();
      return w?.status === 'waiting' && w.ask?.text.replace(/\s+/g, '').includes(command.replace(/\s+/g, '')) ? w : null;
    }, 15_000, `it asks for ${command}`);
    await until(async () => (await win())?.agent === 'asker', 15_000, 'the agent');
    assert.equal('waitingSince' in (await win()), false, 'nothing is asked');
    assert.equal('lastAskAt' in (await win()), false, 'nor was');

    const long = 'pnpm test --filter auth --reporter dot --bail 1';
    const before = Math.floor(Date.now() / 1000);
    draw(asks(long));
    const wide = await waiting(long);
    const since = wide.waitingSince;
    assert.ok(since >= before && since <= Date.now() / 1000, `${since} is when it asked (${before})`);
    await sleep(2100);
    // A phone opens its terminal: the words break elsewhere.
    ah.tmux('resize-window', '-t', id, '-x', '40', '-y', '30');
    await until(() => ah.tmux('display-message', '-p', '-t', id, '#{window_width}').trim() === '40', 5000, 'narrower');
    const narrow = await until(async () => {
      const w = await waiting(long);
      return w.ask.text !== wide.ask.text ? w : null;
    }, 10_000, 'its words broken elsewhere');
    assert.equal(narrow.waitingSince, since, 'the same request, narrower');
    ah = await ah.restart();
    const back = await waiting(long);
    assert.deepEqual([back.waitingSince, back.lastAskAt], [since, since], 'ah restarted');

    draw(asks('git push'));
    const next = (await waiting('git push')).waitingSince;
    assert.ok(next >= since + 2, `${next}: another request, its own time`);
    draw('On it\n');
    await until(async () => (await win()).status !== 'waiting', 15_000, 'answered');
    // Off the screen for good once a redraw would have drawn it again.
    const answered = await until(async () => {
      const w = await win();
      return 'waitingSince' in w || w.lastAskAt === next ? null : w.lastAskAt;
    }, 10_000, 'that it was answered');
    assert.ok(answered > next, `${answered}: later than when it asked (${next})`);
  } finally {
    await cleanup(first);
  }
});

test('a request ah sees before its hook reports it is one: then narrowed, and the next one its own', async () => {
  const ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'claude', name: 'Claude', command: `exec ${process.execPath} agent.js`, match: '^node$', waitingPatterns: ['Do you want to proceed\\?'] }] });
  try {
    const cwd = `${ah.dir}/files`;
    writeFileSync(`${cwd}/agent.js`, AGENT);
    const draw = (command: string, cols: number) => writeFileSync(`${cwd}/screen`, `${'─'.repeat(cols)}\n Bash command\n${'╌'.repeat(cols)}\n ${command}\n${'╌'.repeat(cols)}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n`);
    writeFileSync(`${cwd}/screen`, 'Working on it\n');
    const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd } })).json();
    ah.tmux('resize-window', '-t', id, '-x', '80', '-y', '40');
    const win = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    const seen = (what: string, is: (w: any) => unknown) => until(async () => { const w = await win(); return w?.status === 'waiting' && is(w) ? w : null; }, 15_000, what);
    await until(async () => (await win())?.agent === 'claude', 15_000, 'the agent');
    const [socket, pid, pane] = ah.tmux('display-message', '-p', '-t', id, '#{socket_path} #{pid} #{pane_id}').trim().split(' ');
    /** Claude Code's own hook program, told what Claude tells it of a permission. */
    const reports = (command: string, n: number) => {
      const call = { tool_name: 'Bash', tool_input: { command }, tool_use_id: `toolu_0${n}` };
      for (const said of [{ hook_event_name: 'PreToolUse', ...call }, { hook_event_name: 'PermissionRequest', ...call }, { hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' }]) {
        const r = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/ah-hook.js', import.meta.url)), 'claude'], { input: JSON.stringify({ session_id: 'c1', cwd, ...said }), env: { ...process.env, TMUX: `${socket},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
      }
    };
    draw('pnpm test --filter auth', 80);
    const first = await seen('it asks, by its screen', (w) => w.statusSource === 'screen' && w.ask?.options?.length);
    await sleep(2100);
    reports('pnpm test --filter auth', 1);
    const told = await seen('its hook told', (w) => w.statusSource === 'hook');
    assert.notEqual(told.askId, first.askId, 'the id is not what tells');
    assert.deepEqual([told.waitingSince, told.lastAskAt], [first.waitingSince, first.lastAskAt]);
    ah.tmux('resize-window', '-t', id, '-x', '49', '-y', '40');
    draw('pnpm test --filter auth', 49);
    await sleep(2100);
    const narrow = await win();
    assert.deepEqual([narrow.status, narrow.waitingSince, narrow.lastAskAt], ['waiting', first.waitingSince, first.lastAskAt]);
    // Straight to another.
    draw('git push', 49);
    reports('git push', 2);
    const next = await seen('the next', (w) => w.lastAskAt !== first.lastAskAt);
    assert.ok(next.lastAskAt > first.lastAskAt && next.waitingSince > first.waitingSince, JSON.stringify([next.waitingSince, first.waitingSince]));
  } finally {
    await cleanup(ah);
  }
});
