// The second reader's six data-loss probes, made into assertions on disposable hosts.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ensureMigrated, getDb, disconnectAll } from '../server/db.ts';
import { identityOf } from './hosts-bed.ts';
import { cleanup, http, signIn, startAh, until } from './helpers.ts';

after(disconnectAll);
async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'ah-clear-refs-'));
  const uploads = join(dir, 'cache', 'ah', 'uploads');
  const state = join(dir, 'state', 'ah');
  mkdirSync(uploads, { recursive: true });
  // "~/.cache/ah/uploads" means this folder, as on every real host: a test host's cache is beside its home, not under it.
  mkdirSync(join(dir, 'home'), { recursive: true });
  symlinkSync(join(dir, 'cache'), join(dir, 'home', '.cache'));
  const file = join(state, 'ah.db');
  await ensureMigrated(file);
  const path = (name: string) => join(uploads, name);
  return { dir, state, uploads, path, db: getDb(file), put(name: string, old = true) {
    writeFileSync(path(name), 'original bytes');
    if (old) utimesSync(path(name), new Date(0), new Date(0));
    return path(name);
  } };
}

for (const kind of ['note', 'task'] as const) test(`Clear keeps an old attachment in an open ${kind}`, async () => {
  const f = await fixture();
  const needed = f.put('needed.png');
  const unused = f.put('unused.png');
  if (kind === 'note') await f.db.note.create({ data: { id: 'note', title: 'A plan', markdown: `Look at ${needed}`, seq: 1 } });
  else await f.db.fleetTask.create({ data: { id: 'task', title: 'Match this', description: needed, status: 'in_progress' } });
  const ah = await startAh({}, f.dir);
  try {
    const r = await http(ah, 'POST', '/api/system/uploads/clear', { cookie: await signIn(ah), body: {} });
    assert.equal(r.status, 200, r.body);
    assert.equal(existsSync(needed), true, `${kind} still needs its attachment`);
    assert.equal(existsSync(unused), false, 'the old unused control is removed');
  } finally { await cleanup(ah); }
});

test('a job that names the whole upload folder keeps its files', async () => {
  const f = await fixture();
  const needed = f.put('folder.png');
  await f.db.job.create({ data: { id: 'folder', name: 'Sort the folder', state: 'paused', actionJson: JSON.stringify({ kind: 'send', target: 'later', text: `Sort what is in ${f.uploads}/ by date` }), triggerJson: '{"kind":"manual"}' } });
  const ah = await startAh({}, f.dir);
  try {
    const r = await http(ah, 'POST', '/api/system/uploads/clear', { cookie: await signIn(ah), body: {} });
    assert.equal(r.status, 200, r.body);
    assert.equal(existsSync(needed), true);
  } finally { await cleanup(ah); }
});

test('a fresh unnamed upload survives Clear after a host restart', async () => {
  const f = await fixture();
  const unused = f.put('old-unused.png');
  const ah = await startAh({}, f.dir);
  try {
    const cookie = await signIn(ah);
    const upload = await http(ah, 'POST', '/api/upload?name=fresh.png', { cookie, body: { picture: 'example' } });
    assert.equal(upload.status, 201, upload.body);
    const path = upload.json().path;
    const again = await ah.restart();
    const r = await http(again, 'POST', '/api/system/uploads/clear', { cookie: await signIn(again), body: {} });
    assert.equal(r.status, 200, r.body);
    assert.equal(existsSync(path), true, 'the day on disk survives process memory');
    assert.equal(existsSync(unused), false);
  } finally { await cleanup(ah); }
});

for (const owner of ['drafts', 'queue'] as const) test(`unreadable saved ${owner} make Clear refuse before deleting anything`, async () => {
  const f = await fixture();
  const file = f.put('needed.png');
  const unused = f.put('old-control.png');
  if (owner === 'drafts') writeFileSync(join(f.state, 'drafts.json'), '{"draft":');
  else await f.db.session.create({ data: { uid: 'broken', harness: 'shell', cwd: f.dir, lifecycle: 'ended', metaJson: '{"ah.queue":' } });
  const ah = await startAh({}, f.dir);
  try {
    const r = await http(ah, 'POST', '/api/system/uploads/clear', { cookie: await signIn(ah), body: {} });
    assert.equal(r.status, 500, r.body);
    assert.match(r.json().error, /could not be read/i);
    assert.equal(readFileSync(file, 'utf8'), 'original bytes');
    assert.equal(existsSync(unused), true, 'a failed scan removes nothing, including the control');
  } finally { await cleanup(ah); }
});

test('an inbox list is not a full read; showing the mail releases its attachment without acknowledgement', async () => {
  const f = await fixture();
  const listed = f.put('listed.png');
  const unlisted = f.put('unlisted.png');
  const ah = await startAh({}, f.dir);
  try {
    const cookie = await signIn(ah);
    const open = async () => (await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'shell', cwd: join(f.dir, 'files') } })).json().uid as string;
    const uid = await open();
    const other = await open();
    await until(async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.some((w: { uid: string }) => w.uid === uid), 20_000, 'mail reader started');
    const headers = await identityOf(ah, uid, cookie);
    const send = (to: string, path: string) => http(ah, 'POST', '/api/fleet/mailbox', { cookie, body: { toUid: to, body: `${'Read these instructions first. '.repeat(4)}\nThe attachment: ${path}` } });
    const mail = await send(uid, listed);
    await send(other, unlisted);
    assert.equal((await http(ah, 'GET', '/api/fleet/mailbox', { cookie, headers })).status, 200);
    const clear = () => http(ah, 'POST', '/api/system/uploads/clear', { cookie, body: {} });
    assert.equal((await clear()).status, 200);
    assert.equal(existsSync(listed), true, 'listing a preview does not mark a whole message read');
    assert.equal(existsSync(unlisted), true);
    const shown = await http(ah, 'GET', `/api/fleet/mailbox/${mail.json().id}`, { cookie, headers });
    assert.equal(shown.status, 200, shown.body);
    assert.equal(shown.json().ackedAt, null);
    assert.equal((await clear()).status, 200);
    assert.equal(existsSync(listed), false, 'a full recipient read is separate from acknowledgement');
    assert.equal(existsSync(unlisted), true);
  } finally { await cleanup(ah); }
});

// The second reader's presses of 29 December, each as a row: what a text may say about the folder itself.
const ABOUT_THE_FOLDER: Array<[string, (folder: string) => string]> = [
  ['in passing, home form', () => 'Pasted files land in `~/.cache/ah/uploads`.'],
  ['in passing, full path', (u) => `Pasted files land in ${u}, one a paste.`],
  ['a task on it that ends the sentence', (u) => `Sort everything in ${u}.`],
  ['a task on it, then a colon', (u) => `Sort ${u}: newest first.`],
  ['a pattern', (u) => `Pack ${u}/*.png please`],
  ['a pattern by day', (u) => `Pack ${u}/2026-12-2*`],
  ['$HOME', () => 'Sort $HOME/.cache/ah/uploads by date'],
  ['a slash and no more', (u) => `Sort what is in ${u}/ by date`],
];
const clear = async (ah: Parameters<typeof http>[0], cookie: string) => {
  const r = await http(ah, 'POST', '/api/system/uploads/clear', { cookie, body: {} });
  assert.equal(r.status, 200, r.body);
  return r.json();
};

test('notes that speak of the upload folder, in any words, keep nothing: only a file a note names stays', async () => {
  const f = await fixture();
  f.put('2026-12-20-a.png'); f.put('b.png');
  const named = f.put('named.png');
  for (const [name, text] of ABOUT_THE_FOLDER) await f.db.note.create({ data: { id: name, title: 'Where files go', markdown: text(f.uploads), seq: 1 } });
  await f.db.note.create({ data: { id: 'names one', title: 'A plan', markdown: 'As in ~/.cache/ah/uploads/named.png, and nothing else.', seq: 1 } });
  const ah = await startAh({}, f.dir);
  try {
    assert.deepEqual(await clear(ah, await signIn(ah)), { ok: true, removed: 2, kept: 1 });
    assert.equal(existsSync(named), true, 'a file named in the home form is a named file');
  } finally { await cleanup(ah); }
});

test('a job on the whole upload folder, in any words, keeps everything, and the answer says which job', async () => {
  const f = await fixture();
  const files = [f.put('2026-12-20-a.png'), f.put('b.png')];
  const says = (text: string) => JSON.stringify({ kind: 'send', target: 'later', text });
  await f.db.job.create({ data: { id: 'sort', name: 'Sort pictures', state: 'paused', actionJson: says('nothing yet'), triggerJson: '{"kind":"manual"}' } });
  const ah = await startAh({}, f.dir);
  try {
    const cookie = await signIn(ah);
    for (const [name, text] of ABOUT_THE_FOLDER) {
      await f.db.job.update({ where: { id: 'sort' }, data: { actionJson: says(text(f.uploads)) } });
      assert.deepEqual(await clear(ah, cookie), { ok: true, removed: 0, kept: 2, held: { kind: 'job', title: 'Sort pictures' } }, name);
      assert.deepEqual(files.map((file) => existsSync(file)), [true, true], name);
    }
    // Another folder whose name only begins the same way is not this one.
    await f.db.job.update({ where: { id: 'sort' }, data: { actionJson: says(`Sort ${f.uploads}-old/, ${f.uploads}2/a.png, ${f.uploads}.bak and ${f.uploads}/gone.png`) } });
    assert.deepEqual(await clear(ah, cookie), { ok: true, removed: 2, kept: 0 });
  } finally { await cleanup(ah); }
});

test('a draft and a waiting message on the whole folder keep everything, named by their session and never by their words', async () => {
  const f = await fixture();
  const file = f.put('b.png');
  const at = Math.floor(Date.now() / 1000);
  const session = (uid: string, title: string, meta: object) => f.db.session.create({ data: { uid, title, harness: 'shell', cwd: f.dir, lifecycle: 'ended', endedAt: at, createdAt: at, metaJson: JSON.stringify(meta) } });
  await session('atlas', 'Atlas', { 'ah.queue': [{ id: 'q1', text: `Sort everything in ${f.uploads}.`, enter: true, at }] });
  await session('orbit', 'Orbit', {});
  writeFileSync(join(f.state, 'drafts.json'), JSON.stringify({ orbit: { text: 'Then pack ~/.cache/ah/uploads: all of it', at: Date.now(), device: 'Browser', client: 'test' } }));
  const ah = await startAh({}, f.dir);
  try {
    const cookie = await signIn(ah);
    assert.deepEqual(await clear(ah, cookie), { ok: true, removed: 0, kept: 1, held: { kind: 'draft', title: 'Orbit' } });
    assert.equal((await http(ah, 'PUT', '/api/sessions/orbit/draft', { cookie, body: { text: '', device: 'Browser', client: 'test' } })).status, 200);
    const answer = await clear(ah, cookie);
    assert.deepEqual(answer, { ok: true, removed: 0, kept: 1, held: { kind: 'message', title: 'Atlas' } });
    assert.doesNotMatch(JSON.stringify(answer), /Sort everything/);
    assert.equal(existsSync(file), true);
  } finally { await cleanup(ah); }
});

test('a picture sent long ago stays while your prompt history still offers it', async () => {
  const f = await fixture();
  const sent = f.put('sent.png');
  const unsent = f.put('unsent.png');
  await f.db.prompt.create({ data: { text: `Look at ${sent}`, at: Math.floor(Date.now() / 1000) - 90 * 86400 } });
  const ah = await startAh({}, f.dir);
  try {
    assert.deepEqual(await clear(ah, await signIn(ah)), { ok: true, removed: 1, kept: 1 });
    assert.deepEqual([existsSync(sent), existsSync(unsent)], [true, false]);
  } finally { await cleanup(ah); }
});
