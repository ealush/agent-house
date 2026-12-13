// Factory Droid (`droid`): ~/.factory/sessions/<encoded-cwd>/<uuid>.jsonl
// with sibling <uuid>.settings.json sidecar. Append-only JSONL starting with a
// session header line ({ sessionId, title, cwd, createdAt }) followed by typed
// turn events (prompt, response, tool_call, tool_result, compaction) or
// message-shaped records.
//
// Format status: documented from public Factory Droid session readers (2026),
// NOT verified against a local Droid install. Unknown event types are skipped.
import type { Entry, Part } from '../schema.ts';
import { ms, parseArgs, textParts, toolResult } from '../parts.ts';

function extractText(val: unknown): string {
  if (typeof val === 'string') return val;
  if (!Array.isArray(val)) return '';
  return val
    .map((b: any) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : typeof b === 'string' ? b : ''))
    .filter(Boolean)
    .join('\n');
}

export function parseDroidLine(d: any, seq: number): Entry | null {
  if (!d || typeof d !== 'object') return null;
  const at = ms(d.timestamp ?? d.createdAt);
  const id = typeof d.id === 'string' && d.id ? d.id : String(seq);
  const entry = (role: Entry['role'], step: Entry['step'], parts: Part[]): Entry | null => (parts.length ? { seq, id, role, step, at, parts } : null);

  switch (d.type) {
    case 'prompt': {
      const text = extractText(d.content ?? d.message?.content ?? d.text).trim();
      return text ? entry('user', 'message', [{ type: 'text', text }]) : null;
    }
    case 'response': {
      const parts: Part[] = [];
      const thinking = typeof d.thinking === 'string' ? d.thinking : typeof d.reasoning === 'string' ? d.reasoning : '';
      if (thinking.trim()) parts.push({ type: 'reasoning', text: thinking.trim() });
      const text = extractText(d.content ?? d.message?.content ?? d.text);
      if (text.trim()) parts.push(...textParts(text));
      for (const c of Array.isArray(d.toolCalls) ? d.toolCalls : Array.isArray(d.tool_calls) ? d.tool_calls : []) {
        const cid = typeof c?.id === 'string' ? c.id : typeof c?.callId === 'string' ? c.callId : null;
        const name = typeof c?.name === 'string' ? c.name : typeof c?.function?.name === 'string' ? c.function.name : null;
        if (!cid || !name) continue;
        parts.push({ type: 'tool_call', call: { id: cid, name, args: parseArgs(c.arguments ?? c.input ?? c.function?.arguments) } });
      }
      const step = parts.some((p) => p.type === 'tool_call') ? 'tool_execution' : 'llm_call';
      return entry('assistant', step, parts);
    }
    case 'tool_call': {
      const cid = typeof d.callId === 'string' ? d.callId : typeof d.id === 'string' ? d.id : `droid-${seq}`;
      const name = typeof d.name === 'string' ? d.name : typeof d.tool === 'string' ? d.tool : null;
      if (!name) return null;
      return entry('assistant', 'tool_execution', [{ type: 'tool_call', call: { id: cid, name, args: parseArgs(d.arguments ?? d.input ?? d.args) } }]);
    }
    case 'tool_result': {
      const cid = typeof d.toolCallId === 'string' ? d.toolCallId : typeof d.callId === 'string' ? d.callId : typeof d.tool_call_id === 'string' ? d.tool_call_id : null;
      if (!cid) return null;
      const text = extractText(d.output ?? d.content ?? d.result);
      return entry('tool', 'observation', [toolResult(cid, text, d.isError === true || d.is_error === true || d.status === 'error')]);
    }
    case 'compaction': {
      return entry('system', 'observation', [{ type: 'notice', kind: 'compacted', text: 'Conversation compacted' }]);
    }
  }
  return null;
}
