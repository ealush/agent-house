// The owner's report (2026-12-26): "May have arrived. Check before sending again" on a message sent
// with Send Now. The stop ended a turn before its first word, and Claude Code put that turn's prompt
// back in its box, on a loaded machine only after its window read as idle: ah had found the box
// empty by then, and the two went in as one, run into each other, which ah couldn't tell for either.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { startAh, cleanup, http, signIn, until } from './helpers.ts';
import { tool } from './hosts-bed.ts';

const boxed = fileURLToPath(new URL('./fixtures/boxed-agent.js', import.meta.url));

/** A message in, and Send Now on the next before a word of answer: what the agent was given, and what ah shows as not sent after. */
async function sendNow(flags: string, first = 'Paint the fence green.', urgent = 'Then water the plants', then?: string, terminal = false, timed = false) {
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${boxed} --transcript --restore ${flags}`, match: '^node$', feed: 'claude' }],
  });
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
    await until(async () => (await window())?.harnessId, 15000, 'its transcript adopted');
    await sleep(5500);
    const received = () => ah.tmux('capture-pane', '-pJ', '-t', id).match(/RECEIVED:.*/g)?.map((l) => l.trimEnd()) ?? [];
    if (terminal) {
      ah.tmux('send-keys', '-t', id, '-l', first);
      ah.tmux('send-keys', '-t', id, 'Enter');
    } else {
      assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: first } })).json().outcome, 'delivered');
    }
    await until(() => received().length === 1, 10000, 'the agent took the first message');
    // Queue one behind the running turn and press Send Now on it: how long its stop took.
    const press = async (text: string, before: number) => {
      // Its turn runs on without a word, past what counts as just sent.
      await sleep(5500);
      const queued = (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json();
      assert.equal(queued.outcome, 'queued');
      const stopped = until(() => ah.tmux('show-options', '-wqv', '-t', id, '@ah-state').trim() === 'done', 20000, 'stopped').then(() => Date.now());
      // When the urgent words land in the agent, watched closely: that is when it went in.
      const wentIn = (async () => {
        for (;;) {
          if (received().length > before) return Date.now();
          await sleep(25);
        }
      })();
      const now = await http(ah, 'POST', `/api/sessions/${uid}/queue/${queued.queueId}/send-now`, {});
      assert.equal(now.status, 200, now.body);
      const stoppedAt = await stopped;
      const took = Date.now() - stoppedAt;
      return { took, wentIn: (await wentIn) - stoppedAt };
    };
    let { took, wentIn } = await press(urgent, 1);
    // A second Send Now right after, on the turn the first one started.
    if (then) ({ took, wentIn } = await press(then, 2));
    // Its turn over, ah settles what became of it: there, or it can't tell.
    await until(async () => { const w = await window(); return w.unsent || (['idle', 'attention'].includes(w.status) && !w.delivering); }, 30000, 'settled');
    const all = received();
    const [{ unsent }, left] = [await window(), (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().length];
    // What this computer needs right now for words that wait for nothing: one more, sent to an agent that stands idle.
    const plain = async () => {
      const at = Date.now();
      const sent = http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Then rest' } });
      await until(() => received().length > all.length, 20000, 'the agent took a plain message');
      const ms = Date.now() - at;
      await sent;
      return ms;
    };
    return { received: all, plain: timed ? await plain() : 0, took, wentIn, unsent, left };
  } finally {
    await cleanup(ah);
  }
}

for (const late of [0, 300, 1500]) {
  test(`a prompt handed back ${late} ms after its stop goes in with the urgent message, apart from it, once`, { timeout: 90_000 }, async () => {
    const { received, unsent, left } = await sendNow(`--late=${late}`);
    assert.deepEqual(received, ['RECEIVED:Paint the fence green.', 'RECEIVED:Paint the fence green.  Then water the plants']);
    assert.deepEqual([unsent, left], [0, 0], 'nothing shown as not sent, nothing owed');
  });
}

test('a handed-back prompt ending in a space joins the urgent message without it', { timeout: 90_000 }, async () => {
  const { received, unsent, left } = await sendNow('--late=0', 'Paint the fence green. ', 'Then water the plants');
  assert.deepEqual(received, [
    'RECEIVED:Paint the fence green.',
    'RECEIVED:Paint the fence green.  Then water the plants',
  ]);
  assert.deepEqual([unsent, left], [0, 0], 'nothing shown as not sent, nothing owed');
});

test('two Send nows in a row, each handed-back prompt ending in a space: each sentence once, joined without it', { timeout: 120_000 }, async () => {
  const { received, unsent, left } = await sendNow('--late=0 --hangs=2', 'Paint the fence green. ', 'Then water the plants ', 'Then lock the gate');
  // A blank line at each join reads as two spaces here; a kept trailing space would make three.
  assert.deepEqual(received, [
    'RECEIVED:Paint the fence green.',
    'RECEIVED:Paint the fence green.  Then water the plants',
    'RECEIVED:Paint the fence green.  Then water the plants  Then lock the gate',
  ]);
  for (const sentence of ['Paint the fence green.', 'Then water the plants', 'Then lock the gate']) {
    assert.equal(received[2].split(sentence).length - 1, 1, `${sentence} once in what the second Send Now typed`);
  }
  assert.deepEqual([unsent, left], [0, 0], 'nothing shown as not sent, nothing owed');
});

test('a stop that hands nothing back is not waited for: the conversation says so', { timeout: 90_000 }, async () => {
  const { received, took, unsent, left } = await sendNow('--keeps');
  assert.deepEqual(received, ['RECEIVED:Paint the fence green.', 'RECEIVED:Then water the plants']);
  assert.deepEqual([unsent, left], [0, 0]);
  assert.ok(took < 4500, `${took} ms from its stop to the end of Send Now: it didn't sit out the wait`);
});

for (const [whose, terminal] of [["ah's own", false], ['one typed in the terminal', true]] as const) {
  test(`a prompt of ${whose} followed by a tool step and no word: Send Now goes in at once, with no hand-back wait`, { timeout: 90_000 }, async (t) => {
    const { received, plain, took, wentIn, unsent, left } = await sendNow('--tool', 'Paint the fence green.', 'Then water the plants', undefined, terminal, true);
    t.diagnostic(`tool step, ${whose}: went in ${wentIn} ms after its stop (a plain message: ${plain} ms); Send Now ended ${took} ms after it`);
    assert.deepEqual(received, ['RECEIVED:Paint the fence green.', 'RECEIVED:Then water the plants'], 'the urgent message alone; the kept prompt is not sent again');
    assert.deepEqual([unsent, left], [0, 0]);
    // The fixture drops the first Enter after a paste, as Claude Code can: recovering from that
    // alone takes ah's 1.5 s watch, on main too (measured beside this row: about 1.51 s there and
    // here). The line is drawn well under the 5 s hand-back wait this guards against, not on it.
    // On a busy computer the same way in takes longer, for a message that waits for nothing too: then it's held to that one's
    // time and a second, and never to as much as the wait itself.
    const soon = Math.min(Math.max(2000, plain + 1000), 5000);
    assert.ok(wentIn < soon, `went in ${wentIn} ms after its stop, not within ${soon} (a plain message took ${plain} ms; Send Now ended ${took} ms after it): a tool step already happened, so nothing can come back to wait for`);
  });
}

for (const [when, what] of [['stopping', 'while the stop lands'], ['typing', 'as it is being typed, and nothing of it goes in']] as const) {
  test(`the urgent message removed ${what}: the prompt its stop handed back goes in by itself, once`, { timeout: 90_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
    // A tmux that takes its time over a paste and then has none, while `stuck` is there.
    const [bin, stuck, tried] = ['bin', 'stuck', 'tried'].map((n) => join(dir, n));
    mkdirSync(bin);
    const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'tmux'), `#!/bin/sh\nif [ -e '${stuck}' ]; then case " $* " in *' load-buffer '*) : > '${tried}'; sleep 3; exit 1;; esac; fi\nexec '${real}' "$@"\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    const ah = await startAh({
      auth: { mode: 'off' },
      idleAfter: 1,
      presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${boxed} --transcript --restore --late=300`, match: '^node$', feed: 'claude' }],
    }, dir).finally(() => (process.env.PATH = path));
    try {
      const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } })).json();
      const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
      await until(async () => (await window())?.harnessId, 15000, 'its transcript adopted');
      await sleep(5500);
      const received = () => ah.tmux('capture-pane', '-pJ', '-t', id).match(/RECEIVED:.*/g)?.map((l) => l.trimEnd()) ?? [];
      await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Paint the fence green.' } });
      await until(() => received().length === 1, 10000, 'the agent took the first message');
      await sleep(5500);
      const { queueId } = (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Then water the plants' } })).json();
      if (when === 'typing') writeFileSync(stuck, '');
      const pressed = http(ah, 'POST', `/api/sessions/${uid}/queue/${queueId}/send-now`, {});
      if (when === 'typing') await until(() => existsSync(tried), 20000, 'being typed');
      else await until(() => ah.tmux('show-options', '-wqv', '-t', id, '@ah-state').trim() === 'done', 20000, 'stopped');
      assert.equal((await http(ah, 'DELETE', `/api/sessions/${uid}/queue/${queueId}`)).status, 200);
      assert.notEqual((await pressed).status, 200);
      rmSync(stuck, { force: true });
      await until(() => received().length > 1, 20000, 'the prompt handed back goes in');
      await sleep(5000);
      assert.deepEqual(received(), ['RECEIVED:Paint the fence green.', 'RECEIVED:Paint the fence green.']);
      assert.deepEqual([(await window()).unsent, (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().length], [0, 0]);
    } finally {
      await cleanup(ah);
    }
  });
}

/** A bed for an answer meeting a handed-back prompt: the fixture hangs its first turn and hands its prompt back. */
async function answerBed(extra?: string, late = 0) {
  const ah = await startAh({
    auth: {},
    idleAfter: 1,
    presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${boxed} --transcript --restore --late=${late}`, match: '^node$', feed: 'claude' }],
  }, extra);
  ah.you = await signIn(ah);
  const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } })).json();
  const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
  await until(async () => (await window())?.harnessId, 15000, 'its transcript adopted');
  await sleep(5500);
  const received = () => ah.tmux('capture-pane', '-pJ', '-t', id).match(/RECEIVED:.*/g)?.map((l) => l.trimEnd()) ?? [];
  const queue = async () => (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json() as Array<{ id: string; text: string }>;
  const send = async (text: string) => (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json();
  /** The session asks, the owner answers: delivered at once when idle, queued behind a running turn. */
  const answer = async (words: string) => {
    const asked = await tool(ah, uid, 'ask_user', { question: 'Which database?', options: ['Postgres', words] });
    assert.equal(asked.error, false, asked.text);
    const run = /jr-[0-9a-f]{8}/.exec(asked.text)![0];
    assert.equal((await http(ah, 'POST', `/api/jobs/runs/${run}/decide`, { body: { choice: words } })).status, 200);
  };
  const settled = () => until(async () => { const w = await window(); return w.unsent || (['idle', 'attention'].includes(w.status) && !w.delivering); }, 30000, 'settled');
  return { ah, id, uid, window, received, queue, send, answer, settled };
}

test('an answer sent now over a plain prompt handed back: the answer alone, then the prompt again, each once', { timeout: 120_000 }, async () => {
  const b = await answerBed();
  try {
    assert.equal((await b.send('Paint the fence green.')).outcome, 'delivered');
    await until(() => b.received().length === 1, 10000, 'the agent took the plain prompt');
    await sleep(5500);
    await b.answer('SQLite');
    const [queued] = await until(async () => { const q = await b.queue(); return q.length && q; }, 15000, 'the answer waits behind the running turn');
    assert.equal((await http(b.ah, 'POST', `/api/sessions/${b.uid}/queue/${queued.id}/send-now`, {})).status, 200);
    await until(() => b.received().length >= 3, 30000, 'the handed-back prompt went in again after the answer');
    await b.settled();
    const got = b.received();
    assert.equal(got.length, 3, got.join(' | '));
    assert.match(got[1], /kind="answer"[^>]*> SQLite <\/ah-message>/, 'the answer stands alone');
    assert.doesNotMatch(got[1], /Paint the fence/, 'no earlier words in the answer');
    assert.equal(got[2], 'RECEIVED:Paint the fence green.');
    assert.deepEqual([(await b.window()).unsent, (await b.queue()).length], [0, 0]);
  } finally { await cleanup(b.ah); }
});

test('a plain message sent now over an answer handed back: the plain one alone, then the answer again, each once', { timeout: 120_000 }, async () => {
  const b = await answerBed();
  try {
    await b.answer('SQLite');
    await until(() => b.received().length === 1, 15000, 'the agent took the answer');
    await sleep(5500);
    const queued = await b.send('Then water the plants');
    assert.equal(queued.outcome, 'queued');
    assert.equal((await http(b.ah, 'POST', `/api/sessions/${b.uid}/queue/${queued.queueId}/send-now`, {})).status, 200);
    await until(() => b.received().length >= 3, 30000, 'the handed-back answer went in again after the plain message');
    await b.settled();
    const got = b.received();
    assert.equal(got.length, 3, got.join(' | '));
    assert.equal(got[1], 'RECEIVED:Then water the plants');
    assert.match(got[2], /kind="answer"[^>]*> SQLite <\/ah-message>/, 'the answer again, alone');
    assert.deepEqual([(await b.window()).unsent, (await b.queue()).length], [0, 0]);
  } finally { await cleanup(b.ah); }
});

test('an answer sent now over a handed-back prompt with a picture: the picture goes with the prompt again, not the answer', { timeout: 120_000 }, async () => {
  const b = await answerBed();
  try {
    const picture = join(b.ah.dir, 'files', 'fence.png');
    writeFileSync(picture, 'not really a png');
    assert.equal((await b.send(`${picture} Paint the fence green.`)).outcome, 'delivered');
    await until(() => b.received().length === 1, 10000, 'the agent took the prompt with its picture');
    await sleep(5500);
    await b.answer('SQLite');
    const [queued] = await until(async () => { const q = await b.queue(); return q.length && q; }, 15000, 'the answer waits behind the running turn');
    assert.equal((await http(b.ah, 'POST', `/api/sessions/${b.uid}/queue/${queued.id}/send-now`, {})).status, 200);
    await until(() => b.received().length >= 3, 30000, 'the handed-back prompt went in again');
    await b.settled();
    const got = b.received();
    assert.equal(got.length, 3, got.join(' | '));
    assert.doesNotMatch(got[1], /fence\.png|Paint the fence/, 'the answer carries neither the picture nor the words');
    assert.equal(got[2], `RECEIVED:${picture} Paint the fence green.`, 'the picture with its own prompt, from the owed item');
    assert.deepEqual([(await b.window()).unsent, (await b.queue()).length], [0, 0]);
  } finally { await cleanup(b.ah); }
});

test('the answer removed while its stop lands: the handed-back prompt goes in by itself, once, and the answer never', { timeout: 120_000 }, async () => {
  // Handed back late, so the stop is still landing when the answer is taken out, however fast the computer.
  const b = await answerBed(undefined, 1500);
  try {
    assert.equal((await b.send('Paint the fence green.')).outcome, 'delivered');
    await until(() => b.received().length === 1, 10000, 'the agent took the plain prompt');
    await sleep(5500);
    await b.answer('SQLite');
    const [queued] = await until(async () => { const q = await b.queue(); return q.length && q; }, 15000, 'the answer waits behind the running turn');
    const pressed = http(b.ah, 'POST', `/api/sessions/${b.uid}/queue/${queued.id}/send-now`, {});
    await until(() => b.ah.tmux('show-options', '-wqv', '-t', b.id, '@ah-state').trim() === 'done', 20000, 'stopped');
    const gone = await http(b.ah, 'DELETE', `/api/sessions/${b.uid}/queue/${queued.id}`);
    assert.deepEqual([gone.status, gone.json().removed], [200, 1], 'it still waited when it was taken out');
    assert.notEqual((await pressed).status, 200);
    await until(() => b.received().length > 1, 20000, 'the handed-back prompt goes in');
    await sleep(5000);
    assert.deepEqual(b.received(), ['RECEIVED:Paint the fence green.', 'RECEIVED:Paint the fence green.']);
    assert.deepEqual([(await b.window()).unsent, (await b.queue()).length], [0, 0]);
  } finally { await cleanup(b.ah); }
});

test('typing the answer fails before anything lands: the answer and the handed-back prompt each go in alone, once', { timeout: 150_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const [bin, stuck, tried] = ['bin', 'stuck', 'tried'].map((n) => join(dir, n));
  mkdirSync(bin);
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\nif [ -e '${stuck}' ]; then case " $* " in *' load-buffer '*) : > '${tried}'; sleep 3; exit 1;; esac; fi\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  const b = await answerBed(dir).finally(() => (process.env.PATH = path));
  try {
    assert.equal((await b.send('Paint the fence green.')).outcome, 'delivered');
    await until(() => b.received().length === 1, 10000, 'the agent took the plain prompt');
    await sleep(5500);
    await b.answer('SQLite');
    const [queued] = await until(async () => { const q = await b.queue(); return q.length && q; }, 15000, 'the answer waits behind the running turn');
    writeFileSync(stuck, '');
    const pressed = http(b.ah, 'POST', `/api/sessions/${b.uid}/queue/${queued.id}/send-now`, {});
    await until(() => existsSync(tried), 30000, 'being typed');
    assert.notEqual((await pressed).status, 200, 'nothing of the answer landed');
    rmSync(stuck, { force: true });
    await until(() => b.received().length >= 3, 40000, 'the answer, then the handed-back prompt');
    await b.settled();
    const got = b.received();
    assert.equal(got.length, 3, got.join(' | '));
    assert.match(got[1], /kind="answer"[^>]*> SQLite <\/ah-message>/, 'the answer alone');
    assert.doesNotMatch(got[1], /Paint the fence/);
    assert.equal(got[2], 'RECEIVED:Paint the fence green.');
    assert.deepEqual([(await b.window()).unsent, (await b.queue()).length], [0, 0]);
  } finally { await cleanup(b.ah); }
});

test('an answer sent now over a prompt already confirmed in its transcript: the answer alone, then the prompt again, each once', { timeout: 120_000 }, async () => {
  const b = await answerBed();
  try {
    assert.equal((await b.send('Paint the fence green.')).outcome, 'delivered');
    await until(() => b.received().length === 1, 10000, 'the agent took the plain prompt');
    // Seen in its transcript while its turn still runs, no word of answer yet:
    // nothing is shown as delivering any more.
    await until(async () => { const w = await b.window(); return w.status === 'busy' && !w.delivering; }, 30000, 'the prompt confirmed, its turn still running');
    await sleep(5500);
    await b.answer('SQLite');
    const [queued] = await until(async () => { const q = await b.queue(); return q.length && q; }, 15000, 'the answer waits behind the running turn');
    assert.equal((await http(b.ah, 'POST', `/api/sessions/${b.uid}/queue/${queued.id}/send-now`, {})).status, 200);
    await until(() => b.received().length >= 3, 30000, 'the handed-back prompt went in again after the answer');
    await b.settled();
    const got = b.received();
    assert.equal(got.length, 3, got.join(' | '));
    assert.match(got[1], /kind="answer"[^>]*> SQLite <\/ah-message>/, 'the answer stands alone');
    assert.doesNotMatch(got[1], /Paint the fence/, 'no earlier words in the answer');
    assert.equal(got[2], 'RECEIVED:Paint the fence green.');
    assert.deepEqual([(await b.window()).unsent, (await b.queue()).length], [0, 0]);
  } finally { await cleanup(b.ah); }
});

test('an answer sent now over words typed in the terminal: the answer alone, then those words again, each once', { timeout: 120_000 }, async () => {
  const b = await answerBed();
  try {
    // Typed in the terminal itself: ah never sent it, so nothing of ah's is owed for it.
    b.ah.tmux('send-keys', '-t', b.id, '-l', 'Paint the fence green.');
    b.ah.tmux('send-keys', '-t', b.id, 'Enter');
    await until(() => b.received().length === 1, 10000, 'the agent took the terminal words');
    await sleep(5500);
    await b.answer('SQLite');
    const [queued] = await until(async () => { const q = await b.queue(); return q.length && q; }, 15000, 'the answer waits behind the running turn');
    assert.equal((await http(b.ah, 'POST', `/api/sessions/${b.uid}/queue/${queued.id}/send-now`, {})).status, 200);
    await until(() => b.received().length >= 3, 30000, 'the terminal words went in again after the answer');
    await b.settled();
    const got = b.received();
    assert.equal(got.length, 3, got.join(' | '));
    assert.match(got[1], /kind="answer"[^>]*> SQLite <\/ah-message>/, 'the answer stands alone');
    assert.doesNotMatch(got[1], /Paint the fence/, 'no earlier words in the answer');
    assert.equal(got[2], 'RECEIVED:Paint the fence green.');
    assert.deepEqual([(await b.window()).unsent, (await b.queue()).length], [0, 0]);
  } finally { await cleanup(b.ah); }
});
