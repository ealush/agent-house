import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startAh, cleanup, http, until, sleep, type Ah } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/picker.js', import.meta.url));
const keys = (log: string) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l.slice(4))).join('') : '');

const QUESTIONS = [
  { question: 'Pick a color', header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] },
  { question: 'Pick toppings', header: 'Toppings', multiSelect: true, options: [{ label: 'Cheese' }, { label: 'Olives' }, { label: 'Basil' }] },
];

/** ah with one test-claude window running the picker fixture in `mode`, its hook state set to `ask`. */
async function dialogSession(mode: string, ask?: object) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${fixture} ${mode} ${log}`, match: '^node$', questions: 'claude' }],
  }, dir);
  const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${ah.dir}/files` } });
  assert.equal(created.status, 201, created.body);
  const { id, uid } = created.json();
  const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
  // Its test has no `ah` to clean up yet: left running, it keeps this file from ever ending.
  await until(async () => (await window())?.agent === 'test-claude', 15000, 'agent detected').catch(async (err) => {
    await cleanup(ah);
    throw err;
  });
  if (ask)
    ah.tmux(
      'set-option', '-w', '-t', id, '@ah-harness', 'test-claude',
      ';', 'set-option', '-w', '-t', id, '@ah-state', 'waiting',
      ';', 'set-option', '-w', '-t', id, '@ah-state-at', String(Math.floor(Date.now() / 1000)),
      ';', 'set-option', '-w', '-t', id, '@ah-ask', JSON.stringify(ask),
    );
  return { ah, id, uid, log, window };
}

test('answers a question dialog from outside the terminal, one question at a time', async () => {
  const { ah, id, uid, log, window } = await dialogSession('question', { kind: 'choice', text: 'Pick a color', questions: QUESTIONS });
  try {
    const w = await until(async () => {
      const w = await window();
      return w?.status === 'waiting' && w.ask?.kind === 'choice' && w.ask.questions ? w : null;
    }, 10000, 'question surfaces as waiting');
    assert.equal(w.answerable, false, 'approve/deny never applies to a question');

    const bad = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { answers: [{ picked: [0, 1] }, { picked: [0] }] } });
    assert.equal(bad.status, 400, 'two picks for a single choice');
    assert.equal(keys(log), '', 'nothing typed for a rejected answer');

    const ok = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { answers: [{ picked: [1] }, { picked: [2, 0], text: 'Fox' }] } });
    assert.equal(ok.status, 200, ok.body);
    // The answer returns once tmux has every key, not once the dialog has read the last: the
    // dialog logs each key before it redraws, so what was typed is read once it shows them sent.
    // Green, Cheese, Basil, down to "Type something", Fox, Tab to Submit, Enter, then submit the review.
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('SUBMITTED'), 5000, 'the dialog took every answer');
    assert.match(keys(log), /^213(\x1b\[B|\x1bOB){3}Fox\t\r1$/);
  } finally {
    await cleanup(ah);
  }
});

test('a message sent while the question dialog is up waits in the queue instead of choosing a row', async () => {
  const { ah, uid, log, window } = await dialogSession('question', { kind: 'choice', text: 'Pick a color', questions: QUESTIONS });
  try {
    await until(async () => (await window())?.ask?.questions, 10000, 'question surfaces');
    // The dialog drops a paste and takes Enter as its highlighted row: typed, this would
    // answer "Red" for you and lose the words.
    const r = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'Something I noticed' } });
    assert.equal(r.status, 200, r.body);
    assert.equal(r.json().outcome, 'queued');
    assert.equal(r.json().held, 'picker');
    await sleep(500);
    assert.equal(keys(log), '', 'nothing typed into the dialog');
    assert.equal((await window())?.status, 'waiting', 'still asking');
  } finally {
    await cleanup(ah);
  }
});

test('input from elsewhere mid-way stops the answer instead of misplacing it', async () => {
  const { ah, uid, log, window } = await dialogSession('hijacked', { kind: 'choice', text: 'Pick a color', questions: QUESTIONS });
  try {
    await until(async () => (await window())?.ask?.questions, 10000, 'question surfaces');
    const r = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { answers: [{ picked: [1] }, { picked: [0] }] } });
    assert.equal(r.status, 409, r.body);
    assert.match(r.json().error, /stopped after 1 of 2/);
    assert.equal(keys(log), '2', 'only the first question was answered; nothing went into the other one');
  } finally {
    await cleanup(ah);
  }
});

test('stale hook questions give way to the question on screen', async () => {
  const { ah, uid, log, window } = await dialogSession('question', { kind: 'choice', text: 'Other', questions: [{ ...QUESTIONS[0], question: 'Pick a planet' }] });
  try {
    const step = await until(async () => {
      const w = await window();
      return w?.ask?.kind === 'choice' && !w.ask.questions && w.ask.dialog ? w : null;
    }, 10000, 'screen question instead of stale hook questions');
    assert.equal(step.ask.dialog.question, 'Pick a color');
    assert.equal(step.ask.dialog.total, 2);
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { answers: [{ picked: [0] }] } })).status, 409);
    const wrong = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { current: { question: 'Pick a planet', answer: { picked: [0] } } } });
    assert.equal(wrong.status, 409, wrong.body);
    assert.equal(keys(log), '');
    const one = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { current: { question: 'Pick a color', answer: { picked: [2] } } } });
    assert.equal(one.status, 200, one.body);
    await until(() => keys(log) === '3', 5000, 'one digit for the question on screen');
  } finally {
    await cleanup(ah);
  }
});

// Claude Code 2.1.346 redrew the dialog: an "Ask" header, a footer of lower-case keys ending
// "esc to cancel", "Type something else". ah read none of it, so a question a hook reported was
// shown as "working", with nothing to answer in the GUI (the owner's report, 2026-12-13).
test("Claude Code 2.1.346's dialog is a question, answered whole with its own keys", async () => {
  const { ah, id, uid, log, window } = await dialogSession('question2', { kind: 'choice', text: 'Pick a color', questions: QUESTIONS });
  try {
    const w = await until(async () => {
      const w = await window();
      return w?.status === 'waiting' && w.ask?.kind === 'choice' && w.ask.questions ? w : null;
    }, 10000, 'question surfaces as waiting');
    assert.equal(w.ask.questions.length, 2);
    const ok = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { answers: [{ picked: [1] }, { picked: [2, 0] }] } });
    assert.equal(ok.status, 200, ok.body);
    // Green; Cheese, Basil; down past "Type something else" to Next, Enter; then submit the review.
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('SUBMITTED'), 5000, 'the dialog took every answer');
    assert.match(keys(log), /^213(\x1b\[B|\x1bOB){4}\r1$/);
  } finally {
    await cleanup(ah);
  }
});

test("2.1.346's one multi-select question is sent from its Submit row: there's no review", async () => {
  const { ah, id, uid, log, window } = await dialogSession('multi2', { kind: 'choice', text: 'Pick toppings', questions: [QUESTIONS[1]] });
  try {
    await until(async () => {
      const w = await window();
      return w?.status === 'waiting' && w.ask?.questions ? w : null;
    }, 10000, 'question surfaces as waiting');
    const ok = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { answers: [{ picked: [0, 2] }] } });
    assert.equal(ok.status, 200, ok.body);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('SUBMITTED'), 5000, 'sent');
    await sleep(200); // a key after Submit would be right behind it
    assert.match(keys(log), /^13(\x1b\[B|\x1bOB){4}\r$/, 'nothing after Submit: a "1" would tick Cheese again');
  } finally {
    await cleanup(ah);
  }
});

test("2.1.346: the question on screen is answered on its own, and Chat about this is Esc", async () => {
  const { ah, id, uid, log, window } = await dialogSession('question2', { kind: 'choice', text: 'Other', questions: [{ ...QUESTIONS[0], question: 'Pick a planet' }] });
  try {
    const step = await until(async () => {
      const w = await window();
      return w?.ask?.kind === 'choice' && !w.ask.questions && w.ask.dialog ? w : null;
    }, 10000, 'the question on screen');
    assert.equal(step.ask.dialog.question, 'Pick a color');
    assert.equal(step.ask.dialog.total, 2);
    assert.equal(step.ask.dialog.answered, 0);
    const one = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { current: { question: 'Pick a color', answer: { picked: [2] } } } });
    assert.equal(one.status, 200, one.body);
    const next = await until(async () => {
      const w = await window();
      return w?.ask?.dialog?.question === 'Pick toppings' ? w : null;
    }, 10000, 'the next question');
    assert.equal(next.ask.dialog.answered, 1);
    assert.equal(next.ask.dialog.multiSelect, true);
    const two = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { current: { question: 'Pick toppings', answer: { picked: [1] } } } });
    assert.equal(two.status, 200, two.body);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('Submit answers'), 5000, 'the review');
    assert.match(keys(log), /^32(\x1b\[B|\x1bOB){4}\r$/);
  } finally {
    await cleanup(ah);
  }
  const chat = await dialogSession('question2', { kind: 'choice', text: 'Other', questions: [{ ...QUESTIONS[0], question: 'Pick a planet' }] });
  try {
    await until(async () => (await chat.window())?.ask?.dialog, 10000, 'the question on screen');
    const r = await http(chat.ah, 'POST', `/api/sessions/${chat.uid}/questions`, { body: { chat: true, question: 'Pick a color' } });
    assert.equal(r.status, 200, r.body);
    await until(() => keys(chat.log) === '\x1b', 5000, 'Esc, not a row past the options');
  } finally {
    await cleanup(chat.ah);
  }
});

test('picks a row of a permission prompt by its digit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${fixture} permission ${log}`, match: '^node$', questions: 'claude', waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['Escape'] }],
  }, dir);
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { uid } = created.json();
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    const w = await until(async () => {
      const w = await window();
      return w?.status === 'waiting' && w.ask?.options?.length ? w : null;
    }, 15000, 'permission prompt with options');
    assert.deepEqual(w.ask.options.map((o: any) => o.label), ['Yes', "Yes, and don't ask again for rm commands", 'No, and tell Claude what to do differently (esc)']);
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '7' } })).status, 409);
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '2' } })).status, 200);
    await until(() => keys(log) === '2', 5000, 'digit typed');
    // The picker is still on screen (the agent hasn't redrawn): a second tap types nothing.
    const again = await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '2' } });
    assert.equal(again.status, 409, again.body);
    assert.equal(again.json().code, 'already_answered');
    await sleep(300);
    assert.equal(keys(log), '2', 'typed once');
  } finally {
    await cleanup(ah);
  }
});

test('a permission whose heading scrolled off a short window says it may not be whole', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'codex', name: 'Test', command: `exec ${process.execPath} ${fixture} codex ${dir}/keys.log`, match: '^node$', waitingPatterns: ['Yes, proceed'] }],
  }, dir);
  try {
    const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'codex', cwd: `${ah.dir}/files` } })).json();
    const asked = (cut: boolean, what: string) =>
      until(async () => {
        const w = (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
        return w?.status === 'waiting' && w.ask?.options?.length === (cut ? 1 : 3) && w.ask.cut === cut ? w.ask : null;
      }, 15000, what);
    assert.match((await asked(false, 'the prompt, whole')).text, /^Would you like to run the following command\?\n\$ rm -rf \/srv\/data &&/);
    ah.tmux('resize-window', '-t', id, '-x', '100', '-y', '9');
    const short = await asked(true, 'the same prompt, its beginning off the screen');
    assert.doesNotMatch(short.text, /rm -rf/, 'the line that matters is not there');
    assert.match(short.text, /echo done$/);
    assert.equal(short.unseen, true);
    assert.match(short.options[0].label, /^No, /, 'no yes to what nobody can read here');
  } finally {
    await cleanup(ah);
  }
});

test('approve from a notification goes through only while the same prompt is showing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${fixture} permission ${log}`, match: '^node$', questions: 'claude', waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['Escape'] }],
  }, dir);
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { uid } = created.json();
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    const w = await until(async () => {
      const w = await window();
      return w?.status === 'waiting' && w.answerable && w.askId ? w : null;
    }, 15000, 'an answerable prompt with its id');
    assert.match(w.askId, /^[0-9a-f]{16}$/);
    // An alert about an older prompt: refused, nothing typed.
    const stale = await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve', prompt: '0123456789abcdef' } });
    assert.equal(stale.status, 409, stale.body);
    assert.match(stale.json().error, /asking something else/);
    assert.equal(keys(log), '');
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve', prompt: 7 } })).status, 400, 'a prompt id is a string');
    // The one it shows: approved.
    const ok = await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body: { answer: 'approve', prompt: w.askId } });
    assert.equal(ok.status, 200, ok.body);
    await until(() => keys(log) === '\r', 5000, 'Enter typed');
    // The prompt is still on screen (the agent hasn't redrawn): a second tap, from this
    // device or another, with or without the prompt's id, types nothing.
    for (const body of [{ answer: 'approve', prompt: w.askId }, { answer: 'approve' }, { answer: 'deny' }]) {
      const again = await http(ah, 'POST', `/api/sessions/${uid}/answer`, { body });
      assert.equal(again.status, 409, again.body);
      assert.equal(again.json().code, 'already_answered');
    }
    await sleep(300);
    assert.equal(keys(log), '\r', 'typed once');
  } finally {
    await cleanup(ah);
  }
});

/** ah with one session on the picker fixture's `mode`, once it asks with rows to pick. */
async function pickerSession(mode: string, preset: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${fixture} ${mode} ${log}`, match: '^node$', questions: 'claude', waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['Escape'], ...preset }],
  }, dir);
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    const w = await until(async () => {
      const w = await window();
      return w?.status === 'waiting' && w.ask?.options?.length && w.askId ? w : null;
    }, 15000, 'a prompt with rows and an id');
    return { ah, id, uid, log, window, w };
  } catch (err) {
    await cleanup(ah);
    throw err;
  }
}

/** `ah …` against that host. */
const ahCli = (ah: Ah, ...args: string[]) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) => {
    execFile(process.execPath, [fileURLToPath(new URL('../bin/ah.js', import.meta.url)), ...args], { env: { ...ah.env, AH_PORT: String(ah.port) } }, (e, out, err) => resolve({ code: e ? 1 : 0, out, err }));
  });

/** The agent's request goes, and another of the same shape is on screen (fixtures/picker.js). */
const replaceAsk = (ah: { tmux: (...args: string[]) => string }, id: string) => process.kill(Number(ah.tmux('display-message', '-p', '-t', id, '#{pane_pid}').trim()), 'SIGUSR2');

test('a row picked for one request never answers the one that replaced it', async () => {
  const { ah, id, uid, log, window, w } = await pickerSession('permission');
  try {
    assert.match(w.ask.text, /rm -rf build/);
    const choose = (body: object) => http(ah, 'POST', `/api/sessions/${uid}/choose`, { body });
    // Before the client hears: its "1" was for the first command, and the second offers a "1" too.
    replaceAsk(ah, id);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('rm -rf src'), 5000, 'another command is up');
    const stale = await choose({ key: '1', prompt: w.askId });
    assert.equal(stale.status, 409, stale.body);
    assert.equal(stale.json().code, 'prompt_changed');
    assert.equal((await choose({ key: '1', prompt: 7 })).status, 400, 'a prompt id is a string');
    await sleep(300);
    assert.equal(keys(log), '', 'nothing typed');
    // The one it shows now: picked.
    const next = await window();
    assert.deepEqual(next.ask.options, w.ask.options, 'the same rows');
    assert.notEqual(next.askId, w.askId);
    const ok = await choose({ key: '1', prompt: next.askId });
    assert.equal(ok.status, 200, ok.body);
    await until(() => keys(log) === '1', 5000, 'the row picked');
  } finally {
    await cleanup(ah);
  }
});

test('a number typed for one request never answers the one that replaced it, nor goes as a message', async () => {
  const { ah, id, uid, log, window, w } = await pickerSession('permission');
  try {
    const say = (body: object) => http(ah, 'POST', `/api/sessions/${uid}/send`, { body });
    // "1" and Send, as the next command comes up: it has a "1" too.
    replaceAsk(ah, id);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('rm -rf src'), 5000, 'another command is up');
    const stale = await say({ text: '1', id: 'typed-1', prompt: w.askId });
    assert.equal(stale.status, 409, stale.body);
    assert.equal(stale.json().code, 'prompt_changed');
    // Nor a key the new one has no row for: it would wait in the queue, and go in as a message of one letter.
    const none = await say({ text: 'z', prompt: w.askId });
    assert.equal(none.json().code, 'prompt_changed', none.body);
    assert.equal((await say({ text: '1', prompt: 7 })).status, 400, 'a prompt id is a string');
    await sleep(300);
    assert.equal(keys(log), '', 'nothing typed');
    assert.equal((await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().length, 0, 'nothing queued');
    // Words don't answer a picker: they wait for it, whichever it is.
    const words = await say({ text: 'and then run the tests', prompt: w.askId });
    assert.equal(words.json().outcome, 'queued', words.body);
    // The one it shows now, named: picked. The refused message's own id isn't spent.
    const next = await window();
    assert.notEqual(next.askId, w.askId);
    const ok = await say({ text: '1', id: 'typed-1', prompt: next.askId });
    assert.equal(ok.json().outcome, 'delivered', ok.body);
    await until(() => keys(log).startsWith('1'), 5000, 'the row picked');
    // Its answer was lost, and it's asked again under its id: it was taken, though that request is over.
    const again = await say({ text: '1', id: 'typed-1', prompt: next.askId });
    assert.equal(again.json().outcome, 'delivered', again.body);
    await sleep(300);
    assert.equal(keys(log), '1', 'picked once');
  } finally {
    await cleanup(ah);
  }
});

test('words typed as the answer to one question never answer the one that replaced it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${fixture} words ${log}`, match: '^node$', waitingPatterns: ['Which \\w+ do you want'] }],
  }, dir);
  try {
    const { id, uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${ah.dir}/files` } })).json();
    const asks = (what: string) => until(async () => {
      const w = (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
      return w?.status === 'waiting' && w.askId && w.ask?.text?.includes(what) ? w : null;
    }, 15000, `it asks for a ${what}`);
    const say = (body: object) => http(ah, 'POST', `/api/sessions/${uid}/send`, { body });
    const w = await asks('color');
    // Sent at once, before ah has read what is up now as a question.
    replaceAsk(ah, id);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('Which size'), 5000, 'another question is up');
    const early = await say({ text: 'blue', prompt: w.askId });
    assert.notEqual(early.json().outcome, 'delivered', early.body);
    // And once ah has read the second.
    const next = await asks('size');
    const stale = await say({ text: 'green', prompt: w.askId });
    assert.deepEqual([stale.status, stale.json().code], [409, 'prompt_changed'], stale.body);
    await sleep(300);
    assert.equal(keys(log), '', 'nothing typed');
    const ok = await say({ text: 'large', prompt: next.askId });
    assert.equal(ok.json().outcome, 'delivered', ok.body);
    await until(() => keys(log).includes('large'), 5000, 'typed');
  } finally {
    await cleanup(ah);
  }
});

test('a number that names no request, as from an older page or app, picks a row of what is asked now', async () => {
  const { ah, id, uid, log } = await pickerSession('permission');
  try {
    replaceAsk(ah, id);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('rm -rf src'), 5000, 'another command is up');
    const ok = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: '1' } });
    assert.equal(ok.json().outcome, 'delivered', ok.body);
    await until(() => keys(log) === '1', 5000, 'the row picked');
  } finally {
    await cleanup(ah);
  }
});

test('one letter to an agent that asks nothing is a message, unless it names a request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${fixture} plain ${log}`, match: '^node$', questions: 'claude', waitingPatterns: ['Do you want to proceed'] }],
  }, dir);
  try {
    const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${ah.dir}/files` } })).json();
    await until(async () => ['idle', 'attention'].includes((await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid)?.status), 15000, 'at its prompt');
    const say = (body: object) => http(ah, 'POST', `/api/sessions/${uid}/send`, { body });
    const gone = await say({ text: 'y', prompt: '0123456789abcdef' });
    assert.deepEqual([gone.status, gone.json().code], [409, 'not_waiting'], gone.body);
    assert.equal(keys(log), '', 'nothing typed');
    const ok = await say({ text: 'y' });
    assert.equal(ok.json().outcome, 'delivered', ok.body);
    await until(() => keys(log).includes('y'), 5000, 'typed');
  } finally {
    await cleanup(ah);
  }
});

test('a row picked while another answer is going in is checked again when its turn comes', async () => {
  const { ah, uid, log, window, w } = await pickerSession('trust', { trust: { pattern: 'Trust this folder\\?', accept: '^Yes' } });
  try {
    assert.equal(w.ask.gate?.kind, 'trust');
    const choose = (body: object) => http(ah, 'POST', `/api/sessions/${uid}/choose`, { body });
    // Two devices trust the folder at once. The first key brings a command to approve, and ah
    // watches the screen a moment before the second one's turn: by then a "1" means something else.
    const first = choose({ key: '1' });
    const second = choose({ key: '1', prompt: w.askId });
    await until(() => keys(log) === '1', 5000, 'the first is typed');
    await until(async () => /rm -rf src/.test((await window())?.ask?.text ?? ''), 5000, 'the command is up');
    assert.equal((await first).status, 200);
    const late = await second;
    assert.equal(late.status, 409, late.body);
    assert.equal(late.json().code, 'prompt_changed');
    await sleep(300);
    assert.equal(keys(log), '1', 'the command is not approved');
  } finally {
    await cleanup(ah);
  }
});

test("a whole form's answers go only to the form they were given for", async () => {
  const { ah, id, uid, log, window } = await dialogSession('question', { kind: 'choice', text: 'Pick a color', questions: QUESTIONS });
  try {
    const w = await until(async () => {
      const w = await window();
      return w?.ask?.questions ? w : null;
    }, 10000, 'the first form');
    const after = [{ ...QUESTIONS[0], question: 'Pick a background' }, QUESTIONS[1]];
    ah.tmux('set-option', '-w', '-t', id, '@ah-ask', JSON.stringify({ kind: 'choice', text: 'Pick a background', questions: after }));
    replaceAsk(ah, id);
    const next = await until(async () => {
      const w = await window();
      return w?.ask?.questions?.[0].question === 'Pick a background' ? w : null;
    }, 10000, 'another form of the same shape');
    const answers = [{ picked: [1] }, { picked: [0] }];
    const stale = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { answers, prompt: w.askId } });
    assert.equal(stale.status, 409, stale.body);
    assert.equal(stale.json().code, 'prompt_changed');
    // One question answered, or talked over instead, says which it was for the same way: its text
    // alone may have been read after the change (`ah answer --pick` reads it as it answers).
    const question = 'Pick a background';
    for (const body of [{ current: { question, answer: { picked: [1] } } }, { chat: true, question }]) {
      const late = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { ...body, prompt: w.askId } });
      assert.deepEqual([late.status, late.json().code], [409, 'prompt_changed'], late.body);
    }
    const cli = (...args: string[]) => ahCli(ah, 'answer', uid, ...args);
    for (const how of [['--pick', '2'], ['--answers', JSON.stringify(answers)], ['--text', 'Teal'], ['--chat']]) {
      const late = await cli(...how, '--prompt', w.askId);
      assert.notEqual(late.code, 0, `${how[0]}: ${late.out}`);
      assert.match(late.err, /has changed/, how[0]);
    }
    await sleep(300);
    assert.equal(keys(log), '', 'nothing typed');
    const ok = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { answers, prompt: next.askId } });
    assert.equal(ok.status, 200, ok.body);
    await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes('SUBMITTED'), 5000, 'the form it was for');
  } finally {
    await cleanup(ah);
  }
});

/** One question, asked again in the same words with its rows in another order: "2" is another colour. */
for (const hooked of [true, false])
  test(`an answer for a question's old rows is refused once it has others (${hooked ? 'from the hook' : 'read off the screen'})`, async () => {
    const { ah, id, uid, log, window } = await dialogSession('rows', hooked ? { kind: 'choice', text: 'Pick a color', questions: QUESTIONS } : undefined);
    try {
      const shows = (first: string) =>
        until(async () => {
          const w = await window();
          return w?.ask?.dialog?.options[0].label === first && !!w.ask.questions === hooked && w.askId ? w : null;
        }, 10000, `${first} is the first row`);
      const w = await shows('Red');
      const after = [{ ...QUESTIONS[0], options: ['Blue', 'Red', 'Green'].map((label) => ({ label })) }, QUESTIONS[1]];
      if (hooked) ah.tmux('set-option', '-w', '-t', id, '@ah-ask', JSON.stringify({ kind: 'choice', text: 'Pick a color', questions: after }));
      replaceAsk(ah, id);
      const next = await shows('Blue');
      assert.equal(next.ask.text, w.ask.text, 'the same words');
      const question = 'Pick a color';
      const whole = { answers: [{ picked: [1] }, { picked: [0] }] };
      const one = { current: { question, answer: { picked: [1] } } };
      for (const body of [whole, one, { chat: true, question }]) {
        const late = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { ...body, prompt: w.askId } });
        assert.deepEqual([late.status, late.json().code], [409, 'prompt_changed'], late.body);
      }
      await sleep(300);
      assert.equal(keys(log), '', 'nothing typed');
      const ok = await http(ah, 'POST', `/api/sessions/${uid}/questions`, { body: { ...(hooked ? whole : one), prompt: next.askId } });
      assert.equal(ok.status, 200, ok.body);
      await until(() => keys(log).startsWith('2'), 5000, 'the row it was for');
    } finally {
      await cleanup(ah);
    }
  });

test('ticking boxes and moving the cursor in a question leaves it the same prompt', async () => {
  const { ah, id, log, window } = await dialogSession('multi2', { kind: 'choice', text: 'Pick toppings', questions: [QUESTIONS[1]] });
  try {
    const w = await until(async () => {
      const w = await window();
      return w?.ask?.questions && w.askId ? w : null;
    }, 10000, 'the question, untouched');
    ah.tmux('send-keys', '-t', id, '2', 'Down');
    const ticked = await until(async () => {
      const w = await window();
      return w?.ask?.dialog?.options[1].checked ? w : null;
    }, 10000, 'a box ticked in the terminal');
    assert.ok(keys(log), 'typed there');
    assert.notEqual(ticked.ask.dialog.cursor, w.ask.dialog.cursor, 'and the cursor moved');
    assert.equal(ticked.ask.questions, undefined, 'answered from the screen now');
    assert.equal(ticked.askId, w.askId);
  } finally {
    await cleanup(ah);
  }
});

test('a hook stuck on "waiting" over a screen with no prompt does not hold "needs you"', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${fixture} plain ${dir}/keys.log`, match: '^node$' }],
  }, dir);
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${ah.dir}/files` } });
    const { id, uid } = created.json();
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    await until(async () => (await window())?.agent === 'test-claude', 15000, 'agent detected');
    ah.tmux(
      'set-option', '-w', '-t', id, '@ah-harness', 'test-claude',
      ';', 'set-option', '-w', '-t', id, '@ah-state', 'waiting',
      ';', 'set-option', '-w', '-t', id, '@ah-state-at', String(Math.floor(Date.now() / 1000)),
      ';', 'set-option', '-w', '-t', id, '@ah-ask', JSON.stringify({ kind: 'tool', text: 'Editing notes.md' }),
    );
    await until(async () => {
      const w = await window();
      return w && w.status !== 'waiting' && w.statusSource === 'hook';
    }, 10000, 'stale waiting dropped once its input box is back');
  } finally {
    await cleanup(ah);
  }
});

test('a named message that picked a row, asked again, picks nothing more', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${fixture} permission ${log}`, match: '^node$', questions: 'claude', waitingPatterns: ['Do you want to proceed'], approveKeys: ['Enter'], denyKeys: ['Escape'] }],
  }, dir);
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${ah.dir}/files` } });
    const { uid } = created.json();
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    await until(async () => (await window())?.ask?.options?.length, 15000, 'the picker');
    const first = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: '2', id: 'pick-1' } });
    assert.equal(first.json().outcome, 'delivered', first.body);
    await until(() => keys(log) === '2', 5000, 'row picked');
    // The answer was lost; asked again with the same id, long after the hold.
    await sleep(4500);
    const again = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: '2', id: 'pick-1' } });
    assert.equal(again.status, 200, again.body);
    assert.equal(again.json().outcome, 'delivered');
    await sleep(500);
    assert.equal(keys(log), '2', 'picked once');
  } finally {
    await cleanup(ah);
  }
});

test('two devices answering the same question: the first is typed, the second is told it was answered', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const log = `${dir}/keys.log`;
  const ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ id: 'test-claude', name: 'Test', command: `exec ${process.execPath} ${fixture} words ${log}`, match: '^node$', waitingPatterns: ['Which color do you want'] }],
  }, dir);
  try {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'test-claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { uid } = created.json();
    const window = async () => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
    await until(async () => (await window())?.status === 'waiting', 15000, 'waiting on its question');
    const [a, b] = await Promise.all([
      http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'blue' } }),
      http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'green' } }),
    ]);
    const [won, lost] = a.status === 200 ? [a, b] : [b, a];
    assert.equal(won.json().outcome, 'delivered', won.body);
    assert.equal(lost.status, 409, lost.body);
    assert.equal(lost.json().code, 'already_answered');
    await sleep(500);
    const typed = keys(log);
    assert.ok(typed.includes('blue') !== typed.includes('green'), `one answer typed, not both: ${JSON.stringify(typed)}`);
    assert.equal((await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().length, 0, 'and nothing waits to land later as a turn');
  } finally {
    await cleanup(ah);
  }
});
