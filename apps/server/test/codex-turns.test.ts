// A Codex session's turns after its first. Codex runs its `notify` program as a turn ends and
// never as one starts or asks, so "done" stood over every later turn: it read as finished five
// seconds in, its approval dialog was never seen, and the next message was typed into that
// dialog, where its Enter approved the command and the words were lost.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { codexHost, startCodexAh } from './codexHost.ts';
import { cleanup, http, until, type Ah } from './helpers.ts';

type Host = ReturnType<typeof codexHost>;
let host: Host;
let ah: Ah;

const win: Host['win'] = (uid) => host.win(uid);
const send: Host['send'] = (uid, text) => host.send(uid, text);
const said: Host['said'] = (uid) => host.said(uid);
const settled: Host['settled'] = (uid, ms) => host.settled(uid, ms);
const secondTurn: Host['secondTurn'] = () => host.secondTurn();

before(async () => {
  ah = await startCodexAh();
  host = codexHost(ah);
});
after(() => cleanup(ah));

/** A window each time pages are told of it (the state stream), until the returned function is called. */
function watchWindow(uid: string, seen: (w: any) => void): () => void {
  let buf = '';
  const req = request({ host: '127.0.0.1', port: ah.port, path: '/api/events', headers: { host: `localhost:${ah.port}` } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) {
        const data = /^data: (.*)$/m.exec(buf.slice(0, i))?.[1];
        const w = data && JSON.parse(data).windows?.find((x: any) => x.uid === uid);
        if (w) seen(w);
      }
    });
  });
  req.on('error', () => {});
  req.end();
  return () => req.destroy();
}

/** Every status it had, as it changed, while `fn` ran. */
async function statuses(uid: string, fn: () => Promise<unknown>): Promise<string[]> {
  const seen: string[] = [];
  let on = true;
  const watch = (async () => {
    while (on) {
      const s = (await win(uid)).status;
      if (seen.at(-1) !== s) seen.push(s);
      await new Promise((r) => setTimeout(r, 150));
    }
  })();
  await fn();
  on = false;
  await watch;
  const end = (await win(uid)).status;
  return seen.at(-1) === end ? seen : [...seen, end];
}

describe('turns after the first', { concurrency: true }, () => {
  test('a later turn reads as working until it ends, with nobody touching it', async () => {
    const uid = await secondTurn();
    // Ends long after the look below. At 9 s it had half a second left by then, so a stalled test couldn't
    // be told from a session that reads as done while it works.
    await send(uid, 'slow 15');
    const seen = await statuses(uid, async () => {
      await new Promise((r) => setTimeout(r, 8500));
      assert.equal((await win(uid)).status, 'busy', 'still working past the grace a send gets');
      await settled(uid, 30_000);
    });
    assert.deepEqual(seen.filter((s, i) => i > 0 || s === 'busy'), ['busy', 'attention'], 'one stretch of work, then done, by itself');
  });

  test("a later turn's approval is seen, and a message waits behind it instead of approving it", async () => {
    const uid = await secondTurn();
    const approved = join(ah.dir, 'codex', 'approved');
    rmSync(approved, { force: true });
    await send(uid, 'escalate');
    await until(async () => (await win(uid)).status === 'waiting', 10_000);
    // It stays so for as long as nobody answers.
    await new Promise((r) => setTimeout(r, 6000));
    const w = await win(uid);
    assert.equal(w.status, 'waiting');
    assert.equal(w.answerable, true);
    assert.match(w.ask.text, /xcrun simctl list runtimes/);
    assert.equal(w.ask.options.length, 3);

    const sent = await send(uid, 'hi');
    assert.equal(sent.outcome, 'queued');
    assert.equal(sent.held, 'picker');
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(existsSync(approved), false, 'a message never approves a command');
    assert.equal((await win(uid)).queued, 1);

    await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve' } });
    await until(() => existsSync(approved), 5000);
    // The turn goes on, ends, and then the message goes in: once, in the conversation.
    await until(async () => (await said(uid)).includes('hi'), 20_000);
    assert.deepEqual((await said(uid)).filter((t: string) => t === 'hi'), ['hi']);
    assert.equal((await win(uid)).queued, 0);
  });

  test("a subagent's turn ending isn't the session's, and its thread isn't the session's conversation", async () => {
    const uid = await secondTurn();
    const { harnessId } = await win(uid);
    assert.ok((await said(uid)).length, "the title's thread didn't take the conversation's place");
    await send(uid, 'delegate 6 10');
    await new Promise((r) => setTimeout(r, 8500));
    const w = await win(uid);
    assert.equal(w.status, 'busy', 'the subagent is done, the turn is not');
    assert.equal(w.harnessId, harnessId);
    await settled(uid);
    assert.equal((await win(uid)).harnessId, harnessId);
  });

  test('a subagent still at work after the turn is counted', async () => {
    const uid = await secondTurn();
    await send(uid, 'delegate 12');
    await until(async () => (await win(uid)).subagents?.active === 1, 20_000);
    await until(async () => ['attention', 'idle'].includes((await win(uid)).status) && (await win(uid)).subagents?.active === 1, 20_000);
    await until(async () => (await win(uid)).subagents?.active === 0, 30_000);
  });

  test('a message said to be on its way is said with its turn: working, and since when', async () => {
    const uid = await secondTurn();
    // Every word of it as pages are told, not a look now and then: it's on its way for a moment only.
    const told: any[] = [];
    const stop = watchWindow(uid, (w) => told.push(w));
    await until(() => told.length, 10_000, 'the stream');
    await send(uid, 'slow 2');
    const first = await until(() => told.find((w) => w.delivering), 20_000, 'on its way');
    stop();
    assert.deepEqual({ status: first.status, clock: typeof first.turnSince }, { status: 'busy', clock: 'number' });
  });

  test("a turn's clock runs from its message to its end, through a question", async () => {
    const uid = await secondTurn();
    assert.equal((await win(uid)).turnSince, null);
    const before = Math.floor(Date.now() / 1000);
    await send(uid, 'escalate');
    await until(async () => (await win(uid)).turnSince, 3000);
    const since = (await win(uid)).turnSince;
    assert.ok(since >= before && since <= before + 3, `${since} is when it was sent (${before})`);
    await until(async () => (await win(uid)).status === 'waiting', 10_000);
    assert.equal((await win(uid)).turnSince, since);
    await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'deny' } });
    await until(async () => (await win(uid)).turnSince === null, 20_000);
  });

  // What you sent is always somewhere you can see, whatever becomes of it: waiting in the queue, on
  // its way (`delivering`), not sent, or in the conversation.
  const places = async (uid: string, text: string) => {
    // Read in the order a message moves, so one can't move past the reading; and the queue again
    // last, as one the agent swallowed goes back there. It can be typed again within 10 ms, so what's
    // on its way is read once more after that.
    const queued = async () => (await http(ah, 'GET', `/api/sessions/${uid}/queue?unsent=1`)).json().filter((q: any) => q.text === text).length;
    const before = await queued();
    const onItsWay = async () => ((await win(uid)).delivering?.text === text ? 1 : 0);
    const going = await onItsWay();
    const inQueue = before || (await queued());
    return { inQueue, delivering: going || (await onItsWay()), said: (await said(uid)).filter((t: string) => t === text).length };
  };

  test('messages sent in a row during a turn keep their order, each in sight until the conversation has it', async () => {
    const uid = await secondTurn();
    await send(uid, 'slow 7');
    const texts = ['one', 'two', 'three'];
    for (const t of texts) assert.equal((await send(uid, t)).outcome, 'queued');
    assert.deepEqual((await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().map((q: any) => q.text), texts);
    const end = Date.now() + 45_000;
    for (;;) {
      const all = await Promise.all(texts.map((t) => places(uid, t)));
      for (const [i, p] of all.entries()) assert.ok(p.inQueue + p.delivering + p.said >= 1, `"${texts[i]}" is nowhere: ${JSON.stringify(p)}`);
      if (all.every((p) => p.said)) break;
      assert.ok(Date.now() < end, 'all of them go in');
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.deepEqual((await said(uid)).filter((t: string) => texts.includes(t)), texts, 'in order, once each');
  });

  test('a message the agent swallowed is on its way until ah types it again, and goes in once', async () => {
    const uid = await secondTurn();
    assert.equal((await send(uid, 'lost words')).outcome, 'delivered');
    await until(async () => (await win(uid)).delivering?.text === 'lost words', 5000);
    const end = Date.now() + 45_000;
    for (;;) {
      const p = await places(uid, 'lost words');
      assert.ok(p.inQueue + p.delivering + p.said >= 1, `it's nowhere: ${JSON.stringify(p)}`);
      if (p.said) break;
      assert.ok(Date.now() < end, 'it goes in');
      await new Promise((r) => setTimeout(r, 120));
    }
    await until(async () => (await win(uid)).delivering === null, 10_000);
    assert.equal((await said(uid)).filter((t: string) => t === 'lost words').length, 1);
  });
});

// By itself: any other session at work has ah look at the conversations sooner, for all of them.
test('a subagent started just as the turn ends is counted soon, not at the next slow look', { timeout: 60_000 }, async () => {
  const uid = await secondTurn();
  await send(uid, 'delegate 40 0 8');
  await until(async () => (await win(uid)).status === 'busy', 10_000, 'its turn');
  await until(async () => ['attention', 'idle'].includes((await win(uid)).status), 30_000, 'its turn over');
  const over = Date.now();
  await until(async () => (await win(uid)).subagents?.active === 1, 20_000, 'its subagent counted');
  assert.ok(Date.now() - over < 8000, `counted ${Date.now() - over} ms after the turn`);
});

// ah types it again 10 seconds on. Working for the first five of them only, the session read as done with
// the turn before, and then as working again, its clock started over.
test('a session with a message still on its way to it is working, not done with the turn before', { timeout: 60_000 }, async () => {
  const uid = await secondTurn();
  await send(uid, 'lost along the way');
  const seen = await statuses(uid, async () => {
    await until(async () => (await said(uid)).filter((x: string) => x === 'lost along the way').length === 1, 40_000, 'typed again, and taken');
    await settled(uid, 20_000);
  });
  assert.deepEqual(seen, ['busy', 'attention'], 'one stretch of work, then done');
});

test('Stop before the agent took the message: it reads as stopped, not as working on it', { timeout: 60_000 }, async () => {
  const uid = await secondTurn();
  await send(uid, 'lost and stopped');
  assert.equal((await win(uid)).status, 'busy');
  const at = Date.now();
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/interrupt`, { body: {} })).status, 200);
  await settled(uid, 8000);
  assert.ok(Date.now() - at < 8000);
});

test('its agent gone with a message on its way: the session reads as working no longer', { timeout: 60_000 }, async () => {
  const uid = await secondTurn();
  await send(uid, 'lost with its agent');
  assert.equal((await win(uid)).status, 'busy');
  const pane = ah.tmux('display-message', '-p', '-t', (await win(uid)).id, '#{pane_pid}').trim();
  process.kill(Number(execFileSync('pgrep', ['-P', pane], { encoding: 'utf8' }).trim().split('\n')[0]));
  await until(async () => { const w = await win(uid); return !w || (!w.agent && w.status !== 'busy'); }, 4000, 'not working');
});
