// A permission prompt end to end: the real hook, fed what Claude Code 2.1.358 sent it, over the
// screens that version drew (server/fixtures/permission).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asks } from '../server/askLine.ts';
import { cleanup, http, sleep, startAh, until } from './helpers.ts';

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
/** A screen's file: Claude Code's own, or one a test made of it. */
const screen = (name: string) => name.startsWith('/') ? name : path(`../server/fixtures/permission/claude-2.1.358-${name}.txt`);
const keys = (log: string) => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('KEY:')).map((l) => JSON.parse(l.slice(4))).join('') : '');
/** As recorded: Claude Code's Notification names no agent and no call, whoever it's for. */
const PROMPT = { hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' };

async function session(size: string, ...args: [object, ...string[]] | string[]) {
  const more = typeof args[0] === 'object' ? args[0] : {};
  const screens = args.filter((a): a is string => typeof a === 'string');
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const command = ['exec', process.execPath, path('./fixtures/drawn-dialog.js'), log, ...screens.map(screen)].join(' ');
  // As it is set on a real host: at 1, a row that counts seconds would read as still between two of them.
  const ah = await startAh({ auth: { mode: 'off' }, idleAfter: 4, presets: [{ id: 'claude', name: 'Claude', command, match: '^node$', approveKeys: ['Enter'], denyKeys: ['Escape'], ...more }] }, dir);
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

/** Asked, and shown to need you. */
async function asked(s: Awaited<ReturnType<typeof session>>) {
  turn(s.hook);
  return prompted(s);
}

async function prompted(s: Awaited<ReturnType<typeof session>>) {
  s.hook(PROMPT);
  return until(async () => {
    const w = await s.window();
    return w?.status === 'waiting' && w.ask ? w : null;
  }, 10_000, 'needs you');
}

test('an alert has a command whole only where the screen proves it, through a real session', async (t) => {
  const drawn = readFileSync(screen('command-80x24'), 'utf8');
  const own = 'mkdir -p build/x && cp README.md build/x/';
  const [top, foot] = [drawn.indexOf(' Bash command\n'), drawn.indexOf(' Do you want to proceed?')];
  assert.ok(top > 0 && foot > top);
  // As Claude Code drew it before it put rules round a command: the command, then the words about it.
  const before = (...rows: string[]) => `${drawn.slice(0, top)} Bash command\n${rows.map((r) => `   ${r}\n`).join('')}${drawn.slice(foot)}`;
  const cases = {
    'between rules, words about it beside them': [drawn, own, `Wants to run ${own}`, true],
    'no rules, and what is below only the last call says is not the command': [before('git status', 'rm -rf ./data'), 'git status', 'Wants to run git status …', false],
    'no rules, going on where the last call ends': [before('git status && rm -rf ./data'), 'git status', 'Wants to run git status && rm -rf ./data', false],
    'no rules, nothing below it': [before('git status'), 'git status', 'Wants to run git status', false],
  } as const;
  await Promise.all(Object.entries(cases).map(([name, [text, last, line, whole]]) => t.test(name, async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'ah-it-')), 'screen.txt');
    writeFileSync(file, text);
    const s = await session('80x24', file);
    try {
      // The main agent's call is still going as the prompt comes: its words are the hook's.
      s.hook({ hook_event_name: 'UserPromptSubmit' });
      s.hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: last }, tool_use_id: 'toolu_01main' });
      const w = await prompted(s);
      assert.deepEqual(asks(w), { line, whole }, JSON.stringify([w.ask, w.detail]));
      assert.equal(w.answerable, true, 'its card shows all of it, and still answers');
    } finally {
      await cleanup(s.ah);
    }
  })));
});

test('a request answered in the terminal stops waiting, though the agent it was for works on', async () => {
  const s = await session('100x45', 'subagent-100x45', 'answered-subagent-running-100x45');
  try {
    const w = await asked(s);
    // Claude Code says nothing of a subagent's going on, and its row counts the seconds.
    s.next();
    await until(async () => (await s.window()).status !== 'waiting', 6000, 'no longer waiting, under a footer that never stands still');
    assert.equal((await s.window()).ask, null);
    for (const [what, body] of [['answer', { answer: 'approve', prompt: w.askId }], ['answer', { answer: 'approve' }], ['answer', { answer: 'deny' }], ['choose', { key: '1', prompt: w.askId }]] as const) {
      const late = await http(s.ah, 'POST', `/api/sessions/${s.uid}/${what}`, { body });
      assert.deepEqual([late.status, late.json().code], [409, 'not_waiting'], `${what}: ${late.body}`);
    }
    await sleep(300);
    assert.equal(keys(s.log), '', 'nothing typed into the empty box');
  } finally {
    await cleanup(s.ah);
  }
});

// No hook has spoken: the screen alone says what the session does.
test("a request's words over the input box offer no Approve; a request does, until the box is back", async () => {
  const { DEFAULT_PRESETS } = await import('../server/config.ts');
  const { waitingPatterns } = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
  const dir = mkdtempSync(join(tmpdir(), 'ah-screens-'));
  const [rule, told] = ['─'.repeat(80), join(dir, 'told.txt')];
  writeFileSync(told, ['❯ a worker asks for its permission:', '', '  Bash command', '    make release', '  Do you want to proceed?', '', '● That one is theirs to answer.', '', rule, '❯ half a message', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n'));
  const s = await session('80x24', { waitingPatterns }, told, 'command-80x24', told);
  try {
    const refused = async (what: string) => {
      for (const body of [{ answer: 'approve' }, { answer: 'deny' }]) {
        const r = await http(s.ah, 'POST', `/api/sessions/${s.uid}/answer`, { body });
        assert.deepEqual([r.status, r.json().code], [409, 'not_waiting'], `${what}: ${r.body}`);
      }
    };
    // Past the quiet period (4 s) after which a request's words count.
    for (let i = 0; i < 12; i++) {
      const w = await s.window();
      assert.deepEqual([w.status === 'waiting', w.ask, w.askId, w.answerable], [false, null, null, false], JSON.stringify(w.ask));
      await sleep(500);
    }
    await refused('told of one');
    s.next();
    const up = await until(async () => { const w = await s.window(); return w.status === 'waiting' && w.answerable && w; }, 10_000, 'its own request is seen');
    assert.deepEqual([up.statusSource, up.ask.kind], ['screen', 'screen']);
    s.next();
    await until(() => s.ah.tmux('capture-pane', '-p', '-t', s.id).includes('half a message'), 5000, 'answered in the terminal');
    const late = await http(s.ah, 'POST', `/api/sessions/${s.uid}/answer`, { body: { answer: 'approve', prompt: up.askId } });
    assert.deepEqual([late.status, late.json().code], [409, 'not_waiting'], late.body);
    await sleep(300);
    assert.equal(keys(s.log), '', 'nothing went into the box');
  } finally {
    await cleanup(s.ah);
  }
});

test('a message held by a request goes in once its dialog has gone, though the footer never stands still', async () => {
  const s = await session('100x45', 'subagent-100x45', 'answered-subagent-running-100x45');
  try {
    const w = await asked(s);
    const text = 'and then the docs';
    const sent = await http(s.ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text } });
    assert.equal(sent.json().outcome, 'queued', sent.body);
    await sleep(2500);
    assert.equal(keys(s.log), '', 'held while the dialog is up');
    // Answered in the terminal: Claude Code's hook says nothing, and the subagent's row counts on.
    s.next();
    await until(() => s.ah.tmux('capture-pane', '-p', '-t', s.id).includes('check if the cleanup finished'), 5000, 'the input box is back');
    const late = await http(s.ah, 'POST', `/api/sessions/${s.uid}/answer`, { body: { answer: 'approve', prompt: w.askId } });
    assert.deepEqual([late.status, late.json().code], [409, 'not_waiting'], late.body);
    const gone = Date.now();
    await until(() => keys(s.log).includes(text), 10_000, 'the message typed in');
    assert.ok(Date.now() - gone < 8000, 'within seconds');
    assert.equal(keys(s.log).replaceAll(/\x1b\[20[01]~/g, '').trimStart().indexOf(text), 0, 'and nothing before it: Approve typed no key');
  } finally {
    await cleanup(s.ah);
  }
});

test('a yes just after the dialog went types nothing', async () => {
  const s = await session('100x45', 'subagent-100x45', 'answered-subagent-running-100x45');
  try {
    const w = await asked(s);
    s.next();
    await until(() => s.ah.tmux('capture-pane', '-p', '-t', s.id).includes('check if the cleanup finished'), 5000, 'the input box is back');
    const late = await http(s.ah, 'POST', `/api/sessions/${s.uid}/answer`, { body: { answer: 'approve', prompt: w.askId } });
    assert.deepEqual([late.status, late.json().code], [409, 'not_waiting'], late.body);
    await sleep(300);
    assert.equal(keys(s.log), '');
  } finally {
    await cleanup(s.ah);
  }
});

test("the main agent's own request, approved, leaves it at work", async () => {
  const s = await session('80x24', 'command-80x24', 'answered-main-running-80x24');
  try {
    s.hook({ hook_event_name: 'UserPromptSubmit' });
    s.hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'mkdir -p build/x && cp README.md build/x/' }, tool_use_id: 'toolu_01' });
    s.hook(PROMPT);
    const w = await until(async () => {
      const w = await s.window();
      return w?.status === 'waiting' ? w : null;
    }, 10_000, 'needs you');
    assert.equal(w.detail, '$ mkdir -p build/x && cp README.md build/x/');
    s.next();
    await until(async () => (await s.window()).status === 'busy', 6000, 'at work: its own row counts the turn');
  } finally {
    await cleanup(s.ah);
  }
});

test('a request stays while its dialog is up, moving or still, whole or not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  // Claude counts down in the dialog itself, in an unattended session.
  const ticking = join(dir, 'ticking.txt');
  const top = `${'─'.repeat(49)}\n Bash command\n Clear the old pictures\n${'╌'.repeat(49)}\n rm -rf /home/me/.cache/ws5/shots/l7-*/*\n`;
  writeFileSync(ticking, top + readFileSync(path('../server/fixtures/countdown/claude-auto-deny-49x37-0m30.txt'), 'utf8').replace('0:30', '{t}:30'));
  // One that ah can't read: Claude Code's words another day.
  const other = join(dir, 'other.txt');
  writeFileSync(other, readFileSync(screen('subagent-49x37'), 'utf8').replace(/ [❯ ] \d\. /g, '   ').replace('Do you want to proceed?', 'Shall it?'));
  const beds = await Promise.all([ticking, 'subagent-49x8', other].map((name) => session(name === 'subagent-49x8' ? '49x8' : '49x37', name)));
  try {
    const first = await Promise.all(beds.map(asked));
    await sleep(6000);
    const then = await Promise.all(beds.map((s) => s.window()));
    assert.deepEqual(then.map((w) => w.status), ['waiting', 'waiting', 'waiting']);
    assert.deepEqual(then.map((w) => w.askId), first.map((w) => w.askId), 'the same requests');
    assert.deepEqual(then.map((w) => [w.answerable, !!w.denies]), [[true, false], [false, true], [false, false]], 'one cut off can be denied; one that was not read is answered in the terminal');
    const late = await http(beds[2].ah, 'POST', `/api/sessions/${beds[2].uid}/answer`, { body: { answer: 'approve' } });
    assert.deepEqual([late.status, late.json().code], [409, 'not_waiting'], late.body);
    assert.equal(keys(beds[2].log), '');
  } finally {
    await Promise.all(beds.map((s) => cleanup(s.ah)));
  }
});

test('the same words asked again are another request, and an old yes is not for it', async () => {
  const s = await session('49x37', 'subagent-49x37');
  try {
    const w = await asked(s);
    await sleep(1100);
    s.hook(PROMPT);
    const next = await until(async () => {
      const now = await s.window();
      return now.askId !== w.askId ? now : null;
    }, 5000, 'another request');
    assert.equal(next.ask.text, w.ask.text);
    const late = await http(s.ah, 'POST', `/api/sessions/${s.uid}/answer`, { body: { answer: 'approve', prompt: w.askId } });
    assert.deepEqual([late.status, late.json().code], [409, 'prompt_changed'], late.body);
    assert.equal(keys(s.log), '');
  } finally {
    await cleanup(s.ah);
  }
});

test('a message never answers a request, said by the hook or not yet, its rows on screen or not', async () => {
  const beds = await Promise.all([session('49x37', 'subagent-49x37'), session('49x10', 'subagent-49x10')]);
  try {
    // Drawn, and its hook speaks six seconds later.
    turn(beds[0].hook);
    await until(async () => !['waiting', 'busy'].includes((await beds[0].window()).status), 10_000, 'the turn is over');
    await asked(beds[1]);
    for (const s of beds) {
      const sent = await http(s.ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text: 'and then the docs' } });
      assert.equal(sent.json().outcome, 'queued', sent.body);
    }
    await sleep(2500);
    assert.deepEqual(beds.map((s) => keys(s.log)), ['', ''], 'nothing typed: its Enter would have been a yes');
  } finally {
    await Promise.all(beds.map((s) => cleanup(s.ah)));
  }
});

// Recorded: Claude Code 2.1.358 draws a request that comes while words stand in its box over the box, "Send or
// clear your message to answer" under it. A key goes into the words, and Enter sends them.
const WAITS_OVER_BOX = [
  { screens: ['typed-under-request-100x45', 'typed-under-request-49x8', 'typed-under-request-38x9'], ask: 'tool', says: /^Needs your permission, for something ah can't read/, hooks: [PROMPT] },
  {
    screens: ['question-under-words-100x45', 'question-under-words-49x24'],
    ask: 'choice',
    says: /^Which color should the orbit page have\?$/,
    hooks: [{ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_03', tool_input: { questions: [{ question: 'Which color should the orbit page have?', header: 'Color', multiSelect: false, options: [{ label: 'Blue', description: 'Calm' }, { label: 'Green', description: 'Fresh' }] }] } }],
  },
];
// The owner's own report: a card with only No, where the terminal had three answers.
test('a command longer than a narrow terminal, under a warning and a countdown: every answer it has, and the yes goes in', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ah-it-')), 'narrow.txt');
  writeFileSync(file, [
    ' │ node /var/tmp/orbit/scratchpad/try.mts', ' │  2>&1 | grep -v Warn;', ' │  node_modules/.bin/tsc --noEmit -p . | head', '╌'.repeat(49),
    ' Dangerous rm operation not ruled out — the shell', ' may read this command differently than it was', ' parsed', '',
    ' ⚠ Claude Code will automatically block this', ' request in 1:32, to avoid holding up an', ' unattended session', '',
    ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and switch to auto mode · auto mode', '      handles these prompts for you', '   3. No', ' ↑ 14 more lines', ' tab to amend · ctrl+x ctrl+k t… · esc to cancel',
  ].join('\n'));
  const { ah, uid, log, window, hook } = await session('49x20', file);
  try {
    const call = { tool_name: 'Bash', tool_input: { command: 'cd /home/me/code/orbit && pnpm vitest run;\nnode /var/tmp/orbit/scratchpad/try.mts 2>&1 | grep -v Warn; node_modules/.bin/tsc --noEmit -p . | head' }, tool_use_id: 'toolu_01' };
    hook({ hook_event_name: 'SessionStart', source: 'startup' });
    hook({ hook_event_name: 'UserPromptSubmit' });
    hook({ hook_event_name: 'PreToolUse', ...call });
    hook({ hook_event_name: 'PermissionRequest', ...call });
    hook(PROMPT);
    const w = await until(async () => { const q = await window(); return q?.status === 'waiting' && q.statusSource === 'hook' && q.ask?.options?.length ? q : null; }, 15_000, 'asks');
    assert.deepEqual(w.ask.options.map((o: any) => o.label), ['Yes', 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No']);
    assert.deepEqual([w.ask.unseen, w.answerable], [true, false], 'said as seen in part, and no Approve on an alert');
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve', prompt: w.askId } })).status, 409);
    assert.equal(keys(log), '');
    const yes = await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '1', prompt: w.askId } });
    assert.equal(yes.status, 200, yes.body);
    await until(() => keys(log) === '1', 5000, 'answered');
  } finally {
    await cleanup(ah);
  }
});

for (const { screens, ask, says, hooks } of WAITS_OVER_BOX) {
  test(`one that came while words stood in the box waits, for its terminal only (${ask})`, async () => {
    const beds = await Promise.all(screens.map((name) => session(name.split('-').at(-1)!, path(`../server/fixtures/over-a-request/claude-2.1.358-${name}.txt`), 'answered-main-running-80x24')));
    try {
      await Promise.all(beds.map(async (s) => {
        turn(s.hook);
        for (const h of hooks) s.hook(h);
        // Longer than it takes to be taken for answered.
        await sleep(3000);
        const w = await until(async () => {
          const now = await s.window();
          return now?.status === 'waiting' && now.ask ? now : null;
        }, 10_000, 'needs you');
        assert.deepEqual([w.ask.kind, w.ask.options, w.ask.questions, w.ask.dialog, w.answerable], [ask, undefined, undefined, undefined, false]);
        assert.match(w.ask.text, says);
        const post = (what: string, body: object) => http(s.ah, 'POST', `/api/sessions/${s.uid}/${what}`, { body });
        for (const prompt of [undefined, w.askId])
          for (const [what, body] of [['answer', { answer: 'approve' }], ['answer', { answer: 'deny' }], ['choose', { key: '1' }], ['questions', { answers: [{ selected: [0] }] }]] as const) {
            const r = await post(what, { ...body, ...(prompt ? { prompt } : {}) });
            assert.ok(r.status === 409 || r.status === 400, `${what} ${JSON.stringify(body)}: ${r.status} ${r.body}`);
          }
        const sent = await post('send', { text: 'and then the docs' });
        assert.equal(sent.json().outcome, 'queued', sent.body);
        await sleep(1500);
        assert.equal(keys(s.log), '', 'nothing typed into the words in the box');
        // Answered in the terminal: the box is alone again.
        s.next();
        await until(async () => (await s.window()).status !== 'waiting', 10_000, 'it is over');
      }));
    } finally {
      await Promise.all(beds.map((s) => cleanup(s.ah)));
    }
  });
}

test('in a pane too short for its answers, those in sight are yours to give, and Esc where its foot names it', async () => {
  for (const [key, types] of [['1', '1'], ['Escape', '\x1b']]) {
    const { ah, uid, log, window, hook } = await session('49x10', 'subagent-49x10');
    try {
      turn(hook);
      hook(PROMPT);
      const w = await until(async () => { const w = await window(); return w?.status === 'waiting' && w.ask?.options?.length ? w : null; }, 10_000, 'needs you');
      assert.deepEqual([w.ask.options.map((o: any) => o.key), w.ask.cut, w.ask.unseen, w.answerable], [['1', '2', 'Escape'], true, true, false]);
      const r = await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key, prompt: w.askId } });
      assert.equal(r.status, 200, r.body);
      await until(() => keys(log) === types, 5000, `answered with ${key}`);
    } finally {
      await cleanup(ah);
    }
  }
});

// The owner's own report: "only lets me say no?? In the terminal I had both yes and no".
test('a command longer than a phone\'s terminal: every answer it has, all of the command from the conversation, and the yes goes in', async () => {
  const command = 'cd /home/me/code/orbit && pnpm vitest run --reporter=dot;\nnode /var/tmp/orbit/scratchpad/try.mts 2>&1 | grep -v Warn; node_modules/.bin/tsc --noEmit -p . | head';
  const file = join(mkdtempSync(join(tmpdir(), 'ah-it-')), 'narrow.txt');
  writeFileSync(file, [
    ' │ node /var/tmp/orbit/scratchpad/try.mts', ' │  2>&1 | grep -v Warn;', ' │  node_modules/.bin/tsc --noEmit -p . | head', '╌'.repeat(49),
    ' Dangerous rm operation not ruled out — the shell', ' may read this command differently than it was', ' parsed', '',
    ' ⚠ Claude Code will automatically block this', ' request in 1:32, to avoid holding up an', ' unattended session', '',
    ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and switch to auto mode · auto mode', '      handles these prompts for you', '   3. No', ' ↑ 14 more lines', ' tab to amend · ctrl+x ctrl+k t… · esc to cancel',
  ].join('\n'));
  const { ah, uid, log, window, hook: tell } = await session('49x20', file);
  const session_id = '0b5f7c1e-2f7d-4c5a-9b59-3f0e6a1d2c3b';
  const hook = (payload: object) => tell({ session_id, ...payload });
  try {
    // Its conversation, which has begun long before, as a real one's.
    const talk = join(ah.dir, 'claude', 'projects', '-home-me-code-orbit', `${session_id}.jsonl`);
    const says = (row: object) => appendFileSync(talk, `${JSON.stringify({ sessionId: session_id, cwd: '/home/me/code/orbit', timestamp: new Date().toISOString(), ...row })}\n`);
    mkdirSync(join(talk, '..'), { recursive: true });
    says({ type: 'user', message: { role: 'user', content: 'check it' } });
    const call = { tool_name: 'Bash', tool_input: { command, description: 'Check the reader' }, tool_use_id: 'toolu_01' };
    const seen = async (what: string, is: (w: any) => boolean) => until(async () => { const w = await window(); return w?.status === 'waiting' && w.statusSource === 'hook' && is(w) ? w : null; }, 15_000, what);
    hook({ hook_event_name: 'SessionStart', source: 'startup' });
    hook({ hook_event_name: 'UserPromptSubmit' });
    hook({ hook_event_name: 'PreToolUse', ...call });
    hook({ hook_event_name: 'PermissionRequest', ...call });
    hook(PROMPT);
    const part = await seen('asks, seen in part', (w) => w.ask.options?.length === 3);
    assert.deepEqual([part.ask.cut, part.ask.unseen, part.answerable, part.ask.options.map((o: any) => o.label)], [true, true, false, ['Yes', 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No']]);
    const called = (id: string, input: object) => says({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input }] } });
    // Another call, of the same letters: it isn't this one, and the asked one isn't written yet.
    called('toolu_00', { ...call.tool_input, command: command.replace('\n', ' ') });
    await new Promise((r) => setTimeout(r, 2500));
    assert.deepEqual([(await window())!.ask.cut, (await window())!.ask.text], [true, part.ask.text], 'never said for it');
    called(call.tool_use_id, call.tool_input);
    called('toolu_02', { ...call.tool_input, command: command.replace('\n', ' ') });
    const whole = await seen('its whole command', (w) => w.ask.cut === false);
    assert.equal(whole.detail, `$ ${command}`);
    assert.match(whole.ask.text, /^Bash command\n  cd \/home\/me\/code\/orbit && pnpm vitest/);
    assert.deepEqual([whole.askId, whole.answerable, whole.ask.whole], [part.askId, false, undefined], 'the same request, and still no Approve on an alert');
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve', prompt: whole.askId } })).status, 409);
    assert.equal(keys(log), '');
    const yes = await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '1', prompt: part.askId } });
    assert.equal(yes.status, 200, yes.body);
    await until(() => keys(log) === '1', 5000, 'answered');
  } finally {
    await cleanup(ah);
  }
});
