// Usage: what's counted (once), from where, what it would cost at list price, and
// what stays unknown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseUsageLine, readFrom, type ParseState } from './usage/ingest.ts';
import { estimate, priceOf } from './usage/prices.ts';
import { ensureMigrated, getDb } from './db.ts';
import { UsageService, DEFAULT_USAGE } from './usage/service.ts';

const claude = (id: string, model = 'claude-opus-5-5', ts = '2026-11-14T10:00:00Z') => JSON.stringify({ type: 'assistant', timestamp: ts, message: { id, model, content: [], usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 300 } } });
const codexTurn = (model: string) => JSON.stringify({ type: 'turn_context', payload: { model } });
const codexCount = (ts = '2026-11-14T10:00:00Z', used = 12.5) => JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 3000, cached_input_tokens: 2000, output_tokens: 400, reasoning_output_tokens: 100 } }, rate_limits: { primary: { used_percent: used, window_minutes: 300, resets_in_seconds: 3600 } } } });

test('parse: a Claude message counts once however many lines it spans; Codex splits cached input and carries its model', () => {
  const st: ParseState = {};
  assert.equal(parseUsageLine('claude', claude('msg_a'), st).usage?.inputTokens, 1000);
  assert.equal(parseUsageLine('claude', claude('msg_a'), st).usage, null, 'the same message on its next line');
  assert.equal(parseUsageLine('claude', claude('msg_b'), st).usage?.cacheReadTokens, 5000);
  assert.equal(parseUsageLine('claude', JSON.stringify({ type: 'assistant', message: { id: 'x', model: '<synthetic>', usage: { input_tokens: 1 } } }), st).usage, null, 'synthetic lines are not usage');
  const cx: ParseState = {};
  parseUsageLine('codex', codexTurn('gpt-5.5-codex'), cx);
  const ev = parseUsageLine('codex', codexCount(), cx, Date.parse('2026-11-14T10:00:00Z'));
  assert.deepEqual([ev.usage?.model, ev.usage?.inputTokens, ev.usage?.cacheReadTokens, ev.usage?.outputTokens, ev.usage?.reasoningTokens], ['gpt-5.5-codex', 1000, 2000, 400, 100]);
  assert.equal(ev.limits[0].window, 'primary');
  assert.equal(ev.limits[0].resetsAt, Math.floor(Date.parse('2026-11-14T10:00:00Z') / 1000) + 3600);
  // pi and copilot carry their model and per-turn tokens.
  const piSt: ParseState = {};
  parseUsageLine('pi', JSON.stringify({ type: 'model_change', modelId: 'gpt-6.3-astra' }), piSt);
  const piEv = parseUsageLine('pi', JSON.stringify({ type: 'message', id: 'n1', timestamp: '2026-12-12T10:00:00Z', data: { role: 'assistant', usage: { input: 1200, output: 300, cacheRead: 400, cacheWrite: 0 } } }), piSt);
  assert.deepEqual([piEv.usage?.model, piEv.usage?.inputTokens, piEv.usage?.outputTokens, piEv.usage?.cacheReadTokens], ['gpt-6.3-astra', 1200, 300, 400]);
  const copSt: ParseState = {};
  parseUsageLine('copilot', JSON.stringify({ type: 'session.model_change', data: { newModel: 'claude-sonnet-5-5' } }), copSt);
  const copEv = parseUsageLine('copilot', JSON.stringify({ type: 'assistant.message', id: 'e4', timestamp: '2026-12-12T10:00:00Z', data: { messageId: 'm1', outputTokens: 250, inputTokens: 800 } }), copSt);
  assert.deepEqual([copEv.usage?.model, copEv.usage?.inputTokens, copEv.usage?.outputTokens], ['claude-sonnet-5-5', 800, 250]);
  assert.equal(parseUsageLine('gemini', claude('z'), {}).usage, null, 'agents that record no usage: unknown, not zero');
});

test('prices: list price with its basis, your price over it, and no price for what isn’t known', () => {
  const t = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 };
  const opus = priceOf('claude-opus-5-5');
  assert.equal(opus?.basis, 'list_price');
  assert.equal(estimate(t, opus), 4 + 20 + 0.2 + 5);
  assert.deepEqual(priceOf('claude-opus-5-6')?.price, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 });
  assert.deepEqual(priceOf('claude-sonnet-5-6')?.price, { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 });
  assert.equal(estimate({ ...t, cacheWrite1hTokens: 750_000 }, opus), 4 + 20 + 0.2 + 0.25 * 5 + 0.75 * 8, 'a write kept for an hour is twice the input, one for five minutes 1.25 times');
  const own = { mine: { input: 1, output: 2, cacheWrite: 3 } };
  assert.equal(estimate({ ...t, cacheWrite1hTokens: 1_000_000 }, priceOf('mine', own)), 1 + 2 + 1 + 3, 'your one price for a cache write is for both');
  assert.equal(priceOf('claude-opus-4-8-20260101')?.price.input, 5, 'a dated id names its model');
  assert.equal(priceOf('claude-fable-5-2')?.price.input, 8);
  assert.equal(priceOf('gpt-6.3-astra')?.price.output, 40);
  assert.equal(priceOf('gpt-6.3-astra')?.price.cacheRead, 0.4);
  assert.equal(priceOf('gpt-5.5-codex'), null, 'unknown or legacy model has no built-in price');
  assert.equal(priceOf('gpt-5.5-codex', { 'gpt-5.5-codex': { input: 1, output: 8 } })?.basis, 'configured');
});

test('readFrom: only whole lines, a cut line read again next time', async () => {
  const f = join(mkdtempSync(join(tmpdir(), 'ah-usage-')), 't.jsonl');
  writeFileSync(f, 'one\ntwo\nthr');
  const r = await readFrom(f, 0);
  assert.deepEqual(r!.lines, ['one', 'two']);
  appendFileSync(f, 'ee\n');
  const r2 = await readFrom(f, r!.next);
  assert.deepEqual(r2!.lines, ['three']);
});

test('the service: incremental, never double, copies skipped, rewrites recounted, limits and export honest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-usage-'));
  const dbPath = join(dir, 'ah.db');
  await ensureMigrated(dbPath);
  const db = getDb(dbPath);
  const claudeFile = join(dir, 'c1.jsonl');
  const codexFile = join(dir, 'x1.jsonl');
  const copyFile = join(dir, 'c2.jsonl');
  writeFileSync(claudeFile, [claude('m1'), claude('m1'), claude('m2')].join('\n') + '\n');
  writeFileSync(codexFile, [codexTurn('gpt-5.5-codex'), codexCount(), codexCount(new Date().toISOString(), 100)].join('\n') + '\n');
  writeFileSync(copyFile, [claude('m1'), claude('m2')].join('\n') + '\n');
  const files = [
    { harness: 'claude', harnessId: 'c1', file: claudeFile, updatedAt: Math.floor(Date.now() / 1000) },
    { harness: 'codex', harnessId: 'x1', file: codexFile, updatedAt: Math.floor(Date.now() / 1000) },
    { harness: 'claude', harnessId: 'c2', file: copyFile, updatedAt: Math.floor(Date.now() / 1000) },
  ];
  const svc = new UsageService(db, { host: () => 'h', transcripts: async () => files, uidOf: () => null, config: () => ({ ...DEFAULT_USAGE, billing: { anthropic: 'subscription' } }), liveLimits: () => [] });
  await svc.copied(copyFile); // a fork: its history was counted where it happened
  await svc.ingest();
  await svc.ingest(); // nothing new: nothing added
  // Through today: the 100% reading is written now (the limit needs a fresh one), and a range
  // that ended on 30 November left it out from 1 December on.
  const to = new Date().toISOString().slice(0, 10) > '2026-11-30' ? new Date().toISOString().slice(0, 10) : '2026-11-30';
  const byModel = await svc.report({ from: '2026-11-01', to, by: 'model' });
  const opus = byModel.rows.find((r) => r.key === 'claude-opus-5-5')!;
  assert.deepEqual([opus.tokens.input, opus.messages, opus.sessions], [2000, 2, 1], 'two messages, once each, one conversation (the copy added nothing)');
  assert.equal(opus.cost.basis, 'list_price');
  assert.equal(opus.cost.billing, 'subscription', 'your billing, said beside the estimate');
  assert.equal(opus.cost.estimateUsd, Math.round(((2000 * 4 + 400 * 20 + 10000 * 0.2 + 600 * 5) / 1e6) * 100) / 100);
  const gpt = byModel.rows.find((r) => r.key === 'gpt-5.5-codex')!;
  assert.equal(gpt.cost.estimateUsd, null, 'no price: no number');
  assert.equal(gpt.cost.unpricedTokens, 2 * (1000 + 2000 + 400));
  appendFileSync(copyFile, claude('m3') + '\n'); // new work in the fork counts
  await svc.ingest();
  assert.equal((await svc.report({ from: '2026-11-01', to, by: 'session' })).rows.find((r) => r.key === 'claude:c2')!.messages, 1);
  writeFileSync(claudeFile, claude('m9') + '\n'); // rewritten: counted again from scratch, not added
  await svc.ingest();
  assert.equal((await svc.report({ from: '2026-11-01', to, by: 'session' })).rows.find((r) => r.key === 'claude:c1')!.messages, 1);
  const lim = await svc.limits();
  assert.equal(lim.windows[0].source, 'provider_telemetry');
  assert.equal(lim.windows[0].usedPercent, 100);
  assert.deepEqual((await svc.knownLimit('codex'))?.why, 'primary window at 100%');
  assert.equal(await svc.knownLimit('claude'), null);
  const csv = await svc.export('csv');
  assert.match(csv.split('\n')[0], /^day,host,conversation/);
  assert.ok(csv.includes('local_telemetry'));
});

/** A Claude message that wrote 1000 to the cache, `hour` of it for an hour. */
const wrote = (id: string, hour: number | null) => JSON.stringify({ type: 'assistant', timestamp: '2026-11-14T10:00:00Z', message: { id, model: 'claude-opus-5-5', content: [], usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 1000, ...(hour === null ? {} : { cache_creation: { ephemeral_5m_input_tokens: 1000 - hour, ephemeral_1h_input_tokens: hour } }) } } });

test('cache writes for an hour are told apart, also in what was counted before they were: each transcript read again once, nothing added', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-usage-'));
  const dbPath = join(dir, 'ah.db');
  // The database as it was, counted by the ah before this one.
  const before = join(dir, 'prisma');
  cpSync(fileURLToPath(new URL('../prisma', import.meta.url)), before, { recursive: true });
  rmSync(join(before, 'migrations', '20261227010000_hour_cache_writes'), { recursive: true });
  await ensureMigrated(dbPath, join(before, 'schema.prisma'));
  const file = (id: string, lines: string[]) => {
    const f = join(dir, `${id}.jsonl`);
    writeFileSync(f, lines.join('\n') + '\n');
    return { harness: 'claude', harnessId: id, file: f, updatedAt: Math.floor(Date.now() / 1000), size: lines.join('\n').length + 1 };
  };
  const old = file('old', [wrote('m1', 1000), wrote('m1', 1000), wrote('m2', 500)]);
  // A fork's: two messages were counted where they happened, and one here.
  const fork = file('fork', [wrote('m1', 1000), wrote('m2', 1000), wrote('m3', 1000)]);
  const gone = { harness: 'claude', harnessId: 'gone', file: join(dir, 'gone.jsonl'), updatedAt: 0, size: 10 };
  const raw = new DatabaseSync(dbPath);
  const rows = raw.prepare(`INSERT INTO "UsageDaily" (id, day, convKey, harness, provider, model, cacheWriteTokens, messages) VALUES (?, '2026-11-14', ?, 'claude', 'anthropic', 'claude-opus-5-5', ?, ?)`);
  const cursors = raw.prepare(`INSERT INTO "UsageCursor" (file, "offset") VALUES (?, ?)`);
  for (const [t, tokens, messages] of [[old, 2000, 2], [fork, 1000, 1], [gone, 1000, 1]] as const) {
    rows.run(`2026-11-14|claude:${t.harnessId}|claude-opus-5-5`, `claude:${t.harnessId}`, tokens, messages);
    cursors.run(t.file, t.size);
  }
  raw.close();
  // Written to since, by the time the new ah reads it.
  appendFileSync(old.file, wrote('m4', 0) + '\n' + wrote('m5', null) + '\n');

  await ensureMigrated(dbPath);
  const svc = new UsageService(getDb(dbPath), { host: () => 'h', transcripts: async () => [old, fork], uidOf: () => null, config: () => DEFAULT_USAGE, liveLimits: () => [] });
  const costs = async () => Object.fromEntries((JSON.parse(await svc.export('json', { from: '2026-11-01', to: '2026-11-30' })).rows as Array<Record<string, number | string>>).map((r) => [r.conversation, [r.cache_write_tokens, r.cache_write_1h_tokens, r.messages, r.estimate_usd]]));
  const want = {
    'claude:old': [4000, 1500, 4, (2500 * 5 + 1500 * 8) / 1e6],
    'claude:fork': [1000, 1000, 1, 0.008],
    // Its transcript is no more: nothing says which they were.
    'claude:gone': [1000, 0, 1, 0.005],
  };
  await svc.ingest();
  assert.deepEqual(await costs(), want);
  await svc.ingest();
  appendFileSync(fork.file, wrote('m6', 200) + '\n');
  await svc.ingest();
  assert.deepEqual(await costs(), { ...want, 'claude:fork': [2000, 1200, 2, (800 * 5 + 1200 * 8) / 1e6] });
});
