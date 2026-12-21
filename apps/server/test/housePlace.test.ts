// The rules New session and its neighbours follow with several machines (docs/spec/20-one-house.md,
// HSE-7): which machine it opens on, in which folder, what one press of Start is, and how a row
// says where a session runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, normalize, type ExecutionHost, type State } from '../web/api.ts';
import { hostMerger } from '../web/hostMerge.ts';
import { MOVE_MACHINE, PICK_MACHINE, hasHostsPage, joinCommand, machineName, machineNote, machinesOf, movesMachine, osName, sessionsOn } from '../web/machines.ts';
import { Presses, folderOn, machineOfFolder, startMachine } from '../web/newPlace.ts';
import { statusClass, statusWord } from '../web/status.ts';

const hub: ExecutionHost = { id: 'H', name: 'desk', kind: 'local', online: true, draining: false };
const mac: ExecutionHost = { id: 'M', name: 'mac', kind: 'runner', online: true, draining: false, agents: ['claude', 'shell'], roots: ['~/code'] };
const machines = [hub, mac];
const on = { id: 'M', name: 'mac', online: true, lastSeenAt: null };

test('a choice of machine only once another joined, on an ah that has it, this one first', () => {
  const state = (executionHosts: ExecutionHost[] | null | undefined, v?: number) => ({ executionHosts, features: v === undefined ? {} : { multiHostExecution: v } });
  assert.deepEqual(machinesOf(state(null, 4), PICK_MACHINE), []);
  assert.deepEqual(machinesOf(state([hub], 4), PICK_MACHINE), []);
  assert.deepEqual(machinesOf(state(machines, 2), PICK_MACHINE), [], 'an older ah says no folders');
  assert.deepEqual(machinesOf(state([mac, hub], 3), PICK_MACHINE).map((m) => m.name), ['desk', 'mac']);
  assert.deepEqual(machinesOf(state(machines, 3), MOVE_MACHINE), []);
  assert.equal(movesMachine(state(machines, 4) as State, 'codex'), true);
  for (const agent of ['gemini', null]) assert.equal(movesMachine(state(machines, 4) as State, agent), false, String(agent));
});

test('it opens on the machine used last, else the folder’s own; one that can’t start it is said, not picked', () => {
  const open = (last: string | null, m = mac, from = 'H', agent?: string) => startMachine({ last, from, machines: [hub, m], agent, name: () => 'Codex' });
  assert.deepEqual(open(null), { machine: 'H', why: null });
  assert.deepEqual(open('M'), { machine: 'M', why: null });
  assert.deepEqual(open('H', mac, 'M'), { machine: 'H', why: null }, 'used here since');
  assert.deepEqual(open(null, mac, 'M'), { machine: 'M', why: null }, 'a folder only that machine has');
  assert.deepEqual(open('M', { ...mac, online: false }), { machine: 'H', why: 'mac is unavailable' });
  assert.deepEqual(open('M', { ...mac, draining: true }), { machine: 'H', why: 'mac takes no new sessions now' });
  assert.deepEqual(open('M', mac, 'H', 'codex'), { machine: 'H', why: "mac doesn't have Codex" });
  assert.deepEqual(open('M', mac, 'H', 'claude'), { machine: 'M', why: null });
  assert.deepEqual(open('gone'), { machine: 'H', why: null }, 'a machine that left');
});

test('the project’s folder on another machine: its own there, else the same path where that may be, else the first', async () => {
  const from = { machine: 'H', cwd: '~/code/app' };
  const says = (a: unknown) => ({ dir: async () => { if (a instanceof Error) throw a; return a as { state: 'dir'; root: string }; } });
  const never = says(new Error('not asked'));
  assert.equal(await folderOn('H', from, { H: '~/other' }, never, []), '~/code/app', 'back where it was chosen');
  assert.equal(await folderOn('M', from, { M: '~/work/app' }, never, ['~/code']), '~/work/app');
  assert.equal(await folderOn('M', from, {}, says({ state: 'dir', root: '~/code' }), ['~/code']), '~/code/app');
  assert.equal(await folderOn('M', from, {}, says({ state: 'new', root: '~/code' }), ['~/code']), '~/code/app', 'to be made, and the form says so');
  assert.equal(await folderOn('M', from, {}, says({ state: 'missing', root: '~/code' }), ['~/code']), '~/code');
  assert.equal(await folderOn('M', from, {}, says(new ApiError('sessions on this host start in ~/work', 403, 'outside_roots')), ['~/work']), '~/work');
  // Asked and not answered: by the path alone, whole names only.
  const lost = says(new TypeError('Failed to fetch'));
  assert.equal(await folderOn('M', from, {}, lost, ['~/code/']), '~/code/app');
  assert.equal(await folderOn('M', { ...from, cwd: '~/codex/app' }, {}, lost, ['~/code']), '~/code');
});

test('a folder is another machine’s only when no session here works in it', () => {
  const w = (projectPath: string, runsOn: typeof on | null, activity = 1) => ({ projectPath, runsOn, activity });
  assert.equal(machineOfFolder('/Users/me/app', [w('/Users/me/app', on)], []), 'M');
  assert.equal(machineOfFolder('/Users/me/app/', [], [{ cwd: '/Users/me/.worktrees/app/fix-1', runsOn: on, at: 1 }]), 'M', 'a worktree beside it is its project');
  assert.equal(machineOfFolder('/Users/me/app', [], [{ cwd: '/Users/me/app', runsOn: on, at: 1 }]), 'M');
  assert.equal(machineOfFolder('~/app', [w('~/app', on, 9), w('~/app', null)], []), null);
  assert.equal(machineOfFolder('~/app', [w('~/app', { ...on, id: 'X' }, 1), w('~/app', on, 2)], []), 'M', 'the latest');
  assert.equal(machineOfFolder('~/app', [], []), null);
});

test('one press of Start keeps its id while its answer may still come; any other press has its own', () => {
  let n = 0;
  const presses = new Presses(() => `p${++n}`);
  const body = { cwd: '~/app' };
  assert.equal(presses.id(body), 'p1');
  presses.failed(new TypeError('Failed to fetch'));
  assert.equal(presses.id({ ...body }), 'p1', 'the answer was lost');
  presses.failed(new ApiError('mac stopped answering', 504, 'launch_uncertain', { code: 'launch_uncertain' }));
  assert.equal(presses.id(body), 'p1', 'it may have started');
  presses.failed(new ApiError('Bad Gateway', 502, null));
  assert.equal(presses.id(body), 'p1', 'a proxy answered, not ah');
  presses.failed(new ApiError('mac is unavailable', 503, 'host_unavailable', { code: 'host_unavailable' }));
  assert.equal(presses.id(body), 'p2', 'nothing was started');
  assert.equal(presses.id({ cwd: '~/other' }), 'p3', 'something else was asked');
});

test('a row says the machine it runs on, and that it’s unavailable; this ah only beside its peers', () => {
  const row = { uid: 'a1', name: 'a', status: 'busy', agent: 'claude' };
  const state = normalize({ hostname: 'desk', windows: [row, { ...row, uid: 'a2', host: { ...on, online: false } }], history: [{ ref: 'h1', host: on, at: 1, pinned: false }] } as unknown as State);
  const merged = hostMerger()(state, []);
  const [here, there] = merged.windows;
  assert.deepEqual([here.host, there.host, there.runsOn?.name], ['desk', 'desk', 'mac'], 'asked of the ah that lists it');
  assert.deepEqual([machineName(here, false), machineName(here, true), machineName(there, true)], [null, 'desk', 'mac']);
  assert.deepEqual([machineNote(there, false), machineNote(merged.history[0], false)], ['mac unavailable', 'mac']);
  assert.deepEqual([statusWord(there), statusClass(there)], ['unavailable', 'idle'], 'what it was doing when last seen isn’t what it’s doing');
  assert.equal(statusWord(here), 'working');
  assert.equal(normalize(state).windows[1].runsOn?.name, 'mac', 'kept as later patches come over it');
});

test('Settings → Hosts: on an ah that has it, each machine counting its own sessions', () => {
  assert.deepEqual([{ multiHostExecution: 2 }, { multiHostExecution: 1 }, {}, undefined].map(hasHostsPage), [true, false, false, true]);
  const windows = [{ host: 'desk' }, { host: 'desk', runsOn: on }, { host: 'desk', runsOn: on }, { host: 'peer' }, { host: 'peer', runsOn: { ...on, id: 'X' } }];
  assert.equal(sessionsOn(windows, 'desk', hub), 1, 'not a peer’s');
  assert.equal(sessionsOn(windows, 'desk', mac), 2);
  assert.deepEqual(['darwin', 'linux', 'freebsd', null].map(osName), ['macOS', 'Linux', 'freebsd', null]);
  assert.equal(joinCommand('https://desk.example.ts.net', 'ABCDE-FGHJK'), 'ah join https://desk.example.ts.net ABCDE-FGHJK');
});
