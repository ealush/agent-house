// What an agent's own words say went wrong (docs/spec/13-conductor.md, CND-5). Pure:
// the text a harness wrote (an API error line in its transcript, a notice on its
// screen) in, a reason and any retry hint out. Unknown text is `unknown`, never
// guessed into something recoverable.
import type { Entry } from '../feed/schema.ts';
import { noticesIn, refusalNotice, WORDINGS } from '../limitWords.ts';

export type Reason = 'rate_limit' | 'provider_unavailable' | 'credentials' | 'network' | 'process_exit' | 'unknown';

export type Finding = {
  reason: Reason;
  /** Epoch seconds the provider said capacity comes back, when it said. */
  resetsAt?: number;
  /** When it was refused (epoch seconds), if the time its provider named had passed by then: it isn't over yet. */
  late?: number;
  /** Seconds the provider said to wait, when it said. */
  retryAfter?: number;
  /** Whether trying again can help on its own. Credentials never do. */
  retryable: boolean;
  text: string;
  /** A usage limit as its notice puts it (limitWords.ts), to know that notice again on its screen. */
  notice?: string;
};

const CREDENTIALS = /invalid (api|x-api)[- ]key|please run \/login|oauth token (has )?expired|not (logged|signed) in|authentication[_ ](error|failed)|unauthori[sz]ed|\b401\b|\b403\b|permission_error|credit balance is too low|billing/i;
const RATE = /usage limit|rate[ _-]?limit|too many requests|\b429\b|quota|hit your (\w+ )?limit/i;
const PROVIDER = /overloaded|\b529\b|\b5(00|02|03|04)\b|internal server error|service unavailable|bad gateway|api_error|server_error/i;
const NETWORK = /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network (error|is unreachable)|fetch failed|connection (reset|refused|error)|stream (error|disconnected)|timed? ?out/i;

/** Seconds from "retry after 30s", "try again in 2 minutes", "resets_in_seconds: 900". */
function retryAfterOf(text: string): number | undefined {
  const m = text.match(/(?:retry[- ]after|try again in|resets?_in_seconds"?\s*[:=]?|wait)\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|seconds?|m|min|minutes?|h|hours?)?/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = (m[2] ?? 's').toLowerCase();
  const sec = unit.startsWith('ms') || unit.startsWith('milli') ? n / 1000 : unit.startsWith('h') ? n * 3600 : unit.startsWith('m') ? n * 60 : n;
  return Number.isFinite(sec) && sec > 0 && sec < 7 * 86_400 ? Math.ceil(sec) : undefined;
}

/** "Claude AI usage limit reached|1763112000": Claude Code's own line, with the reset as epoch seconds. */
function epochOf(text: string): number | undefined {
  const m = text.match(/\|(\d{10})\b/) ?? text.match(/resets?[_ ]at"?\s*[:=]\s*"?(\d{10})\b/i);
  return m ? Number(m[1]) : undefined;
}

/** `at`: when it was said (epoch seconds), when that's known: "resets 3pm" is a time only from then. `agent`: whose error it is. */
export function classify(text: string, at?: number, agent = ''): Finding {
  const t = text.slice(0, 4000);
  const said = refusalNotice(agent, t, at ?? Date.now() / 1000);
  if (CREDENTIALS.test(t) && !said && !RATE.test(t)) return { reason: 'credentials', retryable: false, text: t };
  if (said || RATE.test(t)) {
    const resetsAt = epochOf(t) ?? (at ? said?.resetsAt : undefined);
    const retryAfter = retryAfterOf(t);
    return { reason: 'rate_limit', retryable: true, text: t, ...(resetsAt ? { resetsAt } : {}), ...(at && resetsAt && resetsAt <= at ? { late: at } : {}), ...(retryAfter ? { retryAfter } : {}), ...(said ? { notice: said.label } : {}) };
  }
  if (PROVIDER.test(t)) {
    const retryAfter = retryAfterOf(t);
    return { reason: 'provider_unavailable', retryable: true, text: t, ...(retryAfter ? { retryAfter } : {}) };
  }
  if (NETWORK.test(t)) return { reason: 'network', retryable: true, text: t };
  return { reason: 'unknown', retryable: false, text: t };
}

/** What an error line of a harness's own transcript says; null for any other line. */
function errorIn(adapter: string, d: any): string | null {
  if (adapter === 'claude' && d?.isApiErrorMessage) {
    const c = d.message?.content;
    return (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: any) => (typeof x?.text === 'string' ? x.text : '')).join(' ') : '') || null;
  }
  if (adapter === 'codex' && d?.type === 'event_msg') {
    // A turn that failed ends as any other does, `task_complete`, with its error in it (0.157 to 0.180, on real ones). Older ones said it by itself.
    const said = d.payload?.type === 'task_complete' ? d.payload.error?.message : /^(stream_)?error$/.test(d.payload?.type) ? d.payload.message : null;
    return typeof said === 'string' && said ? said : null;
  }
  return null;
}

const read = (line: string): any => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

/** Error lines a harness wrote into its own transcript, from raw JSONL lines. */
export function transcriptErrors(adapter: string, lines: string[]): string[] {
  return lines.flatMap((line) => errorIn(adapter, read(line)) ?? []);
}

/** The last of them, and when it was written (epoch seconds), when the line says. */
export function lastError(adapter: string, lines: string[]): { text: string; at?: number } | null {
  for (const line of lines.toReversed()) {
    const d = read(line);
    const text = errorIn(adapter, d);
    const at = text === null ? NaN : Date.parse(d.timestamp) / 1000;
    if (text !== null) return { text, ...(at > 0 ? { at } : {}) };
  }
  return null;
}

/**
 * What a transcript line is, between an agent and its provider: the model's own word or work, an error
 * in place of it, or something for it to answer (a message, a command's output). Null for the rest.
 */
function lineOf(adapter: string, line: string, entry?: (line: unknown, seq: number) => Entry | null): 'answer' | 'error' | 'asked' | null {
  const d = read(line);
  if (!d) return null;
  if (errorIn(adapter, d) !== null) return 'error';
  if (adapter === 'claude') {
    if (d.isMeta || d.isApiErrorMessage || d.isSidechain) return null;
    // Claude Code writes some in its model's place: "No response requested." after a turn cut off and resumed.
    if (d.type === 'assistant') return d.message?.model === '<synthetic>' ? null : 'answer';
    return d.type === 'user' ? 'asked' : null;
  }
  if (adapter === 'codex') {
    const of = d.type === 'response_item' ? d.payload : null;
    if (of?.type === 'message') return of.role === 'assistant' ? 'answer' : of.role === 'user' ? 'asked' : null;
    return /_output$/.test(of?.type ?? '') ? 'asked' : /^reasoning$|_call$/.test(of?.type ?? '') ? 'answer' : null;
  }
  const e = entry?.(d, 0) ?? null;
  return answered(e) ? 'answer' : e?.role === 'user' ? 'asked' : null;
}

/**
 * The usage limits these lines quote, as `limitNotice` labels them: an agent, or you, that words a notice isn't
 * refused by it, nor when a command prints one or it writes one into a file: those stand on its screen too.
 * None where its screen tells its own notice from those.
 */
export function quotedIn(adapter: string, lines: string[], entry?: (line: unknown, seq: number) => Entry | null): string[] {
  if (WORDINGS[adapter]?.own) return [];
  return lines.flatMap((line) => {
    const d = /hit your|out of extra/i.test(line) ? read(line) : null;
    if (!d || errorIn(adapter, d) !== null) return [];
    const at = Date.parse(d.timestamp) || Date.now();
    return noticesIn(adapter, d.message ?? (d.type === 'response_item' ? d.payload : entry?.(d, 0)?.parts.filter((p) => p.type !== 'notice')), at / 1000);
  });
}

/**
 * How an agent stands with its provider by these lines. `answered`: the model has answered since the
 * last error in them, or at all when they have none. `last`: what they end on. `went`: it answered
 * somewhere in them, whatever came after.
 */
export function standing(adapter: string, lines: string[], entry?: (line: unknown, seq: number) => Entry | null): { answered: boolean; last: 'answer' | 'error' | 'asked' | null; went: boolean } {
  const said = lines.flatMap((line) => lineOf(adapter, line, entry) ?? []);
  return { answered: said.findLast((is) => is !== 'asked') === 'answer', last: said.at(-1) ?? null, went: said.includes('answer') };
}

/** What a conversation says of its agent's usage limit: the notice it was refused with last, and when its model said or did something since (epoch seconds, 0 when the line doesn't say). */
export type LimitStanding = { refused: string | null; answered: number | null };

/** How these lines, which follow those behind `was`, leave it. A message to it changes nothing, nor an error that's no usage limit. */
export function limitStanding(adapter: string, lines: string[], was: LimitStanding, entry?: (line: unknown, seq: number) => Entry | null): LimitStanding {
  let now = was;
  for (const line of lines) {
    const is = lineOf(adapter, line, entry);
    if (is !== 'answer' && is !== 'error') continue;
    const at = Date.parse(read(line)?.timestamp) / 1000 || 0;
    if (is === 'answer') now = { ...now, answered: at };
    else {
      const f = classify(errorIn(adapter, read(line))!, at || undefined, adapter);
      if (f.reason === 'rate_limit' && (f.notice || f.resetsAt)) now = { refused: f.notice ?? null, answered: null };
    }
  }
  return now;
}

/**
 * What an agent's own line says of its turn, where it marks that (Claude Code and Codex):
 * - `begins`: one begins, and its message comes next, whatever became of the one before;
 * - `opens`: a message that isn't given during a turn: it opens one;
 * - `goes on`: its words aren't its last;
 * - `ends`: they are, unless a hook has it go on;
 * - `over`: the turn has ended by itself;
 * - `failed`: an error broke it off (a usage limit, a sign-in).
 */
export type TurnMark = 'begins' | 'opens' | 'goes on' | 'ends' | 'over' | 'failed';

export function turnMark(adapter: string, d: any): TurnMark | null {
  if (!d || typeof d !== 'object' || d.isSidechain) return null;
  if (adapter === 'claude') {
    if (d.isApiErrorMessage) return 'failed';
    if (d.type === 'system') return d.subtype === 'turn_duration' ? 'over' : null;
    // What it's given during a turn is an attachment.
    if (d.type === 'user') return 'opens';
    const why = d.type === 'assistant' ? d.message?.stop_reason : null;
    if (why === 'tool_use' || why === 'pause_turn') return 'goes on';
    return why === 'end_turn' || why === 'stop_sequence' || why === 'refusal' ? 'ends' : null;
  }
  if (adapter !== 'codex') return null;
  const p = d.payload;
  if (d.type === 'event_msg') {
    if (p?.type === 'error' || p?.type === 'stream_error') return 'failed';
    if (p?.type === 'task_started') return 'begins';
    // A usage limit ends the turn with its error in this line, and no other says so.
    return p?.type === 'task_complete' ? (p.error ? 'failed' : 'over') : null;
  }
  if (d.type !== 'response_item' || p?.type !== 'message' || p.role !== 'assistant') return null;
  return p.phase === 'commentary' ? 'goes on' : p.phase === 'final_answer' ? 'ends' : null;
}

/** The model said or did something. A message sent to it isn't that, nor a note that it was stopped. */
export function answered(e: Entry | null): boolean {
  return e?.role === 'assistant' && e.parts.some((p) => p.type !== 'notice');
}

/**
 * Transcript lines that show the agent working again after an error: a new turn or its output, for
 * Claude Code and Codex, whose errors are lines too. For the others only its answer, as their feed
 * reads it (`read`): a turn refused without a word leaves your message there and nothing more.
 */
export function progressed(adapter: string, lines: string[], read?: (line: unknown, seq: number) => Entry | null): boolean {
  for (const line of lines) {
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if (adapter === 'claude' && (d?.type === 'assistant' || d?.type === 'user') && !d.isApiErrorMessage && !d.isMeta) return true;
    if (adapter === 'codex' && d?.type === 'response_item') return true;
    if (adapter !== 'claude' && adapter !== 'codex' && read && answered(read(d, 0))) return true;
  }
  return false;
}
