// Words on this device until the host has them (web/words.ts, web/useDraftSync.ts, web/outbox.ts), without a
// browser: what's written, who takes over a closed window's words, and what happens where both sides have some.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

const cells = new Map<string, string>();
let full = false;
/** After every change to the device's records: what a crash there would leave. */
let step = () => {};
const storage = {
  get length() { return cells.size; },
  key: (i: number) => [...cells.keys()][i] ?? null,
  getItem: (k: string) => cells.get(k) ?? null,
  setItem: (k: string, v: string) => { if (full) throw new Error('QuotaExceededError'); cells.set(k, v); step(); },
  removeItem: (k: string) => { cells.delete(k); step(); },
  clear: () => cells.clear(),
};
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
/** The windows open now, by the lock each holds. */
let held: string[] = [];
Object.defineProperty(globalThis.navigator, 'locks', {
  configurable: true,
  value: {
    request: async (name: string, how: unknown, then?: () => unknown) => {
      if (name === 'ah-words') return (how as () => unknown)();
      if (!then) return undefined; // a window's own, for as long as it lives
      await new Promise<void>((go) => (held.includes(name) ? asked.push({ name, go }) : go()));
      return then();
    },
    query: async () => ({ held: held.map((name) => ({ name, mode: 'exclusive' })), pending: asked.map(({ name }) => ({ name, mode: 'shared' })) }),
  },
});
/** Who waits for a window to close. */
const asked: Array<{ name: string; go: () => void }> = [];
const close = (page: string) => {
  held = held.filter((name) => name !== `ah-page-${page}`);
  for (const a of asked.splice(0)) held.includes(a.name) ? asked.push(a) : a.go();
};
Object.defineProperty(globalThis, 'document', { configurable: true, value: { visibilityState: 'visible', addEventListener: () => {} } });
// The page's one connection listens for being awake again (web/live.ts); nothing here opens it.
Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: Object.assign(new EventTarget(), { setTimeout }) });
Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined });

const words = { ...(await import('../web/words.ts')), ...(await import('../web/wordsOut.ts')) };
const { bringBack, leaveDraft, meet, settleDrafts } = await import('../web/useDraftSync.ts');
const outbox = await import('../web/outbox.ts');
const { editQueued } = await import('../web/editQueued.ts');
const { api } = await import('../web/api.ts');
const page = (w: { kind?: string; uid?: string; id?: string; text: string; at?: number; page: string; over?: string; base?: string; on?: string }) =>
  cells.set(`ah.words.${Math.random()}`, JSON.stringify({ kind: 'draft', base: '', uid: 'u1', id: '', at: Date.now(), ...w }));
const stored = () => [...cells.values()].map((v) => JSON.parse(v) as { kind: string; uid: string; text: string; page: string });

beforeEach(() => {
  full = false;
  step = () => {};
  held = [];
  asked.length = 0;
  words.clearWords();
  cells.clear();
});

test('what is kept is on the device in the same step, and let go only when told', () => {
  words.keepWords({ kind: 'draft', base: '', uid: 'u1', text: 'fix the log' });
  words.keepWords({ kind: 'draft', base: '', uid: 'u1', text: 'fix the login' });
  assert.deepEqual(stored().map((w) => w.text), ['fix the login'], 'one record a box');
  words.keepWords({ kind: 'draft', base: '/h/studio', uid: 'u1', text: 'elsewhere' });
  assert.equal(stored().length, 2, 'a host has its own');
  words.dropWords('draft', '', 'u1');
  assert.deepEqual(stored().map((w) => w.text), ['elsewhere']);
});

for (const [closed, at] of [['older', -1000], ['newer', 1000]] as const)
  test(`taking a closed window's ${closed} words over, both are on the device after every step`, async () => {
    words.keepWords({ kind: 'draft', base: '', uid: 'u1', text: 'water the beds' });
    page({ text: 'mend the gate', page: 'gone', at: Date.now() + at });
    const seen: string[][] = [];
    step = () => void seen.push(stored().map((w) => w.text));
    await words.takeOver(() => true);
    assert.ok(seen.length, 'something was written');
    for (const texts of seen) for (const text of ['water the beds', 'mend the gate']) assert.ok(texts.includes(text), `"${text}" is missing in ${JSON.stringify(seen)}`);
    assert.equal(words.wordsOf('draft', '', 'u1')!.text, closed === 'newer' ? 'mend the gate' : 'water the beds');
    assert.deepEqual(words.othersOf('draft', '', 'u1').map((w) => w.text), [closed === 'newer' ? 'water the beds' : 'mend the gate']);
    assert.equal(stored().length, 2, 'one record each');
  });

test("a window takes a closed window's words, never an open one's, and only once", async () => {
  page({ text: 'closed', page: 'gone' });
  page({ uid: 'u2', text: 'still open', page: 'alive' });
  held = ['ah-page-alive'];
  assert.deepEqual((await words.takeOver()).map((w) => w.text), ['closed']);
  assert.deepEqual(await words.takeOver(), [], 'mine now');
  assert.equal(stored().find((w) => w.text === 'still open')!.page, 'alive');
  assert.equal(words.wordsOf('draft', '', 'u1')!.text, 'closed');
});

test('a window still counted as open when the next one starts: its words come as soon as it is gone', async () => {
  page({ text: 'typed as it crashed', page: 'dying' });
  held = ['ah-page-dying'];
  const told: number[] = [];
  const off = words.onClosed(() => void told.push(1));
  assert.deepEqual(await words.takeOver(), []);
  assert.deepEqual(await words.takeOver(), [], 'waiting for it is not it being open, nor asked twice');
  assert.equal(asked.filter((a) => a.name === 'ah-page-dying').length, 1);
  assert.equal(told.length, 0);
  close('dying');
  await new Promise((r) => setTimeout(r, 20));
  off();
  assert.equal(told.length, 1);
  assert.equal(words.wordsOf('draft', '', 'u1')!.text, 'typed as it crashed', 'and they are back by themselves');
});

test('two closed windows with words for one box: the newer is in it, the other is kept beside it', async () => {
  page({ text: 'the older words', at: Date.now() - 5000, page: 'a' });
  page({ text: 'the newer words', at: Date.now() - 1000, page: 'b' });
  await words.takeOver();
  assert.equal(words.wordsOf('draft', '', 'u1')!.text, 'the newer words');
  assert.deepEqual(words.othersOf('draft', '', 'u1').map((w) => w.text), ['the older words']);
});

test('the same where the newer is free only later, and New session hasn’t been opened yet', async () => {
  page({ kind: 'new', uid: '', text: 'the older words', at: Date.now() - 5000, page: 'a' });
  await words.takeOver();
  page({ kind: 'new', uid: '', text: 'the newer words', at: Date.now() - 1000, page: 'b' });
  await words.takeOver();
  assert.equal(words.wordsOf('new', '', '')!.text, 'the newer words');
  assert.deepEqual(words.othersOf('new', '', '').map((w) => w.text), ['the older words']);
});

test('what you’re writing here stays in its box, however new a closed window’s words are', async () => {
  words.keepWords({ kind: 'draft', base: '', uid: 'u1', text: 'being written here', at: Date.now() - 9000 });
  page({ text: 'newer, from a closed tab', page: 'a' });
  assert.deepEqual(await words.takeOver(), []);
  assert.equal(words.wordsOf('draft', '', 'u1')!.text, 'being written here');
  assert.deepEqual(words.othersOf('draft', '', 'u1').map((w) => w.text), ['newer, from a closed tab']);
  // An answer's box has no line for a second one: it waits where it is.
  words.keepWords({ kind: 'answer', base: '', uid: 'q1', text: 'mine' });
  page({ kind: 'answer', uid: 'q1', text: 'another', page: 'a' });
  assert.deepEqual(await words.takeOver(), []);
  assert.deepEqual(stored().filter((w) => w.kind === 'answer').map((w) => [w.text, w.page === words.WINDOW]), [['mine', true], ['another', false]]);
});

test('words that come after their box was drawn are not written over by its next key', async () => {
  page({ kind: 'answer', uid: 'q1', text: 'never shown', page: 'a' });
  page({ kind: 'new', uid: '', text: 'never shown either', page: 'a' });
  await words.takeOver();
  words.keepWords({ kind: 'answer', base: '', uid: 'q1', text: 'typed here' });
  words.keepWords({ kind: 'new', base: '', uid: '', text: 'typed here' });
  assert.deepEqual(stored().filter((w) => w.kind === 'answer').map((w) => [w.text, w.page === words.WINDOW]).sort(), [['never shown', false], ['typed here', true]]);
  assert.equal(words.wordsOf('new', '', '')!.text, 'typed here');
  assert.deepEqual(words.othersOf('new', '', '').map((w) => w.text), ['never shown either']);
  // Read by its box, they're its own: emptied, they go.
  words.clearWords();
  page({ kind: 'answer', uid: 'q1', text: 'shown', page: 'a' });
  await words.takeOver();
  assert.equal(words.wordsOf('answer', '', 'q1')!.text, 'shown');
  words.dropWords('answer', '', 'q1');
  assert.deepEqual(stored(), []);
});

const DAY = 86400_000;
/** The device's clock says it's `days` from now; each page that opens finds what the one before left. */
async function opened(days: number) {
  const now = Date.now;
  Date.now = () => now() + days * DAY;
  try {
    // A new page has nothing in memory.
    const left = [...cells];
    words.clearWords();
    for (const [k, v] of left) cells.set(k, JSON.stringify({ ...JSON.parse(v), page: `before ${days} ${Math.random()}` }));
    return (await words.takeOver()).map((w) => w.text);
  } finally {
    Date.now = now;
  }
}

test('one look at the clock erases nothing: written while it was years back, or found by a page while it is years ahead', async () => {
  page({ text: 'written on a flat battery', at: Date.now() - 730 * DAY, page: 'a' });
  page({ kind: 'send', uid: 'u2', id: 'out-1', text: 'never went', at: Date.now() - 40 * DAY, page: 'a' });
  assert.deepEqual((await opened(0)).sort(), ['never went', 'written on a flat battery'], 'both are back');
  assert.equal(cells.size, 2);
  assert.equal((await opened(3650)).length, 2, 'ten years ahead');
  assert.equal((await opened(0)).length, 2, 'and right again');
});

test('where the browser can\'t say which windows are open: a minute after their last key they come, written by a clock ahead at once', async () => {
  const locks = navigator.locks as unknown as { query: () => Promise<unknown> };
  const query = locks.query;
  locks.query = () => Promise.reject(new Error('no locks'));
  try {
    page({ text: 'just now', at: Date.now() - 5000, page: 'a' });
    page({ uid: 'u2', text: 'by a clock two years ahead', at: Date.now() + 730 * DAY, page: 'a' });
    assert.deepEqual((await words.takeOver()).map((w) => w.text), ['by a clock two years ahead']);
  } finally {
    locks.query = query;
  }
});

test('words found too old on 30 different days go; many pages on one day are one', async () => {
  page({ text: 'long ago', at: Date.now() - 31 * DAY, page: 'a' });
  for (let i = 0; i < 40; i++) assert.deepEqual(await opened(0), ['long ago'], `page ${i + 1} of one day`);
  for (let d = 1; d < 30; d++) assert.deepEqual(await opened(d), ['long ago'], `day ${d + 1}`);
  assert.deepEqual(await opened(30), []);
  assert.equal(cells.size, 0);
});

test('words touched again are new, and an open window is never too old', async () => {
  page({ text: 'long ago', at: Date.now() - 31 * DAY, page: 'a' });
  for (let d = 0; d < 29; d++) await opened(d);
  words.keepWords({ kind: 'draft', base: '', uid: 'u1', text: 'long ago, and today' });
  assert.deepEqual(await opened(29.5), ['long ago, and today']);
  assert.deepEqual(await opened(32), ['long ago, and today'], 'its days begin again');
  cells.clear();
  page({ text: 'in an open window', at: Date.now() - 400 * DAY, page: 'alive' });
  held = ['ah-page-alive'];
  await words.takeOver();
  assert.equal(cells.size, 1);
});

test('a machine removed takes the words of the sessions on it now, wherever they were when those were kept', () => {
  page({ uid: 'home', text: 'moved here since', on: 'studio', page: 'other' });
  page({ uid: 'there', text: 'moved there since', page: 'other' });
  page({ uid: 'unlisted', text: 'on studio', on: 'studio', page: 'other' });
  page({ base: '/peer/atlas', uid: 'there', text: 'a peer’s own', page: 'other' });
  words.clearWords(words.onMachine('studio', [{ uid: 'home' }, { uid: 'there', on: 'studio' }]));
  assert.deepEqual(stored().map((w) => w.text).sort(), ['a peer’s own', 'moved here since']);
  words.clearWords();
});

test('signing out clears every window’s words; removing a machine clears that machine’s', () => {
  words.keepWords({ kind: 'draft', base: '', uid: 'u1', text: 'mine' });
  page({ uid: 'u2', text: 'on studio', on: 'studio', page: 'other' });
  words.clearWords((w) => w.on === 'studio');
  assert.deepEqual(stored().map((w) => w.text), ['mine']);
  words.clearWords();
  assert.equal(cells.size, 0);
  assert.equal(words.wordsOf('draft', '', 'u1'), undefined);
});

test('a full or refused storage: the words are in memory, and it is said once', () => {
  const told: number[] = [];
  words.onFull(() => void told.push(1));
  words.keepWords({ kind: 'draft', base: '', uid: 'u1', text: 'room' });
  assert.equal(told.length, 0);
  words.dropWords('draft', '', 'u1');
  full = true;
  words.keepWords({ kind: 'draft', base: '', uid: 'u1', text: 'no' });
  words.keepWords({ kind: 'draft', base: '', uid: 'u1', text: 'no room' });
  assert.equal(told.length, 1);
  assert.equal(cells.size, 0);
  assert.equal(words.wordsOf('draft', '', 'u1')!.text, 'no room');
});

test('what signing out would delete is counted: every window’s, once each, and nothing where a box is empty', () => {
  words.keepWords({ kind: 'draft', base: '', uid: 'u1', text: 'mine' });
  words.keepWords({ kind: 'draft', base: '', uid: 'u2', text: '', over: 'emptied' });
  page({ uid: 'u3', text: 'another tab’s', page: 'other' });
  assert.equal(words.keptCount(), 2);
});

test('a lost answer is asked for again, but not once the session has asked something', async () => {
  let tried = 0;
  const client = { send: async () => { tried++; throw new TypeError('network'); } } as never;
  assert.equal(await outbox.sendAgain(client, 'u1', 'yes, all of it', 'out-1', 3, 1, () => tried < 1), null);
  assert.equal(tried, 1);
  assert.equal(await outbox.sendAgain(client, 'u1', 'yes, all of it', 'out-1', 3, 1), null);
  assert.equal(tried, 4);
});

test('both sides have words: who is in the box, and whether the other is kept beside it', () => {
  const at = 1_000_000;
  const host = (text: string, later = 1) => ({ text, at: at + later, device: 'iPhone', client: 'phone' });
  const on = (mine: string, d: ReturnType<typeof host> | null, o: { known?: string; typing?: boolean } = {}) => meet({ text: mine, at }, d, { known: o.known ?? '', typing: o.typing ?? false });
  assert.deepEqual(on('mine', null), { box: 'mine' }, 'the host has none');
  assert.deepEqual(on('mine', host('mine')), { box: 'same' });
  assert.deepEqual(on('mine, more', host('old'), { known: 'old' }), { box: 'mine' }, 'written over what the host has');
  assert.deepEqual(on('mine', host('theirs')), { box: 'host', other: 'mine' }, 'theirs is newer');
  assert.deepEqual(on('mine', host('theirs', -1)), { box: 'mine', other: 'host' }, 'mine is newer');
  assert.deepEqual(on('mine', host('theirs'), { typing: true }), { box: 'mine', other: 'host' }, 'what you type now stays in the box');
  assert.deepEqual(on('', host('theirs'), { known: 'old', typing: true }), { box: 'host' }, 'emptied, that was about the old words');
  assert.deepEqual(on('fix the login', host('fix the login page')), { box: 'host' }, 'nothing of mine is missing there');
  assert.deepEqual(on('fix the login page', host('fix the', -1)), { box: 'mine' });
  assert.deepEqual(on('', host('theirs')), { box: 'host' }, 'emptied here, written there');
  assert.deepEqual(on('no', host('not now')), { box: 'host', other: 'mine' }, 'letters inside other words are not these words');
  // Newer, and nobody's the host can name: beside yours, never in their place.
  const nobody = { ...host('push it'), by: { kind: 'unknown' as const } };
  assert.deepEqual(on('mine', nobody), { box: 'mine', other: 'host' }, 'yours stay in the box');
  assert.deepEqual(on('', nobody), { box: 'host' }, 'an empty box takes them, and says whose they are');
  assert.deepEqual(on('no', host('no, not now')), { box: 'host' });
});

test('one text stands for another only when it goes on from it, in whole words', () => {
  for (const [all, part, has] of [['not now', 'no', false], ['know', 'no', false], ['no, not now', 'no', true], ["don't stop yet", 'stop', false], ['fix the login page', ' fix the login ', true], ['über', 'ü', false], ['Please check the tests', 'Please check the login page', false], ['anything', '  ', true]] as const)
    assert.equal(words.holds(all, part), has, `"${all}" has "${part}"`);
});

// ---------- with a host

type Said = { role: string; at: number; parts: Array<{ type: string; text: string }> };
/** A host that keeps drafts, a queue and a conversation, reached or not; every write it was sent. */
function host(o: { /** Its clock; null: it doesn't say. */ time?: (() => number) | null; /** It has no such session (any more). */ gone?: boolean; /** By id (`sendId` 2); without it, a host too old to say. */ sent?: Record<string, 'queued' | 'delivering' | 'delivered'>; drafts?: Record<string, { text: string; at: number; client?: string }>; queue?: Array<{ id: string; text: string; at: number; unsent?: boolean }>; said?: Said[]; /** What it types in now, and watches for. */ inHand?: Record<string, { id: string; text: string; at: number }> } = {}) {
  const h = { away: false, /** A row taken out, and the answer lost. */ cut: false, /** Since when it runs. */ since: 0, inHand: o.inHand ?? {}, drafts: o.drafts ?? {}, queue: o.queue ?? [], said: o.said ?? [], puts: [] as string[], posts: [] as string[] };
  globalThis.fetch = (async (url: string, init: { method?: string; body?: string } = {}) => {
    if (h.away) throw new TypeError('Failed to fetch');
    const [, uid, what] = /\/api\/sessions\/([^/]+)\/(\w+)/.exec(String(url)) ?? [];
    const body = init.body ? JSON.parse(init.body) : {};
    let out: unknown = {};
    if (what === 'draft' && init.method === 'PUT') {
      h.puts.push(body.text);
      if (body.text) h.drafts[uid] = { text: body.text, at: Date.now(), client: body.client };
      else delete h.drafts[uid];
    } else if (what === 'draft') out = { draft: h.drafts[uid] ? { device: 'iPhone', client: 'phone', ...h.drafts[uid] } : null };
    else if (what === 'sent') {
      if (o.gone) return new Response('{"error":"session not found","code":"session_not_found"}', { status: 404, headers: { 'content-type': 'application/json' } });
      if (!o.sent) return new Response('{"error":"not found"}', { status: 404, headers: { 'content-type': 'application/json' } });
      out = { state: o.sent[String(url).split('/').pop()!] ?? null };
    } else if (what === 'queue' && init.method === 'DELETE') {
      const n = h.queue.length;
      h.queue = h.queue.filter((q) => !String(url).endsWith(`/${q.id}`));
      if (h.cut) throw new TypeError('Failed to fetch');
      out = { removed: n - h.queue.length };
    } else if (what === 'queue') out = h.queue;
    else if (what === 'feed') out = { entries: h.said };
    else if (String(url) === '/api/state') out = { windows: Object.entries(h.inHand).map(([uid, delivering]) => ({ uid, delivering })) };
    else if (String(url) === '/api/system/version') out = { running: { commit: 'c', startedAt: new Date(h.since).toISOString() } };
    else if (init.method === 'POST') h.posts.push(String(url));
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json', ...(o.time ? { date: new Date(o.time()).toUTCString() } : {}) } });
  }) as typeof fetch;
  return h;
}
const until = async (ok: () => boolean, why: string) => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(ok(), why);
};

test('words the host never had go to it from the next page, whether their session is opened or not', async () => {
  const h = host({ drafts: { s1: { text: 'before', at: 1 } } });
  page({ uid: 's1', text: 'before and after', over: 'before', page: 'gone' });
  await bringBack();
  await until(() => h.drafts.s1.text === 'before and after' && cells.size === 0, 'saved, and let go of here');
});

test('while the host is out of reach they stay on the device', async () => {
  const h = host();
  h.away = true;
  page({ uid: 's2', text: 'no signal', page: 'gone' });
  await bringBack();
  assert.equal(await settleDrafts(300), false);
  assert.deepEqual(stored().map((w) => w.text), ['no signal']);
});

test('a newer draft on the host stands, and what was written here is kept beside it', async () => {
  const h = host({ drafts: { s3: { text: 'written on the phone', at: Date.now() + 5000 } } });
  page({ uid: 's3', text: 'written on the train', page: 'gone' });
  await bringBack();
  await until(() => words.othersOf('draft', '', 's3').length === 1, 'beside it');
  assert.equal(words.othersOf('draft', '', 's3')[0].text, 'written on the train');
  assert.deepEqual([h.drafts.s3.text, h.puts], ['written on the phone', []], 'never written over');
});

for (const away of [true, false])
  test(`two closed windows’ words, the newer free a moment later, the host ${away ? 'out of reach' : 'busy taking the older'}: the newer are the box’s, the older beside it`, async () => {
    const h = host();
    h.away = away;
    let go = () => {};
    const answers = globalThis.fetch;
    if (!away) globalThis.fetch = (async (url: string, init: { method?: string } = {}) => {
      const answer = await answers(url, init);
      if (init.method === 'PUT' && h.puts.length === 1) await new Promise<void>((r) => (go = r));
      return answer;
    }) as typeof fetch;
    page({ uid: 's51', text: 'the older words', at: Date.now() - 5000, page: 'a', by: 'a' } as never);
    await bringBack();
    if (!away) await until(() => h.puts.length === 1, 'the older on their way');
    page({ uid: 's51', text: 'the newer words', at: Date.now() - 1000, page: 'b', by: 'b' } as never);
    await bringBack();
    assert.equal(words.wordsOf('draft', '', 's51')!.text, 'the newer words');
    assert.deepEqual(words.othersOf('draft', '', 's51').map((w) => w.text), ['the older words']);
    h.away = false;
    go();
    window.dispatchEvent(new Event('online'));
    await until(() => h.drafts.s51?.text === 'the newer words', 'and the host’s');
    await until(() => !words.wordsOf('draft', '', 's51'), 'let go of here');
    assert.deepEqual(words.othersOf('draft', '', 's51').map((w) => w.text), ['the older words']);
  });

test('a closed window’s words in one session say nothing of what it had saved in another: that one stands beside what is written here', async () => {
  const h = host({ drafts: { s41: { text: 'early walnut', at: Date.now() - 5000, client: 'gone' }, s42: { text: 'stuck', at: Date.now() - 5000, client: 'gone' } } });
  page({ uid: 's42', text: 'stuck pelican', page: 'gone', by: 'gone' } as never);
  // Written here since, with nothing known of the host's.
  page({ uid: 's41', text: 'later chestnut', page: 'other', by: 'other' } as never);
  await bringBack();
  await until(() => h.drafts.s41.text === 'later chestnut' && h.drafts.s42.text === 'stuck pelican', 'both saved');
  assert.deepEqual(words.othersOf('draft', '', 's41').map((w) => w.text), ['early walnut']);
  assert.deepEqual(words.othersOf('draft', '', 's42'), [], 'its own earlier copy is no other words');
});

/** The device's clock is `off` from the host's; 'ship it' was typed here ten seconds ago by the host's, and went out `went` before now. */
for (const [name, off, went, on, want] of [
  // First: a page that has heard the time once knows it.
  ['a host that doesn’t say its time: over the box', null, 5000, undefined, 'line'],
  ['sent after it was typed: gone, without a word', 0, 5000, undefined, 'gone'],
  ['the same, this device five minutes slow', -300_000, 5000, undefined, 'gone'],
  ['the same, five minutes fast', 300_000, 5000, undefined, 'gone'],
  ['the same words sent before it was typed are another message: it stays', 0, 15_000, undefined, 'box'],
  ['the same, this device five minutes slow', -300_000, 15_000, undefined, 'box'],
  ['the same, five minutes fast', 300_000, 15_000, undefined, 'box'],
  ['within the second it was typed: that can’t be told, so it stands over the box', 0, 10_000, undefined, 'line'],
  ['on another machine, whose clock isn’t the host’s: over the box', 0, 5000, 'far', 'line'],
] as const)
  test(`a draft gone from the host, its last save never answered. ${name}`, async () => {
    const now = Date.now();
    const h = host({ time: off === null ? null : () => Date.now() - off, said: [{ role: 'user', at: now - (off ?? 0) - went, parts: [{ type: 'text', text: 'ship it' }] }] });
    page({ uid: 's4', text: 'ship it', at: now - 10_000, page: 'gone', on });
    await bringBack();
    const line = () => words.othersOf('draft', '', 's4').map((w) => w.text);
    await until(() => (want === 'line' ? line().length === 1 : cells.size === 0), 'settled');
    assert.deepEqual([line(), h.puts], [want === 'line' ? ['ship it'] : [], want === 'box' ? ['ship it'] : []]);
  });

test('a send the page didn’t see answered: found in the conversation it’s gone; found nowhere it waits under its id, never sent by itself', async () => {
  const h = host({ said: [{ role: 'user', at: Date.now(), parts: [{ type: 'text', text: 'it arrived' }] }] });
  page({ kind: 'send', uid: 's5', id: 'out-1', text: 'it arrived', at: Date.now() - 1000, page: 'gone', named: true } as never);
  page({ kind: 'send', uid: 's5', id: 'out-2', text: 'it did not', at: Date.now() - 900, page: 'gone', named: true } as never);
  await bringBack();
  await until(() => outbox.failedSends('', 's5').length === 1 && stored().length === 1, 'one found, one not');
  const [back] = outbox.failedSends('', 's5');
  assert.deepEqual([back.id, back.text, back.maybe], ['out-2', 'it did not', false]);
  assert.deepEqual(h.posts, []);
});

test('a send the page didn’t see answered, still in the host’s hand: it isn’t called not sent; nor is one the host itself couldn’t confirm; the same words of a moment before are no proof', async () => {
  const now = Date.now(), at = Math.floor(now / 1000);
  host({ inHand: { s51: { id: 'out-51', text: 'being typed in', at }, s52: { id: 'before', text: 'carry on', at } }, queue: [{ id: 'out-53', text: 'never confirmed', at, unsent: true }, { id: 'before', text: 'yes', at, unsent: true }] });
  for (const [uid, id, text] of [['s51', 'out-51', 'being typed in'], ['s52', 'out-52', 'carry on'], ['s53', 'out-53', 'never confirmed'], ['s54', 'out-54', 'yes']]) page({ kind: 'send', uid, id, text, at: now - 500, page: 'gone', named: true } as never);
  await bringBack();
  await until(() => stored().length === 2 && ['s52', 's54'].every((uid) => outbox.failedSends('', uid).length === 1), 'two with the host, and the two it has nothing of said');
  for (const uid of ['s51', 's53']) assert.deepEqual(outbox.failedSends('', uid), []);
  assert.deepEqual(outbox.allOutgoing().filter((o) => o.uid === 's51').map((o) => o.state), ['sent'], 'its bubble stays');
});

test('a host that starts again as it types a send in: no answer isn’t a no, and one it has no trace of may have been sent', { timeout: 20_000 }, async () => {
  const now = Date.now();
  const h = host();
  page({ kind: 'send', uid: 's55', id: 'out-55', text: 'found again', at: now - 500, page: 'gone', named: true } as never);
  page({ kind: 'send', uid: 's56', id: 'out-56', text: 'no trace', at: now - 500, page: 'gone', named: true } as never);
  // The first answers are a no, then it's gone for longer than they'd take, and comes back with one of them in hand.
  await bringBack();
  await new Promise((r) => setTimeout(r, 2500));
  h.away = true;
  await new Promise((r) => setTimeout(r, 5000));
  assert.deepEqual(['s55', 's56'].flatMap((uid) => outbox.failedSends('', uid)), [], 'nothing said while it can’t be asked');
  h.inHand = { s55: { id: 'out-55', text: 'found again', at: Math.floor(now / 1000) } };
  h.since = Date.now();
  h.away = false;
  await until(() => outbox.failedSends('', 's56').length === 1, 'said');
  const [no] = outbox.failedSends('', 's56');
  assert.deepEqual([no.maybe, no.named], [true, false], 'may have been sent, and its id is no help: look before sending it again');
  assert.deepEqual([outbox.failedSends('', 's55'), outbox.allOutgoing().find((o) => o.id === 'out-55')?.state], [[], 'sent']);
});

test('a host that has no such session any more: a message for it may have been sent, not "not sent"', { timeout: 15_000 }, async () => {
  host({ gone: true });
  page({ kind: 'send', uid: 's57', id: 'out-57', text: 'before it went', at: Date.now() - 500, page: 'gone', named: true } as never);
  await bringBack();
  await until(() => outbox.failedSends('', 's57').length === 1, 'said');
  assert.equal(outbox.failedSends('', 's57')[0].maybe, true);
});

test('a message is found by its id, never by another that says the same: waiting, in the conversation, or by a clock that is wrong', async () => {
  const now = Date.now();
  host({
    sent: { 'out-21': 'queued', 'out-22': 'delivered', 'out-24': 'delivering' },
    queue: [{ id: 'out-21', text: 'carry on', at: Math.floor(now / 1000) }],
    said: [{ role: 'user', at: now, parts: [{ type: 'text', text: 'carry on' }] }],
  });
  for (const id of ['out-21', 'out-22', 'out-23', 'out-24']) page({ kind: 'send', uid: 's20', id, text: 'carry on', at: now - 5 * 60_000, page: 'gone', named: true } as never);
  await bringBack();
  await until(() => outbox.failedSends('', 's20').length === 1 && stored().length === 1, 'the three there gone, the other said');
  assert.equal(outbox.failedSends('', 's20')[0].id, 'out-23');
  assert.equal(outbox.allOutgoing().find((o) => o.id === 'out-24')?.state, 'sent', 'being typed in, its bubble stays in the conversation: the queue doesn’t list it');
});

test('Edit on a queued message, the answer lost: out, its words are in the box; still there, it stays; gone in, it isn’t back', async () => {
  const row = (id: string) => ({ id, text: `row ${id}`, at: 1 });
  const h = host({ sent: { 'out-33': 'delivered' }, queue: [row('out-31')] });
  h.cut = true;
  assert.equal(await editQueued(api, 's31', row('out-31')), true);
  assert.equal(words.wordsOf('draft', '', 's31')?.text, 'row out-31');
  await until(() => cells.size === 0, 'with the host, and nowhere else');
  // Pages that closed before the answer.
  h.queue = [row('out-32')];
  for (const id of ['out-32', 'out-33', 'out-34']) page({ kind: 'edit', uid: `s${id.slice(4)}`, id, text: `row ${id}`, page: 'gone' });
  await bringBack();
  await until(() => cells.size === 0, 'each settled');
  assert.deepEqual(Object.values(h.drafts).map((d) => d.text).sort(), ['row out-31', 'row out-34']);
});

test('Edit on a queued message: on this device before it is asked for, and refused it stays in the queue', async () => {
  let kept: string[] = [];
  globalThis.fetch = (async () => ((kept = stored().map((w) => `${w.kind} ${w.text}`)), new Response('{"error":"no"}', { status: 403 }))) as typeof fetch;
  await assert.rejects(editQueued(api, 's35', { id: 'out-35', text: 'mine' }));
  assert.deepEqual([kept, cells.size], [['edit mine'], 0]);
});

test('a message is on the device from the press of Send until the host has it, also when it fails', () => {
  const id = outbox.addOutgoing('s6', 'on its way', 'sending', undefined, { base: '', named: true });
  assert.deepEqual(stored().map((w) => w.text), ['on its way']);
  outbox.failSend('', 's6', { id, text: 'on its way', named: true });
  outbox.removeOutgoing([id]);
  assert.equal(outbox.failedSends('', 's6').length, 1, 'kept with its failure');
  outbox.dropFailed(outbox.failedSends('', 's6')[0]);
  outbox.addOutgoing('s6', 'on its way', 'sending', id, { base: '', named: true });
  outbox.updateOutgoing(id, { state: 'sent', confirmedAt: Date.now() });
  assert.equal(cells.size, 0, 'the host has it');
});

test('a message whose file was still uploading is a draft again, and says which file', async () => {
  host().away = true;
  page({ kind: 'send', uid: 's7', id: 'out-3', text: 'look at this', lost: ['photo.png'], page: 'gone' } as never);
  await bringBack();
  assert.equal(outbox.failedSends('', 's7').length, 0);
  assert.deepEqual(words.wordsOf('draft', '', 's7')?.lost, ['photo.png']);
});

test('a message that couldn’t go, its session closed: kept, and with the host', async () => {
  const h = host();
  assert.equal(leaveDraft(api, 's8', 'the first message'), true);
  assert.deepEqual(stored().map((w) => w.text), ['the first message']);
  await until(() => h.drafts.s8?.text === 'the first message' && cells.size === 0, 'saved');
});

test('a message that couldn’t go never goes over words begun since: it stands beside them', async () => {
  const h = host();
  words.keepWords({ kind: 'draft', base: '', uid: 's9', text: 'the second message' });
  assert.equal(leaveDraft(api, 's9', 'the first message'), true);
  assert.equal(words.wordsOf('draft', '', 's9')?.text, 'the second message');
  assert.deepEqual(words.othersOf('draft', '', 's9').map((w) => w.text), ['the first message']);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(h.puts, [], 'nor on the host');
});

test('a session that goes on under a new id takes what is kept for it along; another conversation’s stays', () => {
  words.goesOn('', 'old', 'codex:c1');
  words.keepWords({ kind: 'draft', base: '', uid: 'old', text: 'half written' });
  words.keepOther({ kind: 'draft', base: '', uid: 'old', text: 'set aside' });
  words.keepWords({ kind: 'send', base: '', uid: 'old', id: 'out-9', text: 'not sent', failed: true });
  words.keepWords({ kind: 'draft', base: '', uid: 'else', text: 'another session' });
  words.goesOn('', 'new', 'codex:c1');
  assert.equal(words.wordsOf('draft', '', 'new')?.text, 'half written');
  assert.deepEqual(words.othersOf('draft', '', 'new').map((w) => w.text), ['set aside']);
  assert.deepEqual(words.sendsOf('', 'new').map((w) => w.text), ['not sent']);
  assert.equal(words.wordsOf('draft', '', 'old'), undefined);
  assert.equal(words.wordsOf('draft', '', 'else')?.text, 'another session');
  assert.deepEqual(stored().map((w) => w.uid).sort(), ['else', 'new', 'new', 'new'], 'on the device too');
});

test('words for a conversation ah didn’t start, written before it was resumed: the session it goes on in has them', async () => {
  words.keepWords({ kind: 'draft', base: '', uid: 'claude:c3', text: 'half written' });
  words.keepWords({ kind: 'send', base: '', uid: 'claude:c3', id: 'out-41', text: 'not sent', failed: true });
  words.goesOn('', 'resumed', 'claude:c3');
  assert.equal(words.wordsOf('draft', '', 'resumed')?.text, 'half written');
  assert.deepEqual(words.sendsOf('', 'resumed').map((w) => w.text), ['not sent']);
  // From a page that closed.
  words.clearWords();
  page({ uid: 'claude:c3', text: 'from another page', page: 'gone' });
  await words.takeOver();
  assert.equal(words.wordsOf('draft', '', 'resumed')?.text, 'from another page');
});

test('only a session that is open and running takes: a tab left on the old id doesn’t file a closed one’s words there', async () => {
  const kept = (uid: string, text: string) => cells.set('ah.words.closed', JSON.stringify({ kind: 'draft', base: '', uid, id: '', text, at: Date.now(), page: 'gone', by: 'gone', conv: 'codex:c2' }));
  words.goesOn('', 'was', 'codex:c2');
  words.stopsIn('', 'was', 'codex:c2'); // relaunched: its box closed
  kept('now', 'half written');
  await words.takeOver();
  assert.equal(words.wordsOf('draft', '', 'now')?.text, 'half written');
  assert.equal(words.wordsOf('draft', '', 'was'), undefined);
  words.clearWords();
  words.goesOn('', 'now', 'codex:c2');
  words.stopsIn('', 'was', 'codex:c2'); // the old box closes after the new one opened
  kept('was', 'from a tab that never saw the new id');
  await words.takeOver();
  assert.equal(words.wordsOf('draft', '', 'now')?.text, 'from a tab that never saw the new id');
});

test('the cross and its Undo: the same message back, its id and time too; never after signing out', () => {
  words.keepWords({ kind: 'send', base: '', uid: 'u1', id: 'out-1', text: 'run it again', at: 5000, failed: true, named: true });
  const was = words.sendsOf('', 'u1')[0];
  const back = words.letGo(was);
  assert.equal(words.sendsOf('', 'u1').length, 0);
  assert.equal(cells.size, 0, 'off the device');
  back();
  back(); // pressed twice is once
  assert.deepEqual(words.sendsOf('', 'u1'), [was]);
  assert.equal(JSON.parse([...cells.values()][0]).id, 'out-1');
  const late = words.letGo(was);
  words.clearWords();
  late();
  assert.equal(cells.size, 0, 'cleared here is cleared');
});
