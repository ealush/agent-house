// GitHub Copilot CLI: ~/.copilot/session-state/<session-id>/events.jsonl (or
// legacy ~/.copilot/session-state/<session-id>.jsonl). Append-only JSONL where
// every line is { type, id, parentId, timestamp, data }.
//
// Format status: documented from GitHub Copilot CLI session-state schema and
// public readers (2026), NOT verified against a local Copilot install. Unknown
// event types are skipped.
import type { Entry, Part } from '../schema.ts';
import { ms, parseArgs, textParts, toolResult } from '../parts.ts';

export function parseCopilotLine(d: any, seq: number): Entry | null {
  if (!d || typeof d !== 'object' || typeof d.type !== 'string') return null;
  const data = d.data && typeof d.data === 'object' ? d.data : {};
  const at = ms(d.timestamp);
  const id = typeof d.id === 'string' && d.id ? d.id : String(seq);
  const entry = (role: Entry['role'], step: Entry['step'], parts: Part[]): Entry | null => (parts.length ? { seq, id, role, step, at, parts } : null);

  switch (d.type) {
    case 'user.message': {
      const text = typeof data.content === 'string' ? data.content.trim() : '';
      return text ? entry('user', 'message', [{ type: 'text', text }]) : null;
    }
    case 'assistant.message': {
      const parts: Part[] = [];
      if (typeof data.reasoningText === 'string' && data.reasoningText.trim()) {
        parts.push({ type: 'reasoning', text: data.reasoningText.trim() });
      }
      if (typeof data.content === 'string' && data.content.trim()) {
        parts.push(...textParts(data.content));
      }
      for (const req of Array.isArray(data.toolRequests) ? data.toolRequests : []) {
        const callId = typeof req?.toolCallId === 'string' ? req.toolCallId : typeof req?.id === 'string' ? req.id : null;
        if (!callId || typeof req?.name !== 'string') continue;
        parts.push({ type: 'tool_call', call: { id: callId, name: req.name, args: parseArgs(req.arguments) } });
      }
      const step = parts.some((p) => p.type === 'tool_call') ? 'tool_execution' : 'llm_call';
      return entry('assistant', step, parts);
    }
    case 'tool.execution_complete': {
      const callId = typeof data.toolCallId === 'string' ? data.toolCallId : null;
      if (!callId) return null;
      const isError = data.success === false || typeof data.error === 'string';
      const raw =
        typeof data.result?.content === 'string'
          ? data.result.content
          : typeof data.result === 'string'
            ? data.result
            : typeof data.error === 'string'
              ? data.error
              : data.error?.message
                ? String(data.error.message)
                : '';
      return entry('tool', 'observation', [toolResult(callId, raw, isError)]);
    }
    case 'session.compaction_complete': {
      return entry('system', 'observation', [{ type: 'notice', kind: 'compacted', text: 'Conversation compacted' }]);
    }
  }
  return null;
}
