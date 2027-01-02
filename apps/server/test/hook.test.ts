import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTold } from '../server/supervision.ts';

const HOOK = fileURLToPath(new URL('../bin/ah-hook.js', import.meta.url));

// A private tmux server on its own socket (TMUX unset), never the developer's.
test('the Claude hook records each step of a turn, and clears the ask when it ends', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-hook-'));
  const sock = join(dir, 's');
  const env = { ...process.env };
  delete env.TMUX;
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', sock, ...args], { env, encoding: 'utf8' });
  try {
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'hooktest');
    const pane = tmux('display-message', '-p', '-t', 'hooktest', '#{pane_id}').trim();
    const pid = tmux('display-message', '-p', '#{pid}').trim();
    const hook = (payload: object) => {
      const r = spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: 'c1', ...payload }), env: { ...env, TMUX: `${sock},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    const opt = (name: string) => tmux('show-options', '-w', '-v', '-q', '-t', pane, name).trim();

    hook({ hook_event_name: 'UserPromptSubmit' });
    assert.equal(opt('@ah-state'), 'working');
    hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
    hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' });
    assert.equal(opt('@ah-state'), 'waiting');
    assert.match(opt('@ah-ask'), /rm -rf build/);
    // Whether its words are the command to the letter: what trim() takes off, the shell reads.
    for (const [command, exact] of [['sh run.sh', true], ['sh run.sh \n', true], ['sh run.sh\u00a0', false], ['sh run.sh\r', false], ['sh run.sh\t', false], ['\tsh run.sh', false], [' sh run.sh', false], ['x'.repeat(300), false], ['rm -rf build', true]] as const) {
      hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
      hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' });
      assert.equal(JSON.parse(opt('@ah-ask')).exact, exact, JSON.stringify(command.slice(0, 20)));
    }
    hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash' });
    assert.equal(opt('@ah-state'), 'working', 'answering moves on');
    assert.equal(opt('@ah-ask'), '', 'and clears the ask');
    hook({ hook_event_name: 'Stop' });
    assert.equal(opt('@ah-state'), 'done');
    assert.equal(opt('@ah-harness-id'), 'c1');
    assert.match(opt('@ah-detail'), /rm -rf build/, 'a finished turn still says what it did last');
    hook({ hook_event_name: 'UserPromptSubmit' });
    assert.equal(opt('@ah-detail'), '', "a new turn isn't described by the last one's command");
    hook({ hook_event_name: 'PreToolUse', tool_name: 'mcp__github__create_issue', tool_input: {} });
    assert.match(opt('@ah-detail'), /github: create issue/, 'tool names read as words');
    hook({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which layout?', options: [{ label: 'Stacked' }] }] } });
    assert.equal(opt('@ah-state'), 'waiting');
    assert.match(opt('@ah-detail'), /Asking: Which layout\?/);
    hook({ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion' });
    assert.equal(opt('@ah-state'), 'working');
    assert.equal(opt('@ah-detail'), '', 'an answered question no longer reads "Asking" while it works on');
  } finally {
    try {
      tmux('kill-server');
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

// Claude Code's Notification says only that something needs permission. The call it's taken for is
// one still open: a finished one was run and done, and approving "it" ran a subagent's command.
test('only a call that is still open is taken for what needs permission', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-hook-'));
  const sock = join(dir, 's');
  const env = { ...process.env };
  delete env.TMUX;
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', sock, ...args], { env, encoding: 'utf8' });
  try {
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'hooktest');
    const pane = tmux('display-message', '-p', '-t', 'hooktest', '#{pane_id}').trim();
    const pid = tmux('display-message', '-p', '#{pid}').trim();
    const hook = (payload: object) => {
      const r = spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: 'c1', ...payload }), env: { ...env, TMUX: `${sock},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    const opt = (name: string) => tmux('show-options', '-w', '-v', '-q', '-t', pane, name).trim();
    const call = (hook_event_name: string, id: string | undefined, command: string) => hook({ hook_event_name, tool_name: 'Bash', tool_input: { command }, tool_use_id: id });
    /** What a prompt that comes now is taken for. */
    const asked = () => {
      hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' });
      return JSON.parse(opt('@ah-ask')).text;
    };
    hook({ hook_event_name: 'UserPromptSubmit' });
    call('PreToolUse', 'toolu_01', 'date +%H; ls "#{pane_id}"');
    assert.equal(asked(), 'date +%H; ls "#{pane_id}"', 'open, and to the letter');
    call('PostToolUse', 'toolu_01', 'date +%H; ls "#{pane_id}"');
    assert.equal(asked(), 'Needs your permission', 'finished');
    // Two at once: the first one's end leaves the second open.
    call('PreToolUse', 'toolu_02', 'one');
    call('PreToolUse', 'toolu_03', 'two');
    call('PostToolUse', 'toolu_02', 'one');
    assert.equal(asked(), 'two');
    // Refused, a call has no end of its own; the turn's end is its end.
    hook({ hook_event_name: 'Stop' });
    assert.match(opt('@ah-detail'), /two/, 'what it did last is still said');
    assert.equal(asked(), 'Needs your permission', 'the turn is over');
    // A Claude Code whose payloads name no call.
    call('PreToolUse', undefined, 'three');
    assert.equal(asked(), 'three');
    call('PostToolUse', undefined, 'three');
    assert.equal(asked(), 'Needs your permission');
  } finally {
    try {
      tmux('kill-server');
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

// A background subagent goes on after the turn that started it has stopped. Its tool calls
// (`agent_id` set: the order below is Claude Code 2.x's, recorded) set the session back to
// "working" over that finished turn: every message queued behind it, Send Now waited for a stop
// that never came, an interrupt had nothing to stop (found on the phone, on ah).
test("a background subagent's tool calls don't make a finished turn read as working; its permission prompt still waits", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-hook-'));
  const sock = join(dir, 's');
  const env = { ...process.env };
  delete env.TMUX;
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', sock, ...args], { env, encoding: 'utf8' });
  try {
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'hooktest');
    const pane = tmux('display-message', '-p', '-t', 'hooktest', '#{pane_id}').trim();
    const pid = tmux('display-message', '-p', '#{pid}').trim();
    const hook = (payload: object) => {
      const r = spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: 'c1', ...payload }), env: { ...env, TMUX: `${sock},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    const opt = (name: string) => tmux('show-options', '-w', '-v', '-q', '-t', pane, name).trim();
    const sub = { agent_id: 'a98869a30c80b9e20', agent_type: 'general-purpose' };

    hook({ hook_event_name: 'UserPromptSubmit' });
    hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'Mac checks', run_in_background: true } });
    hook({ hook_event_name: 'SubagentStart', ...sub });
    hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent' });
    hook({ hook_event_name: 'Stop' });
    assert.equal(opt('@ah-state'), 'done');
    // The subagent works on after the turn.
    hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ssh mac swift test' }, ...sub });
    hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', ...sub });
    assert.equal(opt('@ah-state'), 'done', 'the turn is still done');
    assert.doesNotMatch(opt('@ah-detail'), /swift test/, "the row doesn't say the subagent's command");
    // One that asks for permission blocks on you all the same.
    hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission', ...sub });
    assert.equal(opt('@ah-state'), 'waiting');
    assert.doesNotMatch(opt('@ah-ask'), /Mac checks/, "and it isn't the main agent's finished call that asks");
    hook({ hook_event_name: 'SubagentStop', ...sub });
    // The main agent's own next turn is read as ever.
    hook({ hook_event_name: 'UserPromptSubmit' });
    assert.equal(opt('@ah-state'), 'working');
  } finally {
    try {
      tmux('kill-server');
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the Claude hook keeps a question option\'s preview for the form', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-hook-'));
  const sock = join(dir, 's');
  const env = { ...process.env };
  delete env.TMUX;
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', sock, ...args], { env, encoding: 'utf8' });
  try {
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'hooktest');
    const pane = tmux('display-message', '-p', '-t', 'hooktest', '#{pane_id}').trim();
    const pid = tmux('display-message', '-p', '#{pid}').trim();
    const input = { questions: [{ question: 'Which layout?', header: 'Layout', multiSelect: false, options: [{ label: 'Stacked', description: 'One above the other', preview: '+----+\n| A  |\n+----+' }, { label: 'Inline' }] }] };
    const r = spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: 'c1', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: input }), env: { ...env, TMUX: `${sock},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const ask = JSON.parse(tmux('show-options', '-w', '-v', '-q', '-t', pane, '@ah-ask').trim());
    assert.equal(ask.kind, 'choice');
    assert.equal(ask.questions[0].options[0].preview, '+----+\n| A  |\n+----+');
    assert.equal(ask.questions[0].options[1].preview, undefined);
  } finally {
    try {
      tmux('kill-server');
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

// Codex 0.177 and 0.179 run `notify` as any thread of the session ends its turn (verified on the
// real CLI): the conversation's, each subagent's, and the one that names the conversation.
test("the Codex hook takes the conversation's own turn end, not its subagents' or its title's", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-hook-'));
  const sock = join(dir, 's');
  const env = { ...process.env, CODEX_HOME: join(dir, 'codex') };
  delete (env as NodeJS.ProcessEnv).TMUX;
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', sock, ...args], { env, encoding: 'utf8' });
  try {
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'hooktest');
    const pane = tmux('display-message', '-p', '-t', 'hooktest', '#{pane_id}').trim();
    const pid = tmux('display-message', '-p', '#{pid}').trim();
    const made = new Date(2026, 11, 19, 16, 0, 24);
    const hex = made.getTime().toString(16).padStart(12, '0');
    const id = (n: number) => `${hex.slice(0, 8)}-${hex.slice(8)}-7d73-95b5-184c7b1f584${n}`;
    const sessions = join(dir, 'codex', 'sessions', '2026', '12', '19');
    mkdirSync(sessions, { recursive: true });
    const rollout = (n: number, meta: object) => writeFileSync(join(sessions, `rollout-2026-12-19T16-00-24-${id(n)}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id: id(n), ...meta, base_instructions: { text: 'x'.repeat(20_000) } } }) + '\n');
    rollout(1, { source: 'vscode', thread_source: 'user' });
    rollout(2, { source: { subagent: { thread_spawn: { parent_thread_id: id(1), depth: 1 } } }, thread_source: 'subagent' });
    const hook = (n: number) => {
      const r = spawnSync(process.execPath, [HOOK, 'codex', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': id(n) })], { env: { ...env, TMUX: `${sock},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    const opt = (name: string) => tmux('show-options', '-w', '-v', '-q', '-t', pane, name).trim();
    hook(2);
    assert.equal(opt('@ah-state'), '', "a subagent's end says nothing");
    hook(3);
    assert.equal(opt('@ah-state'), '', 'nor does a thread without a rollout (its title)');
    hook(1);
    assert.equal(opt('@ah-state'), 'done');
    assert.equal(opt('@ah-harness-id'), id(1));
    hook(2);
    hook(3);
    assert.equal(opt('@ah-harness-id'), id(1), "the conversation is still the session's");
  } finally {
    try {
      tmux('kill-server');
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

// Claude Code's PermissionRequest names the very call it asks about, a subagent's too (recorded with 2.1.358).
test('what needs permission is told as a digest, and says nothing about the turn', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-hook-'));
  const sock = join(dir, 's');
  const env = { ...process.env };
  delete env.TMUX;
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', sock, ...args], { env, encoding: 'utf8' });
  try {
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'hooktest');
    const pane = tmux('display-message', '-p', '-t', 'hooktest', '#{pane_id}').trim();
    const pid = tmux('display-message', '-p', '#{pid}').trim();
    const event = (p: object) => {
      const r = spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: 'c1', ...p }), env: { ...env, TMUX: `${sock},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
      assert.deepEqual([r.status, r.stderr], [0, '']);
      return tmux('show-options', '-w', '-v', '-q', '-t', pane, '@ah-told').trim();
    };
    const told = (command: unknown, more: object = {}) => {
      const r = spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: 'c1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command }, ...more }), env: { ...env, TMUX: `${sock},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], 'it decides nothing, and holds up nothing');
      return tmux('show-options', '-w', '-v', '-q', '-t', pane, '@ah-told').trim();
    };
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    /** Half a digest without its spaces and line breaks, half with them. */
    const exactly = (command: string) => sha(command.replace(/[ \t\n]/g, '')).slice(0, 32) + sha(command.trim()).slice(0, 32);
    assert.ok(told('sleep 1 &&\n\techo "a  b"').startsWith(`tells main:16:${exactly('sleep 1 &&\n\techo "a  b"')}:`), 'half without its spaces and line breaks, half to the letter');
    // ah reads it back in the very form this hook writes (server/permission.ts `digestOf`): the two change together or not at all.
    for (const [command, twin] of [['ls', 'l s'], ['cd app # tidy up\nrm -rf ~/work', 'cd app # tidy up rm -rf ~/work'], ['\n echo "a  b"\n\tls \n', 'echo "a b"\n\tls']] as const) {
      const [, entry] = told(command).split(' ');
      assert.deepEqual([isTold(command, entry), isTold(twin, entry), isTold(twin, entry, true), isTold('ls -a', entry, true)], [true, false, true, false], JSON.stringify(command));
    }
    assert.ok(told('ls', { agent_id: 'a1', agent_type: 'general-purpose' }).startsWith(`tells sub-${sha('a1').slice(0, 8)}:2:${exactly('ls')}:`), 'and whose it is');
    assert.equal(tmux('show-options', '-w', '-t', pane).includes('@ah-state'), false, "a subagent's says nothing about the turn, nor does the main agent's");
    const long = `echo ${'x '.repeat(200_000)}`;
    assert.ok(told(long).startsWith(`tells main:200004:${exactly(long)}:`), 'however long it is');
    // Signs that show as nothing, or turn the writing round; another tool; nothing: said to be one ah can't know, before the others.
    for (const [command, more] of [['ls \u202e x'], ['ls \u200b'], ['ls \x1b[2K'], ['ls\rrm x'], ['']] as Array<[string, object?]>) {
      assert.ok(told('ls'));
      assert.match(told(command, more), command ? /^tells main:x:[0-9a-f]{64}:\d+ main:2:/ : /^tells main:0:[0-9a-f]{64}:\d+ main:2:/, JSON.stringify(command));
    }
    // In what the agent says of it too: that is drawn over it.
    assert.match(told('ls', { tool_input: { command: 'ls', description: 'It looks\rEdit file' } }), /^tells main:x:/);
    assert.match(told('ls', { tool_input: { command: 'ls', description: 'It looks\n\tat 😀 files' } }), /^tells main:2:/, 'not a line break, a tab or a picture');
    assert.ok(told('ls'));
    assert.equal(told(undefined, { tool_name: 'Write', tool_input: { file_path: '/x', content: 'y' } }).split(' ')[1]!.replace(/[0-9a-f]{64}:\d+/, ''), 'main:0:');
    // Those told before it stay, since several may wait at once, up to more than ah looks at.
    for (const c of ['one', 'two', 'three', 'four', 'five']) told(c);
    const digests = (said: string) => said.split(' ').filter((t) => /^(?:main|sub-[0-9a-f]{8}):\d+:[0-9a-f]{64}:\d+$/.test(t)).map((t) => t.split(':')[2]);
    /** Those that asked, and may be over or not since the same agent went on. */
    const asked = (said: string) => said.split(' ').filter((t) => /^(?:MAIN|SUB-[0-9a-f]{8}):/.test(t)).map((t) => t.split(':')[2]);
    /** Those that have begun and may ask yet. */
    const begun = (said: string) => said.split(' ').filter((t) => /^(?:Main|Sub-[0-9a-f]{8}):/.test(t)).map((t) => t.split(':')[2]);
    assert.deepEqual(digests(told('six')).slice(0, 4), ['six', 'five', 'four', 'three'].map(exactly));
    // A new turn ends the main agent's; a call that ended, done or failed, its own; a subagent's stays.
    assert.equal(event({ hook_event_name: 'UserPromptSubmit', prompt: 'go' }).startsWith('tells'), true);
    const call = (tool_input: object, more: object = {}) => ({ tool_name: 'Bash', tool_input, ...more });
    assert.deepEqual(digests(event({ hook_event_name: 'Stop' })), [exactly('ls')]);
    assert.deepEqual(digests(event({ hook_event_name: 'PostToolUse', ...call({ command: 'ls' }, { agent_id: 'a1' }) })), []);
    told('a b');
    told('c', { agent_id: 'a1' });
    told(undefined, { tool_name: 'Write', tool_input: { file_path: '/x', content: 'y' } });
    told('d');
    assert.equal(digests(event({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/x' } })).length, 4, 'one that only reads may run beside it');
    assert.equal(digests(event({ hook_event_name: 'PostToolUse', ...call({ command: 'c' }) })).length, 4, "a main agent's call isn't the subagent's of the same words");
    assert.equal(digests(event({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: '/x', content: 'y' } })).length, 3);
    assert.deepEqual(digests(event({ hook_event_name: 'PostToolUseFailure', ...call({ command: 'a b' }) })), [exactly('d'), exactly('c')]);
    assert.deepEqual(digests(event({ hook_event_name: 'Stop' })), [exactly('c')]);
    const last = event({ hook_event_name: 'PostToolUse', ...call({ command: 'c' }, { agent_id: 'a1' }) });
    assert.deepEqual([digests(last), last.startsWith('tells')], [[], true], 'its hooks tell, though nothing waits');
    // A carriage return before a line break as well: with a "\\" before it, the next row is a command of its own.
    for (const command of ['echo a \\\r\nls', 'ls\r\n']) assert.match(told(command), /^tells main:x:/, JSON.stringify(command));
    // Until another agent starts here; not at a /clear or a compaction, which are the same one.
    for (const [p, keeps] of [[{ hook_event_name: 'SessionEnd', reason: 'clear' }, true], [{ hook_event_name: 'SessionStart', source: 'clear' }, true], [{ hook_event_name: 'SessionStart', source: 'compact' }, true], [{ hook_event_name: 'SessionStart', source: 'startup' }, false]] as const)
      assert.equal(event(p).startsWith('tells'), keeps, JSON.stringify(p));
    // Hooks that never told of a request don't say with a call that they do: an older set has that one too. The call itself is told, and its end.
    const first = event({ hook_event_name: 'PreToolUse', ...call({ command: 'x' }) });
    assert.deepEqual([first.startsWith('tells'), begun(first)], [false, [exactly('x')]]);
    assert.equal(event({ hook_event_name: 'PostToolUse', ...call({ command: 'x' }) }), '');
    told('e');
    told('f', { agent_id: 'a1' });
    // The next command, said before Claude Code goes on with it. What that agent asked before may be over, or still be on the screen: it stays, as one that may be. Another's is as it was.
    const next = event({ hook_event_name: 'PreToolUse', ...call({ command: 'g' }) });
    assert.deepEqual([digests(next), begun(next), asked(next)], [[exactly('f')], [exactly('g')], [exactly('e')]]);
    const asks = told('g');
    assert.deepEqual([digests(asks), begun(asks), asked(asks)], [[exactly('g'), exactly('f')], [], [exactly('e')]], 'it asks');
    const two = event({ hook_event_name: 'PreToolUse', ...call({ command: 'h' }, { agent_id: 'a2' }) });
    assert.deepEqual([digests(two), begun(two), asked(two)], [[exactly('g'), exactly('f')], [exactly('h')], [exactly('e')]]);
    const ran = event({ hook_event_name: 'PostToolUse', ...call({ command: 'h' }, { agent_id: 'a2' }) });
    assert.deepEqual([digests(ran), begun(ran), asked(ran)], [[exactly('g'), exactly('f')], [], [exactly('e')]], 'or it ran without asking');
    const over = event({ hook_event_name: 'PostToolUse', ...call({ command: 'e' }) });
    assert.deepEqual([digests(over), asked(over)], [[exactly('g'), exactly('f')], []], 'its own end takes it along in that form too');
    // Two subagents with the same command: the end of one is its own.
    told('f', { agent_id: 'a2' });
    assert.deepEqual(digests(event({ hook_event_name: 'PostToolUse', ...call({ command: 'f' }, { agent_id: 'a2' }) })), [exactly('g'), exactly('f')]);
    // An edit's end may say more of it than its request did.
    told(undefined, { tool_name: 'Edit', tool_input: { file_path: '/x', old_string: 'a', new_string: 'b' } });
    assert.equal(digests(event({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: '/x', old_string: 'a', new_string: 'b', replace_all: false } })).length, 2);
    assert.equal(event({ hook_event_name: 'SessionEnd', reason: 'other' }), '');
    // A subagent that ended asks nothing any more, whatever it asked before.
    told('one', { agent_id: 'a1' });
    event({ hook_event_name: 'PreToolUse', ...call({ command: 'two' }, { agent_id: 'a1' }) });
    told('three', { agent_id: 'a2' });
    const ended = event({ hook_event_name: 'SubagentStop', agent_id: 'a1' });
    assert.deepEqual([digests(ended), begun(ended), asked(ended)], [[exactly('three')], [], []]);
    // More than is kept: the oldest are cut off, and that's said from then on, until nothing is left.
    let many = '';
    for (let i = 0; i < 25; i++) {
      many = told(`echo ${i}`, { agent_id: `b${i}` });
      if (many.length < 1900) assert.equal(many.includes('full'), false, `${many.length} characters`);
    }
    assert.match(many, /^tells full sub-/);
    assert.ok(many.length < 2200 && !digests(many).includes(exactly('three')), 'the first that asked is no longer in it');
    for (let i = 0; i < 25; i++) many = event({ hook_event_name: 'PostToolUse', ...call({ command: `echo ${i}` }, { agent_id: `b${i}` }) });
    assert.deepEqual(digests(many), []);
    assert.match(told('last'), /^tells main:4:/, 'nothing was left of it');
    assert.equal(event({ hook_event_name: 'SessionEnd', reason: 'other' }), '');
  } finally {
    tmux('kill-server');
    rmSync(dir, { recursive: true, force: true });
  }
});

// Its report was lost without a word where tmux stood still for two seconds, and what came after it then passed for the one on the screen.
test('a report tmux never took, or took without a word, is told by the next hook, in its place, and a command that begins first is told too', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-hook-'));
  const sock = join(dir, 's');
  const env = { ...process.env, TMUX: '', HOME: dir };
  const tmux = (...args: string[]) => execFileSync('tmux', ['-S', sock, ...args], { encoding: 'utf8', env });
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  for (const [name, then] of [['lost', ''], ['mute', `'${real}' "$@"`]]) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'tmux'), `#!/bin/sh\n${then}\nexec sleep 30\n`, { mode: 0o755 });
  }
  const notes = () => readdirSync(dir).filter((f) => f.startsWith('ah-untold-')).flatMap((f) => readdirSync(join(dir, f)).map((n) => join(dir, f, n)));
  try {
    tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'hooktest');
    const pid = tmux('display-message', '-p', '#{pid}').trim();
    const paneOf = () => tmux('new-window', '-d', '-P', '-F', '#{pane_id}', '-t', 'hooktest').trim();
    const hook = (pane: string, event: string, command: string, tmuxIs?: 'lost' | 'mute') =>
      new Promise<void>((done, failed) => {
        const at = Date.now();
        const child = execFile(process.execPath, [HOOK, 'claude'], { env: { ...env, PATH: tmuxIs ? `${join(dir, tmuxIs)}:${env.PATH}` : env.PATH, TMUX: `${sock},${pid},0`, TMUX_PANE: pane } }, (e, out, err) => {
          if (e || out || err) return failed(new Error(`${e} ${out} ${err}`));
          return Date.now() - at < 4500 ? done() : failed(new Error(`${Date.now() - at} ms`));
        });
        child.stdin!.end(JSON.stringify({ session_id: 'c1', hook_event_name: event, tool_name: 'Bash', tool_input: { command } }));
      });
    /** What's told, without digests and times: whose, and how long. */
    const told = (pane: string) => tmux('show-options', '-w', '-v', '-q', '-t', pane, '@ah-told').trim().replace(/:[0-9a-f]{64}:\d+/g, '');
    const [begins, wants, ends] = ['PreToolUse', 'PermissionRequest', 'PostToolUse'];
    type Step = [string, string, ('lost' | 'mute')?];
    const runs: Array<[string, Step[], string]> = [
      ['nothing lost', [[begins, 'a'], [wants, 'a'], [begins, 'bb'], [wants, 'bb']], 'tells main:2 MAIN:1'],
      ['the first request', [[begins, 'a'], [wants, 'a', 'lost'], [begins, 'bb'], [wants, 'bb']], 'tells main:2 MAIN:1'],
      ['all of the first', [[begins, 'a', 'lost'], [wants, 'a', 'lost'], [begins, 'bb'], [wants, 'bb']], 'tells main:2 MAIN:1'],
      ['all of both, until something else is told', [[begins, 'a', 'lost'], [wants, 'a', 'lost'], [begins, 'bb', 'lost'], [wants, 'bb', 'lost'], ['PostToolUseFailure', 'ccc']], 'tells main:2 MAIN:1'],
      ['one that has ended since', [[begins, 'a'], [wants, 'a', 'lost'], [ends, 'a'], [begins, 'bb'], [wants, 'bb']], 'tells main:2'],
      ['one it took all the same is told once', [[wants, 'a', 'mute'], [ends, 'ccc'], [begins, 'bb']], 'tells Main:2 MAIN:1'],
      ['one begun, before any request', [[begins, 'a']], 'Main:1'],
      ['and its end', [[begins, 'a'], [ends, 'a']], ''],
    ];
    await Promise.all(runs.map(async ([what, steps, is]) => {
      const pane = paneOf();
      for (const [event, command, lost] of steps) await hook(pane, event, command, lost);
      assert.equal(told(pane), is, what);
    }));
    assert.deepEqual(notes(), [], 'nothing is left written down');
    // Written down: for this user alone, and no word of the command.
    const pane = paneOf();
    await hook(pane, wants, 'deploy --key=orbit-secret', 'lost');
    const [note] = notes();
    assert.deepEqual([statSync(note!).mode & 0o777, statSync(dirname(note!)).mode & 0o777], [0o600, 0o700]);
    assert.match(readFileSync(note!, 'utf8'), /^main:\d+:[0-9a-f]{64}:\d+$/);
    // What isn't of that form is no report, and does nothing.
    writeFileSync(join(dirname(note!), '1'), `main:1:${'0'.repeat(64)}:1 #(touch ${join(dir, 'ran')})`);
    await hook(pane, 'PostToolUseFailure', 'x');
    assert.deepEqual([told(pane), existsSync(join(dir, 'ran')), notes()], ['tells main:24', false, []]);
    // Two at once, while one is still written down: both tell it, and it's there once.
    await hook(pane, wants, 'a', 'lost');
    await Promise.all([hook(pane, 'PostToolUseFailure', 'x'), hook(pane, 'PostToolUseFailure', 'y')]);
    assert.deepEqual([told(pane), notes()], ['tells main:1 main:24', []]);
    await hook(pane, wants, 'a', 'lost');
    // A pane that is gone has nobody to tell.
    tmux('kill-pane', '-t', pane);
    await hook(pane, ends, 'x');
    assert.deepEqual(notes(), []);
  } finally {
    tmux('kill-server');
    rmSync(dir, { recursive: true, force: true });
  }
});

// Claude Code may wait for a hook, and a hook's words may stand in `ps` for as long as its command runs.
test("a request is never held up or failed by its hook: no ah, no tmux, one that hangs; and the command is in none of its calls", () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-hook-'));
  try {
    const calls = join(dir, 'calls');
    const slow = join(dir, 'slow');
    for (const [name, then] of [['hangs', 'sleep 30'], ['fails', 'exit 1']] as const) {
      const bin = join(dir, name);
      mkdirSync(bin);
      writeFileSync(join(bin, 'tmux'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${calls}'\nexec ${then === 'exit 1' ? 'false' : then}\n`, { mode: 0o755 });
    }
    mkdirSync(slow);
    const secret = `deploy --key=orbit-secret ${'x '.repeat(300)}`;
    for (const [what, path] of [['a tmux that hangs', join(dir, 'hangs')], ['one that fails', join(dir, 'fails')], ['none at all', slow]]) {
      const at = Date.now();
      const r = spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: 'c1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: secret } }), env: { PATH: `${path}:/usr/bin:/bin`.replace(what === 'none at all' ? ':/usr/bin:/bin' : '', ''), HOME: dir, TMUX: `${dir}/nobody,1,0`, TMUX_PANE: '%1' }, encoding: 'utf8' });
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], what);
      assert.ok(Date.now() - at < 4500, `${what}: ${Date.now() - at} ms, under the 5 s its settings give it`);
    }
    const said = readFileSync(calls, 'utf8');
    assert.match(said, /^@ah-told$/m);
    assert.match(said, /^tells #\{.*\}main:\d+:[0-9a-f]{64}:\d+ /m);
    assert.doesNotMatch(said, /deploy|orbit|secret|x x/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
