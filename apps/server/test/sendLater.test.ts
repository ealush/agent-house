import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laterChoices, sendLaterRequest } from '../web/sendLater.ts';

const at = (iso: string) => new Date(iso);

test('quick picks: this evening only before 5 pm', () => {
  assert.deepEqual(laterChoices(at('2026-12-02T10:00:00')).map((c) => c.id), ['hour', 'evening', 'tomorrow']);
  assert.deepEqual(laterChoices(at('2026-12-02T18:30:00')).map((c) => c.id), ['hour', 'tomorrow']);
});

test('quick picks: Friday on offers Monday morning, at 9', () => {
  const c = laterChoices(at('2026-12-04T20:00:00'));
  const monday = c.find((x) => x.id === 'monday')!;
  assert.equal(new Date(monday.at * 1000).getDay(), 1);
  assert.equal(new Date(monday.at * 1000).getHours(), 9);
  assert.equal(laterChoices(at('2026-12-02T10:00:00')).some((x) => x.id === 'monday'), false);
});

test('the job: a send at a time, done once delivered', () => {
  const r = sendLaterRequest('u1', 'Fix', '\n  Rerun the checks\nthanks', 1000);
  assert.deepEqual(r.action, { kind: 'send', target: 'u1', text: '\n  Rerun the checks\nthanks' });
  assert.deepEqual(r.trigger, { kind: 'at', at: 1000 });
  assert.equal(r.policy.until, 'delivered');
  assert.equal(r.name, 'Send to Fix: Rerun the checks');
});
