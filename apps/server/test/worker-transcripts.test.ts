// A worker's conversation opens with its Chief's message, typed in ah's tag (server/envelope.ts).
// Discovery took a first prompt opening with a tag for one the harness injected, and left the
// conversation out: the worker's chat view, search and usage never saw it, and a message to it
// was "delivered" on no evidence. It's found now, and what's typed into it is confirmed from it:
// each message once, never typed again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, http, until } from './helpers.ts';
import { launch, startBed, transcriptOf, windows } from './fake-agents.ts';

type Entry = { role: string; parts: Array<{ type: string; text?: string }>; from?: Record<string, string> };

test("a worker's conversation, opened by its Chief's message, is found; what's queued for it goes in once", { skip: process.platform !== 'linux' && 'reads /proc', timeout: 120_000 }, async () => {
  const log = join(process.env.TMPDIR ?? '/tmp', `ah-worker-log-${process.pid}-${Date.now()}`);
  const ah = await startBed({}, { FAKE_HARNESS_LOG: log });
  try {
    const chief = await launch(ah, 'claude', ah.project, 'Chief');
    const worker = await launch(ah, 'claude', ah.project, 'Lamp worker');
    const pid = ah.tmux('display-message', '-p', '-t', chief.id, '#{pane_pid}').trim();
    const env = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter((e) => e.includes('=')).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
    const asChief = { 'x-ah-session': chief.uid, 'x-ah-session-token': env.AH_SESSION_TOKEN };
    const status = async () => (await windows(ah)).find((w) => w.uid === worker.uid);
    const prompts = () => readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith(`claude ${worker.harnessId} `));

    // Its first prompt: the Chief's, in its tag.
    assert.equal((await http(ah, 'POST', `/api/sessions/${worker.uid}/send`, { headers: asChief, body: { text: 'Fix the flickering lamp in the hallway.' } })).status, 200);
    await until(async () => (await transcriptOf(ah, worker.uid))?.includes('Got: Fix the flickering lamp'), 15000, 'the worker answers');
    assert.match((await transcriptOf(ah, worker.uid))!.split('\n')[0], /<ah-message kind=\\"message\\"/, 'its conversation opens with the tag');

    // Found: its chat view reads it, the Chief's message drawn as the Chief's.
    const feed = await until(async () => {
      const entries = (await http(ah, 'GET', `/api/sessions/${worker.uid}/feed?limit=50`)).json().entries as Entry[] | undefined;
      return entries?.some((e) => e.role === 'assistant') ? entries : null;
    }, 25000, 'its chat view has the conversation');
    const first = feed.find((e) => e.role === 'user')!;
    assert.equal(first.from?.session, chief.uid);
    // And search finds it, by what was said in it.
    const hit = await until(async () => {
      const r = (await http(ah, 'GET', '/api/search?q=flickering%20lamp')).json();
      return r.results?.length ? r.results : null;
    }, 30000, 'search has it');
    assert.equal(hit[0].kind, 'transcript');

    // Messages for it while it works wait their turn: one from its Chief, one of yours.
    await until(async () => ['idle', 'attention'].includes((await status())?.status), 15000, 'idle');
    await new Promise((r) => setTimeout(r, 5500));
    assert.equal((await http(ah, 'POST', `/api/sessions/${worker.uid}/send`, { body: { text: 'SLOW 4000 check the switch first' } })).status, 200);
    await until(async () => (await status())?.status === 'busy', 10000, 'working');
    assert.equal((await http(ah, 'POST', `/api/sessions/${worker.uid}/send`, { headers: asChief, body: { text: 'Then the bulb.' } })).status, 200);
    assert.equal((await http(ah, 'POST', `/api/sessions/${worker.uid}/send`, { body: { text: 'and the dimmer' } })).status, 200);
    await until(async () => {
      const t = (await transcriptOf(ah, worker.uid)) ?? '';
      return t.includes('Got: Then the bulb.') && t.includes('Got: and the dimmer');
    }, 30000, 'both went in');
    // Past the time a delivery its conversation doesn't show is typed again: each went in once.
    await new Promise((r) => setTimeout(r, 16000));
    await until(async () => ['idle', 'attention'].includes((await status())?.status), 15000, 'settled');
    const w = await status();
    assert.equal(w.queued, 0, 'nothing waiting');
    assert.equal(w.unsent, 0, 'nothing shown as not sent');
    const said = prompts();
    assert.equal(said.length, 4, `four prompts, each once:\n${said.join('\n')}`);
    const transcript = (await transcriptOf(ah, worker.uid))!;
    for (const reply of ['Got: Then the bulb.', 'Got: and the dimmer', 'Got: SLOW 4000 check the switch first']) assert.equal(transcript.split(reply).length - 1, 1, `${reply} once`);
  } finally {
    await cleanup(ah);
  }
});
