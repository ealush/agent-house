import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createTlsServer } from 'node:https';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';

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
 * A host with no saved browsers. A Push reads push.json as it starts: an earlier test's last save, still
 * landing (another thread writes it), would give this test its browsers too. So each test waits for them first.
 */
function fresh() {
  for (const file of ['push.json', 'push-told.json']) rmSync(join(process.env.XDG_STATE_HOME!, 'ah', file), { force: true });
  const push = new Push();
  made.push(push);
  return push;
}
/** Every host a test here started with it: their saves share one folder, and go on after the test. */
const made: InstanceType<typeof Push>[] = [];
beforeEach(async () => void (await Promise.all(made.map((p) => p.settled()))));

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
  // One it never had: needs-you only, and no names, which it may have asked for.
  push.renew('https://push.example/unknown', SUB(4));
  assert.deepEqual(push.settings(SUB(4).endpoint), { waiting: true, done: false });
  assert.equal(push.preview(SUB(4).endpoint), 'private');
  // Ah opened there first has said what was chosen: the renewal that comes in after it changes nothing.
  push.subscribe(SUB(4), { waiting: true, done: true }, 'iPad', 'full');
  push.renew('https://push.example/unknown', SUB(4));
  assert.deepEqual([push.settings(SUB(4).endpoint), push.preview(SUB(4).endpoint)], [{ waiting: true, done: true }, 'full']);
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
  await answered();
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

test('an alert that has stood for long is taken back too: it stays as long as its request waits', async (t) => {
  const at = clock(t);
  const push = fresh();
  const out = await carried(t, push);
  push.subscribe(SUB(11), { waiting: true, done: false }, 'iPhone');
  const a = { ...win('old', 'busy'), title: 'Slow one' };
  push.observe([a]);
  push.observe([{ ...a, status: 'waiting' }]);
  await answered();
  at(601);
  out.length = 0;
  push.observe([{ ...a, status: 'busy' }]);
  assert.deepEqual(out.map((o) => o.payload.title), ['Slow one · answered elsewhere']);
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

/** What each send comes to: `fails` says why one isn't taken (a status, null for no answer, or why there was no way there), or undefined. */
async function pushed(t: any, push: InstanceType<typeof Push>) {
  const webpush = (await import('web-push')).default;
  const out: Array<{ endpoint: string; payload: any; ttl: number; topic?: string; timeout?: number }> = [];
  const how: { fails: (endpoint: string) => number | string | null | undefined } = { fails: () => undefined };
  t.mock.method(webpush, 'sendNotification', async (sub: any, payload: string, o: any) => {
    out.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), ttl: o.TTL, topic: o.topic, timeout: o.timeout });
    const status = how.fails(sub.endpoint);
    o.agent.stood = typeof status !== 'string';
    if (status !== undefined) throw Object.assign(new Error('not taken'), status === null ? {} : typeof status === 'string' ? { code: status } : { statusCode: status });
    return {} as any;
  });
  t.mock.method(console, 'error', () => {});
  t.after(() => { for (const endpoint of [...(push as any).devices.keys()]) push.unsubscribe(endpoint); });
  return { out, how };
}
/** Lets what was sent be answered. */
const answered = () => new Promise((r) => setImmediate(r));

test('a needs-you is kept for a device that is away as long as it waits, and what takes it back replaces it there', async (t) => {
  const at = clock(t);
  const push = fresh();
  const { out } = await pushed(t, push);
  push.subscribe(SUB(20), { waiting: true, done: true }, 'iPhone');
  const a = { ...win('kept', 'busy'), title: 'Rename the tables' };
  push.observe([a]);
  push.observe([{ ...a, status: 'waiting', askId: 'a1' }]);
  await answered();
  assert.ok(out[0].ttl >= 7 * 86_400, `kept for ${out[0].ttl} s`);
  assert.match(out[0].topic ?? '', /^[\w-]{1,32}$/);
  assert.ok(!Buffer.from(out[0].topic!, 'base64url').toString().includes('kept') && !out[0].topic!.includes('kept'), 'the push service learns no session');
  // Hours later, on another device.
  at(5 * 3600);
  push.observe([{ ...a, status: 'busy' }]);
  await answered();
  assert.deepEqual([out.length, out[1].payload.event, out[1].payload.title], [2, 'resolved', 'Rename the tables · answered elsewhere']);
  assert.deepEqual([out[1].topic, out[1].ttl], [out[0].topic, out[0].ttl], 'in its place, for as long');
  // Another session's is its own, and "finished" is news for ten minutes.
  push.observe([{ ...a, status: 'attention' }, win('other', 'waiting')]);
  at(5 * 3600 + 31);
  push.observe([{ ...a, status: 'attention' }, win('other', 'waiting')]);
  const [other, done] = ['waiting', 'done'].map((e) => out.slice(2).find((o) => o.payload.event === e)!);
  assert.notEqual(other.topic, out[0].topic);
  assert.deepEqual([done.ttl, done.topic], [600, undefined]);
});

test("a needs-you its push service didn't take is tried again while it waits, less and less often, and never after", async (t) => {
  const at = clock(t);
  const push = fresh();
  const { out, how } = await pushed(t, push);
  push.subscribe(SUB(21), { waiting: true, done: false }, 'iPhone');
  push.subscribe(SUB(22), { waiting: true, done: false }, 'Mac');
  const a = { ...win('again', 'busy'), title: 'Bump the deps' };
  const see = async (s: number, w: object) => (at(s), push.observe([{ ...a, ...w }]), await answered());
  how.fails = (e) => (e === SUB(21).endpoint ? 503 : undefined);
  await see(0, {});
  await see(1, { status: 'waiting', askId: 'a1' });
  const tries: number[] = [];
  for (let s = 2; s < 3600; s++) {
    const n = out.length;
    await see(s, { status: 'waiting', askId: 'a1' });
    if (out.length > n) tries.push(s);
  }
  assert.equal(out.filter((o) => o.endpoint === SUB(22).endpoint).length, 1, 'the one that took it hears it once');
  assert.ok(tries[0] <= 60 && tries.length >= 5 && tries.length <= 12, `tried again at ${tries}`);
  assert.ok(out[0].timeout! > 0, 'one that never answers is given up on');
  // It goes through at last: once.
  how.fails = () => undefined;
  for (let s = 3600; s < 5400; s += 5) await see(s, { status: 'waiting', askId: 'a1' });
  const last = out.filter((o) => o.endpoint === SUB(21).endpoint);
  assert.equal(last.length, tries.length + 2);
  assert.equal(last.at(-1)!.payload.at, last[0].payload.at, 'with the time it happened');

  // Answered while it's still owed: nobody is told it needs them any more. What takes it back is tried again too.
  how.fails = (e) => (e === SUB(21).endpoint ? 503 : undefined);
  await see(6000, { status: 'busy' });
  await see(6001, { status: 'waiting', askId: 'a2' });
  await see(6002, { status: 'busy' });
  how.fails = () => undefined;
  const n = out.length;
  for (let s = 6003; s < 7000; s += 5) await see(s, { status: 'busy' });
  assert.deepEqual(out.slice(n).map((o) => [o.endpoint, o.payload.event]), [[SUB(21).endpoint, 'resolved']]);
});

test('one still on its way as its session is answered never stands in the place of what took it back', async (t) => {
  const at = clock(t);
  const push = fresh();
  const webpush = (await import('web-push')).default;
  const landed: string[] = [];
  let land!: () => void;
  t.mock.method(webpush, 'sendNotification', async (_: any, payload: string) => {
    const { event } = JSON.parse(payload);
    if (event === 'waiting') await new Promise<void>((r) => (land = r));
    landed.push(event);
    return {} as any;
  });
  push.subscribe(SUB(23), { waiting: true, done: false }, 'iPhone');
  t.after(() => push.unsubscribe(SUB(23).endpoint));
  const a = win('slow', 'busy');
  push.observe([a]);
  push.observe([{ ...a, status: 'waiting' }]);
  at(2);
  push.observe([a]);
  await answered();
  assert.deepEqual(landed, []);
  land();
  await answered();
  assert.deepEqual(landed, ['waiting', 'resolved']);
  // Nor does the next request, or its end, while one is on its way; and none goes twice.
  at(60);
  push.observe([{ ...a, status: 'waiting' }]);
  push.observe([a]);
  at(120);
  push.observe([{ ...a, status: 'waiting' }]);
  await answered();
  land();
  await answered();
  land();
  await answered();
  assert.deepEqual(landed, ['waiting', 'resolved', 'waiting', 'waiting'], 'the one between was already history');
});

test('answered while ah was down: the browsers that were told hear it when ah is back', async (t) => {
  // Earlier tests' hosts save into the same folder.
  await Promise.all(made.map((p) => p.settled()));
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const before = fresh();
  const { out } = await pushed(t, before);
  before.subscribe(SUB(24), { waiting: true, done: false }, 'iPhone');
  const [a, b, c] = ['down-a', 'down-b', 'down-c'].map((u) => ({ ...win(u, 'busy'), title: u }));
  const waits = (w: object) => ({ ...w, status: 'waiting', askId: 'x' }) as any;
  before.observe([a, b, c]);
  before.observe([a, b, c].map(waits));
  await before.settled();
  assert.equal(out.length, 3);
  await answered();
  out.length = 0;
  t.mock.timers.setTime(1_700_007_200_000);
  const push = new Push();
  made.push(push);
  const titles = () => out.splice(0).map((o) => o.payload.title);
  // One was answered meanwhile, one still waits, one isn't listed yet: its machine is still coming back.
  push.observe([a, waits(b)]);
  assert.deepEqual(titles(), ['down-a · answered elsewhere'], 'and no needs-you is said again');
  push.observe([a, waits(b), waits(c)]);
  assert.deepEqual(titles(), []);
  push.observe([a, b]);
  assert.deepEqual(titles(), ['down-b · answered elsewhere', 'down-c · ended']);
  // One that never comes back has ended, once it had the time to.
  await answered();
  push.observe([a, waits(b)]);
  await answered();
  assert.deepEqual(titles(), ['down-b needs you']);
  await push.settled();
  const third = new Push();
  made.push(third);
  third.observe([a]);
  assert.deepEqual(titles(), []);
  t.mock.timers.setTime(1_700_007_500_000);
  third.observe([a]);
  assert.deepEqual(titles(), ['down-b · ended']);
  await third.settled();
});

test('one still owed goes by what the browser wants by then: not at all once turned off, without a name once private, and to its new address', async (t) => {
  const at = clock(t);
  const push = fresh();
  const { out, how } = await pushed(t, push);
  const all = { waiting: true, done: true };
  for (const n of [40, 41, 42]) push.subscribe(SUB(n), all, `n${n}`);
  const a = { ...win('owed', 'busy'), title: 'Rotate the keys' };
  const see = async (s: number, status: string) => (at(s), push.observe([{ ...a, status } as any]), await answered());
  await see(0, 'busy');
  how.fails = () => 503;
  await see(1, 'waiting');
  how.fails = () => undefined;
  out.length = 0;
  push.subscribe(SUB(40), { waiting: false, done: true }, 'off');
  push.subscribe(SUB(41), all, 'private', 'private');
  push.renew(SUB(42).endpoint, SUB(43));
  for (let s = 40; s < 2000; s += 10) await see(s, 'waiting');
  assert.deepEqual(out.map((o) => [o.endpoint, o.payload.title]).sort(), [[SUB(41).endpoint, 'A session needs you'], [SUB(43).endpoint, 'Rotate the keys needs you']]);
});

test('nothing is taken back that never got there, a refusal that will not change ends it, and what takes one back is given up on in the end', async (t) => {
  const at = clock(t);
  const push = fresh();
  const { out, how } = await pushed(t, push);
  for (const n of [44, 45, 46]) push.subscribe(SUB(n), { waiting: true, done: false }, `n${n}`);
  const a = win('back', 'busy');
  const see = async (s: number, status: string) => (at(s), push.observe([{ ...a, status } as any]), await answered());
  const count = (n: number) => out.filter((o) => o.endpoint === SUB(n).endpoint).length;
  await see(0, 'busy');
  // One never answers, one refuses for good, one takes it.
  how.fails = (e) => (e === SUB(44).endpoint ? null : e === SUB(45).endpoint ? 403 : undefined);
  await see(1, 'waiting');
  for (let s = 40; s < 2000; s += 10) await see(s, 'waiting');
  assert.equal(count(45), 1, 'not asked again');
  assert.equal(count(46), 1);
  assert.equal(count(44), 3, 'it may have had all three');
  how.fails = () => 503;
  out.length = 0;
  for (let s = 2000; s < 3 * 86_400; s += 300) await see(s, 'busy');
  assert.equal(count(45), 0, 'nothing stands there');
  assert.equal(count(44), 3, 'one that never answered may have it: three tries');
  assert.ok(count(46) > 20 && count(46) <= 100, `tried ${count(46)} times`);
  assert.ok(out.at(-1)!.payload.at < Date.now() - 86_400_000, 'and no more');
  how.fails = () => undefined;
  out.length = 0;
  await see(3 * 86_400 + 1000, 'busy');
  assert.equal(out.length, 0);
});

test('one request rings three times at most where no answer comes in time, the next one rings anew; with no way to the push service it goes on trying', async (t) => {
  const at = clock(t);
  const push = fresh();
  const { out, how } = await pushed(t, push);
  for (const n of [51, 52]) push.subscribe(SUB(n), { waiting: true, done: false }, `n${n}`);
  const a = win('late', 'busy');
  const see = async (s: number, status: string, asked?: number) => (at(s), push.observe([{ ...a, status, waitingSince: asked, lastAskAt: asked } as any]), await answered());
  const rings = (n: number) => out.filter((o) => o.endpoint === SUB(n).endpoint && o.payload.event === 'waiting').length;
  await see(0, 'busy');
  how.fails = (e) => (e === SUB(51).endpoint ? null : 'ENOTFOUND');
  for (let s = 10; s < 7200; s += 10) await see(s, 'waiting', 10);
  assert.equal(rings(51), 3);
  assert.ok(rings(52) > 8, `tried ${rings(52)} times`);
  how.fails = (e) => (e === SUB(51).endpoint ? null : undefined);
  out.length = 0;
  for (let s = 7200; s < 9000; s += 10) await see(s, 'waiting', 10);
  assert.deepEqual([rings(51), rings(52)], [0, 1]);
  out.length = 0;
  for (let s = 9000; s < 12_000; s += 10) await see(s, 'waiting', 9000);
  assert.deepEqual([rings(51), rings(52)], [3, 1], 'something else is asked');
  how.fails = () => null;
  out.length = 0;
  for (let s = 12_000; s < 20_000; s += 10) await see(s, 'busy');
  assert.deepEqual([51, 52].map((n) => out.filter((o) => o.endpoint === SUB(n).endpoint && o.payload.event === 'resolved').length), [3, 3], 'so is what takes it back, also from one that surely has it');
});

test('a network that swallows everything has no alert: ah goes on trying, and goes on taking back one that stands; a push service that heard it and never answers has three', async (t) => {
  // Real connections: one never gets past the first hello, the other takes the whole request.
  const dir = mkdtempSync(join(tmpdir(), 'ah-tls-'));
  const [key, cert] = ['key.pem', 'cert.pem'].map((f) => join(dir, f));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const trusted = tls.getCACertificates('default');
  tls.setDefaultCACertificates([...trusted, readFileSync(cert, 'utf8')]);
  const heard = { swallows: 0, hears: 0 };
  const open = new Set<Socket>();
  const kept = (socket: Socket) => (open.add(socket), socket.on('error', () => {}));
  let answers = false;
  const swallows = createServer((socket) => kept(socket).once('data', () => heard.swallows++));
  const hears = createTlsServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => void req.resume().on('end', () => { heard.hears++; if (answers) res.writeHead(201).end(); }));
  hears.on('connection', kept);
  const port = async (server: Server) => (await new Promise<void>((up) => server.listen(0, 'localhost', up)), (server.address() as AddressInfo).port);
  const [nowhere, somewhere] = [await port(swallows), await port(hears)];
  t.after(() => {
    tls.setDefaultCACertificates(trusted);
    for (const socket of open) socket.destroy();
    swallows.close();
    hears.close();
  });
  t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 9e11 });
  const push = fresh();
  const browser = createECDH('prime256v1');
  const keys = { p256dh: browser.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
  const [lost, silent] = [`https://localhost:${nowhere}/lost`, `https://localhost:${somewhere}/silent`];
  for (const endpoint of [lost, silent]) push.subscribe({ endpoint, keys }, { waiting: true, done: false }, 'Pixel');
  t.after(() => [lost, silent].forEach((endpoint) => push.unsubscribe(endpoint)));
  const real = (ms: number) => new Promise((r) => setInterval(r, ms).unref());
  /** One look, what it sends got there (or as far as it gets), and no answer in time. */
  const see = async (status: string, more: { swallows: number; hears: number }) => {
    const want = { swallows: heard.swallows + more.swallows, hears: heard.hears + more.hears };
    push.observe([{ ...win('swallowed', status), waitingSince: 9e8, lastAskAt: 9e8 } as any]);
    for (let n = 0; n < 200 && (heard.swallows < want.swallows || heard.hears < want.hears); n++) await real(10);
    await real(20);
    assert.deepEqual(heard, want);
    t.mock.timers.tick(30_000);
    await real(5);
    // Long enough for the next try.
    t.mock.timers.tick(3_600_000);
  };
  await see('busy', { swallows: 0, hears: 0 });
  for (let n = 0; n < 3; n++) await see('waiting', { swallows: 1, hears: 1 });
  for (let n = 0; n < 3; n++) await see('waiting', { swallows: 1, hears: 0 });
  // It took one after all, and then its network goes: what takes that back goes on being tried too.
  (push as any).webAlerted.get('swallowed').endpoints.add(lost);
  for (let n = 0; n < 3; n++) await see('busy', { swallows: 1, hears: 1 });
  for (let n = 0; n < 3; n++) await see('busy', { swallows: 1, hears: 0 });
});

test('an answer cut off in the middle holds up nothing: web-push never ends that one, ah does', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 9e11 });
  const push = fresh();
  const { out } = await pushed(t, push);
  const webpush = (await import('web-push')).default;
  const says = webpush.sendNotification;
  let cut = true;
  t.mock.method(webpush, 'sendNotification', (...a: any[]) => { const said = (says as any)(...a); return cut ? new Promise(() => {}) : said; });
  push.subscribe(SUB(49), { waiting: true, done: false }, 'n49');
  const a = win('cut', 'busy');
  const see = async (status: string, askId?: string) => (push.observe([{ ...a, status, askId } as any]), await answered());
  await see('busy');
  await see('waiting', 'a');
  cut = false;
  await see('busy');
  t.mock.timers.tick(40_000);
  await answered();
  await see('waiting', 'b');
  assert.deepEqual(out.map((o) => o.payload.event), ['waiting', 'resolved', 'waiting']);
});

test('an alert whose push service never answered may be there: it is taken back once answered, and has no name left once its sign-in ends', async (t) => {
  const at = clock(t);
  const push = fresh();
  const { out, how } = await pushed(t, push);
  for (const n of [47, 48]) push.subscribe(SUB(n), { waiting: true, done: false }, `n${n}`, 'full', `s${n}`);
  const a = { ...win('maybe', 'busy'), title: 'Rotate the keys' };
  const see = async (s: number, status: string) => (at(s), push.observe([{ ...a, status } as any]), await answered());
  await see(0, 'busy');
  how.fails = () => null;
  await see(1, 'waiting');
  how.fails = () => undefined;
  out.length = 0;
  push.forgetSession('s48');
  await answered();
  assert.deepEqual(out.map((o) => [o.endpoint, o.payload.title]), [[SUB(48).endpoint, 'A session needed you']]);
  out.length = 0;
  await see(10, 'busy');
  assert.deepEqual(out.map((o) => [o.endpoint, o.payload.title]), [[SUB(47).endpoint, 'Rotate the keys · answered elsewhere']]);
});

test('a browser its push service calls gone before the new subscription comes in keeps what it chose: no names, and Finished', async (t) => {
  clock(t);
  const push = fresh();
  const { out, how } = await pushed(t, push);
  for (const [n, gone] of [[60, 410], [61, 404]] as const) {
    push.subscribe(SUB(n), { waiting: true, done: true }, 'Pixel', 'private');
    how.fails = (e) => (e === SUB(n).endpoint ? gone : undefined);
    push.alert({ title: 'x', body: 'y', tag: 't', url: '/' });
    await answered();
    assert.equal(push.settings(SUB(n).endpoint), null, 'nothing more goes there');
    how.fails = () => undefined;
    push.renew(SUB(n).endpoint, SUB(n + 10));
    assert.deepEqual([push.settings(SUB(n + 10).endpoint), push.preview(SUB(n + 10).endpoint)], [{ waiting: true, done: true }, 'private']);
  }
  out.length = 0;
  push.observe([{ ...win('hush', 'busy'), title: 'Rotate the keys' }]);
  push.observe([{ ...win('hush', 'waiting'), title: 'Rotate the keys' }]);
  assert.deepEqual(out.map((o) => o.payload.title), ['A session needs you', 'A session needs you']);
  // Turned off by hand, it's a new one when it comes back.
  push.unsubscribe(SUB(70).endpoint);
  push.renew(SUB(60).endpoint, SUB(80));
  assert.deepEqual([push.settings(SUB(80).endpoint), push.preview(SUB(80).endpoint)], [{ waiting: true, done: false }, 'private']);
});

test('a browser that renewed its subscription hears that what it was told of is over', async (t) => {
  clock(t);
  const push = fresh();
  const { out } = await pushed(t, push);
  push.subscribe(SUB(25), { waiting: true, done: false }, 'Pixel');
  const a = win('renewed', 'busy');
  push.observe([a]);
  push.observe([{ ...a, status: 'waiting' }]);
  push.renew(SUB(25).endpoint, SUB(26));
  push.observe([a]);
  assert.deepEqual(out.map((o) => [o.endpoint, o.payload.event]), [[SUB(25).endpoint, 'waiting'], [SUB(26).endpoint, 'resolved']]);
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

test("the last alert that didn't get to a browser is remembered for it, with why, until one does", async (t) => {
  // Earlier tests' hosts save into the same folder.
  await Promise.all(made.map((p) => p.settled()));
  const at = clock(t);
  const push = fresh();
  const { out, how } = await pushed(t, push);
  push.subscribe(SUB(30), { waiting: false, done: true }, 'Firefox');
  push.subscribe(SUB(31), { waiting: false, done: true }, 'Mac');
  const a = win('lost', 'busy');
  const finishes = async (s: number) => {
    at(s), push.observe([a]);
    at(s + 1), push.observe([{ ...a, status: 'attention' }]);
    at(s + 40), push.observe([{ ...a, status: 'attention' }]);
    await answered();
  };
  how.fails = (e) => (e === SUB(30).endpoint ? 403 : undefined);
  await finishes(0);
  assert.equal(out.length, 2);
  assert.deepEqual(push.failed(SUB(30).endpoint), { at: Date.now(), status: 403 });
  assert.equal(push.failed(SUB(31).endpoint), null, 'the other one heard it');
  how.fails = (e) => (e === SUB(30).endpoint ? null : undefined);
  await finishes(1000);
  assert.equal(push.failed(SUB(30).endpoint)!.status, null, 'no answer at all');
  // Turned on again, or ah restarted: it's still what happened last.
  await push.settled();
  const next = new Push();
  made.push(next);
  assert.equal(next.failed(SUB(30).endpoint)!.status, null);
  how.fails = () => undefined;
  await finishes(2000);
  assert.equal(push.failed(SUB(30).endpoint), null, 'one got there');
});

test('a test alert goes to the browser that asks for it, and to no other, whatever they take', async (t) => {
  clock(t);
  const push = fresh();
  const { out, how } = await pushed(t, push);
  for (const n of [32, 33, 34]) push.subscribe(SUB(n), { waiting: true, done: true }, `n${n}`);
  assert.equal(await push.test(SUB(33).endpoint), true);
  assert.deepEqual(out.map((o) => [o.endpoint, o.payload.event]), [[SUB(33).endpoint, 'test']]);
  how.fails = () => 500;
  assert.equal(await push.test(SUB(33).endpoint), false);
  assert.equal(push.failed(SUB(33).endpoint)!.status, 500);
  assert.equal(await push.test('https://push.example/nobody'), null);
  assert.equal(out.length, 2);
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
  await answered();
  assert.deepEqual([to(20).length, to(21).length], [1, 1]);
  // It runs out with an alert standing: not what became of that one, only a word without its name in its place.
  live.delete('in-2');
  push.observe([w]);
  await answered();
  assert.deepEqual(to(20).map((p) => p.event), ['waiting', 'resolved']);
  assert.deepEqual(to(21).slice(1).map((p) => [p.event, p.title, p.body, p.tag]), [['resolved', 'A session needed you', '', 's']]);
  push.tellStopped();
  push.tellStopped();
  assert.equal(to(21).length, 3, 'told once');
  assert.equal(to(21)[2].title, 'Open ah to keep alerts here');
  assert.doesNotMatch(JSON.stringify(to(21).slice(1)), /Rotate|secrets/);
  assert.equal(to(20).length, 2, 'one that is signed in is told nothing');
  // Opened there again, signed in anew: with the choices it had.
  live.add('in-3');
  push.seen(SUB(21).endpoint, 'in-3');
  assert.deepEqual([push.settings(SUB(21).endpoint), push.preview(SUB(21).endpoint)], [{ waiting: true, done: true }, 'full']);
  push.observe([{ ...w, uid: 's2', status: 'busy' }]);
  push.observe([{ ...w, uid: 's2', status: 'waiting' }]);
  assert.equal(to(21).at(-1).title, 'Rotate the keys needs you');
  // Signed out or revoked: gone at once, and what it was told of is taken back.
  await answered();
  live.delete('in-3');
  push.forgetSession('in-3');
  assert.deepEqual([to(21).at(-1).title, to(21).at(-1).tag], ['A session needed you', 's2']);
  const before = to(21).length;
  push.tellStopped();
  push.observe([w]);
  assert.equal(to(21).length, before);
  assert.equal(push.settings(SUB(21).endpoint), null);
  push.unsubscribe(SUB(20).endpoint);
});

test("what's still held for a browser that is off goes with its sign-in: the word in its place has no name, nor what was asked", async (t) => {
  const at = clock(t);
  const push = fresh();
  const { out, how } = await pushed(t, push);
  const live = new Set(['lost', 'old', 'mine']);
  push.holds = (id) => !!id && live.has(id);
  // One revoked, one that runs out, one that stays; and one revoked before its push service ever took it.
  for (const [n, id] of [[27, 'lost'], [28, 'old'], [29, 'mine'], [30, 'lost']] as const) push.subscribe(SUB(n), { waiting: true, done: false }, id, 'full', id);
  how.fails = (e) => (e === SUB(30).endpoint ? 503 : undefined);
  const a = { ...win('held', 'busy'), title: 'Rotate the keys' };
  const waits = { ...a, status: 'waiting', ask: { kind: 'command', text: 'cat secrets.env' } } as any;
  push.observe([a]);
  push.observe([waits]);
  await answered();
  const [first] = out;
  out.length = 0;
  live.delete('lost'), live.delete('old');
  push.forgetSession('lost');
  push.tellStopped();
  how.fails = () => undefined;
  for (let s = 5; s < 4000; s += 5) at(s), push.observe([waits]), await answered();
  const got = (n: number) => out.filter((o) => o.endpoint === SUB(n).endpoint);
  for (const n of [27, 28]) assert.deepEqual([got(n)[0].topic, got(n)[0].ttl, got(n)[0].payload.event], [first.topic, first.ttl, 'resolved'], `in its place: ${n}`);
  assert.deepEqual([27, 28, 29, 30].map((n) => got(n).map((o) => o.payload.title)), [['A session needed you'], ['A session needed you', 'Open ah to keep alerts here'], [], []], 'and nothing where none ever got there');
  assert.doesNotMatch(JSON.stringify(out), /Rotate|secrets/);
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

test('why the last alert did not get here outlasts a changed setting, and an older one never speaks over a newer', async (t) => {
  clock(t);
  const push = fresh();
  const webpush = (await import('web-push')).default;
  const going: Array<{ ok: () => void; no: (status?: number) => void }> = [];
  t.mock.method(console, 'error', () => {});
  t.mock.method(webpush, 'sendNotification', () => new Promise<any>((ok, no) => going.push({ ok: () => ok({}), no: (statusCode) => no(Object.assign(new Error('not taken'), statusCode ? { statusCode } : {})) })));
  const [some, all] = [{ waiting: true, done: false }, { waiting: true, done: true }];
  const why = () => push.failed(SUB(35).endpoint)?.status;
  const sends = () => (push.test(SUB(35).endpoint), going.pop()!);
  push.subscribe(SUB(35), all, 'Mac');
  t.after(() => push.unsubscribe(SUB(35).endpoint));
  sends().no(403);
  await answered();
  push.subscribe(SUB(35), some, 'Mac');
  assert.equal(why(), 403, 'a toggle changed');
  // Changed while one is on its way.
  const during = sends();
  push.subscribe(SUB(35), all, 'Mac');
  during.no(500);
  await answered();
  assert.equal(why(), 500);
  // An older one that times out after a newer one got there; and one that gets there after a newer one didn't.
  let old = sends();
  sends().ok();
  await answered();
  assert.equal(why(), undefined);
  old.no();
  await answered();
  assert.equal(why(), undefined, 'the last one got here');
  old = sends();
  sends().no(502);
  await answered();
  old.ok();
  await answered();
  assert.equal(why(), 502, 'the last one did not');
  // Renewed: the new address has had nothing yet.
  push.renew(SUB(35).endpoint, SUB(36));
  t.after(() => push.unsubscribe(SUB(36).endpoint));
  assert.equal(push.failed(SUB(36).endpoint), null);
});

test('what takes an alert back says nothing of whether alerts get there, either way', async (t) => {
  const at = clock(t);
  const push = fresh();
  const { how } = await pushed(t, push);
  push.subscribe(SUB(50), { waiting: true, done: false }, 'n50');
  const see = async (s: number, a: string, b: string) => (at(s), push.observe([{ ...win('one', 'busy'), status: a }, { ...win('two', 'busy'), status: b }] as any), await answered());
  await see(0, 'busy', 'busy');
  await see(1, 'waiting', 'busy');
  how.fails = () => 503;
  await see(5, 'busy', 'busy');
  assert.equal(push.failed(SUB(50).endpoint), null, 'the alert got there; only its end did not');
  await see(10, 'busy', 'waiting');
  assert.equal(push.failed(SUB(50).endpoint)?.status, 503);
  how.fails = () => undefined;
  // The first one's end is tried again, and gets there; the second one's alert isn't due yet.
  await see(36, 'busy', 'waiting');
  assert.equal(push.failed(SUB(50).endpoint)?.status, 503, 'that one still did not');
  await see(45, 'busy', 'waiting');
  assert.equal(push.failed(SUB(50).endpoint), null);
});

test('a test alert keeps to what the browser chose: private, it names nothing, the host neither', async (t) => {
  const push = fresh();
  const { out } = await pushed(t, push);
  push.subscribe(SUB(53), { waiting: true, done: false }, 'n53');
  push.subscribe(SUB(54), { waiting: true, done: false }, 'n54', 'private');
  await push.test(SUB(53).endpoint);
  await push.test(SUB(54).endpoint);
  assert.match(out[0].payload.body, /^A test from \S/);
  assert.deepEqual([out[1].payload.title, out[1].payload.body], ['Alerts get here', '']);
});
