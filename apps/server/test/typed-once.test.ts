// A message goes into its agent once, whatever tmux's answer to a step of it is: done and the answer lost
// (a machine so loaded that it came too late), or not done at all. A stand-in tmux in front of the real one
// loses or refuses one named step, for one window.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, http, until } from './helpers.ts';
import { launch, say, startBed, transcriptFile, transcriptOf, windows } from './fake-agents.ts';

const REAL = execFileSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim();
const dir = mkdtempSync(join(tmpdir(), 'ah-tmux-'));
const faults = join(dir, 'faults');
mkdirSync(faults);
// A fault: the words the call has, on its command line or in the file it reads its command from, one a line, then what happens to it. Taken by the first call that has them all.
writeFileSync(join(dir, 'tmux'), `#!/bin/bash
said="$*"
[[ "$said" == *source-file* ]] && said+=" $(cat "\${!#}")"
for f in ${faults}/*.on; do
  [ -f "$f" ] || continue
  l=() # line by line: a Mac's own bash is 3.2, without mapfile
  while IFS= read -r line; do l+=("$line"); done < "$f"
  hit=1
  for w in "\${l[@]:1}"; do [[ "$said" == *"$w"* ]] || hit=; done
  [ -n "$hit" ] && mv "$f" "$f.done" 2>/dev/null || continue
  [ "\${l[0]}" = lost ] && '${REAL}' "$@" >/dev/null 2>&1
  echo "the answer was lost" >&2
  exit 1
done
exec '${REAL}' "$@"
`, { mode: 0o755 });
let n = 0;
/** The next call with all of \`words\` in it fails: \`lost\`, after it was done; \`refused\`, not done. */
function fault(how: 'lost' | 'refused', ...words: string[]): void {
  const file = join(faults, `${++n}`);
  writeFileSync(file, [how, ...words].join('\n') + '\n');
  renameSync(file, `${file}.on`);
}

let ah: Awaited<ReturnType<typeof startBed>>;
before(async () => void (ah = await startBed({}, { PATH: `${dir}:${process.env.PATH}` })));
after(() => cleanup(ah));
// A fault no call met would prove nothing.
afterEach(() => assert.deepEqual(readdirSync(faults).filter((f) => f.endsWith('.on')), []));

const STEPS: Record<string, string[]> = {
  'the paste': ['if-shell', 'paste-buffer'],
  'whether the paste was refused': ['display-message', '@ah-refused'],
  'the Enter': ['if-shell', 'Enter'],
};
const window = async (uid: string) => (await windows(ah)).find((w) => w.uid === uid);
/** What its conversation has of you, turn by turn, with these words in it. */
const turns = async (uid: string, words: string): Promise<string[]> =>
  ((await transcriptOf(ah, uid)) ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.type === 'user')
    .map((l) => (typeof l.message.content === 'string' ? l.message.content : l.message.content.map((p: any) => p.text ?? '').join(''))).filter((t) => t.includes(words));
/** Until ah is done with it: in the conversation, or said not to be. */
const settled = (uid: string, words: string) => until(async () => {
  const w = await window(uid);
  return !w.queued && !w.delivering && ['idle', 'attention'].includes(w.status) && ((await turns(uid, words)).length || w.unsent) && w;
}, 60_000, `${words}: settled`);

const settledIdle = (uid: string) => until(async () => ['idle', 'attention'].includes((await window(uid))?.status), 15_000, 'idle');

for (const how of ['lost', 'refused'] as const) {
  test(`queued, ${how === 'lost' ? 'each step done and its answer lost' : 'each step refused'}: it goes in once`, { timeout: 120_000 }, async () => {
    const got = await Promise.all(Object.entries(STEPS).map(async ([step, words]) => {
      const { uid, id } = await launch(ah, 'claude', ah.project);
      await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 3000' } });
      await until(async () => (await window(uid))?.status === 'busy', 15_000, 'working');
      const text = `Half a thought ${how} at ${step}`;
      assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json().outcome, 'queued');
      fault(how, `${id}`, ...words);
      const w = await settled(uid, text);
      return [step, (await turns(uid, text)).map((t) => (t === text ? 'whole' : t)), w.unsent];
    }));
    for (const [step, said, unsent] of got) assert.ok((said as string[]).every((t) => t === 'whole') && (said as string[]).length + (unsent as number) === 1, `${step}: ${JSON.stringify(said)}, ${unsent} shown as not sent`);
  });
}

test('sent straight in, and asked again under its id when its answer is lost: it goes in once', { timeout: 120_000 }, async () => {
  const got = await Promise.all((['lost', 'refused'] as const).map(async (how) => {
    const { uid, id } = await launch(ah, 'claude', ah.project);
    await settledIdle(uid);
    const text = `Straight in, ${how}`;
    const send = async () => (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text, id: `out-${how}` } })).status;
    fault(how, id, 'if-shell', 'paste-buffer');
    const first = await send();
    const second = first === 200 ? 200 : await send();
    await settled(uid, text);
    return [how, first === 200, second, await turns(uid, text)];
  }));
  // Done is done, whatever became of the answer; refused is said to be, and goes in when asked again.
  assert.deepEqual(got, [['lost', true, 200, ['Straight in, lost']], ['refused', false, 200, ['Straight in, refused']]]);
});

test('when tmux can’t say whether it went in, it isn’t typed again', { timeout: 120_000 }, async () => {
  const got = await Promise.all((['lost', 'refused'] as const).map(async (how) => {
    const { uid, id } = await launch(ah, 'claude', ah.project);
    await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 5000' } });
    await until(async () => (await window(uid))?.status === 'busy', 15_000, 'working');
    return { how, uid, id, text: `Can’t be told, ${how}` };
  }));
  for (const { how, uid, id, text } of got) {
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json().outcome, 'queued');
    fault(how, id, 'if-shell', 'paste-buffer');
    fault('refused', 'delete-buffer');
  }
  // In once, or shown as not confirmed: never twice, never gone without a word.
  const end = await Promise.all(got.map(async ({ uid, text }) => [(await settled(uid, text)).unsent, await turns(uid, text)]));
  assert.deepEqual(end, [[0, ['Can’t be told, lost']], [1, []]]);
});

/** A message shown as not confirmed whose words still stand in the agent's box: its Enter was lost, and another turn says them with more around. */
async function leftInBox(text: string, first?: string) {
  const { uid, id, harnessId } = await launch(ah, 'claude', ah.project);
  if (first) await say(ah, uid, first);
  await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'SLOW 3000' } });
  await until(async () => (await window(uid))?.status === 'busy', 15_000, 'working');
  const { queueId } = (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json();
  fault('refused', id, 'if-shell', 'Enter');
  await until(async () => (await window(uid))?.queued === 0, 20_000, 'typed');
  const file = transcriptFile(ah, harnessId)!;
  appendFileSync(file, JSON.stringify({ type: 'user', uuid: 'beside', sessionId: harnessId, timestamp: new Date().toISOString(), message: { role: 'user', content: `Said elsewhere: do not ${text}, please` } }) + '\n');
  await until(async () => (await window(uid))?.unsent === 1, 40_000, 'shown as not confirmed');
  return { uid, id, queueId };
}
/** Each turn of yours since then, whole, once there are as many as there should be and it's quiet; or what there is after a while. */
async function since(uid: string, count: number): Promise<string[]> {
  const said = async () => (await turns(uid, '')).slice((await turns(uid, '')).findIndex((t) => t.startsWith('Said elsewhere')) + 1);
  await until(async () => { const w = await window(uid); return (await said()).length >= count && !w.queued && w.status !== 'busy'; }, 25_000, 'all in').catch(() => {});
  return said();
}

test('one not confirmed, its words still in the box: what is sent next goes in on its own', { timeout: 150_000 }, async () => {
  const send = (uid: string, text: string) => http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } });
  const again = (uid: string, id: string) => http(ah, 'POST', `/api/sessions/${uid}/queue/${id}/send-now`, {});
  const got = await Promise.all(Object.entries({
    'Send again': async (uid: string, id: string) => void (await again(uid, id)),
    'Send again, while it works': async (uid: string, id: string) => {
      await send(uid, 'SLOW 3000');
      await until(async () => (await window(uid))?.status === 'busy', 15_000, 'working');
      await again(uid, id);
    },
    'the same words, sent anew': async (uid: string) => void (await send(uid, 'merge the notes')),
    'other words': async (uid: string) => void (await send(uid, 'and now the tests')),
    'other words, while it works': async (uid: string) => {
      await send(uid, 'SLOW 3000');
      await send(uid, 'and now the tests');
    },
  }).map(async ([what, then]) => {
    const { uid, queueId } = await leftInBox('merge the notes', 'FRAMED');
    await then(uid, queueId);
    return [what, await since(uid, what.endsWith('works') ? 2 : 1)];
  }));
  assert.deepEqual(Object.fromEntries(got), {
    'Send again': ['merge the notes'],
    'Send again, while it works': ['SLOW 3000', 'merge the notes'],
    'the same words, sent anew': ['merge the notes'],
    'other words': ['and now the tests'],
    'other words, while it works': ['SLOW 3000', 'and now the tests'],
  });
});

test('your own words in the terminal beside it: nothing is typed over them, and ah says why', { timeout: 120_000 }, async () => {
  const { uid, id } = await leftInBox('merge the notes', 'BOXED');
  ah.tmux('send-keys', '-t', id, '-l', ' but wait');
  const box = () => ah.tmux('capture-pane', '-p', '-t', id).match(/^❯ ?(.*)$/m)?.[1].trim();
  await until(() => box() === 'merge the notes but wait', 5000, 'both in the box');
  const r = await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'and now the tests' } });
  assert.equal(r.status, 409, r.body);
  assert.match(r.json().error, /still in the terminal's box/);
  assert.equal(box(), 'merge the notes but wait');
  // Cleared there, it goes in as ever.
  ah.tmux('send-keys', '-t', id, 'C-u');
  await until(() => box() === '', 5000, 'cleared');
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'and now the tests' } })).status, 200);
  assert.deepEqual(await since(uid, 1), ['and now the tests']);
});

test('one that waits in the queue behind it says so, and goes in by itself once the box is cleared', { timeout: 120_000 }, async () => {
  const { uid, id } = await leftInBox('merge the notes', 'BOXED');
  const box = () => ah.tmux('capture-pane', '-p', '-t', id).match(/^❯ ?(.*)$/m)?.[1].trim();
  // A turn begun in the terminal, and the leftover with your own words behind it in the box meanwhile.
  ah.tmux('send-keys', '-t', id, 'C-u');
  ah.tmux('send-keys', '-t', id, '-l', 'SLOW 5000');
  ah.tmux('send-keys', '-t', id, 'Enter');
  await until(async () => (await window(uid))?.status === 'busy', 15_000, 'working');
  ah.tmux('send-keys', '-t', id, '-l', 'merge the notes but wait');
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'and now the tests' } })).json().outcome, 'queued');
  await until(async () => (await window(uid))?.queueHeld?.reason === 'box', 20_000, 'says what it waits for');
  assert.equal(box(), 'merge the notes but wait');
  assert.equal((await window(uid)).queued, 1);
  ah.tmux('send-keys', '-t', id, 'C-u');
  assert.deepEqual(await since(uid, 2), ['SLOW 5000', 'and now the tests']);
});

test('alone in a box ah can read, it’s taken out first', { timeout: 120_000 }, async () => {
  const { uid } = await leftInBox('merge the notes', 'BOXED');
  await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'and now the tests' } });
  assert.deepEqual(await since(uid, 1), ['and now the tests']);
});

test('sent straight in and its Enter failed: said to have, and what is sent next goes in on its own', { timeout: 60_000 }, async () => {
  const { uid, id } = await launch(ah, 'claude', ah.project);
  await say(ah, uid, 'FRAMED');
  fault('refused', id, 'if-shell', 'Enter');
  assert.notEqual((await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'merge the notes' } })).status, 200);
  await until(async () => (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'and now the tests' } })).status === 200, 10_000, 'sent');
  await until(async () => (await turns(uid, 'the tests')).length, 20_000, 'in');
  assert.deepEqual((await turns(uid, '')).filter((t) => /notes|tests/.test(t)), ['and now the tests']);
});

test('in a box ah can’t read, only what shows there is taken out: your own words stay', { timeout: 150_000 }, async () => {
  const long = Array.from({ length: 90 }, (_, i) => `row ${i} of the notes to merge`).join('\n');
  const got = await Promise.all(([['gone, yours there', 'merge the notes'], ['longer than the screen', long]] as const).map(async ([what, text]) => {
    const { uid, id } = await leftInBox(text, 'FRAMED');
    if (what === 'gone, yours there') {
      // Taken out by hand meanwhile, and something else begun.
      ah.tmux('send-keys', '-t', id, 'C-u');
      ah.tmux('send-keys', '-t', id, '-l', 'half a thought of mine ');
      await until(() => /half a thought of mine/.test(ah.tmux('capture-pane', '-p', '-t', id)), 5000, 'yours');
    }
    await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text: 'and now the tests' } });
    return [what, await since(uid, 1)];
  }));
  // Yours go along, as with any message sent while they stand there; they're never thrown away.
  assert.deepEqual(got, [['gone, yours there', ['half a thought of mine and now the tests']], ['longer than the screen', ['and now the tests']]]);
});
