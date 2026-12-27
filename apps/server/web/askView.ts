// What a waiting agent asks, in parts, so every place that shows it (the Inbox
// card, the GUI's ask panel, the bar under the terminal) draws the same thing:
// what it wants, what an answer approves (a command, a file and its change, a tool
// and its input) or its question. What an answer approves is never left out: when
// it can't be told apart from the rest of the screen, all of it counts as that.
import type { Win } from './api.ts';
import { cleanScreen, questionLine } from './screenText.ts';

export type Ask = NonNullable<Win['ask']>;

export type AskParts = {
  /** What it wants, in words: "Wants to run a command", "Asked you". */
  kind: string;
  /** The command it wants to run, when that is the ask. */
  command?: string;
  /** The agent's own one-line description of the command ("Run the auth test suite"). */
  description?: string;
  /** Its question, when it asked one ("Do you want to make this edit to app.tsx?"). */
  question?: string;
  /** What an answer approves, whole and as drawn: the command, or else all the prompt says but its question. */
  approves?: string;
  /** A question's last step: each question and the answer that will be sent. */
  review?: Array<{ question: string; answer: string }>;
  /** Some of `approves` is missing here, or may be: only the terminal has it all. */
  cut?: true;
  /** The rest of what the screen shows, for "Show terminal text". */
  context?: string;
};

export const KIND_LABEL: Record<Ask['kind'], string> = {
  command: 'Wants to run a command',
  tool: 'Wants to use a tool',
  question: 'Asked a question',
  screen: 'Waiting for you',
  choice: 'Asked you',
};

/** A TUI's heading over a command to approve ("Bash command", Codex's question): a frame, not content. */
const HEADING = /^(?:(?:bash|shell|run) command|would you like to run the following command\?)$/i;
/** Codex's, over what it says of the command, the command after a "$". */
const CODEX = /^would you like to run the following command\?$/i;
/** The generic confirm under a command: the kind line already says it. */
const GENERIC = /^(?:do you want to proceed|would you like to run the following command)\?$/i;
/** The rules a TUI draws round things. A line of dashes isn't one: it may be the file's own. */
const RULE = /^\s*[─━═╌╍┄┅┈┉╴╶]{3,}\s*$/;
/** A host that doesn't say whether it cut (`ask.cut`) sent at most this many lines, and nothing when it left some out. */
const OLD_MAX = 8;

/** What the host says of a cut request in words, for apps that know no `cut` (server/permission.ts): here `cut` says it. */
const CUT_NOTE = /^\((?:The beginning has scrolled off|Part of this may be missing): .*\)$/;

const tight = (s: string) => s.replace(/\s+/g, '');

/** The prompt's lines as drawn, moved to the left edge, without its rules and without `drop`. */
function body(text: string, drop: (line: string) => boolean): string[] {
  const lines = text.split('\n').filter((l) => !RULE.test(l) && !drop(l.trim())).map((l) => l.trimEnd());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines.at(-1)) lines.pop();
  const indent = Math.min(...lines.filter(Boolean).map((l) => l.length - l.trimStart().length));
  return lines.map((l) => l.slice(indent));
}

/** The dialog's steps, drawn over it: "←  ☒ Storage  ☒ Events  ✔ Submit  →". */
const STEPS = /^←\s.*[☐☒✔].*Submit\s+→$/;

/** "Review your answers" as pairs: "● question", then "→ answer", each perhaps wrapped. Null when a line of it fits neither. */
function reviewed(lines: string[]): AskParts['review'] | null {
  const out: Array<{ question: string; answer?: string }> = [];
  for (const line of lines.map((l) => l.trim()).filter((l) => l && l !== 'Review your answers' && !STEPS.test(l))) {
    const last = out.at(-1);
    if (line.startsWith('●')) {
      if (last && last.answer === undefined) return null;
      out.push({ question: line.slice(1).trim() });
    } else if (!last) return null;
    else if (line.startsWith('→') && last.answer === undefined) last.answer = line.slice(1).trim();
    else if (last.answer === undefined) last.question += ` ${line}`;
    else last.answer += ` ${line}`;
  }
  return out.length && out.every((r) => r.answer) ? (out as NonNullable<AskParts['review']>) : null;
}

/** A request some of which has scrolled off the agent's screen, in one line (the app's words): never a piece of it, which would read as all of it. */
export const CUT_LINE = 'Wants your permission: read it in the terminal';

/**
 * Pure: a request in a list's one line, when its question is the same for every request ("Do you want to proceed?"):
 * the first line of what an answer approves, past a heading set over it ("Tool use"). Null when its own question says it.
 */
export function gist(a: AskParts): string | null {
  if (!a.approves || (a.question && !GENERIC.test(a.question))) return null;
  const lines = a.approves.split('\n').filter((l) => l.trim());
  if (!lines.length) return null;
  const under = lines.length > 1 && /^\S/.test(lines[0]) && /^\s/.test(lines[1]);
  return lines[under ? 1 : 0].trim();
}

/** Pure: a command in a list's one line. Its other lines are never drawn beside the first: a space there would read as one command. */
export function inLine(command: string): string {
  const [first = '', ...more] = command.split('\n').filter((l) => l.trim());
  return more.length ? `${first.trim()} … and more` : first.trim();
}

/** `agent`: whose request it is, where that's known. */
export function readAsk(ask: Ask, detail?: string | null, agent?: string | null): AskParts {
  const text = ask.cut ? (ask.text ?? '').split('\n').filter((l) => !CUT_NOTE.test(l)).join('\n') : (ask.text ?? '');
  if (ask.kind === 'choice') return { kind: KIND_LABEL.choice, question: ask.dialog?.question ?? ask.questions?.[0]?.question ?? (text || undefined) };
  const asked = questionLine(text) ?? undefined;
  const drawn = text.split('\n').map((l) => l.trim());
  const cut = ask.cut ?? drawn.length >= OLD_MAX;
  const runs = ask.kind === 'command' || drawn.some((l) => HEADING.test(l));
  if (!runs) {
    const lines = body(text, (l) => l === asked);
    const review = asked === 'Ready to submit your answers?' ? reviewed(lines) : null;
    if (review) return { kind: 'Check your answers', question: asked, review, ...(cut ? { cut } : {}) };
    // One line that asks nothing and approves nothing in particular ("Waiting for your input").
    if (ask.kind === 'question' && !asked && lines.length === 1) return { kind: KIND_LABEL.question, question: lines[0].trim() };
    return { kind: KIND_LABEL[ask.kind], question: asked, approves: lines.join('\n') || undefined, ...(cut ? { cut } : {}) };
  }

  const lines = body(text, (l) => HEADING.test(l) || l === asked);
  const rest = {
    kind: KIND_LABEL.command,
    question: asked && !GENERIC.test(asked) ? asked : undefined,
    context: text.includes('\n') ? cleanScreen(text) : undefined,
  };
  // A hook's detail ("$ pnpm test --filter auth") is the command exactly, if it's the one on screen
  // (another may have run since) and the hook didn't shorten it.
  const hooked = ask.kind === 'command' && !ask.cut && detail?.startsWith('$ ') ? detail.slice(2).trim() : null;
  const first = tight(lines.find((l) => l.trim()) ?? '');
  if (hooked && !hooked.endsWith('…') && (tight(lines.join('')).includes(tight(hooked)) || (cut && first && tight(hooked).includes(first)))) {
    const left = lines.map((l) => l.trim()).filter((l) => l && !hooked.includes(l));
    return { ...rest, command: hooked, approves: hooked, description: left.join(' ') || undefined };
  }
  const missing = cut || (!rest.context && text.endsWith('…')) ? { cut: true as const } : {};
  // Codex marks its command with a "$", under the reason it gives. Any other's row may begin with one, and so may what's over it be the
  // command; one seen in part may even have Codex's heading in it. So it counts under that heading alone, and in part only where it's Codex.
  const codex = CODEX.test((ask.text ?? '').trimStart().split('\n')[0]!.trim()) && (!cut || agent === 'codex');
  const at = codex ? lines.findIndex((l) => l.startsWith('$ ')) : -1;
  if (at >= 0) {
    const command = [lines[at].slice(2), ...lines.slice(at + 1)].join('\n');
    return { ...rest, command, approves: command, description: lines.slice(0, at).map((l) => l.trim()).filter(Boolean).join(' ') || undefined, ...missing };
  }
  // The command, and perhaps a line about it. Nothing on the screen tells the two apart ("TARGET=/ rm -rf ~/work" is no words),
  // nor says which rows the window broke: all of them are what's approved, each as it's drawn.
  const all = lines.filter((l) => l.trim());
  return { ...rest, command: all[0]?.trim(), approves: (all.length > 1 ? lines.join('\n') : all[0]?.trim()) || undefined, ...missing };
}
