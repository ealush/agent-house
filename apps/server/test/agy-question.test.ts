// agy's question dialog answered from the GUI, in real tmux, against a stand-in that takes keys
// the way agy 1.5.23 does (test/fixtures/agy-question.js). A multiple-choice question is a
// question with boxes, answered whole (ticks, a write-in, then Enter), not a picker whose row's
// digit only ticks a box and leaves agy waiting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startAh, cleanup, http, until } from './helpers.ts';
import { agyAskQuestionStep, agyMetaBlob, agyUserStep, writeAgyConversation } from './agy.ts';

const fixture = fileURLToPath(new URL('./fixtures/agy-question.js', import.meta.url));
const keys = (log: string) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l.slice(4))) : []);

async function agySession(busy = '') {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    // agy's own rules and question keys (server/config.ts), on the stand-in.
    // Its conversation read as agy's (feed), which names a question whose header a short pane cut off.
    presets: [{ id: 'gemini', name: 'Test agy', command: `exec ${process.execPath} ${fixture} ${log} ${busy}`, match: '^node$', waitingPatterns: ['^\\s*Requesting permission for:', '^\\s*Run this command\\?'], turnFooter: '^esc to cancel\\b', questions: 'agy', feed: 'gemini' }],
  }, dir);
  const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'gemini', cwd: `${ah.dir}/files` } });
  assert.equal(created.status, 201, created.body);
  const { id, uid } = created.json();
  const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
  const asking = (question: string) =>
    until(async () => {
      const w = await window();
      return w?.status === 'waiting' && w.ask?.kind === 'choice' && w.ask.dialog?.question === question ? w.ask : null;
    }, 15000, `asks "${question}"`);
  const answer = (question: string, a: object) => http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { current: { question, answer: a } } });
  return { ah, dir, id, uid, log, asking, answer };
}

test("agy's questions are answered from the GUI: ticks and a write-in, then a single pick", async () => {
  const { ah, id, log, asking, answer } = await agySession();
  try {
    const first = await asking('Which fruits?');
    assert.equal(first.dialog.multiSelect, true);
    assert.deepEqual(first.dialog.options.map((o: any) => o.label), ['Apple', 'Pear', 'Plum']);
    assert.deepEqual([first.dialog.answered, first.dialog.total], [0, 2]);
    assert.equal(first.options, undefined, 'no rows to tap one by one');

    const one = await answer('Which fruits?', { picked: [0, 2], text: 'Fig' });
    assert.equal(one.status, 200, one.body);
    const second = await asking('Which drink?');
    assert.equal(second.dialog.multiSelect, false);
    assert.deepEqual([second.dialog.answered, second.dialog.total], [1, 2]);

    // Asked about the first question again: it's gone, so nothing is typed.
    assert.equal((await answer('Which fruits?', { picked: [1] })).status, 409);
    assert.equal((await answer('Which drink?', { picked: [1] })).status, 200);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('ANSWERED fruits=Apple, Plum, Fig; drink=Coffee'), 15000, 'agy took every answer');
    assert.deepEqual(keys(log), ['1', '3', '4', 'Fig', '\r', '2']);
  } finally {
    await cleanup(ah);
  }
});

test('agy busy on every key still gets the answer picked, not what is left of it', async () => {
  const { ah, id, log, asking, answer } = await agySession('400');
  try {
    await asking('Which fruits?');
    const one = await answer('Which fruits?', { picked: [0, 2], text: 'Fig' });
    assert.equal(one.status, 200, one.body);
    await asking('Which drink?');
    assert.equal((await answer('Which drink?', { picked: [1] })).status, 200);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('ANSWERED'), 15000, 'agy took every answer');
    assert.match(ah.tmux('capture-pane', '-p', '-t', id), /ANSWERED fruits=Apple, Plum, Fig; drink=Coffee/);
    assert.deepEqual(keys(log), ['1', '3', '4', 'Fig', '\r', '2']);
  } finally {
    await cleanup(ah);
  }
});

test("an answer that doesn't fit agy's question types nothing", async () => {
  const { ah, log, asking, answer } = await agySession();
  try {
    await asking('Which fruits?');
    const none = await answer('Which fruits?', { picked: [] });
    assert.equal(none.status, 400, none.body);
    assert.match(none.body, /pick at least one/);
    assert.deepEqual(keys(log), []);
  } finally {
    await cleanup(ah);
  }
});

test('"Chat about this" skips the question agy asks, its Esc', async () => {
  const { ah, uid, log, asking } = await agySession();
  try {
    await asking('Which fruits?');
    const r = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { chat: true, question: 'Which fruits?' } });
    assert.equal(r.status, 200, r.body);
    await asking('Which drink?');
    assert.deepEqual(keys(log), ['\x1b']);
  } finally {
    await cleanup(ah);
  }
});

/** agy asking its two questions in a pane too short to show which, and its conversation as agy keeps it. */
async function cutOff(ah: Awaited<ReturnType<typeof startAh>>, dir: string, id: string) {
  // A phone's terminal with the keyboard up: the dialog's bottom fits, its header doesn't.
  ah.tmux('resize-window', '-t', id, '-x', '100', '-y', '8');
  await until(() => {
    const shown = ah.tmux('capture-pane', '-p', '-t', id);
    return shown.includes('[ ] Apple') && !/Question \d\/\d|Which fruits/.test(shown);
  }, 15000, 'the header cut off');
  // agy's conversation, as agy keeps it: its ask_question call waiting on the dialog.
  const conversations = join(dir, 'home', '.gemini', 'antigravity-cli', 'conversations');
  mkdirSync(conversations, { recursive: true });
  const at = Date.now();
  const questions = [
    { question: 'Which fruits?', options: ['Apple', 'Pear', 'Plum'], is_multi_select: true },
    { question: 'Which drink?', options: ['Tea', 'Coffee'], is_multi_select: false },
  ];
  writeAgyConversation(conversations, { id: '5f1c2e9a-0b7d-4c1e-9a44-2d6b8e0f3a17', meta: agyMetaBlob(`${ah.dir}/files`, at), steps: [agyUserStep(0, 'Ask me two questions', at), agyAskQuestionStep(1, 'call_1', questions, at + 1000)] });
}

test("in a pane too short for agy's dialog, its question cut off, a multiple choice still reaches agy", async () => {
  const { ah, dir, id, log, asking, answer } = await agySession();
  try {
    await cutOff(ah, dir, id);
    const first = await asking('Which fruits?');
    assert.equal(first.dialog.multiSelect, true);
    assert.deepEqual(first.dialog.options.map((o: any) => o.label), ['Apple', 'Pear', 'Plum']);
    assert.deepEqual([first.dialog.answered, first.dialog.total], [0, 2]);
    assert.equal(first.options, undefined, 'no rows to tap one by one');
    assert.equal((await answer('Which fruits?', { picked: [0, 2], text: 'Fig' })).status, 200);
    const second = await asking('Which drink?');
    assert.deepEqual([second.dialog.multiSelect, second.dialog.answered, second.dialog.total], [false, 1, 2]);
    assert.equal((await answer('Which drink?', { picked: [1] })).status, 200);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('ANSWERED fruits=Apple, Plum, Fig; drink=Coffee'), 15000, 'agy took every answer');
    assert.deepEqual(keys(log), ['1', '3', '4', 'Fig', '\r', '2']);
  } finally {
    await cleanup(ah);
  }
});

test("agy's question is answered the moment it's asked, before ah has found its conversation", async () => {
  const { ah, dir, id, log, asking, answer } = await agySession();
  try {
    await asking('Which fruits?');
    await cutOff(ah, dir, id);
    // At once: no pass has looked for conversations since this one was written.
    const first = await answer('Which fruits?', { picked: [0, 2], text: 'Fig' });
    assert.equal(first.status, 200, first.body);
    await asking('Which drink?');
    const second = await answer('Which drink?', { picked: [1] });
    assert.equal(second.status, 200, second.body);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('ANSWERED fruits=Apple, Plum, Fig; drink=Coffee'), 15000, 'agy took every answer');
    assert.deepEqual(keys(log), ['1', '3', '4', 'Fig', '\r', '2']);
  } finally {
    await cleanup(ah);
  }
});
