import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HouseUpdate, type HouseDeps, type Machine } from './houseUpdate.ts';
import type { LastUpdate } from './update.ts';

const TO = 'b'.repeat(40);
const OLD = 'a'.repeat(40);

function house(o: { machines: Machine[]; answer?: (id: string) => { status: number; body: unknown }; hubLast?: LastUpdate | null; dir?: string }) {
  const calls: Array<[string, string, unknown]> = [];
  const d: HouseDeps & { last: LastUpdate | null } = {
    stateDir: o.dir ?? mkdtempSync(join(tmpdir(), 'ah-house-')),
    last: o.hubLast ?? null,
    hubLast: () => d.last,
    machines: () => o.machines,
    call: async (id, op, args) => (calls.push([id, op, args]), (o.answer ?? (() => ({ status: 200, body: { ok: true, restarting: true } })))(id)),
    changed: () => {},
    pollMs: 10,
  };
  return { h: new HouseUpdate(d), d, calls };
}

const host = (id: string, online = true, commit = OLD): Machine => ({ id, name: id, online, info: { name: id, os: 'linux', version: commit.slice(0, 7), features: {}, agents: [], roots: [], commit } });
const phases = (h: HouseUpdate) => Object.fromEntries(h.view().hosts.map((x) => [x.id, x.update?.phase ?? null]));
const settled = () => new Promise((r) => setTimeout(r, 30));

test('a host from before House updates is updated by hand, and its row says how', async () => {
  const { h } = house({ machines: [host('old')], answer: () => ({ status: 501, body: { error: "this host can't do that (update)", code: 'unsupported_on_host' } }) });
  h.begin(TO, false);
  await settled();
  const row = h.view().hosts[0];
  assert.equal(row.update?.phase, 'by_hand');
  assert.match(row.update!.reason!, /run ah update there once/);
});

test("the hub's own update didn't take: no host is asked to go where it couldn't", async () => {
  const { h, d, calls } = house({ machines: [host('far')], hubLast: { phase: 'restarting', from: OLD, to: TO, startedAt: 1, at: 1, reason: null, log: null } });
  h.begin(TO, true);
  h.resume();
  await settled();
  assert.equal(h.view().house?.hub, 'updating');
  d.last = { ...d.last!, phase: 'rolled_back', reason: "the new server: it didn't answer within 180s" };
  await settled();
  assert.equal(h.view().house?.hub, 'failed');
  assert.deepEqual(calls, []);
  assert.deepEqual(phases(h), { far: 'waiting' });
  h.close();
});

test('the House update lasts across the hub restarting into it, and a host away is asked when it is back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-house-'));
  const machines = [host('mac'), host('away', false)];
  const before = house({ machines, dir });
  before.h.begin(TO, true);
  assert.deepEqual(before.calls, [], 'none asked while the hub restarts');
  // The hub that comes back reads it, and carries on once its watchdog says it's running the update.
  const after = house({ machines, dir, hubLast: { phase: 'updated', from: OLD, to: TO, startedAt: 1, at: 2, reason: null, log: null } });
  after.h.resume();
  await settled();
  assert.deepEqual(after.calls, [['mac', 'update', { to: TO }]]);
  assert.deepEqual(phases(after.h), { mac: 'updating', away: 'waiting' });
  // Back: asked, then reconnecting on the update settles it.
  machines[1] = host('away');
  after.h.connected('away');
  await settled();
  assert.deepEqual(after.calls.map((c) => c[0]), ['mac', 'away']);
  machines[1] = host('away', true, TO);
  after.h.connected('away');
  assert.deepEqual(phases(after.h), { mac: 'updating', away: 'updated' });
  // Asked once: a reconnect without the update doesn't ask again.
  after.h.connected('mac');
  await settled();
  assert.equal(after.calls.length, 2);
  after.h.close();
});

test("a build that failed there, and a new server that stopped after it came up, are each that host's row", async () => {
  const machines = [host('broke'), host('flaky')];
  const { h } = house({ machines, answer: (id) => (id === 'broke' ? { status: 500, body: { error: 'pnpm build: tsc exited 2', code: 'build_failed' } } : { status: 200, body: { restarting: true } }) });
  h.begin(TO, false);
  await settled();
  assert.deepEqual(phases(h), { broke: 'failed', flaky: 'updating' });
  assert.equal(h.view().hosts[0].update?.reason, 'pnpm build: tsc exited 2');
  // Up on the update, then undone within its watchdog's settling: back on the old commit, saying why.
  machines[1] = host('flaky', true, TO);
  h.connected('flaky');
  assert.equal(phases(h).flaky, 'updated');
  machines[1] = { ...host('flaky'), info: { ...host('flaky').info!, lastUpdate: { phase: 'rolled_back', from: OLD, to: TO, at: 3, reason: 'the new server: it kept stopping after it started' } } };
  h.connected('flaky');
  assert.deepEqual([phases(h).flaky, h.view().hosts[1].update?.reason], ['rolled_back', 'the new server: it kept stopping after it started']);
});

test('without joined hosts there is no House update to record', () => {
  const { h } = house({ machines: [] });
  h.begin(TO, true);
  assert.deepEqual(h.view(), { house: null, hosts: [] });
});

test("a host back while its own watchdog still decides is asked until it says: gone back, and why", async () => {
  // As on a real Mac: its old server is up again (its watchdog's rollback started it) before
  // that watchdog marks the update undone, so its hello says only that it's still deciding.
  const machines = [host('mac')];
  let now: { commit: string; lastUpdate: object } = { commit: OLD, lastUpdate: { phase: 'restarting', from: OLD, to: TO, at: 1, reason: null } };
  const { h, calls } = house({ machines, answer: () => ({ status: 200, body: { restarting: true } }) });
  // What it says when asked how its update went, now.
  const d = (h as unknown as { d: HouseDeps }).d;
  const call = d.call;
  d.call = async (id, op, args, ms) => (op === 'lastUpdate' ? (calls.push([id, op, args]), { status: 200, body: now }) : call(id, op, args, ms));
  h.begin(TO, false);
  await settled();
  assert.deepEqual(phases(h), { mac: 'updating' });
  machines[0] = { ...host('mac'), info: { ...host('mac').info!, lastUpdate: { phase: 'restarting', from: OLD, to: TO, at: 1, reason: null } } };
  h.connected('mac');
  await settled();
  assert.equal(phases(h).mac, 'updating', 'not yet: its watchdog decides');
  now = { commit: OLD, lastUpdate: { phase: 'rolled_back', from: OLD, to: TO, at: 2, reason: "the new server: it didn't answer within 90s" } };
  await settled();
  assert.deepEqual([phases(h).mac, h.view().hosts[0].update?.reason], ['rolled_back', "the new server: it didn't answer within 90s"]);
  const asks = calls.filter((c) => c[1] === 'lastUpdate').length;
  await settled();
  assert.equal(calls.filter((c) => c[1] === 'lastUpdate').length, asks, 'and no longer asked');
  h.close();
});

test('a host up on the update while its watchdog settles is updated once that watchdog says so; one that can’t be asked, by its commit', async () => {
  const machines = [host('mac'), host('old')];
  const deciding = { phase: 'restarting', from: OLD, to: TO, at: 1, reason: null };
  let said: { status: number; body: unknown } = { status: 200, body: { commit: TO, lastUpdate: deciding } };
  const { h } = house({ machines });
  const d = (h as unknown as { d: HouseDeps }).d;
  const call = d.call;
  d.call = async (id, op, args, ms) => (op !== 'lastUpdate' ? call(id, op, args, ms) : id === 'old' ? { status: 501, body: { code: 'unsupported_on_host' } } : said);
  h.begin(TO, false);
  await settled();
  for (const id of ['mac', 'old']) machines[id === 'mac' ? 0 : 1] = { ...host(id, true, TO), info: { ...host(id, true, TO).info!, lastUpdate: deciding } };
  h.connected('mac');
  h.connected('old');
  await settled();
  assert.deepEqual(phases(h), { mac: 'updating', old: 'updated' });
  said = { status: 200, body: { commit: TO, lastUpdate: { ...deciding, phase: 'updated', at: 2 } } };
  await settled();
  assert.deepEqual(phases(h), { mac: 'updated', old: 'updated' });
  h.close();
});
