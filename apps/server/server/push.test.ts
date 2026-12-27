import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.XDG_STATE_HOME = mkdtempSync(join(tmpdir(), 'ah-push-'));
const { Push } = await import('./push.ts');
const { readRequest, requestIn } = await import('./sessions.ts');
const { beginsOn, screenLines } = await import('./choices.ts');
const { waitedSince } = await import('./waitClock.ts');

const win = (uid: string, status: string) => ({ uid, id: '@1', name: uid, project: 'p', agent: 'claude', command: 'claude', status }) as any;

/** Observes at fixed moments (epoch seconds), as the host's ticker would. */
function clock(t: any, start = 1_700_000_000) {
  t.mock.timers.enable({ apis: ['Date'], now: start * 1000 });
  return (s: number) => t.mock.timers.setTime((start + s) * 1000);
}

/**
 * A host with no saved browsers. A Push reads push.json as it starts, and an earlier test's last
 * save (written, then renamed into place) can still be landing: its browsers would get this test's
 * alerts too. Removed in the same turn as the Push is made, nothing lands between.
 */
function fresh() {
  rmSync(join(process.env.XDG_STATE_HOME!, 'ah', 'push.json'), { force: true });
  const push = new Push();
  made.push(push);
  return push;
}
/** Every host a test here started with it: their saves share one folder, and go on after the test. */
const made: InstanceType<typeof Push>[] = [];

test('notifies on transitions only, never on startup, with per-event filtering', (t) => {
  const at = clock(t);
  const push = fresh();
  const sent: string[] = [];
  (push as any).send = (event: string, p: { title: string }) => sent.push(`${event}:${p.title}`);

  push.observe([win('a', 'waiting'), win('b', 'busy')]); // first pass: learn, don't alert
  assert.deepEqual(sent, []);

  push.observe([win('a', 'waiting'), win('b', 'attention')]); // b's turn ended…
  assert.deepEqual(sent, [], 'not yet: it may go straight back to work');
  at(31);
  push.observe([win('a', 'waiting'), win('b', 'attention')]); // …and stayed ended
  assert.deepEqual(sent, ['done:b finished']);

  push.observe([win('a', 'busy'), win('b', 'idle')]);
  push.observe([win('a', 'waiting'), win('b', 'idle')]); // a asks again
  assert.deepEqual(sent, ['done:b finished', 'waiting:a needs you']);

  push.observe([win('a', 'busy')]);
  push.observe([win('a', 'waiting')]); // within cooldown: not yet
  assert.equal(sent.length, 2);
});

test('answered, at work, and asking again within 30 seconds: told when they are over', (t) => {
  const at = clock(t);
  const push = fresh();
  const sent: string[] = [];
  (push as any).send = (_: string, p: { tag: string }, _a: boolean, prompt: string) => sent.push(prompt);
  const see = (s: number, status: string, askId: string | null = null) => (at(s), push.observe([{ ...win('a', status), askId }]));
  see(0, 'busy');
  see(1, 'waiting', 'a1');
  see(5, 'busy');
  see(6, 'waiting', 'a2');
  see(30, 'waiting', 'a2');
  assert.deepEqual(sent, ['a1']);
  see(31, 'waiting', 'a2');
  see(90, 'waiting', 'a2');
  assert.deepEqual(sent, ['a1', 'a2']);
});

test('a request that comes too soon after an alert is told when the 30 seconds are over, if it still waits', (t) => {
  const at = clock(t);
  const push = fresh();
  const sent: string[] = [];
  (push as any).send = (event: string, p: { tag: string }, _: boolean, prompt: string) => sent.push(`${event}:${p.tag}:${prompt}`);
  /** `c2`: its second request, by its clock. Another id of the same one (`c2'`) is the same one. */
  const asks = (uid: string, askId: string) => ({ ...win(uid, 'waiting'), askId, lastAskAt: Number(askId.replace(/\D/g, '')) });
  const see = (s: number, ...w: any[]) => (at(s), push.observe(w));
  see(0, win('a', 'busy'), win('b', 'busy'), asks('c', 'c1'));
  see(1, asks('a', 'a1'), asks('b', 'b1'), asks('c', 'c1'));
  assert.deepEqual(sent, ['waiting:a:a1', 'waiting:b:b1'], 'c asked before ah started');
  // Answered, and asking again: a through some work, b and c at once. b is answered before the time is up.
  see(5, win('a', 'busy'), asks('b', 'b2'), asks('c', 'c1'));
  see(6, asks('a', 'a2'), asks('b', 'b2'), asks('c', 'c2'));
  assert.deepEqual(sent.splice(2), ['waiting:c:c2'], 'nothing was told of c yet');
  see(20, asks('a', 'a2'), win('b', 'busy'), asks('c', 'c2'));
  see(30.9, asks('a', 'a2'), win('b', 'busy'), asks('c', 'c2'));
  assert.equal(sent.length, 2, 'not yet');
  see(31, asks('a', 'a2'), win('b', 'busy'), asks('c', 'c2'));
  assert.deepEqual(sent.splice(2), ['waiting:a:a2']);
  // Once each, however long they wait, and whatever id they have.
  see(70, asks('a', "a2'"), win('b', 'busy'), asks('c', 'c2'));
  see(200, asks('a', 'a2'), win('b', 'busy'), asks('c', 'c2'));
  assert.equal(sent.length, 2);
  // Straight to the next one, long after: told at once.
  see(201, asks('a', 'a3'), win('b', 'busy'), asks('c', 'c2'));
  assert.deepEqual(sent.splice(2), ['waiting:a:a3']);
  // Another machine's ah that doesn't say which request it's at: once each time it begins to wait.
  see(300, asks('a', 'a3'), { ...win('b', 'waiting'), askId: 'b1' }, asks('c', 'c2'));
  see(301, asks('a', 'a3'), { ...win('b', 'waiting'), askId: 'b2' }, asks('c', 'c2'));
  see(400, asks('a', 'a3'), { ...win('b', 'waiting'), askId: 'b2' }, asks('c', 'c2'));
  assert.deepEqual(sent.splice(2), ['waiting:b:b1']);
});

test('a second request of a session its supervisor answers for goes to nobody before its time either', (t) => {
  const at = clock(t);
  const push = fresh();
  const sent: string[] = [];
  (push as any).send = (_: string, p: { tag: string }) => sent.push(p.tag);
  const boss = win('boss', 'idle');
  const works = (status: string, askId?: string) => ({ ...win('w', status), askId, ...(askId ? { lastAskAt: Number(askId.slice(1)) } : {}), supervision: { role: 'worker', managedBy: 'boss', escalateAfterSeconds: 60 } });
  push.observe([boss, works('busy')]);
  push.observe([boss, works('waiting', 'w1')]);
  at(40);
  push.observe([boss, works('waiting', 'w2')]);
  assert.deepEqual(sent, []);
  at(61);
  push.observe([boss, works('waiting', 'w2')]);
  push.observe([boss, works('waiting', 'w2')]);
  assert.deepEqual(sent, ['w']);
});

test('a turn that pauses and goes back to work is not "finished", however often it does', (t) => {
  const at = clock(t);
  const push = fresh();
  const sent: string[] = [];
  (push as any).send = (event: string) => sent.push(event);
  push.observe([win('a', 'busy')]);
  for (let s = 0; s < 120; s += 4) {
    at(s);
    push.observe([win('a', 'attention')]);
    at(s + 2);
    push.observe([win('a', 'busy')]);
  }
  assert.deepEqual(sent, [], 'thinking, a breath, thinking again: one long turn');
  // Its subagents still at work: not done either, however long the main agent rests.
  const resting = { ...win('a', 'attention'), subagents: { total: 1, active: 1, completed: 0, failed: 0, rev: '1' } };
  at(200);
  push.observe([resting]);
  at(400);
  push.observe([resting]);
  assert.deepEqual(sent, []);
  // They're done and nothing moves: finished, 30 seconds from when they were last at work.
  at(410);
  push.observe([win('a', 'attention')]);
  at(429);
  push.observe([win('a', 'attention')]);
  assert.deepEqual(sent, []);
  at(430);
  push.observe([win('a', 'attention')]);
  assert.deepEqual(sent, ['done']);
});

test('"finished" at most once every few minutes per session: the last one waits, it is not lost', (t) => {
  const at = clock(t);
  const push = fresh();
  const sent: string[] = [];
  (push as any).send = (event: string, p: { title: string }) => sent.push(`${event}:${p.title}`);
  const turn = (start: number) => {
    at(start);
    push.observe([win('a', 'busy')]);
    at(start + 10);
    push.observe([win('a', 'attention')]);
    at(start + 45);
    push.observe([win('a', 'attention')]);
  };
  push.observe([win('a', 'idle')]);
  turn(0);
  assert.deepEqual(sent, ['done:a finished']);
  turn(60);
  assert.deepEqual(sent, ['done:a finished'], 'a second one 60 seconds on waits');
  at(170);
  push.observe([win('a', 'attention')]);
  assert.equal(sent.length, 1);
  at(225);
  push.observe([win('a', 'attention')]);
  assert.deepEqual(sent, ['done:a finished', 'done:a finished'], 'told once its three minutes are up');
  // Looked at in the meantime: nothing left to tell.
  turn(300);
  at(330);
  push.observe([win('a', 'idle')]);
  at(600);
  push.observe([win('a', 'idle')]);
  assert.equal(sent.length, 2);
});

test('idle → attention (output while away, not a finished turn) is not a "done" alert', () => {
  const push = fresh();
  const sent: string[] = [];
  (push as any).send = (event: string) => sent.push(event);
  push.observe([win('c', 'idle')]);
  push.observe([win('c', 'attention')]);
  assert.deepEqual(sent, []);
});

test('rejects malformed subscriptions', () => {
  const push = fresh();
  assert.throws(() => push.subscribe({ endpoint: 'http://insecure', keys: { p256dh: 'x', auth: 'y' } }, { waiting: true, done: false }, ''));
  assert.throws(() => push.subscribe({} as any, { waiting: true, done: false }, ''));
});

test('alerts name the agent, and a turn that stopped on its limit says so', (t) => {
  const at = clock(t);
  const push = fresh();
  const sent: Array<{ title: string; body: string }> = [];
  (push as any).send = (_event: string, p: { title: string; body: string }) => sent.push(p);
  const name = (id: string) => (id === 'claude' ? 'Claude Code' : id);
  push.observe([win('d', 'busy'), win('e', 'busy')], name);
  push.observe([win('d', 'attention'), { ...win('e', 'attention'), limit: 'Session limit · resets 12am' }], name);
  at(30);
  push.observe([win('d', 'attention'), { ...win('e', 'attention'), limit: 'Session limit · resets 12am' }], name);
  assert.deepEqual(sent, [
    { title: 'd finished', body: 'p · Claude Code', tag: 'd', url: '/#d', badge: '0' },
    { title: 'e hit its usage limit', body: 'p · Session limit · resets 12am', tag: 'e', url: '/#e', badge: '0' },
  ]);
});

test('alerts use the session title and say what a waiting session asks', () => {
  const push = fresh();
  const sent: Array<{ title: string; body: string }> = [];
  (push as any).send = (_event: string, p: { title: string; body: string }) => sent.push(p);
  const w = { ...win('f', 'busy'), name: 'claude', title: 'Fix Safari login flash' };
  push.observe([w]);
  push.observe([{ ...w, status: 'waiting', ask: { kind: 'command', text: 'Bash command\n  pnpm test --filter auth\n  Run the auth test suite\nDo you want to proceed?' } }]);
  assert.equal(sent[0].title, 'Fix Safari login flash needs you');
  assert.equal(sent[0].body, 'p · Wants to run pnpm test --filter auth');
});

test('alerts say what was said last: the answer when it finished, not the tool it ran', (t) => {
  const at = clock(t);
  const push = fresh();
  const sent: Array<{ title: string; body: string }> = [];
  (push as any).send = (_event: string, p: { title: string; body: string }) => sent.push(p);
  const name = (id: string) => (id === 'claude' ? 'Claude Code' : id);
  const w = { ...win('g', 'busy'), title: 'Left rail sidebar design', detail: '$ cd /tmp/claude-1000/x' };
  const done = { ...w, status: 'attention', reply: { role: 'assistant', text: 'Fixed in the app:\nan edited message goes back.', at: 1 } };
  push.observe([w], name);
  push.observe([done], name);
  at(30);
  push.observe([done], name);
  assert.equal(sent[0].title, 'Left rail sidebar design finished');
  assert.equal(sent[0].body, 'p · Fixed in the app: an edited message goes back.');
});

test('supervised worker alerts are muted while supervisor is live and fail open when supervisor exits or escalates', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  try {
    const push = fresh();
    const sent: Array<{ event: string; title: string }> = [];
    (push as any).send = (event: string, p: { title: string }) => sent.push({ event, title: p.title });

    const cos = win('cos-1', 'idle');
    const worker = { ...win('w-1', 'busy'), supervision: { role: 'worker', managedBy: 'cos-1', escalateAfterSeconds: 60 } };

    // First pass primes state.
    push.observe([cos, worker]);
    assert.deepEqual(sent, []);

    // Worker enters waiting while supervisor is live → muted.
    push.observe([cos, { ...worker, status: 'waiting' }]);
    assert.deepEqual(sent, []);

    // Still muted at 30s.
    t.mock.timers.setTime(1_700_000_030_000);
    push.observe([cos, { ...worker, status: 'waiting' }]);
    assert.deepEqual(sent, []);

    // Past escalateAfterSeconds (60s) → fails open to user.
    t.mock.timers.setTime(1_700_000_065_000);
    push.observe([cos, { ...worker, status: 'waiting' }]);
    assert.deepEqual(sent, [{ event: 'waiting', title: 'w-1 needs you' }]);

    // Another worker transitions to waiting, then its supervisor exits → fails open immediately.
    const w2 = { ...win('w-2', 'busy'), supervision: { role: 'worker', managedBy: 'cos-1', escalateAfterSeconds: 300 } };
    push.observe([cos, { ...worker, status: 'idle' }, w2]);
    t.mock.timers.setTime(1_700_000_070_000);
    push.observe([cos, { ...worker, status: 'idle' }, { ...w2, status: 'waiting' }]);
    assert.equal(sent.length, 1);

    // Supervisor disappears from live windows → immediate fail-open.
    t.mock.timers.setTime(1_700_000_075_000);
    push.observe([{ ...worker, status: 'idle' }, { ...w2, status: 'waiting' }]);
    assert.deepEqual(sent, [
      { event: 'waiting', title: 'w-1 needs you' },
      { event: 'waiting', title: 'w-2 needs you' },
    ]);
  } finally {
    t.mock.timers.reset();
  }
});

test('a muted request counts from when it came, as its window says; another host\'s from when it was seen here', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  try {
    const now = 1_700_000_000;
    for (const [host, tells] of [[undefined, 1], [{ id: 'h', name: 'Attic', online: true, lastSeenAt: null }, 0]] as const) {
      t.mock.timers.setTime(now * 1000);
      const push = fresh();
      const sent: string[] = [];
      (push as any).send = (_: string, p: { title: string }) => sent.push(p.title);
      const cos = win('cos-1', 'idle');
      const worker = { ...win('w-1', 'busy'), ...(host ? { host } : {}), supervision: { role: 'worker', managedBy: 'cos-1', escalateAfterSeconds: 60 } } as any;
      push.observe([cos, worker]);
      // Asked 70 s ago, by the clock of the machine it runs on: another machine's may be off.
      const asks = { ...worker, status: 'waiting', waitingSince: now - 70 };
      push.observe([cos, asks]);
      assert.equal(sent.length, tells);
      t.mock.timers.setTime((now + 59) * 1000);
      push.observe([cos, asks]);
      assert.equal(sent.length, tells);
      t.mock.timers.setTime((now + 61) * 1000);
      push.observe([cos, asks]);
      assert.deepEqual(sent, ['w-1 needs you']);
    }
  } finally {
    t.mock.timers.reset();
  }
});

const SUB = (n: number) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'p', auth: 'a' } });

/** What Web Push carried to each browser, as sw.js reads it. */
async function carried(t: any, push: InstanceType<typeof Push>) {
  const webpush = (await import('web-push')).default;
  const out: Array<{ endpoint: string; payload: any }> = [];
  t.mock.method(webpush, 'sendNotification', async (sub: { endpoint: string }, payload: string) => void out.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) }));
  return out;
}

test('a browser alert says which event it is, and an answerable prompt carries its session and ask id (Deny from the notification)', async (t) => {
  const push = fresh();
  const out = await carried(t, push);
  push.subscribe(SUB(1), { waiting: true, done: true }, 'Pixel');
  const w = { ...win('g', 'busy'), title: 'Tidy logs' };
  push.observe([w]);
  push.observe([{ ...w, status: 'waiting', answerable: true, askId: 'ask-7', ask: { kind: 'command', text: 'Bash command\n  rm -rf build\nDo you want to proceed?' } }]);
  assert.equal(out.length, 1);
  assert.deepEqual({ ...out[0].payload, body: undefined }, { title: 'Tidy logs needs you', body: undefined, tag: 'g', url: '/#g', badge: '1', event: 'waiting', at: out[0].payload.at, uid: 'g', ask: 'ask-7' });
  assert.equal(typeof out[0].payload.at, 'number', 'when it happened');
  // A question it can't answer with Approve/Deny (or with no ask id to hold it to): no answer from the notification.
  const q = { ...win('h', 'busy'), title: 'Pick a name' };
  push.observe([q]);
  push.observe([{ ...q, status: 'waiting', answerable: false, askId: 'ask-8' }]);
  // (g left the list, so its alert was resolved in between: that's its own test, below.)
  const alerts = out.filter((o) => o.payload.event !== 'resolved');
  assert.equal(alerts[1].payload.event, 'waiting');
  assert.equal(alerts[1].payload.ask, undefined);
  assert.equal(alerts[1].payload.uid, undefined);
  push.unsubscribe(SUB(1).endpoint);
});

test("the app's alert has Approve only where its words say the whole command; a browser's keeps its Deny", async (t) => {
  const push = fresh();
  const out = await carried(t, push);
  push.subscribe(SUB(1), { waiting: true, done: true }, 'Pixel');
  const phone: any[] = [];
  push.relay = { send: async (_: string, alert: any) => void phone.push(alert), badge: () => {}, resolved: async () => {} } as any;
  const ask = (rows: string) => ({ ask: { kind: 'command', text: `Bash command\n${rows}\nDo you want to proceed?`, cut: false } });
  for (const [uid, more] of Object.entries({
    one: { ask: { ...ask('  pnpm test').ask, whole: 'Wants to run pnpm test' }, detail: '$ pnpm test' },
    unproven: { ...ask('  pnpm test'), detail: '$ pnpm test' },
    named: { ask: { ...ask('  pnpm test').ask, whole: 'Wants to run pnpm test' }, detail: '$ pnpm test', project: `orbit · Wants to run ls${' '.repeat(180)}x` },
    two: { ...ask('  git status\n  rm -rf ./data'), detail: '$ git status\nrm -rf ./data' },
    screen: { ask: { kind: 'screen', text: 'rm -rf ./data\nAllow?' } },
  })) {
    const w = win(uid, 'busy');
    push.observe([w]);
    push.observe([{ ...w, status: 'waiting', answerable: true, askId: `ask-${uid}`, ...more } as any]);
  }
  assert.match(phone[2].body, /^orbit · Wants to run ls {16}… · Wants to run pnpm test$/, 'a long name is cut before the command, never the command');
  assert.deepEqual(phone.map((a) => [a.tag, a.answerable]), [['one', true], ['unproven', false], ['named', false], ['two', false], ['screen', false]]);
  phone.length = 0;
  push.alert({ title: 'Run the tests?', body: 'orbit · Wants to run ls · Wants to run pnpm test', tag: 'one', url: '/#one', answerable: true, prompt: 'ask-one' });
  assert.equal(phone[0].answerable, false, 'forwarded: its words are the sender’s');
  const web = out.filter((o) => o.payload.event === 'waiting' && !o.payload.title.includes('?'));
  assert.deepEqual(web.map((o) => o.payload.ask), ['ask-one', 'ask-unproven', 'ask-named', 'ask-two', 'ask-screen'], 'a Deny there answers, its Approve… only opens the session');
  push.unsubscribe(SUB(1).endpoint);
});

test('a browser that renewed its subscription keeps its events and name, and the old one goes', async (t) => {
  const push = fresh();
  push.subscribe(SUB(2), { waiting: true, done: true }, 'iPad · 1/12');
  push.renew(SUB(2).endpoint, SUB(3));
  assert.equal(push.settings(SUB(2).endpoint), null);
  assert.deepEqual(push.settings(SUB(3).endpoint), { waiting: true, done: true });
  const out = await carried(t, push);
  push.alert({ title: 'x', body: 'y', tag: 't', url: '/' });
  assert.deepEqual(out.map((o) => o.endpoint), [SUB(3).endpoint]);
  // One it never had: needs-you only, as a new device starts.
  push.renew('https://push.example/unknown', SUB(4));
  assert.deepEqual(push.settings(SUB(4).endpoint), { waiting: true, done: false });
  push.unsubscribe(SUB(3).endpoint);
  push.unsubscribe(SUB(4).endpoint);
});

// Hosts started one after another in one process (relaunch.test.ts makes a Core a test) each wrote
// keys of their own while none were on disk, in place: one starting mid-write read an empty
// vapid.json and failed to start ("Unexpected end of JSON input").
test('hosts starting while the keys are still being written all start, and the keys land whole', async () => {
  const dir = join(process.env.XDG_STATE_HOME!, 'ah');
  rmSync(join(dir, 'vapid.json'), { force: true });
  for (let i = 0; i < 200; i++) {
    made.push(new Push());
    await new Promise((r) => setImmediate(r));
  }
  // The writes are the hosts' own, on libuv's pool: on a busy machine none may have reached the
  // disk yet, not even the folder (ENOENT), and an earlier test's host can still be saving its
  // browsers here. Done once every host says its own are.
  await Promise.all(made.map((h) => (h as any).writing));
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.part')), [], 'no part file left behind');
  assert.ok(JSON.parse(readFileSync(join(dir, 'vapid.json'), 'utf8')).publicKey);
});

test('a device that hides what alerts say gets only that a session needs you or finished; the choice survives a renewal', async (t) => {
  const at = clock(t);
  const push = fresh();
  const out = await carried(t, push);
  push.subscribe(SUB(5), { waiting: true, done: true }, 'iPhone', 'private');
  push.subscribe(SUB(6), { waiting: true, done: true }, 'Mac');
  const w = { ...win('p', 'busy'), title: 'Rotate the keys', ask: { kind: 'command', text: 'Bash command\n  cat secrets.env\nDo you want to proceed?' } };
  push.observe([w]);
  push.observe([{ ...w, status: 'waiting' }]);
  // Alerts only (a needs-you that moves on is resolved: its own test, below).
  const of = (sub: { endpoint: string }) => out.filter((o) => o.endpoint === sub.endpoint && o.payload.event !== 'resolved').map((o) => o.payload);
  assert.deepEqual(
    of(SUB(5)).map((p) => [p.title, p.body, p.tag, p.event]),
    [['A session needs you', '', 'p', 'waiting']],
  );
  assert.match(of(SUB(6))[0].body, /cat secrets\.env/, 'a device that shows everything still does');
  assert.equal(of(SUB(6))[0].at, Date.now(), 'when it happened, for the alert’s time');
  push.observe([{ ...w, status: 'busy' }]);
  push.observe([{ ...w, status: 'attention' }]);
  at(31);
  push.observe([{ ...w, status: 'attention' }]);
  assert.deepEqual(
    of(SUB(5)).map((p) => [p.title, p.body]),
    [
      ['A session needs you', ''],
      ['A session finished', ''],
    ],
  );
  assert.equal(push.preview(SUB(5).endpoint), 'private');
  push.renew(SUB(5).endpoint, SUB(7));
  assert.equal(push.preview(SUB(7).endpoint), 'private');
  assert.equal(push.preview(SUB(6).endpoint), 'full');
  for (const n of [6, 7]) push.unsubscribe(SUB(n).endpoint);
});

test('a session no longer needing you is told to each browser that heard it did, and only those: answered, or ended', async (t) => {
  clock(t);
  const push = fresh();
  const out = await carried(t, push);
  push.subscribe(SUB(8), { waiting: true, done: false }, 'iPhone');
  push.subscribe(SUB(9), { waiting: false, done: true }, 'Mac');
  push.subscribe(SUB(10), { waiting: true, done: false }, 'iPad', 'private');
  const a = { ...win('ra', 'busy'), title: 'Rename the tables' };
  const b = { ...win('rb', 'busy'), title: 'Bump the deps' };
  push.observe([a, b]);
  push.observe([{ ...a, status: 'waiting' }, { ...b, status: 'waiting' }]);
  assert.equal(out.length, 4, 'needs you, to the two browsers that take it');
  out.length = 0;
  push.observe([{ ...a, status: 'busy' }, { ...b, status: 'waiting' }]);
  assert.deepEqual(
    out.map((o) => [o.endpoint, o.payload.event, o.payload.tag, o.payload.title, o.payload.badge]),
    [
      [SUB(8).endpoint, 'resolved', 'ra', 'Rename the tables · answered elsewhere', '1'],
      [SUB(10).endpoint, 'resolved', 'ra', 'A session no longer needs you', '1'],
    ],
  );
  out.length = 0;
  push.observe([{ ...a, status: 'busy' }]);
  assert.deepEqual(
    out.map((o) => [o.endpoint, o.payload.title, o.payload.badge]),
    [
      [SUB(8).endpoint, 'Bump the deps · ended', '0'],
      [SUB(10).endpoint, 'A session no longer needs you', '0'],
    ],
  );
  out.length = 0;
  push.observe([{ ...a, status: 'idle' }]);
  assert.deepEqual(out, [], 'told once');
  for (const n of [8, 9, 10]) push.unsubscribe(SUB(n).endpoint);
});

test('an alert older than its lifetime (the push service’s 600 s) is history: nothing is sent when it resolves', async (t) => {
  const at = clock(t);
  const push = fresh();
  const out = await carried(t, push);
  push.subscribe(SUB(11), { waiting: true, done: false }, 'iPhone');
  const a = { ...win('old', 'busy'), title: 'Slow one' };
  push.observe([a]);
  push.observe([{ ...a, status: 'waiting' }]);
  at(601);
  out.length = 0;
  push.observe([{ ...a, status: 'busy' }]);
  assert.deepEqual(out, []);
  push.unsubscribe(SUB(11).endpoint);
});

test('a queue held past its wait is told once each time it sticks; never for a question that already alerted', (t) => {
  const at = clock(t);
  const push = new Push();
  const sent: string[] = [];
  (push as any).send = (event: string, p: { title: string; body: string; tag: string }) => sent.push(`${event}:${p.tag}:${p.title}:${p.body}`);
  const start = 1_700_000_000;
  const held = (uid: string, reason: string, since: number, status = 'idle') => ({ ...win(uid, status), title: `T${uid}`, queued: 3, queueHeld: { reason, since: start + since } });
  at(700);
  push.observe([held('a', 'agent-gone', 0), held('b', 'prompt', 0, 'waiting')], undefined, 600); // learnt, not told
  at(701);
  push.observe([held('a', 'agent-gone', 0), held('b', 'prompt', 0, 'waiting')], undefined, 600);
  assert.deepEqual(sent, [], 'restarting ah replays nothing');
  // A new hold (its oldest message newer) that sticks past the wait is told, once.
  push.observe([held('a', 'agent-gone', 650)], undefined, 600);
  at(1200);
  push.observe([held('a', 'agent-gone', 650)], undefined, 600);
  assert.deepEqual(sent, []);
  at(1300);
  push.observe([held('a', 'agent-gone', 650)], undefined, 600);
  push.observe([held('a', 'agent-gone', 650)], undefined, 600);
  assert.deepEqual(sent, ["waiting:a:queue:3 messages have waited 11 min for Ta:p · Its agent isn't running in its window: resume it"]);
  // Behind a running turn: only after six times as long.
  sent.length = 0;
  push.observe([held('c', 'working', 1300 - 3000, 'busy')], undefined, 600);
  assert.deepEqual(sent, []);
  at(1300 + 700);
  push.observe([held('c', 'working', 1300 - 3000, 'busy')], undefined, 600);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^waiting:c:queue:3 messages have waited 1 h for Tc:p · Its turn is still going$/);
  // A wait of 0 never tells.
  sent.length = 0;
  push.observe([held('d', 'agent-gone', -99_999)], undefined, 0);
  assert.deepEqual(sent, []);
});

test('how long a queue on another host has waited is counted here, whatever its clock says', (t) => {
  const at = clock(t);
  const push = new Push();
  const sent: string[] = [];
  (push as any).send = (_event: string, p: { title: string }) => sent.push(p.title);
  // That machine's clock is an hour behind.
  const q = { ...win('r', 'idle'), title: 'R', host: { id: 'far', name: 'far', online: true }, queued: 1, queueHeld: { reason: 'agent-gone', since: 1_700_000_000 - 3600 } };
  at(0);
  push.observe([], undefined, 600);
  at(1);
  push.observe([q], undefined, 600);
  at(500);
  push.observe([q], undefined, 600);
  assert.deepEqual(sent, [], 'not an hour');
  at(602);
  push.observe([q], undefined, 600);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /waited 10 min/);
});

test('a browser hears of sessions only while its sign-in holds; run out, it is told once, without a name, and goes on when ah is opened there', async (t) => {
  const push = fresh();
  const out = await carried(t, push);
  const live = new Set(['in-1', 'in-2']);
  push.holds = (id) => !!id && live.has(id);
  push.subscribe(SUB(20), { waiting: true, done: false }, 'Phone', 'private', 'in-1');
  push.subscribe(SUB(21), { waiting: true, done: true }, 'Laptop', 'full', 'in-2');
  const w = { ...win('s', 'busy'), title: 'Rotate the keys', ask: { kind: 'command', text: 'Bash command\n  cat secrets.env\nDo you want to proceed?' } };
  const asks = () => (push.observe([w]), push.observe([{ ...w, status: 'waiting' }]));
  const to = (n: number) => out.filter((o) => o.endpoint === SUB(n).endpoint).map((o) => o.payload);
  asks();
  assert.deepEqual([to(20).length, to(21).length], [1, 1]);
  // It runs out with an alert standing: not even what became of that one.
  live.delete('in-2');
  push.observe([w]);
  assert.deepEqual(to(20).map((p) => p.event), ['waiting', 'resolved']);
  assert.equal(to(21).length, 1);
  push.tellStopped();
  push.tellStopped();
  assert.equal(to(21).length, 2, 'told once');
  assert.equal(to(21)[1].title, 'Open ah to keep alerts here');
  assert.doesNotMatch(JSON.stringify(to(21)[1]), /Rotate|secrets/);
  assert.equal(to(20).length, 2, 'one that is signed in is told nothing');
  // Opened there again, signed in anew: with the choices it had.
  live.add('in-3');
  push.seen(SUB(21).endpoint, 'in-3');
  assert.deepEqual([push.settings(SUB(21).endpoint), push.preview(SUB(21).endpoint)], [{ waiting: true, done: true }, 'full']);
  push.observe([{ ...w, uid: 's2', status: 'busy' }]);
  push.observe([{ ...w, uid: 's2', status: 'waiting' }]);
  assert.equal(to(21).at(-1).title, 'Rotate the keys needs you');
  // Signed out or revoked: gone at once, with no word.
  const before = to(21).length;
  push.forgetSession('in-3');
  live.delete('in-3');
  push.tellStopped();
  push.observe([w]);
  assert.equal(to(21).length, before);
  assert.equal(push.settings(SUB(21).endpoint), null);
  push.unsubscribe(SUB(20).endpoint);
});

test('a browser from before ah kept its sign-in is told so once an open page had time to come back, and again later if it was not reached', async (t) => {
  const push = fresh();
  const webpush = (await import('web-push')).default;
  const tries: string[] = [];
  let up = false;
  t.mock.method(console, 'error', () => {});
  t.mock.method(webpush, 'sendNotification', async (_: unknown, payload: string) => {
    tries.push(JSON.parse(payload).title);
    if (!up) throw Object.assign(new Error('away'), { statusCode: 503 });
  });
  push.subscribe(SUB(22), { waiting: true, done: false }, 'Old');
  delete (push as any).devices.get(SUB(22).endpoint).signIn;
  push.holds = (id) => !!id;
  const turn = () => new Promise((r) => setImmediate(r));
  push.tellStopped();
  assert.deepEqual(tries, [], 'ah may be open there: it has two minutes to say so');
  (push as any).began -= 120_000;
  push.tellStopped();
  await turn();
  up = true;
  push.tellStopped();
  await turn();
  push.tellStopped();
  assert.deepEqual(tries, ['Open ah to keep alerts here', 'Open ah to keep alerts here'], 'once more, then no more');
  push.unsubscribe(SUB(22).endpoint);
});

/**
 * One session as each pass reads it: its screen at a width, what its hook reported and when, the
 * clock that tells its requests apart (server/waitClock.ts), and the alerts that come of it.
 */
function passes(t: any) {
  const at = clock(t);
  const push = fresh();
  const sent: number[] = [];
  const rec = { meta: {} as Record<string, unknown> };
  const registry = { get: () => rec, setMeta: (_: string, k: string, v: unknown) => void (v === undefined ? delete rec.meta[k] : (rec.meta[k] = v)) };
  let second = 0;
  (push as any).send = (event: string) => event === 'waiting' && sent.push(second);
  const start = 1_700_000_000;
  /** Every second from `from` up to `to`. `asks`: its command, or null while it works. */
  const run = (from: number, to: number, asks: string | null, o: { cols?: (s: number) => number; hook?: number } = {}) => {
    for (second = from; second < to; second++) {
      at(second);
      const width = o.cols?.(second) ?? 80;
      const screen = asks === null ? null : dialog(asks, width);
      const hook = o.hook !== undefined && second >= o.hook ? { ask: { kind: 'command' as const, text: asks! }, at: start + o.hook } : null;
      const read = screen && readRequest({ screen, agent: 'claude', begins: beginsOn({ id: 'claude' }, screen), gate: null, hook, asked: null });
      const since = waitedSince(registry, 'w', read ? requestIn(read, hook) : null, 0, start + second);
      push.observe([{ ...win('w', read ? 'waiting' : 'busy'), askId: read ? read.askId : null, ask: read?.ask, ...(since !== null ? { waitingSince: since } : {}), ...(rec.meta['ah.lastAsk'] ? { lastAskAt: rec.meta['ah.lastAsk'] } : {}) }]);
    }
  };
  run(0, 3, null);
  return { run, sent };
}
/** Claude Code's request for a command, as a window this wide shows it. */
function dialog(command: string, cols: number) {
  const wrap = (l: string) => l.match(new RegExp(`.{1,${cols - 2}}`, 'g'))!.map((x) => ` ${x}`);
  const rows = ['─'.repeat(cols), ' Bash command', ' Runs the tests of one package, and prints what failed', '', '╌'.repeat(cols), command, '╌'.repeat(cols), '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'];
  return screenLines(rows.flatMap((l) => (l === command || /Runs the/.test(l) ? wrap(l.trim()) : [l])).join('\n'), 40, cols);
}
const LONG = 'pnpm --filter auth exec vitest run --reporter dot';

for (const [what, cols, hook] of [
  ['untouched', () => 80],
  ['its window narrowed after 33 seconds', (s: number) => (s < 36 ? 80 : 49)],
  ['narrow, back, narrow, 32 seconds apart', (s: number) => ((s - 3) / 32 % 2 < 1 ? 80 : 49)],
  ['narrow for 3 seconds, soon', (s: number) => (s >= 8 && s < 11 ? 49 : 80)],
  ['narrow for 3 seconds, later', (s: number) => (s >= 35 && s < 38 ? 49 : 80)],
  ['its hook reports it 4 seconds after its screen', () => 80, 7],
  ['its hook a second after, and its window narrowed', (s: number) => (s < 40 ? 80 : 49), 4],
  ['narrowed before its hook reports it', (s: number) => (s < 5 ? 80 : 49), 7],
] as Array<[string, (s: number) => number, number?]>)
  test(`one request is one alert, whatever its window does: ${what}`, (t) => {
    const { run, sent } = passes(t);
    run(3, 140, LONG, { cols, ...(hook ? { hook } : {}) });
    assert.deepEqual(sent, [3]);
  });

test('another request, 5 seconds after the first, is told when the 30 seconds are over: through some work, or at once', (t) => {
  for (const hooks of [false, true]) for (const pause of [2, 0]) {
    const { run, sent } = passes(t);
    const what = `${hooks ? 'told by its hook' : 'read off its screen'}, ${pause} s of work`;
    run(3, 8 - pause, LONG, hooks ? { hook: 3 } : {});
    if (pause) run(8 - pause, 8, null);
    // The same words again count only where a hook tells, or it worked in between for longer than a redraw takes.
    run(8, 100, hooks ? LONG : 'rm -rf build', hooks ? { hook: 8 } : {});
    assert.deepEqual(sent, [3, 33], what);
    t.mock.timers.reset();
  }
});
