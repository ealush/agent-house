// Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. `response_item` lines are
// what the model saw and said; `event_msg` lines mostly duplicate them for the TUI,
// so only the few that add something (an aborted turn) are read.
import type { Entry, Part } from '../schema.ts';
import { imageSrc, ms, parseArgs, textParts, toolResult } from '../parts.ts';

function texts(content: unknown, kind: 'input_text' | 'output_text'): string[] {
  if (typeof content === 'string') return [content];
  return (Array.isArray(content) ? content : []).filter((c) => c?.type === kind && typeof c.text === 'string').map((c) => c.text);
}

/** Blocks the harness adds to a user turn that no person typed. */
const INJECTED = /^<(environment_context|codex_internal_context)\b/;

/** A user's answer to an asked question arrives wrapped with its question. */
const QUESTION_REPLY = /^<send_user_message_question_reply>([\s\S]*?)<\/send_user_message_question_reply>$/;

/** The answers out of a question-reply wrapper, or null when it holds none. */
function questionReply(text: string): string | null {
  const m = text.match(QUESTION_REPLY);
  if (!m) return null;
  try {
    const items = JSON.parse(m[1].trim());
    const answers = (Array.isArray(items) ? items : [items])
      .map((i) => (i && typeof i.answer === 'string' ? i.answer.trim() : ''))
      .filter(Boolean);
    if (answers.length) return answers.join('\n');
  } catch {}
  return m[1].trim() || null;
}

/** A string literal of a script at `from`: what it says, or null when it isn't one whole string. */
function literal(script: string, from: number): string | null {
  const m = script.slice(from).match(/^(?:String\.raw)?("(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|`(?:[^`\\]|\\[\s\S])*`)\s*(?=[,})\]\n]|$)/);
  if (!m) return null;
  const raw = m[1].slice(1, -1);
  if (m[0].startsWith('String.raw')) return raw;
  if (m[1][0] === '`' && /(^|[^\\])\$\{/.test(raw)) return null; // made at run time
  return raw.replace(/\\(u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|\r?\n|[\s\S])/g, (_, all: string, long?: string, four?: string, two?: string) => {
    const hex = long ?? four ?? two;
    if (hex) return String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff));
    if (/^\r?\n$/.test(all)) return '';
    return ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' } as Record<string, string>)[all] ?? all;
  });
}

/** A property's string in a script's object: `cmd:"…"`, `"cmd":"…"`. */
function property(script: string, name: string): string | null {
  const m = new RegExp(`[{,]\\s*["']?${name}["']?\\s*:\\s*`).exec(script);
  return m ? literal(script, m.index + m[0].length) : null;
}

/**
 * Codex calls its tools from a script (`exec`): `text(await tools.exec_command({cmd:"git status"}))`.
 * The call is what the script runs: its commands, a patch, one tool. The script stays in `input`, and is
 * all there is when what it runs can't be read from it.
 */
function scripted(script: string): { name: string; args: Record<string, unknown> } {
  const args = parseArgs(script);
  const found = [...script.matchAll(/\btools\.(\w+)\(/g)];
  const runs = found.map((m, i) => ({ tool: m[1], at: m.index + m[0].length, text: script.slice(m.index + m[0].length, found[i + 1]?.index) }));
  const commands = runs.filter((r) => r.tool === 'exec_command');
  if (commands.length) {
    const read = commands.map((r) => property(r.text, 'cmd'));
    if (read.some((c) => !c)) return { name: 'exec', args };
    const why = commands.map((r) => property(r.text, 'justification')).find(Boolean);
    return { name: 'exec', args: { ...args, ...parseArgs({ command: read.join('\n'), ...(read.length > 1 ? { commands: read.length } : {}), ...(why ? { description: why } : {}) }) } };
  }
  const only = runs.length === 1 ? runs[0] : null;
  if (only?.tool === 'apply_patch') {
    const patch = literal(script, only.at);
    if (patch) return { name: 'apply_patch', args: parseArgs({ input: patch }) };
  }
  // Nothing typed: a look at what a command still running has printed.
  if (runs.length && runs.every((r) => r.tool === 'write_stdin' && property(r.text, 'chars') === '')) return { name: 'wait', args };
  if (only && only.tool !== 'write_stdin') return { name: only.tool, args };
  return { name: 'exec', args };
}

/** What a script printed for one of its calls: the command's own output, and how it ended. */
function printed(text: string): { text: string; failed: boolean } {
  if (!text.startsWith('{')) return { text, failed: false };
  try {
    const v = JSON.parse(text);
    const r = v?.status === 'fulfilled' ? v.value : v;
    if (v?.status === 'rejected') return { text: typeof v.reason === 'string' ? v.reason : JSON.stringify(v.reason ?? 'Failed'), failed: true };
    if (r && typeof r.output === 'string') return { text: r.output, failed: typeof r.exit_code === 'number' && r.exit_code !== 0 };
  } catch {}
  return { text, failed: false };
}

const SCRIPT = /^Script (completed|failed|running with cell ID (\S+))\nWall time [\d.]+ seconds\nOutput:\n?/;

/** Which script each `running` result is of, by the ids the results were made with (codexWaits). */
const cells = new WeakMap<object, string>();

/**
 * A script that takes long hands back a cell, and the agent calls `wait` on it until it ends. Those
 * calls are no work of their own: they go, and what each brings joins the command's own result.
 */
export function codexWaits(): (e: Entry) => Entry | null {
  const running = new Map<string, { callId: string; text: string }>();
  const waits = new Map<string, string>();
  return (e) => {
    const part = e.parts.length === 1 ? e.parts[0] : null;
    if (part?.type === 'tool_call' && part.call.name === 'wait') {
      const cell = String(part.call.args.cell_id ?? '');
      if (!running.has(cell)) return e;
      waits.set(part.call.id, cell);
      return null;
    }
    if (part?.type !== 'tool_result') return e;
    const waited = waits.get(part.result.callId);
    waits.delete(part.result.callId);
    const was = waited === undefined ? undefined : running.get(waited);
    const callId = was?.callId ?? part.result.callId;
    const joined = toolResult(callId, [was?.text, part.result.text].filter(Boolean).join('\n'), part.result.isError) as Extract<Part, { type: 'tool_result' }>;
    const cell = cells.get(part.result);
    if (waited !== undefined && cell !== waited) running.delete(waited);
    if (cell !== undefined) running.set(cell, { callId, text: joined.result.text });
    if (!was) return e;
    return { ...e, parts: [{ ...part, result: { ...part.result, ...joined.result } }] };
  };
}

/** A patch it couldn't make, or that was refused: it says so in these words, and gives no exit code (Codex 0.179). */
const UNMADE = /^(?:apply_patch verification failed|patch rejected)\b/;

/** Codex wraps shell output as JSON `{output, metadata: {exit_code}}`, or plain text. */
function output(raw: unknown): { text: string; isError: boolean; data?: Record<string, unknown>; images: string[]; cell?: string } {
  if (Array.isArray(raw)) {
    const images = raw.filter((c) => c?.type === 'input_image').map((c) => (typeof c.image_url === 'string' && c.image_url.startsWith('data:image/') ? c.image_url : null)).filter(Boolean) as string[];
    const said = texts(raw, 'input_text');
    const head = said[0]?.match(SCRIPT);
    if (!head) return { text: said.join('\n'), isError: UNMADE.test(said[0] ?? ''), images };
    const each = [said[0].slice(head[0].length), ...said.slice(1)].filter(Boolean).map(printed);
    return { text: each.map((r) => r.text).join('\n'), isError: head[1] === 'failed' || each.some((r) => r.failed || UNMADE.test(r.text)), images, ...(head[2] ? { cell: head[2] } : {}) };
  }
  const text = typeof raw === 'string' ? raw : '';
  try {
    const v = JSON.parse(text);
    if (v && typeof v.output === 'string') {
      const exit = v.metadata?.exit_code;
      return { text: v.output, isError: typeof exit === 'number' && exit !== 0, data: v.metadata && typeof v.metadata === 'object' ? v.metadata : undefined, images: [] };
    }
  } catch {}
  const exit = text.match(/^Exit code: (\d+)/m);
  return { text, isError: (!!exit && exit[1] !== '0') || UNMADE.test(text), images: [] };
}

export function parseCodexLine(d: any, seq: number): Entry | null {
  if (!d || typeof d !== 'object') return null;
  const at = ms(d.timestamp);
  const p = d.payload ?? {};
  const id = typeof p.id === 'string' ? p.id : String(seq);
  const entry = (role: Entry['role'], step: Entry['step'], parts: Part[]): Entry | null => (parts.length ? { seq, id, role, step, at, parts } : null);

  if (d.type === 'compacted') return entry('system', 'observation', [{ type: 'notice', kind: 'compacted', text: 'Conversation compacted' }]);
  if (d.type === 'event_msg' && p.type === 'turn_aborted') return entry('system', 'observation', [{ type: 'notice', kind: 'interrupted', text: 'Interrupted' }]);
  if (d.type !== 'response_item') return null;

  switch (p.type) {
    case 'message': {
      if (p.role === 'assistant') return entry('assistant', 'llm_call', texts(p.content, 'output_text').flatMap(textParts));
      if (p.role !== 'user') return null; // developer/system instructions
      const parts: Part[] = [];
      // The harness's own context (<environment_context>, <codex_internal_context>,
      // the <image> wrappers around an attached picture, the AGENTS.md repo
      // instructions) is hidden. Anything else is yours and is shown, whatever
      // it starts with: image wrappers are stripped inline so a caption beside
      // them stays.
      for (const t of texts(p.content, 'input_text')) {
        const s = t.trim();
        if (!s || INJECTED.test(s) || s.startsWith('# AGENTS.md instructions for')) continue;
        // A wrapped answer shows as what the person answered.
        const reply = questionReply(s);
        if (reply !== null) {
          parts.push({ type: 'text', text: reply });
          continue;
        }
        const shown = s.replace(/<image\b[^>]*>|<\/image>/g, '').trim();
        if (shown) parts.push({ type: 'text', text: shown });
      }
      for (const c of Array.isArray(p.content) ? p.content : []) {
        if (c?.type === 'input_image' && typeof c.image_url === 'string') {
          const m = c.image_url.match(/^data:(image\/[\w.+-]+);base64,(.*)$/);
          const src = m && imageSrc(m[1], m[2]);
          if (src) parts.push({ type: 'media', kind: 'image', src });
        }
      }
      return entry('user', 'message', parts);
    }
    case 'reasoning': {
      const summary = (Array.isArray(p.summary) ? p.summary : []).map((s: any) => s?.text).filter((s: unknown) => typeof s === 'string' && s.trim());
      const content = (Array.isArray(p.content) ? p.content : []).map((s: any) => s?.text).filter((s: unknown) => typeof s === 'string' && s.trim());
      const text = (summary.length ? summary : content).join('\n\n').trim();
      return text ? entry('assistant', 'llm_call', [{ type: 'reasoning', text }]) : null;
    }
    case 'function_call':
    case 'custom_tool_call': {
      if (typeof p.call_id !== 'string') return null;
      const name = String(p.name ?? 'tool');
      const call = name === 'exec' && typeof p.input === 'string' ? scripted(p.input) : { name, args: parseArgs(p.type === 'function_call' ? p.arguments : p.input) };
      return entry('assistant', 'tool_execution', [{ type: 'tool_call', call: { id: p.call_id, ...call } }]);
    }
    case 'local_shell_call': {
      if (typeof p.call_id !== 'string') return null;
      const command = Array.isArray(p.action?.command) ? p.action.command.join(' ') : '';
      return entry('assistant', 'tool_execution', [{ type: 'tool_call', call: { id: p.call_id, name: 'shell', args: { command } } }]);
    }
    case 'web_search_call': {
      const callId = typeof p.id === 'string' ? p.id : `search-${seq}`;
      const query = typeof p.action?.query === 'string' ? p.action.query : '';
      return entry('assistant', 'tool_execution', [
        { type: 'tool_call', call: { id: callId, name: 'web_search', args: { query } } },
        toolResult(callId, '', p.status === 'failed'),
      ]);
    }
    case 'function_call_output':
    case 'custom_tool_call_output':
    case 'local_shell_call_output': {
      if (typeof p.call_id !== 'string') return null;
      const o = output(p.output);
      const part = toolResult(p.call_id, o.text, o.isError, { ...(o.data ? { data: o.data } : {}), ...(o.images.length ? { images: o.images } : {}), ...(o.cell ? { running: true } : {}) });
      if (o.cell && part.type === 'tool_result') cells.set(part.result, o.cell);
      return entry('tool', 'observation', [part]);
    }
  }
  return null;
}
