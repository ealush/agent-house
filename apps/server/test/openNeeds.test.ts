// Which requests stand open, and where (web/openNeeds.ts): what holds whatever comes, in any order, however often the page draws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Win } from '../web/api.ts';
import { ANSWERED_MS, BARE_MS, HAND_MS, nothingOpen, OPEN, openNext, type Asked, type Now, type Open } from '../web/openNeeds.ts';

const asking = (key: string, ask: number) => ({ key, title: key, asks: { uid: key, askId: `${key}${ask}` } as Win });

/** The page: it draws, and remembers what stood. `press`: a line, by its owner. */
function page() {
  let was: Open = nothingOpen('');
  let pressed: string[] = [];
  return {
    press: (key: string) => void pressed.push(key),
    draw(items: Asked[], now: Omit<Now, 'pressed' | 'yourNextPart'>, space = '') {
      const all: Now = { ...now, pressed, yourNextPart: () => false };
      const out = openNext(was, items, space, all);
      assert.deepEqual(openNext(was, items, space, all), out, 'a drawing thrown away leaves nothing behind');
      was = out.next;
      pressed = [];
      return { shown: out.next.shown, place: out.next.place, after: out.after, second: out.second, waits: out.waits };
    },
  };
}

/** The same numbers each run: a red one is found again by its seed. */
const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

type Does = 'asks' | 'goes' | 'asks again' | 'your answer: goes' | 'your answer: asks on' | 'your answer: the host is slow' | 'your yes refused' | 'line pressed' | 'nothing';
const DOES: Does[] = ['asks', 'asks', 'goes', 'goes', 'asks again', 'your answer: goes', 'your answer: asks on', 'your answer: the host is slow', 'your yes refused', 'line pressed', 'line pressed', 'nothing'];

/** One sequence of thirty, on up to four sessions. */
function walk(seed: number, seen: Map<string, number>) {
  const roll = dice(seed);
  const one = <T,>(all: readonly T[]): T => all[Math.floor(roll() * all.length)]!;
  const it = page();
  const asks = new Map<string, number>();
  let order: string[] = [];
  let at = 10_000;
  let count = 0;
  let answered = { key: '', at: -Infinity };
  /** The answer that a card has gone by already. */
  let spent = -Infinity;
  const refused = new Set<string>();
  let shown: string[] = [];
  let asked = new Map<string, number>();
  let place: Open['place'] = null;
  /** The last request that went from an open card, and when. */
  let left = { at: -Infinity, yours: false };
  let first = true;
  const story: string[] = [];
  const told = (rule: string) => `${rule}\nseed ${seed}\n${story.join('\n')}`;
  for (let step = 0; step < 30; step++) {
    at += one([0, 16, 300, 300, 2000, 6000]);
    const pressed: string[] = [];
    // One thing, sometimes two in the same moment.
    for (let i = 0; i < one([1, 1, 2]); i++) {
      const does = one(DOES);
      const lines = order.filter((k) => !shown.includes(k) && asks.has(k));
      const open = shown.filter((k) => asks.has(k) && asks.get(k) === asked.get(k));
      const key = does === 'asks' ? one(['A', 'B', 'C', 'D'].filter((k) => !asks.has(k)).concat('')) : does === 'line pressed' ? one(lines) : does.startsWith('your') ? one(open) : one([...asks.keys()]);
      if (!key && does !== 'nothing') continue;
      story.push(`${at} ${key ?? ''} ${does}`);
      seen.set(does, (seen.get(does) ?? 0) + 1);
      if (does === 'asks' || does === 'asks again' || does === 'your answer: asks on' || does === 'your yes refused') asks.set(key!, ++count);
      if (does === 'goes' || does === 'your answer: goes') asks.delete(key!);
      if (does.startsWith('your answer')) answered = { key: key!, at };
      if (does === 'your yes refused') refused.add(`${key}${count}`);
      if (does === 'line pressed') pressed.push(key!), it.press(key!);
    }
    order = [...order.filter((k) => asks.has(k)), ...[...asks.keys()].filter((k) => !order.includes(k))];
    const items = order.map((k) => asking(k, asks.get(k)!));
    const draws = 1 + one([1, 2, 3]);
    const near = one([true, false]);
    for (let d = 0; d < draws; d++) {
      const out = it.draw(items, { at, answered, rests: (w) => refused.has(w?.askId ?? ''), near: () => near });
      story.push(`   ${items.map((n) => `${n.asks!.askId}${out.shown.includes(n.key) ? '*' : ''}`).join(' ')}${out.place ? `  ${out.place.key} ${out.place.line ? 'at its line' : `under ${out.place.under}`} (${out.place.n})` : ''}`);
      const went = shown.filter((k) => asks.get(k) !== asked.get(k));
      if (went.length) {
        const yours = went.includes(answered.key) && answered.at !== spent && at - answered.at < ANSWERED_MS;
        if (yours) spent = answered.at;
        left = { at, yours };
      }
      const wasThere = shown.filter((k) => asks.has(k) && asks.get(k) === asked.get(k));
      for (const k of wasThere) assert.ok(out.shown.includes(k), told(`${k} was open, nobody touched it, and it closed`));
      for (const k of pressed) if (asks.has(k)) assert.ok(out.shown.includes(k), told(`${k}'s line was pressed, and it isn't open`));
      if (out.second) {
        const k = out.second;
        assert.ok(out.shown.length === OPEN && out.shown.includes(k), told(`${k} opens as the second, and ${out.shown} are open`));
        const over = out.shown.filter((o) => o !== k && order.indexOf(o) > order.indexOf(k));
        assert.deepEqual(over, [], told(`${k} opens by itself over one that's open, and pushes it down`));
        assert.ok(first || !near, told(`${k} opens by itself under a hand`));
        assert.ok(first || at - left.at >= (left.yours ? HAND_MS : BARE_MS), told(`${k} opens by itself right after another went`));
        seen.set('a second one', (seen.get('a second one') ?? 0) + 1);
      }
      for (const k of out.shown.filter((k) => !wasThere.includes(k) && !pressed.includes(k) && k !== out.second)) {
        const own = out.place?.key === k && out.place.n !== place?.n;
        const why = refused.has(`${k}${asks.get(k)}`) ? 'it rests' : left.yours && (out.after || k === answered.key) ? 'after your answer' : own ? 'in a place of its own' : at - left.at >= BARE_MS ? 'nothing stood there' : null;
        assert.ok(why, told(`${k}${asks.get(k)} stands open where another stood`));
        // Beside one that stays, only a press opens another; the same card may ask on after your answer.
        if (wasThere.length) assert.ok(shown.includes(k) && why !== 'in a place of its own', told(`${k}${asks.get(k)} opened by itself beside ${wasThere}`));
        seen.set(why!, (seen.get(why!) ?? 0) + 1);
      }
      [shown, place, asked] = [out.shown, out.place, new Map(asks)];
      first = false;
    }
  }
}

test('whatever comes, and however often the page draws: none opens where another stood, a pressed line opens, an open card stays', () => {
  const seen = new Map<string, number>();
  for (let seed = 1; seed <= 5000; seed++) walk(seed, seen);
  for (const what of [...DOES, 'it rests', 'after your answer', 'in a place of its own', 'nothing stood there', 'a second one']) assert.ok((seen.get(what) ?? 0) > 200, `${what}: ${seen.get(what)}`);
});

test('an answer of yours counts for the card that went by it, not for what goes there after', () => {
  const it = page();
  const [rests, near] = [() => false, () => true];
  it.draw([asking('A', 1)], { at: 1000, answered: { key: '', at: -Infinity }, rests, near });
  const answered = { key: 'A', at: 2000 };
  assert.equal(it.draw([asking('A', 2)], { at: 2100, answered, rests, near }).place, null, 'it asks on after your answer');
  const { shown, place } = it.draw([asking('A', 3)], { at: 4000, answered, rests, near });
  assert.deepEqual([shown, place?.under], [['A'], 'A'], 'asked something else with no answer of yours: under its own place');
});

/** Named sequences. Each step is drawn three times, and says the same each time; `after` is told by the first. */
function told() {
  const it = page();
  let answered = { key: '', at: -Infinity };
  const refused = new Set<string>();
  let near = true;
  return {
    /** A hand is at the list until it says so. */
    away: () => void (near = false),
    back: () => void (near = true),
    press: it.press,
    answer: (key: string, at: number) => void (answered = { key, at }),
    refuse: (key: string, ask: string) => void ((answered = { key: '', at: -Infinity }), refused.add(ask)),
    rested: () => refused.clear(),
    at(at: number, asks: string, space = '') {
      const items = asks.split(' ').filter(Boolean).map((a) => asking(a[0]!, Number(a[1])));
      const draw = () => it.draw(items, { at, answered, rests: (w) => refused.has(w?.askId ?? ''), near: () => near }, space);
      const first = draw();
      for (let i = 0; i < 2; i++) assert.deepEqual({ ...draw(), after: first.after, second: first.second, waits: first.waits }, first, 'drawn again, it says the same');
      return { open: first.shown.join(' '), place: first.place && (first.place.line ? 'its line' : `under ${first.place.under}`), after: first.after };
    },
  };
}
/** A and B, both open. */
function both() {
  const t = told();
  assert.equal(t.at(1000, 'A1 B1').open, 'A B');
  return t;
}

test('two open, the first asks something else in one step: a line, and it opens at a press', () => {
  const t = both();
  assert.equal(t.at(3000, 'A2 B1').open, 'B');
  assert.equal(t.at(9000, 'A2 B1').open, 'B');
  t.press('A');
  assert.equal(t.at(9500, 'A2 B1').open, 'B A');
});
test('two open, both ask something else in one step: one opens under both, the other is a line', () => {
  assert.deepEqual(both().at(3000, 'A2 B2'), { open: 'A', place: 'under B', after: false });
});
test('a line that asked something else, twice, when the open one goes by itself: below it, it opens where its line stands; over it, it stays a line', () => {
  const below = both();
  below.at(3000, 'A1 B2');
  below.at(3300, 'A1 B3');
  assert.deepEqual(below.at(3600, 'B3'), { open: 'B', place: 'its line', after: false });
  const over = both();
  over.at(3000, 'A2 B1');
  over.at(3300, 'A3 B1');
  assert.deepEqual(over.at(3600, 'A3'), { open: '', place: null, after: false });
});
test('a line pressed in the very step its session asks something else opens', () => {
  const t = told();
  t.at(1000, 'A1');
  t.at(1500, 'A1 B1');
  t.press('B');
  assert.equal(t.at(2000, 'A1 B2').open, 'A B');
});
test('all gone for a moment, and back as they were: one opens, clear of where they stood', () => {
  const t = both();
  t.at(3000, '');
  assert.deepEqual(t.at(3016, 'A1 B1'), { open: 'A', place: 'under B', after: false });
});
test('your answer, and a slow host: one that comes meanwhile is a line, and opens as after your answer once yours has gone', () => {
  const t = told();
  t.at(1000, 'A1');
  t.answer('A', 2000);
  assert.equal(t.at(2300, 'A1 B1').open, 'A');
  assert.deepEqual(t.at(4000, 'B1'), { open: 'B', place: null, after: true });
});
test('your answer is refused beside another open one: the new one rests in its place, and stays open when that ends', () => {
  const t = both();
  t.answer('A', 3000);
  t.refuse('A', 'A2');
  assert.equal(t.at(3100, 'A2 B1').open, 'A B');
  t.rested();
  assert.equal(t.at(5200, 'A2 B1').open, 'A B');
});
test('another Space chosen and back: a line that asked something else is one still', () => {
  const t = both();
  t.at(3000, 'A2 B1');
  assert.equal(t.at(4000, 'B1', 'orbit').open, 'B');
  assert.equal(t.at(5000, 'A2 B1').open, 'B');
});
test('your answer turns out refused once the next one has opened: that one stays as it is', () => {
  const t = told();
  t.at(1000, 'A1');
  t.answer('A', 2000);
  assert.equal(t.at(2100, 'B1').after, true);
  t.refuse('A', 'A2');
  assert.deepEqual(t.at(2400, 'B1 A2'), { open: 'B', place: null, after: false });
});

test('the page opens with the first two open, the others are lines', () => {
  assert.equal(told().at(1000, 'A1 B1 C1 D1').open, 'A B');
  assert.equal(told().at(1000, 'A1').open, 'A');
});
test('one that comes later goes under what is open: a line while a hand is near, open once it is not, and a third stays a line', () => {
  const t = told();
  t.at(1000, 'A1');
  assert.equal(t.at(9000, 'A1 B1').open, 'A');
  t.away();
  assert.equal(t.at(9100, 'A1 B1').open, 'A B');
  assert.equal(t.at(20_000, 'A1 B1 C1').open, 'A B');
});
test('your answer sends the first away: the next line waits for your hand to go, and for a second at least', () => {
  const t = told();
  t.at(1000, 'A1 B1 C1');
  t.answer('A', 2000);
  assert.equal(t.at(2100, 'B1 C1').open, 'B');
  t.away();
  assert.equal(t.at(2100 + HAND_MS - 1, 'B1 C1').open, 'B', 'too soon');
  t.back();
  assert.equal(t.at(8000, 'B1 C1').open, 'B', 'the hand is near');
  t.away();
  assert.equal(t.at(8100, 'B1 C1').open, 'B C');
});
test('the second goes by itself: nothing opens in its place for as long as a finger may be on its way to it', () => {
  const t = told();
  t.at(1000, 'A1 B1 C1');
  t.away();
  assert.equal(t.at(9000, 'A1 C1').open, 'A');
  assert.equal(t.at(9000 + BARE_MS - 1, 'A1 C1').open, 'A');
  assert.equal(t.at(9000 + BARE_MS, 'A1 C1').open, 'A C');
});
test('a line over the open one never opens by itself: it would push that down', () => {
  const t = both();
  t.at(3000, 'A2 B1');
  t.away();
  assert.equal(t.at(60_000, 'A2 B1').open, 'B');
  assert.equal(t.at(60_100, 'A2 B1 C1').open, 'B C');
});
test('three you opened stay open, and no other opens beside them', () => {
  const t = told();
  t.at(1000, 'A1 B1 C1 D1');
  t.press('C');
  t.away();
  assert.equal(t.at(20_000, 'A1 B1 C1 D1').open, 'A B C');
  assert.equal(t.at(40_000, 'A1 B1 C1 D1').open, 'A B C');
});
