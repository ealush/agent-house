// Which of the calls that are open a request is about. Beside it others may run: a subagent's request stands over the main agent's
// own command, and two commands may differ in a space or a line break alone.
import type { ToolCall } from '../../server/feed/schema.ts';
import { type Ask, readAsk } from '../askView.ts';

/** By a call's id: true where the card says it to the letter; false where it may be the one. */
export type CallsAsked = ReadonlyMap<string, boolean>;
export const NO_CALLS: CallsAsked = new Map();

const rowsOf = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean);
const tight = (t: string) => t.replace(/\s+/g, '');
const commandOf = (c: ToolCall) => String(c.args.command ?? '').trim();

/** Pure. `open`: this turn's calls without a result, the newest first. */
export function callsAsked(ask: Ask, detail: string | null | undefined, open: ToolCall[]): CallsAsked {
  const [newest] = open;
  const card = readAsk(ask, detail);
  // Read off the screen, only what a yes lets go on is known to be its call.
  if (!newest || (ask.kind === 'screen' && !card.approves)) return NO_CALLS;
  const commands = open.filter((c) => c.name === 'Bash');
  if (!commands.length || (newest.name !== 'Bash' && !card.command)) return new Map([[newest.id, true]]);
  if (!card.command) return NO_CALLS;
  const rows = rowsOf(card.approves ?? '');
  // The host's word for it, else all its rows as drawn, with what the agent says of the call under them, and nothing more.
  const told = !ask.cut && detail?.startsWith('$ ') ? detail.slice(2).trim() : null;
  const drawn = (...parts: unknown[]) => parts.flatMap((p) => rowsOf(String(p ?? ''))).join('\n') === rows.join('\n');
  const said = commands.find((c) => !!commandOf(c) && (told !== null ? commandOf(c) === told : !ask.cut && (drawn(commandOf(c)) || drawn(commandOf(c), c.args.description))));
  if (said) return new Map([[said.id, true]]);
  // Its letters alone: in rows its window broke, or another that only looks like it. None of them may be said to run.
  const like = commands.filter((c) => !!commandOf(c) && tight(rows.join('')).startsWith(tight(commandOf(c))));
  return new Map((like.length || !card.cut ? like : commands.slice(0, 1)).map((c) => [c.id, false]));
}
