// What an agent's own words say went wrong (docs/spec/13-conductor.md, CND-5). Pure:
// the text a harness wrote (an API error line in its transcript, a notice on its
// screen) in, a reason and any retry hint out. Unknown text is `unknown`, never
// guessed into something recoverable.
import type { Entry } from '../feed/schema.ts';
import { limitNotice } from '../limitWords.ts';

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

/** `at`: when it was said (epoch seconds), when that's known: "resets 3pm" is a time only from then. */
export function classify(text: string, at?: number): Finding {
  const t = text.slice(0, 4000);
  if (CREDENTIALS.test(t) && !RATE.test(t)) return { reason: 'credentials', retryable: false, text: t };
  if (RATE.test(t)) {
    const said = limitNotice(t, at ?? Date.now() / 1000);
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
  if (adapter === 'codex' && d?.type === 'event_msg' && (d.payload?.type === 'error' || d.payload?.type === 'stream_error') && typeof d.payload?.message === 'string') return d.payload.message;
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

/** What stands in a conversation as yours and was never sent to the model: a command, its output, the harness's own notes. */
const UNSENT = /^\s*(?:<(?:command-|local-command-|bash-|user_shell_command|environment_context)|# AGENTS\.md instructions)/;
/** You ended its turn: what you had asked wasn't refused. */
const STOPPED = /^\s*(?:\[Request interrupted by user|<turn_aborted>)/;
const wordsIn = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join(' ') : '';
function askedBy(content: unknown): 'asked' | 'stopped' | null {
  const said = wordsIn(content);
  return STOPPED.test(said) ? 'stopped' : UNSENT.test(said) ? null : 'asked';
}

/**
 * What a transcript line is, between an agent and its provider: the model's own word or work, an error
 * in place of it, something for it to answer (a message, a tool's output), or you ending its turn. Null for the rest.
 */
function lineOf(adapter: string, line: string, entry?: (line: unknown, seq: number) => Entry | null): 'answer' | 'error' | 'asked' | 'stopped' | null {
  const d = read(line);
  if (!d) return null;
  if (errorIn(adapter, d) !== null) return 'error';
  if (adapter === 'claude') return d.isMeta || d.isApiErrorMessage ? null : d.type === 'assistant' ? 'answer' : d.type === 'user' ? askedBy(d.message?.content) : null;
  if (adapter === 'codex') {
    const of = d.type === 'response_item' ? d.payload : null;
    if (of?.type === 'message') return of.role === 'assistant' ? 'answer' : of.role === 'user' ? askedBy(of.content) : null;
    return /_output$/.test(of?.type ?? '') ? 'asked' : /^reasoning$|_call$/.test(of?.type ?? '') ? 'answer' : null;
  }
  const e = entry?.(d, 0) ?? null;
  return answered(e) ? 'answer' : e?.role === 'user' ? 'asked' : null;
}

/** The usage limits these lines quote, as `limitNotice` labels them: an agent, or you, that words a notice isn't refused by it. */
export function quotedIn(adapter: string, lines: string[], entry?: (line: unknown, seq: number) => Entry | null): string[] {
  return lines.flatMap((line) => {
    const d = /hit your/i.test(line) ? read(line) : null;
    if (!d || errorIn(adapter, d) !== null) return [];
    const at = Date.parse(d.timestamp) || Date.now();
    const said = wordsIn((d.message ?? d.payload)?.content) || (entry?.(d, 0)?.parts ?? []).map((p) => (p.type === 'text' ? p.text : '')).join(' ');
    return limitNotice(said, at / 1000)?.label ?? [];
  });
}

/**
 * How an agent stands with its provider by these lines. `answered`: the model has answered since the
 * last error in them, or at all when they have none. `last`: what they end on.
 */
export function standing(adapter: string, lines: string[], entry?: (line: unknown, seq: number) => Entry | null): { answered: boolean; last: ReturnType<typeof lineOf> } {
  let last: ReturnType<typeof lineOf> = null;
  for (const line of lines.toReversed()) {
    const is = lineOf(adapter, line, entry);
    last ??= is;
    if (is === 'answer' || is === 'error') return { answered: is === 'answer', last };
  }
  return { answered: false, last };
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
