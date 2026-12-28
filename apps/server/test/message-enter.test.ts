// A message's Enter sends the message, never answers a request the agent draws while it goes in: that Enter is a Yes nobody
// gave. The message waits in the queue, and goes in once, whole, when the request is over.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, http, startAh, until, type Ah } from './helpers.ts';

const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
const NOTE = 'tidy the orbit notes';
let ah: Ah;
let n = 0;
before(async () => {
  // At its prompt it draws what was typed; Enter sends that and Ctrl+U empties it. `turn` ms after the first text (or, `on`
  // "enter", after the first Enter, which it loses) it draws a request in the box's place; SIGUSR2 goes back to the prompt, its
  // field as it was, or to the request. sent.log: each message, and "YES" for an Enter at the request.
  for (const id of ['worker', 'grok']) writeFileSync(join(dir, `${id}.mjs`), `process.title = '${id}'; import { appendFileSync, readFileSync } from 'node:fs';
const { on, turn, box, asks } = JSON.parse(readFileSync('screens.json', 'utf8')); let at = 'prompt', field = '', set = turn === null, shown = true;
const rule = '─'.repeat(60); const REQUEST = [rule, ' Bash command', '', '   git push --force origin main', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].join('\\r\\n');
const typed = () => field.split('\\n').join('\\r\\n'); const draw = () => process.stdout.write('\\x1b[2J\\x1b[H' + (at === 'prompt' ? (box ? [rule, '❯ ' + typed(), rule, '  ? for shortcuts'] : ['Ready.', '', ' say: ' + (box === null ? typed().slice(-150) : typed())]).join('\\r\\n') : asks?.split('\\n').join('\\r\\n') ?? REQUEST));
const ask = () => { at = 'request'; shown = false; draw(); process.stdout.write('\\x1b[6n'); };
process.stdout.write('\\x1b[?2004h'); process.stdin.setRawMode(true); process.stdin.on('data', (d) => { for (const k of d.toString().replace(/\\x1b\\[200~([^]*?)\\x1b\\[201~/g, (_, words) => words.replaceAll('\\r', '\\n')).split(/(\\x1b\\[\\d+;\\d+R|\\r|\\x15)/).filter(Boolean)) {
  if (/^\\x1b\\[\\d+;\\d+R$/.test(k)) { shown = true; continue; }
  if (at !== 'prompt') { if (k === '\\r') appendFileSync('sent.log', shown ? 'YES\\n' : 'YES, before the terminal had it\\n'); continue; }
  const lost = on === 'enter' && !set && k === '\\r';
  if (k === '\\x15') { appendFileSync('cleared.log', 'x'); field = ''; } else if (k !== '\\r') field += k; else if (!lost) { appendFileSync('sent.log', field + '\\n'); field = ''; }
  if (!set && (on === 'text' ? k !== '\\r' : lost)) { set = true; setTimeout(ask, turn); } draw(); } });
process.on('SIGUSR2', () => { if (at === 'prompt') return ask(); at = 'prompt'; draw(); }); draw();
`);
  const agent = (id: string, more: object) => ({ id, name: id, command: `exec ${process.execPath} ${join(dir, `${id}.mjs`)}`, match: `^${id}(\\.mjs)?$`, approveKeys: ['Enter'], waitingPatterns: ['Do you want to'], ...more });
  ah = await startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [agent('worker', {}), agent('grok', { feed: 'grok' })] }, dir);
});
after(() => cleanup(ah));

async function atPrompt(o: { preset?: string; on?: 'text' | 'enter'; turn: number | null; box: /** null: one ah can't read, that shows only the end of what's typed. */ boolean | null; asks?: string }) {
  const cwd = join(dir, 'files', `worker${++n}`);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'screens.json'), JSON.stringify({ on: o.on ?? 'text', turn: o.turn, box: o.box, asks: o.asks }));
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: o.preset ?? 'worker', cwd } })).json();
  const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
  const is = (...statuses: string[]) => until(async () => { const w = await window(); return w?.agent && statuses.includes(w.status) ? w : null; }, 25_000, statuses.join(' or '));
  await is('idle', 'attention');
  const pid = Number(ah.tmux('display-message', '-p', '-t', id, '#{pane_pid}'));
  return {
    id, is, window, back: () => process.kill(pid, 'SIGUSR2'), ask: () => process.kill(pid, 'SIGUSR2'),
    send: async (text = NOTE) => (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json(),
    sent: () => (existsSync(join(cwd, 'sent.log')) ? readFileSync(join(cwd, 'sent.log'), 'utf8').trim().split('\n') : []),
    cleared: () => (existsSync(join(cwd, 'cleared.log')) ? readFileSync(join(cwd, 'cleared.log'), 'utf8').length : 0),
    end: () => http(ah, 'DELETE', `/api/windows/${encodeURIComponent(id)}`),
  };
}

for (const box of [true, false])
  test(`a request drawn as a message goes in isn't answered by it; the message waits, and goes in once (${box ? 'a box ah reads' : "one it can't"})`, { timeout: 90_000 }, async () => {
    for (let tries = 1; ; tries++) {
      const s = await atPrompt({ turn: 5, box });
      const r = await s.send();
      const w = await s.is('waiting');
      // The Enter was quicker than the request, and sent the message: nothing went wrong, and nothing was tried.
      if (tries < 5 && s.sent()[0] === NOTE) {
        assert.deepEqual([r.outcome, s.sent()], ['delivered', [NOTE]], 'whole, once, and no Enter after it');
        await s.end();
        continue;
      }
      assert.deepEqual(s.sent(), [], 'no Enter at all');
      assert.equal(r.outcome, 'queued', JSON.stringify(r));
      assert.equal(r.held, 'picker', 'and says what it waits for');
      assert.equal(w.queued, 1);
      s.back();
      await until(() => (s.sent().length ? true : null), 30_000, 'the message, once the request is over');
      assert.deepEqual(s.sent(), [NOTE], 'whole, and once');
      return s.end();
    }
  });

for (const box of [true, false])
  test(`a request drawn after ah's last look at the screen, and before its Enter, isn't answered by it (${box ? 'a box ah reads' : "one it can't"})`, { timeout: 60_000 }, async () => {
    const s = await atPrompt({ turn: null, box });
    const screen = () => ah.tmux('capture-pane', '-p', '-t', s.id);
    ah.tmux('send-keys', '-t', s.id, '-l', NOTE);
    await until(() => screen().includes(NOTE), 10_000, 'the words in its field');
    process.env.TMUX_TMPDIR = join(dir, 'tmux');
    delete process.env.TMUX;
    const { pressEnter } = await import('../server/tmux.ts');
    let looks = 0;
    const pressed = await pressEnter(s.id, (tail) => {
      if (looks++) return tail.some((l) => l.includes('Do you want to'));
      // What this look saw asks nothing; by the time it's over the request stands there.
      s.ask();
      for (const end = Date.now() + 10_000; !screen().includes('Do you want to'); ) assert.ok(Date.now() < end, 'it asks');
      return false;
    }, { text: NOTE, agent: true });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual([pressed, looks, s.sent()], [false, 2, []], 'nothing pressed, and looked again');
    await s.end();
  });

// A message about a request, or one that passes a worker's on, holds its words, and the request may come up just then.
const CLAUDE = `${'─'.repeat(60)}\n Bash command\n\n   git push --force origin main\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No`;
const CODEX = '  Would you like to run the following command?\n\n  $ git push --force origin main\n\n› 1. Yes, proceed (y)\n  2. No, and tell Codex what to do differently (esc)\n\n  Press enter to confirm or esc to cancel';
const LIST = `${'─'.repeat(60)}\n git push --force origin main\n\n Do you want to proceed?\n ❯ Yes\n   No\n\n Enter to confirm · Esc to cancel`;
const inLine = (s: string) => s.replace(/─/g, '').split(/\s+/).join(' ').trim();
for (const box of [true, false])
  test(`a message that holds the words of the request drawn as it goes in doesn't answer it (${box ? 'a box ah reads' : "one it can't"})`, { timeout: 150_000 }, async () => {
    const yes: string[] = [];
    for (const [what, asks, text] of [
      ['quoted in a line', CLAUDE, `Your screen says "${inLine(CLAUDE)}": tell me first what it pushes`],
      ['its rows', CLAUDE, `It asks:\n${CLAUDE}\nWhat does it push?`],
      ['nothing but its last rows', CLAUDE, CLAUDE.split('\n').slice(-3).join('\n')],
      ['Codex, its rows', CODEX, `orbit-worker asks:\n${CODEX}`],
      ['Codex, nothing but its rows', CODEX, CODEX.trim()],
      ['a list without numbers', LIST, `It says "${inLine(LIST)}": why`],
      ['the same, nothing but its rows', LIST, LIST],
    ] as const) await Promise.all([20, 60, 100].map(async (turn) => {
      const s = await atPrompt({ turn, box, asks });
      await s.send(text);
      await new Promise((r) => setTimeout(r, 900));
      if (s.sent().includes('YES')) yes.push(`${what}, drawn after ${turn} ms`);
      await s.end();
    }));
    assert.deepEqual(yes, []);
  });

test('a message that reads like a request, or like a list of answers, goes in as any other', { timeout: 60_000 }, async () => {
  for (const box of [true, false]) for (const text of ['Do you want to ship it?', '❯ 1. Yes, both of them', 'Why (y/N)?', 'It says "Do you want to proceed? ❯ 1. Yes 2. No": why?', 'Would you like to run the following command?', `It asks:\n${CODEX}`, CLAUDE]) {
    const s = await atPrompt({ turn: null, box });
    const r = await s.send(text);
    assert.equal(r.outcome, 'delivered', `${text}: ${JSON.stringify(r)}`);
    await until(() => (s.sent().length ? true : null), 5000, text);
    assert.deepEqual(s.sent().join('\n'), text.trim());
    await s.end();
  }
});

test("a message ah can't find in its field, and that reads like a request, waits for you", { timeout: 60_000 }, async () => {
  const s = await atPrompt({ turn: null, box: null });
  const r = await s.send(`It asks:\n${CODEX}`);
  assert.deepEqual([r.outcome, r.held], ['queued', 'picker']);
  await new Promise((r) => setTimeout(r, 8000));
  assert.deepEqual([s.sent(), s.cleared()], [[], 0], 'no Enter, and it is not typed again and again');
  await s.end();
});

test("the queue's one more Enter, for a message its conversation never showed, isn't a request's answer either", { timeout: 90_000 }, async () => {
  // The first Enter is lost. About ten seconds on ah looks at the screen until it stands still, and presses once more: each of
  // these requests is drawn in that time.
  const all = await Promise.all([10_300, 10_600, 11_000, 11_300, 11_700, 12_000].map(async (turn) => {
    const s = await atPrompt({ preset: 'grok', on: 'enter', turn, box: false });
    await s.send();
    return s;
  }));
  await Promise.all(all.map((s) => s.is('waiting')));
  await new Promise((r) => setTimeout(r, 4000));
  for (const s of all) assert.ok(!s.sent().includes('YES'), String(s.sent()));
});
