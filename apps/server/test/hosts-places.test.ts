// Choosing a machine for a new session (docs/spec/20-one-house.md, HSE-7): its agents and
// folders, seen from the hub, and the machine you last used for a project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { http } from './helpers.ts';
import { hostNamed, identityOf, startHouse, windowOf } from './hosts-bed.ts';
import { until } from './helpers.ts';

/** Makes `dir` a clone of `origin`. */
function repo(dir: string, origin: string) {
  execFileSync('git', ['-C', dir, 'init', '-q']);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin]);
}

test('a host’s agents and folders are seen from the hub, and only the folders it was given', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject } = house;
    mkdirSync(join(farProject, 'src'));
    const ask = (path: string) => http(hub, 'GET', `/api/hosts/${farId}/${path}`);
    const far = await hostNamed(hub, 'far');
    assert.ok(far.agents.includes('claude') && far.roots.length === 1, JSON.stringify(far));
    const projects = (await ask('projects')).json() as string[];
    assert.deepEqual(projects.map((p) => basename(p)), [basename(farProject)]);
    assert.equal((await ask(`dir?path=${encodeURIComponent(farProject)}`)).json().state, 'dir');
    assert.equal((await ask(`dir?path=${encodeURIComponent(join(farProject, 'fresh'))}`)).json().state, 'new');
    const listed = (await ask(`list?path=${encodeURIComponent(farProject)}`)).json();
    assert.ok(listed.entries.some((e: any) => e.name === 'src'), JSON.stringify(listed).slice(0, 300));
    assert.deepEqual(listed.roots, far.roots);
    assert.equal((await ask('list')).json().entries.length >= 1, true, 'nowhere named: its first folder');
    for (const path of ['dir?path=/etc', 'list?path=/etc', 'complete?dir=/etc&q=p', `list?path=${encodeURIComponent(join(farProject, '..', '..'))}`]) {
      const r = await ask(path);
      assert.deepEqual([r.status, r.json().code], [403, 'outside_roots'], path);
    }
    assert.equal((await http(hub, 'GET', '/api/hosts/nope/projects')).status, 404);
    house.wire.cut();
    await until(async () => (await ask('projects')).json().code === 'host_unavailable', 10_000, 'away');
  } finally {
    await house.close();
  }
});

test('the machine you last started a project on is said, by its repository or its path; an agent’s starts don’t count', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject, project } = house;
    const last = async (cwd: string) => (await http(hub, 'GET', `/api/hosts/last?cwd=${encodeURIComponent(cwd)}`)).json();
    const start = async (cwd: string, hostId?: string, headers: Record<string, string> = {}) => {
      const r = await http(hub, 'POST', '/api/windows', { headers, body: { preset: 'claude', cwd, worktree: false, ...(hostId ? { placement: { hostId } } : {}) } });
      assert.equal(r.status, 201, r.body);
      return r.json().uid as string;
    };
    // One project, at another path on each, cloned another way.
    repo(project, 'git@example.com:me/app.git');
    repo(farProject, 'https://someone:secret@example.com/me/App');
    assert.deepEqual(await last(project), { last: null, folders: {} });
    await start(farProject, farId);
    assert.equal((await last(project)).last, farId);
    const here = await start(project);
    const hubId = (await hostNamed(hub, (await http(hub, 'GET', '/api/state')).json().executionHosts.find((h: any) => h.kind === 'local').name)).id;
    const both = await last(project);
    assert.equal(both.last, hubId);
    assert.deepEqual(Object.keys(both.folders).sort(), [farId, hubId].sort());
    await until(async () => (await windowOf(hub, here))?.harnessId, 15_000, 'up');
    await start(farProject, farId, await identityOf(hub, here));
    assert.equal((await last(project)).last, hubId, 'what a session starts isn’t where you work');
    assert.deepEqual(await last('~'), { last: null, folders: {} });
    assert.equal((await start(farProject, farId)).length > 0, true);
    // Kept over a restart; gone with its host.
    const next = await house.restartHub();
    assert.equal((await http(next, 'GET', `/api/hosts/last?cwd=${encodeURIComponent(project)}`)).json().last, farId);
    await http(next, 'DELETE', `/api/hosts/${farId}`);
    assert.equal((await http(next, 'GET', `/api/hosts/last?cwd=${encodeURIComponent(project)}`)).json().last, hubId);
  } finally {
    await house.close();
  }
});

test('two folders with the same name are two projects', async () => {
  const house = await startHouse();
  try {
    const { hub, farId, farProject, project } = house;
    assert.equal(basename(project), basename(farProject));
    const last = async (cwd: string) => (await http(hub, 'GET', `/api/hosts/last?cwd=${encodeURIComponent(cwd)}`)).json();
    const start = async (cwd: string, hostId?: string) => assert.equal((await http(hub, 'POST', '/api/windows', { body: { preset: 'claude', cwd, worktree: false, ...(hostId ? { placement: { hostId } } : {}) } })).status, 201);
    const none = { last: null, folders: {} };
    // Neither says which it is: only its name is the same.
    await start(farProject, farId);
    assert.deepEqual(await last(project), none);
    assert.equal((await last(farProject)).last, farId, 'the very same path is taken for the same project');
    // Each is its own client's.
    repo(project, 'https://example.com/client-a/app');
    repo(farProject, 'https://example.com/client-b/app');
    await start(farProject, farId);
    assert.deepEqual(await last(project), none);
    // Two packages of one repository aren't one project either; the same one is.
    const [web, api] = ['web', 'api'].map((n) => join(project, n));
    const farWeb = join(farProject, 'web');
    for (const d of [web, api, farWeb]) mkdirSync(d);
    execFileSync('git', ['-C', farProject, 'remote', 'set-url', 'origin', 'https://example.com/client-a/app.git']);
    await start(farWeb, farId);
    assert.equal((await last(web)).last, farId);
    assert.deepEqual(await last(api), none);
  } finally {
    await house.close();
  }
});
