import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localWindows } from './local.ts';
import { claudeWindows, latestClaudeWindows, panelWindows } from './windows.ts';
import { parseUsageLine } from './ingest.ts';
import { DEFAULT_USAGE, UsageService } from './service.ts';

const fetchedAtMs = Date.parse('2026-12-28T21:21:50Z');
const resets_at = '2027-01-02T04:00:00+00:00';
const weekly = { kind: 'weekly_all', percent: 81, percent_precise: 80.2, resets_at };
const fable = { kind: 'weekly_scoped', percent: 0, is_active: false, scope: { model: { display_name: 'Fable' } }, resets_at };
const profile = {
  oauthAccount: { accountUuid: 'current' },
  cachedUsageUtilization: {
    accountUuid: 'current', fetchedAtMs,
    utilization: { seven_day: { utilization: 81, resets_at }, limits: [weekly, fable], extra_usage: { utilization: 53 } },
  },
};

test('Claude /usage includes the shared week once and the unused Fable week, without unrelated profile fields', () => {
  const common = { harness: 'claude', provider: 'anthropic', windowMinutes: 10080, resetsAt: Date.parse(resets_at) / 1000, observedAt: fetchedAtMs / 1000, source: 'provider_telemetry' };
  assert.deepEqual(claudeWindows(profile), [
    { ...common, window: 'Weekly (all models)', usedPercent: 81 },
    { ...common, window: 'Weekly (Fable)', usedPercent: 0 },
  ]);
  assert.deepEqual(claudeWindows({ ...profile, oauthAccount: { accountUuid: 'previous' } }), []);
  assert.deepEqual(claudeWindows({ ...profile, oauthAccount: null }), []);
});

test('Claude session and weekly windows are independent, including legacy scopes. Missing data never becomes zero', () => {
  const utilization = {
    five_hour: { utilization: 1 },
    seven_day: { utilization: null },
    seven_day_opus: { utilization: 83 },
    seven_day_sonnet: { utilization: '6' },
    limits: [null, fable, { ...fable, kind: 'five_hour_scoped', percent: 18 }, { ...weekly, percent: -1 }, { ...weekly, resets_at: 'later' }],
  };
  const rows = claudeWindows({ cachedUsageUtilization: { fetchedAtMs, utilization } });
  assert.deepEqual(rows.map((w) => [w.window, w.windowMinutes, w.usedPercent]), [
    ['Weekly (Fable)', 10080, 0], ['Session (Fable)', 300, 18], ['Session (all models)', 300, 1], ['Weekly (Opus)', 10080, 83],
  ]);
});

test('the current Omarchy report uses fractions, including zero. Ignore stale, wrong-agent and malformed readings', () => {
  const data = { schemaVersion: 1, ready: true, id: 'agy', limitsFetchedAt: fetchedAtMs, limits: [
    { title: 'Session', percent: 0, resetsAt: resets_at }, { label: 'Weekly', percent: 0.81 },
    { label: 'Other', percent: 2 }, { label: 'Missing' }, { label: 'bad\nname', percent: 1 },
  ] };
  assert.deepEqual(panelWindows('agy', data).map((w) => [w.harness, w.window, w.usedPercent, w.source]), [['gemini', 'Session', 0, 'omarchy'], ['gemini', 'Weekly', 81, 'omarchy']]);
  assert.deepEqual(panelWindows('agy', { ...data, limitsStale: true }), []);
  assert.deepEqual(panelWindows('grok', data), []);
});

test('Usage reads the configured account again without a transcript pass. An unreadable profile cannot hide another agent', async () => {
  const home = mkdtempSync(join(tmpdir(), 'usage-'));
  const dir = join(home, 'other');
  const panel = join(home, 'state', 'omarchy', 'agents', 'usage');
  const env = { CLAUDE_CONFIG_DIR: dir, XDG_STATE_HOME: join(home, 'state') };
  mkdirSync(dir);
  mkdirSync(panel, { recursive: true });
  writeFileSync(join(home, '.claude.json'), JSON.stringify(profile));
  assert.equal((await localWindows(home, {})).length, 2);
  assert.deepEqual(await localWindows(home, env), []);
  writeFileSync(join(dir, '.claude.json'), JSON.stringify(profile));
  assert.equal((await localWindows(home, env)).length, 2);
  writeFileSync(join(dir, '.claude.json'), '{');
  writeFileSync(join(panel, 'grok.json'), JSON.stringify({ schemaVersion: 1, ready: true, id: 'grok', limitsFetchedAt: fetchedAtMs, limits: [{ label: 'Weekly', percent: 0.56 }] }));
  assert.deepEqual((await localWindows(home, env)).map((w) => w.harness), ['grok']);
});

test('model limits cannot pause a harness. Expired and old samples disappear, and the latest shared window wins', async () => {
  const t = Math.floor(Date.now() / 1000);
  const codex = (limit_id: string, used_percent: number, resets_at: number, limit_name?: string) => {
    const rate_limits = { limit_id, limit_name, primary: { used_percent, resets_at, window_minutes: 300 } };
    const { limits: [w] } = parseUsageLine('codex', JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits } }), {});
    return { ...w, harness: 'codex', observedAt: t, provider: 'openai', source: 'provider_telemetry' };
  };
  const samples = [codex('codex', 2, t + 60), codex('spark', 100, t + 90, 'Spark'), codex('expired', 100, t), codex('codex', 100, t + 120)];
  const db = { rateLimitSample: { findMany: async () => samples } };
  const local = claudeWindows(profile).map((w) => ({ ...w, resetsAt: t + 120, usedPercent: 100, observedAt: w.window.includes('Fable') ? t : t - 86401 }));
  const svc = new UsageService(db as any, { host: () => 'h', config: () => DEFAULT_USAGE, transcripts: async () => [], uidOf: () => null, localWindows: async () => local, liveLimits: () => [] });
  assert.deepEqual((await svc.limits()).windows.map((w) => [w.window, w.usedPercent]), [['primary', 2], ['Spark primary', 100], ['Weekly (Fable)', 100]]);
  assert.equal(await svc.knownLimit('codex'), null);
  assert.equal(await svc.knownLimit('claude'), null);
  samples.shift();
  assert.equal((await svc.knownLimit('codex'))?.until, t + 120);
});

test('a fresher Claude panel reading refreshes only that account and scope, without duplicating the week', () => {
  const current = { ...profile, oauthAccount: { accountUuid: 'current', emailAddress: 'me@example.org' } };
  const data = { id: 'claude', schemaVersion: 1, ready: true, accountName: 'me@example.org', limitsFetchedAt: fetchedAtMs + 60000, limits: [
    { label: 'Weekly (7-day)', percent: 0.84 }, { title: 'Fable Weekly', percent: 0.01 },
  ] };
  assert.deepEqual(latestClaudeWindows(current, data).map((w) => [w.window, w.usedPercent]), [['Weekly (all models)', 84], ['Weekly (Fable)', 1]]);
  assert.deepEqual(latestClaudeWindows(current, { ...data, accountName: 'someone@example.org' }), claudeWindows(current));
  assert.deepEqual(latestClaudeWindows(current, { ...data, limitsFetchedAt: fetchedAtMs - 1 }), claudeWindows(current));
});
