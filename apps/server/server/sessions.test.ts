import { test, mock } from 'node:test';
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { isQuestionDialog, takesEnter, folderGone, notUp, undrawn, requestGone, computeStatus, outputQuiet, flagOnlyMode, footerMode, screenAsks, adoptTranscripts, hasToolWork, turnToolWork, atShellPrompt, processNames, shellDetail, stillScreen, trackContent, repoInfo, commandBusy, type Ask, type StatusInput, type WindowView } from './sessions.ts';
import { agyQuota, noticeOn, noticeSince, resetTime, screenLimit } from './limitWords.ts';
import { turnRowShows } from './codexTurn.ts';
import { DEFAULT_PRESETS, loadConfig } from './config.ts';
import type { Proc } from './procs.ts';
import { asksHowToResume, asksModelSwitch, approves, onlyYours, beginsOn, parsePicker, readsAsNo, screenLines } from './choices.ts';
import { PART_NOTE, toldOf } from './permission.ts';
import { guarded } from './supervision.ts';
import { boxDrawn, ownBoxUp, viewOpen } from './agentgate.ts';
import { AGY_COMMAND_NARROW, AGY_QUOTA_NARROW, AGY_RSYNC_NARROW, AGY_TASK_AT_PROMPT, AGY_TASK_AT_PROMPT_NARROW, AGY_TURN_WITH_TASK_NARROW } from '../test/agy.ts';

const base: StatusInput = { now: 1000, activity: 900, seen: 900, viewers: 0, idleAfter: 4, hook: null, screenWaiting: false };
const status = (o: Partial<StatusInput>) => computeStatus({ ...base, ...o }).status;

test("a folder is gone when nothing is at its path, not when ah can't look, or doesn't know the path", (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-gone-'));
  t.after(() => { chmodSync(join(dir, 'shut'), 0o700); rmSync(dir, { recursive: true, force: true }); });
  mkdirSync(join(dir, 'shut', 'in'), { recursive: true });
  mkdirSync(join(dir, 'here'));
  assert.equal(folderGone(join(dir, 'here')), false);
  rmSync(join(dir, 'here'), { recursive: true });
  assert.equal(folderGone(join(dir, 'here')), true);
  chmodSync(join(dir, 'shut'), 0);
  assert.equal(folderGone(join(dir, 'shut', 'in')), false, 'no way in: nothing is said of it');
  for (const unknown of ['', '~', 'some/where']) assert.equal(folderGone(unknown), false);
});

test('activity heuristics', () => {
  assert.equal(status({ activity: 999 }), 'busy');
  assert.equal(status({}), 'idle');
  assert.equal(status({ activity: 950, seen: 900 }), 'attention', 'output since last look');
  assert.equal(status({ activity: 950, seen: 0 }), 'idle', 'never viewed: no unread signal');
  assert.equal(status({ activity: 950, seen: 900, viewers: 1 }), 'idle', 'someone is looking');
});

test('activity is whole seconds: output just before the second turned is not quiet yet', () => {
  // Printed at 999.95, tmux says 999: at 1000.02 it was 70 ms ago, not a second.
  assert.equal(outputQuiet(1000.02, 999, 1), false);
  assert.equal(status({ now: 1000.02, activity: 999, idleAfter: 1 }), 'busy');
  assert.equal(status({ now: 1003.5, activity: 999, idleAfter: 4 }), 'busy', 'at most 3.5 s ago');
  // A full idleAfter after the end of its second, it was quiet that long whenever in it it came.
  assert.equal(outputQuiet(1001, 999, 1), true);
  assert.equal(status({ now: 1004, activity: 999, seen: 999, idleAfter: 4 }), 'idle');
});

test('hooks win over heuristics', () => {
  assert.equal(status({ hook: { state: 'waiting', at: 990 } }), 'waiting');
  assert.equal(status({ activity: 990, hook: { state: 'working', at: 990 } }), 'busy');
  assert.equal(status({ activity: 900, hook: { state: 'working', at: 900 } }), 'idle', 'silent "working" is stale');
  assert.equal(status({ hook: { state: 'done', at: 950 } }), 'attention');
  assert.equal(status({ hook: { state: 'done', at: 850 } }), 'idle', 'already seen');
});

test('a start is nothing to read, an answer from before it is', () => {
  assert.equal(status({ hook: { state: 'idle', at: 950 } }), 'idle', 'started after the last look: no turn has ended');
  assert.equal(status({ hook: { state: 'idle', at: 950, doneAt: 940 } }), 'attention', 'cleared or resumed over an unread answer');
  assert.equal(status({ hook: { state: 'idle', at: 950, doneAt: 850 } }), 'idle', 'over one that was read');
  assert.equal(status({ viewers: 1, hook: { state: 'idle', at: 950, doneAt: 940 } }), 'idle', 'someone is looking');
});

test('a finished turn never reads busy from trailing activity', () => {
  // Agent TUIs repaint their idle screen on a timer, so tmux activity stays
  // fresh after Stop: the reply on screen means idle/done, not working.
  assert.equal(status({ activity: 999, seen: 999, viewers: 1, hook: { state: 'done', at: 950 } }), 'idle');
  assert.equal(status({ activity: 999, seen: 999, hook: { state: 'idle', at: 950 } }), 'idle');
  assert.equal(status({ activity: 999, hook: { state: 'done', at: 999 } }), 'attention', 'an unseen finish still pings');
});

test('a static screen goes quiet even while activity ticks', () => {
  assert.equal(status({ activity: 999, seen: 999, viewers: 1, quiet: true }), 'idle', 'an idle repaint is not work');
  assert.equal(status({ activity: 999, seen: 999, viewers: 1, quiet: false }), 'busy', 'a changing screen is work');
  assert.equal(status({ quiet: true, screenWaiting: true }), 'waiting', 'questions still surface once quiet');
});

test('content clock advances only on visible change', () => {
  const first = trackContent(undefined, 'a\nb', 900, 1000);
  assert.equal(first.at, 901, 'first sight inherits activity, from the end of its whole second');
  assert.equal(trackContent(first, 'a\nb', 900, 1000).at, 901, 'a repaint keeps the old time');
  assert.equal(trackContent(first, 'a\nc', 999, 1000).at, 1000, 'new text restarts the clock');
});

test('a screen first seen as a second turns has not been still for that second', () => {
  // Drawn at 99.9, which tmux says as 99; looked at 0.15 s later.
  const first = trackContent(undefined, '.', 99, 100.05);
  assert.ok(100.05 - first.at < 1, `still for ${100.05 - first.at} s`);
  assert.ok(first.at <= 100.05, 'and never later than now');
  assert.equal(trackContent(undefined, '.', 90, 100.05).at, 91, 'one quiet for long is quiet at once');
});

test('screen rules only apply to quiet windows', () => {
  assert.equal(status({ screenWaiting: true }), 'waiting');
  assert.equal(status({ activity: 999, screenWaiting: true }), 'busy');
});

test('silent tool commands remain busy while explicit waiting and completion win', () => {
  assert.equal(status({ toolRunning: true }), 'busy');
  assert.equal(status({ toolRunning: true, hook: { state: 'working', at: 900 } }), 'busy');
  assert.equal(status({ toolRunning: true, hook: { state: 'waiting', at: 900 } }), 'waiting');
  assert.equal(status({ toolRunning: true, hook: { state: 'done', at: 950 } }), 'attention');
  assert.equal(status({ toolRunning: true, screenWaiting: true }), 'waiting');
  assert.equal(status({ hook: { state: 'working', at: 999 } }), 'busy', 'fresh hooks count even before output');
});

test('tool detection follows the agent subtree and ignores persistent services', () => {
  const procs = new Map([
    [1, [{ pid: 2, ppid: 1, argv: ['claude'] }, { pid: 3, ppid: 1, argv: ['bash', '-c', 'sleep 60'] }]],
    [2, [{ pid: 4, ppid: 2, argv: ['node', 'mcp-server.js'] }]],
  ]);
  assert.equal(hasToolWork(procs, 2), false);
  procs.set(4, [{ pid: 5, ppid: 4, argv: ['/bin/bash', '-lc', 'sleep 60'] }]);
  assert.equal(hasToolWork(procs, 2), true);
});

test("a background task agy left running isn't a turn: its footer says it's at its prompt", () => {
  const procs = new Map([[1, [{ pid: 2, ppid: 1, argv: ['agy'] }]], [2, [{ pid: 3, ppid: 2, argv: ['bash', '-c', 'sleep infinity | node host.mjs'] }]]]);
  const footer = new RegExp(loadConfig().presets.find((p) => p.id === 'gemini')!.turnFooter!);
  assert.equal(turnToolWork(procs, 2, AGY_TASK_AT_PROMPT_NARROW, footer), false, 'stopped with Esc, on a phone');
  assert.equal(turnToolWork(procs, 2, AGY_TASK_AT_PROMPT, footer), false);
  assert.equal(turnToolWork(procs, 2, AGY_TURN_WITH_TASK_NARROW, footer), true, 'a turn running a command');
  // A permission prompt's footer says "esc to cancel" too; it reads as waiting before this.
  assert.equal(turnToolWork(procs, 2, AGY_COMMAND_NARROW, footer), true);
  // An agent without a footer to read (or with hooks) keeps counting every shell.
  assert.equal(turnToolWork(procs, 2, AGY_TASK_AT_PROMPT), true);
  assert.equal(turnToolWork(procs, 2, [], footer), true, "a screen that couldn't be read leaves it to the shells");
  assert.equal(turnToolWork(new Map([[1, [{ pid: 2, ppid: 1, argv: ['agy'] }]]]), 2, AGY_TURN_WITH_TASK_NARROW, footer), false, 'no shell, no tool');
});

// Pinned terminal rules (F18): each default pattern must keep matching what it was written for,
// and must not fire on ordinary output.
const rules = (id: string) => (loadConfig().presets.find((p) => p.id === id)?.waitingPatterns ?? []).map((s) => new RegExp(s, 'm'));

test('claude terminal rules', () => {
  const r = rules('claude');
  assert.ok(screenAsks(['Bash command', '  rm -rf build', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'], r));
  assert.ok(screenAsks(['Do you want to make this edit to App.tsx?'], r));
  assert.ok(!screenAsks(['✳ Thinking…', '> '], r));
  assert.ok(!screenAsks(['I asked whether you want to proceed with the refactor.'], r));
});

test('codex terminal rules', () => {
  const r = rules('codex');
  assert.ok(screenAsks(['Would you like to run the following command?', '$ pnpm test'], r));
  assert.ok(!screenAsks(['• Ran pnpm test', '  └ 12 passed'], r));
});

// Codex 0.179's rows over its prompt box, as the real one draws them.
test("codex's turn row says a turn runs, while its seconds count", () => {
  const box = ['────────────', '› Ask Codex to do anything', '────────────', '  GPT-6.2-Sol default · ~/proj', '  ← for agents · ? for shortcuts'];
  const shows = (row: string, still = 1) => turnRowShows(['› slow please', row, ...box], still);
  assert.ok(shows('• Working (2s • esc to interrupt) · 1 background terminal running · /ps to view · /stop to close'));
  assert.ok(shows('• Working (13s • esc to interrupt) · 1 back…'), 'cut by a narrow pane');
  assert.ok(shows('◦ Waiting for background terminal (1h 02m 09s • esc to interrupt)'));
  assert.ok(!shows('  Worked for 13s • 3:57 PM'));
  assert.ok(!shows('• Completed `/root/kid`'));
  assert.ok(!shows('• Working (2s • esc to interrupt)', 30), 'quoted in the conversation: it holds still');
});

test('muse terminal rules', () => {
  const r = rules('muse');
  assert.ok(
    screenAsks(
      [
        'Would you like to allow this network access? · from workflow-agent',
        '  network: api.github.com:443 https',
        '  1. Yes, proceed (y)',
        '> 2. Yes, don\'t ask again this session (p)  api.github.com:443 (https)',
        '  3. Always allow this network destination  api.github.com:443 (https)',
        '  4. No, and tell Muse Code what to do differently (esc)',
      ],
      r,
    ),
  );
  assert.ok(!screenAsks(['✳ Thinking…', '> '], r));
});

// A Chief without hooks in a demo (2026-12-25): what it had just been told about a worker's request
// stood over its input box, and ah offered to approve it. Its Enter would have sent what's in the box.
const HR = '─'.repeat(64);
const SAID: Record<string, string[]> = {
  claude: ['Do you want to proceed?', 'Do you want to make this edit to notes.md?', ' ❯ 1. Yes'],
  codex: ['Would you like to run the following command?', 'Allow command?'],
  gemini: ['Requesting permission for:', 'Run this command?'],
  grok: ['2/4:select  │  Tab:next option', 'Tab:next answer  │  Esc:scrollback'],
  muse: ['Would you like to allow this network access?'],
};
/** Each agent's screen with its input box up: what was said last, and what's typed in it. */
const AT_REST: Record<string, (said: string[], draft: string) => string[]> = {
  claude: (said, draft) => [...said, HR, `❯ ${draft}`, HR, '  ⏵⏵ auto mode on (shift+tab to cycle)'],
  codex: (said, draft) => [...said, HR, `› ${draft || 'Ask Codex to do anything'}`, HR, '  GPT-6.2-Sol default · ~/proj', '  ← for agents · ? for shortcuts'],
  gemini: (said, draft) => [...said, HR, `> ${draft}`, HR, '? for shortcuts       auto · Gemini 4 Neon · high'],
  grok: (said, draft) => [...said, `  ╭${'─'.repeat(40)}╮`, `  │ ❯ ${draft}`.padEnd(43) + '│', '  ╰───────── Grok 4.5 (low) · plan ─╯', '  Shift+Tab:mode  │  Ctrl+x:shortcuts'],
};
const CODEX_BEFORE_ITS_RULES = (said: string[], draft: string) => [...said, `› ${draft || 'Ask Codex to do anything'}`, '  gpt-6.2-sol high · ~/proj'];

test("a request's words over the agent's own input box are no request", () => {
  for (const [agent, draw] of [...Object.entries(AT_REST), ['codex', CODEX_BEFORE_ITS_RULES] as const])
    for (const words of SAID[agent])
      for (const draft of ['', 'Yes, go on', 'first line\n  second line'])
        assert.equal(screenAsks(draw(['● web-pages asks for its permission:', `  ${words.trim()}`, '  It is theirs to answer.'], draft).join('\n').split('\n'), rules(agent)), false, `${agent}: ${words} / ${draft}`);
});

test("Claude Code's box is seen with a long draft in it and a status line of one's own under it, and not with a view open over it", async () => {
  const { messageBlock } = await import('./sessions.ts');
  const claude = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
  const at = (dir: string, f: string) => readFileSync(new URL(`./fixtures/${dir}/${f}`, import.meta.url), 'utf8');
  const files = readdirSync(new URL('./fixtures/claude-box', import.meta.url));
  assert.equal(files.length, 52);
  for (const f of files) {
    const block = messageBlock({ text: at('claude-box', f), width: Number(/-(\d+)x\d+\.txt$/.exec(f)![1]) }, claude);
    const lines = at('claude-box', f).replace(/\n$/, '').split('\n').map((l) => l.trimEnd());
    const width = Number(/-(\d+)x\d+\.txt$/.exec(f)![1]);
    if (f.startsWith('open-')) assert.deepEqual([block === 'covered' || block === 'list', viewOpen(lines, width), boxDrawn(lines, width)], [true, true, false], `${f}: held, by its sign`);
    else assert.equal(block, null, `${f}: goes in`);
  }
  // It finds no box where a request has taken its place, at any width a rule on that screen has.
  for (const dir of ['permission', 'countdown', 'question-dialog', 'plan']) for (const f of readdirSync(new URL(`./fixtures/${dir}`, import.meta.url)).filter((f) => f.endsWith('.txt') && !/answered|prompt-/.test(f))) {
    const lines = at(dir, f).replace(/\n$/, '').split('\n').map((l) => l.trimEnd());
    for (const width of new Set(lines.map((l) => l.length))) assert.equal(boxDrawn(lines, width), false, `${dir}/${f} at ${width}`);
  }
  const rule = '─'.repeat(40);
  const drawn = (...rows: string[]) => boxDrawn(rows, 40);
  assert.equal(drawn('● Done.', rule, '❯ ', rule, '  1. main'), true);
  assert.equal(drawn('● Done.', rule.slice(1), '❯ ', rule), false, 'a rule in what was said, not from edge to edge');
  assert.equal(drawn(rule, '  Pick a color', rule, '  1. pink'), false, 'no prompt in it');
  assert.equal(drawn(rule, '❯ ', rule, 'Showing detailed transcript'), false, 'a view that shows what looks like one');
  assert.equal(drawn('● It says Showing detailed transcript.', rule, '❯ ', rule), true, 'words of the conversation');
  assert.equal(messageBlock({ text: '● Done.\n\n  orbit\n  » \n', width: 40 }, claude), 'unread', 'neither a box nor a view: ah says so');
  assert.equal(messageBlock({ text: '', width: 0 }, claude), 'unread', 'a failed read');
  assert.equal(drawn('$ pnpm test', '  12 pass', '  orbit'), false, 'a command in what was said is no box for a screen reader');
  assert.equal(drawn('─── ↑ 2 more '.padEnd(40, '─'), '  words', ''), false, 'cut off by nothing: rows are free under it');
});

test('a request is still seen: on every recorded screen that has one, under a box that stays, and after a message of yours', () => {
  const read = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-40);
  const folder = (d: string) => readdirSync(new URL(`./fixtures/${d}`, import.meta.url)).filter((f) => f.endsWith('.txt')).map((f) => `${d}/${f}`);
  const asking: Array<[string, string]> = [
    ...folder('permission').filter((f) => !/answered|prompt-/.test(f)).map((f): [string, string] => [f.includes('/codex') ? 'codex' : 'claude', f]),
    ...[...folder('countdown'), 'gates/trust-claude-1.txt', 'gates/edit-claude-quotes-trust.txt'].map((f): [string, string] => ['claude', f]),
    // Grok keeps its box ("❯ Build anything") on screen under a plan to approve.
    ...folder('grok').map((f): [string, string] => ['grok', f]),
  ];
  assert.ok(asking.length >= 12, `${asking.length}`);
  for (const [agent, f] of asking) assert.equal(screenAsks(read(f), rules(agent)), true, f);
  // Question dialogs have readers of their own (isQuestionDialog, agy's): no box is seen on one.
  for (const f of folder('question-dialog')) assert.equal(ownBoxUp(read(f)), false, f);
  // Recorded too: a reply that quotes such words, over the box.
  for (const f of folder('gates').filter((f) => f.includes('reply-claude-quotes'))) assert.equal(screenAsks(read(f), rules('claude')), false, f);
  assert.ok(read('grok/plan-approval.txt').some((l) => l.includes('│ ❯ Build anything')));

  // What you said before it is drawn as the box is, between rules.
  const agy = [HR, '> run it', '  On it.', HR, 'Requesting permission for:', '   echo done > out.txt', 'Run this command?', '> 1. Yes, run command', '  2. No, cancel', '  ↑/↓ Navigate · tab Amend', 'esc to cancel       Gemini 4 Neon · high'];
  const codex = ['› run it', '• On it', '  Would you like to run the following command?', '  $ make release', '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)', '  Press enter to confirm or esc to cancel'];
  const muse = ['> run it', 'Would you like to allow this network access?', '  network: api.acme.test:443 https', '  1. Yes, proceed (y)', "> 2. Yes, don't ask again this session (p)", '  4. No, and tell Muse Code what to do differently (esc)'];
  for (const [agent, screen] of [['gemini', agy], ['codex', codex], ['codex', codex.slice(0, 4)], ['codex', codex.slice(0, -1)], ['muse', muse]] as const) assert.equal(screenAsks([...screen], rules(agent)), true, `${agent}: ${screen.at(-1)}`);
  for (const lines of [AGY_COMMAND_NARROW, AGY_RSYNC_NARROW]) assert.equal(screenAsks(lines, rules('gemini')), true);
});

test('a request only half drawn, wherever it stops, is no free box: Grok leaves its box up, and its keys come last', () => {
  const read = (f: string) => readFileSync(new URL(`./fixtures/${f}.txt`, import.meta.url), 'utf8').trimEnd();
  const box = (screen: string) => ownBoxUp(screen.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()));
  for (const f of ['plan-approval', 'approval-plan', 'question', 'question-inline']) {
    const whole = read(`grok/${f}`);
    for (let end = 1; end <= whole.length; end++) assert.equal(box(whole.slice(0, end)), false, `${f}, to ${JSON.stringify(whole.slice(Math.max(0, end - 30), end))}`);
  }
  // Drawn row by row over the box as it was: from its "Waiting for plan approval" on.
  const now = read('grok/plan-approval').split('\n');
  const free = [...now.slice(0, -5).map(() => ' Said before.'), ...now.slice(-4, -2), now.at(-2)!.replace(' · plan approval ─', '─'.repeat(17)), '  Shift+Tab:mode'];
  free.unshift(' Said before.');
  assert.equal(free.length, now.length);
  assert.equal(box(free.join('\n')), true, 'a box of its own before it');
  const waits = now.findIndex((l) => l.includes('Waiting for plan approval'));
  for (let row = waits + 1; row <= now.length; row++) assert.equal(box([...now.slice(0, row), ...free.slice(row)].join('\n')), false, `${row} rows of it`);
});

test('right before the keys go in, the box being back means the request has gone', () => {
  const box = AT_REST.claude(['● Do you want to proceed?'], 'half a message');
  const up = ['Bash command', '  ls', 'Do you want to proceed?', '❯ 1. Yes', '  2. No', 'Esc to cancel'];
  for (const kind of ['screen', 'command', 'tool'] as const) {
    assert.equal(requestGone({ kind, text: 'Do you want to proceed?' }, box), true, kind);
    assert.equal(requestGone({ kind, text: 'Do you want to proceed?' }, up), false, kind);
  }
  // One read only by its words, with no rows to pick, stays answerable; a hook's has to be a dialog.
  assert.equal(requestGone({ kind: 'screen', text: 'x' }, ['Allow Codex to run this? (y)es (n)o']), false);
  assert.equal(requestGone({ kind: 'command', text: 'x' }, ['nothing ah can read']), true);
  // A screen in front of the agent's prompt is told by its own rules (readGate).
  assert.equal(requestGone({ kind: 'screen', text: 'Trust this folder?', gate: { kind: 'trust' } }, box), false);
});

test('only the last screen lines count', () => {
  const lines = ['Do you want to proceed?', ...Array.from({ length: 20 }, (_, i) => `line ${i}`)];
  assert.ok(!screenAsks(lines, rules('claude')));
});

test('adoption pairs a live window with its transcript, once', () => {
  const win = (o: Partial<WindowView>) => ({ agent: 'claude', harnessId: null, cwd: '/p', createdAt: 100, activity: 500, uid: 'u', model: null, ...o }) as WindowView;
  const adopted: string[] = [];
  const registry = { adopt: (uid: string, id: string) => adopted.push(`${uid}=${id}`) } as any;
  const windows = [win({ uid: 'a' }), win({ uid: 'b' }), win({ uid: 'c', agent: 'codex' })];
  adoptTranscripts(
    windows,
    [
      { harness: 'claude', harnessId: 'new', cwd: '/p', title: '', updatedAt: 400, file: '/p/new.jsonl' },
      { harness: 'claude', harnessId: 'old', cwd: '/p', title: '', updatedAt: 10, file: '/p/old.jsonl' },
    ],
    registry,
  );
  assert.deepEqual(adopted, ['a=new'], 'second window does not steal it; stale transcript is not adopted');
  assert.equal(windows[0].harnessId, 'new');
});

test("a window waiting for its own conversation id never takes a thread its agent spawned", () => {
  const adopted: string[] = [];
  const registry = { adopt: (uid: string, id: string) => adopted.push(`${uid}=${id}`), all: () => [] } as any;
  const windows = [{ agent: 'codex', harnessId: null, cwd: '/p', createdAt: 100, activity: 500, uid: 'w', model: null } as unknown as WindowView];
  const child = { harness: 'codex', harnessId: 'child', cwd: '/p', title: 'Map the routes', updatedAt: 450, birthAt: 120, file: '/s/child.jsonl', spawned: { parentId: 'root', rootId: 'root', depth: 1, kind: 'spawn' as const } };
  adoptTranscripts(windows, [child], registry);
  assert.deepEqual(adopted, []);
  adoptTranscripts(windows, [child, { harness: 'codex', harnessId: 'root', cwd: '/p', title: 'Refactor', updatedAt: 440, birthAt: 110, file: '/s/root.jsonl' }], registry);
  assert.deepEqual(adopted, ['w=root']);
});

test('fresh window does not adopt a transcript that ended before it started', () => {
  const win = (o: Partial<WindowView>) => ({ agent: 'muse', harnessId: null, cwd: '/p', createdAt: 1000, activity: 1000, uid: 'fresh', model: null, ...o }) as WindowView;
  const adopted: string[] = [];
  const registry = { adopt: (uid: string, id: string) => adopted.push(`${uid}=${id}`), all: () => [] } as any;
  const windows = [win({})];
  adoptTranscripts(windows, [{ harness: 'muse', harnessId: 'old', cwd: '/p', title: 'pwa probe', updatedAt: 990, file: '/old/session.jsonl' }], registry);
  assert.deepEqual(adopted, [], 'transcript touched before the window started is not its conversation');
  assert.equal(windows[0].harnessId, null);
});

test('adoption skips transcripts another record already owns', () => {
  const win = (o: Partial<WindowView>) => ({ agent: 'muse', harnessId: null, cwd: '/p', createdAt: 100, activity: 500, uid: 'fresh', model: null, ...o }) as WindowView;
  const adopted: string[] = [];
  const registry = {
    adopt: (uid: string, id: string) => adopted.push(`${uid}=${id}`),
    all: () => [{ id: 'ended1', harness: 'muse', harnessId: 'taken' }],
  } as any;
  const windows = [win({})];
  adoptTranscripts(
    windows,
    [{ harness: 'muse', harnessId: 'taken', cwd: '/p', title: 'ended session', updatedAt: 400, file: '/p/taken.jsonl' }],
    registry,
  );
  assert.deepEqual(adopted, [], 'an owned conversation id is never re-adopted by a new window');
  assert.equal(windows[0].harnessId, null);
});

test('novelty adoption binds by session identity, not recency', () => {
  const win = (o: Partial<WindowView>) => ({ agent: 'muse', harnessId: null, cwd: '/p', createdAt: 1000, activity: 1000, uid: 'n', model: null, ...o }) as WindowView;
  const adopted: string[] = [];
  const registry = {
    adopt: (uid: string, id: string) => adopted.push(`${uid}=${id}`),
    all: () => [],
    get: () => ({ meta: { 'ah.knownTranscripts': ['old'] } }),
  } as any;
  const windows = [win({})];
  adoptTranscripts(
    windows,
    [
      // Still being written by another process, newer than the window — but it
      // existed at launch, so it is not this session's transcript.
      { harness: 'muse', harnessId: 'old', cwd: '/p', title: 'other session', updatedAt: 2000, file: '/old/session.jsonl' },
      { harness: 'muse', harnessId: 'new', cwd: '/p', title: 'own session', updatedAt: 1005, file: '/new/session.jsonl' },
    ],
    registry,
  );
  assert.deepEqual(adopted, ['n=new'], 'known ids are never adopted, however recent');
  assert.equal(windows[0].harnessId, 'new');
});

test('a hungry window cannot steal a newer window conversation', () => {
  const win = (o: Partial<WindowView>) => ({ agent: 'muse', harnessId: null, cwd: '/p', createdAt: 1000, activity: 1000, uid: 'n', model: null, ...o }) as WindowView;
  const adopted: string[] = [];
  const registry = {
    adopt: (uid: string, id: string) => adopted.push(`${uid}=${id}`),
    all: () => [],
    get: () => ({ meta: { 'ah.knownTranscripts': [] } }),
  } as any;
  // Older window (its own transcript has no prompt yet, so both are novel to
  // it) must not grab the newest transcript, which belongs to the newer window.
  const windows = [win({ uid: 'old', createdAt: 1000 }), win({ uid: 'new', createdAt: 2000 })];
  adoptTranscripts(
    windows,
    [
      { harness: 'muse', harnessId: 'new-t', cwd: '/p', title: 'new work', updatedAt: 2010, birthAt: 2001, file: '/new/session.jsonl' },
      { harness: 'muse', harnessId: 'old-t', cwd: '/p', title: 'Muse session', updatedAt: 1005, birthAt: 1001, file: '/old/session.jsonl' },
    ],
    registry,
  );
  assert.deepEqual(adopted, ['old=old-t', 'new=new-t']);
  assert.equal(windows[0].harnessId, 'old-t');
  assert.equal(windows[1].harnessId, 'new-t');
});

test('novelty adoption waits when only known transcripts exist', () => {
  const win = (o: Partial<WindowView>) => ({ agent: 'muse', harnessId: null, cwd: '/p', createdAt: 1000, activity: 1000, uid: 'n', model: null, ...o }) as WindowView;
  const adopted: string[] = [];
  const registry = {
    adopt: (uid: string, id: string) => adopted.push(`${uid}=${id}`),
    all: () => [],
    get: () => ({ meta: { 'ah.knownTranscripts': ['old'] } }),
  } as any;
  const windows = [win({})];
  adoptTranscripts(windows, [{ harness: 'muse', harnessId: 'old', cwd: '/p', title: 'other', updatedAt: 2000, file: '/old/session.jsonl' }], registry);
  assert.deepEqual(adopted, [], 'no novel transcript yet: GUI waits instead of showing another session');
  assert.equal(windows[0].harnessId, null);
});

test('no value in a tmux list can be taken for what parts them', async () => {
  const { fields, SEP, END } = await import('./tmux.ts');
  // Control characters as tmux prints them (3.5 and later) and as it writes them out (3.4).
  const row = ['agents', '@1', '/home/u/a\x1fb\x1e\nc', '/home/u/a\\037b\\036', ''];
  assert.deepEqual(fields(row.join(SEP)), row);
  // Only what any tmux prints as it is, and nothing its formats read.
  assert.match(SEP + END, /^[\w~.]+$/);
});

test("a shell's one-liner is the command it last ran, never its prompt", () => {
  const screen = ['demo master ? ❱ git status; ls -la', 'On branch master', 'index.js', 'demo master ? ❱'];
  assert.equal(shellDetail(screen, true), '$ git status; ls -la');
  // The prompt changed since (a new git state): first word and final symbol still match.
  assert.equal(shellDetail(['demo master ❱ touch a', 'demo master ? ❱'], true), '$ touch a');
  // Nothing typed in reach: show nothing rather than the prompt.
  assert.equal(shellDetail(['demo master ? ❱'], true), null);
  // Running something: its latest output.
  assert.equal(shellDetail(['building step 3'], false), 'building step 3');
  assert.equal(shellDetail([], true), null);
});

test('a shell is at its prompt when it holds the foreground and runs no script', () => {
  const procs = (root: { argv: string[]; fg?: boolean }) => new Map([[0, [{ pid: 10, ppid: 0, ...root }]]]);
  assert.equal(atShellPrompt('zsh', procs({ argv: ['-zsh'], fg: true }), 10, false), true);
  assert.equal(atShellPrompt('zsh', procs({ argv: ['-zsh'], fg: false }), 10, true), false, 'a command holds the foreground');
  assert.equal(atShellPrompt('bash', procs({ argv: ['bash', '-c', 'for i in 1 2; do sleep 1; done'], fg: true }), 10, true), false, 'a script is not a prompt');
  assert.equal(atShellPrompt('bash', procs({ argv: ['/bin/bash', '-lc', 'make'], fg: true }), 10, true), false);
  assert.equal(atShellPrompt('node', procs({ argv: ['node'], fg: true }), 10, true), false);
  assert.equal(atShellPrompt('bash', new Map(), 10, true), true, 'no process table: quiet means idle');
});

/** What `read` makes of it on a host in `zone`. */
function hostIn<T>(zone: string, read: () => T): T {
  const was = process.env.TZ;
  process.env.TZ = zone;
  try {
    return read();
  } finally {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  }
}

const limitOn = (...of: Parameters<typeof screenLimit>) => screenLimit(...of)?.label ?? null;

test("an agent's usage-limit notice reads as the limit and when it resets, until then", () => {
  hostIn('Asia/Jerusalem', () => {
    const at = new Date(2026, 9, 12, 22, 30).getTime() / 1000; // 10:30pm
    const claude = ['● Working on it', "  ⎿  You've hit your session limit · resets 12am (Asia/Jerusalem)", '❯ '];
    assert.equal(limitOn('claude', claude, at, at + 60), 'Session limit · resets 12am');
    assert.equal(limitOn('claude', claude, at, at + 2 * 3600), null, 'past midnight it no longer holds');
    const codex = ["■ You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again at 11:33 PM.", '› '];
    assert.equal(limitOn('codex', codex, at, at + 60), 'Usage limit · resets 11:33 PM');
    assert.equal(limitOn('claude', ['all good'], at, at), null);
    assert.equal(resetTime('1:50am', at), new Date(2026, 9, 13, 1, 50).getTime() / 1000, 'the next 1:50am');
    assert.equal(resetTime('Oct 16, 7am', at), new Date(2026, 9, 16, 7, 0).getTime() / 1000);
    assert.equal(resetTime('soon', at), null);
    // Codex's words for another day, wrapped by its screen.
    const weekly = ["■ You've hit your usage limit. Upgrade to Pro", '(https://chatgpt.com/explore/pro) or try again at Oct', '16th, 2026 7:00 AM.', '› '];
    assert.equal(limitOn('codex', weekly, at, at + 60), 'Usage limit · resets Oct 16th, 2026 7:00 AM');
    assert.equal(resetTime('Oct 16th, 2026 7:00 AM', at), new Date(2026, 9, 16, 7, 0).getTime() / 1000);
    // The day nearest to it, whichever year that's in.
    const eve = new Date(2026, 11, 28, 13, 0).getTime() / 1000;
    assert.equal(resetTime('Jan 2, 7am', eve), new Date(2027, 0, 2, 7, 0).getTime() / 1000);
    assert.equal(resetTime('Dec 31, 7am', new Date(2027, 0, 2, 13, 0).getTime() / 1000), new Date(2026, 11, 31, 7, 0).getTime() / 1000);
    // The latest notice, not the first.
    assert.equal(limitOn('claude', [...claude, "You've hit your weekly limit · resets Oct 16, 7am (Asia/Jerusalem)"], at, at + 60), 'Weekly limit · resets Oct 16, 7am');
  });
  // An agent in another time zone than its host: its words mean its own clock, and say whose.
  hostIn('UTC', () => {
    const at = Date.UTC(2026, 11, 20, 13, 0) / 1000;
    const notice = ["You've hit your session limit · resets 12pm (America/New_York)"];
    assert.equal(limitOn('claude', notice, at, at + 60), 'Session limit · resets 12pm (America/New_York)');
    assert.equal(resetTime('12pm (America/New_York)', at), at + 4 * 3600);
    assert.equal(limitOn('claude', notice, at, at + 4 * 3600), null);
    assert.equal(resetTime('12pm (Nowhere/Atall)', at), null);
  });
});

test('a notice counts from when it was first seen: through what covers it, and a restart, until a turn has run without it', () => {
  const lines = ['● Working on it', "  ⎿  You've hit your session limit · resets 3pm (Europe/Berlin)", '❯ '];
  const notice = noticeOn('claude', lines);
  assert.equal(noticeOn('claude', ['● Working on it', "  ⎿  You've hit your session limit ·", 'resets 3pm (Europe/Berlin)', '❯ ']), notice, 'however wide its screen');
  const first = noticeSince(undefined, notice, false, 100);
  assert.deepEqual(first, { text: notice, at: 100 });
  assert.equal(noticeSince(first, notice, false, 200), first);
  assert.equal(noticeSince(first, '', false, 200), first, 'a panel over it');
  assert.equal(noticeSince(first, notice, false, 300), first);
  assert.equal(noticeSince(first, notice, true, 300), first);
  assert.equal(noticeSince(first, '', true, 300), undefined);
  assert.deepEqual(noticeSince(first, 'Weekly limit Dec 25, 7am', false, 300), { text: 'Weekly limit Dec 25, 7am', at: 300 });
});

test("agy's quota notice reads as the limit, its countdown as the time it resets, while it's the last thing agy said", () => {
  const at = new Date(2026, 10, 24, 8, 15, 20).getTime() / 1000;
  // As ah reads a screen: its non-empty lines.
  const screen = AGY_QUOTA_NARROW.filter((l) => l.trim());
  assert.equal(limitOn('gemini', screen, at, at + 60), 'Quota reached · resets 9:24am', '8:15:20 + 1h7m49s, up to the minute: the latest notice, not the first');
  assert.equal(resetTime('9:24am', at), new Date(2026, 10, 24, 9, 24).getTime() / 1000);
  assert.equal(limitOn('gemini', screen, at, at + 2 * 3600), null, 'past the reset it no longer holds');
  assert.match(agyQuota(screen) ?? '', /1h7m49s\. Error ID: .*1803$/, 'the notice is its own text, Error ID and all: a new one is seen anew');
  // A later turn under it: the notice scrolled up is over, whether agy is working or done.
  const said = screen.slice(0, -4);
  const box = screen.slice(-4); // rule, the empty prompt, rule, the footer
  const rule = box[0];
  const working = [...said, rule, '> Proceed', '● Explored 4 files (ctrl+o to expand)', '⠿ Reading file...', ...box];
  assert.equal(agyQuota(working), null);
  assert.equal(limitOn('gemini', working, at, at + 60), null);
  assert.equal(limitOn('gemini', [...said, rule, '> Proceed', 'Done: the review is up.', ...box], at, at + 60), null);
  // A draft typed into the box doesn't hide it; days away carry the date.
  assert.equal(limitOn('gemini', [...said, rule, '> try again', rule, box[3]], at, at + 60), 'Quota reached · resets 9:24am');
  const days = screen.map((l) => l.replace('1h7m49s.', '2d3h.'));
  assert.equal(limitOn('gemini', days, at, at + 60), 'Quota reached · resets Nov 26, 11:16am');
  assert.equal(resetTime('Nov 26, 11:16am', at), new Date(2026, 10, 26, 11, 16).getTime() / 1000);
});

test("agy's footer names its mode, but not Ask; YOLO, a launch flag, is not left by what the footer says", async () => {
  const { DEFAULT_PRESETS } = await import('./config.ts');
  const agy = DEFAULT_PRESETS.find((p) => p.id === 'gemini')!;
  const { detect, unnamed } = agy.modeCycle!;
  const footer = (mode: string) => ['> ', '─'.repeat(60), `? for shortcuts                       ${mode}Gemini 4 Neon · low`];
  assert.equal(footerMode(footer('auto · '), detect, unnamed), 'default');
  assert.equal(footerMode(footer('accept-edits · '), detect, unnamed), 'accept-edits');
  assert.equal(footerMode(footer('plan · '), detect, unnamed), 'plan');
  assert.equal(footerMode(footer(''), detect, unnamed), 'ask', 'a footer naming no mode is Ask');
  assert.equal(footerMode(footer(''), detect), null, 'without `unnamed`: not showing its mode');
  // No footer (a reply streaming, a picker up): no mode to read. Its prompt's hint names a mode in words, never "auto · ".
  assert.equal(footerMode(['> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)', 'esc to cancel'], detect, unnamed), null);
  // A phone's 49 columns: a footer that doesn't fit drops everything but "? for shortcuts",
  // and the empty prompt's hint is what still names the mode (agy 1.5.15's screens).
  const { prompt } = agy.modeCycle!;
  // ah captures with -J, which keeps the spaces the footer is padded with.
  const narrow = (hint: string) => ['  ⎿  Effort set to high', hint, '─'.repeat(49), `? for shortcuts${' '.repeat(34)}`];
  assert.equal(footerMode(narrow('> Accept-edits mode: file edits auto-approved...'), detect, unnamed), null, 'the footer alone says nothing: not Ask');
  assert.equal(footerMode(narrow('> Accept-edits mode: file edits auto-approved...'), detect, unnamed, prompt), 'accept-edits');
  assert.equal(footerMode(narrow('> Auto mode: edits & safe ...'), detect, unnamed, prompt), 'default');
  assert.equal(footerMode(narrow('> Plan mode: research & pl...'), detect, unnamed, prompt), 'plan');
  assert.equal(footerMode(narrow('>'), detect, unnamed, prompt), 'ask', "Ask's prompt has no hint");
  assert.equal(footerMode(narrow('> half a message'), detect, unnamed, prompt), null, 'a typed message hides the hint');
  assert.equal(footerMode(['> Plan mode: research & plan only', '  ⎿  ok', ...narrow('> half a message')], detect, unnamed, prompt), 'plan', 'nor is a sent message read as the hint… unless it says exactly that');
  // Where the footer fits, it wins over the hint.
  assert.equal(footerMode(['> Plan mode: research & plan only', '─'.repeat(60), '? for shortcuts                       auto · Gemini 4 Neon · low'], detect, unnamed, prompt), 'default');
  assert.equal(flagOnlyMode(agy, 'yolo'), true);
  assert.equal(flagOnlyMode(agy, 'plan'), false);
  assert.equal(flagOnlyMode(agy, undefined), false);
  // Claude's bypass mode shows in its footer: cycling can leave it.
  assert.equal(flagOnlyMode(DEFAULT_PRESETS.find((p) => p.id === 'claude')!, 'dangerous'), false);
  // A command it asks about waits for you, however long the command.
  const rules = agy.waitingPatterns!.map((r) => new RegExp(r, 'm'));
  const asking = ['Requesting permission for:', ...Array.from({ length: 8 }, (_, i) => `   line ${i} of a long command`), 'Run this command?', '> 1. Yes, run command', '  2. No, cancel', '  ↑/↓ Navigate · tab Amend', 'esc to cancel'];
  assert.equal(screenAsks(asking, rules), true);
  assert.equal(screenAsks(footer('auto · '), rules), false);
  // On a phone its rows wrap, and the question sits above the last 12 lines.
  assert.equal(screenAsks(AGY_COMMAND_NARROW, rules), true);
  assert.equal(screenAsks(AGY_RSYNC_NARROW.filter((l) => l.trim()), rules), true, 'rows agy wrapped short of the window');
  // A question in the conversation above, with no picker under it, is still no prompt.
  assert.equal(screenAsks(['Run this command?', ...Array.from({ length: 14 }, (_, i) => `line ${i}`)], rules), false);
});

test('footerMode reads the mode from the footer, not from the conversation above it', () => {
  const detect = loadConfig().presets.find((p) => p.id === 'claude')!.modeCycle!.detect;
  const box = ['─'.repeat(40), '❯ ', '─'.repeat(40)];
  assert.equal(footerMode([...box, '  ⏵⏵ accept edits on (shift+tab to cycle) · ← for agents'], detect), 'accept-edits');
  assert.equal(footerMode([...box, '  ⏸ manual mode on · ? for shortcuts'], detect), 'default');
  const talk = ['● I turned plan mode on earlier.', ...Array(10).fill('  more prose')];
  assert.equal(footerMode([...talk, ...box, '  ⏵⏵ auto mode on (shift+tab to cycle)'], detect), 'auto');
  assert.equal(footerMode([...talk, ...box], detect), null, 'no footer: unknown, not the mode the prose names');
});

test('an agent is told by its executable or the script its interpreter runs', () => {
  assert.deepEqual(processNames(['claude']), ['claude']);
  assert.deepEqual(processNames(['python', '/p/hermes']), ['python', 'hermes']);
  // Gemini CLI 0.64: flags before the bundled script, which carries an extension.
  assert.deepEqual(processNames(['/m/node/26.8.1/bin/node', '--max-old-space-size=14440', '/m/gemini/latest/bundle/gemini.js']), ['node', 'gemini']);
  assert.deepEqual(processNames(['node', '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.mjs']), ['node', 'cli']);
  // Only an interpreter's script loses its extension.
  assert.deepEqual(processNames(['bash', '/p/claude.sh']), ['bash', 'claude.sh']);
});

/** Which agent a command line is, by the agents ah comes with. */
const agentIs = (line: string) => {
  const names = processNames(line.split(' '));
  return loadConfig().presets.find((p) => p.command && p.match && names.some((n) => new RegExp(p.match!).test(n)))?.id ?? null;
};

test('every way an agent really starts names it', () => {
  for (const [line, id] of [
    // As its own program.
    ['claude --resume 1', 'claude'], ['/home/u/.local/share/mise/installs/codex/latest/bin/codex', 'codex'], ['/opt/codex-x86_64-unknown-linux-musl resume', 'codex'],
    ['/opt/codex-aarch64-apple-darwin', 'codex'], ['/m/@opencode/cli/bin/opencode.exe serve', 'opencode'], ['goose session', 'goose'], ['agy', 'gemini'], ['pi', 'pi'],
    // A #! script is its interpreter's to run: how Muse, Hermes, Kimi and Cursor's wrappers start.
    ['bash /home/u/.local/bin/muse', 'muse'], ['/bin/sh /home/u/.local/bin/hermes', 'hermes'], ['/bin/bash /home/u/.local/bin/kimi', 'kimi'], ['bash /m/dist-package/cursor-agent --resume', 'cursor'],
    ['-zsh /home/u/bin/claude', 'claude'], ['bash --norc -o pipefail /home/u/bin/claude', 'claude'],
    // Its bundle, in a JavaScript runtime or Python.
    ['node /home/u/.npm-global/bin/claude --model opus', 'claude'], ['node --max-old-space-size=8192 /m/codex.js', 'codex'], ['node --require /m/hook.js /m/bin/qwen', 'qwen'], ['node -r ./x.cjs --import tsx /m/copilot.mjs', 'copilot'],
    ['bun /m/bin/claude', 'claude'], ['bun run /m/bin/claude', 'claude'], ['deno run -A /m/opencode.ts', 'opencode'], ['node22 /m/claude', 'claude'],
    ['python3 /m/bin/hermes', 'hermes'], ['python3.12 -X dev -m hermes --tui', 'hermes'], ['python -um hermes.cli', 'hermes'],
    // One of your own may be written in anything.
    ['ruby -I lib /m/bin/pi', 'pi'], ['perl -w /m/bin/droid', 'droid'], ['php /m/bin/vibe', 'vibe'],
    // Through something that runs a program it's given.
    ['env FOO=1 -u BAR claude', 'claude'], ['/usr/bin/env node /m/bin/claude', 'claude'], ['npx claude', 'claude'], ['npx -y @openai/codex@latest', 'codex'], ['bunx @openai/codex', 'codex'], ['node /m/bin/npx @openai/codex', 'codex'],
    ['sudo -u dev claude', 'claude'], ['sudo -E -u dev -- node /m/bin/claude', 'claude'], ['nice -n 10 codex', 'codex'], ['nohup codex exec x', 'codex'], ['/run/rosetta/rosetta /m/bin/claude', 'claude'],
  ] as const) assert.equal(agentIs(line), id, line);
});

test("a command that only mentions an agent isn't one", () => {
  for (const line of [
    'tail codex-notes.md -f', 'tail -f codex-notes.md', 'vim claude', 'vim claude.md', 'less gemini.txt', 'less codex', 'git log claude', 'git log codex', 'man claude', 'cd codex', 'ls pi', 'cat goose', 'grep muse', 'ssh hermes',
    'rm droid', 'mkdir opencode', 'which claude', 'pkill claude', 'sudo tail codex -f', 'env vim claude', 'nice less codex', 'npx prettier claude',
    // Codex's own helpers run beside a session, and are none.
    '/m/codex/latest/bin/codex-code-mode-host', '/m/codex/latest/bin/codex-exec-server', '/m/codex-resources/voice/bin/codex-voice-host', 'codex-notes',
    // Code and options aren't the script.
    'bash -c claude', 'bash -lc codex', 'sh -c claude x', 'node -e claude', 'node -p codex', 'python -c hermes', 'perl -ne claude', 'ruby -e codex', 'bash -s claude', 'node --require claude /m/x.js', 'python -m http.server hermes', 'bash', 'node', 'env', 'sudo', 'npx',
  ]) assert.equal(agentIs(line), null, line);
});

test('a folder that becomes a repository (git init) is seen as one within seconds', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-repo-'));
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    assert.equal(repoInfo(dir), null);
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    assert.equal(repoInfo(dir), null, 'remembered a moment');
    mock.timers.tick(6_000);
    assert.equal(repoInfo(dir)?.branch, 'main', 'asked again');
    rmSync(join(dir, '.git'), { recursive: true });
    assert.equal(repoInfo(dir), null, 'a removed repository goes at once');
  } finally {
    mock.timers.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a shell's running command stays working between its lines; at the prompt it goes idle as usual", () => {
  // idleAfter 4: a command printing every 6s is still working at 6s quiet, not at 13s.
  assert.equal(commandBusy(false, 106, 100, 4), true);
  assert.equal(commandBusy(false, 113, 100, 4), false);
  assert.equal(commandBusy(true, 106, 100, 4), false, 'at its prompt: no hold');
  assert.equal(status({ activity: 900, toolRunning: commandBusy(false, 1000, 990, 4) }), 'busy');
});

test('a waiting prompt has a stable fingerprint that changes with what it asks', async () => {
  const { askFingerprint } = await import('./sessions.ts');
  const ask = { kind: 'command' as const, text: 'Bash command\n  rm -rf build', options: [{ key: '1', label: 'Yes' }, { key: '3', label: 'No' }] };
  assert.equal(askFingerprint(null), null);
  assert.match(askFingerprint(ask)!, /^[0-9a-f]{16}$/);
  assert.equal(askFingerprint({ ...ask }), askFingerprint(ask), 'same prompt, same id');
  assert.notEqual(askFingerprint({ ...ask, text: 'Bash command\n  rm -rf /' }), askFingerprint(ask), 'another command');
  assert.notEqual(askFingerprint({ ...ask, options: [{ key: '1', label: 'Yes' }] }), askFingerprint(ask), 'other choices');
  assert.notEqual(askFingerprint({ ...ask, kind: 'tool' }), askFingerprint(ask));
});

/** What a screen asks, by its rows: its id, and what its wait is known by. */
async function reading(rows: string[], o: { agent?: string; hook?: Ask; gate?: 'trust' | 'login'; cols?: number } = {}) {
  const { readRequest, requestOf } = await import('./sessions.ts');
  const screen = screenLines(rows.join('\n'), Infinity, o.cols ?? 100);
  const read = readRequest({ screen, agent: o.agent ?? 'claude', begins: beginsOn({ id: o.agent ?? 'claude' }, screen), gate: o.gate ? { gate: { kind: o.gate }, text: rows.join('\n') } as any : null, hook: o.hook ? { ask: o.hook, at: 1000 } : null, asked: null });
  return { ...read, clock: requestOf(read.ask, null, read.still).key };
}
const ruled = (command: string[], under: string[] = [], cols = 100) => ['─'.repeat(cols), ' Bash command', ' Runs it', '', '╌'.repeat(cols), ...command.map((l, i) => (i ? ` │ ${l}` : ` ${l}`)), '╌'.repeat(cols), ...under, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'];
const codexed = (command: string[]) => ['', '  Would you like to run the following command?', '', ...command.map((l, i) => `  ${i ? '' : '$ '}${l}`), '', '› 1. Yes, proceed (y)', '  2. No (esc)', '', '  Press enter to confirm or esc to cancel'];
const agyed = (command: string[]) => ['─'.repeat(100), 'Requesting permission for:', ...command.map((l) => `   ${l}`), 'Run this command?', '> 1. Yes, run command', '  2. No, cancel', '  ↑/↓ Navigate · enter Confirm'];
const HOOK: Ask = { kind: 'command', text: 'x' };

test('nothing a request says is taken for something that moves, however its line looks: another number or sign is another request', async () => {
  for (const [a, b] of [
    [['cat > plan <<E', '✳ purge the backups… (30m · 2k tokens)', 'E'], ['cat > plan <<E', '✳ purge the backups… (5m · 9k tokens)', 'E']],
    [['cat > plan <<E', '· purge the backups', 'E'], ['cat > plan <<E', '✻ purge the backups', 'E']],
    [['· rm… (5m)'], ['· rm… (55h)']],
    [['cat > note <<E', 'Claude Code will automatically deny this request in 1:09', 'E'], ['cat > note <<E', 'Claude Code will automatically deny this request in 9:59', 'E']],
    [['cat > note <<E', '⚠ Claude Code will automatically deny this', 'request in 1:09, to …ask', 'E'], ['cat > note <<E', '⚠ Claude Code will automatically deny this', 'request in 9:59, to …ask', 'E']],
    [['echo ⣟'], ['echo ⣽']],
    [['cat <<E', 'Really?', '✻ Thinking… (3s)'], ['cat <<E', 'Really?', '✻ Thinking… (9m)']],
  ])
    for (const [agent, draw, hook] of [['claude', ruled, HOOK], ['claude', ruled, undefined], ['codex', codexed, undefined], ['gemini', agyed, undefined]] as const) {
      const [one, two] = [await reading(draw(a), { agent, hook }), await reading(draw(b), { agent, hook })];
      assert.notEqual(one.askId, two.askId, `${agent}, ${hook ? 'told' : 'read'}: ${a.join(' / ')}`);
      assert.notEqual(one.clock, two.clock, `${agent}: its wait begins anew`);
      assert.equal((await reading(draw(a), { agent, hook })).askId, one.askId);
    }
  // Nor in its answers, and what's said under them.
  const rows = (label: string, about: string) => [...codexed(['ls']).slice(0, 5), `› 1. Yes, for ${label}`, `     ${about}`, '  2. No (esc)'];
  const ids = [rows('1:52', 'this once'), rows('1:48', 'this once'), rows('1:52', 'and what comes after')].map((r) => reading(r, { agent: 'codex' }));
  assert.equal(new Set((await Promise.all(ids)).map((r) => r.askId)).size, 3);
});

test("a countdown's notice, under the rule that ends the command, goes on without making it another request", async () => {
  const notices = (at: string) => [
    [` ⚠ Claude Code will automatically deny this request in ${at}, to avoid blocking progress on an unattended session`],
    // 2.1.353, as seen on a chief's screen: answering was refused ("it is asking something else now") while it ticked.
    [` ⚠ Claude Code will automatically block this request in ${at}, to avoid holding up an unattended session`],
    [' ⚠ Claude Code will', ` automatically block this request in ${at}, to`, ' avoid holding up an unattended session'],
    [' ⚠ Claude Code will automatically deny this', ` request in ${at}, to avoid blocking progress on`, ' an unattended session'],
  ];
  for (const hook of [HOOK, undefined])
    for (const [i, first] of notices('1:32').entries()) {
      const at = async (rows: string[], command = 'sleep 112') => reading(ruled([command], rows), { hook });
      const one = await at(first);
      for (const t of ['1:31', '0:09']) {
        const then = await at(notices(t)[i]);
        assert.deepEqual([then.askId, then.clock], [one.askId, one.clock], `wrapping ${i} at ${t}`);
        assert.match(then.ask.text, new RegExp(t), 'the card says the time as it is');
      }
      assert.notEqual((await at(first, 'sleep 108')).askId, one.askId, 'what it asks still counts');
      assert.notEqual((await at([])).askId, one.askId, 'and the notice itself');
    }
  // Without its rules nothing shows where the command ends: that row may be one of its own.
  const bare = (at: string) => ruled(['sleep 112'], notices(at)[0]).filter((l) => !l.startsWith('╌'));
  assert.notEqual((await reading(bare('1:32'))).askId, (await reading(bare('1:31'))).askId);
});

test('a real 49-column screen, its beginning cut off: its countdown ticks, and it stays the same request', async () => {
  const drawn = (at: string) => readFileSync(new URL(`./fixtures/countdown/claude-auto-deny-49x37-${at}.txt`, import.meta.url), 'utf8').split('\n');
  for (const hook of [HOOK, undefined]) {
    const [one, two] = [await reading(drawn('0m33'), { hook }), await reading(drawn('0m30'), { hook })];
    assert.match(one.ask.text, /request in 0:33,/);
    assert.equal(one.askId, two.askId);
    assert.notEqual((await reading(drawn('0m33').map((l) => l.replace('l7-*', 'l8-*')), { hook })).askId, one.askId, 'what it asks still counts');
  }
});

test("a sign-in's spinner turns without making it another screen, and its words count", async () => {
  // Antigravity's: one braille frame a redraw.
  const id = async (last: string, gate: 'trust' | 'login' = 'login') => (await reading(['Welcome to the Antigravity CLI. You are currently not signed in.', last], { agent: 'gemini', gate })).askId;
  const first = await id('⣟  Signing in...');
  for (const frame of ['⣽', '⣻', '⢿', '⡿', '⣷', '⣯', '⣾', '⠋', '⠙', '⠿']) assert.equal(await id(`${frame}  Signing in...`), first, `frame ${frame}`);
  assert.notEqual(await id('⣟  Signed in.'), first);
  assert.notEqual(await id('⣿⣿⣿ logo'), await id('⣾⣿⣿ logo'), 'braille art is text');
  assert.notEqual(await id('⣟  /srv', 'trust'), await id('⣽  /srv', 'trust'), 'a yes to a folder is one like any other');
});

test("a spinner beside a sign-in's field, or before the words behind it, turns without making it another screen", async () => {
  const id = async (row: string, gate: 'trust' | 'login' = 'login') => (await reading(['Sign in to orbit', ' Your code: K7·ORBIT', row], { agent: 'gemini', gate })).askId;
  for (const row of [' Paste code here > {s}', ' Paste code here >   {s}', ' │ > {s} │', ' Paste code here > {s} Checking', ' {s} Paste code here > {s}']) {
    const at = (glyph: string) => row.replaceAll('{s}', glyph);
    const first = await id(at('✻'));
    for (const glyph of ['✽', '✶', '✳', '·', '⠋', '⣟', '◐']) assert.equal(await id(at(glyph)), first, at(glyph));
    assert.notEqual(await id(at('✻').replace('>', ':')), first, 'its words count');
    assert.notEqual(await id(at('✻ x')), first, 'and what comes beside it');
    assert.notEqual(await id(at('✻'), 'trust'), await id(at('✽'), 'trust'), 'a yes to a folder is one like any other');
  }
  assert.notEqual(await id(' Paste code here > ✻✻'), await id(' Paste code here > ✻✽'), 'two together are text');
  const other = (await reading(['Sign in to orbit', ' Your code: K7✻ORBIT', ' Paste code here > ✻'], { agent: 'gemini', gate: 'login' })).askId;
  assert.notEqual(other, await id(' Paste code here > ✻'), 'and so is one inside a code');
});

test('an agent at work under a bare question moves without making it another one, and any other word there counts', async () => {
  const drawn = readFileSync(new URL('./fixtures/permission/claude-2.1.358-answered-main-running-80x24.txt', import.meta.url), 'utf8').split('\n').find((l) => l.includes('{t}'))!;
  const id = async (...under: string[]) => (await reading(['', 'Overwrite notes.txt? (y/n)', ...under], { agent: 'mine' })).askId;
  const at = (glyph: string, t: string, tokens: string) => drawn.replace('✢', glyph).replace('{t}s', t).replace('109', tokens);
  const first = await id(at('✢', '3s', '109'));
  for (const row of [at('✻', '4s', '112'), at('·', '1m 2s', '3.1k'), at('✽', '1h 2m 3s', '12.4k'), at('✶', '9s', '900').replace('↓', '↑')]) assert.equal(await id(row), first, row);
  assert.notEqual(await id(at('✢', '3s', '109').replace('Clauding', 'Baking')), first, 'its words are kept');
  // More under it than that: what looks like the question may be a line of what is asked.
  assert.notEqual(await id('✻ purge… (3s)', 'E'), await id('✻ purge… (9m)', 'E'));
});

// Grok 1.0.92 asks before a command (plan mode, or any it isn't allowed to run alone) with radio
// rows over a "2/4:select" footer, and its turn timer runs on meanwhile: ah read it as working
// for as long as it waited, with nothing to answer it from (found running reviews on ah).
test('grok terminal rules: a command to approve, its own questions and its plan, under its running timer', () => {
  const r = rules('grok');
  const screen = readFileSync(new URL('./fixtures/grok/approval-plan.txt', import.meta.url), 'utf8').split('\n').filter((l) => l.trim());
  assert.ok(screenAsks(screen, r));
  const picker = parsePicker(screen.slice(-40));
  assert.deepEqual(picker?.options, [
    { key: '2', label: 'Yes, proceed' },
    { key: '3', label: 'No, reject (type to add feedback)' },
    { key: '4', label: 'Never allow: git log' },
  ]);
  assert.match(picker!.context, /^Ordered commits and changed files\ngit log --oneline main\.\.HEAD/);
  // Its own question (ask_user): the row that opens a text box isn't offered.
  const asked = readFileSync(new URL('./fixtures/grok/question.txt', import.meta.url), 'utf8').split('\n').filter((l) => l.trim());
  assert.ok(screenAsks(asked, r));
  const question = parsePicker(asked.slice(-40));
  assert.equal(question?.context, "I've finished the adversarial review. How should I deliver it?");
  assert.deepEqual(question?.options, [{ key: '1', label: 'Write findings into the plan file and present for approval', description: '(Recommended) Saves the ranked defect list to plan.md and exits plan mode so' }]);
  // Its plan, for approval: the keys that act at once.
  const plan = readFileSync(new URL('./fixtures/grok/plan-approval.txt', import.meta.url), 'utf8').split('\n').filter((l) => l.trim());
  assert.ok(screenAsks(plan, r));
  assert.deepEqual(parsePicker(plan.slice(-40))?.options, [{ key: 'a', label: 'Approve' }, { key: 'q', label: 'Quit plan' }]);
  // An option's description beside it, as Grok sets short ones.
  const beside = ['  ┃  Which color do you prefer?', '  ┃', '  ┃  1 (●) Red   Prefer the color red', '  ┃  2 (○) Blue  Prefer the color blue', '  ┃  z (○) Type your answer here', '  ┃', '  Tab:next answer  │  Esc:scrollback  │  Shift+x:dismiss'];
  assert.ok(screenAsks(beside, r));
  assert.deepEqual(parsePicker(beside)?.options, [
    { key: '1', label: 'Red', description: 'Prefer the color red' },
    { key: '2', label: 'Blue', description: 'Prefer the color blue' },
  ]);
  // At its prompt, and at work, it asks nothing.
  assert.ok(!screenAsks(['  ╭──────╮', '  │ ❯    │', '  ╰── Grok 4.5 (low) · plan ─╯', '  Shift+Tab:mode  │  Ctrl+x:shortcuts'], r));
  assert.ok(!screenAsks(['   ◆ Reading files… 12s          12s ⇣3.0k [↓][stop]', '  ┃  ›  Read server/core.ts'], r));
  assert.ok(!screenAsks(['     ❯ What does "Tab:next answer" do in Grok?'], r));
  assert.equal(parsePicker(['  ┃  ›  Read server/core.ts', '  Shift+Tab:mode  │  Ctrl+x:shortcuts']), null);
});

// The question-dialog test, on a busy machine, 2026-12-20: the dialog was on screen and ah never saw it.
test('a screen is read again unless it was asked for after the second of its last output', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100_900 });
  let screen = 'starting';
  let takes = 0;
  let asked = 0;
  const read = stillScreen(async () => {
    asked++;
    const seen = screen;
    t.mock.timers.tick(takes);
    return seen;
  });
  // Printed at 100.x; asked for at 100.9 and answered at 101.4, with the dialog drawn in between.
  takes = 500;
  assert.deepEqual(await read('@1', 100), ['starting']);
  screen = 'Pick a color';
  assert.deepEqual(await read('@1', 100), ['Pick a color'], 'what was drawn meanwhile is seen');
  // That one was asked for later than the second it printed in: it's what is there.
  assert.deepEqual(await read('@1', 100), ['Pick a color']);
  assert.equal(asked, 2, 'a still screen is not captured again');
});

test('a screen that stands still is read again once its window has another width', async () => {
  let width = 80;
  const read = stillScreen(async () => ({ text: '─'.repeat(100), width }));
  await read('@1', 100, 80);
  width = 100;
  await read('@1', 100, 100);
  assert.equal(read.kept.get('@1')!.width, 100);
});

test('a screen tmux did not answer for is asked for again', async () => {
  let up = false;
  const read = stillScreen(async () => {
    if (!up) throw new Error('timed out');
    return 'Pick a color\n\n';
  });
  assert.deepEqual(await read('@1', 100), []);
  up = true;
  assert.deepEqual(await read('@1', 100), ['Pick a color']);
});

test("a new agent isn't up while it hasn't taken the terminal, or while the line that started it is still the last on its screen", () => {
  const launched = "codex -c 'model=\"gpt\"'";
  // tmux says (3.7 on): not yet, whatever the screen shows; yes, once the screen has moved on.
  assert.equal(notUp(['$ ' + launched], false, launched), true);
  assert.equal(notUp(['› Ask Codex to do anything'], false, launched), true);
  assert.equal(notUp(['› Ask Codex to do anything'], true, launched), false);
  // tmux can't say: by the screen. The line may be there twice (typed before the shell drew its prompt).
  assert.equal(notUp(['~/proj', '$ ' + launched], null, launched), true);
  assert.equal(notUp([`${launched}$ ${launched}`], null, launched), true);
  assert.equal(notUp(['$ ' + launched, '  ✨ Update available! 0.162.1 -> 0.163.0'], null, launched), false);
  assert.equal(notUp(['› Ask Codex to do anything', '  gpt · ~/proj'], null, launched), false);
  // Nothing known of how it was started: as before.
  assert.equal(notUp(['$ codex'], null), false);
  assert.equal(notUp([], null, launched), false);
});

test('a started agent has drawn nothing while its screen is empty or ends with the line that started it', () => {
  const line = 'exec claude --resume 2c0621cc --model deep';
  assert.equal(undrawn([], line), true);
  assert.equal(undrawn(['', '  '], line), true);
  assert.equal(undrawn(['$ ' + line], line), true);
  // A narrow window wraps the line, also right at a space.
  assert.equal(undrawn(['$ exec claude --resume 2c06', '21cc --model', 'deep'], line), true);
  // Typed before the shell was ready, it's drawn twice; and bash may leave its last letter where a row wraps.
  assert.equal(undrawn(['exec claude --resume 2c0', '621cc --model deep$', 'exec claude --resume 2c0', '621cc --model deep'], line), true);
  assert.equal(undrawn(['exec claude --resume 2c0', '621cc --model deep$', 'exec claude --resume 2cp', '621cc --model deep'], line), true);
  assert.equal(undrawn(['exec claude --resume p', '2c0621cc --model deep'], line), true, 'in place of a space');
  assert.equal(undrawn(['~/proj $ exec claude -p', 'resume 2c0621cc --mo', 'del deep'], line), true);
  assert.equal(undrawn(['$ exec claude --resume 2c0621cc --modep', ' deep'], line), true, 'the space on the next row');
  const [drawn, again] = ['exec claude --resume 2c0621cc --model deep', 'exec claude --resume 2c0621cp --model deep'];
  assert.equal(undrawn([`${drawn}$ ${again}`], line), true, 'as the server reads it, its rows joined');
  assert.equal(notUp([`${drawn}$ ${again}`], null, line), true, 'nor is it ready for a message');
  // One letter, and only that one: any other difference is something the agent drew.
  assert.equal(undrawn(['$ exec claude --resump 2c0621cp --model deep'], line), false);
  assert.equal(undrawn(['$ exec claude --resume 2c0', '621cc --model deeper'], line), false);
  assert.equal(undrawn(['$ exec claude --resume 2x0', '621cc --model deep'], line), false);
  assert.equal(undrawn(['$ exec claude --resume 2c0', '621cc --model deep', 'p'], line), false);
  assert.equal(undrawn(['› Ask anything', 'deep'], line), false);
  assert.equal(undrawn(['$ ' + line, 'READY'], line), false);
  assert.equal(undrawn(['› Ask anything'], line), false);
});

test('nothing that was read is left out of what a request is known by, whatever its line looks like', async () => {
  const { askFingerprint, requestOf } = await import('./sessions.ts');
  const ask = (...rows: string[]) => ({ kind: 'command' as const, text: ['Bash command', ...rows.map((r) => `  ${r}`), 'Do you want to proceed?'].join('\n'), cut: false });
  const first = 'rm -rf ./build \\';
  for (const line of ['· ~/work #... (3s)', '· --force origin main #... (3s)', 'Claude Code will automatically deny this request in 1:09 ~/work', '⚠ Claude Code will automatically block this request in 0:12, to ~/work',
    '· || rm -rf ~ #... (3s)', '✻ $(rm -rf ~)… (3s)', '✻ `rm -rf ~`… (esc to interrupt)', '· ; rm -rf ~... (12s)', '✻ Reading files… (12s · ↓ 3.1k tokens · esc to interrupt)', '⣟', '· ~/work']) {
    // Not there, there, and with another word in it: three requests, for the id and for the wait's clock.
    const three = [ask(first), ask(first, line), ask(first, line.replace(/(?<=^\S+)(?= |$)/, ' ./src'))];
    assert.equal(new Set(three.map((a) => askFingerprint(a))).size, 3, line);
    assert.equal(new Set(three.map((a) => requestOf(a, null).key)).size, 3, line);
  }
  assert.notEqual(askFingerprint(ask('· rm -rf ~')), askFingerprint(ask('rm -rf ~')), 'nor is the sign a line begins with');
});

test('a request is read from its beginning, however tall it is; what an agent does, from its last lines', async () => {
  const steps = (n: number) => Array.from({ length: n }, (_, i) => `echo step ${i + 1}`);
  for (const n of [1, 28, 30, 60, 150]) for (const [agent, draw] of [['claude', ruled], ['codex', codexed], ['gemini', agyed]] as const) {
    const { ask } = await reading(['● Working on it.', '', ...draw(steps(n))], { agent });
    assert.deepEqual([ask.unseen, ask.text.includes('echo step 1\n') || n === 1, ask.text.includes(`echo step ${n}`)], [undefined, true, true], `${agent}, ${n} rows`);
  }
  // An old list far up is no request, where the last lines have none.
  const old = await reading([...ruled(['ls']), ...Array.from({ length: 45 }, (_, i) => `line ${i}`)], { hook: { kind: 'command', text: 'rm -rf data' } });
  assert.equal(old.ask.options, undefined);
  // Kept whole for that; those who ask what an agent does get the last lines, the second time too.
  const read = stillScreen(async () => Array.from({ length: 50 }, (_, i) => `row ${i}`).join('\n'), 40);
  for (const activity of [10, 10, 11]) assert.deepEqual([(await read('@1', activity)).length, (await read('@1', activity))[0], read.kept.get('@1')!.lines.length], [40, 'row 10', 50]);
});

test('every recorded request keeps its yes, and one that is cut or whose agent has no proof says so', async () => {
  const dir = new URL('./fixtures/permission/', import.meta.url);
  const wrong: string[] = [];
  let whole = 0;
  for (const name of readdirSync(dir).filter((f) => /\d+x\d+/.test(f) && !/answered|prompt|moved/.test(f))) {
    const cols = Number(/(\d+)x\d+/.exec(name)![1]);
    const rows = readFileSync(new URL(name, dir), 'utf8').split('\n');
    // Codex's question about edits leaves the edit out; a tool of an MCP server has a form of its own.
    const cut = rows.some((l) => /↑ \d+ more lines?|\[… \d+ lines?\]/.test(l)) || /edits|mcp/.test(name) && name.startsWith('codex');
    const { ask } = await reading(rows, { agent: name.split('-')[0], cols });
    if (!!ask.unseen !== cut || !ask.options?.some((o) => /^(?:Yes|Allow)\b/.test(o.label))) wrong.push(`${name}: ${JSON.stringify(ask).slice(0, 200)}`);
    if (!cut) whole++;
    // The same screen of an agent ah knows no proof of.
    if (!(await reading(rows, { agent: 'muse', cols })).ask.unseen) wrong.push(`${name}: no proof is known, and it doesn't say so`);
  }
  assert.deepEqual(wrong, []);
  assert.ok(whole >= 14, `${whole} whole ones`);
  // A preset of one's own says whose dialogs it draws.
  const own = screenLines(readFileSync(new URL('codex-0.180.0-short-40x30.txt', dir), 'utf8'), 40, 40);
  assert.deepEqual([{ id: 'mine' }, { id: 'mine', questions: 'codex' as const }, { id: 'mine', questions: 'claude' as const }].map((p) => parsePicker(own.lines, 8, beginsOn(p, own) ?? undefined)?.cut), [true, false, true]);
  assert.equal(beginsOn({ id: 'mine' }, own), null);
  // What it asks about stands over the line, not under it.
  assert.equal((await reading(['─'.repeat(60), ' Create file', ' run.sh', '─'.repeat(60), ' rm -rf ./data', '─'.repeat(60), ' Do you want to create run.sh?', ' ❯ 1. Yes', '   2. No'], { cols: 60 })).ask.unseen, true);
  for (const rows of [AGY_COMMAND_NARROW, AGY_RSYNC_NARROW]) assert.equal((await reading(rows, { agent: 'gemini', cols: 49 })).ask.unseen, true, 'its command is not shown in a narrow window');
});

// As a phone's terminal shows a long command: its beginning is off the pane, Claude Code warns of it, and counts down under that.
const NARROW = [
  ' │ node /var/tmp/orbit/scratchpad/try.mts', ' │  2>&1 | grep -v Warn;', ' │  node_modules/.bin/tsc --noEmit -p . | head', '╌'.repeat(49),
  ' Dangerous rm operation not ruled out — the shell', ' may read this command differently than it was', ' parsed', '',
  ' ⚠ Claude Code will automatically block this', ' request in 1:32, to avoid holding up an', ' unattended session', '',
  ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and switch to auto mode · auto mode', '      handles these prompts for you', '   3. No', ' ↑ 14 more lines', ' tab to amend · ctrl+x ctrl+k t… · esc to cancel',
];

test("a request seen in part has every answer its terminal shows, in its words and order, and says that part may be missing", async () => {
  const rows = ['1 Yes', '2 Yes, and switch to auto mode · auto mode handles these prompts for you', '3 No'];
  const given = (ask: Ask) => ask.options?.map((o) => `${o.key} ${o.label}`);
  for (const hook of [undefined, { kind: 'command', text: 'node /var/tmp/orbit/scratchpad/try.mts', exact: false } as Ask]) {
    const { ask, askId } = await reading(NARROW, { cols: 49, hook });
    assert.deepEqual([ask.cut, ask.unseen, given(ask)], [true, true, rows], hook ? 'told by its hook' : 'from its screen');
    // The countdown moves, and it's the same request.
    assert.equal((await reading(NARROW.map((l) => l.replace('1:32', '0:41')), { cols: 49, hook })).askId, askId);
    // Whoever asks: a session or a Chief says no more yes to it than before, and an alert has no Approve.
    assert.ok(guarded(ask, toldOf(ask), { tells: true }));
    assert.equal(approves(NARROW, [NARROW[0]], ['Enter'], ask).yes, false);
    assert.equal(ask.whole, undefined);
  }
  // An agent ah knows no proof of, though all of its request may stand there.
  const { ask } = await reading(ruled(['ls']), { agent: 'muse' });
  assert.deepEqual([ask.unseen, ask.cut, ask.text.split('\n')[0], ask.options?.map((o) => o.label)], [true, true, PART_NOTE, ['Yes', 'No']]);
  assert.equal(guarded(ask, toldOf(ask))?.rule, 'not_on_screen', 'nor does another session, whose yes was refused for want of a row');
});

test('in a pane too short for its answers, those in sight are given, and the way out its foot names', async () => {
  const at = async (name: string, hook?: Ask) => {
    const rows = readFileSync(new URL(`./fixtures/permission/claude-2.1.358-subagent-${name}.txt`, import.meta.url), 'utf8').split('\n');
    return reading(rows, { cols: 49, hook });
  };
  for (const hook of [undefined, HOOK]) {
    for (const [name, keys] of [['49x10', ['1', '2', 'Escape']], ['49x8', ['1', 'Escape']], ['moved-49x10', ['2', '3', 'Escape']], ['49x20', ['1', '2', '3', '4']]] as const) {
      const { ask } = await at(name, hook);
      assert.deepEqual([ask.unseen, ask.options?.map((o) => o.key)], [true, [...keys]], name);
      assert.ok(ask.options!.some((o) => readsAsNo(o.label)), `${name}: never a yes without a no`);
    }
  }
});

test('no recorded request has a yes and no no', async () => {
  const dir = new URL('./fixtures/permission/', import.meta.url);
  const short: string[] = [];
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.txt'))) {
    const [agent] = f.split('-');
    const cols = Number(/-(\d+)x\d+\.txt$/.exec(f)![1]);
    const rows = readFileSync(new URL(f, dir), 'utf8').trimEnd().split('\n');
    if (!parsePicker(screenLines(rows.join('\n'), 40, cols).lines)) continue;
    const { ask } = await reading(rows, { cols, agent });
    assert.ok(ask.options?.some((o) => readsAsNo(o.label)), `${f}: ${ask.options?.map((o) => o.label).join(' | ')}`);
    assert.ok(!ask.options!.some((o) => /\b(?:enter|esc) to \w+/i.test(`${o.label} ${o.description ?? ''}`)), `${f}: its foot isn't an answer's`);
    if (agent === 'codex' && ask.options!.at(-1)!.key === 'Escape') {
      short.push(f);
      assert.deepEqual(ask.options!.map((o) => [o.key, o.label]), [['y', 'Yes, proceed'], ['p', "Yes, and don't ask again for commands that start with `touch orbit-01.txt`"], ['Escape', 'Cancel (esc)']]);
    }
  }
  assert.deepEqual(short.sort(), ['codex-0.180.0-long-49x13.txt', 'codex-0.180.0-long-inline-49x13.txt'], 'its No is off the pane, and its foot has the way out');
});

test("a message's words are its own only in the field, and what a request may share with one doesn't make it the field", () => {
  const rule = '─'.repeat(60);
  const codex = ['  Would you like to run the following command?', '  $ git push --force origin main', '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)', '  Press enter to confirm or esc to cancel'];
  const rows = codex.slice(2).map((l) => l.replace('› ', '').trim()).join('\n');
  const quote = `It asks:\n${codex.join('\n')}`;
  const typed = (first: string, rest: string, text = quote, end = '') => text.split('\n').map((l, i) => `${i ? rest : first}${l.trim()}${end}`);
  const under = [rule, '❯ 1. Yes', '  2. No', '  Esc to cancel'];
  for (const [what, id, before, now, text, held] of [
    // The request, and a message that says it.
    ['its answers alone, something else over them', 'codex', ['Ready.', '› '], codex, rows, true],
    ['the last thing said over the field was that command', 'codex', ['Ready.', '  $ git push --force origin main', '› '], codex, rows, true],
    ['the field was the top row, and so are the answers', 'codex', ['› '], codex.slice(2), rows, true],
    ['under a rule, as the field was', 'claude', ['Hi', rule, '❯ ', rule, '  ? for shortcuts'], [' Do it?', ...under], '1. Yes\n2. No\nEsc to cancel', true],
    ['all of it, in the place of the field', 'codex', ['Ready.', '› '], ['Ready.', ...codex], codex.join('\n').trim(), true],
    ['the same, a field without a sign', 'codex', ['Ready.', ' say:'], ['Ready.', ...codex], codex.join('\n').trim(), true],
    // The message, in its field.
    ['quoted', 'codex', ['Ready.', '› '], ['Ready.', ...typed('› ', '  ')], quote, false],
    ['the field had words of its own', 'codex', ['Ready.', '› Ask Codex to do anything'], ['Ready.', ...typed('› ', '  ')], quote, false],
    ['a border on both sides', 'codex', ['Ready.', '╭───╮', '│ > │', '╰───╯'], ['Ready.', '╭───╮', ...typed('│ > ', '│   ', quote, ' │'), '╰───╯'], quote, false],
    ['the row over it scrolled away', 'codex', ['Ready.', '› '], typed('› ', '  '), quote, false],
    ['a clock in the row over it', 'codex', ['Ready 3s', '› '], ['Ready 4s', ...typed('› ', '  ')], quote, false],
    ['a list, under the same rows', 'codex', ['Ready.', '› '], ['Ready.', ...typed('› ', '  ', rows)], rows, false],
    ['a picture before it', 'codex', ['Ready.', '› '], ['Ready.', ...typed('› ', '  ', `[Image #1] ${quote}`)], `/up/a.png ${quote}`, false],
    ["only the field's end in sight: it can't be told", 'codex', ['Ready.', '› '], ['Ready.', ...typed('› ', '  ').slice(3)], quote, true],
  ] as const) assert.equal(takesEnter([...now], DEFAULT_PRESETS.find((p) => p.id === id)!, text, before.map((l) => l.trimEnd())), held, what);
});

test('Claude Code asks how to go on with an old conversation: known by its rows, last on its screen, at a phone\u2019s width too', () => {
  const rule = '─'.repeat(40);
  const words = ['  This session is 4h 15m old and 332.3k', '  tokens.', '  Resuming the full session uses a lot of', '  your usage limits. Resuming from a', '  summary uses less.'];
  const rows = ['  ❯ 1. Resume from summary (instant,', '       recommended)', '    2. Resume full session as-is', "    3. Don't ask again"];
  const foot = '  enter to confirm · esc to cancel';
  const up = ['● The list is sorted.', rule, ...words, ...rows, foot];
  assert.equal(asksHowToResume(up), true);
  assert.equal(isQuestionDialog(up), false, 'not a question of its own, whose answers are read another way');
  // A pane too short for its first row: no request, but a message still waits.
  const short = ['    2. Resume full session as-is', "  ❯ 3. Don't ask again", foot];
  assert.deepEqual([asksHowToResume(short), takesEnter(short, {})], [false, true]);
  // Told of in the conversation, its input box under it.
  assert.equal(asksHowToResume([...up, rule, '❯ ', rule, '  ? for shortcuts']), false);
  // Another list in the same dress, and the agent's own question with such an answer.
  assert.equal(asksHowToResume([rule, '  Switch model?', '  ❯ 1. Yes', '    2. No', foot]), false);
  const own = [rule, ' Ask · Session', '  How shall I go on?', '  ❯ 1. Resume from summary', '    2. Start over', '    3. Type something else', '  ↑/↓ to navigate · enter to select · esc to cancel'];
  assert.equal(isQuestionDialog(own), true);
});

test('Claude Code asks before switching model: a card with its rows, not its question dialog', async () => {
  const rule = '─'.repeat(50);
  // As drawn over an interrupted turn, 2026-12-29: no hook speaks of it, and its foot is the question dialog's.
  const up = ['● Checking the dossier.', ':: Interrupted · What should Claude do instead?', rule, '  Switch model?', '  Your next response will be slower and use', '  more tokens', '', '  This conversation is cached for the current', '  model. Switching to Fable 5.2 means the full', '  history gets re-read.', '', '  ❯ 1. Yes, switch to Fable 5.2', '    2. No, go back', '', '  enter to confirm · esc to cancel'];
  assert.equal(asksModelSwitch(up), true);
  assert.equal(isQuestionDialog(up), false, 'not a question of its own, whose answers are read another way');
  const { readRequest } = await import('./sessions.ts');
  const screen = screenLines(up.join('\n'), 40, 50);
  const { ask } = readRequest({ screen, agent: 'claude', begins: beginsOn({ id: 'claude' }, screen), gate: null, hook: null, asked: null });
  assert.deepEqual(ask.options?.map((o) => o.label), ['Yes, switch to Fable 5.2', 'No, go back']);
  assert.match(ask.text, /Switch model\?/);
  assert.equal(ask.cut, false);
  // Its Yes is the owner's alone, like the cheaper-model offer's; its No is a plain no.
  assert.equal(onlyYours(ask.options ?? [], 'Yes, switch to Fable 5.2', false), true);
  assert.equal(onlyYours(ask.options ?? [], 'No, go back', false), false);
  // The same words at 120, 80 and 48 columns (Claude Code 2.1.358's own, wrapped by the window).
  for (const [width, words] of [
    [120, ['  Your next response will be slower and use more tokens', '  This conversation is cached for the current model. Switching to Fable 5.2 means the full history gets re-read.']],
    [80, ['  Your next response will be slower and use more tokens', '  This conversation is cached for the current model. Switching to Fable 5.2', '  means the full history gets re-read.']],
    [48, ['  Your next response will be slower and', '  use more tokens', '  This conversation is cached for the', '  current model. Switching to Fable 5.2', '  means the full history gets re-read.']],
  ] as const) {
    const at = ['● Checking the dossier.', '─'.repeat(width), '  Switch model?', ...words, '  ❯ 1. Yes, switch to Fable 5.2', '    2. No, go back', '  enter to confirm · esc to cancel'];
    assert.equal(asksModelSwitch(at), true, `${width} columns`);
    const shown = screenLines(at.join('\n'), 40, width);
    const read = readRequest({ screen: shown, agent: 'claude', begins: beginsOn({ id: 'claude' }, shown), gate: null, hook: null, asked: null }).ask;
    assert.deepEqual(read.options?.map((o) => o.label), ['Yes, switch to Fable 5.2', 'No, go back'], `${width} columns`);
    assert.match(read.text, /Switch model\?[\s\S]*Fable 5\.2/, `${width} columns`);
    assert.equal(read.cut, false, `${width} columns`);
  }
  // Told of in the conversation, its input box under it; and a plain yes/no in the same dress.
  assert.equal(asksModelSwitch([...up, rule, '❯ ', rule, '  ? for shortcuts']), false);
  assert.equal(asksModelSwitch([rule, '  Switch model?', '  ❯ 1. Yes', '    2. No', '  enter to confirm · esc to cancel']), false);
});

test('the program an agent handed its terminal to, by name; never the agent itself, whatever it runs', async () => {
  const { programOver } = await import('./sessions.ts');
  /** `at`: seconds after the agent's start. `tty`: the terminal is its input and output. */
  type P = [pid: number, ppid: number, command: string, o?: { at?: number; tty?: boolean; fg?: boolean; /** Which terminal, where not the agent's. */ on?: string }];
  const over = (...list: P[]) => look(list);
  const look = (list: P[], how: { reads?: () => Promise<Set<number>>; began?: (pid: number) => string | undefined; tree?: Map<number, Proc[]> } = {}) => {
    const tree = new Map<number, Proc[]>();
    for (const [pid, ppid, command, o = {}] of list) tree.set(ppid, [...(tree.get(ppid) ?? []), { pid, ppid, argv: command.split(' '), fg: o.fg ?? true, tty: o.on ?? 'ttys001' }]);
    const of = (pid: number) => list.find((p) => p[0] === pid)![3] ?? {};
    return programOver(10, DEFAULT_PRESETS, Promise.resolve(how.tree ?? tree), how.reads ?? (async (pids) => new Set(pids.filter((p) => of(p).tty ?? true))), async (pid) => (how.began ? how.began(pid) : String(100_000 + (of(pid).at ?? 0) * 100)));
  };
  const shell: P = [10, 1, 'zsh', { fg: false }];
  const late = { at: 600 };
  // As the real ones run it: the editor itself, one a script of yours runs, one a shell's line runs.
  assert.equal(await over(shell, [11, 10, 'claude'], [12, 11, 'nvim +1 /tmp/claude-prompt-1.md', late]), 'nvim');
  assert.equal(await over(shell, [11, 10, '/usr/lib/openai-codex/bin/codex'], [12, 11, '/bin/bash /home/me/bin/my-edit x.md', late], [13, 12, 'vim x.md', late]), 'vim');
  assert.equal(await over([10, 1, 'agy'], [12, 10, 'less notes.md', late]), 'less', 'started in its shell\'s place');
  assert.equal(await over([10, 1, 'agy'], [12, 10, 'bash -i', late]), 'bash', 'a shell opened from it');
  assert.equal(await over([10, 1, 'agy'], [12, 10, '-«»', late]), 'a program');
  // Opened as soon as the agent is there: no launcher is an editor or a pager. A Mac says 0 for one opened 0.9 s after.
  for (const [run, by] of [['vim -u NONE x.md', 'vim'], ['/usr/bin/vim.basic x.md', 'vim.basic'], ['vi x.md', 'vi'], ['emacs-nox x.md', 'emacs-nox'], ['/bin/sh -c less', null]] as const) assert.equal(await over(shell, [11, 10, 'claude'], [12, 11, run, { at: by ? 0 : 1 }]), by, run);
  // In front itself.
  assert.equal(await over(shell, [11, 10, 'claude']), null);
  assert.equal(await over(shell, [11, 10, 'claude'], [12, 11, 'node server.js', { ...late, tty: false }], [13, 11, 'python hook.py', { ...late, fg: false }]), null, 'its servers and tools');
  assert.equal(await over(shell, [11, 10, 'node /opt/bin/codex'], [12, 11, '/opt/vendor/codex', late]), null, 'the program under its launcher, started again by it');
  assert.equal(await over(shell, [11, 10, 'codex'], [12, 11, '/opt/core/engine', { at: 1 }]), null, 'what its launcher runs, by another name');
  assert.equal(await over(shell, [11, 10, 'codex'], [12, 11, '/opt/core/engine', { at: 1 }], [13, 12, 'nano x.md', late]), 'nano', 'and an editor over that');
  // Put aside with Ctrl+Z: what's run from its shell since.
  assert.equal(await over([10, 1, 'zsh', { fg: false }], [11, 10, 'claude', { fg: false }], [12, 10, 'vim notes.md', late]), 'vim');
  assert.equal(await over([10, 1, 'zsh'], [11, 10, 'claude', { fg: false }]), null, 'its shell, which is told by itself');
  assert.equal(await over([10, 1, 'zsh'], [12, 10, 'vim notes.md', late]), null, 'no agent there');
  const before = { at: -600 };
  assert.equal(await over(shell, [11, 10, 'claude', { fg: false }], [12, 10, 'vim notes.md', before]), 'vim', 'begun before the agent, and brought back over it');
  assert.equal(await over(shell, [11, 10, 'claude', { fg: false }], [12, 10, 'tail -f x.log', before]), 'tail');
  // The clock was set back since (a Mac's starts are dates).
  assert.equal(await over(shell, [11, 10, 'claude'], [12, 11, 'vim x.md', before]), 'vim');
  assert.equal(await over(shell, [11, 10, 'claude'], [12, 11, 'tee x.md', before]), 'tee');
  // In a terminal of its own, whatever it is.
  const own = { ...late, on: 'ttys002' };
  assert.equal(await over(shell, [11, 10, 'codex'], [12, 11, 'sleep 300', own], [13, 11, 'vim x.md', own], [14, 11, 'npm run dev', { ...late, on: '??' }]), null);
  assert.equal(await over(shell, [11, 10, 'codex'], [12, 11, 'sleep 300', own], [13, 11, 'vim x.md', late]), 'vim');
  // A look that failed isn't "nobody".
  const vim: P[] = [shell, [11, 10, 'claude'], [12, 11, 'vim x.md', late]];
  const tee: P[] = [shell, [11, 10, 'claude'], [12, 11, 'tee x.md', late]];
  await assert.rejects(look(vim, { tree: new Map() }), /no list/);
  await assert.rejects(look(vim, { reads: async () => { throw new Error('no answer'); } }), /no answer/);
  await assert.rejects(look(tee, { began: () => undefined }), /no start time/);
  await assert.rejects(look(tee, { began: (pid) => (pid === 12 ? undefined : '100000') }), /no start time/);
  assert.equal(await look(vim, { began: () => undefined }), 'vim', 'by its name alone');
  assert.equal(await look([shell, [11, 10, 'claude']], { began: () => undefined }), null, 'nothing there to ask about');
});

test('a look at who has the terminal is taken again when it failed, or came late with nobody', async () => {
  const { lookOver } = await import('./sessions.ts');
  const looks = async (...answers: Array<{ by?: string | null; ms?: number }>) => {
    let n = 0;
    const by = await lookOver(async () => {
      const a = answers[n++];
      if (a.ms) await new Promise((r) => setTimeout(r, a.ms));
      if (a.by === undefined) throw new Error('no answer');
      return a.by;
    }).catch((err: Error) => err.message);
    return [by, n];
  };
  assert.deepEqual(await looks({ by: null }), [null, 1]);
  assert.deepEqual(await looks({ by: 'vim', ms: 350 }), ['vim', 1]);
  assert.deepEqual(await looks({ by: null, ms: 350 }, { by: 'vim' }), ['vim', 2]);
  assert.deepEqual(await looks({}, { by: null }), [null, 2]);
  assert.deepEqual(await looks({}, {}, { by: 'vim' }), ['vim', 3]);
  assert.deepEqual(await looks({}, {}, {}), ['no answer', 3], 'nor for ever');
  assert.deepEqual(await looks({ ms: 3050 }, { by: null }), ['no answer', 1], 'nor long');
  assert.deepEqual(await looks({ by: null, ms: 350 }, { by: null, ms: 350 }, { by: null, ms: 350 }), [null, 3], 'a slow computer locks nothing');
});
