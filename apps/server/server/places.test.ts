// Which project a folder is, said the same on every machine, and where you last worked on it
// (docs/spec/20-one-house.md, HSE-7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureMigrated, getDb } from './db.ts';
import { projectId } from './git.ts';
import { Places } from './hosts/places.ts';

test('a project is its repository, however each machine reaches it, and without a key to it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-origin-'));
  execFileSync('git', ['init', '-q', dir]);
  mkdirSync(join(dir, 'web'));
  const id = (origin: string, sub = '') => {
    execFileSync('git', ['-C', dir, 'config', 'remote.origin.url', origin]);
    return projectId(join(dir, sub));
  };
  const app = 'https://github.com/me/app';
  for (const origin of [
    'https://github.com/me/app.git',
    'https://github.com/me/app.git/',
    'https://GitHub.com/Me/App/',
    'https://user:secret@github.com/me/app.git?access_token=secret#secret',
    'https://secret@github.com:443/me/app',
    'git@github.com:me/app.git',
    'github.com:me/app',
    'git@github.com:me/app.git?access_token=secret',
    'ssh://git@github.com/me/app.git',
    'ssh://git@github.com:22/me/app?token=secret',
    'ssh://git@ssh.github.com:443/me/app.git',
    'git+ssh://git@github.com/me/app.git',
    'git://github.com/me/app.git',
  ]) assert.equal(await id(origin), app, origin);
  assert.equal(await id('git@github.com:me/app.git', 'web'), `${app}#web`);
  // A forge at home, its ssh on a port of its own.
  assert.equal(await id('ssh://git@git.example.com:2222/me/app.git'), await id('https://git.example.com/me/app'));
  assert.notEqual(await id('https://git.example.com:8443/me/app'), await id('https://git.example.com/me/app'));
  // These say something only on the machine they're on, or nothing ah can read.
  for (const origin of ['../app.git', 'app.git', './x/app', '/srv/git/app.git', '~/git/app', 'file:///srv/git/app.git', 'C:\\git\\app', 'C:/git/app', 'http://localhost:3000/me/app.git', 'ssh://git@127.0.0.1:2222/me/app', 'git@localhost:me/app.git', 'http://[::1]:3000/me/app', 'ext::ssh -i key me@far %S app', 'user:secret@github.com:me/app.git', 'https://github.com/'])
    assert.equal(await id(origin), null, origin);
});

test('a path that names a project elsewhere says which only where it isn’t a folder here, and only when they agree', async () => {
  const path = join(tmpdir(), `ah-places-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  await ensureMigrated(path);
  const dir = mkdtempSync(join(tmpdir(), 'ah-places-'));
  const [plain, gone, shared, b] = ['plain', 'gone', 'shared', 'b'].map((n) => join(dir, n));
  mkdirSync(plain);
  const ids: Record<string, string> = { [`m1 ${plain}`]: 'A', [`m2 ${b}`]: 'A', [`m1 ${gone}`]: 'A', [`m1 ${shared}`]: 'A', [`m3 ${shared}`]: 'C' };
  const places = new Places(getDb(path), async (host, cwd) => ids[`${host} ${cwd}`] ?? null);
  for (const at of ['m1 ' + plain, 'm1 ' + gone, 'm1 ' + shared, 'm3 ' + shared, 'm2 ' + b]) await places.used(at.split(' ')[0], at.split(' ')[1]);
  const of = (cwd: string) => places.of(cwd, 'here', () => true);
  // A folder here with no origin isn't what another machine has at its path.
  assert.deepEqual(await of(plain), { last: 'm1', folders: { m1: plain } });
  // Not here: it's the one the machine that has it says, wherever else that is.
  assert.equal((await of(gone)).folders.m2, b);
  // Two machines have two projects at it.
  assert.deepEqual(await of(shared), { last: 'm3', folders: { m1: shared, m3: shared } });
});

test('a machine too slow to say which project a folder is, is asked again, and what it said before is kept', async () => {
  const path = join(tmpdir(), `ah-places-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  await ensureMigrated(path);
  const ids: Record<string, string> = { 'here /h/app': 'A', 'far /f/app': 'A' };
  let slow = true;
  let asked = 0;
  const tell = async (host: string, cwd: string) => {
    if (host === 'far') asked++;
    if (host === 'far' && slow) throw new Error('no answer in time');
    return ids[`${host} ${cwd}`] ?? null;
  };
  const places = new Places(getDb(path), tell);
  const of = (p: Places) => p.of('/h/app', 'here', () => true);
  await places.used('far', '/f/app');
  assert.deepEqual(await of(places), { last: null, folders: {} }, 'it still doesn’t answer: nothing is guessed');
  slow = false;
  // Also by the next ah: that it wasn't told is kept.
  const next = new Places(getDb(path), tell);
  assert.deepEqual(await of(next), { last: 'far', folders: { far: '/f/app' } });
  const before = asked;
  await of(next);
  assert.equal(asked, before, 'told once, it isn’t asked again');
  // Slow once more as another session starts there.
  slow = true;
  await next.used('far', '/f/app');
  assert.deepEqual(await of(next), { last: 'far', folders: { far: '/f/app' } });
  // A folder with no project is an answer too.
  slow = false;
  await next.used('far', '/f/plain');
  const plain = asked;
  await of(next);
  assert.equal(asked, plain);
});
