// pi coding agent: ~/.pi/agent/sessions/--<encoded-cwd>--/<timestamp>_<uuid>.jsonl.
// Append-only JSONL DAG of session entries ({ type, id, parentId, timestamp,
// message | data }). Line 1 is a `session` header with `id` and `cwd`.
//
// Format status: documented from pi-coding-agent's public JSONL session format
// (2026), NOT verified against a local pi install. Supports both `d.message`
// and `d.data` envelopes and skips unknown record types.
import type { Entry, Part } from '../schema.ts';
import { imageSrc, ms, parseArgs, textParts, toolResult } from '../parts.ts';

function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b: any) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : ''))
    .filter(Boolean)
    .join('\n');
}

export function parsePiLine(d: any, seq: number): Entry | null {
  if (!d || typeof d !== 'object' || typeof d.type !== 'string') return null;
  const at = ms(d.timestamp);
  const id = typeof d.id === 'string' && d.id ? d.id : String(seq);
  const entry = (role: Entry['role'], step: Entry['step'], parts: Part[]): Entry | null => (parts.length ? { seq, id, role, step, at, parts } : null);

  if (d.type === 'compaction') {
    return entry('system', 'observation', [{ type: 'notice', kind: 'compacted', text: 'Conversation compacted' }]);
  }
  if (d.type !== 'message') return null;

  const msg = d.message && typeof d.message === 'object' ? d.message : d.data && typeof d.data === 'object' ? d.data : null;
  if (!msg || typeof msg.role !== 'string') return null;

  if (msg.role === 'user') {
    const parts: Part[] = [];
    if (typeof msg.content === 'string') {
      if (msg.content.trim()) parts.push({ type: 'text', text: msg.content.trim() });
    } else if (Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          parts.push({ type: 'text', text: b.text.trim() });
        } else if (b?.type === 'image') {
          const src = imageSrc(b.mimeType ?? b.media_type, b.data);
          parts.push(src ? { type: 'media', kind: 'image', src } : { type: 'notice', kind: 'info', text: 'Image attached' });
        }
      }
    }
    return entry('user', 'message', parts);
  }

  if (msg.role === 'assistant') {
    const parts: Part[] = [];
    if (typeof msg.content === 'string') {
      if (msg.content.trim()) parts.push(...textParts(msg.content));
    } else if (Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b?.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
          parts.push({ type: 'reasoning', text: b.thinking.trim() });
        } else if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          parts.push(...textParts(b.text));
        } else if ((b?.type === 'toolCall' || b?.type === 'tool_use') && typeof b.id === 'string' && typeof b.name === 'string') {
          parts.push({ type: 'tool_call', call: { id: b.id, name: b.name, args: parseArgs(b.arguments ?? b.input) } });
        }
      }
    }
    const step = parts.some((p) => p.type === 'tool_call') ? 'tool_execution' : 'llm_call';
    return entry('assistant', step, parts);
  }

  if (msg.role === 'toolResult') {
    const callId = typeof msg.toolCallId === 'string' ? msg.toolCallId : typeof msg.tool_use_id === 'string' ? msg.tool_use_id : null;
    if (!callId) return null;
    const raw = typeof msg.result === 'string' ? msg.result : blockText(msg.content);
    return entry('tool', 'observation', [toolResult(callId, raw, msg.isError === true)]);
  }

  return null;
}
