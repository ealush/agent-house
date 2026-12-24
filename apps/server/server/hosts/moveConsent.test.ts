// Accepting a move's warnings is accepting the ones shown (reported 2026-12-24: a checkout that
// became dirty while the session stopped was moved onto all the same). The coordinator and the
// destination's own checks are the real ones, on a real repository; the session is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MigrationService } from '../migrate/service.ts';
import { stateOf, statesOf, type Manifest, type Preflight, type Requirement } from '../migrate/manifest.ts';
import { localEnd } from './moveEnds.ts';
import { Moves, type End, type MoveDeps } from './move.ts';

type At = 'stop' | 'receive' | 'preflight';

/** A running session, and a machine with a clean checkout at its commit. `on`: something done there at that step. */
function bed(on: Partial<Record<At, () => void>> = {}, o: { end?: (real: End) => End } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-consent-'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'file'), 'first');
  git('add', '.');
  git('commit', '-qm', 'first');
  const head = git('rev-parse', 'HEAD');
  const db = { migration: { findUnique: async () => null, findMany: async () => [], create: async ({ data }: any) => ({ progressJson: null, error: null, destUid: null, ...data }) } };
  const service = new MigrationService(db as any, { limits: () => ({ maxBytes: 999_999 }), presets: () => [{ id: 'claude' }], available: () => true, home: () => dir, roots: () => [dir], rules: () => [], findTranscript: async () => null, host: () => 'mac', stateDir: join(dir, '.git') } as any);
  const manifest = (id: string) => ({ version: 1, id, from: { host: 'hub', home: '/home/source' }, session: { uid: 's', harness: 'claude', harnessId: '1234', cwd: '/home/source/repo', title: 'Audit' }, project: { branch: 'main', head, dirty: 0, worktree: false }, files: [{ name: 'transcript', sha256: 'a'.repeat(64), bytes: 200 }], env: [], lineage: [], transcriptName: 't.jsonl' }) as unknown as Manifest;
  const did: string[] = [];
  const rec = { id: 's', hostId: 'hub', cwd: '/app', lifecycle: 'live', meta: {} as Record<string, unknown> };
  const real = localEnd('mac', service, async () => {}, async () => {});
  const mac: End = {
    ...real,
    preflight: async (...a) => (on.preflight?.(), real.preflight(...a)),
    receive: async (...a) => (on.receive?.(), await real.receive(...a), void did.push('received')),
    stage: async () => {},
    commit: async () => ({ cwd: dir }),
    verify: async () => true,
    undo: async () => void did.push('undone'),
  };
  const hub = { name: 'hub', atRest: async () => {}, manifest: async (_u: string, id: string) => manifest(id), read: async () => null, leave: async () => {} } as unknown as End;
  const moves = new Moves({
    self: () => 'hub',
    end: (id: string) => (id === 'hub' ? hub : (o.end?.(mac) ?? mac)),
    record: () => rec,
    window: async () => (rec.lifecycle === 'live' ? { uid: 's', status: 'idle', queued: 0 } : undefined),
    queued: () => 0,
    stop: async () => (on.stop?.(), did.push('stopped'), void (rec.lifecycle = 'ended')),
    resume: async () => (did.push(`resumed on ${rec.hostId}`), (rec.lifecycle = 'live'), { id: '@1' }),
    place: async (_uid: string, hostId: string, cwd: string) => void Object.assign(rec, { hostId, cwd }),
    told: [],
    folder: async () => null,
    freshId: () => `mg-${Math.random().toString(16).slice(2).padEnd(8, '0').slice(0, 8)}`,
    written: async () => {},
    setMeta: (_uid: string, k: string, v: unknown) => void (rec.meta[k] = v),
  } as unknown as MoveDeps);
  return { dir, git, rec, did, moves, touch: (name: string) => writeFileSync(join(dir, name), 'x'), plan: () => moves.preview('s', 'mac', dir), go: (more: { acceptWarnings: boolean; accepted?: string[] }) => moves.move('s', 'mac', { cwd: dir, ...more }), close: () => rmSync(dir, { recursive: true, force: true }) };
}

const asks = (code: string) => (err: any) => {
  assert.deepEqual([err.status, err.code], [409, 'needs_confirmation'], err.message);
  assert.deepEqual(err.more.requirements.map((r: Requirement) => [r.code, typeof r.state]), [[code, 'string']], 'today’s warnings come with it');
  return true;
};

test('clean, then changed there while it stops: it isn’t moved, runs where it was, and says what turned up', async () => {
  const b = bed({ stop: () => b.touch('mine') });
  try {
    await assert.rejects(b.go({ acceptWarnings: false }), (err: any) => asks('checkout_dirty')(err) && assert.match(err.message, /wasn't moved.*1 uncommitted change.*runs where it was/) === undefined);
    assert.deepEqual([b.did, b.rec.hostId, b.rec.lifecycle], [['stopped', 'resumed on hub'], 'hub', 'live']);
    // Shown and agreed to, it goes.
    const plan = await b.plan();
    assert.equal((await b.go({ acceptWarnings: true, accepted: statesOf(plan.requirements) })).hostId, 'mac');
  } finally {
    b.close();
  }
});

test('changed only as it’s handed over: the machine that takes it refuses, and what it had of it is taken back', async () => {
  const b = bed({ receive: () => b.touch('mine') });
  try {
    await assert.rejects(b.go({ acceptWarnings: false }), asks('checkout_dirty'));
    assert.deepEqual([b.did, b.rec.hostId, b.rec.lifecycle], [['stopped', 'undone', 'resumed on hub'], 'hub', 'live']);
  } finally {
    b.close();
  }
});

for (const [when, accepted] of [['named', true], ['not named, as by an app from before', false]] as const)
  test(`one changed file agreed to, another changed as it stops (${when}): asked again, though the words are the same`, async () => {
    const b = bed({ stop: () => (rmSync(join(b.dir, 'one')), b.touch('two')) });
    try {
      b.touch('one');
      const { requirements } = await b.plan();
      const [was] = requirements;
      await assert.rejects(b.go({ acceptWarnings: true, ...(accepted ? { accepted: statesOf(requirements) } : {}) }), (err: any) => {
        asks('checkout_dirty')(err);
        const [now] = err.more.requirements;
        assert.equal(now.message, was.message);
        assert.notEqual(now.state, was.state);
        return true;
      });
      assert.deepEqual([b.did, b.rec.hostId], [['stopped', 'resumed on hub'], 'hub']);
    } finally {
      b.close();
    }
  });

test('changed between what was shown and the request: refused before it’s stopped; unchanged, it goes', async () => {
  const b = bed();
  try {
    b.touch('one');
    const accepted = statesOf((await b.plan()).requirements);
    b.touch('two');
    await assert.rejects(b.go({ acceptWarnings: true, accepted }), asks('checkout_dirty'));
    // At another commit too, both are said.
    b.git('commit', '-q', '--allow-empty', '-m', 'on');
    await assert.rejects(b.go({ acceptWarnings: true, accepted }), (err: any) => assert.deepEqual(err.more.requirements.map((r: Requirement) => r.code), ['commit_differs', 'checkout_dirty']) === undefined);
    // Naming nothing isn't agreeing to all of it.
    await assert.rejects(b.go({ acceptWarnings: true, accepted: [] }), { code: 'needs_confirmation' });
    assert.deepEqual(b.did, []);
    const now = statesOf((await b.plan()).requirements);
    assert.equal(new Set(now).size, 2);
    await b.go({ acceptWarnings: true, accepted: now });
    assert.deepEqual([b.did, b.rec.hostId], [['stopped', 'received', 'resumed on mac'], 'mac']);
  } finally {
    b.close();
  }
});

test('a warning that has gone since is no reason to ask', async () => {
  const b = bed({ stop: () => rmSync(join(b.dir, 'one')) });
  try {
    b.touch('one');
    await b.go({ acceptWarnings: true, accepted: statesOf((await b.plan()).requirements) });
    assert.equal(b.rec.hostId, 'mac');
  } finally {
    b.close();
  }
});

test('a machine whose ah is from before the marks: its words tell one warning from another', async () => {
  const old = (real: End): End => ({
    ...real,
    preflight: async (...a) => { const p = await real.preflight(...a); return { ...p, requirements: p.requirements.map(({ state: _, ...r }) => r) }; },
    receive: async (m, cwd) => real.receive(m, cwd),
  });
  const b = bed({ stop: () => (b.touch('two'), b.touch('three')) }, { end: old });
  try {
    b.touch('one');
    const { requirements } = await b.plan();
    assert.match(requirements[0].state!, /^checkout_dirty:/, 'the hub gives it a mark');
    await assert.rejects(b.go({ acceptWarnings: true, accepted: statesOf(requirements) }), asks('checkout_dirty'));
    await b.go({ acceptWarnings: true, accepted: statesOf((await b.plan()).requirements) });
    assert.equal(b.rec.hostId, 'mac');
  } finally {
    b.close();
  }
});

/** A machine that makes the folder: `plan` before it's made, `then` in it. */
function making(plan: Requirement[], then: Requirement[], files: string[] = []) {
  const did: string[] = [];
  const rec = { id: 's', hostId: 'hub', cwd: '/app', lifecycle: 'live', meta: {} as Record<string, unknown> };
  const pre = (made: boolean): Preflight => ({ ok: true, destCwd: '/made', resolvedBy: made ? 'explicit' : 'prepared', requirements: made ? then : plan, existing: 'none', host: 'mac' });
  const end = (name: string) => ({
    name,
    atRest: async () => {},
    manifest: async (_u: string, _id: string, _r: boolean, commits?: boolean) => ({ id: 'm', session: { harness: 'claude', harnessId: 'c' }, files: (commits ? files : []).map((n) => ({ name: n })) }),
    preflight: async (_m: unknown, cwd: string | null) => pre(!!cwd),
    prepare: async () => (did.push('made'), { cwd: '/made', token: 't' }),
    unprepare: async () => void did.push('unmade'),
    receive: async () => {}, read: async () => null, stage: async () => {}, commit: async () => ({ cwd: '/made' }), verify: async () => true, arrive: async () => {}, undo: async () => {}, leave: async () => {},
  }) as unknown as End;
  const moves = new Moves({
    self: () => 'hub', end, record: () => rec, queued: () => 0, told: [], folder: async () => null, freshId: () => 'm', written: async () => {},
    window: async () => (rec.lifecycle === 'live' ? { uid: 's', status: 'idle', queued: 0 } : undefined),
    stop: async () => (did.push('stopped'), void (rec.lifecycle = 'ended')),
    resume: async () => ({ id: '@1' }),
    place: async (_u: string, hostId: string) => void (rec.hostId = hostId),
    setMeta: (_u: string, k: string, v: unknown) => void (rec.meta[k] = v),
  } as unknown as MoveDeps);
  const shown = async () => (await moves.preview('s', 'mac', null, true)).requirements;
  return { did, rec, shown, go: (accepted?: string[]) => moves.move('s', 'mac', { cwd: null, prepare: true, acceptWarnings: true, ...(accepted ? { accepted } : {}) }) };
}
const warning = (code: string, message: string, ...facts: unknown[]): Requirement => ({ code, message, blocking: false, ...(facts.length ? { state: stateOf(code, ...facts) } : {}) });

test('found only in the folder the move made: taken back before the session stops, and the next plan says it', async () => {
  const will = warning('will_prepare', 'mac clones it', 'clone');
  const missing = warning('commit_missing', 'commit abc isn’t there', 'abc');
  for (const names of [true, false]) {
    const m = making([will], [missing]);
    assert.deepEqual((await m.shown()).map((r) => r.code), ['will_prepare']);
    await assert.rejects(m.go(names ? [will.state!] : undefined), { code: 'needs_confirmation', message: /abc/ });
    assert.deepEqual(m.did, ['made', 'unmade'], 'it was never stopped');
    const next = await m.shown();
    assert.deepEqual(next.map((r) => r.code), ['will_prepare', 'commit_missing']);
    await m.go(names ? statesOf(next) : undefined);
    assert.equal(m.rec.hostId, 'mac');
  }
});

test('the folder made by a machine from before the marks: the same thing in other words isn’t new', async () => {
  const m = making([warning('will_prepare', 'mac clones it'), warning('commits_travel', 'commits go with it')], [warning('commit_missing', 'commit abc isn’t in /made')], ['commits']);
  await m.go(statesOf(await m.shown()));
  assert.equal(m.rec.hostId, 'mac');
  const said = making([warning('will_prepare', 'mac clones it'), warning('commit_missing', 'commit abc isn’t on origin')], [warning('commit_missing', 'commit abc isn’t in /made')]);
  await said.go(statesOf(await said.shown()));
  assert.equal(said.rec.hostId, 'mac');
});
