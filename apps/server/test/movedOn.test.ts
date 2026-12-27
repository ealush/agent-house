// Which refused answers tell the page that what it shows is old (web/movedOn.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const heard: string[] = [];
const page = new EventTarget();
page.addEventListener('ah:moved-on', (e) => heard.push(`${(e as CustomEvent).detail.code}${(e as CustomEvent).detail.answered ? ', answered before' : ''}`));
Object.assign(globalThis, { window: page });
// With a window there, the page's tabs open a channel to one another (web/otherTabs.ts), and an open one keeps Node from ending.
Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined });
const { ApiError } = await import('../web/api.ts');
const { tellMovedOn, TWICE_MS } = await import('../web/movedOn.ts');

const asks = (key: string, askId: string) => ({ key, askId, ask: { kind: 'command', text: 'Run it?' } }) as any;
const gone = () => Promise.reject(new ApiError('it is asking something else now', 409, 'prompt_changed'));
const refusal = (w: any, answer = gone()) => tellMovedOn(w, answer).then(() => assert.fail('taken'), () => {});

test('a refused answer tells the page; the second of two quick presses, whose first was taken, tells nothing', async () => {
  await refusal(asks('a', 'one'));
  assert.deepEqual(heard.splice(0), ['prompt_changed']);
  // Taken, and pressed again, before the host has said so and after.
  let taken!: () => void;
  const first = tellMovedOn(asks('b', 'one'), new Promise<void>((r) => (taken = r)));
  await refusal(asks('b', 'one'));
  taken();
  await first;
  await refusal(asks('b', 'one'));
  assert.deepEqual(heard.splice(0), []);
  // What the agent asks next is another request.
  await refusal(asks('b', 'two'));
  assert.deepEqual(heard.splice(0), ['prompt_changed']);
});

test('both of two quick presses refused is one refusal; and so is one much later on a card that still stands', async () => {
  const [one, two] = [refusal(asks('c', 'one')), refusal(asks('c', 'one'))];
  await Promise.all([one, two]);
  assert.deepEqual(heard.splice(0), ['prompt_changed']);
  await tellMovedOn(asks('d', 'one'), Promise.resolve());
  await new Promise((r) => setTimeout(r, TWICE_MS + 50));
  await refusal(asks('d', 'one'));
  assert.deepEqual(heard.splice(0), ['prompt_changed, answered before'], 'an answer did go: the page mustn’t say none did');
});

test('any other failure is the page’s own to tell', async () => {
  await refusal(asks('e', 'one'), Promise.reject(new TypeError('Failed to fetch')));
  assert.deepEqual(heard, []);
});
