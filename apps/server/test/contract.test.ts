// The wire shapes the native app and the web client read, pinned (packages/protocol/wire-shapes.txt).
// A running host answers; every field the manifest lists must still be there with the
// same type. Fields may be added (clients ignore what they don't know), never removed,
// retyped, or made nullable without a feature version (server/features.ts): the native
// app decodes non-optional fields strictly, so a field that turns null breaks the whole
// state for it. A field only ever seen null is listed as `null`: it must exist, of any
// type. Maps keyed by data (a preset's mode ids) are pinned as `{*}`, not key by key.
//
// The answers the manifest was read from are kept too (packages/protocol/fixtures, secrets
// and machine details scrubbed): the app's tests decode them with its own decoders, so what
// this server sends is checked against what the app reads without a host or a Mac
// (test/protocol.test.ts keeps them in step with the manifest).
//
// After a deliberate, additive change (packages/protocol/README.md), from apps/server:
//   AH_UPDATE_CONTRACT=1 node --test --test-concurrency=1 test/contract.test.ts test/protocol.test.ts
// (mise run protocol:update does that and the routes).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { request } from 'node:http';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANSWER_HOLD_MS } from '../server/answers.ts';
import { DEFAULT_PRESETS } from '../server/config.ts';
import { identityOf, startHouse, type House } from './hosts-bed.ts';
import { startAh, cleanup, http, signIn, until, type Ah } from './helpers.ts';

const MANIFEST = fileURLToPath(new URL('../../../packages/protocol/wire-shapes.txt', import.meta.url));
const PICKER = fileURLToPath(new URL('./fixtures/picker.js', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../../../packages/protocol/fixtures/', import.meta.url));
const REPO = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');

/** Objects keyed by data, not by field names. */
const MAPS = [/\.modeCycle\.detect$/, /^House GET \/api\/hosts\/last\.folders$/, /^House GET \/api\/hosts\.hosts\[\]\.features$/];

/** Every field path with the set of JSON types seen there; an array's elements merged into `[]`. */
function shape(v: unknown, path: string, out: Map<string, Set<string>>) {
  const t = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
  if (!out.has(path)) out.set(path, new Set());
  out.get(path)!.add(t);
  if (Array.isArray(v)) for (const x of v) shape(x, `${path}[]`, out);
  else if (v && typeof v === 'object') {
    const map = MAPS.some((re) => re.test(path));
    for (const [k, x] of Object.entries(v)) shape(x, `${path}.${map ? '{*}' : k}`, out);
  }
}

/** The first event of a server-sent stream, then hang up. */
function firstEvent(ah: Ah, path: string, cookie: string): Promise<{ event: string; data: unknown }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: ah.port, path, headers: { host: `localhost:${ah.port}`, cookie }, agent: false }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        const end = buf.indexOf('\n\n');
        if (end < 0) return;
        const frame = buf.slice(0, end);
        const event = /^event: (.*)$/m.exec(frame)?.[1] ?? '';
        const data = /^data: (.*)$/m.exec(frame)?.[1] ?? 'null';
        req.destroy();
        resolve({ event, data: JSON.parse(data) });
      });
    });
    req.on('error', (err) => (err.message.includes('socket hang up') ? null : reject(err)));
    req.end();
  });
}

/** The raw server-sent stream until `done` says it has what it needs (or 15 s pass), then hang up. */
function streamUntil(ah: Ah, path: string, cookie: string, done: (text: string) => boolean, onOpen: () => Promise<unknown>): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = '';
    let opened = false;
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error(`no complete stream from ${path} in 15 s:\n${buf.slice(0, 2000)}`));
    }, 15000);
    const req = request({ host: '127.0.0.1', port: ah.port, path, headers: { host: `localhost:${ah.port}`, cookie }, agent: false }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        if (!opened && buf.includes('\n\n')) {
          opened = true;
          onOpen().catch(reject);
        }
        if (done(buf)) {
          clearTimeout(timer);
          req.destroy();
          resolve(buf.slice(0, buf.lastIndexOf('\n\n') + 2));
        }
      });
    });
    req.on('error', (err) => (err.message.includes('socket hang up') ? null : reject(err)));
    req.end();
  });
}

/**
 * What's only there once another machine joined (docs/spec/20-one-house.md), pinned as "House …":
 * the same answers from a House of one have none of it.
 */
async function ofAHouse(house: House, take: (file: string, path: string, value: unknown) => unknown): Promise<void> {
  const { hub, farId } = house;
  const ask = async (method: string, path: string, body?: unknown) => {
    const r = await http(hub, method, path, { body, timeout: 60_000 } as Parameters<typeof http>[3]);
    assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${r.body}`);
    return r.json();
  };
  // One project, cloned on both, with something in it there that isn't committed.
  for (const cwd of [house.project, house.farProject]) execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/me/proj.git'], { cwd });
  writeFileSync(`${house.farProject}/unsaved.txt`, 'x');
  const row = async (uid: string) => (await ask('GET', '/api/state')).windows.find((w: { uid: string }) => w.uid === uid);
  const begin = async (label: string): Promise<string> => {
    const { uid } = await ask('POST', '/api/windows', { preset: 'claude', cwd: house.farProject, label, worktree: false, placement: { hostId: farId } });
    await until(async () => (await row(uid))?.harnessId, 20_000, `${label} up there`);
    await ask('POST', `/api/sessions/${uid}/send`, { text: 'The number is forty one' });
    await until(async () => (await row(uid))?.reply?.text?.includes('forty one'), 20_000, `${label} answered`);
    return uid;
  };
  const [stays, ended, goes] = await Promise.all(['stays', 'ended', 'goes'].map(begin));
  await ask('POST', `/api/sessions/${ended}/terminate`, {});
  const job = await ask('POST', '/api/jobs', { name: 'Nightly there', action: { kind: 'launch', preset: 'claude', cwd: house.farProject, prompt: 'Go', hostId: farId }, trigger: { kind: 'cron', expr: '0 4 * * *', tz: 'UTC' } });
  take('house-job.json', 'House POST /api/jobs', job);
  take('house-state.json', 'House GET /api/state', await until(async () => {
    const s = await ask('GET', '/api/state');
    const far = s.windows.filter((w: { uid: string; host?: unknown; reply: unknown; status: string }) => w.host && w.reply && w.status !== 'busy').map((w: { uid: string }) => w.uid);
    return far.includes(stays) && far.includes(goes) && s.history.some((h: { ref: string; host?: unknown }) => h.ref === ended && h.host) && s.jobs.next.length ? s : null;
  }, 20_000, 'two that answered there, one that ended, and the job that’s next'));
  take('house-hosts.json', 'House GET /api/hosts', await ask('GET', '/api/hosts'));
  // Settings → Version on a hub: each joined machine and the commit it runs (houseUpdate.ts).
  take('house-version.json', 'House GET /api/system/version', await ask('GET', '/api/system/version'));
  take('house-last.json', 'House GET /api/hosts/last', await ask('GET', `/api/hosts/last?cwd=${encodeURIComponent(house.project)}`));
  const home = (await ask('GET', '/api/state')).executionHosts.find((h: { kind: string }) => h.kind === 'local').id;
  take('house-move-plan.json', 'House POST /api/sessions/:uid/move (preview)', await ask('POST', `/api/sessions/${goes}/move`, { hostId: home, cwd: house.project, preview: true }));
  // The same with its unfinished work brought (moveWork), one of it by a name that looks like a secret.
  writeFileSync(`${house.farProject}/deploy.pem`, 'x');
  take('house-move-work.json', 'House POST /api/sessions/:uid/move (preview, bring)', await ask('POST', `/api/sessions/${goes}/move`, { hostId: home, preview: true, prepare: true, bring: { secrets: [] } }));
  // One in a folder the hub has none of: the plan where the hub makes it (movePrepare).
  const notes = `${house.far.dir}/files/notes`;
  mkdirSync(notes, { recursive: true });
  const { uid: jots } = await ask('POST', '/api/windows', { preset: 'claude', cwd: notes, label: 'jots', worktree: false, placement: { hostId: farId } });
  await until(async () => (await row(jots))?.harnessId, 20_000, 'jots up there');
  await ask('POST', `/api/sessions/${jots}/send`, { text: 'The number is forty one' });
  await until(async () => (await row(jots))?.reply?.text?.includes('forty one'), 20_000, 'jots answered');
  take('house-move-prepare.json', 'House POST /api/sessions/:uid/move (preview, prepare)', await ask('POST', `/api/sessions/${jots}/move`, { hostId: home, preview: true, prepare: true }));
  take('house-moved.json', 'House POST /api/sessions/:uid/move', await ask('POST', `/api/sessions/${goes}/move`, { hostId: home, cwd: house.project, acceptWarnings: true }));
  // Jobs that asked a session there: one answered together with a message that came in the same turn, and one whose turn was stopped.
  for (const [name, text] of [['Checks', 'SLOW 300 JOINED Run the checks'], ['Docs', 'SLOW 300 STOPPED Run the docs checks']]) {
    // At rest, so it's typed in at once: a run whose message waited says so by other fields.
    await until(async () => !['busy', 'waiting'].includes((await row(stays))?.status), 20_000, 'at rest');
    const { id } = await ask('POST', '/api/jobs', { name, action: { kind: 'send', target: stays, text }, trigger: { kind: 'manual' } });
    await ask('POST', `/api/jobs/${id}/run`);
    await until(async () => ['succeeded', 'uncertain'].includes((await ask('GET', `/api/jobs/${id}`)).runs[0]?.state), 30_000, `${name} is over`);
  }
  take('house-jobs.json', 'House GET /api/jobs', await until(async () => {
    const all = await ask('GET', '/api/jobs');
    return all.jobs.some((j: { lastRun: { outcome: { shared?: true } } | null }) => j.lastRun?.outcome.shared) && all.state.uncertain[0]?.why && all;
  }, 10_000, 'one answered, one not sure'));
}

/** A captured answer as the fixtures keep it: no paths, names or ports of this machine.
 * Only string values change, never keys (a hostname can be a field's name too). */
function scrub(value: unknown, ah: Ah, joined?: Ah): unknown {
  const user = userInfo().username;
  const host = hostname();
  const word = (s: string) => new RegExp(`\\b${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
  const text = (s: string) => {
    if (s === host) return 'host';
    const out = (joined ? s.replaceAll(joined.dir, '/home/me/far-host') : s)
      .replaceAll(ah.dir, '/home/me/ah-host')
      .replaceAll(REPO, '/repo')
      .replaceAll(process.execPath, '/usr/bin/node')
      .replaceAll(homedir(), '/home/me')
      .replaceAll(`localhost:${ah.port}`, 'localhost:7681')
      .replaceAll(`127.0.0.1:${ah.port}`, '127.0.0.1:7681')
      // A shell prompt on screen (an ask's context) says who's signed in where.
      .replace(word(host), 'host')
      .replace(word(user), 'me');
    for (const leak of [homedir(), ah.dir]) assert.ok(!out.includes(leak), `a fixture still holds ${leak}`);
    for (const name of [host, user]) assert.ok(!word(name).test(out), `a fixture still holds ${name}`);
    return out;
  };
  if (typeof value === 'string') return text(value);
  if (Array.isArray(value)) return value.map((v) => scrub(v, ah, joined));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, ah, joined)]));
  return value;
}

/** Server-sent frames, each one's data scrubbed and written back as the server wrote it. */
function scrubStream(stream: string, ah: Ah): string {
  return stream.split('\n\n').filter((f) => f.trim()).map((f) => {
    const event = /^event: (.*)$/m.exec(f)?.[1];
    const data = /^data: (.*)$/m.exec(f)?.[1];
    return data === undefined ? f : `${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(scrub(JSON.parse(data), ah))}`;
  }).join('\n\n') + '\n\n';
}

let ah: Ah;
let cookie: string;
before(async () => {
  // The built-in agents, and a stand-in that asks permission (a picker on screen).
  const asker = { id: 'test-asker', name: 'Asker', command: `exec ${process.execPath} ${PICKER} permission /dev/null`, match: '^node$', questions: 'claude', waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['Escape'] };
  ah = await startAh({ presets: [...DEFAULT_PRESETS, asker] });
  cookie = await signIn(ah);
});
after(() => cleanup(ah));

test('the shapes clients read are still all there', async () => {
  const seen = new Map<string, Set<string>>();
  // What each fixture holds: the answer, under the manifest path it's pinned at.
  const samples = new Map<string, unknown>();
  const take = (file: string, path: string, value: unknown) => {
    shape(value, path, seen);
    samples.set(file, value);
    return value;
  };
  const repoDir = `${ah.dir}/repo`;
  mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
  writeFileSync(`${repoDir}/README.md`, '# contract\n');
  execFileSync('git', ['-c', 'user.email=contract@example.com', '-c', 'user.name=Contract', 'add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.email=contract@example.com', '-c', 'user.name=Contract', 'commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });
  const created = await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: repoDir, label: 'contract' } });
  assert.equal(created.status, 201, created.body);
  const { uid } = created.json();
  take('window-created.json', 'POST /api/windows', created.json());
  const asking = (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'test-asker', cwd: `${ah.dir}/files` } })).json().uid;
  const state = async () => (await http(ah, 'GET', '/api/state', { cookie })).json();
  await until(async () => {
    const s = await state();
    return s.windows.some((w: { uid: string }) => w.uid === uid) && s.windows.find((w: { uid: string }) => w.uid === asking)?.ask?.options?.length;
  }, 15000, 'a shell, and an agent asking permission');
  // A message for the asking agent waits behind its picker: a queue with an item in it.
  take('send-queued.json', 'POST /api/sessions/:uid/send', (await http(ah, 'POST', `/api/sessions/${asking}/send`, { cookie, body: { text: 'after that, run the tests', id: 'contract-1' } })).json());
  take('sent.json', 'GET /api/sessions/:uid/sent/:id', (await http(ah, 'GET', `/api/sessions/${asking}/sent/contract-1`, { cookie })).json());
  shape((await http(ah, 'GET', `/api/sessions/${asking}/sent/never-sent`, { cookie })).json(), 'GET /api/sessions/:uid/sent/:id', seen);
  take('queue.json', 'GET /api/sessions/:uid/queue', (await http(ah, 'GET', `/api/sessions/${asking}/queue`, { cookie })).json());
  take('send-delivered.json', 'POST /api/sessions/:uid/send', (await http(ah, 'POST', `/api/sessions/${uid}/send`, { cookie, body: { text: 'true' } })).json());
  // A command that goes on printing keeps the shell working (its row's `busySince`) for as long as
  // this takes: back at its prompt it's idle after a quiet moment, gone from the state on a slow machine.
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { cookie, body: { text: 'while sleep 1; do echo .; done' } })).status, 200);

  // A Space with the repository attached (docs/spec/17-spaces.md): the shell started there is in it.
  assert.equal((await http(ah, 'POST', '/api/spaces', { cookie, body: { name: 'Contract' } })).status, 201);
  const attached = await http(ah, 'PUT', '/api/spaces/Contract/projects', { cookie, body: { projects: [repoDir] } });
  assert.equal(attached.status, 200, attached.body);
  take('space-projects.json', 'PUT /api/spaces/:name/projects', attached.json());
  await until(async () => (await state()).windows.find((w: { uid: string }) => w.uid === uid)?.space === 'Contract', 15000, 'the shell in the Space its repository is attached to');
  // Text left in the shell's box: its row carries it as its draft (draftPreview).
  assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/draft`, { cookie, body: { text: 'and then the docs', device: 'iPhone', client: 'contract' } })).status, 200);
  await until(async () => (await state()).windows.find((w: { uid: string }) => w.uid === uid)?.draft?.text === 'and then the docs', 15000, 'the shell row with its draft');
  // A question waiting on you, with everything one can carry (docs/spec/13-conductor.md, CND-4).
  const asked = await http(ah, 'POST', '/api/jobs', { cookie, body: { name: 'Storage', action: { kind: 'decide', title: 'Which database?', body: 'Both pass the tests.', options: ['Postgres', 'SQLite'], freeText: true, expiresSeconds: 86_400 }, trigger: { kind: 'manual' } } });
  assert.equal(asked.status, 201, asked.body);
  const question = (await http(ah, 'POST', `/api/jobs/${asked.json().id}/run`, { cookie })).json().id;
  // …and one an agent asked for itself.
  const own = await http(ah, 'POST', '/api/jobs/ask', { cookie, headers: await identityOf(ah, asking, cookie), body: { question: 'Ship it today?', options: ['Yes', 'Tomorrow'], expiresSeconds: 86_400 } });
  assert.equal(own.status, 201, own.body);
  take('ask.json', 'POST /api/jobs/ask', own.json());
  // …and one it took back, which only the state tells of.
  const back = await http(ah, 'POST', '/api/jobs/ask', { cookie, headers: await identityOf(ah, asking, cookie), body: { question: 'Tag it as well?' } });
  assert.equal((await http(ah, 'POST', `/api/jobs/runs/${back.json().id}/withdraw`, { cookie, headers: await identityOf(ah, asking, cookie) })).status, 200);
  await until(async () => (await state()).jobs.over?.some((o: { runId: string }) => o.runId === back.json().id), 15000, 'the one taken back');
  await until(async () => (await state()).jobs.waiting.filter((w: { runId: string }) => [question, own.json().id].includes(w.runId)).length === 2, 15000, 'both questions waiting');
  await until(async () => (await state()).windows.find((w: { uid: string }) => w.uid === uid)?.busySince, 15000, 'the shell working');
  take('hello.json', 'GET /api/hello', (await http(ah, 'GET', '/api/hello')).json());
  take('auth-status.json', 'GET /api/auth/status', (await http(ah, 'GET', '/api/auth/status', { cookie })).json());
  take('state.json', 'GET /api/state', await state());
  const answered = await http(ah, 'POST', `/api/jobs/runs/${question}/decide`, { cookie, body: { choice: 'SQLite', note: 'It’s one file' } });
  assert.equal(answered.status, 200, answered.body);
  take('job-answered.json', 'POST /api/jobs/runs/:run/decide', answered.json());
  take('capabilities.json', 'GET /api/capabilities', (await http(ah, 'GET', '/api/capabilities', { cookie })).json());
  writeFileSync(join(ah.dir, 'cache', 'ah', 'uploads', 'example.txt'), 'An example attachment.');
  take('storage.json', 'GET /api/storage', await until(async () => {
    const r = await http(ah, 'GET', '/api/storage', { cookie });
    assert.equal(r.status, 200, r.body);
    const value = r.json();
    return value.countedAt && value.state === 'ready' ? value : null;
  }, 20_000, 'storage counted in the background'));
  const storageProjects = take('storage-projects.json', 'GET /api/storage/projects', (await http(ah, 'GET', '/api/storage/projects', { cookie })).json()) as { items: Array<{ id: string }> };
  assert.ok(storageProjects.items.length);
  take('storage-project.json', 'GET /api/storage/projects/:id', (await http(ah, 'GET', `/api/storage/projects/${storageProjects.items[0].id}`, { cookie })).json());
  take('storage-files.json', 'GET /api/storage/files/:kind', (await http(ah, 'GET', '/api/storage/files/attachments', { cookie })).json());
  take('storage-attachments.json', 'GET /api/storage/attachments', (await http(ah, 'GET', '/api/storage/attachments', { cookie })).json());
  // The Spaces: only the ones made, each with its projects (docs/spec/17-spaces.md).
  take('spaces.json', 'GET /api/spaces', (await http(ah, 'GET', '/api/spaces', { cookie })).json());
  take('space-brief.json', 'GET /api/spaces/:name/brief', (await http(ah, 'GET', '/api/spaces/Contract/brief', { cookie })).json());
  take('space-context.json', 'GET /api/spaces/:name/context', (await http(ah, 'GET', '/api/spaces/Contract/context', { cookie })).json());
  // Supervision & Fleet coordination fixtures (tested directly by native iOS ProtocolFixtureTests).
  const supRes = await http(ah, 'PUT', `/api/sessions/${uid}/supervision`, { cookie, body: { role: 'chief', space: 'Contract', tags: ['space-chief'] } });
  assert.equal(supRes.status, 200, supRes.body);
  take('supervision.json', 'PUT /api/sessions/:uid/supervision', supRes.json());
  assert.equal((await http(ah, 'PUT', `/api/sessions/${asking}/supervision`, { cookie, body: { managedBy: uid } })).status, 200);
  const fwdRes = await http(ah, 'POST', `/api/sessions/${asking}/forward`, { cookie, body: { note: 'Needs human review' } });
  assert.equal(fwdRes.status, 200, fwdRes.body);
  take('forward.json', 'POST /api/sessions/:uid/forward', fwdRes.json());
  const taskRes = await http(ah, 'POST', '/api/fleet/tasks', { cookie, body: { title: 'Contract task', description: 'Verify wire shape', priority: 1, space: 'Contract', assignedUid: uid, verifyCmd: 'true' } });
  assert.equal(taskRes.status, 201, taskRes.body);
  take('fleet-task.json', 'POST /api/fleet/tasks', taskRes.json());
  take('fleet-tasks.json', 'GET /api/fleet/tasks', (await http(ah, 'GET', '/api/fleet/tasks?space=Contract', { cookie })).json());
  const mailRes = await http(ah, 'POST', '/api/fleet/mailbox', { cookie, body: { toUid: uid, kind: 'report', subject: 'Ready', body: 'All checks green' } });
  assert.equal(mailRes.status, 201, mailRes.body);
  take('fleet-mail.json', 'POST /api/fleet/mailbox', mailRes.json());
  const notice = await http(ah, 'POST', '/api/notices', { cookie, headers: await identityOf(ah, asking, cookie), body: { text: 'The nightly build is red.', level: 'info' } });
  assert.equal(notice.status, 201, notice.body);
  take('notice.json', 'POST /api/notices', notice.json());
  take('notices.json', 'GET /api/notices', (await http(ah, 'GET', '/api/notices', { cookie })).json());
  take('fleet-mailbox.json', 'GET /api/fleet/mailbox', (await http(ah, 'GET', `/api/fleet/mailbox?to=${uid}`, { cookie })).json());
  await until(async () => (await state()).notices.open.length === 1, 15000, 'the notice in the state');
  const first = await firstEvent(ah, '/api/events', cookie);
  assert.equal(first.event, 'state');
  // The stream as the app reads it (?delta=1): the same whole state first (the frame every
  // subscriber gets, pinned from here), then a session starting arrives as a patch carrying
  // windowsDelta.
  const stream = await streamUntil(ah, '/api/events?delta=1', cookie, (text) => /event: patch\ndata: .*"windowsDelta"/.test(text) && text.endsWith('\n\n'),
    () => http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'contract stream' } }));
  assert.match(stream, /^event: state\n/);
  shape(JSON.parse(/^data: (.*)$/m.exec(stream)![1]), 'SSE /api/events state', seen);
  // Refusals: the error body every client reads, with and without a code.
  const askId = (await state()).windows.find((w: { uid: string }) => w.uid === asking).askId;
  const approve = async () => {
    const at = Date.now();
    return { at, res: await http(ah, 'POST', `/api/sessions/${asking}/answer`, { cookie, body: { answer: 'approve', prompt: askId } }) };
  };
  let held = await approve();
  assert.equal(held.res.status, 200);
  let next = await approve();
  // An answer holds for a few seconds: only on a machine so busy that they went by can the next one go in, and then it's the one that holds.
  for (let n = 0; next.res.status === 200 && n < 5; n++) {
    assert.ok(Date.now() - held.at >= ANSWER_HOLD_MS, 'a second answer went in while the first one held');
    held = next;
    next = await approve();
  }
  const again = next.res;
  assert.equal(again.json().code, 'already_answered');
  take('error-code.json', 'error', again.json());
  take('error.json', 'error', (await http(ah, 'POST', '/api/sessions/nope/send', { cookie, body: { text: 'x', id: 'bad id' } })).json());

  // Each runs from a checkout of GitHub's main, as an installed House does: not this one, which
  // may be on a branch, detached or changed (its Version says so).
  const checkout = mkdtempSync(join(tmpdir(), 'ah-contract-checkout-'));
  const g = (...a: string[]) => execFileSync('git', ['-C', checkout, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a]);
  g('init', '--quiet', '-b', 'main');
  g('commit', '--quiet', '--allow-empty', '-m', 'The newest server');
  const house = await startHouse({ env: { hub: { AH_UPDATE_REPO: checkout }, far: { AH_UPDATE_REPO: checkout } } });
  const { hub, far } = house;
  await ofAHouse(house, take).finally(() => house.close());
  rmSync(checkout, { recursive: true, force: true });

  const now = [...seen].map(([k, v]) => `${k}: ${[...v].sort().join('|')}`).sort();
  if (process.env.AH_UPDATE_CONTRACT === '1') {
    writeFileSync(MANIFEST, `# Wire shapes clients read (test/contract.test.ts). Every line must keep existing with its\n# type; additions are fine; a type without \`null\` must not turn null. \`null\` alone: present,\n# any type. \`{*}\`: a map's values. Regenerate after an additive change.\n${now.join('\n')}\n`);
    mkdirSync(dirname(`${FIXTURES}x`), { recursive: true });
    for (const [file, value] of samples) writeFileSync(`${FIXTURES}${file}`, `${JSON.stringify(file.startsWith('house-') ? scrub(value, hub, far) : scrub(value, ah), null, 2)}\n`);
    writeFileSync(`${FIXTURES}state-stream.sse`, scrubStream(stream, ah));
  }
  const want = readFileSync(MANIFEST, 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
  const broken: string[] = [];
  for (const line of want) {
    const i = line.lastIndexOf(': ');
    const [path, type] = [line.slice(0, i), new Set(line.slice(i + 2).split('|'))];
    const got = seen.get(path);
    // Paths under an array that was empty this time can't be checked.
    const unseenArray = !got && [...path.matchAll(/\[\]/g)].some((m) => !seen.has(path.slice(0, m.index! + 2)));
    if (unseenArray) continue;
    if (!got) broken.push(`${path}: gone`);
    else if (!(type.size === 1 && type.has('null')) && [...got].some((g) => !type.has(g))) broken.push(`${path}: ${[...type].join('|')} → ${[...got].join('|')}`);
  }
  assert.deepEqual(broken, []);
  // What this scenario has to cover, or the manifest pins less than it claims.
  for (const p of ['House GET /api/jobs.jobs[].lastRun.outcome.shared', 'House GET /api/jobs.state.uncertain[].why', 'GET /api/state.windows[].ask.options[].label', 'GET /api/state.windows[].askId', 'GET /api/state.jobs.waiting[].options[]', 'GET /api/state.jobs.over[].from.event', 'GET /api/state.jobs.over[].text', 'GET /api/state.jobs.waiting[].from.uid', 'GET /api/sessions/:uid/queue[].id', 'GET /api/sessions/:uid/queue[].named', 'error.code', 'House GET /api/state.executionHosts[].id', 'House GET /api/state.windows[].host.id', 'House GET /api/state.history[].host.id', 'House GET /api/hosts.hosts[].id', 'House POST /api/jobs.action.hostId', 'House GET /api/state.jobs.next[].at']) assert.ok(seen.has(p), `not covered: ${p}`);
});
