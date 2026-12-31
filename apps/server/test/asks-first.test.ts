// A list stands on Claude Code's screen that no hook speaks of (it asks how to go on with an old conversation), and a
// message waits for that session. ah took it for idle: every few seconds it went to type the message, said "working",
// found the list and took it back: about 1,000 times in under two hours, and the session jumped up and down every list.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PRESETS } from '../server/config.ts';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/asks-first.js', import.meta.url));
const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));

/** Claude Code 2.1.358's, as it goes on with a long conversation of hours ago. */
const RESUME = {
  asks: ['This session is 4h 15m old and 332.3k tokens.', '', 'Resuming the full session uses a lot of your usage limits. Resuming from a', 'summary uses less.', ''],
  rows: ['Resume from summary (instant, recommended)', 'Resume full session as-is', "Don't ask again"],
  foot: 'enter to confirm · esc to cancel',
};
/** Claude Code's, before switching model mid-conversation. */
const SWITCH = {
  asks: ['Switch model?', 'Your next response will be slower and use more tokens', '', 'This conversation is cached for the current model. Switching to Fable 5.2 means the full history gets re-read.', ''],
  rows: ['Yes, switch to Fable 5.2', 'No, go back'],
  foot: 'enter to confirm · esc to cancel',
};
/** One ah has never heard of. */
const UNKNOWN = { asks: ['Orbit has a new home for its notes.', ''], rows: ['Move them now', 'Keep them here'], foot: 'enter to go on' };

let ah: Ah;
before(async () => {
  // An agent of your own goes by a name of its own.
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  symlinkSync(process.execPath, join(dir, 'atlas-agent'));
  const claude = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
  ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ ...claude, command: `exec ${process.execPath} ${fixture}`, match: '^node$', catalog: undefined }, { id: 'atlas', name: 'Atlas', command: `exec ${dir}/atlas-agent ${fixture}`, match: '^atlas-agent$' }],
  }, dir);
});
after(() => cleanup(ah));

const view = async (uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
const queue = async (uid: string) => (await http(ah, 'GET', `/api/sessions/${uid}/queue?unsent=1`)).json();
const send = async (uid: string, text: string) => (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json();
const cli = (...args: string[]) =>
  new Promise<{ code: number; out: string }>((resolve) =>
    execFile(process.execPath, [CLI, ...args], { env: { ...ah.env, AH_PORT: String(ah.port), AH_SESSION_UID: '', AH_SESSION_TOKEN: '' } }, (err, stdout, stderr) => resolve({ code: err ? Number(err.code) || 1 : 0, out: stdout + stderr })));

let made = 0;
async function open(asks: Record<string, unknown>, up = 'enter to', headers: Record<string, string> = {}) {
  const cwd = join(ah.dir, 'files', `orbit-${++made}`);
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'asks.json'), JSON.stringify(asks));
  const res = await http(ah, 'POST', '/api/windows', { body: { preset: asks.preset ?? 'claude', cwd }, headers });
  assert.equal(res.status, 201, res.body);
  const { id, uid } = res.json();
  await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes(up), 20_000, 'its list is up');
  const keys = () => (existsSync(join(cwd, 'keys.log')) ? readFileSync(join(cwd, 'keys.log'), 'utf8').trim().split('\n') : []);
  return { id, uid, cwd, keys, picked: () => keys().filter((l) => l.startsWith('PICKED:')).map((l) => l.slice(7)) };
}

/** Each status and hold pages are told of a session, as they change, until the returned function is called. */
function watch(uid: string): () => string[] {
  const seen: string[] = [];
  let buf = '';
  const req = request({ host: '127.0.0.1', port: ah.port, path: '/api/events', headers: { host: `localhost:${ah.port}` } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) {
        const data = /^data: (.*)$/m.exec(buf.slice(0, i))?.[1];
        const w = data && JSON.parse(data).windows?.find((x: any) => x.uid === uid);
        const now = w && `${w.status}${w.queueHeld ? ` · ${w.queueHeld.reason}` : ''}`;
        if (now && seen.at(-1) !== now) seen.push(now);
      }
    });
  });
  req.on('error', () => {});
  req.end();
  return () => (req.destroy(), seen);
}
const gone = (uid: string) => until(async () => (await queue(uid)).length === 0 && !(await view(uid)).delivering, 25_000, 'the message went in');
const got = (s: { id: string }, text: string) => until(() => ah.tmux('capture-pane', '-p', '-J', '-t', s.id).includes(`Got: ${text}`), 15_000, 'answered');

/** Lists as agents draw them, each in Claude Code's window and in that of an agent of your own, whose hooks (none) say nothing. */
const LISTS: Record<string, Record<string, unknown>> = {
  'numbers, a hook that spoke': {},
  'arrows, a hook that spoke': { plain: true, foot: 'enter to confirm · esc to cancel' },
  'numbers, no hook yet': { hook: false, foot: '[q] leave' },
  'numbers, no foot, no hook yet': { hook: false, foot: '' },
  'arrows, no hook yet': { hook: false, plain: true, foot: '[q] leave' },
  'arrows, a foot of its own': { plain: true, foot: '[space] pick  [q] leave' },
  'numbers, an agent of your own': { preset: 'atlas', hook: false, foot: '[q] leave' },
  'arrows, an agent of your own': { preset: 'atlas', hook: false, plain: true, marks: '▸ ', foot: '[q] leave' },
  'circles, an agent of your own': { preset: 'atlas', hook: false, plain: true, marks: '◉○', foot: '[space] pick  [q] leave' },
};
test("a list ah doesn't know: the message waits for it, nothing is typed into it, and the session never reads as working", { timeout: 90_000 }, async () => {
  await Promise.all(
    Object.entries(LISTS).map(async ([what, more]) => {
      const s = await open({ ...UNKNOWN, ...more }, UNKNOWN.rows[1]);
      // Past the time a new agent is given to start.
      await sleep(8000);
      await until(async () => ['idle', 'attention'].includes((await view(s.uid))?.status), 15_000, `${what}: idle`);
      const since = ah.log().length;
      const done = watch(s.uid);
      assert.equal((await send(s.uid, 'Add a test for it')).outcome, 'queued', what);
      await sleep(20_000);
      const seen = done();
      assert.ok(seen.length, what);
      assert.deepEqual(seen.filter((x) => x.startsWith('busy')), [], `${what}: never working: ${seen.join(', ')}`);
      assert.equal(ah.log().slice(since).split(`queue delivery to ${s.id} `).length - 1, 0, `${what}: nor tried while it stands there`);
      assert.deepEqual(s.keys(), [], `${what}: nothing typed into it`);
      assert.equal((await view(s.uid)).queueHeld?.reason, 'terminal', what);
      const [item] = await queue(s.uid);
      if (what === 'numbers, a hook that spoke' || what === 'numbers, an agent of your own') {
        // Send now says so at once, and the message stays what it was.
        const again = watch(s.uid);
        const now = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${item.id}/send-now`);
        assert.equal(now.json().code, 'answer_in_terminal', `${what}: ${now.body}`);
        assert.match(now.json().error, /asking something ah can’t show here: answer it in the terminal first/, what);
        await sleep(3000);
        assert.deepEqual(again().filter((x) => x.startsWith('busy')), [], `${what}: nor by Send now`);
        assert.deepEqual((await queue(s.uid)).map((q: any) => q.id), [item.id], what);
      }
      // Answered in its terminal: the message goes in, once.
      ah.tmux('send-keys', '-t', s.id, 'Enter');
      await gone(s.uid);
      await got(s, 'Add a test for it');
      // Told at the end of the pass that typed it.
      await until(async () => (await view(s.uid)).queueHeld === null, 10_000, `${what}: held no more`);
      assert.deepEqual(s.picked(), [UNKNOWN.rows[0]], what);
      assert.equal(s.keys().filter((k) => k.includes('Add a test for it')).length, 1, `${what}: once`);
    }),
  );
});

test('Claude reports idle with its message box covered: even Send Now leaves both messages queued without typing', { timeout: 60_000 }, async () => {
  const s = await open({ ...UNKNOWN, boxless: ['Showing detailed transcript'] }, 'Showing detailed transcript');
  await until(async () => ['idle', 'attention'].includes((await view(s.uid))?.status), 15_000, 'idle');
  const first = await send(s.uid, 'Check the usage report');
  const second = await send(s.uid, 'Then the tests');
  assert.deepEqual([first.outcome, second.outcome], ['queued', 'queued']);
  await until(async () => (await view(s.uid))?.queueHeld?.reason === 'covered', 15_000, 'waits for the box');
  const now = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${second.queueId}/send-now`);
  assert.equal(now.status, 409, now.body);
  assert.match(now.json().error, /message stays queued/);
  assert.deepEqual((await queue(s.uid)).map((q: any) => [q.id, !!q.unsent]), [[first.queueId, false], [second.queueId, false]]);
  assert.deepEqual(s.keys(), []);
});

test('two messages wait while a view covers the box, and once it is closed both go in, once and in order; a status line of numbers covers nothing', { timeout: 60_000 }, async () => {
  const s = await open({ over: ['  Settings  Status  Config  Usage', '', '  Current session', '  ████ 12% used', '', '  Esc to close'], under: ['  1. main  2. review'] }, 'Esc to close');
  await until(async () => ['idle', 'attention'].includes((await view(s.uid))?.status), 15_000, 'idle');
  for (const text of ['Check the usage report', 'Then the tests']) assert.equal((await send(s.uid, text)).outcome, 'queued');
  await until(async () => (await view(s.uid))?.queueHeld?.reason === 'covered', 15_000, 'waits for the box');
  // Several looks later still nothing typed.
  await sleep(4000);
  assert.deepEqual(s.keys(), []);
  ah.tmux('send-keys', '-t', s.id, 'Escape');
  await until(async () => (await queue(s.uid)).length === 0 && !(await view(s.uid))?.queued, 25_000, 'both are in');
  await until(() => ah.tmux('capture-pane', '-p', '-t', s.id).includes('Got: Then the tests'), 10_000, 'answered');
  const said = ah.tmux('capture-pane', '-p', '-t', s.id).split('\n').filter((l) => /^❯ \S/.test(l)).slice(1);
  assert.deepEqual(said, ['❯ Check the usage report', '❯ Then the tests']);
});

test("a screen ah has never seen, neither a box nor a view: the message waits a minute at the most and goes in, once; Send Now goes at once", { timeout: 150_000 }, async () => {
  const strange = { ...UNKNOWN, boxless: ['  orbit: ready', '  »'] };
  const [s, now] = [await open(strange, 'orbit: ready'), await open(strange, 'orbit: ready')];
  for (const x of [s, now]) await until(async () => ['idle', 'attention'].includes((await view(x.uid))?.status), 15_000, 'idle');
  const from = Date.now();
  assert.equal((await send(s.uid, 'Check the usage report')).outcome, 'queued');
  const q = await send(now.uid, 'Then the tests');
  await until(async () => (await view(s.uid))?.queueHeld?.reason === 'unread', 15_000, 'says why it waits');
  const sent = await http(ah, 'POST', `/api/sessions/${now.uid}/queue/${q.queueId}/send-now`);
  assert.equal(sent.status, 200, sent.body);
  await until(() => ah.tmux('capture-pane', '-p', '-t', now.id).includes('Got: Then the tests'), 15_000, 'Send Now');
  assert.deepEqual(s.keys(), []);
  await until(() => ah.tmux('capture-pane', '-p', '-t', s.id).includes('Got: Check the usage report'), 90_000, 'in after the minute');
  assert.ok(Date.now() - from > 55_000, `${Date.now() - from} ms`);
  await sleep(4000);
  assert.equal(ah.tmux('capture-pane', '-p', '-t', s.id).split('Got: Check the usage report').length - 1, 1, 'once');
  assert.equal((await queue(s.uid)).length, 0);
});

/** At its prompt, its box in sight. */
const FREE = { ...UNKNOWN, late: 'never' };
/** An editor there is on this computer, with what leaves it; and a small one that's on every: all you type goes into its file. */
const full = [['nvim', '--clean'], ['vim', '-u', 'NONE'], ['nano', '--ignorercfiles']].find(([name]) => spawnSync(name, ['--version']).status === 0);
const EDITORS = [
  { by: 'tee', program: ['tee', 'notes.txt'], leave: ['C-d'] },
  ...(full ? [{ by: full[0], program: [...full, 'notes.txt'], leave: full[0] === 'nano' ? ['C-x'] : ['Escape', ':q!', 'Enter'] }] : []),
];

test('an editor opened over the agent (Ctrl+G): messages wait as long as it is open, Send Now too, not a letter goes into it, and once it is left they go in, once and in order', { timeout: 150_000 }, async () => {
  const agents = [FREE, { ...FREE, hook: false, preset: 'atlas' }];
  await Promise.all(EDITORS.flatMap((e) => agents.map((a) => [e, a] as const)).map(async ([{ by, program, leave }, agent]) => {
    const what = `${by} over ${'preset' in agent ? agent.preset : 'claude'}`;
    const s = await open({ ...agent, editor: program }, '? for shortcuts');
    const shows = () => ah.tmux('capture-pane', '-p', '-t', s.id);
    const notes = () => (existsSync(join(s.cwd, 'notes.txt')) ? readFileSync(join(s.cwd, 'notes.txt'), 'utf8') : '');
    await until(async () => ['idle', 'attention'].includes((await view(s.uid))?.status), 15_000, 'idle');
    // What begins with the agent may be the agent itself, under its launcher (sessions.ts WITH_ITS_START; a Mac counts whole seconds). An editor known by name never is.
    if (by === 'tee') await sleep(4500);
    ah.tmux('send-keys', '-t', s.id, 'C-g');
    // The editor's whole screen, not its first paint: vim names the file before it draws the
    // ~ lines and its last line, and a picture taken then differs from the next though no
    // letter went in. Nano's last lines are its shortcuts.
    const whole = () => {
      const screen = shows(), lines = screen.split('\n').filter((l) => l.trim());
      if (by === 'tee') return !screen.includes('? for shortcuts');
      if (by === 'nano') return screen.includes('notes.txt') && lines.at(-1)!.includes('^X');
      return lines.some((l) => l.trim() === '~') && lines.at(-1)!.includes('notes.txt');
    };
    await until(whole, 10_000, `${what}: open`);
    const before = shows();
    const keys = s.keys();
    const from = Date.now();
    const ids: string[] = [];
    for (const text of ['Check the usage report', 'Then the tests']) ids.push((await send(s.uid, text)).queueId);
    const held = await until(async () => { const h = (await view(s.uid))?.queueHeld; return h?.reason !== 'starting' && h; }, 15_000, `${what}: says why it waits`);
    const now = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${ids[1]}/send-now`);
    await sleep(1500);
    assert.deepEqual([shows(), notes()], [before, ''], `${what}: Send Now`);
    assert.deepEqual([held.reason, held.by, now.status], ['covered', by, 409], what);
    assert.match(now.json().error, new RegExp(`${by} is open .* the message stays queued`));
    // Longer than a screen ah can't read is waited for.
    await sleep(Math.max(0, from + 70_000 - Date.now()));
    assert.deepEqual([shows(), notes(), s.keys()], [before, '', keys], `${what}: nothing went into it`);
    assert.deepEqual((await queue(s.uid)).map((q: any) => [q.id, !!q.unsent]), ids.map((id) => [id, false]), what);
    ah.tmux('send-keys', '-t', s.id, ...leave);
    await until(() => shows().includes('Got: Then the tests'), 25_000, `${what}: both are in`);
    assert.deepEqual(shows().split('\n').filter((l) => /^❯ \S/.test(l)).slice(1), ['❯ Check the usage report', '❯ Then the tests'], what);
    assert.equal((await queue(s.uid)).length, 0, what);
  }));
});

test('an answer in words to a question that waits: not a letter goes into an editor open over it, and its sender is told; with none open it goes in at once', { timeout: 60_000 }, async () => {
  const s = await open({ ...FREE, editor: ['tee', 'notes.txt'] }, '? for shortcuts');
  const shows = () => ah.tmux('capture-pane', '-p', '-t', s.id);
  const answer = (text: string, more = {}) => http(ah, 'POST', `/api/sessions/${s.uid}/send`, { body: { text, ...more } });
  await until(async () => ['idle', 'attention'].includes((await view(s.uid))?.status), 15_000, 'idle');
  // What begins with the agent may be the agent itself, under its launcher (sessions.ts WITH_ITS_START).
  await sleep(4500);
  const set = (name: string, value: string) => ['set-option', '-w', '-t', s.id, name, value];
  ah.tmux(...set('@ah-state', 'waiting'), ';', ...set('@ah-state-at', String(Math.floor(Date.now() / 1000))), ';', ...set('@ah-ask', JSON.stringify({ kind: 'question', text: 'What shall the list be called?' })));
  const w = await until(async () => { const v = await view(s.uid); return v?.status === 'waiting' && v; }, 15_000, 'it waits');
  ah.tmux('send-keys', '-t', s.id, 'C-g');
  await until(() => !shows().includes('? for shortcuts'), 10_000, 'the editor is open');
  const [before, keys] = [shows(), s.keys()];
  const refused = await answer('Orbit', { prompt: w.askId });
  await sleep(1500);
  assert.deepEqual([shows(), readFileSync(join(s.cwd, 'notes.txt'), 'utf8'), s.keys()], [before, '', keys], 'nothing went into it');
  assert.equal(refused.status, 409, refused.body);
  assert.match(refused.json().error, /^tee is open in its terminal, over the agent; your answer wasn’t sent$/);
  assert.equal((await queue(s.uid)).length, 0, 'nor does it wait to go in as a message later');
  ah.tmux('send-keys', '-t', s.id, 'C-d');
  await until(() => shows().includes('? for shortcuts'), 10_000, 'the editor is left');
  assert.equal((await answer('Atlas', { prompt: w.askId })).json().outcome, 'delivered', 'the same question still takes an answer');
  await got(s, 'Atlas');
});

test("the agent is in front: one its launcher runs, one with programs of its own beside it, both after an editor was left: the message goes in at once", { timeout: 60_000 }, async () => {
  await Promise.all(
    [{ ...FREE, hook: false, preset: 'atlas', inner: true }, { ...FREE, hook: false, preset: 'atlas', helper: ['cat'] }, { ...FREE, helper: ['cat'], editor: ['true'] }].map(async (agent, i) => {
      const s = await open(agent, '? for shortcuts');
      await until(async () => ['idle', 'attention'].includes((await view(s.uid))?.status), 15_000, 'idle');
      if ('editor' in agent) ah.tmux('send-keys', '-t', s.id, 'C-g');
      await send(s.uid, 'Check the usage report');
      await until(() => ah.tmux('capture-pane', '-p', '-t', s.id).includes('Got: Check the usage report'), 15_000, `${i}: it goes in`);
    }),
  );
});

test('an answer that ends in a list asks nothing: the next message goes in, to an agent whose box ah has never seen too', { timeout: 60_000 }, async () => {
  await Promise.all(
    [['  1. orbit', '  2. atlas'], ['  [x] orbit', '  [ ] atlas']].map(async (boxless) => {
      const s = await open({ ...UNKNOWN, hook: false, preset: 'atlas', boxless }, boxless[1].trim());
      await sleep(8000);
      await send(s.uid, 'Take the first');
      await got(s, 'Take the first');
      assert.equal(s.keys().filter((k) => k.includes('Take the first')).length, 1, 'once');
    }),
  );
});

test("where ah can't tell an answer from a list, a message waits, and your Send now puts it in", { timeout: 60_000 }, async () => {
  const s = await open({ ...UNKNOWN, hook: false, preset: 'atlas', boxless: ['> orbit', '  atlas'] }, 'atlas');
  await sleep(8000);
  assert.equal((await send(s.uid, 'Take the first')).outcome, 'queued');
  await until(async () => (await view(s.uid)).queueHeld?.reason === 'terminal', 10_000, 'it waits, and says so');
  const [item] = await queue(s.uid);
  const now = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${item.id}/send-now`);
  assert.equal(now.status, 200, now.body);
  await got(s, 'Take the first');
});

test('how to go on with an old conversation is a request like any other: each of its answers, from the page and the command line', { timeout: 90_000 }, async () => {
  await Promise.all(
    [
      { hook: true, by: 'page', key: '1' },
      { hook: true, by: 'cli', key: '2' },
      { hook: true, by: 'cli', key: '3' },
      // A window just come back: its hook hasn't said a word.
      { hook: false, by: 'page', key: '2' },
      { hook: false, by: 'cli', key: '1' },
    ].map(async ({ hook, by, key }) => {
      const what = `${hook ? 'its hook spoke' : 'no hook yet'}, ${key} by ${by}`;
      const s = await open({ ...RESUME, hook });
      if (hook) await until(() => ah.tmux('show-options', '-wqv', '-t', s.id, '@ah-state').trim() === 'idle', 10_000, `${what}: its hook spoke`);
      await sleep(3000);
      const w = await view(s.uid);
      assert.deepEqual([w.status, w.ask?.kind, w.ask?.options?.map((o: any) => o.label)], ['waiting', 'screen', RESUME.rows], `${what}: ${JSON.stringify(w.ask)}`);
      assert.match(w.ask.text, /^This session is 4h 15m old and 332\.3k tokens\.[^]*summary uses less\.$/, what);
      // What you say meanwhile isn't its answer: it waits, and goes in after.
      const text = `Go on with ${key}`;
      const sent = await send(s.uid, text);
      assert.deepEqual([sent.outcome, sent.held], ['queued', 'picker'], what);
      const now = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${sent.queueId}/send-now`);
      assert.equal(now.json().code, 'answer_first', `${what}: ${now.body}`);
      await until(async () => (await view(s.uid)).queueHeld?.reason === 'prompt', 10_000, `${what}: it says so`);
      assert.deepEqual(s.keys(), [], `${what}: no key so far`);
      if (by === 'cli') {
        const r = await cli('answer', s.uid, key);
        assert.equal(r.code, 0, `${what}: ${r.out}`);
      } else assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/choose`, { body: { key, prompt: w.askId } })).status, 200, what);
      await gone(s.uid);
      await got(s, text);
      assert.deepEqual(s.picked(), [RESUME.rows[Number(key) - 1]], what);
    }),
  );
});

test('switching model is a request like any other: Send now must not answer it with No, and each answer lets the message in once', { timeout: 90_000 }, async () => {
  await Promise.all(
    ['1', '2'].map(async (key) => {
      const what = `${key} by page`;
      const s = await open({ ...SWITCH, hook: true });
      await until(() => ah.tmux('show-options', '-wqv', '-t', s.id, '@ah-state').trim() === 'idle', 10_000, `${what}: its hook spoke`);
      await sleep(3000);
      const w = await view(s.uid);
      assert.deepEqual([w.status, w.ask?.kind, w.ask?.options?.map((o: any) => o.label)], ['waiting', 'screen', SWITCH.rows], `${what}: ${JSON.stringify(w.ask)}`);
      assert.match(w.ask.text, /Switch model\?[^]*Fable 5\.2/, what);
      const text = `After the switch question ${key}`;
      const sent = await send(s.uid, text);
      assert.deepEqual([sent.outcome, sent.held], ['queued', 'picker'], what);
      const now = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${sent.queueId}/send-now`);
      assert.equal(now.json().code, 'answer_first', `${what}: ${now.body}`);
      assert.deepEqual(s.keys(), [], `${what}: Send now typed no key, so it did not answer No`);
      assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/choose`, { body: { key, prompt: w.askId } })).status, 200, what);
      await gone(s.uid);
      await got(s, text);
      assert.deepEqual(s.picked(), [SWITCH.rows[Number(key) - 1]], what);
      assert.equal(ah.tmux('capture-pane', '-p', '-J', '-t', s.id).split(`Got: ${text}`).length - 1, 1, `${what}: the message went in once`);
    }),
  );
});

test('a request that comes up as Send now types: with a card it says answer first, without one it says the terminal', { timeout: 90_000 }, async () => {
  await Promise.all(
    [
      { what: 'a card', list: RESUME, code: 'answer_first' },
      { what: 'no card', list: UNKNOWN, code: 'answer_in_terminal' },
    ].map(async ({ what, list, code }) => {
      // A screen ah can't read holds the message; Send now types it all the same, and the
      // request comes up only as it is pasted in: between the look and the typing.
      const s = await open({ ...list, boxless: ['  orbit: ready', '  »'], asksOnPaste: 'go' }, 'orbit: ready');
      await until(async () => ['idle', 'attention'].includes((await view(s.uid))?.status), 15_000, `${what}: idle`);
      const queued = await send(s.uid, 'Then the docs');
      assert.equal(queued.outcome, 'queued', what);
      await until(async () => (await view(s.uid))?.queueHeld?.reason === 'unread', 15_000, `${what}: it waits, unread`);
      writeFileSync(join(s.cwd, 'go'), '');
      const now = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${queued.queueId}/send-now`);
      assert.equal(now.status, 409, `${what}: ${now.body}`);
      assert.equal(now.json().code, code, `${what}: ${now.body}`);
      assert.deepEqual((await queue(s.uid)).map((q: any) => q.id), [queued.queueId], `${what}: still queued`);
      assert.deepEqual(s.picked(), [], `${what}: nothing picked`);
      if (code === 'answer_first') await until(async () => (await view(s.uid)).ask?.options?.length === RESUME.rows.length, 10_000, what + ' : its card');
      else assert.equal((await view(s.uid)).ask, null, what);
    }),
  );
});

test('those rows in the words you are writing, in its box, ask nothing', { timeout: 60_000 }, async () => {
  const s = await open({ ...RESUME, late: 'never' }, 'for shortcuts');
  await until(async () => ['idle', 'attention'].includes((await view(s.uid))?.status), 15_000, 'idle');
  const draft = [...RESUME.asks, ...RESUME.rows.map((r, i) => `${i ? ' ' : '❯'} ${i + 1}. ${r}`)].join('\n');
  ah.tmux('set-buffer', '-b', 'draft', draft);
  ah.tmux('paste-buffer', '-p', '-d', '-b', 'draft', '-t', s.id);
  await until(() => ah.tmux('capture-pane', '-p', '-t', s.id).includes("3. Don't ask again"), 5000, 'it stands in the box');
  await sleep(4000);
  const w = await view(s.uid);
  assert.deepEqual([w.status === 'waiting', w.ask], [false, null]);
});

test('the session that started it may say how it goes on, but not that it never asks again', { timeout: 60_000 }, async () => {
  const chief = await open({ ...UNKNOWN, late: 'never' }, 'for shortcuts');
  const headers = JSON.parse(readFileSync(join(chief.cwd, 'session.json'), 'utf8'));
  assert.equal((await http(ah, 'PUT', `/api/sessions/${chief.uid}/supervision`, { body: { role: 'chief' } })).status, 200);
  const s = await open(RESUME, 'enter to', headers);
  assert.equal((await http(ah, 'PUT', `/api/sessions/${s.uid}/supervision`, { body: { role: 'worker', managedBy: chief.uid } })).status, 200);
  await until(async () => (await view(s.uid))?.status === 'waiting', 15_000, 'it needs an answer');
  const choose = (key: string) => http(ah, 'POST', `/api/sessions/${s.uid}/choose`, { body: { key }, headers });
  const never = await choose('3');
  assert.equal(never.status, 403, never.body);
  assert.deepEqual(s.keys(), []);
  const summary = await choose('1');
  assert.equal(summary.status, 200, summary.body);
  await until(() => s.picked().length > 0, 10_000, 'picked');
  assert.deepEqual(s.picked(), [RESUME.rows[0]]);
});

test('a command the agent runs in a terminal of its own is not over it: messages go in at once, Send Now too', { timeout: 90_000 }, async () => {
  const apart = { ...FREE, apart: ['sleep', '300'] };
  await Promise.all([
    // One whose box ah has never seen: only who has the terminal could hold it.
    (async () => {
      const s = await open({ ...apart, hook: false, preset: 'atlas', boxless: ['  orbit: ready', '  »'] }, 'orbit: ready');
      await until(() => s.keys().includes('APART'), 15_000, 'its command runs');
      await sleep(1500);
      const from = Date.now();
      await send(s.uid, 'Check the usage report');
      await got(s, 'Check the usage report');
      assert.ok(Date.now() - from < 20_000, `${Date.now() - from} ms`);
    })(),
    (async () => {
      const s = await open(apart, '? for shortcuts');
      await until(() => s.keys().includes('APART'), 15_000, 'its command runs');
      await until(async () => ['idle', 'attention'].includes((await view(s.uid))?.status), 15_000, 'idle');
      assert.equal((await send(s.uid, 'Wait for the tests')).outcome, 'delivered');
      await until(async () => (await view(s.uid))?.status === 'busy', 15_000, 'its turn runs');
      const { queueId } = await send(s.uid, 'Then the docs');
      const now = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${queueId}/send-now`);
      assert.equal(now.status, 200, now.body);
      await got(s, 'Then the docs');
    })(),
  ]);
});
