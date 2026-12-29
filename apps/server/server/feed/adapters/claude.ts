// Claude Code: ~/.claude/projects/<encoded-cwd>/<session-id>.jsonl. One line per
// message content block; tool results come back as user lines carrying
// `tool_result` blocks plus a structured `toolUseResult`.
import type { Entry, Part } from '../schema.ts';
import { unwrapMessage } from '../../envelope.ts';
import { imageSrc, ms, parseArgs, smallData, textParts, toolResult } from '../parts.ts';

const COMMAND = /<command-name>([^<]*)<\/command-name>/;
const ARGS = /<command-args>([^<]*)<\/command-args>/;
const STDOUT = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/;

/**
 * Text the harness puts in a user line that no person typed. Anything else is
 * yours and is shown, whatever it starts with: a paste (wrapped in
 * <pasted_content>), "[Image #2] look at this", or "<div> is broken".
 */
const INJECTED = /^<(system-reminder|task-notification|local-command-caveat|local-command-stderr|command-message|user-prompt-submit-hook)\b/;
const PASTED = /<\/?pasted_content\b[^>]*>/g;
/** A message ah typed for a session (server/envelope.ts), whether or not it's signed. */
const MAIL = /^<ah-message\s/;
const PASTE_IN_MAIL = /\n\n<pasted_content\b[^>]*>\n|\n<\/pasted_content\b[^>]*>\n/g;
const BASH_IN = /^<bash-input>([\s\S]*?)<\/bash-input>$/;
const BASH_OUT = /<bash-(stdout|stderr)>([\s\S]*?)<\/bash-\1>/g;

/** What a person typed, or null for text the harness injected into the turn. */
function userText(text: string): Part | null {
  // Of a mail with a picture, what's after the picture is in a paste of its own: its line breaks weren't in the mail.
  const t = (MAIL.test(text.replace(PASTED, '').trimStart()) ? text.replace(PASTE_IN_MAIL, '') : text).replace(PASTED, '').trim();
  if (!t) return null;
  const cmd = t.match(COMMAND);
  if (cmd) return { type: 'text', text: `${cmd[1].trim()} ${t.match(ARGS)?.[1].trim() ?? ''}`.trim() };
  const out = t.match(STDOUT);
  if (out) return out[1].trim() ? { type: 'notice', kind: 'info', text: out[1].trim() } : null;
  // "! cmd" in Claude Code: the command is yours, its output is the shell's.
  const bash = t.match(BASH_IN);
  if (bash) return { type: 'text', text: `! ${bash[1].trim()}` };
  if (t.startsWith('<bash-stdout>') || t.startsWith('<bash-stderr>')) {
    const shown = [...t.matchAll(BASH_OUT)].map((m) => m[2].trim()).filter(Boolean).join('\n');
    return shown ? { type: 'notice', kind: 'info', text: shown } : null;
  }
  if (/^\[Request interrupted by user/.test(t)) return { type: 'notice', kind: 'interrupted', text: 'Interrupted' };
  // The harness's note beside an attached image, and its pre-hook caveat.
  if (INJECTED.test(t) || /^\[Image: source: [^\]]*\]$/.test(t) || t.startsWith('Caveat:')) return null;
  return { type: 'text', text: t };
}

/**
 * What Claude Code says to you between tool calls ("I'm checking the logs now") it writes
 * as a thinking block, labelled `narration` in its signature where its own thinking is
 * labelled `thinking`; the terminal draws it as a message. Read as reasoning, it was left
 * out of the chat: an answer given mid-turn never showed.
 */
function narration(signature: unknown): boolean {
  if (typeof signature !== 'string' || !signature) return false;
  return Buffer.from(signature.slice(0, 64), 'base64').includes('narration');
}

function resultText(content: unknown): { text: string; images: string[] } {
  if (typeof content === 'string') return { text: content, images: [] };
  const texts: string[] = [];
  const images: string[] = [];
  for (const c of Array.isArray(content) ? content : []) {
    if (c?.type === 'text' && typeof c.text === 'string') texts.push(c.text);
    else if (c?.type === 'image') {
      const src = imageSrc(c.source?.media_type, c.source?.data);
      if (src) images.push(src);
    }
  }
  return { text: texts.join('\n'), images };
}

const IMAGE_MARK = /\[Image #\d+\]/g;
const IMAGE_SOURCE = /^\[Image: source: (.+)\]$/;

/**
 * How far putting a mail's paths back goes: the ways tried, and the marks looked at on the way. More
 * than one way only where the mail has a picture's mark in its own words, which its session chose.
 */
const [TRIES, STEPS] = [256, 50_000];

/**
 * The parts of a mail from a session (server/envelope.ts) whose pictures Claude Code took out of the
 * words, with their paths back: `ids` are the numbers of the marks it put there itself (its
 * `imagePasteIds`), `paths` theirs. Null unless ah signed the words that makes: a mark the session
 * wrote, or a path that wasn't there, makes nothing a session's.
 */
function mailWithPaths(parts: Part[], paths: unknown, ids: unknown): Part[] | null {
  const texts = parts.filter((p) => p.type === 'text');
  if (texts.length !== 1 || !MAIL.test(texts[0].text)) return null;
  if (!Array.isArray(paths) || !paths.length || !paths.every((p) => typeof p === 'string' && p)) return null;
  const { text } = texts[0];
  const marks = [...text.matchAll(IMAGE_MARK)];
  const numbers = Array.isArray(ids) ? ids.map((id) => `[Image #${id}]`) : marks.map((m) => m[0]);
  if (numbers.length !== paths.length) return null;
  const written = paths.some((p) => /\s/.test(p)) ? [(p: string) => (/\s/.test(p) ? `'${p}'` : p), (p: string) => p] : [(p: string) => p];
  let [tries, steps] = [0, 0];
  const put = (k: number, from: number, done: string, as: (p: string) => string): string | null => {
    if (k === paths.length) {
      tries++;
      return unwrapMessage(done + text.slice(from)) ? done + text.slice(from) : null;
    }
    for (const m of marks) {
      if (tries >= TRIES || steps++ >= STEPS) return null;
      if (m.index < from || m[0] !== numbers[k]) continue;
      const found = put(k + 1, m.index + m[0].length, done + text.slice(from, m.index) + as(paths[k]), as);
      if (found !== null) return found;
    }
    return null;
  };
  for (const as of written) {
    const whole = put(0, 0, '', as);
    if (whole !== null) return parts.map((p) => (p === texts[0] ? { ...p, text: whole } : p));
  }
  return null;
}

/**
 * A message of yours with a picture Claude Code took out of the words ("[Image #1]") and
 * didn't keep, or a session's mail with one, kept or not: where it came from is on the line
 * after (`withClaudeImageSources`).
 */
export function claudeAwaitsImageSources(e: Entry): boolean {
  if (e.role !== 'user' || e.from) return false;
  const marked = e.parts.filter((p) => p.type === 'text' && /\[Image #\d+\]/.test(p.text));
  return marked.length > 0 && (!e.parts.some((p) => p.type === 'media') || marked.some((p) => p.type === 'text' && MAIL.test(p.text)));
}

/**
 * What Claude Code notes for its model (its environment, its skills), which it writes between the
 * first message of a conversation and where that one's pictures came from: a mail waits past it.
 */
export function claudeBeforeImageSources(e: Entry, line: any): boolean {
  return line?.type === 'attachment' && line.attachment?.type !== 'queued_command' && e.parts.some((p) => p.type === 'text' && MAIL.test(p.text));
}

/**
 * Your message with each picture's path back where you put it. Claude Code swaps a picture's
 * path in what you type for "[Image #1]", and writes the next line as harness text holding
 * only its notes ("[Image: source: /…/photo.png]"), the picture itself not kept in the
 * transcript: the paths go back in for the marks in order, as the uploads they are (a chip
 * and a tile in either client). Null when `line` isn't that. One whose picture was kept stays as
 * it is, but for a mail from a session: `was`, its own line, says which marks are pictures'.
 */
export function withClaudeImageSources(e: Entry, line: any, was?: any): Entry | null {
  if (line?.type !== 'user' || !line.isMeta) return null;
  const content = line.message?.content;
  const blocks: unknown[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
  const notes = blocks.flatMap((b: any) => (b?.type === 'text' && typeof b.text === 'string' ? b.text.split('\n').map((l: string) => l.trim()).filter(Boolean) : [null]));
  const paths = notes.map((n) => n?.match(IMAGE_SOURCE)?.[1].trim());
  if (!paths.length || paths.some((p) => !p)) return null;
  const mail = mailWithPaths(e.parts, paths, was?.imagePasteIds);
  if (mail) return { ...e, parts: mail };
  if (e.parts.some((p) => p.type === 'media')) return null;
  let k = 0;
  const parts = e.parts.map((p): Part => {
    if (p.type !== 'text') return p;
    const text = p.text.replace(IMAGE_MARK, (mark, at: number, all: string) => {
      if (k >= paths.length) return mark;
      const path = paths[k++]!;
      // A path stands apart from what's around it ("[Image #3]push this" came glued).
      const before = at > 0 && !/\s/.test(all[at - 1]) ? ' ' : '';
      const after = at + mark.length < all.length && !/\s/.test(all[at + mark.length]) ? ' ' : '';
      return `${before}${/\s/.test(path) ? `'${path}'` : path}${after}`;
    });
    return text === p.text ? p : { ...p, text };
  });
  return k ? { ...e, parts } : null;
}

/**
 * Where a message of yours hangs in Claude Code's conversation: the line it answers to. Two with
 * the same one are a message and the one that took its place (Claude Code stopped before its first
 * word drops the turn, and what's typed next hangs where it did).
 */
export function claudePromptParent(line: any): string | null {
  return line?.type === 'user' && !line.isMeta && !line.isSidechain && typeof line.parentUuid === 'string' ? line.parentUuid : null;
}

/**
 * The words you added, when a message took the place of one of yours Claude Code dropped
 * unanswered by typing it again ahead of them, a blank line between: what Send Now does with the
 * prompt its stop hands back (server/core.ts). Both were sent once each, so each shows once, the
 * second without the first. Null when `e` isn't that.
 */
export function claudeTypedAgain(was: Entry, e: Entry): Entry | null {
  if (e.role !== 'user' || e.step !== 'message' || was.role !== 'user' || was.parts.length !== 1 || e.parts.length !== 1) return null;
  const [w, p] = [was.parts[0], e.parts[0]];
  if (w.type !== 'text' || p.type !== 'text') return null;
  // The keyboard leaves a space at the end of what it writes: Claude's line loses it, the
  // text typed again keeps it at the join ("…spark \n\nSplit…"), so compare without it.
  const first = w.text.trimEnd();
  if (!first || !p.text.startsWith(first)) return null;
  const join = p.text.slice(first.length).match(/^[^\S\n]*\n\s*\n/);
  if (!join) return null;
  const rest = p.text.slice(first.length + join[0].length).trim();
  return rest ? { ...e, parts: [{ ...p, text: rest }] } : null;
}

export function parseClaudeLine(d: any, seq: number): Entry | null {
  if (!d || typeof d !== 'object' || d.isSidechain) return null;
  return parseClaudeEntry(d, seq);
}

/**
 * A subagent's own transcript (`<session>/subagents/agent-<id>.jsonl`, server/subagents):
 * every line of it is a sidechain line, its first user line the instructions its parent
 * agent gave it.
 */
export function parseClaudeSubagentLine(d: any, seq: number): Entry | null {
  if (!d || typeof d !== 'object') return null;
  return parseClaudeEntry(d, seq);
}

/**
 * Whether a turn is one somebody sent, by what Claude Code records of where it came from, however
 * its words read: a task's notice, another agent's report and a continuation of its own aren't
 * (`origin.kind`), nor what it scheduled (`turnOrigin`). A line that doesn't say, or says something
 * not known here, is taken as sent: what you typed is never hidden on a guess.
 */
const NOT_SENT = new Set(['task_notification', 'scheduled', 'peer', 'auto_continuation']);
function byHand(d: any): boolean {
  if (Array.isArray(d.message?.content) && d.message.content.some((c: any) => c?.type === 'tool_result')) return true;
  const from = d.origin?.kind ?? (d.promptSource === 'system' ? d.turnOrigin : undefined);
  return typeof from !== 'string' || !NOT_SENT.has(from.replaceAll('-', '_'));
}

/** Your words and pictures in a message's content (text, or blocks of it). */
function sentParts(content: unknown): Part[] {
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
  return blocks.flatMap((c: any): Part[] => {
    if (c?.type === 'text' && typeof c.text === 'string') return [userText(c.text)].filter((p) => p !== null);
    if (c?.type !== 'image') return [];
    const src = imageSrc(c.source?.media_type, c.source?.data);
    return [src ? { type: 'media', kind: 'image', src } : { type: 'notice', kind: 'info', text: 'Image attached' }];
  });
}

/** Why Claude Code didn't run a call, in its own record, where that is a no: yours, or its rules' or auto mode's.
 *  One cut short ("interrupted", "cancelled") may have begun, so it isn't here. */
const REFUSED = new Set(['user-rejected', 'permission-rule', 'automode-blocked']);

function parseClaudeEntry(d: any, seq: number): Entry | null {
  const at = ms(d.timestamp);
  const id = typeof d.uuid === 'string' ? d.uuid : String(seq);

  if (d.type === 'system') {
    if (d.subtype === 'compact_boundary') return { seq, id, role: 'system', step: 'observation', at, parts: [{ type: 'notice', kind: 'compacted', text: 'Conversation compacted' }] };
    return null;
  }
  // A message typed while it worked: Claude Code hands it to the model after its next tool call
  // and keeps it as an attachment, not a message of its own. Yours (`origin.kind` "human", none
  // before Claude Code said), not a subagent's report or a task's notice.
  if (d.type === 'attachment') {
    const a = d.attachment;
    if (a?.type !== 'queued_command' || a.commandMode !== 'prompt' || a.isMeta || (a.origin?.kind ?? 'human') !== 'human') return null;
    // With a picture it's blocks, as a message's are.
    const said = sentParts(a.prompt);
    // No note comes after this one: where its pictures came from is in it.
    const parts = mailWithPaths(said, a.inlinedImagePaths, a.imagePasteIds) ?? said;
    return parts.length ? { seq, id, role: 'user', step: 'message', at, parts } : null;
  }
  if (d.type !== 'user' && d.type !== 'assistant') return null;
  if (d.isMeta || d.isCompactSummary || (d.type === 'user' && !byHand(d))) return null;
  const content = d.message?.content;
  const parts: Part[] = [];

  if (d.type === 'assistant') {
    for (const c of Array.isArray(content) ? content : []) {
      if (c?.type === 'text' && typeof c.text === 'string') parts.push(...textParts(c.text));
      else if (c?.type === 'thinking' && typeof c.thinking === 'string' && c.thinking.trim()) {
        parts.push(...(narration(c.signature) ? textParts(c.thinking) : [{ type: 'reasoning' as const, text: c.thinking.trim() }]));
      }
      else if (c?.type === 'tool_use' && typeof c.id === 'string') parts.push({ type: 'tool_call', call: { id: c.id, name: String(c.name ?? 'tool'), args: parseArgs(c.input) } });
    }
    if (!parts.length) return null;
    const step = parts.some((p) => p.type === 'tool_call') ? 'tool_execution' : 'llm_call';
    return { seq, id, role: 'assistant', step, at, parts };
  }

  if (typeof content === 'string') parts.push(...sentParts(content));
  for (const c of Array.isArray(content) ? content : []) {
    if (c?.type !== 'tool_result') parts.push(...sentParts([c]));
    else if (typeof c.tool_use_id === 'string') {
      const { text, images } = resultText(c.content);
      // The file body and the pre-edit original are large and already in the args.
      const data = smallData(d.toolUseResult, ['originalFile', 'file', 'content']);
      parts.push(toolResult(c.tool_use_id, text, c.is_error === true, { ...(c.is_error === true && REFUSED.has(d.toolDenialKind) ? { refused: true as const } : {}), ...(data ? { data } : {}), ...(images.length ? { images } : {}) }));
    }
  }
  if (!parts.length) return null;
  const tool = parts.every((p) => p.type === 'tool_result');
  return { seq, id, role: tool ? 'tool' : 'user', step: tool ? 'observation' : 'message', at, parts };
}
