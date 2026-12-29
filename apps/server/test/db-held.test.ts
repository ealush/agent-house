// Another program has ah's database for a while: a backup or a query that reads it, a tool that writes to it. What is sent
// or noted meanwhile waits or is refused; once the file is free everything works, each message is in the conversation
// once, and whatever ah said is kept is there after it was killed the moment it had answered.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cleanup, http, startAh, until, type Ah } from './helpers.ts';

const file = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const config = {
  auth: { mode: 'off' },
  idleAfter: 1,
  presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${file('quick-agent.js')}`, match: '^node$', feed: 'claude' }],
};
/** The other programs: none outlives a row that failed. */
const others = new Set<ChildProcess>();
after(() => others.forEach((o) => o.kill()));
const view = async (ah: Ah, uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
const told = (ah: Ah, word: string) => {
  const root = join(ah.dir, 'claude', 'projects');
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl'))
    .flatMap((f) => readFileSync(join(root, f), 'utf8').split('\n')).filter((l) => l.includes('"type":"user"') && l.includes(word)).length;
};
/** An answer within 40 s, as long as a device waits for one; 0 without. */
const ask = async (ah: Ah, method: string, path: string, body: unknown) => {
  const res = await Promise.race([http(ah, method, path, { body }), sleep(40_000, null, { ref: false })]);
  return res ? { status: res.status, body: res.body } : { status: 0, body: 'no answer' };
};

for (const [how, seconds, sends] of [['read', 8, 1], ['read', 20, 8], ['write', 8, 8]] as const) {
  test(`another program has the database for ${seconds} s (${how}) while ${sends} ${sends > 1 ? 'messages are' : 'message is'} sent: nothing is lost, doubled or stuck`, { timeout: 170_000 }, async () => {
    let ah = await startAh(config);
    try {
      // Two for each: ah hands one agent a message every few seconds.
      const uids = await Promise.all(Array.from({ length: Math.ceil(sends / 2) }, async () => (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } })).json().uid as string));
      for (const uid of uids) await until(async () => ['idle', 'attention'].includes((await view(ah, uid))?.status), 30_000, 'the agent is at its prompt');
      const say = (word: string, n: number) => ask(ah, 'POST', `/api/sessions/${uids[n % uids.length]}/send`, { text: `about ${word} please`, id: word });
      const note = (body: string) => ask(ah, 'PUT', `/api/notes/${randomUUID()}`, { baseRevision: 0, writeId: randomUUID(), title: body, markdown: body });

      const other = spawn(process.execPath, ['--no-warnings', file('db-holder.js'), join(ah.dir, 'state', 'ah', 'ah.db'), how], { stdio: ['pipe', 'pipe', 'inherit'] });
      others.add(other);
      await once(other.stdout, 'data');
      const words = Array.from({ length: sends }, (_, i) => `harbor-${i + 1}-`);
      const during = Promise.all([note('noted meanwhile'), ...words.map(say)]);
      await sleep(seconds * 1000);
      other.stdin.write('go\n');
      await once(other, 'exit');
      const said = await during;
      // The device asks again, under the same name, for one it has no good answer for.
      for (const [i, word] of words.entries()) if (said[i + 1].status !== 200) said[i + 1] = await say(word, i);
      const after = await Promise.all([note('noted after'), say('harbor-after-', 0)]);

      const died = once(ah.proc, 'exit');
      ah.proc.kill('SIGKILL');
      await died;
      ah = await startAh(config, ah.dir);

      assert.deepEqual(said.map((r) => r.status), [201, ...words.map(() => 200)], JSON.stringify(said));
      assert.deepEqual(after.map((r) => r.status), [201, 200], JSON.stringify(after));
      const notes = (await http(ah, 'GET', '/api/notes')).body;
      assert.ok(notes.includes('noted meanwhile') && notes.includes('noted after'), notes);
      const all = [...words, 'harbor-after-'];
      await until(() => all.every((w) => told(ah, w) > 0), 60_000, 'every message in the conversation').catch(async () => {
        const queues = await Promise.all(uids.map(async (uid) => (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).body));
        assert.fail(`never in the conversation: ${all.filter((w) => !told(ah, w)).join(', ')}; still queued: ${queues.join(' ')}`);
      });
      await sleep(1500);
      assert.deepEqual(all.map((w) => told(ah, w)), all.map(() => 1), 'each of them once');
    } finally {
      await cleanup(ah);
    }
  });
}

test('the queue changed while it could not be saved (one removed, one moved, one more): saved by itself once the file is free, and what was removed is never sent', { timeout: 170_000 }, async () => {
  const slow = { ...config, presets: [{ ...config.presets[0], command: `exec env FAKE_TURNS=1 ${process.execPath} ${file('session-agent.js')}` }] };
  let ah = await startAh(slow);
  try {
    const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } })).json();
    await until(async () => ['idle', 'attention'].includes((await view(ah, uid))?.status), 30_000, 'the agent is at its prompt');
    const say = (word: string, id: string) => ask(ah, 'POST', `/api/sessions/${uid}/send`, { text: word, id });
    const db = join(ah.dir, 'state', 'ah', 'ah.db');
    /** The queue on disk, as another program finds it. */
    const saved = async () => {
      const { stdout } = await promisify(execFile)(process.execPath, ['--no-warnings', file('db-holder.js'), db, 'rows', 'SELECT metaJson FROM Session']);
      return (JSON.parse(stdout) as Array<{ metaJson: string }>).flatMap((r) => ((JSON.parse(r.metaJson)['ah.queue'] ?? []) as Array<{ id: string }>).map((q) => q.id));
    };
    assert.equal((await say('SLOW 60000', 'w0')).status, 200);
    for (const n of [1, 2, 3]) assert.equal((await say(`about lantern-${n}- please`, `q${n}`)).status, 200);
    assert.deepEqual(await saved(), ['q1', 'q2', 'q3']);

    const other = spawn(process.execPath, ['--no-warnings', file('db-holder.js'), db, 'read'], { stdio: ['pipe', 'pipe', 'inherit'] });
    others.add(other);
    await once(other.stdout, 'data');
    const at = Date.now();
    const said = await Promise.all([ask(ah, 'DELETE', `/api/sessions/${uid}/queue/q2`, undefined), ask(ah, 'POST', `/api/sessions/${uid}/queue/q3/move`, { to: 0 }), say('about lantern-4- please', 'q4')]);
    assert.deepEqual(said.map((r) => r.status), [503, 503, 503], JSON.stringify(said));
    // Less than a device waits for an answer.
    assert.ok(Date.now() - at < 30_000, `answered after ${Date.now() - at} ms`);
    other.stdin.write('go\n');
    await once(other, 'exit');
    // Nobody asks again.
    await until(async () => (await saved()).join() === 'q3,q1,q4', 10_000, 'the queue as it is now, on disk');

    const died = once(ah.proc, 'exit');
    ah.proc.kill('SIGKILL');
    await died;
    ah = await startAh(slow, ah.dir);
    await until(() => [1, 3, 4].every((n) => told(ah, `lantern-${n}-`) === 1), 70_000, 'the other three in the conversation');
    await sleep(2000);
    assert.deepEqual([1, 2, 3, 4].map((n) => told(ah, `lantern-${n}-`)), [1, 0, 1, 1]);
  } finally {
    await cleanup(ah);
  }
});

for (const [how, what] of [['SIGKILL', 'killed'], ['SIGTERM', 'stopped'], [null, 'left running']] as const) {
  test(`a turn ends while its queue cannot be saved: nothing of it goes in, nor with Send Now, which stops no turn for it; ah ${what} and the file free, each goes in once`, { timeout: 170_000 }, async () => {
    const slow = { ...config, presets: [{ ...config.presets[0], command: `exec env FAKE_TURNS=1 ${process.execPath} ${file('session-agent.js')}` }] };
    let ah = await startAh(slow);
    try {
      const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } })).json();
      await until(async () => ['idle', 'attention'].includes((await view(ah, uid))?.status), 30_000, 'the agent is at its prompt');
      const say = (text: string, id: string) => ask(ah, 'POST', `/api/sessions/${uid}/send`, { text, id });
      assert.equal((await say('SLOW 30000', 'w0')).status, 200);
      for (const n of [1, 2]) assert.equal((await say(`about lantern-${n}- please`, `q${n}`)).status, 200);

      const other = spawn(process.execPath, ['--no-warnings', file('db-holder.js'), join(ah.dir, 'state', 'ah', 'ah.db'), 'read'], { stdio: ['pipe', 'pipe', 'inherit'] });
      others.add(other);
      await once(other.stdout, 'data');
      const now = await ask(ah, 'POST', `/api/sessions/${uid}/queue/q2/send-now`, undefined);
      assert.deepEqual([now.status, (await view(ah, uid)).status], [503, 'busy'], now.body);
      assert.match(now.body, /stays queued/);
      await until(async () => (await view(ah, uid)).queueHeld?.reason === 'unsaved', 40_000, 'its turn over, and the queue held');
      await sleep(4000);
      const after = await ask(ah, 'POST', `/api/sessions/${uid}/queue/q2/send-now`, undefined);
      assert.equal(after.status, 503, after.body);
      assert.deepEqual([told(ah, 'lantern-1-'), told(ah, 'lantern-2-'), (await view(ah, uid)).queued], [0, 0, 2]);
      // Pressed, it reads as working for a moment: a look at it just then says so until the next one, 1.6 s at the most when measured.
      await until(async () => (await view(ah, uid)).queueHeld?.reason === 'unsaved', 8000, 'it says why it waits again');
      assert.deepEqual([told(ah, 'lantern-1-'), told(ah, 'lantern-2-'), (await view(ah, uid)).queued], [0, 0, 2]);

      const died = how && once(ah.proc, 'exit');
      if (how) ah.proc.kill(how);
      await died;
      other.stdin.write('go\n');
      await once(other, 'exit');
      if (how) ah = await startAh(slow, ah.dir);
      await until(() => [1, 2].every((n) => told(ah, `lantern-${n}-`) > 0), 40_000, 'both in the conversation');
      await sleep(3000);
      assert.deepEqual([1, 2].map((n) => told(ah, `lantern-${n}-`)), [1, 1]);
    } finally {
      await cleanup(ah);
    }
  });
}

test('sent to an agent at its prompt while nothing can be saved: yours goes in, another session’s waits in line until it can be, as its sender may ask again', { timeout: 120_000 }, async () => {
  const ah = await startAh({ ...config, presets: [...config.presets, { id: 'sh', name: 'Shell', command: '' }] });
  try {
    const open = async (preset: string) => (await http(ah, 'POST', '/api/windows', { body: { preset, cwd: `${ah.dir}/files` } })).json().uid as string;
    const [mine, theirs, shell] = [await open('claude'), await open('claude'), await open('sh')];
    for (const uid of [mine, theirs]) await until(async () => ['idle', 'attention'].includes((await view(ah, uid))?.status), 30_000, 'at its prompt');
    // The other session: a shell that sends with its own credentials.
    const answer = join(ah.dir, 'files', 'answer');
    writeFileSync(join(ah.dir, 'files', 'send.sh'), `curl -s -o /dev/null -w '%{http_code}' -H "x-ah: 1" -H "origin: http://127.0.0.1:${ah.port}" -H "content-type: application/json" -H "x-ah-session: $AH_SESSION_UID" -H "x-ah-session-token: $AH_SESSION_TOKEN" -d '{"text":"about lantern-b- please","id":"b1"}' http://127.0.0.1:${ah.port}/api/sessions/${theirs}/send > ${answer}.part; mv ${answer}.part ${answer}\n`);

    const other = spawn(process.execPath, ['--no-warnings', file('db-holder.js'), join(ah.dir, 'state', 'ah', 'ah.db'), 'read'], { stdio: ['pipe', 'pipe', 'inherit'] });
    others.add(other);
    await once(other.stdout, 'data');
    ah.tmux('send-keys', '-t', (await view(ah, shell)).id, 'sh send.sh', 'Enter');
    const yours = await ask(ah, 'POST', `/api/sessions/${mine}/send`, { text: 'about lantern-a- please', id: 'a1' });
    assert.deepEqual([yours.status, JSON.parse(yours.body).outcome], [200, 'delivered']);
    await until(() => existsSync(answer), 15_000, 'the other session has its answer');
    assert.equal(readFileSync(answer, 'utf8'), '503');
    await sleep(3000);
    const w = await view(ah, theirs);
    assert.deepEqual([told(ah, 'lantern-a-'), told(ah, 'lantern-b-'), w.queued, w.queueHeld?.reason], [1, 0, 1, 'unsaved']);
    other.stdin.write('go\n');
    await once(other, 'exit');
    await until(() => told(ah, 'lantern-b-') > 0, 30_000, 'in once it could be saved');
    await sleep(3000);
    assert.deepEqual([told(ah, 'lantern-a-'), told(ah, 'lantern-b-')], [1, 1]);
  } finally {
    await cleanup(ah);
  }
});
