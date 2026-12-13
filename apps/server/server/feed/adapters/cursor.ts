// Cursor Agent (`cursor-agent`): ~/.cursor/projects/<project-slug>/
// agent-transcripts/<uuid>/<uuid>.jsonl (or flat <uuid>.jsonl). Append-only
// JSONL where each line is { role: 'user' | 'assistant', message: { content } }
// using Anthropic-style content blocks (text, thinking, tool_use, tool_result).
//
// Format status: documented from public Cursor agent-transcripts readers (2026),
// NOT verified against a local Cursor Agent install. Unknown blocks are skipped.
import type { Entry, Part } from '../schema.ts';
import { ms, parseArgs, textParts, toolResult } from '../parts.ts';

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b: any) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : ''))
    .filter(Boolean)
    .join('\n');
}

export function parseCursorLine(d: any, seq: number): Entry | null {
  if (!d || typeof d !== 'object' || typeof d.role !== 'string') return null;
  const msg = d.message && typeof d.message === 'object' ? d.message : d;
  const content = msg.content;
  const at = ms(d.timestamp ?? msg.timestamp);
  const id = typeof d.id === 'string' && d.id ? d.id : String(seq);
  const entry = (role: Entry['role'], step: Entry['step'], parts: Part[]): Entry | null => (parts.length ? { seq, id, role, step, at, parts } : null);

  if (d.role === 'user') {
    if (typeof content === 'string') {
      const text = content.trim();
      return text ? entry('user', 'message', [{ type: 'text', text }]) : null;
    }
    if (!Array.isArray(content)) return null;
    const toolParts: Part[] = [];
    const userParts: Part[] = [];
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        toolParts.push(toolResult(b.tool_use_id, resultText(b.content), b.is_error === true));
      } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        userParts.push({ type: 'text', text: b.text.trim() });
      }
    }
    if (toolParts.length && !userParts.length) return entry('tool', 'observation', toolParts);
    return entry('user', 'message', [...userParts, ...toolParts]);
  }

  if (d.role === 'assistant') {
    if (typeof content === 'string') {
      return content.trim() ? entry('assistant', 'llm_call', textParts(content)) : null;
    }
    if (!Array.isArray(content)) return null;
    const parts: Part[] = [];
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
        parts.push({ type: 'reasoning', text: b.thinking.trim() });
      } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        parts.push(...textParts(b.text));
      } else if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
        parts.push({ type: 'tool_call', call: { id: b.id, name: b.name, args: parseArgs(b.input) } });
      }
    }
    const step = parts.some((p) => p.type === 'tool_call') ? 'tool_execution' : 'llm_call';
    return entry('assistant', step, parts);
  }

  return null;
}
