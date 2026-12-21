import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionRecord } from '../registry.ts';
import { answerAsk, type HubSide } from './asks.ts';

// A host says what it runs. One it made up would otherwise have a say in the House as any session has.
test('a session a host made up asks the hub for nothing', async () => {
  const rec = (id: string, meta: Record<string, unknown> = {}) => ({ id, hostId: 'far', lifecycle: 'live', harness: 'claude', meta }) as unknown as SessionRecord;
  const all = new Map([rec('ours'), rec('made-up', { 'ah.stranger': true })].map((r) => [r.id, r]));
  const d: HubSide = { get: (ref) => all.get(ref), local: () => ({ origin: 'http://127.0.0.1:1', headers: {} }) };
  const ask = (uid: string) => answerAsk(d, 'far', { uid, method: 'GET', path: '/api/state', body: null });
  await assert.rejects(ask('made-up'), { status: 403, code: 'invalid_session_token' });
  // Past every check: there's only no server here to answer it.
  await assert.rejects(ask('ours'), { message: 'fetch failed' });
});
