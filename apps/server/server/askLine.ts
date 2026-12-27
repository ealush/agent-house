// What an alert says a waiting session asks, in one line, and whether a yes would do that and nothing
// else. The app's Approve on an alert or a Live Activity answers without opening anything, so it stands
// only beside a line proven to say it all (`ask.whole`, permission.ts). packages/protocol/approve.json
// holds the cases, for this and for the app's `AskParts.said`.
import type { GateKind } from './agentgate.ts';
import { CUT_NOTE } from './permission.ts';
import type { WindowView } from './sessions.ts';

type Asked = Pick<WindowView, 'ask'> & Partial<Pick<WindowView, 'detail'>>;

/** A screen in front of the agent's prompt, in the words the apps use. */
const GATE_LINE: Record<GateKind, string> = { trust: 'Asks to trust this folder', signin: 'Needs you to sign in', setup: 'Needs setting up' };
const MAX = 120;
/** The longest line with Approve beside it. Not measured yet on a phone: chosen short until it is. */
export const WHOLE_MAX = 60;
/** The longest project name before one: it can't push the line away. */
const NAME_MAX = 40;
const QUESTION = /^(?:do|would) you (?:want|like) to\b/i;

/** Letters that are what they look like, a space at a time: no other alphabet's, nothing drawn as room or as nothing. */
export const plain = (t: string) => /^[ -~]+$/.test(t) && !t.includes('  ');

const rowsOf = (t: string) => t.split(/\r\n|[\n\r\u2028\u2029]/).map((l) => l.trim()).filter(Boolean);
const squash = (t: string) => t.replace(/\s+/g, '');
const short = (t: string, end = '…') => (t.length > MAX ? t.slice(0, MAX - end.length) + end : t);

/** The project as an alert names it, before what's asked. `plain`: it can't be taken for something asked. */
export function besides(project: string): { name: string; plain: boolean } {
  const letters = [...project];
  const long = letters.length > NAME_MAX;
  const kept = long ? letters.slice(0, NAME_MAX - 1).join('') : project;
  return { name: long ? `${kept}…` : project, plain: plain(kept) };
}

/**
 * The command's own lines. `detail` is the command whole while a permission waits (permission.ts),
 * without the breaks a narrow window put in it; `text` has the agent's words about it below. An
 * older host's `detail` may be the last command run: it counts only where it ends as a row of `text`
 * does. `on`: it may go on in what stands below: the screen showed no end to it (`cut` unsaid).
 */
function commandOf({ ask, detail }: Asked): { lines: string[]; on: boolean } {
  const rows = rowsOf(ask!.text);
  if (rows[0] === 'Bash command') rows.shift();
  const asked = rows.findLastIndex((l) => QUESTION.test(l));
  const drawn = asked < 0 ? rows : rows.slice(0, asked);
  const said = detail?.startsWith('$ ') ? detail.slice(2) : '';
  const end = said.trim() ? drawn.findIndex((_, i) => squash(drawn.slice(0, i + 1).join('')) === squash(said)) : -1;
  if (end >= 0) return { lines: rowsOf(said), on: end < drawn.length - 1 && ask!.cut !== false };
  return { lines: drawn.slice(0, 1), on: false };
}

/** Another host's word for it is held to the same: its line, about the command it names. */
function holds({ ask, detail }: Asked): boolean {
  if (ask?.kind !== 'command' || ask.cut !== false || !ask.whole || ask.whole.length > WHOLE_MAX || !plain(ask.whole)) return false;
  return !!detail?.startsWith('$ ') && ask.whole.replace(/^(?:Wants|The [\w-]{1,30} agent wants) to run /, '$ ') === detail;
}

export function asks(w: Asked): { line: string; whole: boolean } {
  const { ask } = w;
  const part = (line: string) => ({ line, whole: false });
  if (!ask) return part('');
  if (ask.gate) return part(GATE_LINE[ask.gate.kind]);
  // All of it on its card (wholeCommand.ts), and only its end on the screen: an alert says no more of it than before.
  if (ask.unseen && ask.cut === false) return part(CUT_NOTE);
  if (holds(w)) return { line: ask.whole!, whole: true };
  const first = rowsOf(ask.text)[0] ?? '';
  if (ask.kind === 'command') {
    const { lines, on } = commandOf(w);
    if (!lines.length) return part('Wants to run a command');
    const line = `Wants to run ${lines[0]}`;
    // Never how many: where the hook's words are missing, some of the breaks are the window's.
    if (lines.length > 1) return part(line.length + 11 > MAX ? short(line, '… and more') : `${line} … and more`);
    return part(on && line.length <= MAX - 2 ? `${line} …` : short(line));
  }
  if (ask.kind === 'choice' || ask.kind === 'question') return part(short(`Asks: ${first}`));
  if (ask.kind === 'tool') return part(short(first));
  return part('Wants your answer');
}
