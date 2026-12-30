import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMPUTER, DUR, GO_MS, spring, SPRINGS, transition } from '../web/motion.ts';
import { crossing, detent, Drag, project } from '../web/gesture.ts';
import { swipeIsScroll } from '../web/gui/swipeTravel.ts';

const css = readFileSync(new URL('../web/tokens.css', import.meta.url), 'utf8');
const token = (name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(css)?.[1] ?? '';
const values = (easing: string) => easing.slice('linear('.length, -1).split(',').map(Number);
/** Where a spring is `ms` in. */
const at = (s: Parameters<typeof spring>[0], ms: number) => {
  const { easing, duration } = spring(s);
  const v = values(easing);
  const i = Math.min(v.length - 1, (ms / duration) * (v.length - 1));
  const lo = Math.floor(i);
  return v[lo] + (v[Math.min(v.length - 1, lo + 1)] - v[lo]) * (i - lo);
};

test('a spring starts still, ends where it was going, and overshoots only when it bounces', () => {
  for (const [name, s] of Object.entries(SPRINGS)) {
    const v = values(spring(s).easing);
    assert.equal(v[0], 0, name);
    assert.equal(v.at(-1), 1, name);
    assert.equal(Math.max(...v) > 1, (s.bounce ?? 0) > 0, `${name} overshoots`);
  }
  // Snappy settles in about a third of a second, as the app's .snappy(0.25) looks.
  const { duration } = spring(SPRINGS.snappy);
  assert.ok(duration >= 300 && duration <= 400, `snappy settles in ${duration} ms`);
});

test("a spring let go at a finger's speed is already moving, and further along early", () => {
  const still = at(SPRINGS.snappy, 30);
  const thrown = at({ ...SPRINGS.snappy, velocity: 8 }, 30);
  assert.ok(thrown > still * 1.5, `${thrown} vs ${still} at 30 ms`);
  // Thrown away from the end: it goes the wrong way first.
  assert.ok(at({ ...SPRINGS.smooth, velocity: -20 }, 16) < 0);
});

test('what opens goes about 2 % past its place on its own spring and is there within 0.4 s', () => {
  const v = values(token('spring-open'));
  const ms = parseInt(token('dur-open'));
  assert.ok(Math.max(...v) > 1.015 && Math.max(...v) < 1.025, `${Math.max(...v)}`);
  assert.ok(ms >= 340 && ms <= 400, `${ms} ms`);
  // As SwiftUI's response 0.30 with a damping of 0.78 has it, up to a last step nobody sees.
  v.slice(0, -1).forEach((is, i) => assert.ok(Math.abs(is - at({ duration: 0.3, bounce: 0.22 }, (i / (v.length - 1)) * ms)) < 0.004, `${is}, step ${i}`));
  assert.ok(v.at(-1) === 1 && Math.abs(v.at(-2)! - 1) < 0.006);
  const without = css.slice(css.indexOf('@supports not (transition-timing-function: linear(0, 1))'));
  for (const name of ['open', ...Object.keys(SPRINGS)]) assert.ok(without.includes(`--spring-${name}: var(--ease);`), `${name} without linear()`);
});

test('what takes you somewhere has one time on a computer, the same in CSS and in script', () => {
  const css = readFileSync(new URL('../web/tokens.css', import.meta.url), 'utf8');
  const at = css.indexOf(`@media ${COMPUTER} {`);
  assert.ok(at > 0, 'tokens.css asks what motion.ts asks');
  assert.deepEqual([...css.matchAll(/--dur-go:\s*([^;]+);/g)].map((m) => [m.index > at, m[1]]), [[false, '200ms'], [true, `${GO_MS}ms`]]);
  // And the rules that go by it ask the same.
  const rules = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
  assert.equal(rules.split(`@media ${COMPUTER} {`).length - 1, 2);
});

test('tokens.css has the springs motion.ts makes, so CSS and script move alike', () => {
  const css = readFileSync(new URL('../web/tokens.css', import.meta.url), 'utf8');
  for (const [name, s] of Object.entries(SPRINGS)) {
    const { easing, duration } = spring(s);
    assert.equal(new RegExp(`--spring-${name}:\\s*([^;]+);`).exec(css)?.[1], easing, `--spring-${name}`);
    assert.equal(new RegExp(`--dur-${name}:\\s*([^;]+);`).exec(css)?.[1], `${duration}ms`, `--dur-${name}`);
  }
  // A row of the sidebar takes its curve from there, and its time from here (useFlip.ts).
  assert.equal(DUR.smooth, spring(SPRINGS.smooth).duration);
});

test("a drag's speed is the finger's lately, not since it touched down", () => {
  // Slowly left for half a second, then flicked right.
  const d = new Drag(200, 400, 0);
  for (let t = 16; t <= 500; t += 16) d.move(200 - t / 5, 400, t);
  for (let t = 516; t <= 580; t += 16) d.move(100 + (t - 500) * 1.2, 400, t);
  const v = d.velocity(580);
  assert.ok(v.x > 1, `flicked right at ${v.x} px/ms`);
  assert.ok(d.dx < 0, 'still left of where it started');
  // Held still before the lift: not a flick.
  assert.deepEqual(d.velocity(700), { x: 0, y: 0 });
});

test('a drag locks to the way it first went far enough', () => {
  const d = new Drag(0, 0, 0);
  d.move(4, 3, 16);
  assert.equal(d.axis(), null);
  d.move(12, 4, 32);
  assert.equal(d.axis(), 'x');
  const v = new Drag(0, 0, 0);
  v.move(5, 14, 16);
  assert.equal(v.axis(), 'y');
});

test('a release goes to the detent its speed was carrying it toward', () => {
  assert.equal(project(100, 1), 280);
  assert.equal(detent([0, 300, 600], 250, 0), 300, 'let go still: the nearest');
  assert.equal(detent([0, 300, 600], 250, -1.5), 0, 'flicked back: the one behind');
  assert.equal(detent([0, 300, 600], 100, 1.5), 300, 'flicked on: the next');
});

test('a line crossed is heard once each way', () => {
  const heard: boolean[] = [];
  const cross = crossing((past) => heard.push(past));
  for (const past of [false, true, true, true, false, false, true]) cross(past);
  assert.deepEqual(heard, [true, false, true]);
});

// smoke.test's iPad window test (server-ui) caught "pageerror: Transition was aborted because of
// timeout in DOM update": on a busy machine Chromium gives up on a navigation's view transition
// and rejects its `ready`, which nothing handled. The update still lands; only the animation goes.
test('a view transition the browser gives up on still navigates, and leaves no unhandled rejection', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  const g = globalThis as { document?: unknown };
  const saved = g.document;
  const root = { dataset: {} as Record<string, string> };
  let started = 0;
  g.document = {
    hidden: false,
    documentElement: root,
    startViewTransition: (update: () => void) => {
      started++;
      update();
      const abort = new DOMException('Transition was aborted because of timeout in DOM update. DOM update timed out', 'TimeoutError');
      return { ready: Promise.reject(abort), finished: Promise.resolve(), updateCallbackDone: Promise.resolve() };
    },
  };
  try {
    let moved = 0;
    transition(() => moved++, 'push');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(moved, 1, 'the navigation happened');
    assert.deepEqual(unhandled, [], 'no unhandled rejection (a pageerror in the browser)');
    assert.deepEqual(root.dataset, {}, 'its markers are cleared');
    // And it's over: the next navigation gets its own transition.
    transition(() => moved++);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(started, 2);
    assert.equal(moved, 2);
  } finally {
    g.document = saved;
    process.off('unhandledRejection', onUnhandled);
  }
});

test('a swipe that travels more up or down than sideways lets go; one that wavers does not', () => {
  assert.equal(swipeIsScroll(70, 90), true);
  assert.equal(swipeIsScroll(70, -90), true);
  assert.equal(swipeIsScroll(70, 50), false, 'a true swipe still arms');
  assert.equal(swipeIsScroll(58, 58), false, 'as far sideways as up or down: still a swipe');
  assert.equal(swipeIsScroll(5, 9), false, 'a waver as it sets off says nothing');
  assert.equal(swipeIsScroll(0, 20), false);
  assert.equal(swipeIsScroll(0, 25), true, 'past the waver, straight down is a scroll');
});
