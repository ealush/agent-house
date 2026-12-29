import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { echoAgent, startAh, cleanup, http, until } from './helpers.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

test('checkouts end-to-end: automatic isolation, exclusive ownership, overlap, merge-tree check, GC and resume recreation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const agent = echoAgent(dir, 'fake-agent');
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [
      { id: 'fake-agent', name: 'Fake Agent', command: agent, resume: agent, resumeId: agent, match: '^fake-agent$' },
      { id: 'shell', name: 'Shell', command: '' },
    ],
  }, dir);
  try {
    const repo = join(ah.dir, 'files', 'demo-repo');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 't@t');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'app.ts'), 'export const v = 1;\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');

    // /api/dir reports git + hasHead for the repo
    const dirInfo = await http(ah, 'GET', `/api/dir?path=${encodeURIComponent(repo)}`);
    assert.equal(dirInfo.status, 200);
    assert.equal(dirInfo.json().git, true);
    assert.equal(dirInfo.json().hasHead, true);

    // 1. Launching two coding agents in the repo without specifying `worktree` auto-isolates both
    const a1 = await http(ah, 'POST', '/api/windows', { body: { preset: 'fake-agent', cwd: repo, label: 'Auth' } });
    assert.equal(a1.status, 201, a1.body);
    const out1 = a1.json();
    assert.ok(out1.checkoutId && out1.worktree && out1.branch, a1.body);

    const a2 = await http(ah, 'POST', '/api/windows', { body: { preset: 'fake-agent', cwd: repo, label: 'Voice' } });
    assert.equal(a2.status, 201, a2.body);
    const out2 = a2.json();
    assert.ok(out2.checkoutId && out2.worktree && out2.worktree !== out1.worktree, a2.body);

    // Wait for both sessions to appear in state
    await until(async () => {
      const s = (await http(ah, 'GET', '/api/state')).json();
      return s.windows.some((w: { uid: string }) => w.uid === out1.uid) && s.windows.some((w: { uid: string }) => w.uid === out2.uid);
    }, 10000, 'both isolated sessions live');

    // 2. The main checkout is shared (worktree: false): a second writer there is let in, and listed.
    const m1 = await http(ah, 'POST', '/api/windows', { body: { preset: 'fake-agent', cwd: repo, label: 'Main1', worktree: false } });
    assert.equal(m1.status, 201, m1.body);
    await until(async () => (await http(ah, 'GET', '/api/state')).json().windows.some((w: { uid: string }) => w.uid === m1.json().uid), 10000, 'main session live');
    const m2 = await http(ah, 'POST', '/api/windows', { body: { preset: 'fake-agent', cwd: repo, label: 'Main2', worktree: false } });
    assert.equal(m2.status, 201, m2.body);

    // A worktree has one writer: a new launch into a1's is refused with who owns it.
    const intruder = await http(ah, 'POST', '/api/windows', { body: { preset: 'fake-agent', cwd: out1.worktree, label: 'Intruder', worktree: false } });
    assert.equal(intruder.status, 409, intruder.body);
    assert.equal(intruder.json().code, 'checkout_owned');

    // A plain shell observer in an owned worktree is allowed
    const sh = await http(ah, 'POST', '/api/windows', { body: { preset: 'shell', cwd: out1.worktree, label: 'Inspect' } });
    assert.equal(sh.status, 201, sh.body);

    // 3. Pairwise overlap detection + non-destructive merge-tree compatibility check
    writeFileSync(join(out1.worktree, 'app.ts'), 'export const v = 2;\n');
    git(out1.worktree, 'add', 'app.ts');
    git(out1.worktree, 'commit', '-qm', 'auth change');

    writeFileSync(join(out2.worktree, 'app.ts'), 'export const v = 3;\n');
    git(out2.worktree, 'add', 'app.ts');
    git(out2.worktree, 'commit', '-qm', 'voice change');

    const list = await http(ah, 'GET', `/api/checkouts?repo=${encodeURIComponent(repo)}`);
    assert.equal(list.status, 200, list.body);
    const overview = list.json();
    assert.equal(overview.repositories.length, 1);
    assert.equal(overview.repositories[0].overlapCount, 1);
    const c1 = overview.checkouts.find((c: { id: string }) => c.id === out1.checkoutId);
    assert.ok(c1.ports && c1.ports.start >= 41000);
    assert.equal(c1.overlaps.length, 1);
    assert.deepEqual(c1.overlaps[0].files, ['app.ts']);

    // Check clean merge against trunk first
    const cleanCheck = await http(ah, 'POST', `/api/checkouts/${out1.checkoutId}/check`, { body: {} });
    assert.equal(cleanCheck.status, 200, cleanCheck.body);
    assert.equal(cleanCheck.json().integration.clean, true);

    // Pin toggle works
    const pinned = await http(ah, 'POST', `/api/checkouts/${out1.checkoutId}/pin`, { body: { pinned: true } });
    assert.equal(pinned.status, 200, pinned.body);
    assert.equal(pinned.json().pinned, true);
    const unpinned = await http(ah, 'POST', `/api/checkouts/${out1.checkoutId}/pin`, { body: { pinned: false } });
    assert.equal(unpinned.status, 200);
    assert.equal(unpinned.json().pinned, false);

    // 4. End session a1, remove its worktree checkout (preserving branch), then resume recreates it!
    const term = await http(ah, 'POST', `/api/sessions/${out1.uid}/terminate`);
    assert.equal(term.status, 200, `terminate failed: ${term.body}`);
    await until(async () => !(await http(ah, 'GET', '/api/state')).json().windows.some((w: { uid: string }) => w.uid === out1.uid), 10000, 'a1 ended');

    const shTerm = await http(ah, 'POST', `/api/sessions/${sh.json().uid}/terminate`);
    assert.equal(shTerm.status, 200, shTerm.body);
    await until(async () => !(await http(ah, 'GET', '/api/state')).json().windows.some((w: { uid: string }) => w.uid === sh.json().uid), 10000, 'shell ended');
    const removed = await http(ah, 'DELETE', `/api/checkouts/${out1.checkoutId}`);
    assert.equal(removed.status, 200, `remove failed: ${removed.body}`);
    assert.equal(existsSync(out1.worktree), false, 'worktree removed on disk');

    // Resuming a1 recreates its worktree at the exact original path instead of falling back to ~
    const resumed = await http(ah, 'POST', `/api/sessions/${out1.uid}/resume`);
    assert.equal(resumed.status, 201, resumed.body);
    assert.equal(existsSync(out1.worktree), true, 'resume recreated the worktree');
    assert.equal(existsSync(join(out1.worktree, 'app.ts')), true);

    // Dry-run GC endpoint works
    const gcDry = await http(ah, 'POST', '/api/checkouts/gc', { body: { dryRun: true } });
    assert.equal(gcDry.status, 200, gcDry.body);
    assert.equal(gcDry.json().dryRun, true);
  } finally {
    await cleanup(ah);
  }
});

// The suite runs in a checkout of the developer's own repository, which may have dozens of worktrees.
test('a test’s ah knows no repository of the machine it runs on', async () => {
  const ah = await startAh({ auth: { mode: 'off' } });
  try {
    const { windows } = (await http(ah, 'GET', '/api/state')).json();
    assert.ok(windows.length > 0, 'the bed has a window of its own');
    const overview = await http(ah, 'GET', '/api/checkouts');
    assert.equal(overview.status, 200, overview.body);
    assert.deepEqual(overview.json().repositories, []);
  } finally {
    await cleanup(ah);
  }
});

test('an agent in a checkout is started with its own ports, and with the port ah answers on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const agent = join(dir, 'env-agent');
  // What it's started with is what counts: launch lays its own variables over the checkout's.
  writeFileSync(agent, `#!/bin/sh\nenv > "${dir}/$AH_WORKSPACE_ID.part" && mv "${dir}/$AH_WORKSPACE_ID.part" "${dir}/$AH_WORKSPACE_ID.env"\nexec sleep 600\n`, { mode: 0o755 });
  const ah = await startAh({
    auth: { mode: 'off' },
    presets: [{ id: 'env-agent', name: 'Env Agent', command: agent }],
    checkouts: { portRange: [43100, 43199], portsPerCheckout: 4 },
  }, dir);
  try {
    const repo = join(ah.dir, 'files', 'ports-repo');
    mkdirSync(join(repo, '.ah'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 't@t');
    git(repo, 'config', 'user.name', 't');
    // `${AH_PORT}` is what a repository's file has said until now: it goes on meaning the checkout's first port.
    writeFileSync(join(repo, '.ah', 'workspace.json'), JSON.stringify({ env: { OLD_WAY: '${AH_PORT}-${AH_PORT_END}', NEW_WAY: '${AH_DEV_PORT}-${AH_DEV_PORT_END}' } }));
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');

    for (const [label, first] of [['One', 43100], ['Two', 43104]] as const) {
      const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'env-agent', cwd: repo, label } });
      assert.equal(made.status, 201, made.body);
      const view = (await http(ah, 'GET', `/api/checkouts?repo=${encodeURIComponent(repo)}`)).json();
      const own = view.checkouts.find((c: { id: string }) => c.id === made.json().checkoutId);
      assert.deepEqual(own.ports, { start: first, end: first + 3 });
      const file = join(dir, `${own.id}.env`);
      await until(() => existsSync(file), 10000, `${label}'s environment`);
      const env = Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
      assert.deepEqual([env.AH_DEV_PORT, env.AH_DEV_PORT_END], [String(first), String(first + 3)], 'its own ports');
      assert.equal(env.AH_PORT, String(ah.port), "ah's own port, which its `ah` commands need");
      assert.equal(env.AH_PORT_END, undefined, "no end to a block that doesn't begin at AH_PORT");
      assert.deepEqual([env.OLD_WAY, env.NEW_WAY], [`${first}-${first + 3}`, `${first}-${first + 3}`]);
    }
  } finally {
    await cleanup(ah);
  }
});

test('an agent started in a folder of the project starts in that folder of its own checkout, and comes back to it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const agent = echoAgent(dir, 'fake-agent');
  const ah = await startAh({
    auth: { mode: 'off' },
    presets: [{ id: 'fake-agent', name: 'Fake Agent', command: agent, resume: agent, resumeId: agent, match: '^fake-agent$' }],
  }, dir);
  try {
    const repo = join(ah.dir, 'files', 'mono');
    const app = join(repo, 'packages', 'app');
    mkdirSync(app, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 't@t');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(app, 'app.ts'), 'export const v = 1;\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
    const windowOf = async (uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
    const start = async (cwd: string, label: string) => {
      const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'fake-agent', cwd, label } });
      assert.equal(made.status, 201, made.body);
      await until(async () => !!(await windowOf(made.json().uid)), 10000, `${label} live`);
      return made.json();
    };

    const out = await start(app, 'App');
    assert.ok(out.worktree && !out.worktree.includes('packages'), 'the checkout is the whole project');
    assert.equal((await windowOf(out.uid)).cwd, join(out.worktree, 'packages', 'app'));

    // Not in any commit, so not in the checkout: the nearest folder above it that is.
    mkdirSync(join(app, 'drafts', 'new'), { recursive: true });
    const draft = await start(join(app, 'drafts', 'new'), 'Draft');
    assert.equal((await windowOf(draft.uid)).cwd, join(draft.worktree, 'packages', 'app'));

    // Its checkout cleaned up: resumed, the whole of it is back where it was, and the session in its folder.
    assert.equal((await http(ah, 'POST', `/api/sessions/${out.uid}/terminate`)).status, 200);
    await until(async () => !(await windowOf(out.uid)), 10000, 'ended');
    // Its window is gone a moment before its shell and agent are; till they are, their folder isn't removed.
    let removed = await http(ah, 'DELETE', `/api/checkouts/${out.checkoutId}`);
    await until(async () => {
      if (removed.status === 409 && removed.json().code === 'checkout_busy') removed = await http(ah, 'DELETE', `/api/checkouts/${out.checkoutId}`);
      return removed.status !== 409;
    }, 10000, 'its shell and agent gone');
    assert.equal(removed.status, 200, removed.body);
    assert.equal(existsSync(out.worktree), false);
    const resumed = await http(ah, 'POST', `/api/sessions/${out.uid}/resume`);
    assert.equal(resumed.status, 201, resumed.body);
    assert.ok(existsSync(join(out.worktree, '.git')), 'the checkout is back at its own path');
    assert.ok(existsSync(join(out.worktree, 'packages', 'app', 'app.ts')));
    await until(async () => !!(await windowOf(out.uid)), 10000, 'resumed');
    assert.equal((await windowOf(out.uid)).cwd, join(out.worktree, 'packages', 'app'));
  } finally {
    await cleanup(ah);
  }
});
