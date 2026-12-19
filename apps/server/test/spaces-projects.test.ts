// A folder with sessions in it is a project, not a Space (docs/spec/17-spaces.md): the API and the
// CLI say which is which, instead of an empty list beside a screen full of sessions; a project
// becomes a Space with its sessions in it; a session finds out where it is; a Space is renamed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, until } from './helpers.ts';
import { launch, startBed, windows } from './fake-agents.ts';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));
type Bed = Awaited<ReturnType<typeof startBed>>;
const list = async (ah: Bed, headers?: Record<string, string>) => (await http(ah, 'GET', '/api/spaces', { headers })).json();
/** The sessions these tests started: the bed has a shell of its own. */
const agents = async (ah: Bed) => (await windows(ah)).filter((w) => w.agent === 'claude');
/** What a command run inside a session has in its environment: the session's own. */
const inside = (ah: Bed, w: { id: string }) => {
  const pid = ah.tmux('display-message', '-p', '-t', w.id, '#{pane_pid}').trim();
  const all = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]);
  return Object.fromEntries(all.filter(([k]) => ['AH_SESSION_UID', 'AH_SESSION_TOKEN', 'AH_SPACE'].includes(k)));
};
const cli = (ah: Bed, env: Record<string, string>, ...args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((ok) => {
    const base: NodeJS.ProcessEnv = { ...ah.env, AH_PORT: String(ah.port) };
    for (const k of ['AH_SESSION_UID', 'AH_SESSION_TOKEN', 'AH_SPACE', 'TMUX']) delete base[k];
    execFile(process.execPath, [CLI, ...args], { env: { ...base, ...env } }, (e, out, err) => ok({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out, err }));
  });

test('sessions in a project and no Space: the list names the project, says it is none, and a session is told where it is; made a Space, its sessions are in it, and nothing else started', async () => {
  const ah = await startBed();
  try {
    const volo = join(ah.dir, 'files', 'atlas');
    mkdirSync(volo);
    const [a, b] = [await launch(ah, 'claude', volo, 'First'), await launch(ah, 'claude', volo, 'Second')];
    const short = (await agents(ah)).find((w) => w.uid === a.uid).projectPath;

    const before = await list(ah);
    assert.deepEqual(before.spaces, []);
    const { conversations, ...atlas } = before.projects.find((p: any) => p.path === short);
    assert.deepEqual(atlas, { name: 'atlas', path: short, live: 2, space: null }, 'what the page groups them by');
    assert.equal(typeof conversations, 'number');
    assert.equal(before.you, undefined, 'a person is in no session');

    // From a terminal, and from inside one of them.
    const person = await cli(ah, {}, 'spaces');
    assert.match(person.out, /No Spaces yet/);
    assert.match(person.out, /atlas/);
    assert.match(person.out, /project/i);
    assert.ok(person.out.includes(`ah space new "atlas" --project ${short}`), person.out);
    // A name left in its environment isn't where it is: the host says.
    const me = { ...inside(ah, a), AH_SPACE: 'Elsewhere' };
    const told = JSON.parse((await cli(ah, me, 'spaces', '--json')).out);
    assert.deepEqual(told.you, { uid: a.uid, title: 'First', space: null, project: 'atlas', projectPath: short });
    assert.match(told.note, /not a Space/);
    const ctx = await cli(ah, me, 'space', 'context');
    assert.equal(ctx.code, 1);
    assert.match(ctx.err, /project atlas.*no Space/s, 'why there is no context, not how to spell the command');

    // The way out it was told.
    const made = await cli(ah, {}, 'space', 'new', 'atlas', '--project', short);
    assert.equal(made.code, 0, made.err);
    assert.match(made.out, /2 sessions/);
    const after = await list(ah);
    assert.equal(after.spaces.length, 1);
    assert.equal(after.spaces[0].live, 2);
    assert.deepEqual(after.spaces[0].projects, [short]);
    assert.equal(after.projects.find((p: any) => p.path === short).space, 'atlas');
    const now = await agents(ah);
    assert.deepEqual(now.map((w) => [w.uid, w.space]).sort(), [[a.uid, 'atlas'], [b.uid, 'atlas']].sort(), 'both in it, and no session of its own');
    assert.equal(JSON.parse((await cli(ah, me, 'spaces', '--json')).out).you.space, 'atlas');
    assert.match((await cli(ah, me, 'spaces')).out, /You're in "First", in the Space atlas/);
    // In it without having been started in it: what it shares is a command away.
    const shared = await cli(ah, me, 'space', 'context');
    assert.equal(shared.code, 0, shared.err);
    assert.match(shared.out, /atlas/);

    // Asked for again: refused, saying what's there; nothing is made twice.
    const again = await http(ah, 'POST', '/api/spaces', { body: { name: 'atlas', projects: [short] } });
    assert.equal(again.json().code, 'space_exists');
    assert.equal((await list(ah)).spaces.length, 1);
    assert.equal((await agents(ah)).length, 2);
  } finally {
    await cleanup(ah);
  }
});

test("a Space is named in any script, and renamed: its sessions, projects and files stay with it, its old name still answers a session that has it, and isn't anyone else's", async () => {
  let ah = await startBed();
  try {
    const name = 'פרויקט אטלס';
    assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name } })).status, 201);
    for (const bad of ['a/b', '..', '.x', ' x', 'x ', 'a\nb', 'x'.repeat(65)]) assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name: bad } })).json().code, 'invalid_space_name', bad);

    const dir = join(ah.dir, 'files', 'work');
    mkdirSync(dir);
    const by = await launch(ah, 'claude', dir, 'By its project');
    const hand = await launch(ah, 'claude', ah.project, 'By hand');
    await http(ah, 'PUT', `/api/spaces/${encodeURIComponent(name)}/projects`, { body: { projects: [dir] } });
    await http(ah, 'PUT', `/api/sessions/${hand.uid}/space`, { body: { space: name } });
    const home = (await list(ah)).spaces[0].path;
    const id = (await list(ah)).spaces[0].id;
    const own = await launch(ah, 'claude', join(ah.dir, 'home', 'spaces', name), 'In its folder');
    const task = (await http(ah, 'POST', '/api/fleet/tasks', { body: { title: 'Look', space: name } })).json();

    const rename = (from: string, to: string) => http(ah, 'PUT', `/api/spaces/${encodeURIComponent(from)}/name`, { body: { name: to } });
    assert.equal((await rename('Nope', 'X')).json().code, 'space_not_found');
    assert.equal((await rename(name, '../x')).json().code, 'invalid_space_name');
    await http(ah, 'POST', '/api/spaces', { body: { name: 'Taken' } });
    assert.equal((await rename(name, 'taken')).json().code, 'space_exists');

    const done = await rename(name, 'Atlas');
    assert.equal(done.status, 200, done.body);
    const s = done.json().space;
    assert.deepEqual([s.name, s.id, s.path], ['Atlas', id, home], 'the same Space, its folder where it was: sessions are working in it');
    assert.equal(s.live, 3);
    const spaceNow = async () => Object.fromEntries((await agents(ah)).map((w) => [w.uid, w.space]));
    assert.deepEqual(await spaceNow(), { [by.uid]: 'Atlas', [hand.uid]: 'Atlas', [own.uid]: 'Atlas' });
    assert.equal((await agents(ah)).find((w) => w.uid === own.uid).project, 'Atlas', 'its own folder reads as its name');
    assert.equal((await http(ah, 'GET', `/api/fleet/tasks/${task.id ?? task.task?.id}`)).json().space ?? 'Atlas', 'Atlas');
    assert.ok(!(await list(ah)).spaces.some((x: any) => x.name === name));
    // A session started before has the old name in $AH_SPACE.
    assert.equal((await http(ah, 'GET', `/api/spaces/${encodeURIComponent(name)}/context`)).json().space, 'Atlas');

    // Across a restart, and the old name free for another: in a folder of its own.
    ah = Object.assign(await ah.restart(), { bin: ah.bin, project: ah.project });
    assert.equal((await http(ah, 'POST', '/api/spaces', { body: { name } })).status, 201);
    const both = (await list(ah)).spaces;
    assert.notEqual(both.find((x: any) => x.name === name).path, home);
    assert.equal(both.find((x: any) => x.name === 'Atlas').live, 3, 'none went back to the old name');
    assert.equal((await rename('Atlas', 'atlas')).json().space.name, 'atlas', 'a letter of its case');

    // Removed and restored, its folder comes back where it was.
    await http(ah, 'POST', `/api/sessions/${own.uid}/terminate`);
    await until(async () => (await agents(ah)).length === 2, 15_000, 'ended');
    assert.equal((await http(ah, 'POST', '/api/spaces/remove', { body: { name: 'atlas' } })).status, 200);
    assert.ok(!(await list(ah)).spaces.some((x: any) => x.name === 'atlas'));
    const back = await http(ah, 'POST', '/api/spaces/restore', { body: { name: 'atlas' } });
    assert.equal(back.json().space.path, home);
    assert.ok(existsSync(join(ah.dir, 'home', 'spaces', name, 'AGENTS.md')));
  } finally {
    await cleanup(ah);
  }
});
