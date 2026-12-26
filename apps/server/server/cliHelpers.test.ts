import { readsAsYes } from './choices.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  applyStateDelta,
  diffFleet,
  formatAsk,
  formatDuration,
  formatFeedEntries,
  parseDuration,
  parseSseChunk,
  resolvePickerChoice,
  howToDecide,
  yesRow,
  shellLine,
  type FleetWindow,
  type SseFrame,
} from './cliHelpers.ts';

test('a command line printed to be run again gives a shell the very same words', () => {
  const words = ['new', 'claude', '--prompt', `it's "$HOME" \`id\` $(id) !! \\ ~`, '~/code', '', 'two\nlines', '--on=mac'];
  assert.deepEqual(JSON.parse(execFileSync('sh', ['-c', `${shellLine([process.execPath, '-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--', ...words])}`], { encoding: 'utf8' })), words);
});

test('parseDuration and formatDuration handle single, compound and invalid spans', () => {
  assert.equal(parseDuration('30s'), 30);
  assert.equal(parseDuration('5m'), 300);
  assert.equal(parseDuration('2h'), 7200);
  assert.equal(parseDuration('1d'), 86400);
  assert.equal(parseDuration('1h30m'), 5400);
  assert.equal(parseDuration('45'), 45);
  assert.equal(parseDuration('0s'), null);
  assert.equal(parseDuration('bogus'), null);
  assert.equal(parseDuration('5m2x'), null);
  assert.equal(formatDuration(30), '30s');
  assert.equal(formatDuration(300), '5m');
  assert.equal(formatDuration(7200), '2h');
  assert.equal(formatDuration(86400), '1d');
});

test('parseSseChunk buffers partial frames and parses JSON events', () => {
  const frames: SseFrame[] = [];
  let buf = '';
  buf = parseSseChunk(buf, ': ping\n\nevent: state\ndata: {"a":', (f) => frames.push(f));
  assert.equal(frames.length, 0);
  buf = parseSseChunk(buf, '1}\n\nevent: patch\ndata: {"a":2}\n\n', (f) => frames.push(f));
  assert.equal(buf, '');
  assert.deepEqual(frames, [
    { event: 'state', data: { a: 1 } },
    { event: 'patch', data: { a: 2 } },
  ]);
});

test('applyStateDelta merges windowsDelta order and changed items', () => {
  const initial = {
    api: 28,
    windows: [
      { uid: 'a', status: 'busy' },
      { uid: 'b', status: 'idle' },
    ],
  };
  const next = applyStateDelta(initial, {
    windowsDelta: { order: ['b', 'c'], changed: [{ uid: 'c', status: 'waiting' }] },
  });
  assert.deepEqual(next.windows, [
    { uid: 'b', status: 'idle' },
    { uid: 'c', status: 'waiting' },
  ]);
  assert.equal('windowsDelta' in next, false);
});

test('diffFleet emits started, ended, status, ask and reply events', () => {
  const prev: FleetWindow[] = [
    { uid: 'a', title: 'Alpha', name: 'a', agent: 'claude', status: 'busy', ask: null, askId: null, answerable: false, reply: null },
    { uid: 'b', title: 'Beta', name: 'b', agent: 'codex', status: 'idle', ask: null, askId: null, answerable: false, reply: null },
  ];
  const next: FleetWindow[] = [
    {
      uid: 'a',
      title: 'Alpha',
      name: 'a',
      agent: 'claude',
      status: 'waiting',
      ask: { kind: 'command', text: 'rm -rf dist' },
      askId: 'ask1',
      answerable: true,
      reply: { role: 'assistant', text: 'Need permission', at: 10 },
    },
    { uid: 'c', title: 'Gamma', name: 'c', agent: 'gemini', status: 'idle', ask: null, askId: null, answerable: false, reply: null },
  ];
  const evs = diffFleet(prev, next);
  assert.deepEqual(
    evs.map((e) => [e.event, e.uid]),
    [
      ['status', 'a'],
      ['ask', 'a'],
      ['reply', 'a'],
      ['started', 'c'],
      ['ended', 'b'],
    ],
  );
  const scoped = diffFleet(prev, next, new Set(['b']));
  assert.deepEqual(scoped.map((e) => [e.event, e.uid]), [['ended', 'b']]);
});

test('resolvePickerChoice supports exact keys, hotkeys and 1-based cursor nav options', () => {
  const navOpts = [
    { key: 'nav:0', label: 'Yes, run command' },
    { key: 'nav:1', label: 'No, cancel' },
  ];
  assert.equal(resolvePickerChoice(navOpts, '1')?.key, 'nav:0');
  assert.equal(resolvePickerChoice(navOpts, '2')?.key, 'nav:1');
  assert.equal(resolvePickerChoice(navOpts, 'nav:1')?.key, 'nav:1');
  assert.equal(resolvePickerChoice(navOpts, '3'), null);

  const hotkeyOpts = [
    { key: 'y', label: 'Yes' },
    { key: 'p', label: "Yes, don't ask again" },
  ];
  assert.equal(resolvePickerChoice(hotkeyOpts, 'p')?.key, 'p');
  assert.equal(resolvePickerChoice(hotkeyOpts, 'P')?.key, 'p');
});

test('formatAsk and formatFeedEntries render readable summaries', () => {
  const askLines = formatAsk(
    {
      kind: 'command',
      text: 'pnpm test',
      options: [{ key: 'nav:0', label: 'Allow once' }],
      gate: { kind: 'signin', code: 'ABCD-1234', links: ['https://example.com'] },
    },
    { askId: 'id42', answerable: true },
  );
  assert.ok(askLines.some((l) => l.includes('id=id42')));
  assert.ok(askLines.some((l) => l.includes('1. Allow once')));
  assert.ok(askLines.some((l) => l.includes('Code: ABCD-1234')));

  const feedText = formatFeedEntries([
    { role: 'user', at: 1700000000000, parts: [{ type: 'text', text: 'check status' }] },
    { role: 'assistant', at: 1700000001000, parts: [{ type: 'tool_call', call: { id: '1', name: 'Bash', args: { cmd: 'ls' } } }] },
  ]);
  assert.match(feedText, /USER/);
  assert.match(feedText, /check status/);
  assert.match(feedText, /\[tool: Bash\]/);
});

test('the command that answers a decision runs nothing an option says', () => {
  const options = ['$(echo ran)', '`echo ran`', 'a "b" $HOME', "it's fine", 'Plain'];
  const lines = howToDecide({ runId: 'jr-1', options, freeText: true }).split('\n').map((l) => l.trim());
  // As pasted: a shell hands `ah` the option's own words.
  const pasted = lines.slice(0, options.length).map((l) => execFileSync('sh', ['-c', `ah() { printf '%s\\n' "$@"; }; ${l}`], { encoding: 'utf8' }).split('\n').slice(0, -1));
  assert.deepEqual(pasted, options.map((o) => ['job', 'decide', 'jr-1', '--choice', o]));
  assert.deepEqual(lines.slice(options.length), ['ah job decide jr-1 --text "…"', 'ah job decide jr-1 no']);
  assert.equal(howToDecide({ runId: 'jr-1' }), 'ah job decide jr-1 yes|no');
  assert.equal(howToDecide({ runId: 'jr-1', options: ['SQLite', 'Postgres'], signIn: true }), 'answer it in ah, in your browser or the app\n  · SQLite\n  · Postgres');
});

test('answer yes on a list picked with the arrows names its one row that says yes, or none', () => {
  const nav = (...labels: string[]) => labels.map((label, i) => ({ key: `nav:${i}`, label }));
  assert.equal(yesRow(nav('No, exit', 'Yes, I trust this repository'))?.key, 'nav:1');
  assert.equal(yesRow(nav('Trust and continue', 'Quit'))?.key, 'nav:0');
  assert.equal(yesRow(nav('No, exit', 'Exit')), null, 'none says yes');
  assert.equal(yesRow(nav('Yes', 'Yes, always', 'No')), null, 'which yes is for you to say');
  assert.equal(yesRow([{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }]), null, 'a numbered list approves with its own keys');
  assert.equal(yesRow(undefined), null);
  for (const l of ['Yes', 'yes, and don’t ask again', 'Allow once', 'Proceed', 'Trust and continue']) assert.ok(readsAsYes(l), l);
  for (const l of ['No, exit', 'Exit', 'Cancel', "Don't trust", 'Yesterday’s plan']) assert.ok(!readsAsYes(l), l);
});

test('formatAsk shows a long prompt whole, and says when its beginning is missing', () => {
  const text = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
  assert.match(formatAsk({ kind: 'screen', text, cut: false }).join('\n'), /line 1\n[\s\S]*line 20$/);
  assert.doesNotMatch(formatAsk({ kind: 'screen', text, cut: false }).join('\n'), /scrolled/);
  assert.match(formatAsk({ kind: 'screen', text, cut: true }).join('\n'), /beginning has scrolled off/);
});
