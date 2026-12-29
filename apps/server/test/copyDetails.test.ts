import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyDetails, failureOf, pageCommit, whenWords } from '../web/copyDetails.ts';
import { copyable, refusalOf } from '../web/refusal.ts';
import { failSend, failedSends } from '../web/outbox.ts';
import { cleanCommit } from '../cleanCommit.ts';

// "Copy details" where something failed (web/copyDetails.ts): offered only where the
// failure isn't a plain refusal, and the block never carries the host's words.

const AT = new Date(2026, 11, 29, 22, 31, 4).getTime();
const refusal = (status: number, code: string | null, message = 'the host said no') =>
  Object.assign(new Error(message), { status, code });

test('no answer at all is worth copying, with no status or code line', () => {
  const f = failureOf(new TypeError('Failed to fetch'), 'notice', AT);
  assert.deepEqual(f, { where: 'notice', at: AT });
  const block = copyDetails(f!);
  assert.match(block, /^Agent House: something couldn't be done\nWhen: /);
  assert.ok(!block.includes('Code:') && !block.includes('Status:'), block);
  assert.ok(!block.includes('Where:'), block);
});

test('500 and above is worth copying; the code stands for the reason', () => {
  const f = failureOf(refusal(503, 'host_unavailable'), 'notice', AT);
  assert.deepEqual(f, { where: 'notice', at: AT, status: 503, code: 'host_unavailable' });
  assert.ok(copyDetails(f!).includes('Code: host_unavailable (503)'));
  // No code sent: the status alone tells "refused" from "never answered".
  const bare = failureOf(refusal(500, null, 'internal error'), 'notice', AT);
  assert.ok(copyDetails(bare!).includes('Status: 500'));
  assert.ok(!copyDetails(bare!).includes('Code:'));
});

test('a refusal with a reason explains itself: no button', () => {
  for (const [status, code] of [[409, 'queue_item_gone'], [404, 'session_not_found'], [403, 'person_only'], [400, 'empty_message']] as const)
    assert.equal(failureOf(refusal(status, code), 'notice', AT), null, `${status} ${code}`);
  assert.equal(failureOf(new Error('something else entirely'), 'notice', AT), null);
  assert.equal(failureOf(null, 'notice', AT), null);
});

test('nothing of the host\u2019s words is ever copied, however hostile', () => {
  const hostile = refusal(502, '/home/sam/secret path', "Can't reach studio: /home/sam/code/x failed, session 'My Title' said hunter2");
  const f = failureOf(hostile, 'message', AT);
  assert.equal(f?.status, 502);
  const block = copyDetails(f!, '911a584e09e2f4deccc06f27b6696e088b2c1182');
  for (const leak of ['studio', '/home/', 'My Title', 'hunter2', 'secret'])
    assert.ok(!block.includes(leak), `${leak} leaked into:\n${block}`);
  assert.ok(block.includes("Agent House: a message couldn't go"));
  assert.ok(block.endsWith('Web: 911a584e09e2f4deccc06f27b6696e088b2c1182'), block);
});

test('when is UTC, to the second', () => {
  assert.equal(whenWords(AT), `${new Date(AT).toISOString().slice(0, 19).replace('T', ' ')} UTC`);
  assert.match(whenWords(AT), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC$/);
});

test('the page\u2019s commit is named only when it is one', () => {
  const doc = (content: string | null) => ({ querySelector: () => (content === null ? null : { content }) }) as never;
  assert.equal(pageCommit(doc('911a584e09e2f4deccc06f27b6696e088b2c1182')), '911a584e09e2f4deccc06f27b6696e088b2c1182');
  assert.equal(pageCommit(doc('not a commit /home/sam')), undefined);
  assert.equal(pageCommit(doc(null)), undefined);
  assert.equal(pageCommit(undefined), undefined);
  // And a block built without one simply has no Web line.
  assert.ok(!copyDetails({ where: 'notice', at: AT, status: 500 }, 'dirty!').includes('Web:'));
});

test('a message that couldn\u2019t go keeps its refusal with it', () => {
  assert.deepEqual(refusalOf(refusal(409, 'agent_gone'), AT), { status: 409, code: 'agent_gone', at: AT });
  assert.deepEqual(refusalOf(new TypeError('Load failed'), AT), { at: AT });
  assert.equal(refusalOf(new Error('words only'), AT), undefined);
  failSend('', 'uid-copy-details', { id: 'm1', text: 'the words themselves', named: true, refusal: refusalOf(refusal(503, 'host_lost'), AT) });
  const kept = failedSends('', 'uid-copy-details').find((w) => w.id === 'm1');
  assert.deepEqual(kept?.refusal, { status: 503, code: 'host_lost', at: AT });
  // Kept either way; copied only where it isn't a plain refusal.
  assert.equal(copyable(kept?.refusal), true);
  assert.equal(copyable({ status: 409, code: 'agent_gone', at: AT }), false);
  assert.equal(copyable({ at: AT }), true);
  assert.equal(copyable(undefined), false);
});

test('the page names its commit only from a checkout clean in its tracked files', () => {
  const head = '911a584e09e2f4deccc06f27b6696e088b2c1182';
  const asked: string[][] = [];
  // Stray untracked files stand in the real host's checkout: asked without them, it's clean.
  const stray = (...args: string[]) => {
    asked.push(args);
    return args[0] === 'status' ? (args.includes('--untracked-files=no') ? '' : '?? stray.txt') : head;
  };
  assert.equal(cleanCommit(stray), head);
  assert.ok(asked.some((a) => a.join(' ') === 'status --porcelain --untracked-files=no'), JSON.stringify(asked));
  // A tracked file changed: no commit named, however the page was built.
  assert.equal(cleanCommit((...args) => (args[0] === 'status' ? ' M web/ask.tsx' : head)), null);
  // Git can't say: nothing, never a guess.
  assert.equal(cleanCommit(() => { throw new Error('no git'); }), null);
  assert.equal(cleanCommit((...args) => (args[0] === 'status' ? '' : 'not-a-commit')), null);
});
