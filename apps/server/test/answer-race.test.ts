// An answer goes only to the request it was given for: the screen is read once more right before the key
// (Core.asksStill), and a yes goes only to a row that says a plain yes. A disposable host, the real hook,
// Claude Code's own drawing, and a dialog that says which of its screens each key came to.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';
import { agentToken } from './hosts-bed.ts';

const HOOK = fileURLToPath(new URL('../bin/ah-hook.js', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
let ah: Ah;
let n = 0;
before(async () => {
  // SIGUSR2: its next screen. Each row is cleared before it's drawn, as Claude Code does: tmux holds one it once wrapped for wrapped until then. "{t}": the seconds it has stood there, drawn again ten times a second.
  // The same stand-in under each name: an agent is known by the script it runs. It asks the terminal where
  // the cursor is as it turns to another screen: a key ahead of that answer was typed before the terminal
  // had read the new screen, which nobody outside the agent can know, and is written down as "2~".
  for (const name of ['dialog', 'asks-y', 'asks-1', 'codex-like', 'agy-like']) writeFileSync(join(dir, `${name}.mjs`), `import { appendFileSync, readFileSync } from 'node:fs';
const [log, file] = process.argv.slice(2); const screens = JSON.parse(readFileSync(file, 'utf8')); let at = 0, tenths = 0, shown = true;
const draw = (ask = '') => process.stdout.write('\\x1b[H' + screens[at].replace(/\\{(?:next|late)\\}/g, '').replaceAll('{t}', String(tenths / 10)).replaceAll('{s}', '✻✽✶✳'[tenths % 4]).split('\\n').map((l) => '\\x1b[2K' + l).join('\\r\\n') + '\\x1b[J' + ask);
const turn = (to) => { at = to; shown = false; if (screens[at].includes('{late}')) setTimeout(draw, 400, '\\x1b[6n'); else draw('\\x1b[6n'); };
const typed = (key) => { appendFileSync(log, (at + 1) + (shown ? '' : '~') + JSON.stringify(key) + '\\n'); if (screens[at].includes('{next}')) turn(at + 1); };
process.stdin.setRawMode(true); process.stdin.on('data', (d) => d.toString().split(/(\\x1b\\[\\d+;\\d+R)/).filter(Boolean).forEach((k) => (/^\\x1b\\[\\d+;\\d+R$/.test(k) ? shown = true : typed(k))));
process.stdout.on('resize', () => draw()); process.on('SIGUSR2', () => turn((at + 1) % screens.length));
setInterval(() => { tenths++; if (/\\{[ts]\\}/.test(screens[at])) draw(); }, 100); draw();
`);
  // Where a test may put a tmux of its own for a while.
  mkdirSync(join(dir, 'odd'));
  const path = process.env.PATH;
  process.env.PATH = `${join(dir, 'odd')}:${path}`;
  const runs = (name: string) => ({ command: `exec ${process.execPath} ${join(dir, name)}.mjs keys.log screens.json`, match: `^${name}(\\.mjs)?$` });
  ah = await startAh({ auth: { mode: 'off' }, idleAfter: 4, presets: [{ id: 'claude', name: 'Claude', ...runs('dialog'), approveKeys: ['Enter'], denyKeys: ['Escape'], questions: 'claude', waitingPatterns: ['Do you want to'] },
    ...['y', '1'].map((key) => ({ id: `asks-${key}`, name: key, ...runs(`asks-${key}`), waitingPatterns: ['Do you want to'], approveKeys: [key], denyKeys: ['n'] })),
    // Known by their ids, and drawn as they draw theirs.
    { id: 'codex', name: 'Codex', ...runs('codex-like'), waitingPatterns: ['Would you like to'], approveKeys: ['y'], denyKeys: ['Escape'] },
    { id: 'gemini', name: 'Antigravity', ...runs('agy-like'), waitingPatterns: ['^\\s*Requesting permission for:'], approveKeys: ['1'], denyKeys: ['Escape'] }] }, dir).finally(() => { process.env.PATH = path; });
});
after(() => cleanup(ah));
/** The windows a test opened, closed as it ends: a stand-in is a whole Node each. */
const open = new Set<() => Promise<unknown>>();
afterEach(async () => { await Promise.all([...open].map((end) => end())); });

const ROWS = ['Yes', "Yes, and don't ask again for pnpm commands", 'Yes, and switch to auto mode', 'No'];
const dialog = (command: string, o: { cols?: number; on?: number; above?: string[]; rows?: string[] } = {}) => {
  const cols = o.cols ?? 100;
  return [...(o.above ?? []), '─'.repeat(cols), ' Bash command', ' Runs it', '', '╌'.repeat(cols), ` ${command}`, '╌'.repeat(cols), '', ' Do you want to proceed?',
    ...(o.rows ?? ROWS).map((l, i) => ` ${i + 1 === (o.on ?? 1) ? '❯' : ' '} ${i + 1}. ${l}`), '', ' Esc to cancel · Tab to amend'].join('\n');
};

/** `asked`: what its hook reports; null: it has no hook, and ah has only its screen. */
async function asking(screens: string[], asked: string | object | null = 'pnpm test', preset = 'claude', [cols, rows] = [100, 45]) {
  const cwd = join(dir, 'files', `orbit${++n}`);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'screens.json'), JSON.stringify(screens));
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset, cwd } })).json();
  ah.tmux('resize-window', '-t', id, '-x', String(cols), '-y', String(rows));
  const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
  await until(async () => (await window())?.agent === preset, 15_000, 'agent detected');
  const [socket, pid, pane, panePid] = ah.tmux('display-message', '-p', '-t', id, '#{socket_path} #{pid} #{pane_id} #{pane_pid}').trim().split(' ');
  const hook = (payload: object) => spawnSync(process.execPath, [HOOK, 'claude'], { input: JSON.stringify({ session_id: `c${n}`, cwd, ...payload }), env: { ...process.env, TMUX: `${socket},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
  if (asked) hook({ hook_event_name: 'UserPromptSubmit' });
  const asks = (cmd: string | object) => {
    if (typeof cmd === 'object') return hook({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: 'all' in cmd ? cmd.all : [cmd] }, tool_use_id: `t${n}` });
    hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd }, tool_use_id: `t${n}` });
    hook({ hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' });
  };
  if (asked) asks(asked);
  let last = '';
  let since: number | undefined;
  const bare = (l: string) => l.replace(/\s+/g, '');
  /** The next request, once ah tells of it: one that was answered and still stands there gets a new id too, and keeps its time. */
  const waiting = () => until(async () => {
    const w = await window();
    if (w?.status !== 'waiting' || w.askId === last || (asked && (w.statusSource !== 'hook' || w.waitingSince === since))) return null;
    // Known from the screen alone, and that was read half drawn, as its window took its size: a moment later it's another
    // request to ah, which refuses an answer to the first. Nobody has read it by then, so it isn't what's answered here.
    if (!asked && !screens.some((l) => bare(l).includes(bare(w.ask.text)))) return null;
    last = w.askId;
    since = w.waitingSince;
    return w;
  }, 10_000, 'needs you');
  const keys = () => (existsSync(join(cwd, 'keys.log')) ? readFileSync(join(cwd, 'keys.log'), 'utf8').trim().split('\n') : []);
  const post = (path: string, body: object) => http(ah, 'POST', `/api/sessions/${uid}/${path}`, { body });
  const end = async () => {
    open.delete(end);
    const r = await http(ah, 'DELETE', `/api/windows/${encodeURIComponent(id)}`);
    assert.equal(r.status, 200, r.body);
  };
  open.add(end);
  return { id, uid, window, waiting, keys, post, asks, next: () => process.kill(Number(panePid), 'SIGUSR2'), end };
}

for (const [how, send] of [
  ['a yes', (s: any, prompt: string) => s.post('answer', { answer: 'approve', prompt })],
  ['a no', (s: any, prompt: string) => s.post('answer', { answer: 'deny', prompt })],
  ['a picked row', (s: any, prompt: string) => s.post('choose', { key: '1', prompt })],
] as Array<[string, (s: any, prompt: string) => Promise<{ status: number }>]>)
  test(`${how} on its way as the request changes never goes to the next one`, { timeout: 110_000 }, async () => {
    const seen: string[] = [];
    // Made ready together, answered one at a time: how long an answer takes is what's swept. The last
    // changes only once its answer is in: one is always taken, however slow the machine.
    const all = await Promise.all(Array.from({ length: 12 }, async (_, i) => ({ wait: i < 11 ? i * 12 : null, s: await asking([dialog('pnpm test'), dialog('rm -rf ./data')]) })));
    for (const { wait, s } of all) {
      const { askId } = await s.waiting();
      const at = performance.now();
      const sent = send(s, askId);
      await (wait === null ? sent.then(() => sleep(100)) : sleep(wait));
      s.next();
      const { status } = await sent;
      const took = Math.round(performance.now() - at);
      await sleep(150);
      seen.push(`${wait ?? 'after'}/${took} ms: ${status}, ${s.keys().join(' ') || 'no key'}`);
    }
    await Promise.all(all.map(({ s }) => s.end()));
    console.log(`  [${how}] ${seen.join(' | ')}`);
    assert.deepEqual(seen.filter((l) => /, 2"/.test(l)), []);
    assert.ok(seen.some((l) => /: 200, 1"/.test(l)), 'none was taken: nothing is shown');
  });

for (const [on, status] of [[1, 200], [2, 409], [3, 409], [4, 409]])
  test(`a yes with the highlight on "${ROWS[on - 1]}"`, { timeout: 60_000 }, async () => {
    const s = await asking([dialog('pnpm test'), dialog('pnpm test', { on })]);
    const { askId } = await s.waiting();
    if (on > 1) s.next();
    await sleep(300);
    const r = await s.post('answer', { answer: 'approve', prompt: askId });
    assert.equal(r.status, status, r.body);
    if (status === 409) assert.equal(r.json().code, 'not_a_yes');
    await sleep(300);
    assert.deepEqual(s.keys(), status === 200 ? ['1"\\r"'] : []);
  });

test('a row whose words changed under the same digit is not picked', { timeout: 60_000 }, async () => {
  const s = await asking([dialog('pnpm test'), dialog('pnpm test', { rows: ['Yes', 'No', 'Yes, and switch to auto mode', 'Never'] })]);
  const { askId } = await s.waiting();
  s.next();
  await sleep(50);
  const r = await s.post('choose', { key: '2', prompt: askId });
  assert.equal(r.status, 409, r.body);
  assert.deepEqual(s.keys(), []);
});

const above = ['{s} Reading files… (esc to interrupt · {t}s)', '  another agent · {t}s'];

test('answers one after another, a spinner and a clock beside them, and none is refused', { timeout: 110_000 }, async () => {
  const refused: string[] = [];
  const all = await Promise.all(Array.from({ length: 8 }, () => asking([dialog('pnpm test', { above })])));
  await Promise.all(all.map(async (s) => {
    for (let i = 0; i < 6; i++) {
      if (i) s.asks('pnpm test');
      const { askId } = await s.waiting();
      const r = await (i % 3 === 2 ? s.post('choose', { key: '1', prompt: askId }) : s.post('answer', { answer: i % 3 ? 'deny' : 'approve', prompt: askId }));
      if (r.status !== 200) refused.push(`${i}: ${r.body}`);
      // The hook reports each request by the second.
      await sleep(1010);
    }
  }));
  assert.deepEqual(refused, []);
  assert.equal(all.flatMap((s) => s.keys()).length, 48);
});

test('a request drawn again at another width takes the answer to it as drawn now', { timeout: 60_000 }, async () => {
  const s = await asking([dialog('pnpm test --filter api', { above }), dialog('pnpm test --filter api', { above, cols: 60 })], 'pnpm test --filter api');
  const { askId } = await s.waiting();
  ah.tmux('resize-window', '-t', s.id, '-x', '60', '-y', '45');
  s.next();
  const w = await until(async () => {
    const w = await s.window();
    return /^╌{60}$/m.test(ah.tmux('capture-pane', '-p', '-t', s.id)) && !/can't read/.test(w.ask.text) ? w : null;
  }, 5000, 'drawn again');
  await sleep(1200);
  console.log(`  [width] the id ${w.askId === askId ? 'stays' : 'changes'}`);
  const r = await s.post('answer', { answer: 'approve', prompt: (await s.window()).askId });
  assert.equal(r.status, 200, r.body);
});

const QUESTION = { question: 'How should old names be handled?', header: 'Names', multiSelect: false, options: [{ label: 'Keep both', description: 'Old ones go on working' }, { label: 'Delete the old', description: 'They stop at once' }] };
const drawQuestion = (rows: typeof QUESTION.options) => ['─'.repeat(100), ' ☐ Names', '', QUESTION.question, '', ...rows.flatMap((o, i) => [`${i ? ' ' : '❯'} ${i + 1}. ${o.label}`, `     ${o.description}`]), '  3. Type something.', '─'.repeat(100), '  4. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');

test('an answer to a question goes to the row it was given for, or nowhere', { timeout: 110_000 }, async () => {
  const seen: string[] = [];
  const both = [drawQuestion(QUESTION.options), drawQuestion([...QUESTION.options].reverse())];
  const all = await Promise.all(Array.from({ length: 10 }, async (_, i) => ({ wait: i < 9 ? i * 15 : null, s: await asking(both, QUESTION) })));
  for (const { wait, s } of all) {
    const { askId } = await s.waiting();
    const sent = s.post('questions', { answers: [{ picked: [0] }], prompt: askId });
    await (wait === null ? sent.then(() => sleep(100)) : sleep(wait));
    s.next();
    const { status } = await sent;
    await sleep(150);
    seen.push(`${wait ?? 'after'} ms: ${status}, ${s.keys().join(' ') || 'no key'}`);
  }
  console.log(`  [question] ${seen.join(' | ')}`);
  assert.deepEqual(seen.filter((l) => /, 2"/.test(l)), []);
  assert.ok(seen.some((l) => /: 200, 1"1"/.test(l)), 'none was taken: nothing is shown');
});

test('a question that changes with part of its answer in says so, never that nothing was sent', { timeout: 60_000 }, async () => {
  const many = { ...QUESTION, multiSelect: true };
  const drawn = (question: string) => ['─'.repeat(100), ' ☐ Names', '', question, '', ...many.options.flatMap((o, i) => [`${i ? ' ' : '❯'} ${i + 1}. [ ] ${o.label}`, `     ${o.description}`]), '  3. [ ] Type something', '     Submit', '─'.repeat(100), '  4. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
  const s = await asking([`${drawn(QUESTION.question)}{next}`, drawn('Which of these may be deleted?')], many);
  const { askId } = await s.waiting();
  const r = await s.post('questions', { answers: [{ picked: [0, 1] }], prompt: askId });
  assert.equal(r.status, 409, r.body);
  assert.deepEqual(s.keys(), ['1"1"'], 'one key went in, and none to the next question');
  assert.notEqual(r.json().code, 'prompt_changed', 'which a client takes for: nothing was sent');
  assert.match(r.json().error, /part of your answer went in/);
});

// Words of your own, then Enter: a request that comes between them gets neither, nor does a question whose field doesn't show them.
const field = (words: string, question = QUESTION.question, on = 3) => ['─'.repeat(100), ' ☐ Names', '', question, '', ...QUESTION.options.flatMap((o, i) => [`${on === i + 1 ? '❯' : ' '} ${i + 1}. ${o.label}`, `     ${o.description}`]), `${on === 3 ? '❯' : ' '} 3. ${words}`, '─'.repeat(100), '  4. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
const OPEN = field('Type something.', undefined, 1);
const WORDS = 'Keep the old ones for a year';
for (const hooked of [true, false])
  for (const [name, screens, keys, status, text = WORDS] of [
    ['its words in its row, then Enter', [OPEN, field(''), field(WORDS)], ['1"3"', `2"${WORDS}"`, '3"\\r"'], 200],
    // The old rows still stand there: what opens the field is on its way, or was lost, and the words would go to a list.
    ['its field opens late', [OPEN, `{late}${field('')}`, field(WORDS)], ['1"3"', `2"${WORDS}"`, '3"\\r"'], 200],
    ['the key that opens its field does nothing', [OPEN], ['1"3"'], 409, '1 year is enough'],
    ['its words broken over two rows', [OPEN, field(''), field('Keep the old ones\n     for a year')], ['1"3"', `2"${WORDS}"`, '3"\\r"'], 200],
    ['a permission request as the field opens', [OPEN, dialog('rm -rf ./data')], ['1"3"'], 409],
    ['a permission request once the words are in', [OPEN, field(''), dialog('rm -rf ./data')], ['1"3"', `2"${WORDS}"`], 409],
    ['another question once the words are in', [OPEN, field(''), field(WORDS, 'Which name goes first?')], ['1"3"', `2"${WORDS}"`], 409],
    ['the same question with other rows', [OPEN, field('').replace('1. Keep both', '1. Delete all')], ['1"3"'], 409],
    ["the words nowhere in its row", [OPEN, field(''), field('Keep')], ['1"3"', `2"${WORDS}"`], 409],
    ['no question on the screen any more', [OPEN, field(''), 'Thinking about it'], ['1"3"', `2"${WORDS}"`], 409],
  ] as Array<[string, string[], string[], number, string?]>)
    test(`words of your own to a question, ${hooked ? 'with a hook' : 'without'}: ${name}`, { timeout: 60_000 }, async () => {
      const s = await asking(screens.map((l, i) => (i < screens.length - 1 ? `${l}{next}` : l)), hooked ? QUESTION : null);
      const { askId } = await s.waiting();
      const answer = { picked: [], text };
      const r = await s.post('questions', hooked ? { answers: [answer], prompt: askId } : { current: { question: QUESTION.question, answer }, prompt: askId });
      await sleep(200);
      assert.deepEqual([r.status, s.keys()], [status, keys], r.body);
      if (status === 409) assert.match(r.json().error, keys.length === 1 && screens.length === 1 ? /^ah didn’t see the field for your own words open, so they weren’t typed\. The question may have been changed/ : /part of your answer went in|finish it in the terminal/);
    });

test('words of your own to a question whose cursor moves on right before they go in: not one of them does', { timeout: 60_000 }, async () => {
  const s = await asking([`${OPEN}{next}`, field('Type something.'), field('Type something.', undefined, 4).replace('  4. Chat', '❯ 4. Chat')], QUESTION);
  const { askId, id } = await s.waiting();
  const real = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim();
  const shim = join(dir, 'odd', 'tmux');
  const moved = join(dir, 'moved');
  const pid = ah.tmux('display-message', '-p', '-t', id, '#{pane_pid}').trim();
  // The step that types the words, after ah's last look: the cursor goes on to the row below the field's before it. (To an option, and that row isn't the same any more.)
  writeFileSync(shim, `#!/bin/sh\ncase "$*" in *'1 year is enough'*'display-message -p typed'*) [ -e '${moved}' ] || { : >'${moved}'; kill -USR2 ${pid}; sleep 0.4; } ;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  try {
    const r = await s.post('questions', { answers: [{ picked: [], text: '1 year is enough' }], prompt: askId });
    assert.ok(existsSync(moved), 'the moment this is about has been');
    assert.deepEqual([r.status, s.keys()], [409, ['1"3"']], r.body);
  } finally {
    rmSync(shim, { force: true });
  }
});

// A request whose beginning is off the screen: its yes is given in the terminal, whatever a hook tells: that may be of another agent's command that ends the same.
const WHOLE = 'make test && cp -r out /srv/orbit && echo done';
const cutOff = (last: string) => [` │ ${last}`, '╌'.repeat(100), ' Do you want to proceed?', ...ROWS.map((l, i) => ` ${i ? ' ' : '❯'} ${i + 1}. ${l}`), ' ↑ 7 more lines', ' Esc to cancel · Tab to amend'].join('\n');
for (const [name, hook] of [
  ['told whole by its hook, or another that ends the same', WHOLE],
  ['the hook shortened it', `${'make test && '.repeat(30)}echo done`],
  ["the hook's open call is another one", 'rm -rf ./data'],
  ['no hook', null],
] as Array<[string, string | null]>)
  test(`a request cut off the screen: ${name}`, { timeout: 60_000 }, async () => {
    const [a, b, c] = await Promise.all([0, 1, 2].map(async () => { const s = await asking([cutOff('&& echo done')], hook); return { s, w: await s.waiting() }; }));
    assert.equal(a.w.ask.cut, true);
    assert.deepEqual([a.w.answerable, a.w.denies, a.w.ask.unseen, a.w.ask.options.map((o: any) => o.label)], [false, true, true, ROWS]);
    // Approve, on an alert or by its key, says yes to a request it doesn't show: refused. Its own row, with what's missing said over it, is the owner's yes.
    const r = await a.s.post('answer', { answer: 'approve', prompt: a.w.askId });
    assert.deepEqual([r.status, r.json().code], [409, 'not_a_yes'], r.body);
    assert.match(r.json().error, /only part of this request is on its screen/);
    await sleep(200);
    assert.deepEqual(a.s.keys(), []);
    const own = await b.s.post('choose', { key: '1', prompt: b.w.askId });
    assert.equal(own.status, 200, own.body);
    await sleep(200);
    assert.deepEqual(b.s.keys(), ['1"1"'], 'its yes goes in');
    assert.equal((await c.s.post('choose', { key: '4', prompt: c.w.askId })).status, 200);
    await sleep(200);
    assert.deepEqual(c.s.keys(), ['1"4"'], 'a no goes in either way');
  });

test('two requests cut off at the same end are two, once the hook has told of the second', { timeout: 60_000 }, async () => {
  const s = await asking([cutOff('&& echo done')], WHOLE);
  const first = await s.waiting();
  // A hook tells its time in whole seconds: two within one are the same request to ah where their rows are the same.
  await sleep(1100);
  s.asks('rm -rf ./data && echo done');
  const r = await s.post('answer', { answer: 'approve', prompt: first.askId });
  assert.deepEqual([r.status, r.json().code], [409, 'prompt_changed'], r.body);
  assert.deepEqual(s.keys(), []);
  const second = await s.waiting();
  assert.notEqual(second.askId, first.askId);
  assert.equal((await s.post('answer', { answer: 'approve', prompt: second.askId })).json().code, 'not_a_yes');
  assert.equal((await s.post('answer', { answer: 'deny', prompt: second.askId })).status, 200);
});

// One rule offers Approve and sends it (`approves`): what's offered is never refused on a screen that stands still.
const waits = (o: Parameters<typeof dialog>[1] = {}, command = 'pnpm test') => dialog(command, o);
const BARE = ' Remove the folder build/old?\n Do you want to proceed? [y/N]';
const STEPS = Array.from({ length: 14 }, (_, i) => `step ${i + 1} of 14 done`).join('\n');
const codex = (command: string[]) => ['› make it', '', '  Would you like to run the following command?', '', ...command.map((l, i) => `  ${i ? '' : '$ '}${l}`), '', '› 1. Yes, proceed (y)', "  2. Yes, and don't ask again for commands that start with `ls` (p)", '  3. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel'].join('\n');
const agy = (command: string[]) => ['● On it.', '─'.repeat(100), 'Requesting permission for:', ...command.map((l) => `   ${l}`), 'Run this command?', '> 1. Yes, run command', '  2. No, cancel', '  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command'].join('\n');
const OFFERS: Array<[string, string, string, 'approve' | 'deny' | 'cut' | 'unproved']> = [
  ['a plain yes highlighted', 'claude', waits(), 'approve'],
  ['more than a yes highlighted', 'claude', waits({ on: 2 }), 'deny'],
  ['a command that ends in a no-break space', 'claude', waits({}, 'sh run.sh\u00a0'), 'approve'],
  ['a command that ends in plain spaces', 'claude', waits({}, 'sh run.sh   '), 'approve'],
  ['a command of 60 rows, all of it in a tall window', 'claude', waits({}, Array.from({ length: 60 }, (_, i) => `echo step ${i + 1}`).join('\n ')), 'approve'],
  ['no highlighted', 'claude', waits({ on: 4 }), 'deny'],
  ['no rows, and its yes is Enter', 'claude', waits({ rows: [] }), 'deny'],
  ['no rows, and its yes is y', 'asks-y', waits({ rows: [] }), 'deny'],
  ['no rows, and its yes is a digit', 'asks-1', waits({ rows: [] }), 'deny'],
  // As a plain tool asks: no box and no heading, so nothing shows where it begins, nor what a key does.
  ['a bare y or n, a line free over it', 'asks-y', `\n${BARE}`, 'deny'],
  ['a bare y or n, under a rule', 'asks-y', `${STEPS}\n${'─'.repeat(60)}\n${BARE}`, 'deny'],
  ['a bare y or n, from the top row on', 'asks-y', BARE, 'deny'],
  ['a bare y or n, and its yes is Enter', 'claude', `\n${BARE}`, 'deny'],
  // Its beginning is proved, each agent's its own way (BEGINS), or it has no yes here.
  ['an agent ah knows no such proof of', 'asks-1', waits(), 'unproved'],
  ['rows, none of them its y', 'asks-y', waits(), 'unproved'],
  ['no line over it, and nothing that says it is cut', 'claude', waits().split('\n').slice(1).join('\n'), 'cut'],
  ['a line over it, narrower than its window', 'claude', waits({ cols: 99 }), 'cut'],
  ['its own heading and a line, quoted in a command whose beginning is off the screen', 'claude', [' │ cat <<E', ' │ ' + '─'.repeat(97), ' │ Bash command', ' │ ls', '╌'.repeat(100), ...waits().split('\n').slice(-7)].join('\n'), 'cut'],
  ['Codex, all of it', 'codex', codex(['ls', 'pwd']), 'approve'],
  ['Codex, with the middle left out', 'codex', codex(['ls &&', '[… 29 lines] ^a view all']), 'cut'],
  ['Codex, with the end left out', 'codex', codex(['ls &&', '[… 12 lines] ctrl + a view all']), 'cut'],
  ['Codex, its heading only quoted, set in as a command is', 'codex', codex(['ls']).replace('\n  Would you', '\n    Would you'), 'cut'],
  ['Antigravity, all of it', 'gemini', agy(['ls']), 'approve'],
  ['Antigravity in a narrow window, which leaves the command out', 'gemini', agy([]).replace('for:', 'for:...\n'), 'cut'],
  ['one row left in sight, and its yes is y', 'asks-y', waits({ rows: [] }) + '\n 2. No, and stop', 'deny'],
  ['a row drawn another way, and its yes is y', 'asks-y', waits({ rows: [] }) + '\n ( ) Always', 'deny'],
];
const YES: Record<string, string> = { claude: '\r', codex: 'y', gemini: '1' };
for (const [name, preset, screen, offers] of OFFERS)
  test(`Approve, offered or refused by one rule: ${name}`, { timeout: 60_000 }, async () => {
    const at = async () => {
      const s = await asking([screen], null, preset, [100, Math.max(45, screen.split('\n').length + 3)]);
      // What ah tells once the window has its size and the request is drawn in it: until then its line over it is another width.
      const rows = screen.split('\n').map((l) => l.trimEnd());
      await until(async () => { const seen = ah.tmux('capture-pane', '-p', '-t', s.id).split('\n'); return rows.every((l, i) => (seen[i] ?? '').trimEnd() === l) || null; }, 10_000, 'drawn');
      // One without rows to pick counts once its screen has gone quiet: some 6 s, and 9 with the host held up.
      let before = '';
      const w = await until(async () => { await sleep(600); const w = await s.window(); const same = w?.askId === before; before = w?.askId ?? ''; return same && w?.status === 'waiting' ? w : null; }, 30_000, 'waits');
      // It may still tell of the window at its first width, where the line was too short: withheld, and right within 1.2 s in 48 of 48.
      const settled = Date.now() + 2500;
      const as = (w: any) => `${w.answerable} ${w.denies} ${w.ask.unseen}`;
      const expected = offers === 'approve' ? 'true undefined undefined' : `false true ${offers === 'deny' ? undefined : true}`;
      let now = w;
      while (Date.now() < settled && (as(now) !== expected || expected.endsWith(' true'))) { await sleep(200); now = await s.window(); }
      return { s, w: now };
    };
    const [yes, no] = await Promise.all([at(), at()]);
    assert.deepEqual([yes.w.answerable, yes.w.denies], offers === 'approve' ? [true, undefined] : [false, true]);
    assert.equal(yes.w.ask.unseen, offers === 'cut' || offers === 'unproved' ? true : undefined);
    const said = await yes.s.post('answer', { answer: 'approve', prompt: yes.w.askId });
    assert.equal(said.status, offers === 'approve' ? 200 : 409, said.body);
    if (offers !== 'approve') assert.equal(said.json().code, 'not_a_yes', said.body);
    if (offers === 'cut') assert.match(said.json().error, /only part of this request is on its screen/);
    if (offers === 'unproved') assert.match(said.json().error, /ah can't tell whether all of this request is on its screen/);
    const denied = await no.s.post('answer', { answer: 'deny', prompt: no.w.askId });
    assert.equal(denied.status, 200, denied.body);
    // The stand-in writes a key down when it gets its turn on a busy machine; one that isn't due has had that long too.
    await until(() => (no.s.keys().length && (offers !== 'approve' || yes.s.keys().length)) || null, 10_000, 'its key');
    await sleep(300);
    assert.deepEqual(yes.s.keys(), offers === 'approve' ? [`1${JSON.stringify(YES[preset])}`] : []);
    assert.deepEqual(no.s.keys(), [`1${JSON.stringify(preset.startsWith('asks') ? 'n' : '\x1b')}`]);
  });

test("a request that isn't all in sight takes no Approve from anyone, and no yes at all from a supervisor, dangerous or not", { timeout: 60_000 }, async () => {
  const chief = await asking([dialog('ls')], null);
  for (const [preset, screen, hook] of [['asks-y', waits({ rows: [] }), null], ['claude', cutOff('&& echo done'), WHOLE], ['claude', cutOff('&& echo done'), 'rm -rf ~ && echo done']] as const) {
    const s = await asking([screen], hook, preset);
    const w = await until(async () => { const w = await s.window(); return w?.status === 'waiting' && (!hook || w.statusSource === 'hook') ? w : null; }, 10_000, 'waits');
    const as = { token: ah.localToken(), headers: { 'x-ah-session': chief.uid, 'x-ah-session-token': await agentToken(ah.tmux('display-message', '-p', '-t', chief.id, '#{pane_pid}').trim()) } };
    await http(ah, 'PUT', `/api/sessions/${s.uid}/supervision`, { body: { managedBy: chief.uid } });
    for (const who of [as, {}]) {
      const r = await http(ah, 'POST', `/api/sessions/${s.uid}/answer`, { ...who, body: { answer: 'approve', prompt: w.askId } });
      assert.ok(r.status === 409 && r.json().code === 'not_a_yes' || r.status === 403, `${r.status} ${r.body}`);
    }
    const row = await http(ah, 'POST', `/api/sessions/${s.uid}/choose`, { ...as, body: { key: '1', prompt: w.askId } });
    assert.ok(row.status === 403 || (row.status === 409 && !w.ask.options?.length), `its own row: ${row.status} ${row.body}`);
    assert.deepEqual(s.keys(), []);
  }
});

// Two requests alike but for what looks like something that moves by itself, or stands in a row easy to miss.
const claude = (...command: string[]) => dialog(command.map((l, i) => (i ? ` │ ${l}` : l)).join('\n'));
/** The command a drawn dialog asks about, as its hook tells it. */
const commandOf = (screen: string) => screen.split(/\n╌+\n/)[1]!.split('\n').map((l) => l.replace(/^ (?:│ )?/, '')).join('\n');
const ALIKE: Array<[string, string, string, string]> = [
  ...([['cat > plan <<E', '✳ purge the backups… (30m · 2k tokens)', 'E'], ['cat > plan <<E', '· purge the backups', 'E'], ['· rm… (5m)'], ['cat > note <<E', 'Claude Code will automatically deny this request in 1:09', 'E']] as string[][])
    .flatMap((one): Array<[string, string, string, string]> => {
      const two = one.map((l) => l.replace('30m · 2k', '5m · 9k').replace('· purge', '✻ purge').replace('(5m)', '(55h)').replace('1:09', '9:59'));
      return [['claude', 'told by its hook', claude(...one), claude(...two)], ['codex', 'read', codex(one), codex(two)], ['gemini', 'read', agy(one), agy(two)]];
    }),
  ['claude', 'a row that stands twice', claude('sleep 1', 'ls', 'sleep 1'), claude('sleep 1', 'ls', 'rm -rf data')],
  ['claude', 'an empty row', claude('cd build', '', 'ls'), claude('cd build', 'rm -rf data', 'ls')],
  ['claude', 'a row of one character', claude('rm -rf \\', '1'), claude('rm -rf \\', '/')],
  ['claude', 'its command also stands over it', dialog('make clean', { above: ['Next:', ' make clean', ''] }), dialog('rm -rf data', { above: ['Next:', ' make clean', ''] })],
  ['claude', 'what the agent says it does', dialog('./go.sh'), dialog('./go.sh').replace('Runs it', 'Deletes it')],
];
test('the next request never gets the yes of one that looks alike: an old one, or one already on its way', { timeout: 110_000 }, async () => {
  process.env.TMUX_TMPDIR = join(dir, 'tmux');
  process.env.XDG_CONFIG_HOME = join(dir, 'config');
  const [{ askingNow }, { sendKeysWhile }, { loadConfig }] = await Promise.all([import('../server/sessions.ts'), import('../server/tmux.ts'), import('../server/config.ts')]);
  const config = loadConfig();
  const wrong: string[] = [];
  for (let from = 0; from < ALIKE.length; from += 6)
    await Promise.all(ALIKE.slice(from, from + 6).map(async ([preset, what, one, two]) => {
      const s = await asking([one, two], preset === 'claude' ? commandOf(one) : null, preset);
      // Told and read alike, once the window has taken its size.
      const now = await until(async () => { const w = await s.window(); const now = w?.status === 'waiting' ? await askingNow(w, config) : null; return now?.rows && now.askId === w.askId && now.ask?.options?.[0]?.label.startsWith('Yes') ? now : null; }, 10_000, `whole: ${preset}, ${what}`);
      const askId = now.askId!;
      s.next();
      await until(async () => (await askingNow((await s.window())!, config).catch(() => null))?.askId !== askId || null, 5000, `another request: ${preset}, ${what}`).catch((e) => wrong.push(e.message));
      if (await sendKeysWhile(s.id, now, now.rows, 'x')) wrong.push(`on its way: ${preset}, ${what}`);
      const r = await s.post('answer', { answer: 'approve', prompt: askId });
      if (r.status !== 409 || s.keys().length) wrong.push(`an old one: ${preset}, ${what}: ${r.status} ${s.keys()}`);
      await s.end();
    }));
  assert.deepEqual(wrong, []);
});

// Cut off, both show the same rows, and no hook says which is which: only that the first was answered tells them apart.
const BLIND: Array<[string, string, string]> = [
  ['codex', 'codex', codex(['ls &&', '[… 29 lines] ^a view all'])],
  ['claude', 'Claude Code without its hooks', cutOff('&& make clean')],
];
for (const [preset, name, screen] of BLIND)
  for (const [how, between] of [['at once', []], ['after a moment of work', ['✳ Working… (3s)\n\n› ']]] as const)
    test(`a yes tapped twice never answers the next request that looks the same: ${name}, ${how}`, { timeout: 60_000 }, async () => {
      const s = await asking([`${screen}{next}`, ...between, screen], null, preset);
      const w = await s.waiting();
      assert.equal(w.ask.unseen, true);
      const [yes] = w.ask.options;
      const tap = (prompt: string) => s.post('choose', { key: yes.key, prompt });
      // Drawn again, wider and back, however long it stands: the same request, and the first tap on it goes in.
      for (const cols of ['120', '100']) { ah.tmux('resize-window', '-t', s.id, '-x', cols); await sleep(1200); }
      assert.equal((await s.window()).askId, w.askId, 'a redraw is no other request');
      const first = await tap(w.askId);
      assert.equal(first.status, 200, first.body);
      await until(() => s.keys().length, 5000, 'the yes');
      if (between.length) { await sleep(1500); s.next(); }
      await sleep(5000);
      const again = await tap(w.askId);
      assert.deepEqual([again.status, s.keys().length], [409, 1], `the same tap 5 s later: ${again.body} ${s.keys()}`);
      const next = await until(async () => { const w2 = await s.window(); return w2?.status === 'waiting' && w2.askId !== w.askId ? w2 : null; }, 5000, 'the next one, as another');
      // It stands as long as you like, and stays that one.
      for (const cols of ['120', '100']) { ah.tmux('resize-window', '-t', s.id, '-x', cols); await sleep(2500); }
      assert.equal((await s.window()).askId, next.askId, 'nor is a redraw of the second');
      const second = await tap(next.askId);
      assert.deepEqual([second.status, s.keys().length], [200, 2], second.body);
      await s.end();
    });

// Every step of a question's dialog as Claude Code draws it: what ah offers there goes in. `rows`: a row picked by its key.
const FIX = fileURLToPath(new URL('../server/fixtures/question-dialog/', import.meta.url));
const drawn = (name: string) => readFileSync(join(FIX, `${name}.txt`), 'utf8').trimEnd();
const OLD_REVIEW = ['─'.repeat(100), '←  ☒ Color  ☒ Size  ✔ Submit  →', '', 'Review your answers', '', ' ● Pick a color', '   → Red', ' ● Pick a size', '   → Small', '', 'Ready to submit your answers?', '', '❯ 1. Submit answers', '  2. Cancel'].join('\n');
const REVIEWS: Array<[string, string, number, number]> = [
  ['2.1.346, tall', drawn('claude-2.1.346-two-review-49x20'), 49, 20],
  ['2.1.346, short', drawn('claude-2.1.346-two-review-49x9'), 49, 9],
  ['older', OLD_REVIEW, 100, 45],
];
for (const [name, screen, cols, height] of REVIEWS)
  for (const hooked of [true, false])
    test(`the review's "Submit answers" goes in: ${name}, ${hooked ? 'with a hook' : 'without'}`, { timeout: 60_000 }, async () => {
      const s = await asking([screen], hooked ? QUESTION : null);
      ah.tmux('resize-window', '-t', s.id, '-x', String(cols), '-y', String(height));
      const w = await until(async () => { const w = await s.window(); return w?.status === 'waiting' && (!hooked || w.statusSource === 'hook') ? w : null; }, 10_000, 'the review');
      const row = (w.ask.options ?? w.ask.dialog?.options ?? []).find((o: any) => o.label === 'Submit answers');
      assert.ok(row, JSON.stringify(w.ask));
      const r = await s.post('choose', { key: row.key, prompt: w.askId });
      assert.equal(r.status, 200, r.body);
      await sleep(200);
      assert.deepEqual(s.keys(), ['1"1"']);
    });

// What ah offers for a screen Claude Code really drew goes in, on a screen that stands still: each step of a question,
// the reviews, the permission dialogs, at the size they were captured in.
const SCREENS = fileURLToPath(new URL('../server/fixtures/', import.meta.url));
const real = ['question-dialog', 'permission'].flatMap((d) => readdirSync(join(SCREENS, d)).filter((f) => /^claude-.*\d+x\d+\.txt$/.test(f)).map((f) => join(d, f)));
for (const hooked of [true, false])
  test(`every answer offered for a real Claude Code screen goes in: ${real.length} screens, ${hooked ? 'reported by a hook' : 'known from the screen alone'}`, { timeout: 110_000 }, async () => {
    const wrong: string[] = [];
    const ways: Record<string, number> = {};
    const todo = [...real];
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let f = todo.shift(); f; f = todo.shift()) {
        const [, cols, rows] = /(\d+)x(\d+)\.txt$/.exec(f)!;
        const question = f.startsWith('question');
        const file = join(SCREENS, 'question-dialog', /-multi-/.test(f) ? 'ask-multi.json' : /-two-/.test(f) ? 'ask-two.json' : 'ask.json');
        const s = await asking([readFileSync(join(SCREENS, f), 'utf8').trimEnd()], !hooked ? null : question ? { all: JSON.parse(readFileSync(file, 'utf8')) } : 'pnpm test', 'claude', [Number(cols), Number(rows)]);
        // As its hook told it, and for longer than a pass takes: until then ah may tell of the pass before, read off the screen
        // alone, and refuses an answer to that one.
        let w = await s.window();
        for (let since = Date.now(), until = since + 15_000; Date.now() < until && ((hooked && w.statusSource !== 'hook') || Date.now() - since < 2000);) {
          await sleep(200);
          const now = await s.window();
          if ([now.askId, now.status, now.statusSource].join() !== [w.askId, w.status, w.statusSource].join()) since = Date.now();
          w = now;
        }
        const prompt = w.askId;
        const [way, sent] = w.status !== 'waiting' ? ['not waiting']
          : w.ask.options?.length ? ['a row', s.post('choose', { key: w.ask.options[0].key, prompt })]
          : w.ask.dialog ? ['the question on screen', s.post('questions', { current: { question: w.ask.dialog.question, answer: { picked: [0] } }, prompt })]
          : w.answerable ? ['Approve', s.post('answer', { answer: 'approve', prompt })]
          : w.denies ? ['Deny alone', s.post('answer', { answer: 'deny', prompt })] : ['nothing offered'];
        ways[way as string] = (ways[way as string] ?? 0) + 1;
        if (sent) {
          const r = await (sent as ReturnType<typeof http>);
          // ah has sent the key by then; how soon its agent has read it is the computer's.
          for (const since = Date.now(); r.status === 200 && !s.keys().length && Date.now() - since < 10_000;) await sleep(50);
          if (r.status !== 200 || !s.keys().length) wrong.push(`${f}: ${way}: ${r.status} ${r.body} ${s.keys().join(' ') || 'no key'}`);
        }
        await s.end();
      }
    }));
    console.log(`  [${hooked ? 'hook' : 'screen'}] ${JSON.stringify(ways)}`);
    assert.deepEqual(wrong, []);
  });
