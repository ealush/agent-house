import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitedSince, type Request } from './waitClock.ts';
import { readRequest, requestIn, requestOf } from './sessions.ts';
import { beginsOn, screenLines } from './choices.ts';
import { readFileSync } from 'node:fs';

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
  assert.deepEqual(rec.meta, { 'ah.lastAsk': 9504 }, 'and only when that was is left in its record');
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

test('when it last asked or was answered: grows with each, also within one second, and not with a redraw or a restart', () => {
  const { at, rec } = setup();
  const last = () => rec.meta['ah.lastAsk'];
  at(100, null);
  assert.equal(last(), undefined, 'never asked');
  at(200, drawn('Run pnpm test?'));
  assert.equal(last(), 200);
  at(201, drawn('Run pnpm test?'));
  at(202, null);
  at(203, drawn('Run pnpm test?'));
  assert.equal(last(), 200, 'the same one, off the screen for a moment');
  at(203, drawn('Run rm -rf build?'));
  assert.equal(last(), 203, 'another');
  at(203, drawn('git push'));
  assert.equal(last(), 204, 'one more in the same second');
  const hook = (key: string) => ({ key, at: 300 });
  at(300, hook('a'));
  at(300, null);
  assert.equal(last(), 301, 'asked and answered in one second');
  at(400, null);
  assert.equal(last(), 301);
  // Asked in an earlier run of its window, and that one is gone.
  at(500, hook('b'));
  at(600, null, 550);
  assert.equal(last(), 600);
});

test("the lines of its box, as long as its window is wide, are no words of it", () => {
  const { at } = setup();
  const box = (cols: number) => drawn(`Bash command\n${'╌'.repeat(cols)}\n  pnpm test\n${'╌'.repeat(cols)}\nDo you want to proceed?`);
  assert.equal(at(100, box(80)), 100);
  assert.equal(at(200, box(49)), 100);
  assert.equal(at(300, box(120)), 100);
});

test("Claude Code's own request, recorded at two widths, is one: read off its screen, then told by its hook", () => {
  const { at } = setup();
  const seen = (size: string, hook: { ask: null; at: number } | null) => {
    const screen = screenLines(readFileSync(new URL(`./fixtures/permission/claude-2.1.358-subagent-${size}.txt`, import.meta.url), 'utf8').trimEnd(), 40, Number(size.split('x')[0]));
    return requestIn(readRequest({ screen, agent: 'claude', begins: beginsOn({ id: 'claude' }, screen), gate: null, hook, asked: null }), hook);
  };
  assert.equal(at(100, seen('100x45', null)), 100);
  assert.equal(at(200, seen('49x37', null)), 100);
  assert.equal(at(300, seen('100x45', { ask: null, at: 300 })), 100);
  assert.equal(at(400, seen('49x37', { ask: null, at: 300 })), 100);
});

test('read off its screen first, and told by its hook later: the same request, unless its words are others', () => {
  const { at, rec } = setup();
  const last = () => rec.meta['ah.lastAsk'];
  const told = (key: string, when: number, screen: string | null) => ({ key: `hook:${key}`, at: when, asDrawn: () => (screen === null ? null : drawn(screen)) });
  assert.equal(at(100, drawn('Run pnpm test\n--filter auth?')), 100);
  assert.equal(at(104, told('104', 104, 'Run pnpm test --filter\nauth?')), 100, 'narrower by then, too');
  assert.equal(at(105, told('104', 104, 'Run pnpm test --filter auth?')), 100);
  assert.equal(last(), 100);
  assert.equal(at(106, told('106', 106, 'Run pnpm test --filter auth?')), 106, 'its hook tells of the same words again: another one');
  assert.equal(at(200, null), null);
  assert.equal(at(300, drawn('Run pnpm test?')), 300);
  assert.equal(at(301, told('301', 301, 'Run rm -rf build?')), 301, 'another came while its hook was awaited');
  assert.equal(last(), 301);
  assert.equal(at(400, drawn('Run pnpm test?')), 400);
  assert.equal(at(401, told('401', 401, null)), 401, 'nothing of it to be seen');
});
