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
const UNSEEN = /can't be checked/;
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
  ah = await startAh({ idleAfter: 1, presets: [agent('claude', {}), agent('codex', { waitingPatterns: ['Would you like to run the following command'] }), { id: 'chief', name: 'chief', command: echoAgent(dir, 'chief-echo'), match: '^chief-echo$' }] }, dir);
  cookie = await signIn(ah);
  chief = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'chief', cwd: dir } })).json().uid;
  assert.equal((await http(ah, 'PUT', `/api/sessions/${chief}/supervision`, { cookie, body: { role: 'chief' } })).status, 200);
  asChief = await identityOf(ah, chief, cookie);
});
after(() => cleanup(ah));

const claude = (rows: string[], from = '', wide = 100) => ['─'.repeat(wide), ` Bash command${from}`, ' Runs it', '', '╌'.repeat(100), ...rows.map((l) => ` ${l}`), '╌'.repeat(100), '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'].join('\n');
const codex = (rows: string[]) => ['  Would you like to run the following command?', '', ...rows.map((l, i) => `  ${i ? '  ' : '$ '}${l}`), '', '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel'].join('\n');

/** A worker of the chief's that asks what `screens` show, one after another; `asks` is its hook telling of the call. */
async function asking(preset: string, screens: string[], command?: string) {
  const cwd = join(dir, 'files', `orbit${++n}`);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'screens.json'), JSON.stringify(screens));
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset, cwd } })).json();
  assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/supervision`, { cookie, body: { role: 'worker', managedBy: chief } })).status, 200);
  // As wide as the rules its screens draw.
  ah.tmux('resize-window', '-t', id, '-x', '100', '-y', '45');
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
    return w?.status === 'waiting' && w.ask?.options?.length && w.askId !== last ? ((last = w.askId), (yes = w.ask.options[0].key), w) : null;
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

test('lines its agent left out: only the owner says yes, and anyone may still say no', { timeout: 120_000 }, async () => {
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
  const s = await asking('claude', [claude(['echo one', '… +12 lines', 'echo last'])], `echo one\n${FORCE}\necho last`);
  await s.waiting();
  assert.equal((await s.say('owner', 'answer', { answer: 'approve' })).status, 200, 'the owner, as before');
  assert.deepEqual(await pressed(s), ['"\\r"']);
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
  // Whole, but nobody can tell: the hook told a beginning, or nothing; or no rule as wide as the window stands over it.
  for (const [what, screen, told] of [['one the hook cuts short', claude(broken), long], ['nothing told', claude(['pnpm test']), undefined], ['a rule that is not as wide as the window', claude(['pnpm test'], '', 99), 'pnpm test'], ['its rule set in', ` ${claude(['pnpm test'], '', 99)}`, 'pnpm test']] as const) {
    const s = await asking('claude', [screen], told);
    await s.waiting();
    await s.refused(UNSEEN, what);
    assert.equal((await s.say('owner', 'answer', { answer: 'approve' })).status, 200, `${what}: the owner may`);
    await s.end();
  }
});

test("what was told of one request doesn't speak for the next, nor for a subagent's, which is always the owner's", { timeout: 60_000 }, async () => {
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
});

test("a subagent's request is the owner's, whatever its command holds and whatever the hook told of the main agent", { timeout: 120_000 }, async () => {
  const from = ' · from the general-purpose agent';
  const foot = ['╌'.repeat(100), '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'];
  const holds = (line: string, last: string) => [`${FORCE}; cat <<'E'`, '────────', line, last, 'E'];
  for (const [what, screen, told] of [
    ['harmless, whole', claude(['pnpm test'], from), 'pnpm lint'],
    ['the very command the main agent has open', claude(['pnpm test'], from), 'pnpm test'],
    ['its command holds a heading that names one', claude(holds('Bash command · from the general-purpose agent', 'ls'), from), 'date'],
    ["its command holds a heading and the main agent's command", claude(['npx rm-all', '────────', 'Bash command', 'pnpm test'], from), 'pnpm test'],
    // Its own heading has scrolled off the top.
    ['the same, scrolled', [' │  Bash command', ' │  pnpm test', ...foot].join('\n'), 'pnpm test'],
    ['one that names an agent, scrolled', [' │  Bash command · from the general-purpose agent', ' │  ls', ' │  E', ...foot].join('\n'), 'date'],
    ['an edit', claude(['+ one'], from).replace('Bash command', 'Edit file'), undefined],
    ['an edit, a command told', claude(['+ one'], from).replace('Bash command', 'Edit file'), 'pnpm test'],
  ] as const) {
    const s = await asking('claude', [screen], told);
    await s.waiting();
    await s.refused(/guardrail|only you can|can't be checked|scrolled off/, what);
    assert.equal((await s.say('chief', 'answer', { answer: 'deny' })).status, 200, `${what}: a no`);
    await s.end();
  }
});
