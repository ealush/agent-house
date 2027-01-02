// Whether a message ah typed reached the agent: read from its conversation, through the
// same adapters as the chat view, so every harness with a feed is confirmed the same way
// (a JSONL transcript, a JSON document, a SQLite store), never from its screen.
import { open, stat } from 'node:fs/promises';
import { IMAGE_PATH, IMAGE_TYPES } from '../imagePaths.ts';
import { ADAPTERS, DOC_ADAPTERS, type Adapter } from './feed.ts';
import { isLinkHint } from '../sessionLinks.ts';
import { envelopeKey, isEnvelopeLine, readMessage } from '../envelope.ts';
import type { Entry } from './schema.ts';

/**
 * Where a conversation ended the moment before ah typed into it: a line transcript's
 * `size`, a document's last entry `seq`. `file` is null when the agent hasn't written one
 * yet (a new session's first prompt): then whatever it writes from `at` on is after the mark.
 * `conversation`: its agent's own id for it, where ah knew that: its file is found by it later on.
 * `unread`: a store that couldn't be read just then, as its agent wrote in it. That isn't "nothing in it yet".
 * `eol`: this size was the start of a line, or the file was empty. A later mid-line offset means the
 * file was rewritten. Absent, the size was taken in the middle of a line still being written, and
 * turns before it are not this send.
 * `prior`: user turns that were already this text when the mark was taken. A rewritten file
 * confirms the send only when one more is there.
 * `prompt`: the highest `prompt_index` already in a Grok transcript. Only a later index is this
 * send, wherever a rewrite moved the bytes. With it set, `size` only tells a file that got shorter,
 * `eol` nothing, and `prior` only a send that isn't there from one written down without a later index.
 */
export type ConversationMark = { adapter: string; file: string | null; size: number; seq: number; at: number; conversation?: string; unread?: true; eol?: true; prior?: number; prompt?: number };

/** How long a conversation was that couldn't be read then: nothing in it is known to come after. */
export const UNREAD = Number.MAX_SAFE_INTEGER;
/** How long the conversation was at its mark, as jobs count it (`AfterMark.size`): in bytes, or one past a document's last entry. */
export const lengthAt = (mark: ConversationMark): number => (mark.unread ? UNREAD : mark.seq ? mark.seq + 1 : mark.size);

/** Adapters whose conversations can be read: every harness with a feed. */
export const confirms = (adapter: string | undefined): adapter is string => !!adapter && (!!ADAPTERS[adapter] || !!DOC_ADAPTERS[adapter]);

/** Marks where the conversation in `file` (null: not written yet) ends now. */
export async function markConversation(adapter: string, file: string | null): Promise<ConversationMark> {
  const at = Date.now();
  if (!file) return { adapter, file: null, size: 0, seq: 0, at };
  if (ADAPTERS[adapter]) {
    const size = (await stat(file).catch(() => null))?.size ?? 0;
    // On a newline, a later mid-line offset is a rewrite. Mid-line already, the agent is still
    // writing this line, and bytes before the size are not the send about to happen.
    return { adapter, file, size, seq: 0, at, ...(await lineBoundary(file, size) ? { eol: true as const } : {}) };
  }
  const entries = await DOC_ADAPTERS[adapter]!(file).catch(() => null);
  return { adapter, file, size: 0, seq: entries?.at(-1)?.seq ?? 0, at, ...(entries ? {} : { unread: true }) };
}

/**
 * How many user turns in `file` are already `text`, word for word. Taken with the mark, before
 * the send. A rewritten transcript confirms that send only when one more than this is there.
 */
export async function copiesBefore(file: string, text: string, adapter: string): Promise<number | null> {
  if (!file || !ADAPTERS[adapter]) return null;
  const size = (await stat(file).catch(() => null))?.size ?? 0;
  // The count only sees the first 64 MB. Past that an old copy is invisible, and a rewrite
  // would call it new. No count, so a rewrite claims nothing.
  if (size > LANDED_READ) return null;
  const { turns } = await turnsAfter(file, [{ adapter, file, size: 0, seq: 0, at: 0 }]);
  const want = reading(text);
  if (!want.words) return 0;
  const mails = mailsOf([text]);
  let n = 0;
  for (const turn of turns) {
    if (turn.entry.role !== 'user') continue;
    const said = turnReading(turn.entry, mails);
    if (said.words === want.words && pictured(said, [want])) n++;
  }
  return n;
}

/**
 * The highest `prompt_index` on a user line in `file`, or null when there is none or the
 * file is longer than was read. Grok keeps the index across a rewrite; the byte offset does not.
 */
export async function lastPrompt(file: string): Promise<number | null> {
  const size = (await stat(file).catch(() => null))?.size ?? 0;
  if (!size || size > LANDED_READ) return null;
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return null;
  try {
    const buf = Buffer.alloc(size);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    let max: number | null = null;
    for (let at = 0; at < bytesRead; ) {
      const nl = buf.indexOf(0x0a, at);
      const end = nl < 0 ? bytesRead : nl;
      const line = buf.toString('utf8', at, end);
      if (line.includes('"prompt_index"')) {
        try {
          const d = JSON.parse(line);
          if (d?.type === 'user' && typeof d.prompt_index === 'number' && Number.isFinite(d.prompt_index) && (max === null || d.prompt_index > max)) max = d.prompt_index;
        } catch { /* a line still being written */ }
      }
      at = end + 1;
    }
    return max;
  } finally {
    await fh.close();
  }
}

/** A message ah typed, to look for in its conversation. */
export type Sought = {
  text: string;
  mark: ConversationMark;
  /** Times ah typed it (1): an agent that held it can put every copy into one turn. */
  times?: number;
  /** Turns (`Landing.turn`) that were another message of ah's: they say nothing of this one. */
  taken?: number[];
  /**
   * Another message of ah's that may have gone in as one with it, run together: a prompt a stop hands
   * back is put in front of what's typed by then. The two in one turn are both; that one alone isn't this.
   */
  beside?: string;
};

/**
 * - `yes`: a turn of yours is this message, or is made of messages ah typed, this one among them.
 * - `unsure`: a turn could be it (`couldBe`: "Do not merge PR #801" has all of "merge PR #801"),
 *   or the conversation can't be read from its mark (it shrank past the mark, or the mark sits
 *   mid-line after a rewrite and no turn is the message), or Grok has one more copy of it than at
 *   the mark and no later prompt index on it. Never typed again unasked, and never said to have
 *   arrived.
 * - `no`: no turn could be it. Only then may it be typed again.
 */
export type Landing = {
  landed: 'yes' | 'unsure' | 'no';
  /** The turn it's in, as its own mark tells turns apart (see `turnId`): for `Sought.taken`. */
  turn?: number;
  /** Where that turn stands in the file now: a line's offset, a document's seq. A rewrite moves it. */
  at?: number;
  /** Grok's `prompt_index` of that turn, which a rewrite keeps. */
  prompt?: number;
  /** The conversation that turn is in. */
  file?: string;
  /**
   * For a `no`: the agent wrote down that it has it and gives it to its model later (Claude Code's
   * own queue, ENQUEUED). Not in the conversation yet, and a stop can still throw it away; while
   * its turn runs it's never typed again.
   */
  held?: boolean;
  /** For an `unsure`: it was typed into a conversation the session has left since, and is in neither as far as ah has found their files. */
  elsewhere?: true;
  /** For a `no`: how many times the agent went on after a tool call since. One that takes what it was given at each (Preset.midTurnInput) hasn't got it any more. */
  steps?: number;
};

/**
 * The turn of `there` as `mark` tells turns apart, for that message's `Sought.taken`: by prompt index
 * where the mark has one (a rewrite moves the offset), else by where it stands. None when it can't be told.
 */
export function turnId(mark: ConversationMark, there: Landing): number | undefined {
  return typeof mark.prompt === 'number' && mark.file === there.file ? there.prompt : (there.at ?? there.turn);
}

/**
 * Which of `sought` the conversation in `file` has after their marks. Asked for all that's still
 * owed together: one turn confirms one message (the same words sent twice need two), and only
 * knowing them all tells several an agent joined into one turn from a turn that says something else.
 */
export async function findLanded(file: string, sought: Sought[]): Promise<Landing[]> {
  return (await look(file, sought)).found;
}

/**
 * Whether the agent answered the first of `sought`: anything of its own (words, a tool call) after
 * the turn that is it. Not there, or a stop before its first word, is no. When it can't be told,
 * it says yes: what can't be confirmed is never typed twice.
 */
export async function conversationAnswered(file: string, sought: Sought[]): Promise<boolean> {
  const { turns, found } = await look(file, sought);
  const { landed, at } = found[0];
  if (landed !== 'yes') return landed === 'unsure';
  return turns.some((t) => t.key > at! && (t.entry.role === 'assistant' || t.entry.role === 'tool'));
}

/**
 * Whether a stop just now may still hand the first of `sought` back, its turn ended before a word of
 * answer: nothing of the agent's stands after it, nor that the turn was interrupted (Claude Code writes
 * that of a prompt it keeps, and nothing of one it hands back). Not where it can't be told.
 */
export async function mayComeBack(file: string, sought: Sought[]): Promise<boolean> {
  const { turns, found } = await look(file, sought);
  const { landed, at = -1 } = found[0];
  return landed !== 'unsure' && !turns.some(({ key, entry }) => key > at && (entry.role === 'assistant' || entry.role === 'tool' || entry.parts.some((p) => p.type === 'notice' && p.kind === 'interrupted')));
}

/** An entry of the agent's own after a prompt: a word, thinking, a tool step, or the turn written down as interrupted. */
const agentsOwn = (entry: Entry): boolean =>
  entry.role === 'assistant' || entry.role === 'tool' || entry.parts.some((p) => p.type === 'notice' && p.kind === 'interrupted');

/**
 * Whether a stop just now may still hand back the last thing a person said in the conversation in
 * `file`, whoever typed it (ah, or somebody in the terminal): only when nothing of the agent's
 * came after it, as `mayComeBack` says for one of ah's. Read from the end: the first entry that
 * settles it is the person's (it may come back) or the agent's (it can't). Where that can't be
 * told (no such entry in the end of the transcript, or none readable), it says no: not waited for.
 */
export async function lastSaidMayComeBack(file: string, adapter: string): Promise<boolean> {
  const parse = ADAPTERS[adapter];
  if (!parse) {
    const entries = await DOC_ADAPTERS[adapter]?.(file).catch(() => null);
    if (!entries) return false;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (agentsOwn(entries[i])) return false;
      if (entries[i].role === 'user') return true;
    }
    return false;
  }
  const size = (await stat(file).catch(() => null))?.size ?? 0;
  if (!size) return false;
  const start = Math.max(0, size - LAST_SAID_READ);
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return false;
  try {
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    const lines = buf.toString('utf8', 0, bytesRead).split('\n');
    // A read from the middle starts inside a line: that one's beginning is elsewhere.
    if (start > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) continue;
      let entry: Entry | null = null;
      try {
        entry = parse(JSON.parse(lines[i]), i + 1);
      } catch {}
      if (!entry) continue;
      if (agentsOwn(entry)) return false;
      if (entry.role === 'user') return true;
    }
    return false;
  } finally {
    await fh.close();
  }
}

/** How much of a conversation's end `lastSaidMayComeBack` reads: the entry that settles it stands there, or it can't be told. */
const LAST_SAID_READ = 1 << 20;

/** `key`: where the entry is in its conversation, the same at every read (a line's offset, a document's seq). `prompt`: Grok's `prompt_index`, which a rewrite keeps. */
type Turn = { key: number; entry: Entry; prompt?: number };

async function look(file: string, sought: Sought[]): Promise<{ turns: Turn[]; found: Landing[] }> {
  const { turns, since, queued } = await turnsAfter(file, sought.map((s) => s.mark));
  const found: Array<Landing | null> = sought.map(() => null);
  const messages = sought.map((s) => reading(s.text));
  const besides = sought.map((s) => (s.beside ? reading(s.beside) : null));
  const mails = mailsOf(sought.flatMap((s) => [s.text, ...(s.beside ? [s.beside] : [])]));
  // Copies already there when a rewritten mark was taken. Each one is passed over, and it does
  // not leave the send in doubt: it is an older turn, not this one.
  const skip = since.map((s) => s.skip ?? 0);
  /** Turns that are none of them, and which each came after. */
  const others: Array<{ turn: Turn; open: number[] }> = [];
  // For a mark by prompt index: the turns no later index places, that are this message all the
  // same. More of them than were counted at the mark, or one made of several of ah's messages
  // (that count never saw those), is no receipt, and no sign that it's missing either.
  const copies = since.map(() => 0);
  const doubt = new Set<number>();
  // One prompt index is one message. Grok has been seen to give two lines the same: the second
  // is then neither a receipt of its own nor surely the first again.
  const claimed = new Set<number>();
  const times = new Map<number, number>();
  for (const t of turns) if (t.entry.role === 'user' && t.prompt !== undefined) times.set(t.prompt, (times.get(t.prompt) ?? 0) + 1);
  const anothers = (i: number, t: Turn) => (since[i].indexed ? claimed.has(t.prompt!) || !!sought[i].taken?.includes(t.prompt!) : !!sought[i].taken?.includes(t.key));
  for (const turn of turns) {
    if (turn.entry.role !== 'user') continue;
    const said = turnReading(turn.entry, mails);
    const open = sought.flatMap((_, i) => (!found[i] && since[i].came(turn) && !anothers(i, turn) ? [i] : []));
    const both = (i: number) => {
      // A handed-back prompt plus this message, in one older turn. The count did not see that
      // pair, so on a rewrite it is not proof this send arrived.
      if (since[i].skip !== undefined) return false;
      const [m, b] = [messages[i], besides[i]];
      return !!b?.words && !!m.words && (said.words === b.words + m.words || said.words === m.words + b.words) && pictured(said, [m, b]);
    };
    const exact = (i: number) => (!!messages[i].words && messages[i].words === said.words && pictured(said, [messages[i]])) || both(i);
    const unplaced = sought.flatMap((_, i) => (since[i].indexed && !since[i].came(turn) ? [i] : []));
    const same = unplaced.filter(exact);
    for (const i of same) copies[i]++;
    // Another message that is the whole turn by itself doesn't make those it may be joined of missing.
    for (const i of joined(said, unplaced.filter((k) => messages[k].words !== said.words), messages, sought)) doubt.add(i);
    if ((times.get(turn.prompt!) ?? 0) > 1) {
      for (const [i, s] of sought.entries()) {
        if (since[i].indexed && since[i].came(turn) && anothers(i, turn) && (exact(i) || couldBe(turnText(turn.entry), s.text))) doubt.add(i);
      }
    }
    const passed = new Set<number>();
    const one = open.find((i) => {
      if (!exact(i)) return false;
      if (skip[i] > 0) {
        skip[i]--;
        passed.add(i);
        return false;
      }
      return true;
    });
    // A joined turn is several messages in one. On a rewrite the exact count did not see it,
    // so it is not proof a later send of one of them arrived.
    const joinedAre = one !== undefined ? [] : joined(said, open.filter((i) => !passed.has(i)), messages, sought);
    const are = one !== undefined ? [one] : joinedAre.filter((i) => since[i].skip === undefined);
    for (const i of are) found[i] = { landed: 'yes', turn: since[i].indexed ? turn.prompt : turn.key, at: turn.key, ...(turn.prompt !== undefined ? { prompt: turn.prompt } : {}), file };
    if (are.length && turn.prompt !== undefined) claimed.add(turn.prompt);
    if (!are.length) others.push({ turn, open: open.filter((i) => !passed.has(i) && (!said.words || besides[i]?.words !== said.words)) });
  }
  const held = (i: number) => others.some((o) => o.open.includes(i) && couldBe(turnText(o.turn.entry), sought[i].text));
  // All its words, alone or with more around them: what it may have is never typed again.
  const holdsIt = (i: number) => !!messages[i].words && queued.some((q) => q.key >= since[i].from && reading(q.text, mails).words.includes(messages[i].words));
  const unindexed = (i: number) => doubt.has(i) || copies[i] > (since[i].indexed?.prior ?? 0);
  return { turns, found: found.map((f, i) => f ?? (!since[i].whole || held(i) || unindexed(i) ? { landed: 'unsure' } : { landed: 'no', steps: steps(turns.filter(since[i].came)), ...(holdsIt(i) ? { held: true } : {}) })) };
}

/** Times the agent went on after its tool calls: answers in `turns` with a result since the one before. */
function steps(turns: Turn[]): number {
  let n = 0;
  let result = false;
  for (const { entry } of turns) {
    if (entry.role === 'tool') result = true;
    else if (entry.role === 'assistant' && result) {
      n++;
      result = false;
    }
  }
  return n;
}

/** The messages of `open` a turn is made of, one after the other with nothing else in it; none when it isn't. */
function joined(said: Reading, open: number[], messages: Reading[], sought: Sought[]): number[] {
  const left = new Map(open.filter((i) => messages[i].words && said.words.includes(messages[i].words)).map((i) => [i, sought[i].times ?? 1]));
  if (!left.size) return [];
  const dead = new Set<string>();
  const from = (at: number): number[] | null => {
    if (at === said.words.length) return [];
    const state = `${at} ${[...left.values()]}`;
    if (dead.has(state)) return null;
    for (const [i, n] of left) {
      if (!n || !said.words.startsWith(messages[i].words, at)) continue;
      left.set(i, n - 1);
      const rest = from(at + messages[i].words.length);
      left.set(i, n);
      if (rest) return [i, ...rest];
    }
    dead.add(state);
    return null;
  };
  const are = [...new Set(from(0) ?? [])];
  return are.length && pictured(said, are.map((i) => messages[i])) ? are : [];
}

/** What came after a mark, by entry; `whole`: all of it could be read (else what isn't found may be there). */
type Since = {
  came: (t: Turn) => boolean;
  whole: boolean;
  /** Where in a line transcript its mark is. */
  from: number;
  /** Exact copies already in the file when a rewritten mark was taken. They are not this send. */
  skip?: number;
  /** Its mark is a prompt index. `prior`: copies counted at the mark; none when they weren't, so any copy leaves it in doubt. */
  indexed?: { prior: number };
};

/** What an agent wrote down as taken into its own queue, and where. */
type Queued = { key: number; text: string };
/**
 * Claude Code (2.1.358) writes each message it's given during a turn into its transcript the moment
 * it has it, whole; then a "remove" and the message itself as its model gets it.
 */
const ENQUEUED = (d: { type?: unknown; operation?: unknown; content?: unknown }): string | null =>
  d.type === 'queue-operation' && d.operation === 'enqueue' && typeof d.content === 'string' ? d.content : null;

/** The conversation's entries since the earliest of `marks`, in order, and which came after each. */
async function turnsAfter(file: string, marks: ConversationMark[]): Promise<{ turns: Turn[]; since: Since[]; queued: Queued[] }> {
  const { adapter } = marks[0];
  const parse = ADAPTERS[adapter];
  if (!parse) {
    const entries = (await DOC_ADAPTERS[adapter]?.(file).catch(() => null)) ?? [];
    // What's new is past the mark's seq, never past a count: a document's older entries can
    // stop showing (agy blanks the replies it has compacted away), and counting would skip
    // as many new ones. One that ends before the mark was rewritten, so its own clock says
    // what came after, as it does where the mark couldn't be read.
    const last = entries.at(-1)?.seq ?? 0;
    const since = marks.map((mark): Since => ({ whole: true, from: 0, came: mark.file === file && !mark.unread && last >= mark.seq ? (t) => t.key > mark.seq : (t) => after(mark)(t.entry) }));
    return { turns: entries.map((entry) => ({ key: entry.seq, entry })), since, queued: [] };
  }
  const size = (await stat(file).catch(() => null))?.size ?? 0;
  // A mark taken on a newline that now sits mid-line: the file was rewritten under it (Grok
  // rewrites chat_history.jsonl, and the old offset lands inside a longer line). Bytes from
  // there on are not what was typed after: read from the start. An exact turn is this send
  // only when `prior` says one more copy is there. One copy left may be the old one or the new
  // one, so it is not claimed and not typed again. No count at all is the same. A mark taken
  // mid-line was not a rewrite. The line was still
  // being written, bytes before it are older, and an earlier copy of those words is not this send.
  const placed = await Promise.all(marks.map(async (mark) => {
    // Grok's prompt_index survives the rewrite that moves the bytes. Read the whole file and
    // trust the index, including when the old offset still lands on a newline.
    const byPrompt = typeof mark.prompt === 'number' && mark.file === file;
    const at = byPrompt ? 0 : mark.file === file ? mark.size : 0;
    const stale = !byPrompt && mark.eol === true && mark.file === file && at > 0 && at < size && !(await lineBoundary(file, at));
    return { at, stale, byPrompt };
  }));
  const turns = new Map<number, Entry>();
  const prompts = new Map<number, number>();
  const queued = new Map<number, string>();
  const ends = new Map<number, number>();
  let read = 0;
  let start: LinesRead | null = null;
  for (const from of [...new Set(placed.map((p) => (p.stale || p.byPrompt ? 0 : p.at)))].sort((a, b) => a - b)) {
    // Shrunk below the mark: rewritten, and nobody can tell what came after it.
    if (from > size) continue;
    if (!ends.size || read < size) {
      const lines = await readTurns(file, from, (read = Math.min(size, from + LANDED_READ)), parse, turns, queued, prompts);
      if (from === 0) start = lines;
    }
    ends.set(from, read);
  }
  const since = placed.map((p, i): Since => {
    if (p.byPrompt) {
      const n = marks[i].prompt as number;
      // Shorter than at the mark, without a prompt that was there then, or ending inside a line: it may
      // be half written again, this message not back yet. What's missing from it says nothing, also
      // where a rewind or a compaction is all there was.
      const whole = ends.get(0) === size && size >= marks[i].size && !!start?.ended && start.highest >= n;
      return { whole, from: 0, indexed: { prior: marks[i].prior ?? 0 }, came: (t) => typeof t.prompt === 'number' && t.prompt > n };
    }
    // A count skips the copies already there. One more is this send. Anything else, including
    // a mark that never counted, is not claimed and not typed again: a compaction can drop the
    // old copy and leave only the new one, which looks the same as a send that never arrived.
    if (p.stale) {
      const prior = marks[i].prior;
      if (typeof prior !== 'number') return { whole: false, from: 0, came: () => false };
      return { whole: false, from: 0, came: () => true, skip: prior };
    }
    const { at: from } = p;
    const mark = marks[i];
    const whole = ends.get(from) === size;
    return { whole, from, came: !ends.has(from) ? () => false : mark.file === file ? (t) => t.key >= from : (t) => after(mark)(t.entry) };
  });
  return {
    turns: [...turns].sort(([a], [b]) => a - b).map(([key, entry]) => ({ key, entry, ...(prompts.has(key) ? { prompt: prompts.get(key) } : {}) })),
    since,
    queued: [...queued].map(([key, text]) => ({ key, text })),
  };
}

/** Whether `at` is the start of a line: the start of the file, or the byte before it is a newline. */
async function lineBoundary(file: string, at: number): Promise<boolean> {
  if (at <= 0) return true;
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return false;
  try {
    const buf = Buffer.alloc(1);
    const { bytesRead } = await fh.read(buf, 0, 1, at - 1);
    return bytesRead === 1 && buf[0] === 0x0a;
  } finally {
    await fh.close();
  }
}

/** What was read of a line transcript: whether its last line is finished, and the highest `prompt_index` of a user line (counted as `lastPrompt` does). */
type LinesRead = { ended: boolean; highest: number };

/** The entries of a line transcript between two offsets, each by where its line starts. */
async function readTurns(file: string, from: number, to: number, parse: Adapter, into: Map<number, Entry>, queued: Map<number, string>, prompts: Map<number, number>): Promise<LinesRead> {
  const lines: LinesRead = { ended: true, highest: -Infinity };
  if (to <= from) return lines;
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(to - from);
    const { bytesRead } = await fh.read(buf, 0, buf.length, from);
    // Cut short since its size was taken.
    if (bytesRead < buf.length) lines.ended = false;
    for (let at = 0; at < bytesRead; ) {
      const nl = buf.indexOf(0x0a, at);
      const end = nl < 0 || nl > bytesRead ? bytesRead : nl;
      const line = buf.toString('utf8', at, end);
      if (line.trim() && !into.has(from + at)) {
        try {
          const d = JSON.parse(line);
          if (d?.type === 'user' && Number.isFinite(d.prompt_index)) lines.highest = Math.max(lines.highest, d.prompt_index);
          const e = parse(d, into.size + 1);
          if (e) {
            into.set(from + at, e);
            if (typeof d.prompt_index === 'number' && Number.isFinite(d.prompt_index)) prompts.set(from + at, d.prompt_index);
          }
          const held = ENQUEUED(d);
          if (held !== null) queued.set(from + at, held);
        } catch {
          if (end === bytesRead) lines.ended = false;
        }
      }
      at = end + 1;
    }
    return lines;
  } finally {
    await fh.close();
  }
}

/**
 * Whether an entry of a conversation ah had no file for at the mark came after it, by the
 * entry's own clock. One with no time (Grok's transcript stamps none) can't be placed: it
 * counts, so a first prompt there is found rather than shown as not sent (never typed twice).
 */
const after = (mark: ConversationMark) => (e: Entry) => !e.at || e.at >= mark.at - CLOCK_SLACK_MS;

/** A message as words alone (`words`, no whitespace: agents re-wrap and trim) and the pictures taken out of them, by path or by an agent's token (null). */
type Reading = { words: string; pictures: Array<string | null> };

/**
 * What's left of a message once what's put around it on the way is off: ah's line after a link,
 * the tags around a paste, a picture (an agent swaps its path for its own token). A message ah
 * typed for a session starts with who it's from: the same words from another aren't it.
 */
function reading(text: string, mails?: Mails): Reading {
  const known = readMessage(text);
  if (!known) return read(text, '', mails);
  const said = read(known.body, envelopeKey(known.from));
  // A picture its tag names (in the question an answer is to, in a title) is swapped like one in its words.
  return { ...said, pictures: [...said.pictures, ...read(tagOf(text)).pictures] };
}

/** The first line of a message ah typed for a session: its tag. */
const tagOf = (text: string) => text.trimStart().split('\n', 1)[0];

/** What ah typed for a session, by its tag, signature and words without its pictures: who each is from. */
type Mails = Map<string, string>;
const withoutPictures = (tagged: string) => squash(tagged.replace(TAGS, ' ').replace(PICTURE, ' '));
/**
 * A mail that names a picture comes back with the agent's token for its path, so its signature
 * doesn't match what's there: it's known by being, the signature too, one that ah typed.
 */
const mailsOf = (texts: string[]): Mails =>
  new Map(texts.flatMap((text) => {
    const known = readMessage(text);
    return known ? [[withoutPictures(text), envelopeKey(known.from)] as const] : [];
  }));

function turnReading(e: Entry, mails: Mails): Reading {
  const text = turnText(e, false);
  const said = read(text, e.from ? envelopeKey(e.from) : '', mails);
  // A picture kept beside the words, with no token where it was.
  const beside = e.parts.filter((p) => p.type === 'media').length;
  return beside && !said.pictures.length ? { ...said, pictures: Array(beside).fill(null) } : said;
}

function read(text: string, key = '', mails?: Mails): Reading {
  const pictures: Array<string | null> = [];
  const words = text
    // One ah typed for a session, joined with others in one turn: read like one alone.
    .replace(ENVELOPED, (tagged) => {
      const known = readMessage(tagged);
      if (known) return `\n${envelopeKey(known.from)}\n${known.body}\n`;
      const from = mails?.get(withoutPictures(tagged));
      return from ? `\n${from}\n${tagged.split('\n').slice(1, -1).join('\n')}\n` : tagged;
    })
    .replace(TAGS, ' ')
    .split('\n')
    .filter((l) => !isLinkHint(l))
    .join('\n')
    .replace(PICTURE, (path) => {
      const at = path.trim();
      pictures.push(at.startsWith('[') ? null : at.replace(/^'|'$/g, ''));
      return ' ';
    });
  return { words: key + squash(words), pictures };
}

/** The pictures a turn has could be those of the messages it would be: none for one sent without, never another file's. */
function pictured(said: Reading, messages: Reading[]): boolean {
  const sent = messages.flatMap((m) => m.pictures);
  return !said.pictures.length || (sent.length > 0 && said.pictures.every((p) => p === null || sent.includes(p) || sent.includes(null)));
}

/** What a turn of yours says, in one piece; `run`: with the question it answers in front, as `linesFor` has it. */
const turnText = (e: Entry, run = true) => [...(run && e.from?.run ? [e.from.run] : []), ...e.parts.flatMap((p) => (p.type === 'text' ? [p.text] : []))].join('\n');

/**
 * Whether a turn saying `said` could be the message `text`, though it isn't word for word: it has
 * all of it and more, or the same letters and digits with other marks between them (an agent drops
 * or swaps a character it doesn't care for), or most of it and nothing else (some was lost).
 */
export function couldBe(said: string, text: string): boolean {
  const lines = linesFor(text);
  if (!lines || holds(said.replace(TAGS, ' ').split(/\s+/).map(squash), lines)) return true;
  const [turn, whole] = [letters(said), letters(lines.join('\n')).join('')];
  if (!whole) return false;
  if (holds(turn, lines.map((l) => letters(l).join('')).filter(Boolean))) return true;
  const some = turn.join('');
  return some.length * 2 >= whole.length && whole.includes(some);
}

/**
 * What to look for in the conversation to know `text` arrived: every line of it, image
 * paths left out (an agent swaps a pasted picture's path for its own token), with no
 * whitespace (agents re-wrap and trim). All of them, never the longest alone: messages made
 * from one template share that one, and one's arrival would be taken for the other's.
 * Null when nothing's left to tell it by.
 */
export function linesFor(text: string): string[] | null {
  // Never the line ah put after a session's link, nor the tag around a message it typed for
  // another session: transcripts are read without them (feed.ts).
  // The tag's lines go first, whole: a picture's path in a sender's title mustn't split one up.
  const known = readMessage(text);
  const words = (known?.body ?? text).split('\n').filter((l) => !isEnvelopeLine(l)).join('\n');
  const lines = words.split(IMAGE_PATH).flatMap((piece) => piece.split('\n')).filter((l) => !isLinkHint(l)).map((l) => squash(l)).filter(Boolean);
  // An answer to a session's question can be one short word: its question's run tells it apart.
  const run = known?.from.run;
  if (run) lines.unshift(run);
  return lines.some((l) => l.length >= 4) ? lines : null;
}

/**
 * Whether a message's `words` have every one of `lines`, in order. The last must end where a word
 * of the message does: "review #80" isn't in "review #801".
 */
function holds(words: string[], lines: string[]): boolean {
  const all = words.join('');
  let at = 0;
  for (const line of lines.slice(0, -1)) {
    const found = all.indexOf(line, at);
    if (found < 0) return false;
    at = found + line.length;
  }
  const ends = new Set<number>();
  for (let i = 0, n = 0; i < words.length; i++) ends.add((n += words[i].length));
  const last = lines[lines.length - 1];
  for (let found = all.indexOf(last, at); found >= 0; found = all.indexOf(last, found + 1)) {
    const end = found + last.length;
    if (ends.has(end) || !WORD.test(all[end]) || !WORD.test(all[end - 1])) return true;
  }
  return false;
}

/** Tags agents put around a message of yours or a part of it (adapters/claude.ts, codex.ts, grok.ts), wherever they came from. */
const TAGS = /<\/?(?:pasted_content|image|user_query)\b[^>]*>/g;
/** A message ah typed for a session, in its tag (server/envelope.ts). */
const ENVELOPED = /<ah-message\b[^>]*>[ \t]*\n[\s\S]*?\n[ \t]*<\/ah-message>/g;
/** A picture in a message: its path (quoted, when it has a space), or the token an agent put in its place. */
const PICTURE = new RegExp(`\\[Image #\\d+\\]|(?<=^|\\s)'[^'\\n]*\\.${IMAGE_TYPES}'(?=\\s|$)|${IMAGE_PATH.source}`, 'gi');
const WORD = /[\p{L}\p{N}]/u;
/** Its words by their letters and digits alone. */
const letters = (s: string) => s.replace(TAGS, ' ').normalize('NFKC').toLowerCase().replace(/\p{Cf}+/gu, '').match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
/**
 * A message without what agents change on the way: whitespace (they re-wrap and trim), and what
 * nobody sees (a word joiner, a zero-width space, a soft hyphen, from text copied out of a notes or
 * chat app: Claude Code leaves them out) or that stands for something the paste left behind (U+FFFC).
 */
export const squash = (s: string) => s.replace(TAGS, '').normalize('NFC').replace(/[\s\p{Cc}\p{Cf}\uFFFC]+/gu, '');

/** The most of a conversation read after a mark: a message lands at the start of what came since. */
const LANDED_READ = 64 << 20;
/** An agent stamps its own entries; this much earlier than ah's mark still counts as after. */
const CLOCK_SLACK_MS = 2000;
