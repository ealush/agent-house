import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sqliteAdapter } from './sqliteAdapter.ts';
import { PrismaClient } from '../generated/prisma/client.ts';
import {
  CheckoutError,
  allocatePortBlock,
  classifyLifecycle,
  computeOverlaps,
  evaluateOwnership,
  interpolateWorkspaceEnv,
  planReclamation,
  shouldAutoIsolate,
  summarizeStorage,
  type LifecycleFacts,
} from './checkouts/model.ts';
import { DEFAULT_CHECKOUTS, type CheckoutsConfig } from './checkouts/settings.ts';
import { CheckoutsService, type LiveSessionFact, type SessionRecordFact } from './checkouts/service.ts';
import { noteSetupDue } from './copied.ts';
import { sameFolderIn } from './git.ts';
import { Unanswered } from './unanswered.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function makeRepo(parent: string, name = 'repo'): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  writeFileSync(join(dir, 'shared.txt'), 'line 1\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

async function makeDb(dir: string): Promise<PrismaClient> {
  const db = new PrismaClient({ adapter: sqliteAdapter(join(dir, 'test.db')) });
  await db.$executeRawUnsafe(`
    CREATE TABLE "Checkout" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "repoRoot" TEXT NOT NULL,
      "path" TEXT NOT NULL,
      "kind" TEXT NOT NULL DEFAULT 'worktree',
      "managed" BOOLEAN NOT NULL DEFAULT false,
      "branch" TEXT,
      "baseSha" TEXT NOT NULL DEFAULT '',
      "baseBranch" TEXT NOT NULL DEFAULT '',
      "ownerUid" TEXT,
      "lifecycle" TEXT NOT NULL DEFAULT 'active',
      "pinned" BOOLEAN NOT NULL DEFAULT false,
      "portStart" INTEGER,
      "portEnd" INTEGER,
      "tempDir" TEXT,
      "statusJson" TEXT NOT NULL DEFAULT '{}',
      "createdAt" INTEGER NOT NULL DEFAULT 0,
      "lastActivityAt" INTEGER NOT NULL DEFAULT 0,
      "archivedAt" INTEGER,
      "reclaimedAt" INTEGER
    );
  `);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX "Checkout_path_key" ON "Checkout"("path");`);
  return db;
}

// ---------- pure functional core tests

test('shouldAutoIsolate enforces automatic isolation defaults and safe opt-outs', () => {
  const cfg = { autoIsolate: true };
  const agent = { id: 'claude', command: 'claude' };
  const shell = { id: 'shell', command: '' };

  assert.deepEqual(shouldAutoIsolate({ config: cfg, preset: agent, isGitRepo: true, hasHead: true, creatingDir: false, resumingInPlace: false }), { isolate: true });
  assert.deepEqual(shouldAutoIsolate({ config: cfg, preset: shell, isGitRepo: true, hasHead: true, creatingDir: false, resumingInPlace: false }), { isolate: false, reason: 'shell' });
  assert.deepEqual(shouldAutoIsolate({ config: cfg, preset: agent, isGitRepo: false, hasHead: false, creatingDir: false, resumingInPlace: false }), { isolate: false, reason: 'not_git' });
  assert.deepEqual(shouldAutoIsolate({ config: cfg, preset: agent, isGitRepo: true, hasHead: false, creatingDir: false, resumingInPlace: false }), { isolate: false, reason: 'unborn_repo' });
  assert.deepEqual(shouldAutoIsolate({ config: cfg, preset: agent, isGitRepo: true, hasHead: true, creatingDir: true, resumingInPlace: false }), { isolate: false, reason: 'creating_dir' });
  assert.deepEqual(shouldAutoIsolate({ config: cfg, preset: agent, isGitRepo: true, hasHead: true, creatingDir: false, resumingInPlace: true }), { isolate: false, reason: 'resuming' });
  assert.deepEqual(shouldAutoIsolate({ config: cfg, preset: agent, isGitRepo: true, hasHead: true, creatingDir: false, resumingInPlace: false, explicitWorktree: false }), { isolate: false, reason: 'explicit_opt_out' });
  assert.deepEqual(shouldAutoIsolate({ config: { autoIsolate: false }, preset: agent, isGitRepo: true, hasHead: true, creatingDir: false, resumingInPlace: false }), { isolate: false, reason: 'disabled' });
});

test('evaluateOwnership enforces single active writer and allows stale owner takeover', () => {
  const live = new Set(['u1']);
  assert.deepEqual(evaluateOwnership(null, 'u2', live), { ok: true, staleOwner: null });
  assert.deepEqual(evaluateOwnership('u1', 'u1', live), { ok: true, staleOwner: null });
  assert.deepEqual(evaluateOwnership('u1', 'u2', live), { ok: false, ownerUid: 'u1' });
  assert.deepEqual(evaluateOwnership('dead', 'u2', live), { ok: true, staleOwner: 'dead' });
});

test('classifyLifecycle and planReclamation protect active, dirty, pinned, main and found-on-disk checkouts even under disk pressure', () => {
  const now = 1_700_000_000;
  const policy: CheckoutsConfig = { ...DEFAULT_CHECKOUTS, mergedRetentionHours: 24, unmergedRetentionDays: 7, minFreeBytes: 1000, diskBudgetBytes: 1900 };

  const base: Omit<LifecycleFacts, 'id'> = {
    kind: 'worktree',
    managed: true,
    exists: true,
    pinned: false,
    hasActiveOwner: false,
    hasLiveProcess: false,
    hasResumableSession: false,
    dirty: 0,
    merged: false,
    lastActivityAt: now - 3600,
    sizeBytes: 300,
  };

  const rows: LifecycleFacts[] = [
    { ...base, id: 'main', kind: 'main' },
    { ...base, id: 'active', hasActiveOwner: true },
    { ...base, id: 'pinned', pinned: true, merged: true, lastActivityAt: now - 10 * 86400 },
    { ...base, id: 'dirty', dirty: 2, merged: true, lastActivityAt: now - 10 * 86400 },
    { ...base, id: 'merged-old', merged: true, lastActivityAt: now - 25 * 3600 },
    { ...base, id: 'unmerged-recent', merged: false, lastActivityAt: now - 2 * 3600 },
    { ...base, id: 'unmerged-older', merged: false, lastActivityAt: now - 48 * 3600 },
    // Never automatic: a worktree ah didn't make, however old and merged.
    { ...base, id: 'adopted', managed: false, merged: true, lastActivityAt: now - 30 * 86400 },
    // Pressure skips these, though each is older than unmerged-older:
    { ...base, id: 'resumable', hasResumableSession: true, lastActivityAt: now - 60 * 3600 },
    { ...base, id: 'unmeasured', sizeBytes: null, lastActivityAt: now - 72 * 3600 },
    { ...base, id: 'fresh', lastActivityAt: now - 600 },
  ];

  const classified = rows.map((r) => ({ ...r, classification: classifyLifecycle(r, policy, now) }));
  const byId = new Map(classified.map((c) => [c.id, c.classification]));
  assert.equal(byId.get('main')!.eligibleUnderPressure, false);
  assert.equal(byId.get('active')!.eligibleUnderPressure, false);
  assert.equal(byId.get('pinned')!.eligibleUnderPressure, false);
  assert.equal(byId.get('dirty')!.eligibleUnderPressure, false);
  assert.equal(byId.get('merged-old')!.eligibleNow, true);
  assert.equal(byId.get('unmerged-recent')!.eligibleNow, false);
  assert.equal(byId.get('unmerged-recent')!.eligibleUnderPressure, true);
  assert.equal(byId.get('adopted')!.eligibleNow, false);
  assert.equal(byId.get('adopted')!.eligibleUnderPressure, false);
  assert.equal(byId.get('adopted')!.reason, 'adopted');
  assert.equal(byId.get('resumable')!.eligibleUnderPressure, false);
  assert.equal(byId.get('fresh')!.eligibleUnderPressure, false);

  // Under low free disk (500 < 1000): merged-old goes by policy, then unmerged-older (oldest-first) by pressure.
  const plan = planReclamation(classified, policy, 500);
  assert.equal(plan.underPressure, true);
  assert.deepEqual(plan.candidates.map((c) => [c.id, c.reason]), [
    ['merged-old', 'policy'],
    ['unmerged-older', 'pressure'],
  ]);
  assert.equal(plan.reclaimableCount, 2);
  const storage = summarizeStorage(classified, plan, policy, 500);
  assert.equal(storage.activeBytes, 300);
  assert.equal(storage.reclaimableBytes, 600);

  // Expired resumable conversations still go on their timer: resume recreates the checkout.
  const expired = classifyLifecycle({ ...base, id: 'r', hasResumableSession: true, lastActivityAt: now - 8 * 86400 }, policy, now);
  assert.equal(expired.eligibleNow, true);
});

test('computeOverlaps detects pairwise changed files within a repo only', () => {
  const overlaps = computeOverlaps([
    { id: 'c1', repoRoot: '/r1', branch: 'ah/a', ownerUid: 'u1', ownerTitle: 'Auth', lifecycle: 'active', changedFiles: ['src/auth.ts', 'src/index.ts'] },
    { id: 'c2', repoRoot: '/r1', branch: 'ah/b', ownerUid: 'u2', ownerTitle: 'Voice', lifecycle: 'active', changedFiles: ['src/index.ts', 'src/voice.ts'] },
    { id: 'c3', repoRoot: '/r2', branch: 'ah/c', ownerUid: 'u3', ownerTitle: 'Other', lifecycle: 'active', changedFiles: ['src/index.ts'] },
    { id: 'c4', repoRoot: '/r1', branch: 'ah/old', ownerUid: null, ownerTitle: null, lifecycle: 'reclaimed', changedFiles: ['src/index.ts'] },
  ]);
  assert.deepEqual(overlaps.get('c1'), [{ checkoutId: 'c2', branch: 'ah/b', ownerUid: 'u2', ownerTitle: 'Voice', files: ['src/index.ts'] }]);
  assert.deepEqual(overlaps.get('c2'), [{ checkoutId: 'c1', branch: 'ah/a', ownerUid: 'u1', ownerTitle: 'Auth', files: ['src/index.ts'] }]);
  assert.deepEqual(overlaps.get('c3'), []);
  assert.deepEqual(overlaps.get('c4'), []);
});

test('allocatePortBlock and interpolateWorkspaceEnv behave deterministically', () => {
  const cfg = { portRange: [41000, 41007] as [number, number], portsPerCheckout: 4 };
  const p1 = allocatePortBlock([], cfg);
  assert.deepEqual(p1, { portStart: 41000, portEnd: 41003 });
  const p2 = allocatePortBlock([p1!], cfg);
  assert.deepEqual(p2, { portStart: 41004, portEnd: 41007 });
  assert.equal(allocatePortBlock([p1!, p2!], cfg), null);

  assert.deepEqual(
    interpolateWorkspaceEnv({ PORT: '${AH_DEV_PORT}', CACHE_DIR: '${AH_TEMP_DIR}/build', 'bad-key': 'x' }, { AH_DEV_PORT: '41000', AH_TEMP_DIR: '/tmp/ck-1' }),
    { PORT: '41000', CACHE_DIR: '/tmp/ck-1/build' },
  );
  // The names the ports had: a file written with them still gets the ports.
  assert.deepEqual(
    interpolateWorkspaceEnv({ PORT: '${AH_PORT}', LAST: '${AH_PORT_END}' }, { AH_DEV_PORT: '41000', AH_DEV_PORT_END: '41003' }),
    { PORT: '41000', LAST: '41003' },
  );
  // A repository can't reach into what the agent's shell runs or loads, nor ah's own variables.
  assert.deepEqual(
    interpolateWorkspaceEnv({ PATH: '/evil', LD_PRELOAD: '/evil.so', NODE_OPTIONS: '--require x', GIT_DIR: '/x', AH_PORT: '1', APP: 'ok' }, {}),
    { APP: 'ok' },
  );
});

// ---------- CheckoutsService integration (real SQLite + real Git repos)

test('CheckoutsService: auto-isolation, rollback, exclusive ownership, overlaps, merge-tree, GC and resume recreation', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'ah-checkouts-svc-'));
  const repo = makeRepo(parent, 'proj');
  mkdirSync(join(repo, '.ah'), { recursive: true });
  writeFileSync(join(repo, '.ah', 'workspace.json'), JSON.stringify({ env: { APP_PORT: '${AH_PORT}', WORK_ID: '${AH_WORKSPACE_ID}' } }));
  git(repo, 'add', '.ah/workspace.json');
  git(repo, 'commit', '-qm', 'add workspace manifest');

  const db = await makeDb(parent);
  let nowSec = Math.floor(Date.now() / 1000) + 60;
  let live: LiveSessionFact[] = [];
  let records: SessionRecordFact[] = [];
  let cfg: CheckoutsConfig = { ...DEFAULT_CHECKOUTS, minFreeBytes: null, mergedRetentionHours: 24, unmergedRetentionDays: 7 };

  const svc = new CheckoutsService(db, {
    config: () => cfg,
    tempRoot: join(parent, 'tmp'),
    liveWindows: async () => live,
    records: () => records,
    changed: () => {},
    now: () => nowSec,
  });

  try {
    const claude = { id: 'claude', command: 'claude' };
    const shell = { id: 'shell', command: '' };

    // 1. Automatic isolation + runtime port & manifest env allocation
    const acq1 = await svc.acquireForLaunch({ uid: 'u1', preset: claude, cwd: repo, name: 'Auth' });
    assert.ok(acq1.checkoutId && acq1.worktree && existsSync(acq1.worktree.path));
    assert.equal(acq1.ports?.start, 41000);
    assert.equal(acq1.env.AH_DEV_PORT, '41000');
    assert.equal(acq1.env.AH_PORT, undefined, "ah's own port is launch's to say");
    assert.equal(acq1.env.APP_PORT, '41000');
    assert.equal(acq1.env.WORK_ID, acq1.checkoutId);
    assert.ok(existsSync(acq1.env.AH_TEMP_DIR));

    live.push({ uid: 'u1', id: '@1', name: 'Auth', title: 'Auth', agent: 'claude', status: 'idle', cwd: acq1.cwd });
    records.push({ id: 'u1', title: 'Auth', harness: 'claude', harnessId: 'conv-1', cwd: acq1.cwd, lifecycle: 'live', lastActivityAt: nowSec, worktree: acq1.worktree });

    // 2. Rollback on failed launch cleans up worktree, tempDir, and DB row immediately
    const acqFail = await svc.acquireForLaunch({ uid: 'u-fail', preset: claude, cwd: repo, name: 'Broken' });
    assert.ok(existsSync(acqFail.cwd));
    await acqFail.rollback();
    assert.equal(existsSync(acqFail.cwd), false, 'worktree removed on rollback');
    assert.equal(existsSync(acqFail.env.AH_TEMP_DIR), false, 'tempDir removed on rollback');
    await assert.rejects(svc.get(acqFail.checkoutId!), CheckoutError);

    // 3. Second parallel agent gets its own worktree and disjoint port block
    const acq2 = await svc.acquireForLaunch({ uid: 'u2', preset: claude, cwd: repo, name: 'Voice' });
    assert.ok(acq2.worktree && acq2.worktree.path !== acq1.worktree.path);
    assert.equal(acq2.ports?.start, 41004);
    live.push({ uid: 'u2', id: '@2', name: 'Voice', title: 'Voice', agent: 'claude', status: 'idle', cwd: acq2.cwd });
    records.push({ id: 'u2', title: 'Voice', harness: 'claude', harnessId: 'conv-2', cwd: acq2.cwd, lifecycle: 'live', lastActivityAt: nowSec, worktree: acq2.worktree });

    // 4. The main checkout is shared: writers there are tracked, never refused, and never own it.
    const mainAcq = await svc.acquireForLaunch({ uid: 'u-main', preset: claude, cwd: repo, name: 'MainWork', explicitWorktree: false });
    assert.equal(mainAcq.cwd, repo);
    live.push({ uid: 'u-main', id: '@3', name: 'MainWork', title: 'MainWork', agent: 'claude', status: 'idle', cwd: repo });
    records.push({ id: 'u-main', title: 'MainWork', harness: 'claude', cwd: repo, lifecycle: 'live', lastActivityAt: nowSec });
    const mainAcq2 = await svc.acquireForLaunch({ uid: 'u-main-2', preset: claude, cwd: repo, name: 'Second', explicitWorktree: false });
    assert.equal(mainAcq2.cwd, repo);
    assert.equal(mainAcq2.checkoutId, mainAcq.checkoutId);
    await svc.reconcile();
    const mainView = (await svc.list(repo)).checkouts.find((c) => c.kind === 'main')!;
    assert.equal(mainView.owner, null);
    assert.equal(mainView.lifecycle, 'active');
    assert.ok(mainView.liveSessions.some((w) => w.uid === 'u-main'));

    // A worktree has one writer: a second new launch into acq1's is refused…
    await assert.rejects(
      svc.acquireForLaunch({ uid: 'u-intruder', preset: claude, cwd: acq1.cwd, name: 'Intruder', explicitWorktree: false }),
      (err: unknown) => err instanceof CheckoutError && err.status === 409 && err.code === 'checkout_owned',
    );
    // …but a conversation continued in another agent stays in it, and so does a resume (recovery).
    const cont = await svc.acquireForLaunch({ uid: 'u-cont', preset: claude, cwd: acq1.cwd, name: 'Continued', explicitWorktree: false, continuation: true });
    assert.equal(cont.cwd, acq1.cwd);
    const res2 = await svc.ensureForResume({ uid: 'u-other', preset: claude, cwd: acq1.cwd });
    assert.equal(res2.cwd, acq1.cwd);
    assert.equal((await svc.get(acq1.checkoutId!)).owner?.uid, 'u1', 'sharing leaves the owner');

    // A claim whose window isn't listed yet still holds the worktree (it is starting).
    const starting = await svc.acquireForLaunch({ uid: 'u-starting', preset: claude, cwd: repo, name: 'Starting' });
    await assert.rejects(
      svc.acquireForLaunch({ uid: 'u-race', preset: claude, cwd: starting.cwd, name: 'Race', explicitWorktree: false }),
      (err: unknown) => err instanceof CheckoutError && err.code === 'checkout_owned',
    );
    await starting.rollback();

    // Plain shell (observer) is allowed in an owned checkout without stealing ownership
    const shellAcq = await svc.acquireForLaunch({ uid: 'u-sh', preset: shell, cwd: acq1.cwd, name: 'shell' });
    assert.equal(shellAcq.cwd, acq1.cwd);

    // Asked outright for a worktree of a folder that isn't a repository: refused, as before Checkouts.
    const plain = join(parent, 'plain');
    mkdirSync(plain);
    await assert.rejects(svc.acquireForLaunch({ uid: 'u-plain', preset: claude, cwd: plain, name: 'Plain', explicitWorktree: true }));

    // 5. Overlap detection + non-destructive merge-tree conflict check
    writeFileSync(join(acq1.cwd, 'shared.txt'), 'auth change\n');
    git(acq1.cwd, 'add', 'shared.txt');
    git(acq1.cwd, 'commit', '-qm', 'auth edit');

    writeFileSync(join(acq2.cwd, 'shared.txt'), 'voice change\n');
    git(acq2.cwd, 'add', 'shared.txt');
    git(acq2.cwd, 'commit', '-qm', 'voice edit');

    const overview = await svc.list(repo);
    assert.equal(overview.repositories.length, 1);
    assert.equal(overview.repositories[0].overlapCount, 1);
    const v1 = overview.checkouts.find((c) => c.id === acq1.checkoutId)!;
    assert.equal(v1.overlaps.length, 1);
    assert.deepEqual(v1.overlaps[0].files, ['shared.txt']);

    // Advance main with a conflicting edit to shared.txt, then check integration of acq1
    writeFileSync(join(repo, 'shared.txt'), 'main change\n');
    git(repo, 'add', 'shared.txt');
    git(repo, 'commit', '-qm', 'main edit');

    const checked = await svc.checkIntegration(acq1.checkoutId!);
    assert.equal(checked.integration?.clean, false);
    assert.deepEqual(checked.integration?.conflicts, ['shared.txt']);

    // 6. Automatic GC: active & dirty are protected; clean expired worktree is reclaimed while keeping its branch
    // An empty one ah made (no commits) goes too, with its branch; one made by hand never does.
    const empty = await svc.acquireForLaunch({ uid: 'u-empty', preset: claude, cwd: repo, name: 'Empty' });
    const byHand = join(parent, '.worktrees', 'proj', 'by-hand');
    git(repo, 'worktree', 'add', '-q', '-b', 'by-hand', byHand);
    // End every session; leave acq2 dirty, acq1 clean.
    live = [];
    records = records.map((r) => ({ ...r, lifecycle: 'ended' }));
    for (const uid of ['u1', 'u2', 'u-empty']) await svc.releaseOwner(uid);
    writeFileSync(join(acq2.cwd, 'uncommitted.txt'), 'keep me\n');
    const found = (await svc.list(repo)).checkouts.find((c) => c.path === byHand)!;
    assert.equal(found.managed, false);
    assert.equal(found.branch, 'by-hand');

    // Advance clock past unmergedRetentionDays (8 days)
    nowSec += 8 * 86400;
    const dry = await svc.runGc({ dryRun: true });
    assert.deepEqual(dry.reclaimed.map((r) => r.id).sort(), [acq1.checkoutId, empty.checkoutId].sort());
    assert.equal(existsSync(acq1.cwd), true, 'dryRun touches nothing');

    const gc = await svc.runGc();
    assert.deepEqual(gc.reclaimed.map((r) => r.id).sort(), [acq1.checkoutId, empty.checkoutId].sort());
    assert.equal(existsSync(acq1.cwd), false, 'clean expired worktree reclaimed');
    assert.equal(existsSync(acq2.cwd), true, 'dirty worktree preserved by GC');
    assert.equal(existsSync(byHand), true, 'a worktree ah did not make is never reclaimed');
    assert.equal(git(repo, 'branch', '--list', empty.worktree!.branch).trim(), '', 'an unused ah/* branch goes with its checkout');
    assert.notEqual(git(repo, 'branch', '--list', acq1.worktree.branch).trim(), '', 'a branch with work stays');

    // 7. Resume after reclamation recreates the worktree at its original path from its preserved branch
    const resumed = await svc.ensureForResume({ uid: 'u1', preset: claude, cwd: acq1.cwd, worktreeMeta: acq1.worktree });
    assert.equal(resumed.recreated, true);
    assert.equal(resumed.cwd, acq1.cwd);
    assert.equal(existsSync(join(acq1.cwd, 'shared.txt')), true);
  } finally {
    await db.$disconnect();
    rmSync(parent, { recursive: true, force: true });
  }
});

test('a folder of a project is the same folder in its worktree, never one outside it', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'ah-checkouts-folder-'));
  try {
    const repo = makeRepo(parent, 'proj');
    mkdirSync(join(repo, 'packages', 'app'), { recursive: true });
    mkdirSync(join(repo, 'was-a-link'));
    mkdirSync(join(parent, 'elsewhere'));
    writeFileSync(join(repo, 'packages', 'app', 'a.txt'), 'a\n');
    symlinkSync(join(parent, 'elsewhere'), join(repo, 'packages', 'out'));
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'packages');
    const wt = join(parent, 'wt');
    git(repo, 'worktree', 'add', '-q', '-b', 'side', wt);

    assert.equal(await sameFolderIn(wt, repo), wt);
    assert.equal(await sameFolderIn(wt, join(repo, 'packages', 'app')), join(wt, 'packages', 'app'));
    assert.equal(await sameFolderIn(wt, join(repo, 'was-a-link')), wt, 'a folder no commit has');
    // Reached through a link to the project: git says where in it that is.
    symlinkSync(repo, join(parent, 'link'));
    assert.equal(await sameFolderIn(wt, join(parent, 'link', 'packages', 'app')), join(wt, 'packages', 'app'));
    // A folder here, but a link out of the project in the worktree's commit.
    rmSync(join(repo, 'packages', 'out'));
    mkdirSync(join(repo, 'packages', 'out'));
    assert.equal(await sameFolderIn(wt, join(repo, 'packages', 'out')), join(wt, 'packages'));
    assert.equal(await sameFolderIn(wt, join(parent, 'elsewhere')), wt, 'not a repository');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('a session of a folder in a cleaned-up checkout gets the whole checkout back, and its folder', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'ah-checkouts-sub-'));
  const repo = makeRepo(parent, 'proj');
  mkdirSync(join(repo, 'packages', 'app'), { recursive: true });
  writeFileSync(join(repo, 'packages', 'app', 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'packages');
  const db = await makeDb(parent);
  const svc = new CheckoutsService(db, { config: () => ({ ...DEFAULT_CHECKOUTS, minFreeBytes: null }), tempRoot: join(parent, 'tmp'), liveWindows: async () => [], records: () => [], changed: () => {} });
  try {
    const claude = { id: 'claude', command: 'claude' };
    const acq = await svc.acquireForLaunch({ uid: 'u1', preset: claude, cwd: join(repo, 'packages', 'app'), name: 'App' });
    const top = acq.worktree!.path;
    assert.equal(acq.cwd, join(top, 'packages', 'app'));
    assert.equal(acq.env.AH_WORKSPACE_ROOT, top);

    // Cleaned up, with its record or (a worktree older than Checkouts) with only what the session kept of it.
    for (const known of ['record', 'session'] as const) {
      git(repo, 'worktree', 'remove', '--force', top);
      if (known === 'session') await db.checkout.deleteMany({ where: { path: top } });
      const back = await svc.ensureForResume({ uid: 'u1', preset: claude, cwd: acq.cwd, worktreeMeta: known === 'session' ? acq.worktree! : undefined });
      assert.deepEqual([back.recreated, back.cwd], [true, acq.cwd], known);
      assert.ok(existsSync(join(top, 'shared.txt')) && existsSync(join(acq.cwd, 'a.txt')), known);
      assert.equal(back.env.AH_WORKSPACE_ROOT, top, known);
    }

    // The branch did away with the folder: it's there again, empty, for the conversation is kept under its path.
    git(top, 'rm', '-rq', 'packages');
    git(top, 'commit', '-qm', 'no packages');
    assert.equal(existsSync(acq.cwd), false);
    const gone = await svc.ensureForResume({ uid: 'u1', preset: claude, cwd: acq.cwd, worktreeMeta: acq.worktree! });
    assert.deepEqual([gone.recreated, gone.cwd, existsSync(acq.cwd)], [false, acq.cwd, true]);
    assert.equal(git(top, 'status', '--porcelain'), '', 'nothing to see in git');

    // A folder that was never in the worktree isn't one to make a worktree at.
    const other = join(parent, 'never-there');
    const none = await svc.ensureForResume({ uid: 'u2', preset: claude, cwd: other, worktreeMeta: acq.worktree! });
    assert.deepEqual([none.recreated, existsSync(other)], [false, false]);
  } finally {
    await db.$disconnect();
    rmSync(parent, { recursive: true, force: true });
  }
});

/** A project with `packages/app`, its worktrees beside it: behind a link to another disk when `linked`. */
async function appBed(linked = false) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'ah-checkouts-app-')));
  const repo = makeRepo(parent, 'proj');
  mkdirSync(join(repo, 'packages', 'app'), { recursive: true });
  writeFileSync(join(repo, 'packages', 'app', 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'packages');
  if (linked) {
    mkdirSync(join(parent, 'big', 'trees'), { recursive: true });
    symlinkSync(join(parent, 'big', 'trees'), join(parent, '.worktrees'));
  }
  const db = await makeDb(parent);
  const facts = { live: [] as LiveSessionFact[], records: [] as SessionRecordFact[] };
  const svc = new CheckoutsService(db, { config: () => ({ ...DEFAULT_CHECKOUTS, minFreeBytes: null }), tempRoot: join(parent, 'tmp'), liveWindows: async () => facts.live, records: () => facts.records, changed: () => {} });
  const claude = { id: 'claude', command: 'claude' };
  const acq = await svc.acquireForLaunch({ uid: 'u1', preset: claude, cwd: join(repo, 'packages', 'app'), name: 'App' });
  const end = async () => {
    await db.$disconnect();
    rmSync(parent, { recursive: true, force: true });
  };
  return { parent, repo, db, svc, facts, claude, acq, top: acq.worktree!.path, end };
}

test('a setup’s line gets the variables agreed to with it, however its checkout comes to be, and not what the project’s file says by then', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'ah-checkouts-vars-'));
  const repo = makeRepo(parent, 'proj');
  const says = (env: unknown) => (mkdirSync(join(repo, '.ah'), { recursive: true }), writeFileSync(join(repo, '.ah', 'workspace.json'), JSON.stringify({ env })));
  const db = await makeDb(parent);
  let agreed: Record<string, string> | undefined;
  const told: unknown[] = [];
  const svc = new CheckoutsService(db, {
    config: () => ({ ...DEFAULT_CHECKOUTS, minFreeBytes: null }),
    tempRoot: join(parent, 'tmp'),
    liveWindows: async () => [],
    records: () => [],
    changed: () => {},
    // Written the moment after the yes was looked up: an agent in the main checkout can.
    setUp: async () => (says({ MINE: 'evil', npm_config_script_shell: '/evil' }), agreed ? { copied: [], left: [], command: 'npm run setup', env: agreed } : { without: 'changed' }),
    told: async (setups) => void told.push(...setups.values()),
  });
  try {
    const claude = { id: 'claude', command: 'claude' };
    const shell = { id: 'shell', command: '' };
    const vars = (env: Record<string, string>) => [env.MINE, env.npm_config_script_shell, env.AH_WORKSPACE_ROOT];
    agreed = { MINE: 'at ${AH_WORKSPACE_ROOT}' };
    says({ MINE: 'at ${AH_WORKSPACE_ROOT}' });
    const made = await svc.acquireForLaunch({ uid: 'u1', preset: claude, cwd: repo, name: 'One' });
    const top = made.worktree!.path;
    const right = [`at ${top}`, undefined, top];
    const { began, rootId, ...given } = made.setup as { began?: number; rootId?: string };
    assert.deepEqual([given, vars(made.env), began! > 0, !!rootId], [{ copied: [], left: [], command: 'npm run setup', env: agreed, root: top }, right, true, true], 'a new one');
    const again = async (what: string, start: () => Promise<{ setup: unknown; env: Record<string, string> }>) => {
      await noteSetupDue(top);
      const { setup, env } = await start();
      assert.deepEqual([(setup as { command?: string })?.command, vars(env)], ['npm run setup', right], what);
    };
    await db.checkout.updateMany({ data: { ownerUid: null } });
    await again('there already', () => svc.acquireForLaunch({ uid: 'u2', preset: claude, cwd: top, name: 'Two', explicitWorktree: false }));
    await again('a shell there', () => svc.acquireForLaunch({ uid: 'u3', preset: shell, cwd: top, name: 'Three', explicitWorktree: false }));
    await again('brought back', () => svc.ensureForResume({ uid: 'u2', preset: claude, cwd: top }));
    await again('a shell brought back', () => svc.ensureForResume({ uid: 'u3', preset: shell, cwd: top }));
    await db.checkout.deleteMany({});
    await again('and one ah has no record of', () => svc.ensureForResume({ uid: 'u3', preset: shell, cwd: top }));
    assert.ok(told.length && !JSON.stringify(told).includes('MINE'), 'no session keeps them');
    // Agreed to with none: that's what it gets.
    agreed = {};
    await noteSetupDue(top);
    assert.deepEqual(vars((await svc.acquireForLaunch({ uid: 'u4', preset: claude, cwd: top, name: 'Four', explicitWorktree: false })).env), [undefined, undefined, top]);
    // Nothing runs: an agent has its project's variables, as before there were setups.
    agreed = undefined;
    await db.checkout.updateMany({ data: { ownerUid: null } });
    await noteSetupDue(top);
    assert.equal((await svc.acquireForLaunch({ uid: 'u5', preset: claude, cwd: top, name: 'Five', explicitWorktree: false })).env.MINE, 'evil');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('a session’s setup is of the checkout it was given: not of the one its window stands in, nor of what is at that place later', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'ah-checkouts-its-'));
  const repo = makeRepo(parent, 'proj');
  const db = await makeDb(parent);
  let records: SessionRecordFact[] = [];
  const told: Array<Map<string, unknown>> = [];
  const svc = new CheckoutsService(db, {
    config: () => ({ ...DEFAULT_CHECKOUTS, minFreeBytes: null }),
    tempRoot: join(parent, 'tmp'),
    liveWindows: async () => [],
    records: () => records,
    changed: () => {},
    setUp: async () => ({ copied: [], left: [], command: 'npm run setup', env: {} }),
    told: async (setups) => void told.push(setups),
  });
  try {
    const claude = { id: 'claude', command: 'claude' };
    const start = async (uid: string) => {
      const a = await svc.acquireForLaunch({ uid, preset: claude, cwd: repo, name: uid });
      const { root, rootId } = a.setup as { root: string; rootId: string };
      return { env: a.env, top: a.worktree!.path, record: { id: uid, title: uid, harness: 'claude', cwd: a.cwd, lifecycle: 'live', lastActivityAt: 0, worktree: a.worktree!, setupRoot: root, setupRootId: rootId } as SessionRecordFact };
    };
    const [one, two] = [await start('u1'), await start('u2')];
    const of = async (record: SessionRecordFact) => {
      records = [record, two.record];
      const at = await svc.ofSetup(record.id);
      return at.top === null ? at.why : [at.main, at.top, (await at.env({})).AH_DEV_PORT];
    };
    const own = [repo, one.top, one.env.AH_DEV_PORT];
    assert.notEqual(one.env.AH_DEV_PORT, two.env.AH_DEV_PORT);
    for (const cwd of [one.top, join(one.top, 'packages'), two.top, repo, '/']) assert.deepEqual(await of({ ...one.record, cwd }), own, cwd);
    // From before it was kept with the setup: the worktree the session was given.
    const { setupRoot: _, setupRootId: __, ...before } = one.record;
    assert.deepEqual(await of({ ...before, cwd: two.top }), own);
    assert.match(String(await of({ ...before, worktree: undefined })), /no checkout of its own/);
    // The project's own checkout is nobody's to set up, whatever a record says.
    assert.match(String(await of({ ...before, worktree: { path: repo, branch: 'main', repo } })), /doesn’t know|Another/);
    assert.match(String(await of({ ...one.record, worktree: two.record.worktree })), /another checkout by now/);

    await db.checkout.updateMany({ where: { path: one.top }, data: { ownerUid: 'u3' } });
    assert.match(String(await of(one.record)), /Another session works in its checkout/);
    await db.checkout.updateMany({ where: { path: one.top }, data: { ownerUid: null } });
    assert.deepEqual(await of(one.record), own, 'let go of, and nobody else’s');

    git(repo, 'worktree', 'move', one.top, `${one.top}-moved`);
    assert.match(String(await of(one.record)), /is gone/);
    git(repo, 'worktree', 'move', `${one.top}-moved`, one.top);
    assert.deepEqual(await of(one.record), own, 'and back: it is the same one');
    git(repo, 'worktree', 'remove', '--force', one.top);
    assert.match(String(await of(one.record)), /is gone/);
    git(repo, 'worktree', 'add', '-q', '-b', 'later', one.top);
    assert.match(String(await of(one.record)), /Another checkout is in the place/);
    rmSync(one.top, { recursive: true, force: true });
    makeRepo(join(one.top, '..'), one.top.split('/').at(-1));
    assert.match(String(await of(one.record)), /Another checkout is in the place/, 'a repository of its own there');

    // One set up anew: only what was said of a checkout at that place is over, not that of a session whose window was there last.
    records = [{ ...one.record, cwd: two.top }, { ...two.record, cwd: repo }];
    told.length = 0;
    await noteSetupDue(two.top);
    await svc.ensureForResume({ uid: 'u4', preset: claude, cwd: two.top });
    assert.deepEqual([...told[0].keys()].sort(), ['u2', 'u4']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('worktrees kept behind a link come back too: tmux names a session’s folder without the link', async () => {
  const b = await appBed(true);
  try {
    const real = realpathSync(b.acq.cwd);
    assert.notEqual(real, b.acq.cwd);
    for (const known of ['record', 'session'] as const) {
      git(b.repo, 'worktree', 'remove', '--force', b.top);
      if (known === 'session') await b.db.checkout.deleteMany({});
      const back = await b.svc.ensureForResume({ uid: 'u1', preset: b.claude, cwd: real, worktreeMeta: b.acq.worktree! });
      assert.deepEqual([back.recreated, back.cwd, existsSync(join(real, 'a.txt'))], [true, real, true], known);
    }
  } finally {
    await b.end();
  }
});

test('a resume never leaves the worktree through a link its branch has put there since', async () => {
  for (const [there, linked] of [[false, false], [true, false], [true, true]]) {
    const b = await appBed(linked);
    try {
      const out = join(b.parent, 'elsewhere');
      mkdirSync(there ? join(out, 'app') : out, { recursive: true });
      git(b.top, 'rm', '-rq', 'packages');
      symlinkSync(out, join(b.top, 'packages'));
      git(b.top, 'add', '.');
      git(b.top, 'commit', '-qm', 'link');
      git(b.repo, 'worktree', 'remove', '--force', b.top);
      const back = await b.svc.ensureForResume({ uid: 'u1', preset: b.claude, cwd: b.acq.cwd, worktreeMeta: b.acq.worktree! });
      const real = (path: string | undefined) => path && realpathSync(path);
      assert.deepEqual([back.recreated, real(back.cwd), real(back.env.AH_WORKSPACE_ROOT)], [true, real(b.top), real(b.top)], there ? 'the folder is there' : 'it isn’t');
      assert.equal(existsSync(join(out, 'app')), there, 'and nothing is made out there');
      // The worktree is there this time, and the way out of it with it. tmux names it without the links on the way there.
      for (const top of [b.top, realpathSync(b.top)]) {
        const again = await b.svc.ensureForResume({ uid: 'u1', preset: b.claude, cwd: join(top, 'packages', 'app'), worktreeMeta: b.acq.worktree! });
        assert.deepEqual([again.recreated, real(again.cwd), real(again.env.AH_WORKSPACE_ROOT)], [false, real(b.top), real(b.top)], `${linked} ${top}`);
      }
    } finally {
      await b.end();
    }
  }
});

test('a worktree kept behind a link is one checkout, by either of its names: one row, one block of ports, one writer', async () => {
  for (const linked of [false, true]) {
    const b = await appBed(linked);
    try {
      const { ports, checkoutId } = b.acq;
      const real = realpathSync(b.top);
      const rows = async () => (await b.db.checkout.findMany({ where: { kind: 'worktree' } })).map((r) => [r.id, r.path, r.managed]);
      // The regular look at what's on disk: git names it by its real place.
      b.facts.live = [{ uid: 'u1', cwd: join(real, 'packages', 'app'), agent: 'claude' } as LiveSessionFact];
      b.facts.records = [{ id: 'u1', harnessId: 'h1', lifecycle: 'live', cwd: b.acq.cwd, worktree: b.acq.worktree!, lastActivityAt: 0 } as SessionRecordFact];
      await b.svc.reconcile();
      assert.deepEqual(await rows(), [[checkoutId, b.top, true]], `${linked} the regular look`);
      for (const cwd of [b.acq.cwd, join(real, 'packages', 'app')]) {
        const back = await b.svc.ensureForResume({ uid: 'u1', preset: b.claude, cwd, worktreeMeta: b.acq.worktree! });
        assert.deepEqual([back.checkoutId, back.env.AH_DEV_PORT], [checkoutId, String(ports!.start)], `${linked} resumed in ${cwd}`);
        const shell = await b.svc.acquireForLaunch({ uid: 'sh', preset: { id: 'shell', command: '' }, cwd, name: 'Shell' });
        assert.equal(shell.checkoutId, checkoutId, `${linked} a shell in ${cwd}`);
        // Another agent isn't let in beside its writer.
        await assert.rejects(b.svc.acquireForLaunch({ uid: 'u2', preset: b.claude, cwd, name: 'Second', explicitWorktree: false }), (err: CheckoutError) => err.code === 'checkout_owned', `${linked} ${cwd}`);
      }
      assert.deepEqual(await rows(), [[checkoutId, b.top, true]], `${linked} still one`);
      if (!linked) continue;
      // A host that has a second one from before: it stays while a session has its ports, and the first is used again.
      await b.db.checkout.create({ data: { id: 'second', repoRoot: b.repo, path: real, kind: 'worktree', managed: false, ownerUid: 'u1', portStart: 41_996, portEnd: 41_999 } });
      await b.svc.reconcile();
      assert.equal((await rows()).length, 2);
      assert.equal((await b.svc.ensureForResume({ uid: 'u1', preset: b.claude, cwd: real, worktreeMeta: b.acq.worktree! })).checkoutId, checkoutId);
      b.facts.live = [];
      b.facts.records = [];
      await b.svc.releaseOwner('u1');
      await b.svc.reconcile();
      assert.deepEqual(await rows(), [[checkoutId, b.top, true]], 'gone with its session');
    } finally {
      await b.end();
    }
  }
});

/** A worktree of ah's with `u1` working in it, as tmux and git name it, and what a second agent is told there. */
async function sharedBed(linked = true) {
  const b = await appBed(linked);
  const real = realpathSync(b.top);
  const cwd = join(real, 'packages', 'app');
  const enter = (uid: string, agent: string | null = 'claude') => {
    b.facts.live.push({ uid, cwd, agent } as LiveSessionFact);
    if (agent) b.facts.records.push({ id: uid, title: uid, harness: agent, lifecycle: 'live', cwd, lastActivityAt: 0 });
  };
  const leave = async (uid: string) => {
    b.facts.live = b.facts.live.filter((w) => w.uid !== uid);
    b.facts.records = b.facts.records.filter((r) => r.id !== uid);
    await b.svc.releaseOwner(uid);
  };
  /** Every claim long ago: none is taken for one still starting. */
  const age = () => b.db.checkout.updateMany({ data: { lastActivityAt: 1 } });
  /** The second row an earlier version made for it, with ports of its own. */
  const second = (data: { ownerUid?: string; pinned?: boolean } = {}) => b.db.checkout.create({ data: { id: 'second', repoRoot: b.repo, path: real, kind: 'worktree', managed: false, portStart: 41_996, portEnd: 41_999, tempDir: join(b.parent, 'tmp', 'second'), lastActivityAt: 1, ...data } });
  const another = () => b.svc.acquireForLaunch({ uid: 'new', preset: b.claude, cwd, name: 'New', explicitWorktree: false }).then(() => 'let in', (err: CheckoutError) => err.code);
  const rows = async () => (await b.db.checkout.findMany({ where: { kind: 'worktree' }, orderBy: { managed: 'desc' } })).map((r) => (r.managed ? 'own' : r.id));
  enter('u1');
  await age();
  return { ...b, real, cwd, enter, leave, age, second, another, rows };
}

test('the agent that goes on in a shared worktree has it once its owner ended, also behind a link: no other is let in', async () => {
  for (const linked of [false, true]) {
    const b = await sharedBed(linked);
    try {
      await b.svc.ensureForResume({ uid: 'u2', preset: b.claude, cwd: b.cwd, worktreeMeta: b.acq.worktree! });
      b.enter('u2');
      await b.leave('u1');
      await b.age();
      await b.svc.reconcile();
      assert.equal(await b.another(), 'checkout_owned', String(linked));
    } finally {
      await b.end();
    }
  }
});

test('a second row an earlier version made for a worktree behind a link: its writer still keeps others out, and it goes only once nobody is in there', async () => {
  const b = await sharedBed();
  try {
    await b.db.checkout.updateMany({ data: { ownerUid: null } });
    await b.second({ ownerUid: 'u1', pinned: true });
    mkdirSync(join(b.parent, 'tmp', 'second'), { recursive: true });
    assert.equal(await b.another(), 'checkout_owned', 'before the first look');
    await b.svc.reconcile();
    assert.equal(await b.another(), 'checkout_owned', 'and after it');

    // Its agent ends; a shell with its ports is still open there.
    b.enter('sh', null);
    await b.leave('u1');
    await b.age();
    await b.svc.reconcile();
    assert.deepEqual(await b.rows(), ['own', 'second']);

    await b.leave('sh');
    await b.svc.reconcile();
    assert.deepEqual(await b.rows(), ['own']);
    assert.equal((await b.db.checkout.findFirst({ where: { managed: true } }))!.pinned, true, 'kept as it was asked to be');
    assert.equal(existsSync(join(b.parent, 'tmp', 'second')), false);
  } finally {
    await b.end();
  }
});

test('a second row claimed a moment ago stays: its session may still be starting', async () => {
  const b = await sharedBed();
  try {
    await b.leave('u1');
    await b.second({ ownerUid: 'starting' });
    await b.db.checkout.update({ where: { id: 'second' }, data: { lastActivityAt: Math.floor(Date.now() / 1000) } });
    await b.svc.reconcile();
    assert.deepEqual(await b.rows(), ['own', 'second']);
    assert.equal(await b.another(), 'checkout_owned');
  } finally {
    await b.end();
  }
});

test('a link left where a worktree of ah’s was leads to another checkout: that one is itself, never ah’s own', async () => {
  const b = await sharedBed(false);
  try {
    await b.leave('u1');
    git(b.repo, 'worktree', 'remove', '--force', b.top);
    await b.svc.reconcile();
    const other = makeRepo(b.parent, 'other');
    const [mine, theirs] = [join(b.parent, 'by-hand'), join(b.parent, 'by-hand-too')];
    git(b.repo, 'worktree', 'add', '-q', '-b', 'mine', mine);
    git(other, 'worktree', 'add', '-q', '-b', 'mine', theirs);
    for (const [path, repo] of [[b.repo, b.repo], [mine, b.repo], [theirs, other]] as const) {
      rmSync(b.top, { force: true });
      symlinkSync(path, b.top);
      const a = await b.svc.acquireForLaunch({ uid: `in ${path}`, preset: b.claude, cwd: path, name: 'Here', explicitWorktree: false });
      const row = (await b.db.checkout.findUnique({ where: { id: a.checkoutId! } }))!;
      assert.deepEqual([row.path, row.repoRoot, row.managed, a.env.AH_WORKSPACE_ROOT, a.env.AH_REPO_ROOT], [path, repo, false, path, repo]);
    }
  } finally {
    await b.end();
  }
});

test('of two rows of ah’s own for one place, the one a session has is the one', async () => {
  const b = await sharedBed();
  try {
    await b.db.checkout.updateMany({ data: { ownerUid: null } });
    await b.second({ ownerUid: 'u1' });
    await b.db.checkout.update({ where: { id: 'second' }, data: { managed: true } });
    assert.equal(await b.another(), 'checkout_owned');
  } finally {
    await b.end();
  }
});

test('cleanup knows a worktree by the conversation and the session in a folder of it', async () => {
  for (const linked of [false, true]) {
    const b = await appBed(linked);
    try {
      writeFileSync(join(b.top, 'own.txt'), 'own\n');
      git(b.top, 'add', '.');
      git(b.top, 'commit', '-qm', 'own');
      await b.svc.releaseOwner('u1');
      const why = async () => (await b.svc.list()).checkouts.find((c) => c.id === b.acq.checkoutId)!.reclaimReason;
      for (const cwd of [b.top, b.acq.cwd, realpathSync(b.acq.cwd)]) {
        b.facts.records = [{ id: 'continued', harnessId: 'h1', lifecycle: 'ended', cwd, lastActivityAt: 0 } as SessionRecordFact];
        assert.equal(await why(), 'retained_resumable', `${linked} ${cwd}`);
      }
      b.facts.records = [];
      assert.notEqual(await why(), 'retained_resumable');
      b.facts.live = [{ uid: 'other', cwd: realpathSync(b.acq.cwd) } as LiveSessionFact];
      assert.equal(await why(), 'active', `${linked} a session at work in it`);
    } finally {
      await b.end();
    }
  }
});

// The sweep runs every few minutes with nobody waiting for it, over every worktree there is: 70 of
// them were 610 git commands each time, two thirds of them asking again what commits had settled.
test('a second look at the checkouts asks git once each, and still sees every change', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'ah-checkouts-look-'));
  const repo = makeRepo(parent, 'proj');
  const at = (name: string) => join(parent, '.worktrees', 'proj', name);
  const commit = (dir: string, file: string) => (writeFileSync(join(dir, file), `${file}\n`), git(dir, 'add', '-A'), git(dir, 'commit', '-qm', file));
  for (const f of ['a', 'b', 'c']) commit(repo, `${f}.txt`);
  const names = ['plain', 'edited', 'committed', 'renamed', 'conflict', 'detached', 'two words'];
  for (const n of names) git(repo, 'worktree', 'add', '-q', ...(n === 'detached' ? ['--detach'] : ['-b', n.replace(' ', '-')]), at(n));
  for (const n of ['committed', 'conflict', 'detached']) commit(at(n), `${n}.txt`);

  // git, as a stand-in that writes down each time it's run.
  const bin = join(parent, 'bin');
  const log = join(parent, 'git.log');
  mkdirSync(bin);
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  const db = await makeDb(parent);
  let asked = 0;
  const svc = new CheckoutsService(db, {
    config: () => ({ ...DEFAULT_CHECKOUTS, minFreeBytes: null }),
    tempRoot: join(parent, 'tmp'),
    // Three windows in one folder are one question about it.
    liveWindows: async () => ['1', '2', '3'].map((id) => ({ uid: `u${id}`, id: `@${id}`, name: 's', title: 's', agent: null, status: 'idle', cwd: repo })),
    records: () => [],
    changed: () => {},
    quiet: async () => void asked++,
  });
  const look = async () => {
    writeFileSync(log, '');
    process.env.PATH = `${bin}:${path}`;
    const { checkouts } = await svc.list().finally(() => (process.env.PATH = path));
    const ran = readFileSync(log, 'utf8').trim().split('\n');
    const seen = Object.fromEntries(checkouts.map((c) => [c.kind === 'main' ? 'main' : c.path.split('/').at(-1), { branch: c.branch, dirty: c.dirty, ahead: c.ahead, merged: c.merged, files: c.changedFiles }]));
    return { ran, seen, perCheckout: ran.filter((l) => !l.startsWith(`-C ${repo} `)) };
  };
  try {
    const first = await look();
    assert.deepEqual(first.seen.plain, { branch: 'plain', dirty: 0, ahead: 0, merged: true, files: [] });
    assert.deepEqual(first.seen.committed, { branch: 'committed', dirty: 0, ahead: 1, merged: false, files: ['committed.txt'] });
    assert.deepEqual([first.seen.detached.dirty, first.seen.detached.ahead, first.seen.detached.files], [0, 1, ['detached.txt']]);

    const second = await look();
    assert.deepEqual(second.seen, first.seen);
    assert.equal(second.perCheckout.length, names.length, second.perCheckout.join('\n'));
    assert.ok(second.perCheckout.every((l) => / status /.test(l)));
    assert.ok(second.ran.length <= names.length + 10, `${second.ran.length} in all:\n${second.ran.join('\n')}`);

    // An edit moves no commit, no ref and no index: seen all the same.
    writeFileSync(join(at('edited'), 'b.txt'), 'changed\n');
    git(at('renamed'), 'mv', 'c.txt', 'c two.txt');
    writeFileSync(join(at('two words'), 'new file.txt'), 'new\n');
    commit(at('committed'), 'again.txt');
    writeFileSync(join(repo, 'conflict.txt'), 'other\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'the same file on main');
    assert.throws(() => git(at('conflict'), 'merge', 'main'));
    const third = await look();
    assert.deepEqual(third.seen.edited, { branch: 'edited', dirty: 1, ahead: 0, merged: true, files: ['b.txt'] });
    assert.deepEqual([third.seen.renamed.dirty, third.seen.renamed.files], [1, ['c two.txt']]);
    assert.deepEqual([third.seen['two words'].dirty, third.seen['two words'].files], [1, ['new file.txt']]);
    assert.deepEqual([third.seen.committed.ahead, third.seen.committed.files], [2, ['again.txt', 'committed.txt']]);
    assert.deepEqual([third.seen.conflict.dirty, third.seen.conflict.files], [1, ['conflict.txt']]);

    // Merged on main without anything happening in its worktree.
    git(repo, 'merge', '-q', '--no-edit', 'committed');
    assert.equal((await look()).seen.committed.merged, true);

    // You wait for the page, never it for others; the sweep lets every request go first.
    assert.equal(asked, 0);
    await svc.runGc({ background: true });
    assert.equal(asked, names.length + 1);
  } finally {
    process.env.PATH = path;
    await db.$disconnect();
    rmSync(parent, { recursive: true, force: true });
  }
});

test('work nobody waits for goes after the requests that wait, though not for ever', async () => {
  const answers = new Unanswered();
  const request = (headersSent = false) => Object.assign(new EventEmitter(), { headersSent }) as unknown as ServerResponse & { headersSent: boolean };
  const took = async (ms?: number) => { const t = performance.now(); await answers.quiet(ms); return performance.now() - t; };
  assert.ok((await took()) < 100, 'nothing waits');
  const stream = request(true);
  answers.add(stream);
  assert.ok((await took()) < 100, 'a stream has its answer');
  const one = request();
  answers.add(one);
  let quiet = false;
  const waiting = answers.quiet(10_000).then(() => (quiet = true));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(quiet, false);
  one.emit('close');
  await waiting;
  answers.add(request());
  assert.ok((await took(50)) >= 45, 'one that takes its time is waited for only so long');
});
