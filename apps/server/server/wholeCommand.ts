// The whole command of a request whose beginning isn't on its screen (a phone's narrow window): from its conversation, which
// has the call to the letter. Only one proven to be this request's: it's the one request that waits, to the letter as its hook
// told it, and the rows in sight are its end and no other's that may be the one that's drawn (permission.ts `toldEnd`). That is
// asked again at every look: a call that begins beside it may be the next one drawn. Anything less, and the card says that part may be missing.
import { createHash } from 'node:crypto';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { clipped } from './names.ts';
import { CUT_NOTE, saidWhole, toldEnd, type ToldCall } from './permission.ts';
import type { Ask } from './sessions.ts';

/** A call that waits stands at the end of its conversation; what's longer than this isn't looked for. */
const TAIL_BYTES = 512 * 1024;
/** The longest one that goes to every client with each state. */
const LONGEST = 16_000;
/** And the most of the agent's own line about it. */
const shortly = (about: string) => (about.length > 300 ? `${clipped(about, 299)}…` : about);

type Call = { command: string; about: string | null };

/** The last commands in a conversation, the newest first. */
async function calls(file: string): Promise<Call[]> {
  const f = await open(file, 'r').catch(() => null);
  if (!f) return [];
  try {
    const { size } = await f.stat();
    const from = Math.max(0, size - TAIL_BYTES);
    const { buffer, bytesRead } = await f.read(Buffer.alloc(size - from), 0, size - from, from);
    const out: Call[] = [];
    for (const line of buffer.toString('utf8', 0, bytesRead).split('\n').reverse()) {
      if (!line.includes('"tool_use"') || !line.includes('"Bash"')) continue;
      let content: unknown;
      try {
        content = JSON.parse(line)?.message?.content;
      } catch {
        continue;
      }
      for (const c of Array.isArray(content) ? content : []) if (c?.type === 'tool_use' && c.name === 'Bash' && typeof c.input?.command === 'string') out.push({ command: c.input.command, about: typeof c.input.description === 'string' ? shortly(c.input.description) : null });
    }
    return out;
  } finally {
    await f.close();
  }
}

/** A subagent's own conversation, by the name its hook told of it (bin/ah-hook.js `whose`). */
async function ofSubagent(file: string, sub: string): Promise<string | null> {
  const dir = join(file.replace(/\.jsonl$/, ''), 'subagents');
  const names = await readdir(dir).catch(() => []);
  const own = names.find((n) => createHash('sha256').update(/^agent-(.+)\.jsonl$/.exec(n)?.[1] ?? '').digest('hex').startsWith(sub));
  return own ? join(dir, own) : null;
}

/** By window: the calls told of there, by their digests, each with its command once its conversation has it. */
const known = new Map<string, Map<string, { call: Call | null; at: number }>>();
/** How soon one that wasn't found is looked up again: its conversation may have it a moment later. */
const AGAIN_MS = 1000;

/** `ask`, whole where that's proven, else as it is. `file`: its session's conversation, asked for only when it's needed. */
export async function withWhole(ask: Ask, o: { windowId: string; rows: string[]; width: number; told: string; file: () => Promise<string | null> }): Promise<Ask> {
  const end = ask.unseen && ask.cut && o.told.startsWith('tells') ? toldEnd(o.rows, o.width, o.told) : null;
  if (!end) return ask;
  const was = known.get(o.windowId);
  const found = new Map<string, { call: Call | null; at: number }>();
  known.set(o.windowId, found);
  const commandOf = async (t: ToldCall): Promise<Call | null> => {
    let f = was?.get(t.digest);
    if (!f?.call && !(f && Date.now() - f.at < AGAIN_MS)) {
      const main = await o.file().catch(() => null);
      const file = main && t.sub ? await ofSubagent(main, t.sub) : main;
      f = { call: (file && (await calls(file)).find((c) => t.is(c.command))) || null, at: Date.now() };
    }
    found.set(t.digest, f!);
    return f!.call;
  };
  const [call, ...beside] = await Promise.all([end.asked, ...end.beside].map(commandOf));
  if (!call || call.command.length > LONGEST || !end.ends(call.command) || beside.some((b) => !b || end.ends(b.command))) return ask;
  const whole = saidWhole(ask, o.rows, o.width, { ...call, sub: !!end.asked.sub });
  said.set(whole, { command: call.command.trimEnd(), drawn: ask });
  return whole;
}

const said = new WeakMap<Ask, { command: string; drawn: Ask }>();
/** The command such a request was said whole with, to the letter: for its line breaks, which its text has and an app may look for in `detail`. */
export const wholeOf = (ask: Ask): string | null => said.get(ask)?.command ?? null;

/** A request in the words its screen has, for what tells another session of it: no more of its command than was in sight. */
export const wordsInSight = (ask: Ask): string => (ask.unseen && ask.cut === false ? (said.get(ask)?.drawn.text ?? CUT_NOTE) : ask.text);

/** Without those of windows that are gone. */
export const forgetWhole = (live: ReadonlySet<string>): void => {
  for (const id of known.keys()) if (!live.has(id)) known.delete(id);
};
