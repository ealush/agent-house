// Mistral Vibe (`vibe`): ~/.vibe/logs/session/<folder>/messages.jsonl (or
// ~/.vibe/logs/sessions/<folder>/messages.jsonl) alongside meta.json.
// Append-only JSONL of serialized LLMMessage records (role: user | assistant |
// tool, content, reasoningContent / reasoning_content, toolCalls / tool_calls,
// toolCallId / tool_call_id).
//
// Format status: documented from Mistral Vibe open-source session logger (2026),
// NOT verified against a local Vibe install. Accepts both camelCase and
// snake_case wire field names; skips system messages and unknown records.
import type { Entry, Part } from '../schema.ts';
import { ms, parseArgs, textParts, toolResult } from '../parts.ts';

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b: any) => (typeof b?.text === 'string' ? b.text : ''))
    .filter(Boolean)
    .join('\n');
}

export function parseVibeLine(d: any, seq: number): Entry | null {
  if (!d || typeof d !== 'object' || typeof d.role !== 'string') return null;
  if (d.role === 'system') return null;
  const at = ms(d.timestamp ?? d.createdAt ?? d.created_at);
  const id = typeof d.id === 'string' && d.id ? d.id : String(seq);
  const entry = (role: Entry['role'], step: Entry['step'], parts: Part[]): Entry | null => (parts.length ? { seq, id, role, step, at, parts } : null);

  if (d.role === 'user') {
    const text = textOf(d.content).trim();
    return text ? entry('user', 'message', [{ type: 'text', text }]) : null;
  }

  if (d.role === 'assistant') {
    const parts: Part[] = [];
    const reasoning = d.reasoningContent ?? d.reasoning_content ?? d.thinking;
    if (typeof reasoning === 'string' && reasoning.trim()) {
      parts.push({ type: 'reasoning', text: reasoning.trim() });
    }
    const text = textOf(d.content);
    if (text.trim()) parts.push(...textParts(text));
    const calls = Array.isArray(d.toolCalls) ? d.toolCalls : Array.isArray(d.tool_calls) ? d.tool_calls : [];
    for (const c of calls) {
      const cid = typeof c?.id === 'string' ? c.id : null;
      const fn = c?.function && typeof c.function === 'object' ? c.function : c;
      const name = typeof fn?.name === 'string' ? fn.name : null;
      if (!cid || !name) continue;
      parts.push({ type: 'tool_call', call: { id: cid, name, args: parseArgs(fn.arguments) } });
    }
    const step = parts.some((p) => p.type === 'tool_call') ? 'tool_execution' : 'llm_call';
    return entry('assistant', step, parts);
  }

  if (d.role === 'tool') {
    const cid = typeof d.toolCallId === 'string' ? d.toolCallId : typeof d.tool_call_id === 'string' ? d.tool_call_id : null;
    if (!cid) return null;
    const text = textOf(d.content);
    return entry('tool', 'observation', [toolResult(cid, text, d.isError === true || d.is_error === true || /^Error\b/.test(text.trim()))]);
  }

  return null;
}
