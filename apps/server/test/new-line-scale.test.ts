// The limit on a new line in the composer, on GitHub's own numbers: none of them is past it, and a
// line made slower is, on a quick runner as on a slow one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newLineThere, PHONE_NEW_LINE, USUAL_KEY } from './ui/newLineScale.ts';

/** [a plain key, a new line], ms, medians: the phone at 4× CPU, 167 runs on GitHub up to 25 December 2026. */
const RUNS: [number, number][] = [
  [7.4, 22.2], [7.6, 24.7], [7.7, 30], [8, 21.7], [9.5, 23.9], [9.6, 23], [9.8, 26.9], [9.9, 21.6], [9.9, 21.6],
  [10.1, 29], [10.3, 28.5], [10.4, 25.7], [10.9, 25.7], [10.9, 29.1], [11.1, 27.8], [11.2, 31.9], [11.4, 32.4],
  [11.6, 26], [11.8, 32.5], [12.2, 29.4], [12.3, 33.6], [12.4, 29], [12.4, 33.9], [12.5, 32.6], [13.3, 28.3],
  [13.4, 30.7], [13.5, 31], [13.6, 40.8], [13.8, 28.4], [13.8, 31.1], [13.8, 33.5], [14, 31.7], [14, 32.2], [14.6, 35],
  [14.6, 37], [14.7, 36.3], [14.8, 28.8], [14.8, 30.5], [14.9, 29], [14.9, 32.4], [14.9, 36.9], [14.9, 38], [15, 38],
  [15.1, 36.1], [15.2, 32.9], [15.2, 36.2], [15.2, 36.4], [15.2, 36.7], [15.2, 37.5], [15.3, 34.5], [15.4, 35.2],
  [15.4, 39.9], [15.5, 29], [15.5, 31], [15.5, 38.1], [15.7, 38.1], [15.7, 40.6], [15.8, 32.2], [15.8, 33],
  [15.9, 37.7], [15.9, 40.5], [16, 31.4], [16, 35.8], [16, 36.1], [16.1, 38], [16.2, 33.6], [16.2, 41.8], [16.3, 34.3],
  [16.3, 38.6], [16.4, 31.4], [16.4, 36.2], [16.4, 38], [16.4, 38.5], [16.5, 37.1], [16.6, 35.9], [16.6, 36.8],
  [16.7, 32.1], [16.7, 36.2], [16.8, 31.6], [16.9, 31.1], [16.9, 34.1], [16.9, 35.4], [16.9, 41.5], [17.1, 41.8],
  [17.2, 26.9], [17.3, 39.4], [17.3, 39.9], [17.3, 42.7], [17.4, 33.4], [17.4, 38.5], [17.5, 31.7], [17.5, 37.3],
  [17.6, 34.3], [17.8, 30.4], [17.8, 35.3], [17.8, 39.3], [17.9, 33], [17.9, 37.3], [17.9, 39], [17.9, 39.4],
  [18, 30.3], [18, 36.2], [18.2, 36.9], [18.2, 40.9], [18.2, 46.5], [18.3, 38.3], [18.4, 33.7], [18.4, 46.3],
  [18.5, 39], [18.5, 41.4], [18.7, 39.2], [18.7, 40.6], [18.7, 41], [18.7, 41.1], [18.7, 43.1], [18.8, 36.5],
  [18.8, 37.1], [18.8, 43], [18.8, 44.5], [18.9, 32.3], [18.9, 35.1], [18.9, 37.4], [19, 37.5], [19.1, 37.5],
  [19.1, 43.7], [19.1, 45.5], [19.2, 40.5], [19.2, 41], [19.2, 42], [19.3, 37.3], [19.3, 37.8], [19.3, 38.7],
  [19.5, 38.5], [19.5, 38.6], [19.6, 38.9], [19.6, 40.1], [19.6, 41], [19.6, 44.2], [19.7, 45.9], [19.7, 46.2],
  [19.9, 39.7], [20.2, 37.6], [20.2, 39.7], [20.3, 46.5], [20.3, 48], [20.6, 38.7], [20.7, 41.9], [20.9, 45.8],
  [21, 47.5], [21, 50.7], [21.1, 37.6], [21.1, 57.7], [21.2, 49.3], [21.3, 42.4], [21.3, 42.7], [21.5, 40.8],
  [21.6, 48.2], [22.2, 49.3], [22.9, 48], [23.1, 53.1], [23.4, 39.1], [23.4, 41], [23.4, 51.2], [23.5, 52.9],
  [23.5, 58.2], [26, 68.3], [26.1, 55.8],
];
const red = (slower: (line: number) => number) => RUNS.filter(([key, line]) => newLineThere(slower(line), key) > PHONE_NEW_LINE);
/** As it was judged before: the line scaled whole, to a limit of 66. */
const redBefore = (slower: (line: number) => number) => RUNS.filter(([key, line]) => (slower(line) * USUAL_KEY) / key > 66);

test('a new line as quick as it is passes on every runner seen, the quickest and the slowest', () => {
  assert.deepEqual(red((line) => line), []);
  assert.deepEqual(redBefore((line) => line), [[7.7, 30]], 'the run that failed with nothing slower');
});

test('a new line 40 ms slower is caught on every one of them', () => {
  assert.equal(red((line) => line + 40).length, RUNS.length);
  assert.ok(redBefore((line) => line + 40).length < RUNS.length, 'the slowest runners hid it before');
});

test('and a smaller slowdown on at least as many of them as before', () => {
  for (const ms of [15, 20, 25]) assert.ok(red((line) => line + ms).length >= redBefore((line) => line + ms).length, `${ms} ms`);
  for (const times of [1.4, 1.5, 1.6, 1.7, 2]) assert.ok(red((line) => line * times).length >= redBefore((line) => line * times).length, `${times} times`);
});

test('measured with 40 ms planted in the page itself: red on a quick phone and on a slow one, and neither without', () => {
  const there = ([key, line]: [number, number]) => newLineThere(line, key) > PHONE_NEW_LINE;
  assert.deepEqual([[11.8, 26.6], [42.1, 122.5]].map((x) => there(x as [number, number])), [false, false], 'nothing planted, at 2× and 7× CPU');
  assert.deepEqual([[14.5, 80.6], [51.2, 158.8]].map((x) => there(x as [number, number])), [true, true], '40 ms planted');
});
