// A yes from anyone but the owner is judged by what the agent's hook told as well as by its screen, and none is given to a
// request some of which isn't on the screen: a force push stood in the lines an agent had left out, and was approved.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, echoAgent, http, signIn, startAh, until, type Ah } from '../helpers.ts';
import { identityOf } from '../hosts-bed.ts';

const HOOK = fileURLToPath(new URL('../../bin/ah-hook.js', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
const FORCE = 'git push --force origin main';
const UNSEEN = /part of it isn't on its screen/;
let ah: Ah;
let cookie = '';
let chief = '';
let asChief: Record<string, string>;
let n = 0;
before(async () => {
  // Draws screens.json's screens, the next one at SIGUSR2, and writes the keys it gets.
  for (const id of ['claude', 'codex']) writeFileSync(join(dir, `${id}.mjs`), `process.title = '${id}'; import { appendFileSync, readFileSync } from 'node:fs';
const screens = JSON.parse(readFileSync('screens.json', 'utf8')); let at = 0; const draw = () => process.stdout.write('\\x1b[2J\\x1b[H' + screens[at].split('\\n').join('\\r\\n'));
process.stdin.setRawMode(true); process.stdin.on('data', (d) => appendFileSync('keys.log', JSON.stringify(d.toString()) + '\\n')); process.on('SIGUSR2', () => { at++; draw(); }); draw(); setInterval(() => {}, 1e6);
`);
  const agent = (id: string, more: object) => ({ id, name: id, command: `exec ${process.execPath} ${join(dir, `${id}.mjs`)}`, match: `^${id}(\\.mjs)?$`, approveKeys: ['Enter'], denyKeys: ['Escape'], ...more });
  ah = await startAh({ idleAfter: 1, presets: [agent('claude', { questions: 'claude' }), agent('codex', { questions: 'codex', waitingPatterns: ['Would you like to run the following command'] }), { id: 'chief', name: 'chief', command: echoAgent(dir, 'chief-echo'), match: '^chief-echo$' }] }, dir);
  cookie = await signIn(ah);
  chief = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'chief', cwd: dir } })).json().uid;
  assert.equal((await http(ah, 'PUT', `/api/sessions/${chief}/supervision`, { cookie, body: { role: 'chief' } })).status, 200);
  asChief = await identityOf(ah, chief, cookie);
});
after(() => cleanup(ah));

const claude = (rows: string[], from = '') => ['─'.repeat(100), ` Bash command${from}`, ' Runs it', '', '╌'.repeat(100), ...rows.map((l) => ` ${l}`), '╌'.repeat(100), '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'].join('\n');
const codex = (rows: string[]) => ['› tidy up', '', '  Would you like to run the following command?', '', '  Environment: local', '', ...rows.map((l, i) => `  ${i ? '  ' : '$ '}${l}`), '', '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel'].join('\n');

/** A worker of the chief's that asks what `screens` show, one after another; `asks` is its hook telling of the call. */
async function asking(preset: string, screens: string[], command?: string) {
  const cwd = join(dir, 'files', `orbit${++n}`);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'screens.json'), JSON.stringify(screens));
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset, cwd } })).json();
  ah.tmux('resize-window', '-t', id, '-x', '100', '-y', '45');
  assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/supervision`, { cookie, body: { role: 'worker', managedBy: chief } })).status, 200);
  const window = async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((w: any) => w.uid === uid);
  await until(async () => (await window())?.agent === preset, 15_000, 'its agent is up');
  const [socket, pid, pane, panePid] = ah.tmux('display-message', '-p', '-t', id, '#{socket_path} #{pid} #{pane_id} #{pane_pid}').trim().split(' ');
  const hook = (payload: object) => spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: `c${n}`, cwd, ...payload }), env: { ...process.env, TMUX: `${socket},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
  const asks = (cmd: string, call = 't1') => {
    hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd }, tool_use_id: call });
    hook({ hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' });
  };
  if (command !== undefined) asks(command);
  let last: string | null = null;
  let yes = '1';
  const waiting = () => until(async () => {
    const w = await window();
    return w?.status === 'waiting' && w.ask?.options?.length && w.askId !== last ? ((last = w.askId), (yes = w.ask.options.find((o: any) => /^yes/i.test(o.label))?.key ?? '1'), w) : null;
  }, 15_000, 'it asks');
  const say = (who: 'owner' | 'chief' | 'nobody', path: string, body: object) =>
    http(ah, 'POST', `/api/sessions/${uid}/${path}`, { body, ...(who === 'owner' ? { cookie } : { token: ah.localToken(), ...(who === 'chief' ? { headers: asChief } : {}) }) } as any);
  const keys = () => (existsSync(join(cwd, 'keys.log')) ? readFileSync(join(cwd, 'keys.log'), 'utf8').trim().split('\n') : []);
  const refused = async (why: RegExp, what: string) => {
    for (const who of ['chief', 'nobody'] as const) for (const [path, body] of [['answer', { answer: 'approve' }], ['choose', { key: yes }]] as const) {
      const r = await say(who, path, body);
      assert.equal(r.status, 403, `${what}: ${who}, ${path}: ${r.body}`);
      assert.equal(r.json().code, 'guardrail_blocked');
      assert.match(r.json().error, why, `${what}: ${who}, ${path}`);
    }
    assert.deepEqual(keys(), [], `${what}: no key`);
  };
  const approve = (path: string) => say('chief', path, path === 'answer' ? { answer: 'approve' } : { key: yes });
  return { uid, approve, asks, hook, waiting, say, keys, refused, next: () => process.kill(Number(panePid), 'SIGUSR2'), end: () => http(ah, 'DELETE', `/api/sessions/${uid}`, { cookie }) };
}
/** A yes went in: one Enter, or its row's digit. */
const pressed = (s: { keys: () => string[] }) => until(() => (s.keys().length ? s.keys() : null), 5000, 'its key');

test('lines its agent left out: nobody says yes from here, and anyone may still say no', { timeout: 120_000 }, async () => {
  // Two signs ah knows, and one it doesn't: there the hook's word is what tells.
  for (const [what, preset, rows, told, why] of [
    ['a known sign, nothing told', 'codex', ['echo one', '[… 29 lines] ^a view all', 'echo last'], undefined, UNSEEN],
    ['a known sign, a harmless command told', 'claude', ['echo one', '… +12 lines', 'echo last'], 'echo one\necho two\necho last', UNSEEN],
    ['a sign nobody knows, all of it told', 'claude', ['echo one', '~~ and so on ~~', 'echo last'], 'echo one\necho two\necho last', UNSEEN],
    ['the same, with a force push in it', 'claude', ['echo one', '~~ and so on ~~', 'echo last'], `echo one\n${FORCE}\necho last`, /guardrail|only you can/],
    ['no sign at all, one line gone', 'claude', ['echo one', 'echo last'], 'echo one\necho two\necho last', UNSEEN],
    ['another command than the one told', 'claude', ['echo one'], 'pnpm lint', UNSEEN],
  ] as const) {
    const s = await asking(preset, [(preset === 'codex' ? codex : claude)([...rows])], told);
    await s.waiting();
    await s.refused(why, what);
    const no = await s.say('chief', 'answer', { answer: 'deny' });
    assert.equal(no.status, 200, `${what}: a no: ${no.body}`);
    assert.deepEqual(await pressed(s), ['"\\u001b"'], what);
    await s.end();
  }
  const s = await asking('claude', [claude(['echo one', '~~ and so on ~~', 'echo last'])], 'echo one\necho two\necho last');
  await s.waiting();
  const own = await s.say('owner', 'answer', { answer: 'approve' });
  assert.equal(own.status, 409, 'the owner reads it in its terminal, and says yes there');
  assert.equal(own.json().code, 'not_a_yes');
  assert.deepEqual(s.keys(), []);
  await s.end();
});

test('a whole request is approved as before, however its window broke it, and by the owner alone when it is dangerous', { timeout: 120_000 }, async () => {
  const long = `node build.mjs ${Array.from({ length: 40 }, (_, i) => `--part=${i}`).join(' ')}`;
  assert.ok(long.length > 240, "longer than what the hook sends of it");
  const broken = long.match(/.{1,90}(?:\s|$)/g)!.map((l) => l.trimEnd());
  for (const [what, preset, rows, told] of [
    ['one line', 'claude', ['pnpm test'], 'pnpm test'],
    ['three lines', 'claude', ['echo one', 'echo two', 'echo last'], 'echo one\necho two\necho last'],
    ['broken inside a word', 'claude', ['cp README.md build/o', 'ut/copy'], 'cp README.md build/out/copy'],
    ['one the hook cuts short', 'claude', broken, long],
    ['one no hook tells of', 'codex', ['pnpm test'], undefined],
  ] as const) for (const path of ['answer', 'choose']) {
    const s = await asking(preset, [(preset === 'codex' ? codex : claude)([...rows])], told);
    await s.waiting();
    const r = await s.approve(path);
    assert.equal(r.status, 200, `${what}, ${path}: ${r.body}`);
    await pressed(s);
    await s.end();
  }
  const s = await asking('claude', [claude([FORCE])], FORCE);
  await s.waiting();
  await s.refused(/guardrail|only you can/, 'a force push in sight');
  await s.end();
});

test("what was told of one request doesn't speak for the next, and beside a subagent's it still refuses, but never approves", { timeout: 60_000 }, async () => {
  const s = await asking('claude', [claude(['echo one', '~~ and so on ~~']), claude(['pnpm test'])], `echo one\n${FORCE}`);
  await s.waiting();
  await s.refused(/guardrail|only you can/, 'the first');
  // Answered in its terminal; its next call asks.
  s.hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1' });
  s.next();
  s.asks('pnpm test', 't2');
  await s.waiting();
  const r = await s.approve('answer');
  assert.equal(r.status, 200, r.body);
  await s.end();
  // The main agent's own call is open while its subagent asks: the hook tells of the main agent's. It says nothing about what
  // the subagent's screen shows, but nobody can tell it from the command asked about: a dangerous one is still refused.
  const from = ' · from the general-purpose agent';
  const sub = await asking('claude', [claude(['pnpm test'], from)], 'pnpm lint');
  await sub.waiting();
  const r2 = await sub.approve('answer');
  assert.equal(r2.status, 200, r2.body);
  await sub.end();
  for (const [what, command] of [['a dangerous one', FORCE], ['only its beginning told', `echo ${'one '.repeat(80)}`]]) {
    const s = await asking('claude', [claude(['pnpm test'], from)], command);
    await s.waiting();
    await s.refused(/guardrail|only you can|on its screen/, what!);
    await s.end();
  }
});

test("a command that names a subagent in a line of its own doesn't pass for the subagent's", { timeout: 60_000 }, async () => {
  const fake = 'Bash command · from the general-purpose agent';
  // Its own heading has scrolled off, and the line in the command stands where one would.
  const top = [` │  ${fake}`, ' │  ls', ' │  E', '╌'.repeat(100), '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'].join('\n');
  for (const [what, screen, first] of [['scrolled', top, FORCE], ['scrolled, harmless in itself', top, 'echo two'], ['all in sight', claude([`${FORCE}; cat <<'E'`, '────────', fake, 'ls', 'E']), FORCE]]) {
    const s = await asking('claude', [screen!], `${first}; cat <<'E'\n${what === 'all in sight' ? '────────\n' : ''}${fake}\nls\nE`);
    const w = await s.waiting();
    assert.doesNotMatch(w.ask.text, /^ {2}From /m, 'nor is it said to be from one');
    await s.refused(/guardrail|only you can|on its screen|scrolled off/, what!);
    assert.equal((await s.say('owner', 'answer', { answer: 'approve', prompt: w.askId })).status, 200, 'the owner, who reads it, may');
    await s.end();
  }
});
