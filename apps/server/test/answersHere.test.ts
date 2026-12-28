// An answer the host took is over in every list and count at once (web/answersHere.ts); the page's own tests are test/ui/answer-taken.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { State, Win } from '../web/api.ts';
import { withAnswers } from '../web/answersHere.ts';
import { needsYou } from '../web/status.ts';

const win = (key: string) => ({ key, uid: key, status: 'waiting', ask: { kind: 'permission', text: 'Bash' }, askId: `ask-${key}`, answerable: true, denies: true }) as unknown as Win;

test('such a session is at work, and asks nothing; the others are the same ones as before', () => {
  const state = { windows: [win('A'), win('B')], review: null, jobs: null, interruptions: null } as unknown as State;
  const shown = withAnswers(state, (w) => w.key === 'A');
  const { status, ask, askId, answerable, denies } = shown.windows[0]!;
  assert.deepEqual({ status, ask, askId, answerable, denies }, { status: 'busy', ask: null, askId: null, answerable: false, denies: undefined });
  assert.equal(shown.windows[1], state.windows[1]);
  assert.deepEqual([needsYou(state), needsYou(shown)], [2, 1]);
  assert.equal(withAnswers(state, () => false), state, 'nothing answered, nothing drawn anew');
});
