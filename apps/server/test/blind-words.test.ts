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
const SCREENS = {
  box: [' All done.', RULE, '❯ ', RULE, '  ? for shortcuts'],
  request: [RULE, ' Bash command', '   rm -rf build', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)'],
  'a folder to trust': [' Do you trust the files in this folder?', '', ' ❯ 1. Yes, proceed', '   2. No, exit'],
  nothing: [],
};
let ah: Ah;
let n = 0;

before(async () => {
  ah = await startAh({ auth: { mode: 'off' }, presets: [{ id: 'draws', name: 'Draws', command: `exec ${process.execPath} ../draws.mjs`, match: '^node$' }] });
  // Draws its screen, and logs what it's typed.
  mkdirSync(join(ah.dir, 'files'), { recursive: true });
  writeFileSync(join(ah.dir, 'files', 'draws.mjs'), `import { appendFileSync, readFileSync } from 'node:fs';
const draw = () => process.stdout.write('\\x1b[2J\\x1b[H' + JSON.parse(readFileSync('screen.json', 'utf8')).join('\\r\\n'));
process.stdin.setRawMode(true); process.stdin.on('data', (d) => appendFileSync('keys.log', d)); process.stdout.on('resize', draw); process.on('SIGUSR2', draw); draw(); appendFileSync('keys.log', '');
`);
});
after(() => cleanup(ah));

async function terminal(screen: keyof typeof SCREENS) {
  const cwd = join(ah.dir, 'files', `orbit${++n}`);
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'screen.json'), JSON.stringify(SCREENS[screen]));
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'draws', cwd } });
  assert.equal(made.status, 201, made.body);
  const { id } = made.json();
  await until(() => existsSync(join(cwd, 'keys.log')) || null, 10_000, 'up');
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(id)}?cols=100&rows=24`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}` } });
  await once(ws, 'message');
  await sleep(300);
  return {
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
  await until(() => t.keys().length >= 6 || null, 5000, 'typed');
  assert.equal(t.keys(), 'go on!');
  await t.end();
});

test('what the terminal itself answers tmux never waits behind the words: too late, it would be typed', { timeout: 60_000 }, async () => {
  const t = await terminal('box');
  t.say('w', 'go');
  // Written like the answer that says where the cursor is, and a key to tmux (Shift+F3), which hands it on: its place shows.
  t.say('i', '\x1b[1;2R');
  t.say('i', '!');
  await until(() => t.raw().includes('!') || null, 5000, 'typed');
  assert.match(t.raw(), /\x1b\[1;2R.*go!$/s);
  await t.end();
});

for (const screen of ['request', 'a folder to trust', 'nothing'] as const)
  test(`words typed blind go nowhere where the screen shows ${screen}`, { timeout: 60_000 }, async () => {
    const t = await terminal(screen);
    for (const words of ['1', 'y', 'go on']) t.say('w', words);
    // A key of somebody who sees it goes in, and comes after them.
    t.say('i', '2');
    await until(() => t.keys().includes('2') || null, 5000, 'the key after them');
    assert.equal(t.keys(), '2');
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
