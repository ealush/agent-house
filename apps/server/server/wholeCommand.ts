// The whole command of a request whose beginning isn't on its screen (a phone's narrow window): from its conversation, which
// has the call to the letter. Only one proven to be this request's: the hook's digest and length of the one request that
// waits, and the rows in sight are its end (permission.ts `toldEnd`). Anything less, and the card says that part may be missing.
import { createHash } from 'node:crypto';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { saidWhole, toldEnd } from './permission.ts';
import type { Ask } from './sessions.ts';

/** A call that waits stands at the end of its conversation; what's longer than this isn't looked for. */
const TAIL_BYTES = 512 * 1024;
/** The longest one that goes to every client with each state. */
const LONGEST = 16_000;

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
      for (const c of Array.isArray(content) ? content : []) if (c?.type === 'tool_use' && c.name === 'Bash' && typeof c.input?.command === 'string') out.push({ command: c.input.command, about: typeof c.input.description === 'string' ? c.input.description : null });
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

/** By window: the request last looked up, and its command. Once it's proven it stays that one's, whatever begins beside it. */
const known = new Map<string, { askId: string; call: (Call & { sub: boolean }) | null; at: number }>();
/** How soon a request whose command wasn't found is looked up again: its conversation may have it a moment later. */
const AGAIN_MS = 2000;

/** `ask`, whole where that's proven, else as it is. `file`: its session's conversation, asked for only when it's needed. */
export async function withWhole(ask: Ask, o: { windowId: string; askId: string | null; rows: string[]; width: number; told: string; file: () => Promise<string | null> }): Promise<Ask> {
  if (!ask.unseen || !ask.cut || !o.askId || !o.told.startsWith('tells')) return ask;
  let was = known.get(o.windowId);
  if (was?.askId !== o.askId || (!was.call && Date.now() - was.at >= AGAIN_MS)) {
    const end = toldEnd(o.rows, o.width, o.told);
    let call = null;
    if (end) {
      const main = await o.file().catch(() => null);
      const file = main && end.sub ? await ofSubagent(main, end.sub) : main;
      const found = file ? (await calls(file)).find((c) => end.is(c.command)) : undefined;
      if (found && found.command.length <= LONGEST) call = { ...found, sub: !!end.sub };
    }
    known.set(o.windowId, (was = { askId: o.askId, call, at: Date.now() }));
  }
  if (!was.call) return ask;
  const whole = saidWhole(ask, o.rows, o.width, was.call);
  commands.set(whole, was.call.command.trimEnd());
  return whole;
}

const commands = new WeakMap<Ask, string>();
/** The command such a request was said whole with, to the letter: for its line breaks, which its text has and an app may look for in `detail`. */
export const wholeOf = (ask: Ask): string | null => commands.get(ask) ?? null;

/** Without those of windows that are gone. */
export const forgetWhole = (live: ReadonlySet<string>): void => {
  for (const id of known.keys()) if (!live.has(id)) known.delete(id);
};
