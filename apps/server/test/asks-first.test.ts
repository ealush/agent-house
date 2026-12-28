// A list stands on Claude Code's screen that no hook speaks of (it asks how to go on with an old conversation), and a
// message waits for that session. ah took it for idle: every few seconds it went to type the message, said "working",
// found the list and took it back: about 1,000 times in under two hours, and the session jumped up and down every list.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PRESETS } from '../server/config.ts';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/asks-first.js', import.meta.url));
const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));

/** Claude Code 2.1.358's, as it goes on with a long conversation of hours ago. */
const RESUME = {
  asks: ['This session is 4h 15m old and 332.3k tokens.', '', 'Resuming the full session uses a lot of your usage limits. Resuming from a', 'summary uses less.', ''],
  rows: ['Resume from summary (instant, recommended)', 'Resume full session as-is', "Don't ask again"],
  foot: 'enter to confirm · esc to cancel',
};
/** One ah has never heard of. */
const UNKNOWN = { asks: ['Orbit has a new home for its notes.', ''], rows: ['Move them now', 'Keep them here'], foot: 'enter to go on' };

let ah: Ah;
before(async () => {
  const claude = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
  ah = await startAh({
    auth: { mode: 'off' },
    idleAfter: 1,
    presets: [{ ...claude, command: `exec ${process.execPath} ${fixture}`, match: '^node$', catalog: undefined }],
  });
});
after(() => cleanup(ah));

const view = async (uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
const queue = async (uid: string) => (await http(ah, 'GET', `/api/sessions/${uid}/queue?unsent=1`)).json();
const send = async (uid: string, text: string) => (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json();
const cli = (...args: string[]) =>
  new Promise<{ code: number; out: string }>((resolve) =>
    execFile(process.execPath, [CLI, ...args], { env: { ...ah.env, AH_PORT: String(ah.port), AH_SESSION_UID: '', AH_SESSION_TOKEN: '' } }, (err, stdout, stderr) => resolve({ code: err ? Number(err.code) || 1 : 0, out: stdout + stderr })));

let made = 0;
async function open(asks: Record<string, unknown>, up = 'enter to', headers: Record<string, string> = {}) {
  const cwd = join(ah.dir, 'files', `orbit-${++made}`);
  mkdirSync(cwd);
  writeFileSync(join(cwd, 'asks.json'), JSON.stringify(asks));
  const res = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd }, headers });
  assert.equal(res.status, 201, res.body);
  const { id, uid } = res.json();
  await until(() => ah.tmux('capture-pane', '-p', '-t', id).includes(up), 20_000, 'its list is up');
  const keys = () => (existsSync(join(cwd, 'keys.log')) ? readFileSync(join(cwd, 'keys.log'), 'utf8').trim().split('\n') : []);
  return { id, uid, cwd, keys, picked: () => keys().filter((l) => l.startsWith('PICKED:')).map((l) => l.slice(7)) };
}

/** Each status and hold pages are told of a session, as they change, until the returned function is called. */
function watch(uid: string): () => string[] {
  const seen: string[] = [];
  let buf = '';
  const req = request({ host: '127.0.0.1', port: ah.port, path: '/api/events', headers: { host: `localhost:${ah.port}` } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n\n')) >= 0; buf = buf.slice(i + 2)) {
        const data = /^data: (.*)$/m.exec(buf.slice(0, i))?.[1];
        const w = data && JSON.parse(data).windows?.find((x: any) => x.uid === uid);
        const now = w && `${w.status}${w.queueHeld ? ` · ${w.queueHeld.reason}` : ''}`;
        if (now && seen.at(-1) !== now) seen.push(now);
      }
    });
  });
  req.on('error', () => {});
  req.end();
  return () => (req.destroy(), seen);
}
const gone = (uid: string) => until(async () => (await queue(uid)).length === 0 && !(await view(uid)).delivering, 25_000, 'the message went in');
const got = (s: { id: string }, text: string) => until(() => ah.tmux('capture-pane', '-p', '-J', '-t', s.id).includes(`Got: ${text}`), 15_000, 'answered');

const LISTS = { 'with numbers': {}, 'picked with the arrows': { plain: true, foot: 'enter to confirm · esc to cancel' } };
test("a list ah doesn't know: the message waits for it, and the session never reads as working", { timeout: 90_000 }, async () => {
  await Promise.all(
    Object.entries(LISTS).map(async ([what, more]) => {
      const s = await open({ ...UNKNOWN, ...more });
      // Past the time a new agent is given to start.
      await sleep(7000);
      await until(async () => ['idle', 'attention'].includes((await view(s.uid))?.status), 15_000, `${what}: idle`);
      const since = ah.log().length;
      const done = watch(s.uid);
      assert.equal((await send(s.uid, 'Add a test for it')).outcome, 'queued', what);
      await sleep(20_000);
      const seen = done();
      assert.ok(seen.length, what);
      assert.deepEqual(seen.filter((x) => x.startsWith('busy')), [], `${what}: never working: ${seen.join(', ')}`);
      assert.equal(ah.log().slice(since).split(`queue delivery to ${s.id} `).length - 1, 0, `${what}: nor tried while it stands there`);
      assert.deepEqual(s.keys(), [], `${what}: no key went into it`);
      assert.equal((await view(s.uid)).queueHeld?.reason, 'terminal', what);
      // Send now says so at once, and the message stays what it was.
      const [item] = await queue(s.uid);
      const again = watch(s.uid);
      const now = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${item.id}/send-now`);
      assert.equal(now.json().code, 'answer_first', `${what}: ${now.body}`);
      await sleep(3000);
      assert.deepEqual(again().filter((x) => x.startsWith('busy')), [], `${what}: nor by Send now`);
      assert.deepEqual((await queue(s.uid)).map((q: any) => q.id), [item.id], what);
      // Answered in its terminal: the message goes in, once.
      ah.tmux('send-keys', '-t', s.id, 'Enter');
      await gone(s.uid);
      await got(s, 'Add a test for it');
      assert.equal((await view(s.uid)).queueHeld, null, what);
      assert.deepEqual(s.picked(), [UNKNOWN.rows[0]], what);
    }),
  );
});

test('how to go on with an old conversation is a request like any other: each of its answers, from the page and the command line', { timeout: 90_000 }, async () => {
  await Promise.all(
    [
      { hook: true, by: 'page', key: '1' },
      { hook: true, by: 'cli', key: '2' },
      { hook: true, by: 'cli', key: '3' },
      // A window just come back: its hook hasn't said a word.
      { hook: false, by: 'page', key: '2' },
      { hook: false, by: 'cli', key: '1' },
    ].map(async ({ hook, by, key }) => {
      const what = `${hook ? 'its hook spoke' : 'no hook yet'}, ${key} by ${by}`;
      const s = await open({ ...RESUME, hook });
      if (hook) await until(() => ah.tmux('show-options', '-wqv', '-t', s.id, '@ah-state').trim() === 'idle', 10_000, `${what}: its hook spoke`);
      await sleep(3000);
      const w = await view(s.uid);
      assert.deepEqual([w.status, w.ask?.kind, w.ask?.options?.map((o: any) => o.label)], ['waiting', 'screen', RESUME.rows], `${what}: ${JSON.stringify(w.ask)}`);
      assert.match(w.ask.text, /^This session is 4h 15m old and 332\.3k tokens\.[^]*summary uses less\.$/, what);
      // What you say meanwhile isn't its answer: it waits, and goes in after.
      const text = `Go on with ${key}`;
      const sent = await send(s.uid, text);
      assert.deepEqual([sent.outcome, sent.held], ['queued', 'picker'], what);
      const now = await http(ah, 'POST', `/api/sessions/${s.uid}/queue/${sent.queueId}/send-now`);
      assert.equal(now.json().code, 'answer_first', `${what}: ${now.body}`);
      await until(async () => (await view(s.uid)).queueHeld?.reason === 'prompt', 10_000, `${what}: it says so`);
      assert.deepEqual(s.keys(), [], `${what}: no key so far`);
      if (by === 'cli') {
        const r = await cli('answer', s.uid, key);
        assert.equal(r.code, 0, `${what}: ${r.out}`);
      } else assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/choose`, { body: { key, prompt: w.askId } })).status, 200, what);
      await gone(s.uid);
      await got(s, text);
      assert.deepEqual(s.picked(), [RESUME.rows[Number(key) - 1]], what);
    }),
  );
});

test('the session that started it may say how it goes on, but not that it never asks again', { timeout: 60_000 }, async () => {
  const chief = await open({ ...UNKNOWN, late: 'never' }, 'for shortcuts');
  const headers = JSON.parse(readFileSync(join(chief.cwd, 'session.json'), 'utf8'));
  assert.equal((await http(ah, 'PUT', `/api/sessions/${chief.uid}/supervision`, { body: { role: 'chief' } })).status, 200);
  const s = await open(RESUME, 'enter to', headers);
  assert.equal((await http(ah, 'PUT', `/api/sessions/${s.uid}/supervision`, { body: { role: 'worker', managedBy: chief.uid } })).status, 200);
  await until(async () => (await view(s.uid))?.status === 'waiting', 15_000, 'it needs an answer');
  const choose = (key: string) => http(ah, 'POST', `/api/sessions/${s.uid}/choose`, { body: { key }, headers });
  const never = await choose('3');
  assert.equal(never.status, 403, never.body);
  assert.deepEqual(s.keys(), []);
  const summary = await choose('1');
  assert.equal(summary.status, 200, summary.body);
  await until(() => s.picked().length > 0, 10_000, 'picked');
  assert.deepEqual(s.picked(), [RESUME.rows[0]]);
});
