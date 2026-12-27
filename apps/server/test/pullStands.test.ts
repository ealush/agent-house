// How a pull request a reply names is shown to stand (web/pullStands.ts): the mark and its words, by the
// list the app keeps too, and when the host is asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pullKey, pullStore, standing, type PullStand } from '../web/pullStands.ts';

type Case = (Pick<PullStand, 'state' | 'checks' | 'current'> | { said: 'none' | 'silent' }) & { mark: string; words: string };
const { cases } = JSON.parse(readFileSync(new URL('../../../packages/protocol/pull-stands.json', import.meta.url), 'utf8')) as { cases: Case[] };

test('a pull request’s mark and words are the shared list’s', () => {
  for (const { mark, words, ...s } of cases) assert.deepEqual(standing('said' in s ? s.said : { ...s, at: 0 }, () => '14:02'), { mark, words: words.replace('{time}', '14:02') }, JSON.stringify(s));
  const all = (['open', 'draft', 'merged', 'closed'] as const).flatMap((state) => (['pass', 'fail', 'pending', 'unknown', null] as const).map((checks) => standing({ state, checks, current: true, at: 0 }, () => '').mark));
  assert.deepEqual(new Set([...all, 'old', 'none']), new Set(cases.map((c) => c.mark)), 'every mark has a case');
});

/** A page with a clock of its own: `answers` is the host's, 'none' for no pull request, null for no word on it. */
function world(answers: (repo: string, n: number) => Partial<PullStand> | 'none' | null) {
  const start = 1_000_000_000;
  let at = start;
  let timers: { at: number; f: () => void }[] = [];
  const asked: string[] = [];
  const times: number[] = [];
  let host: 'up' | 'down' | 'hangs' = 'up';
  const store = pullStore(
    async (repo, numbers) => {
      asked.push(`${repo} ${numbers.join(',')}`);
      times.push(Math.round((at - start) / 1000));
      if (host === 'down') throw new Error('no answer');
      if (host === 'hangs') return new Promise(() => {});
      const all = numbers.map((number) => [number, answers(repo, number)] as const);
      return {
        pulls: all.flatMap(([number, a]) => (a && a !== 'none' ? [{ number, title: `T${number}`, url: '', state: 'open', checks: 'pass', at: at / 1000, current: true, ...a } as PullStand] : [])),
        none: all.flatMap(([number, a]) => (a === 'none' ? [number] : [])),
      };
    },
    () => at,
    (ms, f) => void timers.push({ at: at + ms, f }),
  );
  const settle = () => new Promise((r) => setImmediate(r));
  /** Time goes by, looked at each 5 seconds as the page does (poll.ts). */
  const later = async (ms: number) => {
    for (const end = at + ms; at < end; ) {
      at = Math.min(end, at + 50);
      const due = timers.filter((t) => t.at <= at);
      timers = timers.filter((t) => t.at > at);
      for (const t of due) t.f();
      if ((at - start) % 5_000 === 0) store.ask();
      if (due.length || (at - start) % 5_000 === 0) await settle();
    }
  };
  /** The page put away, or the computer asleep: time goes by, and nobody looks. */
  const away = (ms: number) => void (at += ms);
  const get = (n: number) => store.get(pullKey(web(n)));
  const says = (n: number) => { const w = get(n); return w && standing(w, (s) => `+${Math.round(s - start / 1000)}s`).words; };
  return { store, asked, times, later, away, get, says, host: (is: typeof host) => (host = is) };
}
const web = (number: number) => ({ repo: 'Orbit/Web', number });

test('those on screen are asked for together, once, and again while they stay', async () => {
  let checks: PullStand['checks'] = 'pending';
  const w = world((_, n) => (n === 3 ? { state: 'merged' } : n === 9 ? 'none' : { checks }));
  const told: string[] = [];
  w.store.watch(pullKey(web(1)), () => told.push('1'));
  const hides = [1, 2, 3, 9, 1].map((n) => w.store.show(web(n)));
  w.store.show({ repo: 'orbit/docs', number: 1 });
  await w.later(1_000);
  assert.deepEqual(w.asked, ['orbit/web 1,2,3,9', 'orbit/docs 1'], 'one request a repository, a name twice asked once');
  assert.equal(w.says(1), 'Checks are running');
  assert.equal(w.says(9), 'No pull request by this number');
  assert.deepEqual(told, ['1']);

  await w.later(54_000);
  assert.equal(w.asked.length, 2, 'not before its minute');
  checks = 'pass';
  await w.later(10_000);
  assert.deepEqual(w.asked.slice(2), ['orbit/web 1,2', 'orbit/docs 1'], 'not the merged one, nor what is none');
  assert.equal(w.says(1), 'Checks passed');
  assert.deepEqual(told, ['1', '1']);
  // The same again redraws nothing.
  await w.later(60_000);
  assert.equal(told.length, 2);

  // Off the screen, both of its places: not asked for any more. Back on it: at once, if it's been a while.
  hides[0]();
  await w.later(60_000);
  assert.match(w.asked.at(-2)!, /orbit\/web 1,2/, 'still in one place');
  hides[4]();
  await w.later(60_000);
  assert.deepEqual(w.asked.slice(-2), ['orbit/web 2', 'orbit/docs 1']);
  w.store.show(web(1));
  await w.later(100);
  assert.equal(w.asked.at(-1), 'orbit/web 1');
});

test('no word from GitHub isn’t "no pull request": it says so, and it’s asked again soon, then each minute', async () => {
  let up = false;
  const w = world((_, n) => (n === 9 ? 'none' : up ? {} : null));
  w.store.show(web(1));
  w.store.show(web(9));
  await w.later(1_000);
  assert.deepEqual([w.says(1), w.says(9)], ['No word from GitHub yet', 'No pull request by this number']);
  await w.later(200_000);
  assert.deepEqual(w.times, [0, 5, 15, 35, 70, 130, 190], 'after 5, 10, 20 and 35 seconds, then each minute');
  assert.ok(w.asked.slice(1).every((a) => a === 'orbit/web 1'), 'the one that is none isn’t');
  up = true;
  await w.later(60_000);
  assert.equal(w.says(1), 'Checks passed');
});

test('GitHub comes back after one look that failed: the mark is there seconds later, not minutes', async () => {
  let up = false;
  const w = world(() => (up ? {} : null));
  w.store.show(web(1));
  await w.later(1_000);
  up = true;
  await w.later(5_000);
  assert.equal(w.says(1), 'Checks passed');
});

test('without the host, what was known stands for three minutes and then says that it’s old; merged stays', async () => {
  for (const how of ['down', 'hangs'] as const) {
    const w = world((_, n) => (n === 3 ? { state: 'merged' } : {}));
    w.store.show(web(1));
    w.store.show(web(3));
    await w.later(65_000);
    w.host(how);
    await w.later(100_000);
    assert.equal(w.says(1), 'Checks passed', `${how}: one look or two that failed change nothing`);
    await w.later(100_000);
    assert.equal(w.says(1), 'Checks had passed at +60s. No word from GitHub since', how);
    await w.later(20 * 60_000);
    assert.deepEqual([w.says(1), w.says(3)], ['Checks had passed at +60s. No word from GitHub since', 'Merged'], how);
    w.host('up');
    await w.later(61_000);
    assert.equal(w.says(1), 'Checks passed', how);
  }
  // Nothing was ever known.
  const w = world(() => ({}));
  w.host('hangs');
  w.store.show(web(1));
  await w.later(9_000);
  assert.equal(w.says(1), null, 'still asking');
  await w.later(2_000);
  assert.equal(w.says(1), 'No word from GitHub yet');
});

test('the host’s last known, from another page: old at once when it’s news here, and not when it says the same', async () => {
  let old = false;
  let checks: PullStand['checks'] = 'pass';
  const w = world(() => ({ checks, ...(old ? { current: false, at: 1_000_010 } : {}) }));
  w.store.show(web(1));
  await w.later(1_000);
  old = true;
  await w.later(60_000);
  assert.equal(w.says(1), 'Checks passed');
  checks = 'fail';
  await w.later(20_000);
  assert.equal(w.says(1), 'Checks had failed at +10s. No word from GitHub since');
});

test('those first seen at different times are soon asked for together, with the host gone too', async () => {
  for (const how of ['up', 'down'] as const) {
    const w = world(() => ({}));
    for (const n of [1, 2, 3, 4]) {
      w.store.show(web(n));
      await w.later(11_000);
    }
    w.host(how);
    await w.later(120_000);
    const from = w.asked.length;
    await w.later(10 * 60_000);
    assert.ok(w.asked.length - from <= 11, `${how}: ${w.asked.length - from} questions in ten minutes`);
    assert.equal(w.asked.at(-1), 'orbit/web 1,2,3,4');
  }
});

test('a conversation opened again: what was known more than three minutes ago isn’t today’s, until there’s an answer', async () => {
  for (const how of ['up', 'down', 'hangs'] as const) {
    let checks: PullStand['checks'] = 'pass';
    const w = world((_, n) => (n === 3 ? { state: 'merged' } : n === 4 ? { state: 'closed' } : n === 9 ? 'none' : { checks }));
    const open = () => [1, 3, 4, 9].map((n) => w.store.show(web(n)));
    const close = (all: Array<() => void>) => all.forEach((hide) => hide());
    const all = () => [1, 3, 4, 9].map(w.says);
    let shown = open();
    await w.later(1_000);
    const NOW = ['Checks passed', 'Merged', 'Closed', 'No pull request by this number'];
    assert.deepEqual(all(), NOW);
    close(shown);
    await w.later(2 * 60_000);
    assert.deepEqual(all(), NOW, 'two minutes: it stands');
    w.away(60 * 60_000);
    w.host(how);
    checks = 'fail';
    // Before it's asked for, too: a page draws it first.
    assert.deepEqual(all(), [null, 'Merged', null, null], how);
    shown = open();
    assert.deepEqual(all(), [null, 'Merged', null, null], how);
    await w.later(11_000);
    const old = ['Checks had passed at +0s. No word from GitHub since', 'Merged', 'Closed at +0s. No word from GitHub since', NOW[3]];
    assert.deepEqual(all(), how === 'up' ? ['Checks failed', ...NOW.slice(1)] : old, how);
    close(shown);
  }
});

test('the page comes back after an hour: the same, for those that were on screen all along; one that stays on screen is never in doubt', async () => {
  const w = world((_, n) => (n === 4 ? { state: 'closed' } : {}));
  for (const n of [1, 4]) w.store.show(web(n));
  const told: Array<string | null> = [];
  w.store.watch(pullKey(web(4)), () => told.push(w.says(4)));
  await w.later(20 * 60_000);
  assert.deepEqual(told, ['Closed'], 'asked again every five minutes, and that isn’t seen');
  w.away(60 * 60_000);
  w.store.ask();
  assert.deepEqual([w.says(1), w.says(4)], [null, null]);
  await w.later(1_000);
  assert.deepEqual([w.says(1), w.says(4)], ['Checks passed', 'Closed']);
  assert.deepEqual(told, ['Closed', null, 'Closed'], 'its place is told each time');
});

test('its card opens: asked again now, unless it just was', async () => {
  let state: PullStand['state'] = 'closed';
  const w = world(() => ({ state }));
  w.store.show(web(1));
  await w.later(10_000);
  w.store.look(web(1));
  await w.later(100);
  assert.equal(w.asked.length, 1, 'just asked');
  state = 'open';
  await w.later(30_000);
  assert.equal(w.asked.length, 1, 'a closed one isn’t asked for each minute');
  w.store.look(web(1));
  await w.later(100);
  assert.deepEqual([w.asked.length, w.says(1)], [2, 'Checks passed'], 'reopened');
});

test('more than one request may name are asked for in parts', async () => {
  const w = world(() => ({}));
  for (let n = 1; n <= 120; n++) w.store.show(web(n));
  await w.later(100);
  assert.deepEqual(w.asked.map((a) => a.split(',').length), [50, 50, 20]);
});
