// Words typed before a page had anything of the terminal to show (web/Terminal.tsx): they go in only where nothing is asked,
// and never send themselves. Real host and tmux, a stand-in agent.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import WebSocket from 'ws';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';

const RULE = '─'.repeat(80);
/** Requests as the agents drew them, at the size of that window: a phone's folds the rows that tell. */
const real = (f: string) => readFileSync(new URL(`../server/fixtures/${f}.txt`, import.meta.url), 'utf8').trimEnd().split('\n');
const REQUESTS = ['plan/claude-2.1.358-49x24', 'plan/claude-2.1.358-38x24', 'permission/codex-0.180.0-short-40x30', 'permission/claude-2.1.358-command-80x24', 'question-dialog/claude-2.1.346-multi-49x37', 'question-dialog/claude-2.1.300-49x12', 'grok/plan-approval', 'gates/trust-copilot-1'];
const size = (f: string) => (/(\d+)x(\d+)$/.exec(f)?.slice(1).map(Number) ?? [100, 45]) as [number, number];
const SCREENS: Record<string, string[]> = {
  ...Object.fromEntries([...REQUESTS, 'permission/claude-2.1.358-prompt-49x10'].map((f) => [f, real(f)])),
  box: [' All done.', RULE, '❯ ', RULE, '  ? for shortcuts'],
  request: [RULE, ' Bash command', '   rm -rf build', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)'],
  'a folder to trust': [' Do you trust the files in this folder?', '', ' ❯ 1. Yes, proceed', '   2. No, exit'],
  nothing: [],
};
let ah: Ah;
let n = 0;

before(async () => {
  ah = await startAh({ auth: { mode: 'off' }, presets: [{ id: 'draws', name: 'Draws', command: `exec ${process.execPath} ../draws.mjs`, match: '^node$' }, { id: 'sh', name: 'Shell', command: 'exec bash --norc --noprofile', match: '^bash$' }] });
  // Draws its screen, and logs what it's typed.
  mkdirSync(join(ah.dir, 'files'), { recursive: true });
  writeFileSync(join(ah.dir, 'files', 'draws.mjs'), `import { appendFileSync, readFileSync } from 'node:fs';
const draw = () => process.stdout.write('\\x1b[2J\\x1b[H' + JSON.parse(readFileSync('screen.json', 'utf8')).join('\\r\\n'));
process.stdin.setRawMode(true); process.stdout.write('\\x1b[?2004h'); process.stdin.on('data', (d) => appendFileSync('keys.log', d)); process.stdout.on('resize', draw); process.on('SIGUSR2', draw); draw(); appendFileSync('keys.log', '');
`);
});
after(() => cleanup(ah));

async function terminal(screen: string, [cols, rows] = [100, 24], preset = 'draws') {
  const cwd = join(ah.dir, 'files', `orbit${++n}`);
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'screen.json'), JSON.stringify(SCREENS[screen]));
  const made = await http(ah, 'POST', '/api/windows', { body: { preset, cwd } });
  assert.equal(made.status, 201, made.body);
  const { id } = made.json();
  if (preset === 'draws') await until(() => existsSync(join(cwd, 'keys.log')) || null, 10_000, 'up');
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(id)}?cols=${cols}&rows=${rows}`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}` } });
  const went: boolean[] = [];
  ws.on('message', (d, binary) => !binary && went.push(JSON.parse(String(d)).in));
  await once(ws, 'message');
  await sleep(300);
  return {
    id,
    cwd,
    /** What the host said of each of the words: that they went in, or not. */
    went,
    draw: (rows: string[]) => {
      writeFileSync(join(cwd, 'screen.json'), JSON.stringify(rows));
      process.kill(Number(ah.tmux('display-message', '-p', '-t', id, '#{pane_pid}')), 'SIGUSR2');
    },
    say: (t: 'i' | 'w', d: string) => ws.send(JSON.stringify({ t, d })),
    raw: () => readFileSync(join(cwd, 'keys.log'), 'utf8'),
    // The terminal's own answers to tmux aside.
    keys: () => readFileSync(join(cwd, 'keys.log'), 'utf8').replace(/\x1b\[[?>]?[\d;]*[a-zA-Z]/g, ''),
    end: async () => { ws.terminate(); await http(ah, 'DELETE', `/api/windows/${encodeURIComponent(id)}`); },
  };
}

test('words typed blind stand in the box, ahead of what is typed after them', { timeout: 60_000 }, async () => {
  const t = await terminal('box');
  t.say('w', 'go on');
  t.say('i', '!');
  await until(() => (t.keys().includes('!') && t.went.length === 1) || null, 5000, 'typed');
  // As one paste: a request drawn since the host looked takes none for its answer.
  assert.deepEqual([t.keys(), t.went], ['\x1b[200~go on\x1b[201~!', [true]]);
  await t.end();
});

test('what the terminal itself answers tmux never waits behind the words: too late, it would be typed', { timeout: 60_000 }, async () => {
  const t = await terminal('box');
  t.say('w', 'go');
  // Written like the answer that says where the cursor is, and a key to tmux (Shift+F3), which hands it on: its place shows.
  t.say('i', '\x1b[1;2R');
  t.say('i', '!');
  await until(() => t.raw().includes('!') || null, 5000, 'typed');
  assert.match(t.raw(), /\x1b\[1;2R.*go\x1b\[201~!$/s);
  await t.end();
});

test('words typed blind go nowhere where something is asked, however it is drawn, nor where the screen says nothing', { timeout: 90_000 }, async () => {
  const screens = ['request', 'a folder to trust', 'nothing', ...REQUESTS];
  for (let i = 0; i < screens.length; i += 4)
    await Promise.all(screens.slice(i, i + 4).map(async (screen) => {
      const t = await terminal(screen, size(screen));
      for (const words of ['1', 'y', 'go on']) t.say('w', words);
      // A key of somebody who sees it goes in, and comes after them.
      t.say('i', '2');
      // What it said comes over the socket, the key by a file: either can be here first.
      await until(() => (t.keys().includes('2') && t.went.length === 3) || null, 8000, `${screen}: the key after them, and what became of each`);
      assert.deepEqual([t.keys(), t.went], ['2', [false, false, false]], screen);
      await t.end();
    }));
});

test('they go into a box in a phone’s width, also one drawn anew a moment after the terminal came', { timeout: 60_000 }, async () => {
  const box = 'permission/claude-2.1.358-prompt-49x10';
  const t = await terminal(box, size(box));
  t.say('w', 'one');
  await until(() => t.went.length === 1 || null, 5000, 'said');
  t.draw([]);
  await sleep(100);
  t.say('w', 'two');
  await sleep(150);
  t.draw(SCREENS[box]);
  await until(() => t.went.length === 2 || null, 5000, 'said');
  await sleep(100);
  assert.deepEqual([t.keys(), t.went], ['\x1b[200~one\x1b[201~\x1b[200~two\x1b[201~', [true, true]]);
  await t.end();
});

test('a key pressed by somebody who sees the screen isn’t held up by words that wait for a box: late, it could answer what is asked by then', { timeout: 60_000 }, async () => {
  const t = await terminal('nothing');
  const took: number[] = [];
  // The best of three: a machine at work is late by itself, the half second the host looks for a box is there each time.
  for (const key of ['1', '2', '3']) {
    t.say('w', 'go');
    await sleep(60);
    const at = Date.now();
    t.say('i', key);
    await until(() => t.keys().includes(key) || null, 5000, 'the key');
    took.push(Date.now() - at);
  }
  await until(() => t.went.length === 3 || null, 5000, 'said');
  assert.deepEqual([t.keys(), t.went], ['123', [false, false, false]]);
  assert.ok(Math.min(...took) < 300, `${took} ms`);
  await t.end();
});

test('a shell takes them at its prompt, not while a command of its own asks; where tmux can’t tell the two apart, at neither', { timeout: 60_000 }, async () => {
  const t = await terminal('nothing', [80, 24], 'sh');
  const shown = () => ah.tmux('capture-pane', '-p', '-t', t.id);
  // Its own: the shell that starts it may have shown a "$" before.
  await until(() => /bash-[\d.]+\$ *$/m.test(shown()) || null, 10_000, 'its prompt');
  // From tmux 3.7 on.
  const tells = /^[01]$/.test(ah.tmux('display-message', '-p', '-t', t.id, '#{bracket_paste_flag}').trim());
  t.say('w', 'echo one');
  await until(() => t.went.length === 1 || null, 5000, 'said');
  t.say('i', "\x15read -n1 -p 'Delete it? ' a; echo got=[$a]\r");
  await until(() => shown().split('\n').some((l) => l.startsWith('Delete it?')) || null, 5000, 'it asks');
  t.say('w', 'y');
  await until(() => t.went.length === 2 || null, 5000, 'said');
  await sleep(200);
  assert.deepEqual(t.went, [tells, false]);
  assert.ok(!shown().split('\n').some((l) => l.includes('got=[y]')), shown());
  await t.end();
});

test('no key that acts passes for a word', { timeout: 60_000 }, async () => {
  const t = await terminal('box');
  for (const d of ['\r', 'go\r', '\n', '\x03', '\x1b[B', 'a\x7f', '\x9b1A', '']) t.say('w', d);
  t.say('i', '.');
  await until(() => t.keys().includes('.') || null, 5000, 'the key after them');
  assert.equal(t.keys(), '.');
  await t.end();
});
