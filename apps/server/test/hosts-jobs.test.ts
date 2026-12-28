// A job that starts a session on another machine, and that machine away in the middle of it (docs/spec/13-conductor.md):
// two real hosts. The agent there asks to trust its folder first, so the job's prompt waits in the session's queue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakePresets, transcriptOf } from './fake-agents.ts';
import { http, sleep, until } from './helpers.ts';
import { hostNamed, QUICK_PING_MS, startHouse, started, state } from './hosts-bed.ts';

const ASKS = `#!/usr/bin/env node
process.stdout.write('\\x1b[2J\\x1b[H  /work/app\\n\\n  Trust this folder? Codex can read, edit, and run files here.\\n\\n› 1. Trust and continue\\n  2. Quit\\n\\n  enter continue · esc quit\\n');
process.stdin.setRawMode(true);
process.stdin.resume();
const on = async (d) => {
  if (!d.toString().includes('\\r')) return;
  process.stdin.off('data', on);
  process.stdout.write('\\x1b[2J\\x1b[H');
  await import(new URL('./claude-real.mjs', import.meta.url).href);
};
process.stdin.on('data', on);
`;
/** How long a try lasts, in seconds. */
const TRY = 20;

async function bed() {
  const h = await startHouse({ pingMs: QUICK_PING_MS, farPresets: (bin) => fakePresets(bin).map((p: any) => (p.id === 'claude' ? { ...p, trust: { pattern: 'Trust this folder\\? Codex can', accept: '^Trust and continue' }, approveKeys: ['Enter'], denyKeys: ['Escape'] } : p)) });
  renameSync(join(h.farBin, 'claude'), join(h.farBin, 'claude-real.mjs'));
  writeFileSync(join(h.farBin, 'claude'), ASKS);
  chmodSync(join(h.farBin, 'claude'), 0o755);
  const there = () => started(h.far) as Promise<any[]>;
  const online = (want: boolean) => until(async () => (await hostNamed(h.hub, 'far')).online === want, 20_000, want ? 'back' : 'away');
  const job = (await http(h.hub, 'POST', '/api/jobs', { body: { name: 'Nightly', action: { kind: 'launch', preset: 'claude', cwd: h.farProject, prompt: 'count the walruses', hostId: h.farId }, trigger: { kind: 'manual' }, policy: { retries: 3, backoffSeconds: 0, timeoutSeconds: TRY } } })).json();
  const runs = async () => (await http(h.hub, 'GET', `/api/jobs/${job.id}`)).json().runs.toReversed() as any[];
  await http(h.hub, 'POST', `/api/jobs/${job.id}/run`);
  const asks = () => until(async () => (await state(h.hub)).windows.find((x: any) => x.host && x.ask?.gate?.kind === 'trust'), 20_000, 'asks, seen from here');
  const w = await asks();
  await until(async () => (await runs())[0].delivery.acceptedAt && (await there()).find((x) => x.uid === w.uid)?.queued === 1, 15_000, 'its prompt waits there');
  const yes = async () => { const r = await http(h.far, 'POST', `/api/sessions/${w.uid}/choose`, { body: { key: '1' } }); assert.equal(r.status, 200, r.body); };
  const tries = (n: number) => until(async () => (await runs()).length >= n, (TRY + 15) * 1000, `try ${n}`);
  /** The job's last try is done; the session that did it is the first one started, and no other was. */
  const once = async () => {
    const last = await until(async () => { const r = (await runs()).at(-1); return ['succeeded', 'uncertain'].includes(r.state) && r; }, 45_000, 'over');
    assert.equal(last.state, 'succeeded', last.error);
    await sleep(3000);
    assert.deepEqual((await there()).filter((x) => x.agent === 'claude').map((x) => x.uid), [w.uid], 'one session');
    assert.equal((await transcriptOf(h.far, w.uid))!.split('\n').filter((l) => l.includes('Got: count the walruses')).length, 1, 'one answer');
  };
  return { ...h, h, w, job, runs, there, online, yes, tries, once, asks };
}

test('a prompt that waits for you on another machine is asked for again by the next try, never doubled', { timeout: 120_000 }, async () => {
  const b = await bed();
  try {
    await b.tries(2);
    await sleep(1500);
    await b.yes();
    await b.once();
  } finally {
    await b.h.close();
  }
});

test('a session that takes its prompt and answers while its machine is away has done the job', { timeout: 150_000 }, async () => {
  const b = await bed();
  try {
    b.wire.cut();
    await b.online(false);
    await b.yes();
    await until(async () => (await transcriptOf(b.far, b.w.uid))?.includes('Got: count the walruses'), 20_000, 'answered there');
    await b.tries(2);
    b.wire.mend();
    await b.online(true);
    await b.once();
  } finally {
    await b.h.close();
  }
});

test('a session ended there while its machine was away is started again for its prompt; a job edited meanwhile takes the old prompt back', { timeout: 180_000 }, async () => {
  const b = await bed();
  try {
    b.wire.cut();
    await b.online(false);
    assert.equal((await http(b.far, 'POST', `/api/sessions/${b.w.uid}/terminate`, { body: {} })).status, 200);
    await b.tries(2);
    b.wire.mend();
    await b.online(true);
    assert.equal((await b.asks()).uid, b.w.uid, 'that very session');
    assert.equal((await http(b.hub, 'PATCH', `/api/jobs/${b.job.id}`, { body: { action: { ...b.job.action, prompt: 'count the seals' } } })).status, 200);
    await until(async () => (await b.there()).filter((x) => x.agent === 'claude').length === 2, (TRY + 20) * 1000, 'a new one, for the new words');
    await until(async () => (await b.there()).find((x) => x.uid === b.w.uid)?.queued === 0, 15_000, 'the old prompt is out of its queue');
    assert.deepEqual((await b.there()).filter((x) => x.agent === 'claude' && x.uid !== b.w.uid).map((x) => x.queued), [1]);
  } finally {
    await b.h.close();
  }
});
