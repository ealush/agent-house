// A job in words (web/jobWords.ts): a schedule is never shown as cron, its zone only when it
// isn't this device's, and the soonest job comes first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cronWords, jobGroups, nextWords, triggerWords, whenWords } from '../web/jobWords.ts';
import type { Job } from '../web/api.ts';

const GB = 'en-GB';

test('a schedule reads as you would say it', () => {
  const said: Array<[string, string | null]> = [
    ['30 2 * * *', 'Every day at 02:30'],
    ['0 9 * * 1-5', 'Weekdays at 09:00'],
    ['0 9 * * mon-fri', 'Weekdays at 09:00'],
    ['0 10 * * 1', 'Every Monday at 10:00'],
    ['0 10 * * 7', 'Every Sunday at 10:00'],
    ['15 8 * * 1,3,5', 'Mon, Wed and Fri at 08:15'],
    ['0 10 * * 6,0', 'Weekends at 10:00'],
    ['0 10 * * 0-6', 'Every day at 10:00'],
    ['0 6 1 * *', 'Monthly on the 1st at 06:00'],
    ['0 6 22 * *', 'Monthly on the 22nd at 06:00'],
    ['0 6 13 * *', 'Monthly on the 13th at 06:00'],
    ['* * * * *', 'Every minute'],
    ['*/15 * * * *', 'Every 15 minutes'],
    ['0 * * * *', 'Every hour'],
    ['5 * * * *', 'Every hour at :05'],
    ['0 */6 * * *', 'Every 6 hours'],
    // Said wrong by a simple phrase, so not said: the detail has the schedule itself.
    ['*/45 * * * *', null],
    ['0 9 1 * 1', null],
    ['0 9 * 3 *', null],
    ['0 9,17 * * *', null],
    ['0 9 * * 5-1', null],
    ['0 25 * * *', null],
    ['nonsense', null],
  ];
  for (const [expr, words] of said) assert.equal(cronWords(expr, GB), words, expr);
});

test("a schedule's zone is named only when it isn't this device's", () => {
  const cron = { kind: 'cron', expr: '0 9 * * *', tz: 'America/New_York' } as const;
  assert.equal(triggerWords(cron, [], { tz: 'America/New_York', locale: GB }), 'Every day at 09:00');
  assert.equal(triggerWords(cron, [], { tz: 'Asia/Jerusalem', locale: GB }), 'Every day at 09:00 (New York time)');
  assert.equal(triggerWords({ ...cron, expr: '0 9,17 * * *' }, [], { tz: 'America/New_York', locale: GB }), 'On a custom schedule');
});

test('every other trigger in words', () => {
  const jobs = [{ id: 'j1', name: 'Nightly tests' }];
  assert.equal(triggerWords({ kind: 'every', seconds: 7200 }, jobs), 'Every 2 hours');
  assert.equal(triggerWords({ kind: 'every', seconds: 60 }, jobs), 'Every minute');
  assert.equal(triggerWords({ kind: 'after', job: 'j1', on: 'failure' }, jobs), 'After Nightly tests fails');
  assert.equal(triggerWords({ kind: 'after', job: 'gone', on: 'any' }, jobs), 'After gone');
  assert.equal(triggerWords({ kind: 'manual' }, jobs), 'When you run it');
});

test('a moment is said as near as it is', () => {
  const now = new Date(2026, 11, 22, 23, 30).getTime();
  const at = (...d: [number, number, number, number, number]) => whenWords(new Date(...d).getTime() / 1000, { locale: GB, now });
  assert.equal(at(2026, 11, 22, 23, 45), 'today at 23:45');
  assert.equal(at(2026, 11, 23, 0, 15), 'tomorrow at 00:15');
  assert.equal(at(2026, 11, 28, 10, 0), 'Mon at 10:00');
  assert.equal(at(2026, 11, 30, 10, 0), '30 Dec at 10:00');
  assert.equal(at(2027, 0, 4, 10, 0), '4 Jan 2027 at 10:00');
});

test("the next run says only what the schedule doesn't", () => {
  const now = new Date(2026, 11, 22, 23, 30).getTime();
  const o = { locale: GB, now, tz: 'UTC' };
  const next = new Date(2026, 11, 23, 2, 30).getTime() / 1000;
  const cron = (expr: string, tz = 'UTC') => ({ trigger: { kind: 'cron' as const, expr, tz }, nextRunAt: next });
  assert.equal(nextWords(cron('30 2 * * *'), o), 'Tomorrow');
  assert.equal(nextWords(cron('30 * * * *'), o), 'Tomorrow at 02:30');
  assert.equal(nextWords(cron('30 9 * * *', 'Asia/Tokyo'), o), 'Tomorrow at 02:30', "another zone's time isn't this device's");
  assert.equal(nextWords({ trigger: { kind: 'at', at: next }, nextRunAt: next }, o), null);
  assert.equal(nextWords({ trigger: { kind: 'manual' }, nextRunAt: null }, o), null);
});

test('the soonest first, those with no time after them; what is over apart, the latest first', () => {
  const job = (name: string, o: Partial<Job>) => ({ id: name, name, state: 'scheduled', nextRunAt: null, updatedAt: 0, ...o }) as Job;
  const { live, over } = jobGroups([
    job('by hand', {}),
    job('later', { nextRunAt: 200 }),
    job('old', { state: 'done', updatedAt: 1 }),
    job('paused', { state: 'paused', nextRunAt: 150 }),
    job('soon', { nextRunAt: 100 }),
    job('failed', { state: 'failed' }),
    job('stopped', { state: 'cancelled', updatedAt: 5 }),
  ]);
  assert.deepEqual(live.map((j) => j.name), ['soon', 'paused', 'later', 'by hand', 'failed']);
  assert.deepEqual(over.map((j) => j.name), ['stopped', 'old']);
});
