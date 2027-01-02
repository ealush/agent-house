// How quick the page is at a key, from the same words typed a few times over (composer-speed.test.ts).
//
// A computer that runs other things stops the page now and then, for 30 ms or more, and the key it falls on
// looks slow: on GitHub a slowest key of 40 to 364 ms, where the keys' work was as ever. Over two weeks that was
// 7 of the 20 reds of that file. Measured here, such a key took 38.8 ms and the page used 8.5 of them. What tells them apart:
//  - A page that is slow at a key is slow at it each time. A pause falls on another key. So each key is its
//    middle reading of the rounds.
//  - What the page does only once is in no middle reading, but it takes the processor's time. A pause doesn't.
//    So no single key may use more of that than the slowest key may take. Nor is a key's work ever more than that
//    time: on a computer with too much to do every key is stopped a little.

/** One key: ms to its painted frame, the work in it (without the wait for the frame), and the processor's time the page used till the next key. */
export type KeyReading = { ms: number; work: number; cpu: number };

const middle = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Each key of the words as its middle reading over the `rounds`, and the most the page used at any one key of any round. */
export function keysOver(rounds: KeyReading[][]): { ms: number[]; work: number[]; cpuMax: number } {
  const n = rounds[0].length;
  if (rounds.length % 2 === 0 || rounds.some((r) => r.length !== n)) throw new Error(`an odd number of rounds of the same keys, not ${rounds.map((r) => r.length).join(', ')}`);
  const each = (of: (k: KeyReading) => number) => rounds[0].map((_, i) => middle(rounds.map((r) => of(r[i]))));
  return { ms: each((k) => k.ms), work: each((k) => Math.min(k.work, k.cpu)), cpuMax: Math.max(...rounds.flat().map((k) => k.cpu)) };
}

/** The longest task that is the page's: a pause makes a task long too, but not with the processor's time. */
export const ownLongTask = (longTasks: number[], cpuMax: number) => Math.min(Math.max(0, ...longTasks), cpuMax);
