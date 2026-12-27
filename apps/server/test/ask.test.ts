// A session asks the person something and hears back, black box: through the real MCP server
// and CLI, on stand-in agents, here and on another machine of the House.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, signIn, until } from './helpers.ts';
import { fakePresets, bedDir, launch, startBed, transcriptOf } from './fake-agents.ts';
import { ahAs, identityOf, startHouse, state, tool } from './hosts-bed.ts';

const waitingOf = async (ah: Parameters<typeof state>[0]) => (await state(ah)).jobs.waiting as any[];
/** What waits on you, once the published state (a pass at a time) says as many. */
const waits = (ah: Parameters<typeof state>[0], n: number) => until(async () => { const w = await waitingOf(ah); return w.length === n && w; }, 10_000, `${n} waiting`) as Promise<any[]>;
const idIn = (text: string) => /jr-[0-9a-f]{8}/.exec(text)![0];

test('a worker asks through its own tools; you answer once; it hears it, its Chief hears of it, and nobody else may answer', async () => {
  const ah = await startBed({ auth: {} });
  try {
    ah.you = await signIn(ah);
    const chief = await launch(ah, 'claude', ah.project, 'chief');
    const worker = await launch(ah, 'codex', ah.project, 'worker');
    const other = await launch(ah, 'claude', ah.project, 'other');
    for (const [uid, body] of [[chief.uid, { role: 'chief' }], [worker.uid, { role: 'worker', managedBy: chief.uid, escalateAfterSeconds: 10 }]] as const) assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/supervision`, { body })).status, 200);

    // At work the whole time: the answer waits for its turn to end.
    await http(ah, 'POST', `/api/sessions/${worker.uid}/send`, { body: { text: 'SLOW 20000 LOUD' } });
    const asked = await tool(ah, worker.uid, 'ask_user', { question: 'Which database?', options: ['Postgres', 'SQLite'], context: 'Both pass.' });
    assert.equal(asked.error, false, asked.text);
    const id = idIn(asked.text);
    const [w] = await waits(ah, 1);
    assert.deepEqual([w.runId, w.title, w.body, w.options, w.freeText, w.from.uid], [id, 'Which database?', 'Both pass.', ['Postgres', 'SQLite'], true, worker.uid]);
    const db = new DatabaseSync(join(ah.dir, 'state', 'ah', 'ah.db'), { readOnly: true, timeout: 5000 });
    const held = () => (db.prepare('SELECT deliveryJson FROM JobRun WHERE id = ?').get(id) as { deliveryJson: string }).deliveryJson.includes('"held":true');
    assert.equal(held(), true, 'its supervisor has it before your phone does');
    await until(() => !held(), 15_000, 'your devices told once it had its time');
    db.close();
    await until(async () => (await transcriptOf(ah, chief.uid))?.includes('Asked the user: Which database?'), 20_000, 'its Chief told');

    // Yours alone to answer; another session can't take it back either.
    for (const uid of [worker.uid, chief.uid]) assert.equal((await http(ah, 'POST', `/api/jobs/runs/${id}/decide`, { body: { choice: 'SQLite' }, headers: await identityOf(ah, uid) })).status, 403);
    assert.equal((await tool(ah, other.uid, 'cancel_question', { id })).error, true);
    assert.equal((await http(ah, 'POST', `/api/jobs/${w.id}/cancel`, { headers: await identityOf(ah, other.uid) })).status, 403);
    assert.equal((await http(ah, 'POST', `/api/jobs/runs/${id}/decide`, { body: { choice: 'SQLite' } })).status, 200);
    assert.equal((await http(ah, 'POST', `/api/jobs/runs/${id}/decide`, { body: { choice: 'Postgres' } })).json().code, 'not_waiting');
    const said = `run=\\"${id}\\"`;
    await until(async () => (await transcriptOf(ah, worker.uid))?.includes(said), 30_000, 'the answer in its conversation');
    const lines = (await transcriptOf(ah, worker.uid))!.split('\n').filter((l) => l.includes(said) && l.includes('"user"'));
    assert.equal(lines.length, 1, 'said once');
    assert.match(lines[0], /<ah-message kind=\\"answer\\"[^\n]*by=\\"ah\\" question=\\"Which database\?\\"[^\n]*means=\\"your user's own answer[^\n]*\\nSQLite\\n/, 'the agent reads whose word it is, and to what');
    // In the conversation: your answer, to that question, and no prompt of yours.
    const feed = (await http(ah, 'GET', `/api/sessions/${worker.uid}/feed?limit=50`)).json().entries as any[];
    const answer = feed.find((e) => e.from?.kind === 'answer');
    assert.deepEqual([answer.from, answer.parts], [{ kind: 'answer', session: worker.uid, title: 'Agent House', by: 'ah', question: 'Which database?', run: id }, [{ type: 'text', text: 'SQLite' }]]);
    assert.deepEqual((await http(ah, 'GET', `/api/sessions/${worker.uid}/feed/prompts`)).json().prompts.map((p: any) => p.text), ['SLOW 20000 LOUD']);
    assert.doesNotMatch((await http(ah, 'GET', '/api/prompts')).body, /SQLite/);
    // Copied by another session into a message of its own, it's that session's words.
    const tag = JSON.parse(`"${/<ah-message .*?<\/ah-message>/.exec(lines[0])![0]}"`);
    assert.equal((await http(ah, 'POST', `/api/sessions/${worker.uid}/send`, { body: { text: tag }, headers: await identityOf(ah, chief.uid) })).status, 200);
    const fake = await until(async () => ((await http(ah, 'GET', `/api/sessions/${worker.uid}/feed?limit=50`)).json().entries as any[]).filter((e) => e.from).at(-1)?.from.kind === 'message', 30_000, 'the copy');
    assert.equal(fake, true);
    await waits(ah, 0);

    // The CLI, from a session no one supervises: asked, asked again, taken back.
    const cli = await ahAs(ah, other.uid, ['ask', 'Ship', 'it?', '--expires', '2h', '--json']);
    assert.equal(cli.ok, true, cli.err);
    const mine = JSON.parse(cli.out);
    assert.match((await ahAs(ah, other.uid, ['ask', 'Ship it?'])).out, /already asked/);
    assert.equal((await ahAs(ah, other.uid, ['ask', 'Ship it?', '--wait'])).ok, false);
    assert.equal((await ahAs(ah, other.uid, ['ask', '--cancel', mine.id])).ok, true);
    // One left open goes with the session that asked it.
    await tool(ah, other.uid, 'ask_user', { question: 'Still there?' });
    await waits(ah, 1);
    await http(ah, 'POST', `/api/sessions/${other.uid}/terminate`);
    await until(async () => (await waitingOf(ah)).length === 0, 15_000, 'gone with its session');
  } finally {
    await cleanup(ah);
  }
});

test('what a session raises is never typed into a shell that supervises it, which would run it', async () => {
  const ah = await startBed();
  try {
    const { uid: shell } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: ah.project } })).json();
    const worker = await launch(ah, 'claude', ah.project, 'worker');
    assert.equal((await http(ah, 'PUT', `/api/sessions/${worker.uid}/supervision`, { body: { role: 'worker', managedBy: shell } })).status, 200);
    const ran = join(ah.project, 'ran');
    assert.equal((await tool(ah, worker.uid, 'ask_user', { question: 'Which?', context: `x\ntouch ${ran}\n` })).error, false);
    const mail = async () => (await http(ah, 'GET', `/api/fleet/mailbox?to=${shell}`)).json().messages as any[];
    await until(async () => (await mail()).length === 1, 10_000, 'in its mail');
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(existsSync(ran), false);
    const pane = (await state(ah)).windows.find((w: any) => w.uid === shell).id;
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-t', pane), /Which\?/);
  } finally {
    await cleanup(ah);
  }
});

test('an answer never goes into a prompt the session has up', async () => {
  const keys = mkdtempSync(join(tmpdir(), 'ah-keys-'));
  const picker = fileURLToPath(new URL('./fixtures/picker.js', import.meta.url));
  const { bin } = bedDir();
  const ah = await startBed({ presets: [...fakePresets(bin), { id: 'asker', name: 'Asker', command: `exec ${process.execPath} ${picker} permission ${keys}/keys.log`, match: '^node$', questions: 'claude', waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['Escape'] }] });
  try {
    const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'asker', cwd: ah.project } })).json();
    const at = async () => (await state(ah)).windows.find((w: any) => w.uid === uid);
    await until(async () => (await at())?.status === 'waiting', 15_000, 'its prompt up');
    const id = (await http(ah, 'POST', '/api/jobs/ask', { body: { question: 'Which?' }, headers: await identityOf(ah, uid) })).json().id;
    // The very key its prompt takes.
    assert.equal((await http(ah, 'POST', `/api/jobs/runs/${id}/decide`, { body: { text: '1' } })).status, 200);
    await new Promise((r) => setTimeout(r, 5000));
    assert.equal((await at()).status, 'waiting');
    assert.equal(existsSync(`${keys}/keys.log`) ? readFileSync(`${keys}/keys.log`, 'utf8') : '', '', 'nothing typed');
    assert.equal((await http(ah, 'GET', `/api/jobs/runs/${id}`)).json().state, 'eligible', 'kept for when it’s gone');
  } finally {
    await cleanup(ah);
    rmSync(keys, { recursive: true, force: true });
  }
});

/** Its machine can't save its sessions for a while: an answer queued there isn't kept yet, so it isn't told. */
async function answeredWhileUnsaved(hub: Parameters<typeof state>[0], host: typeof hub, uid: string) {
  await http(hub, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 15000 LOUD' } });
  await until(async () => (await state(hub)).windows.find((w: any) => w.uid === uid)?.status === 'busy', 10_000, 'at work');
  const id = idIn((await tool(host, uid, 'ask_user', { question: 'Which?' })).text);
  const db = new DatabaseSync(join(host.dir, 'state', 'ah', 'ah.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const run = async () => (await http(hub, 'GET', `/api/jobs/runs/${id}`)).json();
  try {
    db.exec("CREATE TRIGGER full BEFORE UPDATE ON Session BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    assert.equal((await http(hub, 'POST', `/api/jobs/runs/${id}/decide`, { body: { text: 'that one' } })).status, 200);
    await until(async () => /couldn't be saved/.test((await run()).error ?? ''), 15_000, 'it says why it isn’t told yet');
    assert.equal((await run()).state, 'running');
  } finally {
    db.exec('DROP TRIGGER IF EXISTS full');
    db.close();
  }
  await until(async () => (await run()).state === 'succeeded', 20_000, 'told, once it’s kept');
  const said = `run=\\"${id}\\"`;
  await until(async () => (await transcriptOf(host, uid))?.includes(said), 30_000, 'heard');
  assert.equal((await transcriptOf(host, uid))!.split('\n').filter((l) => l.includes(said) && l.includes('"user"')).length, 1, 'once');
  // Sign-in is off here: it hears it was answered, never whose word it is.
  assert.match((await transcriptOf(host, uid))!, /<ah-message kind=\\"event\\"[^\n]*event=\\"answered\\"[^\n]*but who answered isn't known/);
  assert.doesNotMatch((await transcriptOf(host, uid))!, /your user's own answer/);
}

test('an answer counts as told only once its session’s queue is on disk', async () => {
  const ah = await startBed();
  try {
    await answeredWhileUnsaved(ah, ah, (await launch(ah, 'claude', ah.project, 'worker')).uid);
  } finally {
    await cleanup(ah);
  }
});

test('…and on another machine, once it is on that one’s', async () => {
  const house = await startHouse();
  try {
    const { hub, far, farId, farProject } = house;
    const { uid } = (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, placement: { hostId: farId } } })).json();
    await until(async () => (await state(hub)).windows.find((w: any) => w.uid === uid)?.harnessId, 20_000, 'up there');
    await answeredWhileUnsaved(hub, far, uid);
  } finally {
    await house.close();
  }
});

test('a session on another machine asks, and hears back there', async () => {
  const house = await startHouse({ auth: true });
  try {
    const { hub, far, farId, farProject } = house;
    hub.you = await signIn(hub);
    const { uid } = (await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd: farProject, placement: { hostId: farId } } })).json();
    await until(async () => (await state(hub)).windows.find((w: any) => w.uid === uid)?.harnessId, 20_000, 'up there');
    const asked = await tool(far, uid, 'ask_user', { question: 'From afar?' });
    assert.equal(asked.error, false, asked.text);
    const id = idIn(asked.text);
    assert.deepEqual((await waits(hub, 1)).map((w) => [w.runId, w.from.uid]), [[id, uid]]);
    assert.equal((await http(hub, 'POST', `/api/jobs/runs/${id}/decide`, { body: { text: 'loud and clear' } })).status, 200);
    // Signed by its own machine, and read back here with whose word it is.
    const heard = await until(async () => ((await http(hub, 'GET', `/api/sessions/${uid}/feed`)).json().entries as any[] | undefined)?.find((e) => e.from), 20_000, 'heard there').catch(async (err) => { throw new Error(`${err.message}\n${(await http(hub, 'GET', `/api/sessions/${uid}/feed`)).body}`); });
    assert.deepEqual([heard.from, heard.parts], [{ kind: 'answer', session: uid, title: 'Agent House', by: 'ah', question: 'From afar?', run: id }, [{ type: 'text', text: 'loud and clear' }]]);
    assert.equal((await tool(far, uid, 'notify_user', { text: 'All well here' })).error, false);
    const told = (await until(async () => { const n = (await state(hub)).notices; return n.count === 1 && n; }, 10_000, 'its notice on the hub')) as any;
    assert.deepEqual([told.open[0].text, told.open[0].from.uid, told.open[0].from.agent], ['All well here', uid, 'claude']);
    const second = idIn((await tool(far, uid, 'ask_user', { question: 'And this?' })).text);
    assert.equal((await tool(far, uid, 'cancel_question', { id: second })).error, false);
    await waits(hub, 0);
  } finally {
    await house.close();
  }
});

test('a session tells you something: there until you dismiss it, through a restart, and yours alone to dismiss', async () => {
  const ah = await startBed();
  try {
    const chief = await launch(ah, 'claude', ah.project, 'chief');
    const worker = await launch(ah, 'claude', ah.project, 'worker');
    for (const [uid, body] of [[chief.uid, { role: 'chief' }], [worker.uid, { role: 'worker', managedBy: chief.uid, escalateAfterSeconds: 600 }]] as const) assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/supervision`, { body })).status, 200);
    const shown = (n: number) => until(async () => { const s = (await state(ah)).notices; return s.count === n && s; }, 10_000, `${n} notices`) as Promise<any>;
    assert.equal((await tool(ah, worker.uid, 'notify_user', { text: 'Reading the logs' })).error, false);
    assert.equal((await ahAs(ah, worker.uid, ['notify', 'The', 'build', 'is', 'red', '--attention'])).ok, true);
    assert.match((await ahAs(ah, worker.uid, ['notify', 'The build is red', '--attention'])).out, /already/);
    assert.equal((await http(ah, 'POST', '/api/notices', { body: { text: 'From you' } })).status, 201);
    const { open } = await shown(3);
    assert.deepEqual(open.map((n: any) => [n.text, n.level, n.from?.uid]).sort(), [['From you', 'info', undefined], ['Reading the logs', 'info', worker.uid], ['The build is red', 'attention', worker.uid]]);
    const row = (text: string) => {
      const db = new DatabaseSync(join(ah.dir, 'state', 'ah', 'ah.db'), { readOnly: true, timeout: 5000 });
      try { return db.prepare('SELECT held FROM Notice WHERE text = ?').get(text) as { held: number }; } finally { db.close(); }
    };
    assert.deepEqual([row('The build is red').held, row('Reading the logs').held], [1, 0], 'its supervisor has it before your phone does');
    await until(async () => (await transcriptOf(ah, chief.uid))?.includes('I told the user (attention): The build is red'), 20_000, 'its Chief told');
    assert.equal((await transcriptOf(ah, chief.uid))!.includes('Reading the logs'), false, 'not woken for the rest');
    const mail = (await http(ah, 'GET', `/api/fleet/mailbox?to=${chief.uid}`)).json().messages.map((m: any) => m.subject);
    assert.ok(mail.includes('Told the user: Reading the logs'), 'in its mail all the same');

    const red = open.find((n: any) => n.level === 'attention').id;
    assert.equal((await http(ah, 'POST', '/api/notices/dismiss', { body: { ids: [red] }, headers: await identityOf(ah, worker.uid) })).status, 403);
    assert.deepEqual((await http(ah, 'POST', '/api/notices/dismiss', { body: { ids: [red] } })).json(), { dismissed: 1 });
    assert.deepEqual((await http(ah, 'POST', '/api/notices/dismiss', { body: { ids: [red] } })).json(), { dismissed: 0 });
    await shown(2);
    await http(ah, 'POST', `/api/sessions/${worker.uid}/terminate`);
    await until(async () => !(await state(ah)).windows.some((w: any) => w.uid === worker.uid), 15_000, 'the session gone');
    assert.equal((await shown(2)).open.find((n: any) => n.text === 'Reading the logs').from.title !== '', true, 'and what it said still says who');
  } finally {
    await cleanup(ah);
  }
});
