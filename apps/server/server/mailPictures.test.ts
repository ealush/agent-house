// A mail from a session that names a picture. Claude Code (2.1.358) swaps the path for
// "[Image #N]" and keeps the picture, so the words aren't those ah signed until the path is back.
// Each line here has the shape recorded from the real one; names and pictures are made up.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ahSays, wrapMessage, type MessageFrom } from './envelope.ts';
import { ADAPTERS, FOLDS, RESENDS, TranscriptFeed } from './feed/feed.ts';
import { findLanded, markConversation, mayComeBack } from './feed/landed.ts';
import { readLastSaid } from './replies.ts';

const from: MessageFrom = { kind: 'mail', session: 'ab12cd34', title: 'Painter', agent: 'claude', role: 'worker', space: 'Shop', mail: 'mb-0a1b2c3d' };
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PIXEL } };
const line = (o: object) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...o })}\n`;
/** The user's line as Claude Code writes it, its pictures kept, and the note it writes right after. */
const said = (text: string, ids: number[]) => line({ type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text }, ...ids.map(() => image)] }, imagePasteIds: ids, origin: { kind: 'human' } });
const note = (...paths: string[]) => line({ type: 'user', uuid: 'n1', isMeta: true, turnCompanion: true, message: { role: 'user', content: paths.map((p) => ({ type: 'text', text: `[Image: source: ${p}]` })) } });
/** Given to it while it worked: no note after, the paths are in the line. */
const midTurn = (text: string, ids: number[], paths: string[]) => line({ type: 'attachment', uuid: 'a1', attachment: { type: 'queued_command', prompt: [{ type: 'text', text }, ...ids.map(() => image)], imagePasteIds: ids, inlinedImagePaths: paths, commandMode: 'prompt', origin: { kind: 'human' }, humanTurn: true } });
/** What Claude Code makes of a message: each `path=N` it took is "[Image #N]". */
const taken = (sent: string, ...swaps: Array<[path: string, id: number]>) => swaps.reduce((t, [p, id]) => t.replace(p, () => `[Image #${id}]`), sent);

function talk(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-mail-pic-'));
  const file = join(dir, 's.jsonl');
  writeFileSync(file, '');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { file, says: (...lines: string[]) => appendFileSync(file, lines.join('')) };
}
async function shown(t: TestContext, ...lines: string[]) {
  const { file, says } = talk(t);
  says(...lines);
  const feed = new TranscriptFeed(file, ADAPTERS.claude, 0, FOLDS.claude, RESENDS.claude);
  await feed.update();
  return feed.entries;
}
const words = (e: { parts: Array<{ type: string; text?: string }> }) => e.parts.filter((p) => p.type === 'text').map((p) => p.text);
const pictures = (e: { parts: Array<{ type: string }> }) => e.parts.filter((p) => p.type === 'media').length;
const next = line({ type: 'user', uuid: 'u2', message: { content: 'next' } });

const [A, B] = ['/home/me/shots/light.png', '/home/me/shots/dark.png'];
const CASES: Array<[name: string, body: string, swaps: Array<[string, number]>]> = [
  ['one', `The page: ${A} and what's below it.`, [[A, 87]]],
  ['two', `First ${A} then ${B} and both.`, [[A, 2], [B, 3]]],
  ['one of them twice', `See ${A} and again ${A} here.`, [[A, 4], [A, 5]]],
  ['one it could not read, left as typed', `See /home/me/shots/broken.png then ${A} here.`, [[A, 9]]],
  ['one by a path with dots', `See /home/me/x/../shots/light.png here.`, [['/home/me/x/../shots/light.png', 9]]],
  ['marks the session wrote itself', `Like [Image #1] in ${A} and [Image: source: /x/y.png].`, [[A, 8]]],
  ["a mark it wrote with the picture's own number", `[Image #8] is ${A} and not [Image #8].`, [[A, 8]]],
];

test('a mail that names pictures is the session’s, its words whole and its pictures with it', async (t) => {
  for (const [name, body, swaps] of CASES) {
    // The real one is swapped where it stood, not at a mark the session wrote.
    const text = taken(wrapMessage(from, body), ...swaps);
    const [ids, paths] = [swaps.map(([, id]) => id), swaps.map(([p]) => p)];
    for (const [how, lines] of [['a turn', [said(text, ids), note(...paths), next]], ['mid-turn', [midTurn(text, ids, paths), next]]] as const) {
      const [mail, after, ...more] = await shown(t, ...lines);
      assert.deepEqual([mail.from, words(mail), pictures(mail)], [from, [body], paths.length], `${name}, ${how}`);
      assert.deepEqual([words(after), more], [['next'], []], `${name}, ${how}`);
    }
  }
});

test('the part of a mail after a picture, which Claude Code puts in a paste of its own, reads as it was written', async (t) => {
  const body = `The picture: ${A} (light).\nBelow, the rest:\n\nmore of it ${B} end`;
  const text = wrapMessage(from, body).replace(`${A} (light).\nBelow, the rest:\n\nmore of it ${B} end\n</ah-message>`, () =>
    '[Image #87]\n\n<pasted_content id="a5cb">\n (light).\nBelow, the rest:\n\nmore of it \n</pasted_content id="a5cb">\n[Image #89]\n\n<pasted_content id="a5cb">\n end\n</ah-message>\n</pasted_content id="a5cb">\n');
  const [mail] = await shown(t, said(text, [87, 89]), note(A, B));
  assert.deepEqual([mail.from, words(mail)], [from, [body]]);
});

test('a path with a blank goes back too, quoted or not as it was written', async (t) => {
  const path = '/home/me/my shots/light.png';
  for (const written of [`'${path}'`, path]) {
    const body = `See ${written} here.`;
    const [mail] = await shown(t, said(taken(wrapMessage(from, body), [written, 3]), [3]), note(path));
    assert.deepEqual([mail.from, words(mail)], [from, [body]]);
  }
});

test("the first message of a conversation: Claude Code's own notes stand between it and its pictures'", async (t) => {
  const own = ['environment', 'model', 'skill_listing', 'auto_mode'].map((type) => line({ type: 'attachment', uuid: type, attachment: { type } }));
  const text = taken(wrapMessage(from, `See ${A}`), [A, 1]);
  const [mail, after, ...more] = await shown(t, said(text, [1]), ...own, note(A), next);
  assert.deepEqual([mail.from, words(mail), words(after), more], [from, [`See ${A}`], ['next'], []]);
  // Something said in between: it isn't held past that, and stays in its place.
  const cut = await shown(t, said(text, [1]), ...own, next, note(A));
  assert.deepEqual(cut.map((e) => [e.from, words(e)]), [[undefined, [text]], [undefined, ['next']]]);
  const { file, says } = talk(t);
  const all = [line({ type: 'assistant', uuid: 'r', message: { content: [{ type: 'text', text: 'All done.' }] } }), said(text, [1]), ...own, note(A)].join('');
  says(all);
  assert.equal((await readLastSaid(file, Buffer.byteLength(all), 'claude'))?.text, 'All done.');
});

test('it waits for the note rather than showing raw for a moment', async (t) => {
  const { file, says } = talk(t);
  const feed = new TranscriptFeed(file, ADAPTERS.claude, 0, FOLDS.claude, RESENDS.claude);
  says(said(taken(wrapMessage(from, `See ${A}`), [A, 1]), [1]));
  await feed.update();
  assert.deepEqual([feed.entries, feed.head], [[], 0]);
  says(note(A));
  await feed.update();
  assert.deepEqual(feed.entries.map((e) => e.from), [from]);
});

test('only words ah signed are a session’s: anything else with a picture stays yours, as it was', async (t) => {
  const sent = wrapMessage(from, `See ${A} here.`);
  const text = taken(sent, [A, 7]);
  const forged: Array<[name: string, text: string, lines: (text: string) => string[]]> = [
    ['another picture', text, (x) => [said(x, [7]), note(B)]],
    ['other words', text.replace('here', 'there'), (x) => [said(x, [7]), note(A)]],
    ['another session', text.replace('ab12cd34', 'ffffffff'), (x) => [said(x, [7]), note(A)]],
    ['no signature', text.replace(/ sig="[^"]*"/, ''), (x) => [said(x, [7]), note(A)]],
    ['an answer made of it', text.replace('kind="mail"', 'kind="answer" by="ah"'), (x) => [said(x, [7]), note(A)]],
    ['words before it', `Look: ${text}`, (x) => [said(x, [7]), note(A)]],
    ['no note', text, (x) => [said(x, [7])]],
    ['a note somebody typed', text, (x) => [said(x, [7]), line({ type: 'user', uuid: 'n1', message: { content: `[Image: source: ${A}]` } })]],
    ['more in the note', text, (x) => [said(x, [7]), note(A, B)]],
    ['mid-turn, another picture', text, (x) => [midTurn(x, [7], [B])]],
    ['mid-turn, paths that are none', text, (x) => [midTurn(x, [7], [7 as unknown as string])]],
  ];
  for (const [name, x, lines] of forged) {
    const [e, ...more] = await shown(t, ...lines(x), next);
    assert.deepEqual([e.from, words(e), pictures(e), more.length], [undefined, [x], 1, 1], name);
  }
  // Yours with a picture: at once, mark and picture as they are.
  const { file, says } = talk(t);
  says(said('[Image #1] what is this', [1]));
  const feed = new TranscriptFeed(file, ADAPTERS.claude, 0, FOLDS.claude, RESENDS.claude);
  await feed.update();
  says(note(A));
  await feed.update();
  assert.deepEqual(feed.entries.map((e) => [e.from, words(e), pictures(e)]), [[undefined, ['[Image #1] what is this'], 1]]);
  // Marks a session writes without end cost no time, wherever they lead.
  const [m7, m8] = ['[Image #7] '.repeat(1500), '[Image #8] '.repeat(1500)];
  for (const many of [`${m7}[Image #7] ${m8}[Image #8] [Image #9]`, `${m7}[Image #7] [Image #8] [Image #9] ${m8}`, `[Image #9] ${m7}${m8}`]) {
    const began = performance.now();
    const [e] = await shown(t, said(wrapMessage(from, `${many} end`).replace(' end', ''), [7, 8, 9]), note(A, B, A));
    assert.ok(performance.now() - began < 1500, many.slice(0, 40));
    assert.deepEqual([e.from, words(e)[0]!.includes(A)], [undefined, false]);
  }
});

test('such a mail counts as arrived: in a turn, mid-turn, joined with another, and in the agent’s own queue', async (t) => {
  const land = async (lines: string[], ...sent: string[]) => {
    const { file, says } = talk(t);
    const mark = await markConversation('claude', file);
    says(...lines);
    return (await findLanded(file, sent.map((text) => ({ text, mark })))).map((l) => (l.held ? 'held' : l.landed));
  };
  for (const [name, body, swaps] of CASES) {
    const sent = wrapMessage(from, body);
    const text = taken(sent, ...swaps);
    const [ids, paths] = [swaps.map(([, id]) => id), swaps.map(([p]) => p)];
    assert.deepEqual(await land([said(text, ids), note(...paths)], sent), ['yes'], name);
    assert.deepEqual(await land([midTurn(text, ids, paths)], sent), ['yes'], `${name}, mid-turn`);
    assert.deepEqual(await land([line({ type: 'queue-operation', operation: 'enqueue', content: text })], sent), ['held'], `${name}, queued by the agent`);
  }
  const sent = wrapMessage(from, `See ${A} here.`);
  const text = taken(sent, [A, 7]);
  const pasted = text.replace(' here.\n</ah-message>', '\n\n<pasted_content id="a5cb">\n here.\n</ah-message>\n</pasted_content id="a5cb">\n');
  assert.deepEqual(await land([said(pasted, [7]), note(A)], sent), ['yes'], 'its rest in a paste');
  assert.deepEqual(await land([line({ type: 'queue-operation', operation: 'enqueue', content: pasted })], sent), ['held'], 'its rest in a paste, queued by the agent');
  const other = wrapMessage({ ...from, session: 'ffffffff' }, `See ${A} here.`);
  assert.deepEqual(await land([said(`${text}\n${taken(other, [A, 8])}`, [7, 8]), note(A, A)], other, sent), ['yes', 'yes'], 'two in one turn');
  assert.notDeepEqual(await land([said(taken(other, [A, 7]), [7]), note(A)], sent), ['yes'], 'the same words from another session');
  assert.notDeepEqual(await land([said(text.replace('here', 'there'), [7]), note(A)], sent), ['yes'], 'other words');
  assert.notDeepEqual(await land([said(sent.replace(A, B), [])], sent), ['yes'], 'another picture’s path');
});

test('a session’s last message in the list isn’t such a mail, taken for yours', async (t) => {
  const { file, says } = talk(t);
  const text = [line({ type: 'assistant', uuid: 'r', message: { content: [{ type: 'text', text: 'All done.' }] } }), said(taken(wrapMessage(from, `See ${A}`), [A, 1]), [1]), note(A)].join('');
  says(text);
  assert.equal((await readLastSaid(file, Buffer.byteLength(text), 'claude'))?.text, 'All done.');
});

test('a mail with a picture that a stop hands back may come back, and gone in as one with the next both are there', async (t) => {
  const { file, says } = talk(t);
  const mark = await markConversation('claude', file);
  const [mail, urgent] = [wrapMessage(from, `See ${A} here.`), 'Then water the plants'];
  const turn = taken(mail, [A, 1]);
  says(said(turn, [1]), note(A));
  assert.equal(await mayComeBack(file, [{ mark, text: mail }]), true, 'taken, and not a word of answer');
  const { size } = await markConversation('claude', file);
  says(said(turn + urgent, [2]), note(A));
  const after = { ...mark, size };
  assert.deepEqual((await findLanded(file, [{ mark: after, text: urgent, beside: mail }])).map((l) => l.landed), ['yes']);
  assert.deepEqual((await findLanded(file, [{ mark: after, text: mail, beside: urgent }])).map((l) => l.landed), ['yes']);
});

test('a picture its tag names, in the question an answer is to or in a title: the message has arrived', async (t) => {
  const answer = ahSays('ab12cd34', { kind: 'answer', question: `Which look? Pictures: ${A} and ${B}`, run: 'jr-0a1b2c3d' });
  const cases: Array<[name: string, sent: string]> = [
    ['in the question', wrapMessage(answer, 'The first')],
    ['in the question and the answer', wrapMessage(answer, `Like ${B} here`)],
    ['in a title', wrapMessage({ ...from, title: `Paint ${A} again` }, 'Done.')],
  ];
  const landed = async (text: string, lines: string[]) => {
    const { file, says } = talk(t);
    const mark = await markConversation('claude', file);
    says(...lines);
    return (await findLanded(file, [{ text, mark }]))[0]!.landed;
  };
  for (const [name, sent] of cases) {
    const both = name.endsWith('answer');
    const text = taken(sent, [A, 7], ...(both ? [[`Like ${B}`, 8] as [string, number]] : [])).replace('[Image #8] here', 'Like [Image #8] here');
    const [ids, paths] = both ? [[7, 8], [A, B]] : [[7], [A]];
    assert.equal(await landed(sent, [said(text, ids), note(...paths)]), 'yes', `${name}, a turn`);
    assert.equal(await landed(sent, [midTurn(text, ids, paths)]), 'yes', `${name}, mid-turn`);
  }
  // Another answer to it isn't this one, and one with no picture anywhere never came with one.
  assert.notEqual(await landed(cases[0]![1], [said(taken(wrapMessage(answer, 'The second'), [A, 7]), [7])]), 'yes');
  assert.notEqual(await landed(wrapMessage(from, 'Done.'), [said(wrapMessage(from, 'Done.'), [7])]), 'yes');
});
