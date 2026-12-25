import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitedSince, type Request } from './waitClock.ts';
import { requestOf } from './sessions.ts';

function setup() {
  const rec = { meta: {} as Record<string, unknown> };
  // As the database gives it back: ah restarting between any two passes changes nothing.
  const registry = { get: (id: string) => (id === 'u' ? rec : null), setMeta: (_: string, k: string, v: unknown) => void (v === undefined ? delete rec.meta[k] : (rec.meta[k] = JSON.parse(JSON.stringify(v)))) };
  return { rec, at: (now: number, asks: Request | null, born = 0) => waitedSince(registry, 'u', asks, born, now) };
}
const drawn = (text: string, cut = false) => requestOf({ kind: 'screen', text, cut }, null);

test('a request counts from when it came, however often it is read again; the next has its own time; answered, there is none', () => {
  const { at, rec } = setup();
  assert.equal(at(100, null), null);
  assert.equal(at(3700, drawn('Run pnpm test?')), 3700);
  assert.equal(at(3701, drawn('Run pnpm test?')), 3700);
  assert.equal(at(9000, drawn('Run pnpm test?')), 3700);
  assert.equal(at(9001, drawn('Run rm -rf build?')), 9001, 'another, straight after');
  assert.equal(at(9500, null), null, 'answered');
  assert.equal(at(9504, null), null);
  assert.deepEqual(rec.meta, {}, 'and nothing of it is left in its record');
  assert.equal(at(9505, drawn('Run rm -rf build?')), 9505, 'asked again');
});

test("a redraw isn't a new request: another width, a window too short for it all, a moment without it", () => {
  const { at } = setup();
  const wide = 'Bash command\n  pnpm test --filter auth\nDo you want to proceed?';
  assert.equal(at(100, drawn(wide)), 100);
  assert.equal(at(200, drawn('Bash command\n  pnpm test\n  --filter auth\nDo you want\nto proceed?')), 100, 'narrower');
  assert.equal(at(300, drawn('--filter auth\nDo you want\nto proceed?', true)), 100, 'its beginning scrolled off');
  assert.equal(at(400, null), null, 'half drawn');
  assert.equal(at(401, drawn(wide)), 100);
  assert.equal(at(500, drawn('--filter web\nDo you want\nto proceed?', true)), 500, 'the end of another');
  assert.equal(at(600, drawn('Bash command\n  pnpm test --filter web\nDo you want to proceed?')), 500, 'seen whole later');
});

test("a hook's report is the request: the same words reported again are another one, and it counts from the report", () => {
  const { at } = setup();
  const leave = { kind: 'command' as const, text: 'date' };
  assert.equal(at(105, requestOf({ kind: 'command', text: 'Bash command\n  date' }, { ask: leave, at: 100 })), 100, 'ah was down as it came');
  assert.equal(at(900, requestOf({ kind: 'tool', text: "can't be read" }, { ask: leave, at: 100 })), 100, 'whatever its screen shows of it');
  assert.equal(at(901, requestOf({ kind: 'command', text: 'Bash command\n  date' }, { ask: leave, at: 901 })), 901);
  // Claude reports a question twice: as the tool starts, and as a notification.
  const asked = { kind: 'choice' as const, text: 'Which?', questions: [{ question: 'Which?', multiSelect: false, options: [{ label: 'A' }] }, { question: 'And then?', multiSelect: false, options: [{ label: 'B' }] }] };
  assert.equal(at(1000, requestOf(asked, { ask: asked, at: 1000 })), 1000);
  assert.equal(at(1100, requestOf({ kind: 'choice', text: 'And then?' }, { ask: asked, at: 1006 })), 1000, 'its next page is the same request');
  assert.equal(at(1101, null), null);
  assert.equal(at(1102, requestOf(asked, { ask: asked, at: 1102 })), 1102, 'a hook says when it is over: no redraw to allow for');
});

test("a sign-in's screen changes while it waits; an earlier run's wait isn't this one's", () => {
  const { at } = setup();
  const gate = (text: string) => requestOf({ kind: 'screen', text, gate: { kind: 'trust' } }, null);
  assert.equal(at(100, gate('Trust this folder?')), 100);
  assert.equal(at(200, gate('Trust this folder?\nIt has hooks.')), 100);
  assert.equal(at(5000, gate('Trust this folder?'), 4990), 5000, 'its window was made after that');
});
