// A session whose turn never ends (background tasks, an agent its own queue keeps going) while
// other sessions write to it. On 2026-12-25 37 messages waited up to 3 h 28 min in one, though
// `queue.maxWait` is 10 minutes: the first lot went in, and nothing after it until the turn ended;
// and Claude Code's own "Press up to edit queued messages" counted as somebody's text in its box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/holding-agent.js', import.meta.url));
const config = (flags = '', maxWait = 3) => ({
  auth: { mode: 'off' },
  idleAfter: 1,
  queue: { maxWait },
  presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${fixture} ${flags}`, match: '^node$', feed: 'claude', midTurnInput: true }],
});

/** A session in a turn that never ends, and one that writes to it. */
async function bed(ah: Ah) {
  const open = async () => {
    const created = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
    assert.equal(created.status, 201, created.body);
    const { id, uid } = created.json();
    await until(async () => { const w = await view(ah, uid); return w?.harnessId && ['idle', 'attention'].includes(w.status); }, 20000, 'its conversation known, idle');
    return { id, uid };
  };
  const from = await open();
  const s = await open();
  const pid = ah.tmux('display-message', '-p', '-t', from.id, '#{pane_pid}').trim();
  const env = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
  const headers = { 'x-ah-session': env.AH_SESSION_UID!, 'x-ah-session-token': env.AH_SESSION_TOKEN! };
  assert.equal((await say(ah, s.uid, 'work for hours')).outcome, 'delivered');
  await until(async () => (await view(ah, s.uid))?.status === 'busy', 10000, 'busy');
  const report = async (word: string, on = ah) => assert.equal((await say(on, s.uid, `report ${word} ${'and what it found '.repeat(20)}`, headers)).outcome, 'queued');
  return { ...s, report };
}
const view = async (ah: Ah, uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
const say = async (ah: Ah, uid: string, text: string, headers: Record<string, string> = {}) => (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text }, headers })).json();
const queue = async (ah: Ah, uid: string) => (await http(ah, 'GET', `/api/sessions/${uid}/queue?unsent=1`)).json();
/** The words of what its conversation was given while it worked, in order. */
const given = (ah: Ah, word = /report (\w+)/) => {
  const root = join(ah.dir, 'claude', 'projects');
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl'))
    .flatMap((f) => readFileSync(join(root, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)))
    .filter((d) => d.type === 'attachment').flatMap((d) => d.attachment.prompt.match(word)?.[1] ?? []);
};
const words = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `r${String(i + from).padStart(2, '0')}`);

test('37 messages from another session go into a turn that never ends, once each and in order, and so does the next lot', { timeout: 150_000, skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
  const ah = await startAh(config('--step=4000'));
  try {
    const s = await bed(ah);
    for (const w of words(37)) await s.report(w);
    await until(async () => (await queue(ah, s.uid)).length === 0, 60_000, 'all 37 out of the queue');
    await until(() => given(ah).length >= 37, 15_000, 'all 37 in its conversation');
    assert.deepEqual(given(ah), words(37));
    // Hours later in the same turn: the next ones too.
    for (const w of words(3, 38)) await s.report(w);
    await until(() => given(ah).length >= 40, 30_000, 'the next lot as well');
    await sleep(6000);
    assert.deepEqual(given(ah), words(40), 'each once');
    const w = await view(ah, s.uid);
    assert.deepEqual([w.status, w.queued, w.unsent, w.queueHeld], ['busy', 0, 0, null]);
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-t', s.id), /SENT-NOW/, 'no Enter in its empty box: that would stop its turn');
  } finally {
    await cleanup(ah);
  }
});

// "Press up to edit queued messages, Enter to send them now": the Enter ah pressed again, taking the
// hint for its own text still in the box (32 times in the owner's log), would stop what runs.
test('no Enter is pressed again on the hint: one for each message, and its turn runs on', { timeout: 90_000, skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
  const ah = await startAh(config('--hold=HOLD'));
  try {
    const s = await bed(ah);
    writeFileSync(join(ah.dir, 'files', 'HOLD'), '');
    for (const w of words(3)) await s.report(w);
    await until(async () => (await queue(ah, s.uid)).length < 3 && /Press up to edit queued messages/.test(ah.tmux('capture-pane', '-p', '-t', s.id)), 20_000, 'the first held, its hint up');
    await until(async () => (await queue(ah, s.uid)).length === 0, 20_000, 'all three typed');
    // Past every look back at the box after an Enter.
    await sleep(4000);
    assert.doesNotMatch(ah.tmux('capture-pane', '-p', '-t', s.id), /SENT-NOW/);
    assert.doesNotMatch(ah.log(), /pressing it again/);
    assert.equal((await view(ah, s.uid)).status, 'busy');
    // Stopped, it hands back what it held: ah's, so out of its box and in once each.
    assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/interrupt`, {})).status, 200);
    await until(() => words(3).every((w) => said(ah).includes(`report ${w}`) || given(ah).includes(w)) || (rmSync(join(ah.dir, 'files', 'HOLD'), { force: true }), false), 45_000, 'in after the stop');
    const all = `${said(ah)}\n${given(ah).map((w) => `report ${w}`).join('\n')}`;
    for (const w of words(3)) assert.equal(all.split(`report ${w}`).length - 1, 1, `${w} once: ${all.slice(0, 1500)}`);
  } finally {
    await cleanup(ah);
  }
});

test('text of yours in its box holds them, and says so; gone, they go in', { timeout: 90_000, skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
  const ah = await startAh(config());
  try {
    const s = await bed(ah);
    ah.tmux('send-keys', '-t', s.id, '-l', 'half a thought');
    for (const w of words(3)) await s.report(w);
    await until(async () => (await view(ah, s.uid))?.queueHeld?.reason === 'box', 20_000, 'held by the text in its box');
    await sleep(4000);
    assert.deepEqual(given(ah), []);
    assert.match(ah.tmux('capture-pane', '-p', '-t', s.id), /❯ half a thought\s*\n/, 'yours, untouched');
    ah.tmux('send-keys', '-t', s.id, 'C-u');
    await until(() => given(ah).length === 3, 20_000, 'in');
    assert.deepEqual(given(ah), words(3));
  } finally {
    await cleanup(ah);
  }
});

test('one it never took holds up none of the others, and goes in again though the turn never ends', { timeout: 90_000, skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
  const ah = await startAh(config('--lose=r02 --unwritten'));
  try {
    const s = await bed(ah);
    for (const w of words(3)) await s.report(w);
    await until(() => given(ah).length === 2, 20_000, 'the two it took');
    for (const w of words(2, 4)) await s.report(w);
    await until(() => given(ah).includes('r05'), 30_000, 'and the next two');
    // It went on for several tool calls without it: typed again, once.
    await until(() => given(ah).includes('r02'), 40_000, 'the one it lost');
    await sleep(6000);
    assert.deepEqual(given(ah).toSorted(), words(5));
    assert.equal((await view(ah, s.uid)).status, 'busy');
  } finally {
    await cleanup(ah);
  }
});

test('one Claude Code has in its own queue is typed once, however many tool calls it goes past', { timeout: 90_000, skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
  const ah = await startAh(config('--keep=r02 --step=2000'));
  try {
    const s = await bed(ah);
    for (const w of words(3)) await s.report(w);
    await until(() => given(ah).length === 2, 20_000, 'the two it took');
    await until(() => given(ah).includes('r02'), 40_000, 'ten tool calls later, the third');
    await sleep(6000);
    assert.deepEqual(given(ah), ['r01', 'r03', 'r02']);
    const w = await view(ah, s.uid);
    assert.deepEqual([w.status, w.queued, w.unsent], ['busy', 0, 0]);
  } finally {
    await cleanup(ah);
  }
});

test('ah restarted while Claude Code holds some: none lost, none twice, and the rest go in', { timeout: 120_000, skip: process.platform !== 'linux' && 'reads /proc' }, async () => {
  const first = await startAh(config('--hold=HOLD'));
  let ah = first;
  try {
    const s = await bed(ah);
    const hold = join(ah.dir, 'files', 'HOLD');
    writeFileSync(hold, '');
    for (const w of words(4)) await s.report(w);
    await until(async () => (await queue(ah, s.uid)).length === 0, 20_000, 'typed in, held by the agent');
    assert.match(ah.tmux('capture-pane', '-p', '-t', s.id), /Press up to edit queued messages/);
    ah = await ah.restart();
    for (const w of words(2, 5)) await s.report(w, ah);
    await until(async () => (await queue(ah, s.uid)).length === 0, 20_000, 'the next two behind them');
    rmSync(hold);
    // One it was typing as it stopped is typed again, behind the others by then.
    await until(() => given(ah).length >= 6, 60_000, 'all six');
    await sleep(8000);
    assert.deepEqual(given(ah).toSorted(), words(6));
    assert.equal((await queue(ah, s.uid)).length, 0);
  } finally {
    await cleanup(first);
  }
});

/** Everything its conversations say. */
const said = (ah: Ah) => {
  const root = join(ah.dir, 'claude', 'projects');
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl')).map((f) => readFileSync(join(root, f), 'utf8')).join('\n')
    .split('\n').filter((l) => l.includes('"type":"user"')).join('\n');
};
