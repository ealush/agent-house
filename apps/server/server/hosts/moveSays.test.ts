// What a move that brings unfinished work says before it's agreed to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Manifest, Preflight, WorkSaid } from '../migrate/manifest.ts';
import { bringing, inShort, leaving, told } from './moveSays.ts';

const work = (o: Partial<WorkSaid> = {}): WorkSaid => ({ n: 3, bytes: 10, mark: 'm', largest: [], secrets: [], committed: [], ...o });
const m = (w: WorkSaid | undefined, project: Partial<Manifest['project']> = {}) => ({ from: { host: 'atlas' }, session: { cwd: '/w/demo' }, project: { remote: 'https://git.example/acme/demo', pushed: true, work: w, ...project } }) as unknown as Manifest;
const pre = (o: Partial<Preflight> = {}) => ({ ok: true, takesWork: true, resolvedBy: 'prepared', destCwd: '/there/demo-2', requirements: [], prepare: { kind: 'worktree', cwd: '/there/demo-2', message: '' }, ...o }) as unknown as Preflight;
const says = (w: WorkSaid, o: { ticked?: string[]; project?: Partial<Manifest['project']>; pre?: Partial<Preflight> } = {}) => inShort(m(w, o.project), pre(o.pre), { secrets: o.ticked ?? [] }, 'studio')!;
const names = (n: number, ...some: string[]) => ({ n, some, mark: 'names:0' });

test('what goes is one sentence, with the folder it goes into by name', () => {
  assert.equal(says(work()).goes, '3 files of unfinished work go to studio, into a new folder: demo-2.');
  assert.equal(says(work({ n: 1 })).goes, '1 file of unfinished work goes to studio, into a new folder: demo-2.');
  assert.equal(says(work({ n: 0 }), { project: { pushed: false } }).goes, 'The commits that aren’t pushed go to studio, into a new folder: demo-2.');
  assert.equal(says(work({ branches: ['one', 'two'] }), { project: { pushed: false } }).goes, '3 files of unfinished work, the commits that aren’t pushed and the branches one and two go to studio, into a new folder: demo-2.');
  assert.equal(says(work(), { pre: { prepare: { kind: 'clone', cwd: '/there/demo-2', message: '' } as Preflight['prepare'] } }).goes, '3 files of unfinished work go to studio, into a new clone of acme/demo: demo-2.');
  assert.match(says(work(), { project: { remote: 'git@git.example:acme/demo.git' }, pre: { prepare: { kind: 'clone', cwd: '/there/demo-2', message: '' } as Preflight['prepare'] } }).goes, /a new clone of acme\/demo: /);
});

test('what looks like a secret is counted only once it’s ticked', () => {
  const two = work({ n: 2, secrets: [{ path: '.env.local', in: 'file' }, { path: 'a.pem', in: 'both' }] });
  assert.equal(says(two).goes, 'None of its unfinished work goes. On studio it gets a new folder: demo-2.');
  assert.match(says(two, { ticked: ['a.pem'] }).goes, /^1 file of unfinished work goes/);
  assert.match(says(two, { ticked: ['a.pem', '.env.local', 'not-listed'] }).goes, /^2 files/);
});

test('what stays says where, and for how long, and what git ignores', () => {
  const at = (what = '') => `The folder on atlas stays as it is${what}. A copy of this work is kept there for 30 days.`;
  assert.equal(says(work()).stays, at());
  assert.equal(says(work(), { project: { stays: { settings: names(1, '.env') } } }).stays, at(', with .env in it: git ignores it, and the agent may need it'));
  assert.equal(says(work(), { project: { stays: { ignored: names(9, 'a/', 'b/', 'c/') } } }).stays, at(', with a/, b/, c/ and 6 more in it: git ignores them'));
  assert.equal(says(work(), { project: { stays: { settings: names(1, '.env'), ignored: names(1, 'dist/') } } }).stays, at(', with .env and dist/ in it: git ignores them, and the agent may need .env'));
});

test('nothing is said in short when the work doesn’t go', () => {
  const no = (w: WorkSaid | undefined, p = pre(), project = {}) => inShort(m(w, project), p, { secrets: [] }, 'studio');
  assert.deepEqual([no(undefined), no(work({ cant: { code: 'work_lfs', message: 'x' } })), no(work(), pre({ takesWork: undefined })), no(work({ n: 0 }))], [null, null, null, null]);
});

test('only what the sentences and the list say is marked as told: the rest is to be agreed to', () => {
  const w = work({ n: 4, bytes: 300e6, secrets: [{ path: '.env.local', in: 'file' }], committed: ['key.pem'], branches: ['one'], branchesStay: names(1, 'two'), partly: names(1, 'long') });
  const list = bringing(m(w), pre(), { secrets: [] }, 'studio', ['helper']);
  const marks = (l: ReturnType<typeof told>) => l.map((r) => `${r.told ? '' : '!'}${r.code}`);
  assert.deepEqual(marks(told(list)), ['work_travels', '!work_large', '!work_shared', 'secrets_stay', '!secrets_committed', 'branches_travel', '!branches_stay', '!work_partly_read']);
  assert.ok(marks(told([...list, { code: 'branches_there', blocking: false, message: '' }])).includes('!branches_travel'), 'one is there already: not all go');
  assert.deepEqual(told([{ code: 'work_travels', blocking: true, message: '' }])[0].told, undefined);
});

test('left behind is said as plainly: what goes without it, and what stays', () => {
  const say = (project: Partial<Manifest['project']> = {}, p: Partial<Preflight> = {}) => leaving(m(undefined, { root: '/w/demo', dirty: 4, ...project }), pre({ takesWork: undefined, ...p }), 'studio');
  assert.deepEqual(say(), { goes: 'Only the conversation goes to studio, into a new folder: demo-2.', stays: 'The folder on atlas stays as it is, with 4 uncommitted changes in it.' });
  assert.equal(say({}, { requirements: [{ code: 'commits_travel', blocking: false, message: '' }] })!.goes, 'The conversation and the commits that aren’t pushed go to studio, into a new folder: demo-2.');
  assert.equal(say({}, { resolvedBy: 'folder_name' as Preflight['resolvedBy'], prepare: undefined })!.goes, 'Only the conversation goes to studio, into the folder that’s there: demo-2.');
  assert.equal(say({ dirty: 0, stays: { settings: names(1, '.env') } })!.stays, 'The folder on atlas stays as it is. So does .env: git ignores it, and the agent may need it.');
  assert.equal(say({ dirty: 1, stays: { settings: names(1, '.env'), ignored: names(1, 'dist/') } })!.stays, 'The folder on atlas stays as it is, with 1 uncommitted change in it. So do .env and dist/: git ignores them, and the agent may need .env.');
  assert.deepEqual([say({ root: null }), say({}, { ok: false }), say({}, { destCwd: null }), say({}, { prepare: { kind: 'folder', cwd: '/x', message: '' } as Preflight['prepare'] })], [null, null, null, null]);
});

test('a file’s name can’t pass for something else', () => {
  const [r] = bringing(m(work({ committed: ['a\u202egnp.exe\nstudio agrees'] })), pre(), { secrets: [] }, 'studio').filter((x) => x.code === 'secrets_committed');
  assert.doesNotMatch(r.message, /[\u202e\n]/);
});
