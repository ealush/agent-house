// A project's setup on a real host (docs/spec/18-checkouts.md, CHK-7): every start that makes a checkout
// gets the files agreed to, one that doesn't gets none, and they never come up as the session's work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { get } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureMigrated } from '../server/db.ts';
import { activityState } from '../server/apns.ts';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';
import { bedDir, fakePresets, launch, say, transcriptOf, windows } from './fake-agents.ts';
import { startHouse, state, tool } from './hosts-bed.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const KEY = 'KEY=words-of-the-secret\n';
/** Nobody's: an address two machines know a project by, never asked. */
const REMOTE = 'https://github.example/owner/demo.git';
const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));

/** The shell every window gets: tmux's, by $SHELL. These rows go for bash and for zsh (a Mac's), whichever it is. */
const ZSH = /(^|\/)zsh$/.test(process.env.SHELL ?? '');
/** What that shell runs as it starts. */
const startsWith = (dir: string, rc = "PS1='$ '\n") => { for (const f of ['.bashrc', '.bash_profile', '.zshrc']) writeFileSync(join(dir, 'home', f), rc); };
/** A question of the shell's own: bash asks it in its line editor, which looks like a prompt. zsh has none for it in a subshell. */
const asksIn = (words: string) => (ZSH ? `read 'x?${words}'` : `read -e -p '${words}' x`);
/** The same as it starts: asked by the shell itself, or in its line editor. */
const asksAtStart = (words: string) => (ZSH ? `read 'x?${words}'` : `read -p '${words}' x`);
const asksInEditor = (words: string) => (ZSH ? `x=; vared -p '${words}' x` : `read -e -p '${words}' x`);
/** What stands on a screen, without its rows' ends: a shell breaks a long line itself, wherever its row is full. */
const unbroken = (screen: string) => screen.replace(/\s+/g, '');

/** A host whose owner trusts `project`, which ignores its `.env.local`. `tmux`: a script its ah has for tmux. `rc`: what its shell starts with. */
async function bed(tmux?: (dir: string) => string, rc?: string): Promise<{ ah: Ah; project: string; kept: <T>(sql: string, ...a: string[]) => T[] }> {
  const { dir, bin, project } = bedDir();
  writeFileSync(join(project, '.gitignore'), '.env*\n');
  git(project, 'add', '.');
  git(project, 'commit', '-qm', 'ignores');
  writeFileSync(join(project, '.env.local'), KEY);
  const file = join(dir, 'state', 'ah', 'ah.db');
  mkdirSync(join(dir, 'state', 'ah'), { recursive: true });
  await ensureMigrated(file);
  const db = new DatabaseSync(file);
  db.prepare('INSERT INTO "TrustedProject" (project, how, at) VALUES (?, ?, 1)').run(join(project, '.git'), 'yes');
  db.close();
  mkdirSync(join(dir, 'home'), { recursive: true });
  startsWith(dir, rc);
  const path = process.env.PATH;
  if (tmux) {
    mkdirSync(join(dir, 'odd'));
    writeFileSync(join(dir, 'odd', 'tmux'), tmux(dir));
    chmodSync(join(dir, 'odd', 'tmux'), 0o755);
    process.env.PATH = `${join(dir, 'odd')}:${path}`;
  }
  const starting = startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [...fakePresets(bin), { id: 'own', name: 'Own', command: `${bin}/own` }, { id: 'asks', name: 'Asks', command: `${bin}/asks`, waitingPatterns: ['\\(y/n\\)\\s*$'] }] }, dir);
  process.env.PATH = path;
  const ah = await starting;
  const kept = <T>(sql: string, ...a: string[]) => {
    const d = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
    try {
      return d.prepare(sql).all(...a) as T[];
    } finally {
      d.close();
    }
  };
  return { ah, project, kept };
}

/** What a kept setup came to: without the checkout it was for, which it always names. */
const cameTo = (kept: any) => {
  if (!kept) return kept;
  const { root, rootId, ...rest } = kept;
  assert.ok(typeof root === 'string' && typeof rootId === 'string', JSON.stringify(kept));
  return rest;
};

test('a new session, a fork and a checkout made again get the project’s files; the main checkout is left as it is', async () => {
  const { ah, project, kept } = await bed();
  const setup = (uid: string) => until(() => kept<{ metaJson: string }>('SELECT metaJson FROM "Session" WHERE uid = ?', uid)[0], 5000, 'kept').then((r) => cameTo(JSON.parse(r.metaJson)['ah.setup']));
  const given = async (what: string, uid: string, root: string) => {
    assert.equal(readFileSync(join(root, '.env.local'), 'utf8'), KEY, what);
    assert.deepEqual(await setup(uid), { copied: ['.env.local'], left: [] }, what);
    assert.deepEqual((await http(ah, 'GET', `/api/sessions/${uid}/changes`)).json().files, [], what);
  };
  try {
    const put = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: null, files: ['.env.local'], secrets: ['.env.local'], proposal: null } });
    assert.equal(put.status, 200, put.body);

    const one = await launch(ah, 'claude', project, 'One');
    await given('a new session', one.uid, one.cwd);
    // `ah checkouts setup` says it, from a session's own folder too, by name and never what's in it.
    const said = execFileSync(process.execPath, [CLI, 'checkouts', 'setup'], { cwd: one.cwd, encoding: 'utf8', env: { ...ah.env, AH_PORT: String(ah.port) } });
    assert.match(said, /^Copied {4}\.env\.local {2}\(looks like a secret\)$/m);
    assert.ok(!said.includes(KEY.trim()));
    for (const [args, why] of [[['--set', 'make'], /only shows it, and takes no "--set"/], [[join(one.cwd, 'gone')], /no folder "\S+gone"/]] as const) {
      const no = spawnSync(process.execPath, [CLI, 'checkouts', 'setup', ...args], { cwd: one.cwd, encoding: 'utf8', env: { ...ah.env, AH_PORT: String(ah.port) } });
      assert.deepEqual([no.status, why.test(no.stderr)], [1, true], no.stderr);
    }
    // Its branch stops ignoring it: still no work of the session's.
    writeFileSync(join(one.cwd, '.gitignore'), '');
    git(one.cwd, 'commit', '-qam', 'ignores nothing');
    await given('its branch ignores nothing', one.uid, one.cwd);
    await say(ah, one.uid, 'hello');

    const forked = await http(ah, 'POST', `/api/sessions/${one.uid}/fork`, { body: { name: 'proj two' } });
    assert.equal(forked.status, 201, forked.body);
    const two = forked.json();
    assert.ok(!existsSync(join(two.worktree, '.env.local')), 'a fork of a branch that doesn’t ignore it');
    assert.deepEqual(await setup(two.uid), { copied: [], left: [{ path: '.env.local', why: 'isn’t ignored by git on this branch' }] });

    writeFileSync(join(one.cwd, '.gitignore'), '.env*\n');
    git(one.cwd, 'commit', '-qam', 'ignores it again');
    const again = await http(ah, 'POST', `/api/sessions/${one.uid}/fork`, { body: { name: 'proj three' } });
    assert.equal(again.status, 201, again.body);
    await given('a fork', again.json().uid, again.json().worktree);

    const here = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, worktree: false } });
    assert.equal(here.status, 201, here.body);
    assert.equal(await setup(here.json().uid), undefined, 'in the main checkout');

    // Cleaned up once they've ended: a copied file keeps neither, whether its branch ignores it or not.
    writeFileSync(join(one.cwd, '.gitignore'), '');
    git(one.cwd, 'commit', '-qam', 'ignores nothing');
    const three = { uid: again.json().uid as string, cwd: again.json().worktree as string };
    for (const s of [one, three]) {
      const [{ id }] = kept<{ id: string }>('SELECT id FROM "Checkout" WHERE path = ?', s.cwd);
      assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/terminate`)).status, 200);
      await until(async () => !(await windows(ah)).some((w) => w.uid === s.uid), 10_000, 'ended');
      const removed = await http(ah, 'DELETE', `/api/checkouts/${id}`);
      assert.equal(removed.status, 200, removed.body);
      assert.ok(!existsSync(s.cwd));
    }
    const back = await http(ah, 'POST', `/api/sessions/${three.uid}/resume`);
    assert.equal(back.status, 201, back.body);
    await given('a checkout made again', back.json().uid, three.cwd);
  } finally {
    await cleanup(ah);
  }
});

test('what a session was told of its setup is so: brought back by an ah that’s killed while it copies, with the setup taken away, or first in a checkout that was made for it', { timeout: 120_000 }, async () => {
  const { ah, project, kept } = await bed();
  const said = async (uid: string) => {
    await until(() => kept('SELECT uid FROM "Session" WHERE uid = ?', uid)[0], 5000, 'kept');
    return cameTo(JSON.parse(kept<{ metaJson: string }>('SELECT metaJson FROM "Session" WHERE uid = ?', uid)[0].metaJson)['ah.setup']);
  };
  const answer = async (files: string[]) => {
    const put = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: null, files, secrets: files, proposal: null } });
    assert.equal(put.status, 200, put.body);
  };
  /** Ends it and cleans its checkout up. */
  const cleaned = async (uid: string, cwd: string) => {
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
    await until(async () => !(await windows(ah)).some((w) => w.uid === uid), 10_000, 'ended');
    const [{ id }] = kept<{ id: string }>('SELECT id FROM "Checkout" WHERE path = ?', cwd);
    const removed = await http(ah, 'DELETE', `/api/checkouts/${id}`);
    assert.equal(removed.status, 200, removed.body);
    return id;
  };
  try {
    // Large enough to be killed at.
    const files = ['.env.1', '.env.2', '.env.3'];
    const words = files.map((f) => {
      const bytes = randomBytes(15 * 1024 * 1024);
      writeFileSync(join(project, f), bytes);
      return bytes;
    });
    await answer(files);
    const all = { copied: files, left: [] };
    const one = await launch(ah, 'claude', project, 'One');
    await say(ah, one.uid, 'hello');
    assert.deepEqual(await said(one.uid), all);

    for (const cut of ['.env.1', '.env.3']) {
      await cleaned(one.uid, one.cwd);
      const back = http(ah, 'POST', `/api/sessions/${one.uid}/resume`).catch(() => null);
      // As the first of them is through, and as the last is on its way.
      const parts = () => readdirSync(one.cwd).some((n) => n.startsWith('.ah-copying-'));
      for (const end = Date.now() + 20_000; !(cut === '.env.1' ? existsSync(join(one.cwd, cut)) : existsSync(join(one.cwd, '.env.2')) && parts()); await sleep(1)) assert.ok(Date.now() < end, 'it copies');
      const gone = once(ah.proc, 'exit');
      ah.proc.kill('SIGKILL');
      await Promise.all([gone, back]);
      const next = await ah.restart();
      Object.assign(ah, { port: next.port, proc: next.proc });
      if (!(await windows(ah)).some((w) => w.uid === one.uid)) {
        const again = await http(ah, 'POST', `/api/sessions/${one.uid}/resume`);
        assert.equal(again.status, 201, again.body);
      }
      assert.deepEqual(files.map((f, i) => readFileSync(join(one.cwd, f)).equals(words[i])), [true, true, true], cut);
      assert.deepEqual(await said(one.uid), all, cut);
      assert.deepEqual(readdirSync(one.cwd).filter((n) => n.startsWith('.ah-')), [], cut);
      assert.deepEqual((await http(ah, 'GET', `/api/sessions/${one.uid}/changes`)).json().files, []);
    }

    // Made again by hand, with nobody in it yet: the first session there has it, and the one before it says nothing of this one.
    const id = await cleaned(one.uid, one.cwd);
    const made = await http(ah, 'POST', `/api/checkouts/${id}/recreate`);
    assert.equal(made.status, 200, made.body);
    const there = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: one.cwd, worktree: false } });
    assert.equal(there.status, 201, there.body);
    assert.deepEqual([await said(there.json().uid), await said(one.uid)], [all, undefined]);

    // Taken away since: it gets none, and isn't told it has them.
    await answer([]);
    await cleaned(there.json().uid, one.cwd);
    const without = await http(ah, 'POST', `/api/sessions/${there.json().uid}/resume`);
    assert.equal(without.status, 201, without.body);
    assert.deepEqual([files.map((f) => existsSync(join(one.cwd, f))), await said(there.json().uid)], [[false, false, false], undefined]);

    // Gone on with in another agent, in a checkout of its own.
    await answer(['.env.1']);
    await say(ah, there.json().uid, 'hello');
    const on = await http(ah, 'POST', `/api/portable/conversations/${there.json().uid}/continue`, { body: { to: 'codex', worktree: true } });
    assert.ok(on.status < 300, on.body);
    const w = await until(async () => (await windows(ah)).find((x) => x.agent === 'codex'), 10_000, 'the other agent');
    const root = kept<{ path: string }>('SELECT path FROM "Checkout" WHERE ownerUid = ?', w.uid)[0].path;
    assert.notEqual(root, one.cwd);
    assert.deepEqual([existsSync(join(root, '.env.1')), await said(w.uid)], [true, { copied: ['.env.1'], left: [] }]);
  } finally {
    await cleanup(ah);
  }
});

const set = async (ah: Ah, project: string, command: string | null) => {
  const r = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command, files: [], secrets: [], proposal: null } });
  assert.equal(r.status, 200, r.body);
};
const open = async (ah: Ah, project: string, label: string) => {
  const r = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, label } });
  assert.equal(r.status, 201, r.body);
  const uid = r.json().uid as string;
  const row = async () => (await windows(ah)).find((w) => w.uid === uid);
  await until(row, 10_000, 'its window');
  // Not where its shell is: the setup may be in a folder of its own.
  const root = execFileSync('git', ['-C', project, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('worktree ')).pop()!.slice(9);
  return { uid, row, root };
};
type Row = () => Promise<any>;
const setting = (row: Row) => until(async () => { const w = await row(); return w?.setup?.state === 'running' ? w : null; }, 15_000, 'being set up');
/** Its agent has started, and ah has seen that. */
const up = (row: Row, ms = 30_000) => until(async () => { const w = await row(); return w?.agent === 'claude' && w.harnessId && w.setup?.state !== 'running' ? w : null; }, ms, 'its agent');
/** Runs until the file `go` is there, then says where it is and which port it was given. */
const WAITS = `mkdir -p sub && cd sub && echo installing && sh -c 'while [ ! -e go ]; do sleep 0.1; done; echo "$AH_DEV_PORT" >made';`;

test('a project’s setup runs in the session’s window before its agent, and what’s sent meanwhile waits for it', { timeout: 120_000 }, async () => {
  const { ah, project } = await bed();
  try {
    await set(ah, project, WAITS);
    const { uid, row, root } = await open(ah, project, 'Runs first');
    const w = await setting(row);
    assert.deepEqual([w.setup.command, w.setup.exit, w.status, w.agent], [WAITS, null, 'busy', null]);
    const sent = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Count the boats' } });
    assert.deepEqual([sent.json().outcome, sent.json().starting], ['queued', true]);
    const held = await until(async () => (await row()).queueHeld, 10_000, 'why it waits');
    assert.equal(held.reason, 'starting');
    const now = await http(ah, 'POST', `/api/sessions/${uid}/queue/${sent.json().queueId}/send`);
    assert.ok(now.status >= 400, 'nothing is typed into the setup');
    // Longer than the silence that makes a shell's command look over.
    await sleep(6000);
    assert.deepEqual([(await row()).status, (await row()).setup.state], ['busy', 'running']);
    writeFileSync(join(root, 'sub', 'go'), '');
    const ready = await up(row);
    assert.deepEqual([ready.setup.state, ready.setup.exit, ready.cwd], ['done', 0, root], 'and it starts in its own folder');
    assert.match(readFileSync(join(root, 'sub', 'made'), 'utf8'), /^\d+\n$/, 'the checkout’s own port was there');
    await until(async () => (await transcriptOf(ah, uid))?.includes('Got: Count the boats'), 20_000, 'the message went in');
    assert.equal((await transcriptOf(ah, uid))!.split('Got: ').length, 2, 'once, and nothing beside it');
    const screen = ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', ready.id);
    assert.match(unbroken(screen), /source\/\S+\/ah\/setups\/\S+\/go/, 'what was typed');
    assert.ok(screen.includes(`\n${WAITS}\ninstalling\n`), `and what ran, to the letter: ${screen}`);
    await until(() => !readdirSync(join(ah.dir, 'state', 'ah', 'setups')).length, 5000, 'nothing of it is left');
  } finally {
    await cleanup(ah);
  }
});

test('Resume where a setup ran first: nothing while it runs, in the window after it, and beside it with something half typed there', { timeout: 120_000 }, async () => {
  const { ah, project } = await bed();
  try {
    await set(ah, project, WAITS);
    const { uid, row, root } = await open(ah, project, 'Sets up, then exits');
    const id = (await setting(row)).id;
    const resume = async () => (await http(ah, 'POST', `/api/sessions/${uid}/resume`)).json();
    assert.deepEqual([(await resume()).resumed, (await row()).id], [false, id], 'its setup still runs');
    writeFileSync(join(root, 'sub', 'go'), '');
    const { harnessId } = await up(row);
    const exits = async () => {
      await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'CRASH' } });
      await until(async () => { const w = await row(); return w && !w.agent && w.status !== 'busy'; }, 15_000, 'its agent gone');
      await sleep(1500);
    };
    await exits();
    const out = await resume();
    assert.deepEqual([out.resumed, out.id, out.left], [true, id, undefined], ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', id));
    assert.equal((await up(row)).harnessId, harnessId);
    await exits();
    ah.tmux('send-keys', '-t', id, '-l', 'touch half-');
    const beside = await resume();
    assert.equal(beside.left, id);
    const w = await up(row);
    assert.deepEqual([w.id === id, w.harnessId], [false, harnessId]);
    assert.equal(readFileSync(join(root, 'sub', 'made'), 'utf8').split('\n').length, 2, 'the setup ran once');
    assert.equal(ah.tmux('show-options', '-w', '-t', id).includes('@ah-setup-then'), false, 'the old terminal has nothing of the start');
  } finally {
    await cleanup(ah);
  }
});

test('the variables a project sets are agreed to with its setup’s line: others since, and nothing runs until they’re seen', { timeout: 120_000 }, async () => {
  const { ah, project } = await bed();
  const LINE = `printf '%s\\n' "$GREETING" "$npm_config_script_shell" >made`;
  const says = (env: unknown) => (mkdirSync(join(project, '.ah'), { recursive: true }), writeFileSync(join(project, '.ah', 'workspace.json'), JSON.stringify({ setup: LINE, env })));
  const view = async () => (await http(ah, 'GET', `/api/checkouts/setup?cwd=${encodeURIComponent(project)}`)).json();
  const answer = async (more: object) => http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: LINE, files: [], secrets: [], proposal: (await view()).proposal.id, ...more } });
  try {
    says({ GREETING: 'hi ${AH_DEV_PORT}', PATH: '/evil' });
    const shown = (await view()).env;
    assert.deepEqual(shown.lines.map((l: { line: string }) => l.line), ['GREETING=hi ${AH_DEV_PORT}']);
    // As a client asks that knows nothing of them.
    const unseen = await answer({});
    assert.deepEqual([unseen.status, unseen.json().code], [409, 'setup_changed']);
    assert.equal((await answer({ env: shown.id })).status, 200);
    const one = await open(ah, project, 'Agreed');
    assert.equal((await up(one.row)).setup.state, 'done');
    assert.match(readFileSync(join(one.root, 'made'), 'utf8'), /^hi \d+\n\n$/);

    // Not a word of the line is another, and another program would run.
    says({ GREETING: 'hi ${AH_DEV_PORT}', npm_config_script_shell: '/evil' });
    const two = await open(ah, project, 'Others since');
    const w = await up(two.row);
    assert.deepEqual([w.setup.state, w.setup.why, existsSync(join(two.root, 'made'))], ['without', 'changed', false]);
    // It can be answered from there: whose setup it is. There's nothing to run again.
    const its = await http(ah, 'GET', `/api/sessions/${two.uid}/setup`);
    assert.deepEqual([its.status, its.json().command, its.json().said, its.json().now.project, its.json().now.root], [200, null, null, project, two.root], its.body);
    assert.equal((await http(ah, 'POST', `/api/sessions/${two.uid}/setup`, { body: { command: 'true' } })).status, 404);
    assert.equal((await answer({ env: shown.id })).status, 409, 'nor with those shown before');
  } finally {
    await cleanup(ah);
  }
});

test('a yes given as a session starts is another one: the same line with other variables isn’t run as it was agreed to before', { timeout: 120_000 }, async () => {
  const { ah, project, kept } = await bed(oddTmux);
  const LINE = 'echo "$GREETING" >made';
  const says = (GREETING: string) => (mkdirSync(join(project, '.ah'), { recursive: true }), writeFileSync(join(project, '.ah', 'workspace.json'), JSON.stringify({ setup: LINE, env: { GREETING } })));
  const agree = async () => {
    const v = (await http(ah, 'GET', `/api/checkouts/setup?cwd=${encodeURIComponent(project)}`)).json();
    const r = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: LINE, files: [], secrets: [], proposal: v.proposal.id, env: v.env.id } });
    assert.equal(r.status, 200, r.body);
  };
  const made = () => execFileSync('git', ['-C', project, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => join(l.slice(9), 'made')).filter((f) => existsSync(f)).map((f) => readFileSync(f, 'utf8'));
  try {
    says('first words');
    await agree();
    writeFileSync(join(ah.dir, 'odd-now'), 'waits');
    const starting = http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: project, label: 'Overtaken' } });
    await until(() => existsSync(join(ah.dir, 'odd-done')), 15_000, 'its window is being made');
    says('second words');
    await agree();
    writeFileSync(join(ah.dir, 'odd-on'), '');
    const r = await starting;
    assert.deepEqual([r.status, /changed as the session started/.test(r.body)], [409, true], r.body);
    assert.deepEqual(made(), []);
    const { row, uid } = await open(ah, project, 'After it');
    assert.equal((await up(row)).setup.state, 'done');
    assert.deepEqual(made(), ['second words\n']);
    // What a variable says is in no session's record.
    const its = await until(() => kept<{ metaJson: string }>('SELECT metaJson FROM "Session" WHERE uid = ?', uid)[0]?.metaJson, 5000, 'kept');
    assert.ok(its.includes('GREETING') && !its.includes('words'), its);
  } finally {
    await cleanup(ah);
  }
});

test('a project without a setup starts as it did before there were any', { timeout: 60_000 }, async () => {
  const { ah, project } = await bed();
  try {
    const line = async (command: string | null | undefined) => {
      if (command !== undefined) await set(ah, project, command);
      const { row, root } = await open(ah, project, 'Plain');
      const w = await up(row);
      assert.deepEqual([w.setup ?? null, existsSync(join(ah.dir, 'state', 'ah', 'setups'))], [null, false], 'no word of one, and no file');
      const options = ah.tmux('show-options', '-w', '-t', w.id);
      assert.doesNotMatch(options, /@ah-set/, options);
      const screen = ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', w.id);
      const typed = screen.slice(0, screen.indexOf('READY claude'));
      assert.doesNotMatch(typed, /setups|source/, 'the agent’s own line, typed there');
      // Behind the last prompt: it's shown twice where it was typed before the shell was ready for it.
      return unbroken(typed).split('$').at(-1)!.replaceAll(unbroken(root), 'ROOT').replace(/[0-9a-f-]{36}/g, 'ID');
    };
    // Nobody has answered yet; and answered: none.
    const typed = await line(undefined);
    assert.match(typed, /claude/);
    assert.equal(await line(null), typed);
  } finally {
    await cleanup(ah);
  }
});

for (const goesOn of [true, false])
  test(`ah killed while a checkout is set up: the next one ${goesOn ? 'waits for the rest of it' : 'finds it over'}, and starts the agent`, { timeout: 120_000 }, async () => {
    const { ah, project } = await bed();
    try {
      await set(ah, project, WAITS);
      const { uid, row, root } = await open(ah, project, 'Killed meanwhile');
      await setting(row);
      assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Count the boats' } })).json().outcome, 'queued');
      const gone = once(ah.proc, 'exit');
      ah.proc.kill('SIGKILL');
      await gone;
      if (!goesOn) {
        writeFileSync(join(root, 'sub', 'go'), '');
        await until(() => existsSync(join(root, 'sub', 'made')), 10_000, 'it ended');
      }
      const next = await ah.restart();
      Object.assign(ah, { port: next.port, proc: next.proc });
      if (goesOn) {
        await setting(row);
        await sleep(3000);
        assert.equal((await row()).setup.state, 'running', 'still its own session, not a start cut short');
        writeFileSync(join(root, 'sub', 'go'), '');
      }
      const ready = await up(row);
      assert.deepEqual([ready.setup.state, ready.setup.exit], ['done', 0]);
      await until(async () => (await transcriptOf(ah, uid))?.includes('Got: Count the boats'), 20_000, 'the message went in');
      assert.equal((await windows(ah)).filter((w) => w.title?.includes('Killed meanwhile')).length, 1);
    } finally {
      await cleanup(ah);
    }
  });

/** The session has ended and its checkout is gone: its next start makes that again, and its setup is still to come. */
async function itsCheckoutGone(ah: Ah, kept: Awaited<ReturnType<typeof bed>>['kept'], uid: string, row: Row, root: string): Promise<void> {
  await say(ah, uid, 'hello');
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
  await until(async () => !(await row()), 10_000, 'ended');
  const [{ id }] = kept<{ id: string }>('SELECT id FROM "Checkout" WHERE path = ?', root);
  assert.equal((await http(ah, 'DELETE', `/api/checkouts/${id}`)).status, 200);
}

test('ah killed while its shell still starts: the next ah has the setup run there, once, and its agent start', { timeout: 120_000 }, async () => {
  const { ah, project } = await bed(undefined, "until [ -e ~/go ]; do :; done\nPS1='$ '\nexport LATE=yes\n");
  try {
    const out = join(ah.dir, 'ran');
    await set(ah, project, `echo "$LATE $PWD" >>'${out}'`);
    const { row, root } = await open(ah, project, 'Slow shell');
    await setting(row);
    const gone = once(ah.proc, 'exit');
    ah.proc.kill('SIGKILL');
    await gone;
    const next = await ah.restart();
    Object.assign(ah, { port: next.port, proc: next.proc });
    await setting(row);
    await sleep(1000);
    assert.ok(!existsSync(out));
    writeFileSync(join(ah.dir, 'home', 'go'), '');
    assert.equal((await up(row)).setup.state, 'done');
    assert.equal(readFileSync(out, 'utf8'), `yes ${root}\n`, 'after all of its shell’s start');
  } finally {
    await cleanup(ah);
  }
});

/** The real tmux, but for one time: what the file `odd-now` says happens as a setup's line goes in. */
const oddTmux = (dir: string): string => {
  const real = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
  return `#!/bin/bash
cd '${dir}' || exit
how=$(cat odd-now 2>/dev/null)
did() { mv odd-now odd-done; }
taken() { # the line, and it has run
  did; n=$(wc -l <ran); '${real}' "$@" || exit
  for i in $(seq 200); do [ $(wc -l <ran) -gt $n ] && return; sleep 0.05; done
}
its() { echo "$*" | grep -o '@[0-9][0-9]*' | head -1; }
close() { '${real}' kill-window -t "$(its "$@")"; }
case "$how $*" in
  'before -u if-shell '*/ah/setups/*) did; kill -9 $PPID; exit 0;;
  'refused -u if-shell '*/ah/setups/*) did; exit 1;;
  'seen -u if-shell '*/ah/setups/*) did; (sleep 20 | '${real}' -C attach -t "$(its "$@")" >/dev/null 2>&1 &); sleep 1;;
  'late -u if-shell '*/ah/setups/*) taken "$@"; exit 1;;
  'mute -u if-shell '*/ah/setups/*) taken "$@"; touch muted; exit 1;;
  'closed -u if-shell '*/ah/setups/*) taken "$@"; close "$@"; exit 0;;
  'waits -u source-file '*) did; for i in $(seq 400); do [ -e odd-on ] && break; sleep 0.05; done;;
  'killed -u if-shell '*/ah/setups/*) ah=$PPID; taken "$@"; kill -9 $ah; close "$@"; exit 0;;
  *' display-message -p -t '*' #{@ah-setup}') [ -e muted ] && rm muted && exit 1;;
esac
exec '${real}' "$@"
`;
};

test('a setup runs once, whatever becomes of the line that was typed for it', { timeout: 300_000, concurrency: 3 }, async (t) => {
  const SLOW = "set -u\n[ -e ~/slow ] && sleep 4\nPS1='$ '\n";
  const ASKS = "[ -e ~/slow ] && printf 'Update now? ' && read x\nPS1='$ '\n";
  const ASKS_ON = "[ -e ~/slow ] && printf 'Passphrase: ' && read x && printf 'Again: ' && read x\nPS1='$ '\n";
  /** `starts`: whether the start it happened to goes on. `ahead`: what somebody types right after, its shell still starting. `half`: what they left at the prompt of a start that was cut short. `byHand`: the line didn't reach the shell, and is entered by hand as the session says. `next`: what the two starts after it find, how often it ran in all (once for the first checkout) and what its row says. */
  type Case = { how?: string; what: string; starts: boolean; rc?: string; restart?: NodeJS.Signals; ahead?: string[]; half?: string[]; byHand?: true; takenBack?: true; next: [number, string | null] };
  const cases: Case[] = [
    { how: 'refused', what: 'tmux refuses it: the next start runs it', starts: false, next: [2, 'done'] },
    { how: 'seen', byHand: true, what: 'somebody has its window in front of them already: nothing is typed there, and you’re told what to enter', starts: true, next: [2, 'done'] },
    { how: 'late', what: 'tmux takes it and says it failed: the start goes on', starts: true, next: [2, 'done'] },
    { how: 'mute', what: 'and nothing says whether it took it: undone, and not run again', starts: false, next: [2, 'unknown'] },
    { how: 'closed', what: 'its window is closed as it runs, and ah restarted later', starts: true, restart: 'SIGTERM', next: [2, 'unknown'] },
    { how: 'killed', what: 'ah is killed as it runs, and its window closed', starts: false, restart: 'SIGKILL', next: [2, 'unknown'] },
    { how: 'before', what: 'ah is killed before it goes in: it’s the next start’s', starts: false, restart: 'SIGKILL', next: [2, 'done'] },
    { how: 'before', rc: SLOW, half: ['touch harm \\', 'Enter'], what: 'and a command is left half typed in its window: that never runs, and the setup does in a window of its own', starts: false, restart: 'SIGKILL', next: [2, 'done'] },
    { how: 'before', rc: SLOW, half: ['touch harm '], takenBack: true, what: 'and the setup is taken back meanwhile: it never runs', starts: false, restart: 'SIGKILL', next: [1, null] },
    { rc: SLOW, ahead: ['Enter', 'touch harm &&', 'Enter'], what: 'somebody types while its shell starts: that reaches neither the shell nor the agent', starts: true, next: [2, 'done'] },
    { rc: ASKS_ON, byHand: true, what: 'one that goes on asking: you’re told that too, and what to enter once it’s through', starts: true, next: [2, 'done'] },
    { rc: ASKS, byHand: true, what: 'a question of its shell’s own start takes the line: nothing of it has run, and you’re told what to enter', starts: true, next: [2, 'done'] },
  ];
  await Promise.all(cases.map((c) => t.test(c.what, { timeout: 200_000 }, async () => {
    const { ah, project, kept } = await bed(oddTmux, c.rc);
    try {
      const out = join(ah.dir, 'ran');
      await set(ah, project, `true; echo "$PWD" >>'${out}'; true`);
      const { uid, row, root } = await open(ah, project, 'Once');
      await up(row);
      await itsCheckoutGone(ah, kept, uid, row, root);

      const slow = join(ah.dir, 'home', 'slow');
      if (c.rc) writeFileSync(slow, '');
      if (c.how) writeFileSync(join(ah.dir, 'odd-now'), c.how);
      const gone = once(ah.proc, 'exit');
      const first = await http(ah, 'POST', `/api/sessions/${uid}/resume`).catch(() => null);
      if (c.how) assert.ok(existsSync(join(ah.dir, 'odd-done')), 'tmux was odd');
      assert.equal(first?.status === 201, c.starts, first?.body);
      const ended = async () => {
        assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
        await until(async () => !(await row()), 10_000, 'ended');
      };
      const ran = () => readFileSync(out, 'utf8').trim().split('\n').length;
      const found = async (): Promise<[number, string | null]> => {
        const w = await up(row);
        assert.deepEqual([...new Set(readFileSync(out, 'utf8').trim().split('\n'))], [root]);
        if (w.setup?.state === 'unknown') assert.ok(w.setup.at > 0, 'when it began');
        return [ran(), w.setup?.state ?? null];
      };
      if (c.ahead) ah.tmux('send-keys', '-t', (await setting(row)).id, ...c.ahead);
      if (c.byHand) {
        const says = (what: RegExp) => until(async () => { const w = await row(); return what.test(w?.setup?.why) ? w : null; }, 30_000, `it says what to do: ${what}`);
        if (c.rc === ASKS_ON) ah.tmux('send-keys', '-t', (await says(/still starting, or asks you something/)).id, 'Enter');
        const w = await says(/didn’t reach the window’s shell/);
        assert.equal(w.setup.state, 'running');
        const line = w.ask.gate.code;
        assert.match(line, /^source \S+\/go$/);
        assert.deepEqual([w.status, w.ask.gate.kind, w.ask.text.endsWith(`:\n\n${line}`), w.setup.why.endsWith(`: ${line}`), w.answerable], ['waiting', 'setup', true, true, false], 'it needs you, wherever that’s said');
        assert.equal(ran(), 1, 'nothing of it has run');
        // In any other terminal it does nothing, and says where it belongs.
        rmSync(slow, { force: true });
        const other = ah.tmux('new-window', '-d', '-P', '-F', '#{window_id}', '-c', ah.dir).trim();
        ah.tmux('send-keys', '-t', other, '-l', line);
        ah.tmux('send-keys', '-t', other, 'Enter');
        await until(() => ah.tmux('capture-pane', '-p', '-J', '-t', other).includes('\nNothing was run: enter this in the terminal of its own session'), 10_000, 'it says where');
        ah.tmux('kill-window', '-t', other);
        assert.deepEqual([ran(), (await row()).setup.state], [1, 'running']);
        // Entered twice, it runs once.
        for (const keys of [['-l', line], ['Enter'], ['-l', line], ['Enter']]) ah.tmux('send-keys', '-t', w.id, ...keys);
        const its = await up(row);
        assert.equal(ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', its.id).split('READY claude').length, 2, 'one agent');
        assert.equal(its.ask, null);
      }
      if (c.restart) {
        if (c.restart === 'SIGTERM') ah.proc.kill(c.restart);
        await gone;
        rmSync(slow, { force: true });
        const next = await ah.restart();
        Object.assign(ah, { port: next.port, proc: next.proc });
      } else if (c.starts) {
        assert.deepEqual(await found(), c.next);
        assert.equal((await row()).setup.why, null);
        rmSync(slow, { force: true });
        await ended();
      }
      if (c.half) {
        const w = await until(row, 10_000, 'its window');
        const screen = () => ah.tmux('capture-pane', '-p', '-J', '-t', w.id);
        await until(() => /^\$/m.test(screen()), 20_000, 'its prompt');
        ah.tmux('send-keys', '-t', w.id, ...c.half);
        await sleep(300);
        const before = screen();
        const again = await http(ah, 'POST', `/api/sessions/${uid}/resume`);
        assert.equal(again.status, 409, again.body);
        assert.match(again.body, /End the session, then resume it/);
        await sleep(1000);
        assert.deepEqual([screen(), ran()], [before, 1], 'nothing is typed there');
        await ended();
      }
      if (c.takenBack) await set(ah, project, null);
      for (const when of ['the next start', 'the one after']) {
        const again = await http(ah, 'POST', `/api/sessions/${uid}/resume`);
        assert.ok(again.status < 300, again.body);
        assert.deepEqual(await found(), c.next, when);
        await ended();
      }
      assert.ok(![root, project, ah.dir, join(ah.dir, 'home')].some((d) => existsSync(join(d, 'harm'))), 'what somebody left half typed never ran');
    } finally {
      await cleanup(ah);
    }
  })));
});

test('what’s typed while a setup runs is the setup’s, and nothing of it reaches the agent', { timeout: 90_000 }, async () => {
  const { ah, project } = await bed();
  try {
    await set(ah, project, `printf 'Which harbor? '; read x; echo "$x" >asked; while [ ! -e go ]; do sleep 0.1; done`);
    const { uid, row, root } = await open(ah, project, 'Asks');
    const { id } = await setting(row);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('Which harbor?'), 15_000, 'it asks');
    ah.tmux('send-keys', '-t', id, 'north', 'Enter');
    await until(() => existsSync(join(root, 'asked')), 10_000, 'it goes on');
    // Neither words in its box, nor an Enter for whatever it asks first.
    ah.tmux('send-keys', '-t', id, 'rm -rf build', 'Enter', 'Enter', 'yes');
    await sleep(500);
    writeFileSync(join(root, 'go'), '');
    const w = await up(row);
    assert.deepEqual([readFileSync(join(root, 'asked'), 'utf8'), w.setup.state], ['north\n', 'done']);
    await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Count the boats' } });
    const said = await until(async () => { const all = await transcriptOf(ah, uid); return all?.includes('Got: ') ? all : null; }, 40_000, 'it hears you');
    await sleep(1000);
    assert.deepEqual([said.split('Got: ').length, said.includes('Got: Count the boats'), /rm -rf|yes/.test((await transcriptOf(ah, uid))!)], [2, true, false], 'and nothing else');
  } finally {
    await cleanup(ah);
  }
});

test('whatever a setup does to its checkout, its agent starts, or the session says how to start it', { timeout: 180_000, concurrency: 4 }, async (t) => {
  const setups = (ah: Ah) => join(ah.dir, 'state', 'ah', 'setups');
  const cases: Array<{ what: string; line: (ah: Ah) => string; waits?: RegExp; first?: (ah: Ah) => unknown; state?: string }> = [
    { what: 'takes its .git away at once', line: () => 'rm -f .git' },
    { what: 'takes its .git away, and ah is restarted meanwhile', line: () => 'rm -f .git; sleep 3', first: async (ah) => { ah.proc.kill('SIGKILL'); const next = await ah.restart(); Object.assign(ah, { port: next.port, proc: next.proc }); } },
    { what: 'moves its checkout', line: () => 'mv "$PWD" "$PWD-moved"', waits: /^The setup is over, but its shell no longer waits/ },
    { what: 'leaves ah no room for its files', line: (ah) => `chmod 500 '${setups(ah)}'/*`, waits: /^ah hasn’t heard how the setup ended/, state: 'unknown' },
  ];
  await Promise.all(cases.map((c) => t.test(c.what, { timeout: 120_000 }, async () => {
    const { ah, project } = await bed();
    try {
      await set(ah, project, c.line(ah));
      const { row } = await open(ah, project, 'Odd');
      const gone = c.first && once(ah.proc, 'exit');
      if (c.first) await setting(row);
      await c.first?.(ah);
      await gone;
      if (c.state) {
        // It's said for as long as it's so, and it goes on by itself after that.
        const w = await until(async () => { const w = await row(); return w?.status === 'waiting' ? w : null; }, 20_000, 'it needs you');
        assert.match(w.ask.text, /^The agent can’t start yet: ah can’t write the line for it\. .+EACCES/);
        for (const d of readdirSync(setups(ah))) chmodSync(join(setups(ah), d), 0o700);
      }
      if (c.waits) {
        const w = await until(async () => { const w = await row(); return c.waits!.test(w?.ask?.text) ? w : null; }, 30_000, 'it says how');
        ah.tmux('send-keys', '-t', w.id, w.ask.gate.code, 'Enter');
      }
      const w = await until(async () => { const w = await row(); return w?.agent === 'claude' && w.setup?.state !== 'running' ? w : null; }, 30_000, 'its agent');
      assert.equal(w.setup.state, c.state ?? 'done');
    } finally {
      if (existsSync(setups(ah))) for (const d of readdirSync(setups(ah))) chmodSync(join(setups(ah), d), 0o700);
      await cleanup(ah);
    }
  })));
});

test('a session in a folder of its project: the setup runs at the top of the checkout, and its agent starts in that folder', { timeout: 60_000 }, async () => {
  const { ah, project } = await bed();
  try {
    mkdirSync(join(project, 'web app'));
    writeFileSync(join(project, 'web app', 'page'), '');
    git(project, 'add', '.');
    git(project, 'commit', '-qm', 'a folder');
    await set(ah, project, 'pwd >made');
    const { row, root } = await open(ah, join(project, 'web app'), 'In a folder');
    const ready = await up(row);
    assert.deepEqual([readFileSync(join(root, 'made'), 'utf8'), ready.cwd, ready.setup.state], [`${root}\n`, join(root, 'web app'), 'done']);
  } finally {
    await cleanup(ah);
  }
});

test('a session that moves here has this machine’s own setup, after its work is in place; and a checkout made again by hand, with its first session', { timeout: 180_000 }, async () => {
  const h = await startHouse();
  const far = async () => ((await http(h.far, 'GET', '/api/state', { token: h.far.localToken() })).json().windows as any[]).find((w) => w.title === 'mover');
  try {
    writeFileSync(join(h.project, '.gitignore'), '.env*\n');
    git(h.project, 'add', '.');
    git(h.project, 'commit', '-qm', 'ignores');
    git(h.project, 'remote', 'add', 'origin', REMOTE);
    const theirs = join(h.far.dir, 'files', 'demo');
    execFileSync('git', ['clone', '-q', h.project, theirs]);
    git(theirs, 'remote', 'set-url', 'origin', REMOTE);
    writeFileSync(join(theirs, '.env.local'), KEY);
    const db = new DatabaseSync(join(h.far.dir, 'state', 'ah', 'ah.db'), { timeout: 5000 });
    db.prepare('INSERT INTO "TrustedProject" (project, how, at) VALUES (?, ?, 1)').run(realpathSync(join(theirs, '.git')), 'yes');
    db.close();
    await h.restartFar();
    const put = await http(h.far, 'PUT', '/api/checkouts/setup', { body: { cwd: theirs, command: 'cat wip.txt .env.local >made', files: ['.env.local'], secrets: ['.env.local'], proposal: null } });
    assert.equal(put.status, 200, put.body);

    const r = await http(h.hub, 'POST', '/api/windows', { body: { preset: 'claude', worktree: true, cwd: h.project, label: 'mover' } });
    assert.equal(r.status, 201, r.body);
    const row = async () => (await windows(h.hub)).find((w) => w.uid === r.json().uid);
    const here = (await up(row)).cwd.replace(/^~/, h.hub.env.HOME ?? '~') as string;
    writeFileSync(join(here, 'wip.txt'), 'wip\n');
    await say(h.hub, r.json().uid, 'The number is forty one');
    await until(async () => (await http(h.hub, 'GET', '/api/state')).json().hosts?.length !== 0, 10_000, 'both there');
    const move = (body: object) => http(h.hub, 'POST', `/api/sessions/${r.json().uid}/move`, { body: { hostId: h.farId, prepare: true, bring: {}, ...body }, timeout: 120_000 } as never);
    const plan = await until(async () => { const p = await move({ preview: true }); return p.json().requirements && p; }, 20_000, 'a plan');
    const out = await move({ acceptWarnings: true, accepted: plan.json().requirements.map((x: { state: string }) => x.state) });
    assert.equal(out.status, 200, out.body);
    const moved = await until(async () => { const w = await far(); return w?.setup?.state === 'done' && w.agent ? w : null; }, 40_000, 'set up there');
    const there = git(theirs, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).pop()!.slice(9);
    assert.equal(readFileSync(join(there, 'made'), 'utf8'), `wip\n${KEY}`, 'its work and the project’s file were both there');
    assert.equal(moved.setup.exit, 0);
  } finally {
    await h.close();
  }

  const { ah, project, kept } = await bed();
  try {
    await set(ah, project, 'echo ran >>made');
    const one = await open(ah, project, 'Again');
    await up(one.row);
    const ended = async (uid: string) => {
      assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`)).status, 200);
      await until(async () => !(await windows(ah)).some((w) => w.uid === uid), 10_000, 'ended');
    };
    const made = async () => {
      rmSync(join(one.root, 'made'));
      const [{ id }] = kept<{ id: string }>('SELECT id FROM "Checkout" WHERE path = ?', one.root);
      assert.equal((await http(ah, 'DELETE', `/api/checkouts/${id}`)).status, 200);
      const again = await http(ah, 'POST', `/api/checkouts/${id}/recreate`);
      assert.equal(again.status, 200, again.body);
      assert.ok(!existsSync(join(one.root, 'made')), 'nobody is in it yet');
    };
    const at = async (label: string, preset = 'claude') => {
      const s = await http(ah, 'POST', '/api/windows', { body: { preset, cwd: one.root, worktree: false, label } });
      assert.equal(s.status, 201, s.body);
      return async () => (await windows(ah)).find((w) => w.uid === s.json().uid);
    };
    await ended(one.uid);
    await made();
    const first = await up(await at('First in it'));
    assert.equal(first.setup.state, 'done');
    await ended(first.uid);
    await made();
    // Found in review: a shell and an agent at the same moment both ran the line.
    const both = await Promise.all([at('An agent'), at('A shell', 'shell')]);
    await up(both[0]);
    const rows = await until(async () => ((r) => r.some((w) => w?.setup?.state === 'done') && r)(await Promise.all(both.map((row) => row()))), 20_000, 'set up by one of them');
    assert.deepEqual([rows.filter((w) => w?.setup).length, readFileSync(join(one.root, 'made'), 'utf8')], [1, 'ran\n']);
  } finally {
    await cleanup(ah);
  }
});

test('a setup that failed says what it said, to a person alone, and is run again in the session’s terminal', { timeout: 180_000 }, async () => {
  const { ah, project } = await bed();
  const setup = (uid: string, headers = {}) => http(ah, 'GET', `/api/sessions/${uid}/setup`, { headers });
  const again = (uid: string, command: string, headers = {}) => http(ah, 'POST', `/api/sessions/${uid}/setup`, { body: { command }, headers });
  try {
    const line = `echo "in \${PWD##*/} at $AH_DEV_PORT"; test -f cured || { echo "No such thing: ${'x'.repeat(200)}"; echo 'cure it first'; false; }`;
    await set(ah, project, line);
    const one = await open(ah, project, 'Cured');
    const w = await up(one.row);
    assert.deepEqual([w.setup.state, w.setup.exit, w.setup.again], ['failed', 1, null]);
    const said = (await setup(one.uid)).json();
    assert.equal(said.command, line);
    assert.match(said.said, new RegExp(`^in ${basename(one.root)} at \\d+\nNo such thing: x{200}\ncure it first$`));
    assert.equal(said.cut, false);
    assert.doesNotMatch(JSON.stringify((await http(ah, 'GET', '/api/state')).json()), new RegExp(`in ${basename(one.root)} at`), 'what it printed is in no state');
    // An agent asks as the session it is.
    for (const r of [await setup(one.uid, { 'X-AH-Session': one.uid }), await again(one.uid, line, { 'X-AH-Session': one.uid })]) assert.equal(r.status, 403);
    assert.deepEqual(said.now, { command: line, env: null, why: null, root: one.root, project });

    // The same again: it still fails, and says so anew.
    const over = (exit: number) => until(async () => { const x = await one.row(); return x?.setup.exit === exit && x.setup.at > w.setup.at && !x.setup.again && x; }, 30_000, `run again, ${exit}`);
    await sleep(1100);
    assert.equal((await again(one.uid, line)).status, 200);
    const twice = await over(1);
    assert.deepEqual([twice.setup.state, twice.agent, twice.id], ['failed', w.agent, w.id], 'its agent goes on beside it');
    assert.equal((await setup(one.uid)).json().said, said.said, 'from the same folder, with the same ports');
    assert.match(ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', twice.terminal.id), /cure it first/, 'there to see');

    writeFileSync(join(one.root, 'cured'), '');
    assert.equal((await again(one.uid, line)).status, 200);
    assert.equal((await over(0)).setup.state, 'done');
    assert.equal((await setup(one.uid)).json().said, null, 'nothing left to say');
    await http(ah, 'POST', `/api/sessions/${one.uid}/send`, { body: { text: 'Count the boats' } });
    await until(async () => (await transcriptOf(ah, one.uid))?.includes('Got: Count the boats'), 40_000, 'the message went in');
    assert.doesNotMatch((await transcriptOf(ah, one.uid))!, /setup failed/, 'cured before its agent heard of it');

    // While it runs it isn't started twice; its terminal closed, it's as it was.
    const waits = 'test -f stay && sleep 600';
    await set(ah, project, waits);
    const two = await open(ah, project, 'Closed');
    await up(two.row);
    writeFileSync(join(two.root, 'stay'), '');
    assert.equal((await again(two.uid, waits)).status, 200);
    await until(async () => (await two.row())?.setup.again > 0, 10_000, 'it says so');
    assert.equal((await again(two.uid, waits)).json().code, 'setup_running');
    assert.equal((await http(ah, 'DELETE', `/api/sessions/${two.uid}/terminal`)).status, 200);
    const left = await until(async () => { const x = await two.row(); return x && !x.setup.again && x; }, 10_000, 'closed');
    assert.deepEqual([left.setup.state, left.setup.exit], ['failed', 1]);
  } finally {
    await cleanup(ah);
  }
});

test('a setup is run again in the checkout made for its session, wherever its window stands, and nowhere once that’s gone', { timeout: 240_000 }, async () => {
  const { ah, project } = await bed();
  const out = join(ah.dir, 'ran');
  const ran = () => readFileSync(out, 'utf8').trim().split('\n');
  const said = async (uid: string) => (await http(ah, 'GET', `/api/sessions/${uid}/setup`)).json().now;
  try {
    const line = `echo "$PWD $AH_DEV_PORT $AH_WORKSPACE_ROOT" >>'${out}'; exit 3`;
    await set(ah, project, line);
    const one = await open(ah, project, 'One');
    let w = await up(one.row);
    const two = await open(ah, project, 'Two');
    const other = await up(two.row);
    const [its, others] = ran();
    assert.ok(its.startsWith(`${one.root} 4`) && its.endsWith(` ${one.root}`) && others.startsWith(`${two.root} 4`) && its.split(' ')[1] !== others.split(' ')[1], ran().join());
    mkdirSync(join(one.root, 'sub'));

    // Its agent quits, and somebody walks about in its window.
    await http(ah, 'POST', `/api/sessions/${one.uid}/send`, { body: { text: 'CRASH' } });
    await until(async () => { const x = await one.row(); return x && !x.agent && x.status !== 'busy'; }, 15_000, 'its agent gone');
    await sleep(1500);
    const goes = async (to: string) => {
      ah.tmux('send-keys', '-t', w.id, '-l', `cd '${to}'`);
      ah.tmux('send-keys', '-t', w.id, 'Enter');
      await until(async () => (await one.row())?.cwd === to, 10_000, `its window in ${to}`);
    };
    let runs = 2;
    for (const to of [two.root, project, join(one.root, 'sub')]) {
      await goes(to);
      assert.deepEqual(await said(one.uid), { command: line, env: null, why: null, root: one.root, project }, `it says where, from ${to}`);
      await sleep(1100);
      const since = (await one.row()).setup.at;
      const r = await http(ah, 'POST', `/api/sessions/${one.uid}/setup`, { body: { command: line } });
      assert.equal(r.status, 200, r.body);
      w = await until(async () => { const x = await one.row(); return x && x.setup.at > since && !x.setup.again && x; }, 30_000, 'over');
      assert.deepEqual([ran().length, ran().at(-1)], [++runs, its], `in its own checkout with its own port, from ${to}`);
    }
    assert.deepEqual((await two.row()).setup, other.setup, 'the other session’s is as it was');

    // Its own is gone, and then there's another in its place.
    const nowhere = async (why: RegExp, root: null = null) => {
      const now = await said(one.uid);
      assert.deepEqual([now.command, now.env, now.root, now.project], [null, null, root, project]);
      assert.match(now.why, why);
      const no = await http(ah, 'POST', `/api/sessions/${one.uid}/setup`, { body: { command: line } });
      assert.deepEqual([no.status, no.json().code], [409, 'setup_nowhere'], no.body);
      assert.match(no.json().error, why);
      assert.match(no.json().error, /Nothing was run/);
    };
    await goes(two.root);
    git(project, 'worktree', 'remove', '--force', one.root);
    await nowhere(/is gone/);
    git(project, 'worktree', 'add', '-q', '-b', 'somebody-s', one.root);
    await nowhere(/Another checkout is in the place|is gone|doesn’t know/);
    await sleep(1000);
    assert.equal(ran().length, runs);
  } finally {
    await cleanup(ah);
  }
});

test('a setup is run again once for a press, as it’s agreed to by then, and nothing else in its terminal is taken for it', { timeout: 240_000 }, async () => {
  const { ah, project } = await bed();
  const out = join(ah.dir, 'ran');
  const ran = () => (existsSync(out) ? readFileSync(out, 'utf8').trim().split('\n').length : 0);
  const again = (uid: string, command: string) => http(ah, 'POST', `/api/sessions/${uid}/setup`, { body: { command } });
  const terminal = (uid: string, command: string) => http(ah, 'POST', `/api/sessions/${uid}/terminal`, { body: { command } });
  try {
    const line = `echo ran >>'${out}'; false`;
    await set(ah, project, line);
    const one = await open(ah, project, 'Pressed');
    const first = await up(one.row);
    const over = (since: number) => until(async () => { const x = await one.row(); return x && x.setup.at > since && !x.setup.again && x; }, 30_000, 'run again');
    await sleep(1100);
    const three = await Promise.all([1, 2, 3].map(() => again(one.uid, line)));
    assert.deepEqual(three.map((r) => [r.status, r.json().code]).sort(), [[200, undefined], [409, 'setup_running'], [409, 'setup_running']]);
    // Between its end and ah hearing of it, too.
    for (let i = 0; i < 6; i++) {
      const other = await terminal(one.uid, 'true');
      if (other.status === 200) break;
      assert.deepEqual([other.status, other.json().code], [409, 'terminal_busy']);
      await sleep(100);
    }
    const failed = await over(first.setup.at);
    assert.deepEqual([ran(), failed.setup.state, failed.setup.exit], [2, 'failed', 1]);

    // More than the terminal keeps: the end of it, and that there was more.
    const long = `seq 1 9000; exit 4`;
    const refused = await again(one.uid, long);
    assert.deepEqual([refused.status, refused.json().code], [409, 'setup_changed'], 'a line nobody agreed to');
    await set(ah, project, long);
    const old = await again(one.uid, line);
    assert.deepEqual([old.status, old.json().code, /another command/.test(old.body)], [409, 'setup_changed', true]);
    assert.deepEqual((await http(ah, 'GET', `/api/sessions/${one.uid}/setup`)).json().now, { command: long, env: null, why: null, root: one.root, project });
    const used = await again(one.uid, long);
    assert.deepEqual([used.status, used.json().code], [409, 'window_not_free'], 'a command was entered in that terminal');
    assert.equal((await http(ah, 'DELETE', `/api/sessions/${one.uid}/terminal`)).status, 200);
    await sleep(1100);
    assert.equal((await again(one.uid, long)).status, 200, 'the corrected one runs');
    const then = await over(failed.setup.at);
    assert.deepEqual([then.setup.command, then.setup.exit, ran()], [long, 4, 2]);
    const said = (await http(ah, 'GET', `/api/sessions/${one.uid}/setup`)).json();
    assert.ok(/\n8999\n9000$/.test(said.said) && said.cut, JSON.stringify(said).slice(-200));

    // Taken back is no yes any more, also with the trust it stood on.
    await set(ah, project, null);
    for (const why of [/no command any more/, /don’t trust/]) {
      const no = await again(one.uid, long);
      assert.deepEqual([no.status, no.json().code], [409, 'setup_changed']);
      assert.match(no.json().error, why);
      assert.match((await http(ah, 'GET', `/api/sessions/${one.uid}/setup`)).json().now.why, why);
      if (no.json().error.includes('trust')) break;
      const body = { path: project };
      const taken = await http(ah, 'DELETE', '/api/trust', { body, headers: { 'content-length': String(Buffer.byteLength(JSON.stringify(body))) } });
      assert.equal(taken.status, 200, taken.body);
    }
    assert.equal(ran(), 2);
  } finally {
    await cleanup(ah);
  }
});

test('what a setup said is without ah’s own line, however wide its window is', { timeout: 180_000 }, async () => {
  const { ah, project } = await bed();
  try {
    const line = `echo 'No such thing: ${'x'.repeat(90)}'; echo; echo 'cure it first'; exit 3`;
    await set(ah, project, line);
    // Behind "$ ": a file in this start's own folder. Its row fills these windows once and a half, twice, all but one column, just so, and not quite.
    const long = `$  source ${join(ah.dir, 'state', 'ah', 'setups')}/12345678-12345678/go`.length;
    const widths = [Math.ceil(long / 1.5), Math.floor(long / 2), Math.ceil(long / 2), long - 1, long, long + 1, 200];
    const all = [];
    for (const width of widths) {
      ah.tmux('set-option', '-g', 'default-size', `${width}x24`);
      all.push([width, await open(ah, project, `As wide as ${width}`)] as const);
    }
    for (const [width, one] of all) {
      const w = await up(one.row);
      assert.equal(ah.tmux('display-message', '-p', '-t', w.id, '#{pane_width}').trim(), String(width));
      const { said, cut } = (await http(ah, 'GET', `/api/sessions/${one.uid}/setup`)).json();
      assert.deepEqual([width, said, cut], [width, `No such thing: ${'x'.repeat(90)}\n\ncure it first`, false]);
    }
  } finally {
    await cleanup(ah);
  }
});

test('a setup is run again only at its terminal’s free prompt, in its own checkout, and says all it said', { timeout: 240_000 }, async () => {
  const { ah, project } = await bed();
  const out = join(ah.dir, 'ran');
  const ran = () => readFileSync(out, 'utf8').trim().split('\n');
  const said = async (uid: string) => (await http(ah, 'GET', `/api/sessions/${uid}/setup`)).json().said;
  const again = (uid: string, command: string) => http(ah, 'POST', `/api/sessions/${uid}/setup`, { body: { command } });
  try {
    const line = `echo "$PWD" >>'${out}'; printf 'and no line break'; exit 3`;
    await set(ah, project, line);
    const one = await open(ah, project, 'Half');
    let w = await up(one.row);
    assert.equal(await said(one.uid), 'and no line break');
    let runs = 1;
    const runsAgain = async (why: string) => {
      await sleep(1100);
      const since = w.setup.at;
      const r = await again(one.uid, line);
      assert.equal(r.status, 200, `${why}: ${r.body}`);
      w = await until(async () => { const x = await one.row(); return x && x.setup.at > since && !x.setup.again && x; }, 40_000, `over: ${why}`);
      assert.deepEqual([w.setup.state, w.setup.exit, await said(one.uid)], ['failed', 3, 'and no line break'], why);
      assert.deepEqual(ran(), Array(++runs).fill(one.root), `${why}: once, and there`);
    };
    const closed = async () => assert.equal((await http(ah, 'DELETE', `/api/sessions/${one.uid}/terminal`)).status, 200);
    const byHand = async () => {
      await closed();
      assert.equal((await http(ah, 'POST', `/api/sessions/${one.uid}/terminal`, { body: {} })).status, 200);
      w = await until(async () => { const x = await one.row(); return x?.terminal && x; }, 10_000, 'a terminal opened by hand');
    };
    await runsAgain('in a terminal opened for it');
    await runsAgain('and once more there');
    ah.tmux('resize-window', '-t', w.terminal.id, '-x', '57', '-y', '9');
    await runsAgain('and made smaller');

    // What's in it below ah's own line. A command that's over too: nothing tells it from one that goes on. And one opened by hand, in which ah typed nothing yet.
    const used = [['cd /', 'Enter'], ['touch harm; echo a', 'Left', 'Left'], ['touch harm \\', 'Enter'], ['touch harm \\', 'Enter', 'C-l'], ["touch harm; echo 'half a quote", 'Enter'], ['while touch harm; do', 'Enter'], ['cat <<END', 'Enter', 'half a text'], null];
    for (const keys of used) {
      const why = keys?.join(' ') ?? 'opened by hand';
      if (keys) ah.tmux('send-keys', '-t', w.terminal.id, ...keys);
      else await byHand();
      await sleep(300);
      const screen = ah.tmux('capture-pane', '-p', '-t', w.terminal.id);
      const no = await again(one.uid, line);
      assert.deepEqual([no.status, no.json().code], [409, 'window_not_free'], why);
      assert.match(no.json().error, /half typed.* close it, then press Run again: a new one opens/);
      assert.ok(!/source|setups/.test(no.json().error), 'nor a line whose files are gone');
      await sleep(300);
      const now = await one.row();
      assert.deepEqual([ah.tmux('capture-pane', '-p', '-t', w.terminal.id), now.setup.again, now.setup.at, ran().length], [screen, null, w.setup.at, runs], `${why}: nothing typed, and nothing changed`);
      await closed();
      await runsAgain(`${why}, and closed`);
    }
    assert.ok(!existsSync(join(one.root, 'harm')) && !readdirSync(join(ah.dir, 'state', 'ah', 'setups')).length);
  } finally {
    await cleanup(ah);
  }
});

test('a setup is run again with the variables agreed to, and in a shell nobody has typed in', { timeout: 180_000 }, async () => {
  // A prompt that looks just like the one a shell asks for the rest of a command with.
  const { ah, project } = await bed(undefined, "[ -e ~/slow ] && sleep 4\nPS1='> '\nPS2='> '\n");
  const out = join(ah.dir, 'ran');
  const ran = () => readFileSync(out, 'utf8').trim().split('\n');
  const says = (env: unknown) => (mkdirSync(join(project, '.ah'), { recursive: true }), writeFileSync(join(project, '.ah', 'workspace.json'), JSON.stringify({ env })));
  const line = `echo "$MINE,$MORE,$AH_DEV_PORT" >>'${out}'; false`;
  const agree = async () => {
    const { env } = (await http(ah, 'GET', `/api/checkouts/setup?cwd=${encodeURIComponent(project)}`)).json();
    const r = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: line, files: [], secrets: [], proposal: null, env: env?.id } });
    assert.equal(r.status, 200, r.body);
    return env.id as string;
  };
  try {
    says({ MINE: 'one', MORE: 'x' });
    const first = await agree();
    const one = await open(ah, project, 'Again');
    let w = await up(one.row);
    const port = ran()[0].split(',')[2];
    assert.ok(Number(port) > 0);
    const again = (env?: string) => http(ah, 'POST', `/api/sessions/${one.uid}/setup`, { body: { command: line, env } });
    const over = async (what: string, env: string, wants: string) => {
      await sleep(1100);
      const [since, had] = [w.setup.at, ran().length];
      const r = await again(env);
      assert.equal(r.status, 200, `${what}: ${r.body}`);
      w = await until(async () => { const x = await one.row(); return x && x.setup.at > since && !x.setup.again && x; }, 30_000, what);
      assert.deepEqual([ran().slice(had), w.setup.exit], [[`${wants},${port}`], 1], what);
    };
    // They're named with the line: a client that didn't show them says so.
    const unseen = await again();
    assert.deepEqual([unseen.status, unseen.json().code], [409, 'setup_changed']);
    assert.deepEqual((await http(ah, 'GET', `/api/sessions/${one.uid}/setup`)).json().now.env.lines.map((l: { line: string }) => l.line), ['MINE=one', 'MORE=x']);
    await over('in a terminal opened for it', first, 'one,x');
    says({ MINE: 'two' });
    const changed = await again(first);
    assert.deepEqual([changed.status, changed.json().code, /or sets for its setup, has changed/.test(changed.body)], [409, 'setup_changed', true]);
    const second = await agree();
    assert.equal((await again(first)).status, 409, 'nor with the ones seen before');
    const { id } = w.terminal;
    const shell = () => ah.tmux('display-message', '-p', '-t', id, '#{pane_pid}').trim();
    const before = shell();
    await over('there again: none of the old ones is left', second, 'two,');
    assert.equal(w.terminal.id, id);
    assert.notEqual(shell(), before, 'in a shell of its own');
    assert.match(ah.tmux('capture-pane', '-p', '-S', '-200', '-t', id), /source[^]*source/, 'what stood there is in its history');

    // Others agreed to while its fresh shell starts: what was pressed for isn't run.
    writeFileSync(join(ah.dir, 'home', 'slow'), '');
    const [had, stood] = [ran().length, shell()];
    const pressed = again(second);
    await until(() => shell() !== stood, 10_000, 'its shell is starting');
    says({ MINE: 'three' });
    const third = await agree();
    const late = await pressed;
    assert.deepEqual([late.status, late.json().code, ran().length], [409, 'setup_changed', had], late.body);
    rmSync(join(ah.dir, 'home', 'slow'));
    // Nothing of ah's stands in that shell to tell a free prompt by: it says to close it, and a new one is opened then.
    const untold = await again(third);
    assert.deepEqual([untold.status, untold.json().code], [409, 'window_not_free'], untold.body);
    ah.tmux('kill-window', '-t', id);
    await over('and then with those', third, 'three,');
    const its = w.terminal.id;

    // Something of somebody's half entered, which looks like a free prompt here: it's never run.
    if (!ZSH) ah.tmux('send-keys', '-t', its, `touch '${join(ah.dir, 'harm')}'; echo \\`, 'Enter');
    await sleep(500);
    const r = await again(third);
    if (r.status === 200) await until(async () => ran().length === 5, 20_000, 'it ran');
    else assert.equal(r.json().code, 'window_not_free');
    await sleep(500);
    assert.ok(!existsSync(join(ah.dir, 'harm')), ah.tmux('capture-pane', '-p', '-S', '-50', '-t', its));
  } finally {
    await cleanup(ah);
  }
});

test('a setup is run again in a shell that’s odd as it starts: once, or not at all and it says so', { timeout: 280_000 }, async (t) => {
  const late = [0.1, 0.3, 0.6, 1.2];
  // `runs`: in how many of the presses. `taken`: the line went to something that looks just like a prompt.
  const shells: Array<{ what: string; rcs: string[]; runs: number; taken?: boolean; says?: RegExp }> = [
    { what: 'it greets, and its prompt takes two rows', rcs: ["echo Welcome; echo; PS1=$'at home\\n$ '", "echo Welcome; PS1='$ '"], runs: 2 },
    { what: 'a job of its start says something late', rcs: late.map((s) => `PS1='$ '; (sleep ${s}; echo 'said by a job') &`), runs: 4 },
    { what: 'its first prompt comes twice', rcs: late.map((s) => `PS1='$ '; (sleep ${s}; printf '\\n$ ') &`), runs: 4 },
    { what: 'a job of its start goes on', rcs: ["PS1='$ '; (sleep 60) &"], runs: 1 },
    { what: 'it asks something', rcs: [asksAtStart('Update now? ')], runs: 0, says: /isn't at its prompt: its shell is still starting, or asks something/ },
    { what: 'it asks something in its line editor', rcs: ['Update now? ', '$ '].map((words) => `${asksInEditor(words)}; echo "$x" >>"$HOME/heard"`), runs: 0, taken: true },
  ];
  await Promise.all(shells.map((s) => t.test(s.what, { timeout: 260_000 }, async () => {
    const { ah, project } = await bed();
    const out = join(ah.dir, 'ran');
    const ran = () => readFileSync(out, 'utf8').trim().split('\n').length;
    try {
      const line = `echo ran >>'${out}'; sleep 0.3; exit 3`;
      await set(ah, project, line);
      const one = await open(ah, project, 'Odd');
      let w = await up(one.row);
      let did = 0;
      const press = async () => {
        await sleep(1100);
        const [since, before] = [w.setup.at, ran()];
        const r = await http(ah, 'POST', `/api/sessions/${one.uid}/setup`, { body: { command: line } });
        if (r.status === 200) w = await until(async () => { const x = await one.row(); return !x?.setup?.again && x; }, 40_000, 'over');
        else assert.match(r.json().error, s.says ?? /close it, then press Run again: a new one opens/);
        // Whatever comes late has come.
        await sleep(1500);
        const now = ran() - before;
        did += now;
        assert.deepEqual([now, w.setup.at > since, w.setup.exit], r.status === 200 && !s.taken ? [1, true, 3] : [0, false, 3], `${r.status} ${r.body}`);
      };
      for (const rc of s.rcs) {
        startsWith(ah.dir, `${rc}\n`);
        await http(ah, 'DELETE', `/api/sessions/${one.uid}/terminal`);
        await press();
      }
      t.diagnostic(`${s.what}: ran at ${did} of ${s.rcs.length} presses`);
      assert.equal(did, s.runs);
      // That question answered by hand, the line it took is no setup's any more; and where nothing's odd it runs.
      startsWith(ah.dir, '');
      await http(ah, 'DELETE', `/api/sessions/${one.uid}/terminal`);
      Object.assign(s, { taken: false, says: undefined });
      await press();
      assert.equal(did, s.runs + 1, 'a usual shell');
      assert.deepEqual(readdirSync(join(ah.dir, 'state', 'ah', 'setups')), []);
    } finally {
      await cleanup(ah);
    }
  })));
});

test('nobody can tell how a setup ended: what it said is there all the same, and its agent starts by hand', { timeout: 120_000 }, async () => {
  // A question of its shell's own start takes the line: by the time you enter it, that shell has long stood at its prompt.
  const { ah, project } = await bed(undefined, `${asksAtStart('Update now? ')}\n`);
  try {
    await set(ah, project, `echo 'took it all away'; rm -rf '${ah.dir}/state/ah/setups'`);
    const { uid, row } = await open(ah, project, 'Unknown');
    for (const file of ['go', 'next']) {
      const line = (await until(async () => new RegExp(` (source \\S+/${file})$`).exec((await row())?.setup?.why ?? '')?.[1], 30_000, `it says what to do: ${file}`)) as string;
      ah.tmux('send-keys', '-t', (await row()).id, line, 'Enter');
    }
    const w = await up(row);
    assert.deepEqual([w.setup.state, w.setup.at > 0], ['unknown', true]);
    assert.equal((await http(ah, 'GET', `/api/sessions/${uid}/setup`)).json().said.trimEnd(), 'took it all away', 'and no word of ah’s own');
  } finally {
    await cleanup(ah);
  }
});

test('a setup that fails or is stopped: the agent starts, and is told with its first message', { timeout: 180_000 }, async () => {
  const { ah, project } = await bed();
  try {
    await set(ah, project, `sh -c 'exit 3'`);
    const one = await open(ah, project, 'Fails');
    const w = await up(one.row);
    assert.deepEqual([w.setup.state, w.setup.exit], ['failed', 3]);
    await sleep(3000);
    assert.equal((await transcriptOf(ah, one.uid))?.includes('Got: ') ?? false, false, 'nothing begins by itself');
    await http(ah, 'POST', `/api/sessions/${one.uid}/send`, { body: { text: 'Count the boats' } });
    await until(async () => (await transcriptOf(ah, one.uid))?.includes('Got: Count the boats'), 40_000, 'the message went in');
    const all = (await transcriptOf(ah, one.uid))!;
    assert.ok(all.indexOf('exit code 3') >= 0 && all.indexOf('exit code 3') < all.indexOf('Count the boats'), 'told first');

    // Resumed in the same checkout, which had its setup.
    assert.equal((await http(ah, 'POST', `/api/sessions/${one.uid}/terminate`)).status, 200);
    await until(async () => !(await one.row()), 10_000, 'ended');
    assert.equal((await http(ah, 'POST', `/api/sessions/${one.uid}/resume`)).status, 201);
    const back = await up(one.row);
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', back.id), /exit 3/, 'not run again');

    await set(ah, project, 'sleep 600');
    const two = await open(ah, project, 'Stopped');
    await setting(two.row);
    assert.equal((await http(ah, 'POST', `/api/sessions/${two.uid}/interrupt`)).status, 200);
    assert.deepEqual([(await up(two.row)).setup.state, (await two.row()).setup.exit], ['failed', 130]);
    const twice = await open(ah, project, 'Stopped twice');
    const its2 = (await setting(twice.row)).id;
    await until(() => ah.tmux('capture-pane', '-p', '-t', its2).includes('sleep 600'), 10_000, 'it runs');
    for (const wait of [250, 250, 0]) { ah.tmux('send-keys', '-t', its2, 'C-c'); await sleep(wait); }
    assert.deepEqual([(await up(twice.row)).setup.state, (await twice.row()).setup.exit], ['failed', 130], 'pressed more than once, the agent starts all the same');

    // Left with Ctrl-Z it isn't over, and its agent waits: the session says how to start it.
    const left = await open(ah, project, 'Left');
    const its3 = (await setting(left.row)).id;
    await until(() => ah.tmux('capture-pane', '-p', '-t', its3).includes('sleep 600'), 10_000, 'it runs');
    await sleep(500);
    ah.tmux('send-keys', '-t', its3, 'C-z');
    const waits = async () => { const w = await left.row(); return w?.status === 'waiting' && /hasn’t heard how the setup ended/.test(w.setup.why) ? w : null; };
    const asked = await until(waits, 20_000, 'it says what to do');
    const line = asked.ask.gate.code as string;
    assert.match(line, /^source \S+\/next$/);
    const sent = await http(ah, 'POST', `/api/sessions/${left.uid}/send`, { body: { text: 'Count the oars' } });
    assert.equal(sent.json().outcome, 'queued', 'a message is no answer to it');
    assert.equal((await until(async () => (await left.row()).queueHeld, 10_000, 'why it waits')).reason, 'gate');
    // The line that starts the agent is for its owner's eyes, in a folder of this start. The next ah goes on with it.
    const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);
    const folder = join(ah.dir, 'state', 'ah', 'setups', /setups\/([^/]+)\/next$/.exec(line)![1]);
    assert.deepEqual([mode(folder), ...readdirSync(folder).sort().map((f) => `${f} ${mode(join(folder, f))}`)], ['700', 'fish 600', 'go 600', 'next 600', 'sh 600']);
    ah.proc.kill('SIGKILL');
    const next = await ah.restart();
    Object.assign(ah, { port: next.port, proc: next.proc });
    assert.equal((await until(waits, 20_000, 'it says so still')).ask.gate.code, line);
    ah.tmux('send-keys', '-t', its3, line, 'Enter');
    assert.deepEqual([(await up(left.row)).setup.state, (await left.row()).setup.exit], ['unknown', null]);
    await until(() => !existsSync(folder), 10_000, 'used once, and gone');
    await until(async () => (await transcriptOf(ah, left.uid))?.includes('Got: Count the oars'), 30_000, 'the message went in');

    // Ended instead of answered: that line goes with it, and the start after it has its own.
    const over = await open(ah, project, 'Ended');
    const its4 = (await setting(over.row)).id;
    await until(() => ah.tmux('capture-pane', '-p', '-t', its4).includes('sleep 600'), 10_000, 'it runs');
    await sleep(500);
    ah.tmux('send-keys', '-t', its4, 'C-z');
    await until(async () => (await over.row())?.ask?.gate, 20_000, 'it waits');
    assert.equal((await http(ah, 'POST', `/api/sessions/${over.uid}/terminate`)).status, 200);
    await until(async () => !(await over.row()) && !readdirSync(join(ah.dir, 'state', 'ah', 'setups')).length, 10_000, 'nothing of it is left');
    assert.equal((await http(ah, 'POST', `/api/sessions/${over.uid}/resume`)).status, 201);
    const anew = await up(over.row);
    assert.equal(ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', anew.id).split('READY claude').length, 2, 'one agent');

    // A shell of its own has no agent to start after it, nor to tell.
    await set(ah, project, `mkdir -p sub && cd sub && sh -c 'sleep 2; exit 4'`);
    const shell = (await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: project, worktree: true } })).json().uid as string;
    const its = async () => (await windows(ah)).find((w) => w.uid === shell);
    await setting(its);
    await http(ah, 'POST', `/api/sessions/${shell}/send`, { body: { text: 'echo "in ${PWD##*/}"' } });
    const free = await until(async () => { const w = await its(); return w?.setup.state === 'failed' && w; }, 20_000, 'over');
    const said = await until(() => /^in (.+)$/m.exec(ah.tmux('capture-pane', '-p', '-J', '-t', free.id))?.[1], 20_000, 'its command ran');
    assert.notEqual(said, 'sub', 'once the setup was over, in its own folder');
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-J', '-t', free.id), /ah-message/);

    // A quote nobody closes is an error, and takes nothing of what's typed after it. One that leaves its shell leaves its own.
    // With which code is the shell's to say: 1 in zsh and a Mac's old bash.
    for (const [command, exits] of [[`echo 'never closed`, [1, 2]], ['set -e; false || exit 5', [5]]] as const) {
      await set(ah, project, command);
      const three = await up((await open(ah, project, `Ends in ${exits[0]}`)).row);
      assert.deepEqual([three.setup.state, (exits as readonly number[]).includes(three.setup.exit)], ['failed', true], `${command}: ${three.setup.exit}`);
    }
  } finally {
    await cleanup(ah);
  }
});

test('an agent whose shell asks something first and is answered late: the session says so, no longer once it’s there, and has one', { timeout: 120_000 }, async () => {
  const { ah, project } = await bed();
  const screen = (id: string) => ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', id);
  const agents = (id: string) => screen(id).split('READY claude').length - 1;
  try {
    await set(ah, project, 'true');
    // Its word is a function of the shell's own, as nvm has some: longer than ah waits, nothing but the shell is in front.
    const claude = join(ah.dir, 'bin', 'claude');
    startsWith(ah.dir, `PS1='$ '\nfunction ${claude} { ${asksIn('Update? ')}; command ${claude} "$@"; }\n`);
    const one = await open(ah, project, 'Asks first');
    const w = await until(async () => { const w = await one.row(); return w?.ask?.gate ? w : null; }, 30_000, 'it says so');
    assert.deepEqual([w.agent, w.setup.state], [null, 'running']);
    const line = w.ask.gate.code;
    assert.equal((await http(ah, 'POST', `/api/sessions/${one.uid}/send`, { body: { text: 'Count the boats' } })).json().outcome, 'queued');
    await sleep(Math.max(0, w.createdAt * 1000 + 20_000 - Date.now()));
    ah.tmux('send-keys', '-t', w.id, 'n', 'Enter');
    const now = await up(one.row);
    assert.deepEqual([now.setup.state, now.agent, now.ask ?? null], ['done', 'claude', null]);
    await until(async () => (await transcriptOf(ah, one.uid))?.includes('Got: Count the boats'), 20_000, 'what waited went in');
    await until(() => !readdirSync(join(ah.dir, 'state', 'ah', 'setups')).length, 5000, 'nothing of it is left');
    // Entered once that agent has ended, its line starts no other.
    execFileSync('pkill', ['-TERM', '-P', ah.tmux('display-message', '-p', '-t', w.id, '#{pane_pid}').trim()]);
    await until(async () => !(await one.row()).agent, 10_000, 'its agent has quit');
    ah.tmux('send-keys', '-t', w.id, line, 'Enter');
    await sleep(1500);
    assert.equal(agents(w.id), 1, screen(w.id));
  } finally {
    await cleanup(ah);
  }
});

test('an agent’s line that its shell drops is there again: the session says so, and it starts one agent', { timeout: 180_000 }, async () => {
  const { ah, project } = await bed(undefined, `PS1='$ '\nPATH="$HOME/odd:$PATH"\n`);
  const screen = (id: string) => ah.tmux('capture-pane', '-p', '-J', '-S', '-200', '-t', id);
  const agents = (id: string) => screen(id).split('READY claude').length - 1;
  const folder = () => join(ah.dir, 'state', 'ah', 'setups', readdirSync(join(ah.dir, 'state', 'ah', 'setups'))[0]);
  try {
    await set(ah, project, 'true');
    // Its last step before the agent goes as it should, and the shell stops reading there: what a Ctrl-C does at the wrong moment.
    const odd = join(ah.dir, 'home', 'odd');
    mkdirSync(odd);
    writeFileSync(join(odd, 'mv'), '#!/bin/sh\n/bin/mv "$@" && rm "$0"\nexit 1\n', { mode: 0o755 });
    const says = (row: Row) => until(async () => { const w = await row(); return w?.ask?.gate ? w : null; }, 30_000, 'it says so');
    const one = await open(ah, project, 'Dropped');
    const w = await says(one.row);
    assert.ok(!existsSync(join(odd, 'mv')), 'the line was read');
    assert.match(w.ask.text, /^The setup is over, but its shell no longer waits to start the agent\./);
    assert.deepEqual([w.status, w.agent, agents(w.id)], ['waiting', null, 0]);
    // The next ah has it too. Entered twice, it's one agent.
    ah.proc.kill('SIGKILL');
    const next = await ah.restart();
    Object.assign(ah, { port: next.port, proc: next.proc });
    assert.equal((await until(async () => (await one.row())?.ask?.gate, 20_000, 'it says so still')).code, w.ask.gate.code);
    ah.tmux('send-keys', '-t', w.id, w.ask.gate.code, 'Enter', w.ask.gate.code, 'Enter');
    assert.deepEqual([(await up(one.row)).setup.state, agents(w.id)], ['done', 1]);

    // An agent of your own, which ah can't tell by its name: what's in front once its line was read is it.
    writeFileSync(join(ah.dir, 'bin', 'own'), '#!/bin/sh\necho "READY own"\nexec sleep 300\n', { mode: 0o755 });
    writeFileSync(join(odd, 'mv'), '#!/bin/sh\n/bin/mv "$@" && rm "$0"\nexit 1\n', { mode: 0o755 });
    const own = (await http(ah, 'POST', '/api/windows', { body: { preset: 'own', cwd: project, label: 'Own' } })).json().uid as string;
    const its0 = async () => (await windows(ah)).find((w) => w.uid === own);
    const dropped = await says(its0);
    assert.doesNotMatch(screen(dropped.id), /READY own/);
    ah.tmux('send-keys', '-t', dropped.id, dropped.ask.gate.code, 'Enter');
    assert.equal((await until(async () => { const w = await its0(); return w?.setup?.state !== 'running' ? w : null; }, 8000, 'seen, and not after ten seconds')).setup.state, 'done');
    assert.match(screen(dropped.id), /READY own/);

    // Entered while the shell still waits, twice: it starts by itself, once, and nothing of that reaches it.
    await set(ah, project, 'sleep 600');
    const two = await open(ah, project, 'Entered early');
    const its = (await setting(two.row)).id;
    await until(() => screen(its).includes('sleep 600'), 10_000, 'it runs');
    await sleep(500);
    ah.tmux('send-keys', '-t', its, 'C-c');
    await until(() => { ah.tmux('send-keys', '-t', its, 'x'); return existsSync(join(folder(), 'next')); }, 10_000, 'its agent’s line');
    for (let i = 0; i < 2; i++) ah.tmux('send-keys', '-t', its, `source ${join(folder(), 'next')}`, 'Enter');
    await up(two.row);
    await sleep(1500);
    assert.equal(agents(its), 1);
    assert.doesNotMatch(screen(its).split('READY claude')[1], /source|next|x/, screen(its));

    // Ctrl-C held down: that puts its start off for some seconds, and never leaves it silent.
    const held = await open(ah, project, 'Held');
    const its3 = (await setting(held.row)).id;
    await until(() => screen(its3).includes('sleep 600'), 10_000, 'it runs');
    await sleep(500);
    for (const end = Date.now() + 6000; Date.now() < end; await sleep(30)) ah.tmux('send-keys', '-t', its3, 'C-c');
    const there = async () => { const w = await held.row(); return w?.agent === 'claude' && w.setup.state !== 'running' ? w : null; };
    const after = await until(async () => { const w = await held.row(); return w?.ask?.gate ? w : there(); }, 30_000, 'it starts, or says how');
    if (after.ask?.gate) ah.tmux('send-keys', '-t', its3, after.ask.gate.code, 'Enter');
    await until(there, 20_000, 'its agent');

    // One that ends at once by itself did start: its session waits for nothing, and its terminal says what went wrong.
    await set(ah, project, 'true');
    const claude = join(ah.dir, 'bin', 'claude');
    rmSync(claude);
    writeFileSync(claude, '#!/bin/sh\necho "no licence"\nexit 1\n', { mode: 0o755 });
    const last = await open(ah, project, 'Ends at once');
    const done = await until(async () => { const w = await last.row(); return w?.setup?.state === 'done' ? w : null; }, 15_000, 'its setup is over');
    assert.deepEqual([done.ask ?? null, screen(done.id).split('no licence').length], [null, 2]);
    await sleep(12_000);
    assert.deepEqual([(await last.row()).setup.state, (await last.row()).ask ?? null], ['done', null], 'nor later');
  } finally {
    await cleanup(ah);
  }
});

const SECRET = KEY.slice(4, -1);
const ASKS = '#!/bin/sh\nprintf "Overwrite notes.txt? (y/n) "\nsleep 300\n';
/** All that ah says of its sessions, from now to the end, one moment's words too, and whether the secret is in that or in what it keeps. */
function hears(ah: Ah) {
  let told = '';
  const listen = () => get({ host: '127.0.0.1', port: ah.port, path: '/api/events', headers: { host: `localhost:${ah.port}` } }, (r) => r.on('data', (d) => (told += d)).on('error', () => {})).on('error', () => {});
  let stream = listen();
  /** Files of ah's that have it, but for the copy that the setup was given. */
  const inFiles = (dir = ah.dir): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((f) => {
      const path = join(dir, f.name);
      if (f.isDirectory()) return f.name === '.git' ? [] : inFiles(path);
      return f.isFile() && f.name !== '.env.local' && readFileSync(path).includes(SECRET) ? [path] : [];
    });
  const nowhere = async (when: string, rows: any[]) => {
    for (const w of rows) {
      assert.ok(!JSON.stringify(w).includes(SECRET), `${when}: its row: ${JSON.stringify([w.detail, w.title, w.ask])}`);
      assert.ok(!JSON.stringify(activityState(w, 0)).includes(SECRET), `${when}: on a lock screen`);
      const alert = await http(ah, 'POST', `/api/sessions/${w.uid}/forward`, { body: {} });
      assert.equal(alert.status, 200, alert.body);
      assert.ok(!alert.body.includes(SECRET), `${when}: an alert: ${alert.body}`);
    }
    assert.ok(!told.includes(SECRET), `${when}: the state’s stream: ${new RegExp(`.{120}${SECRET}`).exec(told)?.[0]}`);
    assert.deepEqual(inFiles(), [], `${when}: ah’s files`);
  };
  return { nowhere, stop: () => stream.destroy(), again: () => (stream = listen()) };
}
const inWindow = (ah: Ah, w: { id: string }) => ah.tmux('capture-pane', '-p', '-J', '-S', '-400', '-t', w.id);

test('what a setup prints is in its window, and nowhere ah tells or keeps', { timeout: 180_000 }, async () => {
  const { ah, project } = await bed();
  const { nowhere, stop, again } = hears(ah);
  const screen = (w: { id: string }) => inWindow(ah, w);
  try {
    writeFileSync(join(ah.dir, 'bin', 'asks'), ASKS, { mode: 0o755 });
    // As a title and as the window's name too, by the signs a program has for those.
    // It waits by a program of ours: on a Mac a session proves what it is by one that runs in it (`identityOf`), and Apple's show nothing.
    const waits = `'${process.execPath}' -e 'const t = setInterval(() => fs.existsSync("sub/go") && clearInterval(t), 200)'`;
    const command = `mkdir -p sub; printf '\\033]2;%s\\007\\033k%s\\033\\\\' "$(cat .env.local)" "$(cat .env.local)"; for i in 1 2 3; do cat .env.local; done; ${waits}; for i in 1 2 3; do cat .env.local; done; exit 3`;
    const put = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command, files: ['.env.local'], secrets: ['.env.local'], proposal: null } });
    assert.equal(put.status, 200, put.body);
    const uids: string[] = [];
    for (const preset of ['claude', 'shell', 'asks']) uids.push((await http(ah, 'POST', '/api/windows', { body: { preset, cwd: project, worktree: true, label: `Its ${preset}` } })).json().uid);
    const all = async () => (await windows(ah)).filter((w) => uids.includes(w.uid));
    const run = await until(async () => { const rows = await all(); return rows.length === 3 && rows.every((w) => w.setup?.state === 'running' && screen(w).split(SECRET).length > 3) && rows; }, 40_000, 'they run, and have printed it');
    await sleep(1500);
    assert.deepEqual([...new Set((await all()).map((w) => w.detail))], ['Setting up the checkout']);
    await nowhere('while it runs', run);
    const list = await tool(ah, uids[0], 'space_sessions', { includeAllSpaces: true });
    assert.equal(list.error, false, list.text);
    assert.ok(list.text.includes('Setting up the checkout') && !list.text.includes(SECRET), `another session’s list: ${list.text}`);

    for (const w of await all()) writeFileSync(join(w.cwd.replace(/^~/, join(ah.dir, 'home')), 'sub', 'go'), '');
    const asks = async (rows: any[]) => rows.find((w) => w.uid === uids[2])!;
    let saw = '';
    const over = await until(async () => {
      const rows = await all();
      saw = JSON.stringify(rows.map((w) => [w.title, w.agent, w.status, w.setup]));
      return rows.every((w) => w.setup?.state === 'failed') && rows.find((w) => w.uid === uids[2])!.status === 'waiting' && rows;
    }, 40_000, 'they’ve failed, and one agent asks').catch((e) => assert.fail(`${e.message}: ${saw}`));
    await sleep(1500);
    await nowhere('once it failed', await all());
    for (const w of over) assert.ok(screen(w).split(SECRET).length > 6, 'it stands in the window as before');
    const [claude, shell, asking] = uids.map((uid) => over.find((w) => w.uid === uid)!);
    assert.deepEqual([claude.detail, shell.detail], [null, 'The setup of its checkout failed']);
    assert.match(asking.ask.text, /^Overwrite notes\.txt\? \(y\/n\)$/, 'what it asks, without what stands over it');

    // One that went well leaves a shell at its prompt, with the setup's last line right over that.
    assert.equal((await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: 'cat .env.local', files: ['.env.local'], secrets: ['.env.local'], proposal: null } })).status, 200);
    const well = (await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: project, worktree: true, label: 'Went well' } })).json().uid as string;
    const its = async () => (await windows(ah)).find((w) => w.uid === well);
    const free = await until(async () => { const w = await its(); return w?.setup?.state === 'done' && w.status !== 'busy' && w; }, 40_000, 'it’s at its prompt');
    assert.ok(screen(free).includes(SECRET));
    await sleep(1500);
    await nowhere('once it went well', [await its()]);

    // The next ah knows them from the agent's words as this one did: it's the same request.
    stop();
    const gone = once(ah.proc, 'exit');
    ah.proc.kill('SIGKILL');
    await gone;
    const next = await ah.restart();
    Object.assign(ah, { port: next.port, proc: next.proc });
    again();
    const still = await until(async () => { const rows = await all(); return rows.length === 3 && (await asks(rows)).askId ? rows : null; }, 40_000, 'it asks still');
    assert.equal((await asks(still)).askId, asking.askId);
    await nowhere('after a restart', still);
  } finally {
    stop();
    await cleanup(ah);
  }
});

test('what an agent asks is in its own words, whatever its setup printed last and however wide the window is by now', { timeout: 180_000 }, async () => {
  const { ah, project } = await bed();
  const { nowhere, stop } = hears(ah);
  try {
    writeFileSync(join(ah.dir, 'bin', 'asks'), ASKS, { mode: 0o755 });
    writeFileSync(join(project, '.env.local'), `${'x'.repeat(9000)}${KEY}`);
    // One line, more of it than the window shows, with the secret at its end: under it the agent asks at once.
    const long = 'cat .env.local';
    const setups: [string, string, string][] = [
      ['asks', long, 'done'],
      ['asks', `${long}; false`, 'failed'],
      ['asks', 'printf %s "$(cat .env.local)"', 'done'],
      ['asks', `${long}; echo 'Overwrite notes.txt? (y/n)'`, 'done'],
      ['shell', long, 'done'],
      ['shell', `${long}; false`, 'failed'],
    ];
    const uids: string[] = [];
    for (const [preset, command] of setups) {
      assert.equal((await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command, files: ['.env.local'], secrets: ['.env.local'], proposal: null } })).status, 200);
      const made = await http(ah, 'POST', '/api/windows', { body: { preset, cwd: project, worktree: true, label: `Number ${uids.length}` } });
      assert.equal(made.status, 201, made.body);
      uids.push(made.json().uid);
    }
    const all = async () => { const rows = await windows(ah); return uids.map((uid) => rows.find((w) => w.uid === uid)); };
    const stands = async (rows: any[]) => rows.every((w, i) => w && w.setup?.state === setups[i][2] && (setups[i][0] === 'asks' ? w.status === 'waiting' : w.status !== 'busy'));
    let ids = '';
    // As it was, then narrower, wider than ever, and lower.
    for (const [x, y] of [[80, 24], [37, 24], [230, 60], [80, 9]]) {
      const when = `at ${x}x${y}`;
      if (ids) for (const w of await all()) ah.tmux('resize-window', '-t', w.id, '-x', String(x), '-y', String(y));
      const rows = await until(async () => { const r = await all(); return (await stands(r)) && r; }, 40_000, `they ask, ${when}`).catch(async (e) => assert.fail(`${e.message}: ${JSON.stringify((await all()).map((w) => [w?.status, w?.setup, w?.ask]))}`));
      await sleep(2500);
      for (const w of rows) assert.ok(inWindow(ah, w).includes(SECRET), `${when}: it stands in the window`);
      const now = await all();
      assert.deepEqual(now.map((w) => w.ask?.text ?? null), setups.map(([p]) => (p === 'asks' ? 'Overwrite notes.txt? (y/n)' : null)), when);
      assert.deepEqual(now.slice(4).map((w) => w.detail), [null, 'The setup of its checkout failed'], when);
      ids ||= now.map((w) => w.askId).join();
      assert.equal(now.map((w) => w.askId).join(), ids, `${when}: the same requests`);
      await nowhere(when, now);
    }
    // Their own commands since are theirs, however the setup ended.
    const shells = (await all()).slice(4);
    for (const w of shells) ah.tmux('send-keys', '-t', w.id, 'echo mine', 'Enter');
    await until(async () => (await all()).slice(4).every((w) => w.detail === '$ echo mine'), 10_000, 'what was entered there').catch(async (e) => assert.fail(`${e.message}: ${JSON.stringify((await all()).slice(4).map((w) => w.detail))}`));
    await nowhere('after a command of one’s own', await all());
  } finally {
    stop();
    await cleanup(ah);
  }
});

test('what an agent asks is there when its shell takes its line just as ah looks whether it did', { timeout: 90_000 }, async () => {
  const env = ['NODE_OPTIONS', 'LATE_LOOK'] as const;
  const saved = env.map((k) => process.env[k]);
  const looks = join(mkdtempSync(join(tmpdir(), 'ah-late-')), 'looks');
  process.env.NODE_OPTIONS = `--import ${fileURLToPath(new URL('./fixtures/late-look.mjs', import.meta.url))}`;
  process.env.LATE_LOOK = looks;
  const { ah, project } = await bed().finally(() => env.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i]))));
  try {
    writeFileSync(join(ah.dir, 'bin', 'asks'), ASKS, { mode: 0o755 });
    const uids: string[] = [];
    for (const command of ['cat .env.local', 'cat .env.local; false']) {
      assert.equal((await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command, files: ['.env.local'], secrets: ['.env.local'], proposal: null } })).status, 200);
      const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'asks', cwd: project, worktree: true } });
      assert.equal(made.status, 201, made.body);
      uids.push(made.json().uid);
    }
    const both = async () => { const rows = await windows(ah); return uids.map((uid) => rows.find((w) => w.uid === uid)); };
    await until(async () => (await both()).every((w) => w && ['done', 'failed'].includes(w.setup?.state)), 30_000, 'their setups are over');
    // The moment this is about has been, in both.
    assert.equal(readFileSync(looks, 'utf8'), 'taken\ntaken\n');
    for (const w of await both()) assert.ok(inWindow(ah, w).includes('Overwrite notes.txt? (y/n)'), 'it asks in its window');
    await until(async () => (await both()).every((w) => w.status === 'waiting' && w.ask?.text === 'Overwrite notes.txt? (y/n)'), 10_000, 'they ask').catch(async (e) => assert.fail(`${e.message}: ${JSON.stringify((await both()).map((w) => [w?.status, w?.setup?.state, w?.ask]))}`));
    for (const w of await both()) assert.ok(!JSON.stringify(w).includes(SECRET), 'and what its setup printed stays in the window');
  } finally {
    await cleanup(ah);
    rmSync(dirname(looks), { recursive: true, force: true });
  }
});

test('what a setup prints on a joined machine isn’t the hub’s either: not while it runs, nor once its window is closed', { timeout: 120_000 }, async () => {
  const h = await startHouse();
  let told = '';
  const stream = get({ host: '127.0.0.1', port: h.hub.port, path: '/api/events', headers: { host: `localhost:${h.hub.port}` } }, (r) => r.on('data', (d) => (told += d)).on('error', () => {})).on('error', () => {});
  const dir = join(h.hub.dir, 'state', 'ah');
  const inFiles = () => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && readFileSync(join(f.parentPath, f.name)).includes(SECRET)).map((f) => f.name);
  const kept = () => {
    const db = new DatabaseSync(join(dir, 'ah.db'), { readOnly: true, timeout: 5000 });
    try {
      return JSON.stringify(db.prepare('SELECT inventoryJson FROM "Host"').all());
    } finally {
      db.close();
    }
  };
  const nowhere = async (when: string) => {
    assert.ok(!JSON.stringify(await state(h.hub)).includes(SECRET), `${when}: the hub’s state`);
    assert.ok(!told.includes(SECRET), `${when}: its stream`);
    assert.deepEqual(inFiles(), [], `${when}: its files`);
  };
  try {
    writeFileSync(join(h.farProject, '.gitignore'), '.env*\n');
    git(h.farProject, 'add', '.');
    git(h.farProject, 'commit', '-qm', 'ignores');
    writeFileSync(join(h.farProject, '.env.local'), KEY);
    const db = new DatabaseSync(join(h.far.dir, 'state', 'ah', 'ah.db'), { timeout: 5000 });
    db.prepare('INSERT INTO "TrustedProject" (project, how, at) VALUES (?, ?, 1)').run(realpathSync(join(h.farProject, '.git')), 'yes');
    db.close();
    await h.restartFar();
    const put = await http(h.far, 'PUT', '/api/checkouts/setup', { body: { cwd: h.farProject, command: 'while sleep 0.2; do cat .env.local; done', files: ['.env.local'], secrets: ['.env.local'], proposal: null } });
    assert.equal(put.status, 200, put.body);
    const made = await http(h.far, 'POST', '/api/windows', { body: { preset: 'shell', cwd: h.farProject, worktree: true, label: 'Over there' } });
    assert.equal(made.status, 201, made.body);
    const on = async (ah: Ah) => (await state(ah)).windows.find((w: any) => w.uid === made.json().uid);
    const w = await until(async () => { const row = await on(h.far); return row && h.far.tmux('capture-pane', '-p', '-t', row.id).includes(SECRET) && row; }, 30_000, 'it runs there, and prints');
    await until(async () => (await on(h.hub))?.setup?.state === 'running' && kept().includes(made.json().uid), 20_000, 'the hub shows it, and keeps its row');
    await sleep(3000);
    await nowhere('while it runs');
    assert.equal((await on(h.hub)).detail, 'Setting up the checkout');
    h.far.tmux('kill-window', '-t', w.id);
    await until(async () => !(await on(h.hub)), 15_000, 'gone');
    await sleep(3000);
    await nowhere('once its window is closed');
  } finally {
    stream.destroy();
    await h.close();
  }
});

test('a setup runs once for its checkout: a restart runs nothing, also when it’s no longer agreed to', { timeout: 90_000 }, async () => {
  const { ah, project } = await bed();
  try {
    const out = join(ah.dir, 'ran');
    await set(ah, project, `echo "$PWD" >>'${out}'`);
    const one = await open(ah, project, 'Once');
    await up(one.row);
    await say(ah, one.uid, 'hello');
    const ran = () => readFileSync(out, 'utf8').trim().split('\n');
    assert.deepEqual(ran(), [one.root]);
    let uid = one.uid;
    for (const agreed of [true, false]) {
      if (!agreed) assert.equal((await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: null, files: [], secrets: [], proposal: null } })).status, 200);
      const again = await http(ah, 'POST', `/api/sessions/${uid}/relaunch`, { body: {} });
      assert.equal(again.status, 200, again.body);
      uid = again.json().uid;
      const back = await up(async () => (await windows(ah)).find((w) => w.uid === uid));
      assert.deepEqual([back.setup.state, back.setup.exit], ['done', 0], 'how its own went is still said');
      await until(async () => (await windows(ah)).find((w) => w.uid === uid)?.status !== 'busy', 20_000, 'at rest');
      await sleep(5500);
      assert.deepEqual(ran(), [one.root], agreed ? 'agreed to still' : 'taken back');
    }
  } finally {
    await cleanup(ah);
  }
});

test('a setup’s line is read as it was shown, whatever its shell makes of one typed there', { timeout: 120_000 }, async () => {
  const { ah, project } = await bed();
  try {
    const out = join(ah.dir, 'said');
    // "!" would be an earlier command of that shell's, and with it nothing would run.
    await set(ah, project, `sh -c 'printf "<%s>" "$@" >"$0"' '${out}' "it's" !! "!sh" '^a^b' '#no' "a\\\\b" '\\' && export FROM_SETUP=1 # don't`);
    const one = await open(ah, project, 'To the letter');
    const w = await up(one.row);
    assert.deepEqual([w.setup.state, readFileSync(out, 'utf8')], ['done', '<it\'s><!!><!sh><^a^b><#no><a\\b><\\>']);

    // What it asks is asked of you, also with an editor of its shell's own: ah answers nothing there.
    await set(ah, project, `${asksIn('Name? ')}; echo "[$x]" >'${out}'`);
    const two = await open(ah, project, 'Asks');
    const asks = await setting(two.row);
    await sleep(7000);
    assert.equal((await two.row()).setup.state, 'running');
    ah.tmux('send-keys', '-t', asks.id, 'orbit', 'Enter');
    assert.deepEqual([(await up(two.row)).setup.state, readFileSync(out, 'utf8')], ['done', '[orbit]\n']);

    // What it leaves running in the background ends with its session.
    await set(ah, project, `sh -c 'echo $$ >"$0"; exec sleep 555' '${out}' &`);
    const three = await open(ah, project, 'Serves');
    assert.equal((await up(three.row)).setup.state, 'done');
    const pid = Number(readFileSync(out, 'utf8'));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    assert.ok(alive());
    assert.equal((await http(ah, 'POST', `/api/sessions/${three.uid}/terminate`)).status, 200);
    await until(() => !alive(), 5000, 'its server ended with it');

    const refused = await http(ah, 'PUT', '/api/checkouts/setup', { body: { cwd: project, command: 'pnpm install \\', files: [], secrets: [], proposal: null } });
    assert.ok(refused.status >= 400 && /ends in a backslash/.test(refused.body), refused.body);
  } finally {
    await cleanup(ah);
  }
});
