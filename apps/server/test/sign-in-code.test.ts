// A code typed at a sign-in is sent to that sign-in, never to what the agent draws in its place: an Enter there is a Yes.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';

const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
const CODE = 'k7-orbit-code';
let ah: Ah;
let n = 0;
before(async () => {
  // Draws its sign-in with what was typed into its field. `turn` ms after the text arrived it draws a request instead, and
  // SIGUSR2 goes back. Its log has each text or key and where it came: "gate" or "request", "request~" one that was sent
  // before the terminal had read the request. Ctrl+U empties the field.
  writeFileSync(join(dir, 'signs-in.mjs'), `import { appendFileSync, readFileSync } from 'node:fs';
const { gate, turn } = JSON.parse(readFileSync('screens.json', 'utf8')); let at = 'gate', field = '', tenths = 0, shown = true;
const REQUEST = ['─'.repeat(100), ' Bash command', '', '   git push --force origin main', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].join('\\n');
const draw = () => process.stdout.write('\\x1b[2J\\x1b[H' + (at === 'gate' ? gate.replace('{field}', field).replace('{hidden}', '*'.repeat(field.length)).replace('{s}', '✻✽✶✳'[tenths % 4]).replace('{t}', tenths) : REQUEST).split('\\n').join('\\r\\n'));
const go = (to) => { at = to; shown = false; draw(); process.stdout.write('\\x1b[6n'); };
process.stdin.setRawMode(true); process.stdin.on('data', (d) => { for (const k of d.toString().split(/(\\x1b\\[\\d+;\\d+R|\\r|\\x15)/).filter(Boolean)) {
  if (/^\\x1b\\[\\d+;\\d+R$/.test(k)) { shown = true; continue; }
  appendFileSync('keys.log', at + (shown ? '' : '~') + ' ' + JSON.stringify(k) + '\\n');
  if (at !== 'gate') continue;
  if (k === '\\x15') field = ''; else if (k !== '\\r') { field += k; if (turn !== null) setTimeout(() => go('request'), turn); }
  draw(); } });
process.on('SIGUSR2', () => go('gate')); setInterval(() => { tenths++; if (at === 'gate' && /\\{[st]\\}/.test(gate)) draw(); }, 100); draw();
`);
  ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'signs-in', name: 'Signs in', command: `exec ${process.execPath} ${join(dir, 'signs-in.mjs')}`, match: '^signs-in(\\.mjs)?$', approveKeys: ['Enter'], waitingPatterns: ['Do you want to'], gates: [{ kind: 'signin', pattern: 'Sign in to orbit' }] }] }, dir);
});
after(() => cleanup(ah));

async function signingIn(gate: string, turn: number | null) {
  const cwd = join(dir, 'files', `gate${++n}`);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'screens.json'), JSON.stringify({ gate, turn }));
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'signs-in', cwd } })).json();
  const pid = Number(ah.tmux('display-message', '-p', '-t', id, '#{pane_pid}'));
  const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
  const gated = () => until(async () => ((await window())?.ask?.gate?.input ? true : null), 15_000, 'asks for the code');
  await gated();
  return {
    send: (text = CODE) => http(ah, 'POST', `/api/sessions/${uid}/gate`, { body: { text } }), gated, back: () => process.kill(pid, 'SIGUSR2'),
    keys: () => (existsSync(join(cwd, 'keys.log')) ? readFileSync(join(cwd, 'keys.log'), 'utf8').trim().split('\n') : []),
    end: () => http(ah, 'DELETE', `/api/windows/${encodeURIComponent(id)}`),
  };
}
const TYPED = `gate ${JSON.stringify(CODE)}`, ENTER = 'gate "\\r"', CLEAR = 'gate "\\u0015"';
const HEAD = 'Sign in to orbit\n\n https://orbit.example/device\n\n';
const FIELDS: Array<[string, string]> = [
  ['a line that asks for the code', `${HEAD} Paste code here if prompted > {field}`],
  ['a field of its own, under the words that ask', `${HEAD} Enter your key.\n\n > {field}\n\n enter submit • esc exit`],
  ['a lone ">", which is no field once something stands in it', `${HEAD} The address it ended on:\n > {field}`],
  ['one that hides what is typed', `${HEAD} Paste your token: {hidden}`],
  ['a spinner and a clock beside it', `{s} ${HEAD} Waiting for you ({t}s)\n\n Paste code here if prompted > {field}`],
];

test('a right code is typed and sent, once, into every kind of field', { timeout: 60_000 }, async () => {
  await Promise.all(FIELDS.map(async ([what, gate]) => {
    const s = await signingIn(gate, null);
    const r = await s.send();
    assert.equal(r.status, 200, `${what}: ${r.body}`);
    await until(() => (s.keys().includes(ENTER) ? true : null), 5000, `${what}: its Enter`);
    assert.deepEqual(s.keys(), [TYPED, ENTER], what);
    await s.end();
  }));
});

test("a request in the sign-in's place doesn't get its Enter; back at it, the code is sent and not typed twice", { timeout: 90_000 }, async () => {
  for (const [what, gate] of FIELDS) {
    const s = await signingIn(gate, 40);
    const r = await s.send();
    assert.equal(r.status, 409, what);
    assert.match(r.json().error, /typed, but not sent/);
    assert.doesNotMatch(r.body, new RegExp(CODE), 'the code is said to nobody');
    assert.deepEqual(s.keys(), [TYPED], what);
    s.back();
    if (what.startsWith('a lone')) {
      // With the code standing in it ah doesn't know it for a field: it's sent in the terminal, and here nothing is typed again.
      await sleep(1500);
      assert.equal((await s.send()).status, 409, what);
      assert.deepEqual(s.keys(), [TYPED], what);
      await s.end();
      continue;
    }
    await s.gated();
    assert.equal((await s.send()).status, 200, what);
    await until(() => (s.keys().includes(ENTER) ? true : null), 5000, `${what}: its Enter`);
    assert.deepEqual(s.keys(), [TYPED, ENTER], what);
    await s.end();
  }
  assert.doesNotMatch(ah.log(), new RegExp(CODE));
});

test('another code after one that was not sent takes its place', { timeout: 60_000 }, async () => {
  const s = await signingIn(FIELDS[0][1], 40);
  assert.equal((await s.send()).status, 409);
  s.back();
  await s.gated();
  // It turns again as this one arrives: refused too, and what stands in the field is the second alone.
  assert.equal((await s.send('k8-atlas-code')).status, 409);
  assert.deepEqual(s.keys(), [TYPED, CLEAR, 'gate "k8-atlas-code"']);
});
