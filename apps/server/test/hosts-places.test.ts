// Choosing a machine for a new session (docs/spec/20-one-house.md, HSE-7): its agents and
// folders, seen from the hub, and the machine you last used for a project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fakePresets } from './fake-agents.ts';
import { http } from './helpers.ts';
import { hostNamed, identityOf, startHouse, started, windowOf } from './hosts-bed.ts';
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

test('a host’s models, efforts, modes and versions are its own, and what changes there is heard here', async () => {
  const late = (bin: string) => ({ id: 'late', name: 'Late', command: `${bin}/late --key sk-secret` });
  const house = await startHouse({
    farPresets: (bin) => [
      ...fakePresets(bin).map((p) => (p.id === 'codex' ? { ...p, models: [{ id: 'gpt-far', name: 'GPT Far', args: ['--model', 'gpt-far'] }], effort: { ...p.effort, levels: ['low'] }, modes: [{ id: 'default', name: 'Ask' }, { id: 'plan', name: 'Plan', args: ['--plan'] }] } : p)),
      late(bin),
    ],
  });
  try {
    const { hub, far, farId, farBin, farProject } = house;
    const presets = async (): Promise<any[]> => (await hostNamed(hub, 'far')).presets;
    const of = async (id: string) => (await presets()).find((p) => p.id === id);
    const codex = await of('codex');
    assert.deepEqual([codex.models, codex.effort, codex.modes.map((m: any) => m.id), codex.command, codex.available], [[{ id: 'gpt-far', name: 'GPT Far' }], { levels: ['low'] }, ['default', 'plan'], 'codex', true]);
    // This ah's own are what they were, and Settings → Hosts has the same.
    const here = (await http(hub, 'GET', '/api/state')).json();
    assert.deepEqual(here.presets.find((p: any) => p.id === 'codex').models.map((m: any) => m.id), ['gpt-x']);
    assert.equal(here.features.hostPresets, 3);
    assert.ok(!('presets' in here.executionHosts.find((h: any) => h.kind === 'local')), 'its own are the state’s');
    const listed = (await http(hub, 'GET', '/api/hosts')).json().hosts.find((h: any) => h.id === farId);
    assert.deepEqual(listed.presets, await presets());

    // An agent installed there while it's connected, then its version once that ah asks it.
    assert.equal((await of('late')).available, false);
    writeFileSync(join(farBin, 'late'), '#!/bin/sh\necho "late 2.0.0"\n', { mode: 0o755 });
    await until(async () => (await of('late')).available, 10_000, 'installed there');
    assert.ok((await hostNamed(hub, 'far')).agents.includes('late'));
    await http(far, 'POST', '/api/harnesses/check', { body: {} });
    await until(async () => (await of('late')).version === 'late 2.0.0', 10_000, 'its version');
    assert.ok(!JSON.stringify(await presets()).includes('sk-secret'), 'never how it’s run');

    // Checked again from here, as Settings → Hosts does: that machine's own CLIs, not this one's.
    writeFileSync(join(farBin, 'late'), '#!/bin/sh\necho "late 3.0.0"\n', { mode: 0o755 });
    const checked = await http(hub, 'POST', `/api/harnesses/check?host=${farId}`, { body: {} });
    assert.equal(checked.json().agents.find((a: any) => a.id === 'late')?.version, 'late 3.0.0', checked.body);
    await until(async () => (await of('late')).version === 'late 3.0.0', 10_000, 'and its presets say so');
    // Its command line stays there, whichever way its agents are asked for; that ah's own page has it.
    const listedThere = await http(hub, 'GET', `/api/harnesses?host=${farId}`);
    for (const r of [checked, listedThere]) {
      assert.ok(!r.body.includes('sk-secret'), r.body);
      assert.equal(r.json().agents.find((a: any) => a.id === 'late').command, 'late');
    }
    assert.match((await http(far, 'GET', '/api/harnesses')).json().agents.find((a: any) => a.id === 'late').command, /late --key sk-secret$/);

    // And whether it's in step with this ah is said, in words: nothing is while it is.
    const drift = async () => { const r = (await http(hub, 'GET', '/api/hosts')).json(); return { summary: r.summary, attention: r.hosts.find((h: any) => h.name === 'far').attention }; };
    // (This ah's own versions: a running one asks its CLIs by itself, a test's doesn't.)
    await http(hub, 'POST', '/api/harnesses/check', { body: {} });
    assert.deepEqual(await drift(), { summary: { attention: 0, text: 'All in step.' }, attention: [] });
    writeFileSync(join(farBin, 'codex'), '#!/bin/sh\necho "codex 0.9.0"\n', { mode: 0o755 });
    await http(hub, 'POST', `/api/harnesses/check?host=${farId}`, { body: {} });
    await until(async () => (await drift()).attention.length, 10_000, 'an older CLI there is said');
    assert.deepEqual(await drift(), { summary: { attention: 1, text: 'far needs attention.' }, attention: [{ kind: 'agent', text: 'Codex is older there: 0.9.0, and 1.0.0 here.' }] });
    copyFileSync(join(house.hub.dir, 'bin', 'codex'), join(farBin, 'codex'));
    await http(hub, 'POST', `/api/harnesses/check?host=${farId}`, { body: {} });
    await until(async () => !(await drift()).attention.length, 10_000, 'and in step again');

    // What it doesn't have is refused by name before it's asked: nothing is made, there or here.
    const start = (body: Record<string, unknown>) => http(hub, 'POST', '/api/windows', { body: { preset: 'codex', cwd: farProject, worktree: false, placement: { hostId: farId }, requestId: 'one-same-start', ...body } });
    for (const [body, says] of [
      [{ model: 'gpt-x' }, /^Codex on far \(codex 1\.0\.0\) doesn't have the model GPT X: it has GPT Far\./],
      [{ mode: 'yolo' }, /has no mode "yolo": it has default and plan/],
      [{ effort: 'high' }, /doesn't take effort "high": it takes low/],
      [{ preset: 'muse' }, /^far has no agent called muse/],
    ] as const) {
      const r = await start(body);
      assert.deepEqual([r.status, r.json().code], [400, 'not_on_host'], r.body);
      assert.match(r.json().error, says);
    }
    assert.equal((await started(far)).length, 0);
    assert.deepEqual((await http(hub, 'GET', '/api/state')).json().windows.filter((w: any) => w.host && w.session !== '_harness'), [], 'nor listed here');
    const job = (action: Record<string, unknown>) => http(hub, 'POST', '/api/jobs', { body: { name: 'Nightly', action: { kind: 'launch', preset: 'codex', cwd: farProject, prompt: 'Go', hostId: farId, ...action }, trigger: { kind: 'cron', expr: '0 4 * * *', tz: 'UTC' } } });
    assert.match((await job({ model: 'gpt-x' })).json().error, /doesn't have the model GPT X/, 'a job isn’t saved to fail at night');
    const saved = await job({ model: 'gpt-far', mode: 'plan' });
    assert.ok(saved.status < 300, saved.body);
    // The same press, with what it does have (its own model, which isn't one of this ah's).
    const made = await start({ model: 'gpt-far', mode: 'plan', effort: 'low' });
    assert.equal(made.status, 201, made.body);

    // Kept out of New session here: there too.
    await http(hub, 'POST', '/api/harnesses/codex', { body: { hidden: true } });
    assert.equal((await of('codex')).hidden, true);

    // Away, it's as it last said; and after this ah restarts too.
    house.wire.cut();
    await until(async () => !(await hostNamed(hub, 'far')).online, 10_000, 'away');
    const after = await house.restartHub();
    assert.equal((await hostNamed(after, 'far')).presets.find((p: any) => p.id === 'late').version, 'late 3.0.0');
  } finally {
    await house.close();
  }
});
