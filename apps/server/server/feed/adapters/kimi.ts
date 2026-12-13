// Kimi Code CLI (Moonshot AI): ~/.kimi-code/sessions/<workDirKey>/<sessionId>/
// agents/main/wire.jsonl. Append-only JSONL event stream (the "Wire" protocol)
// with sibling state.json for session metadata.
//
// Format status: documented from Kimi CLI wire protocol docs and public readers
// (2026), NOT verified against a local wire.jsonl corpus. Tolerates both nested
// wire envelopes (`type`/`event` + `payload`/`data`) and flat event objects;
// unknown event types are skipped.
import type { Entry, Part } from '../schema.ts';
import { ms, parseArgs, textParts, toolResult } from '../parts.ts';

function partsFrom(raw: unknown): Part[] {
  if (typeof raw === 'string') return raw.trim() ? textParts(raw) : [];
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const out: Part[] = [];
  for (const b of list) {
    if (!b || typeof b !== 'object') continue;
    const t = b.type;
    if ((t === 'think' || t === 'thinking' || t === 'reasoning') && typeof (b.think ?? b.thinking ?? b.text) === 'string') {
      const text = String(b.think ?? b.thinking ?? b.text).trim();
      if (text) out.push({ type: 'reasoning', text });
    } else if (t === 'text' && typeof b.text === 'string' && b.text.trim()) {
      out.push(...textParts(b.text));
    } else if ((t === 'tool_call' || t === 'toolCall' || t === 'tool_use') && typeof b.id === 'string' && typeof b.name === 'string') {
      out.push({ type: 'tool_call', call: { id: b.id, name: b.name, args: parseArgs(b.arguments ?? b.input ?? b.args) } });
    }
  }
  return out;
}

export function parseKimiLine(d: any, seq: number): Entry | null {
  if (!d || typeof d !== 'object') return null;
  const kind = typeof d.type === 'string' ? d.type : typeof d.event === 'string' ? d.event : '';
  if (!kind) return null;
  const p = d.payload && typeof d.payload === 'object' ? d.payload : d.data && typeof d.data === 'object' ? d.data : d;
  const at = ms(d.timestamp ?? p.timestamp);
  const id = typeof d.id === 'string' && d.id ? d.id : String(seq);
  const entry = (role: Entry['role'], step: Entry['step'], parts: Part[]): Entry | null => (parts.length ? { seq, id, role, step, at, parts } : null);

  if (kind === 'turn.prompt') {
    if (p.origin?.kind && p.origin.kind !== 'user') return null;
    const text = typeof p.text === 'string' ? p.text : typeof p.prompt === 'string' ? p.prompt : typeof p.content === 'string' ? p.content : '';
    return text.trim() ? entry('user', 'message', [{ type: 'text', text: text.trim() }]) : null;
  }

  if (kind === 'context.append_message') {
    const msg = p.message && typeof p.message === 'object' ? p.message : p;
    if (msg.role === 'user') {
      const text = typeof msg.content === 'string' ? msg.content.trim() : '';
      return text ? entry('user', 'message', [{ type: 'text', text }]) : null;
    }
    if (msg.role === 'assistant') {
      const parts = partsFrom(msg.content);
      for (const c of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
        const cid = typeof c?.id === 'string' ? c.id : null;
        const name = typeof c?.function?.name === 'string' ? c.function.name : typeof c?.name === 'string' ? c.name : null;
        if (!cid || !name) continue;
        parts.push({ type: 'tool_call', call: { id: cid, name, args: parseArgs(c.function?.arguments ?? c.arguments) } });
      }
      const step = parts.some((x) => x.type === 'tool_call') ? 'tool_execution' : 'llm_call';
      return entry('assistant', step, parts);
    }
    if (msg.role === 'tool' && typeof msg.tool_call_id === 'string') {
      const text = typeof msg.content === 'string' ? msg.content : '';
      return entry('tool', 'observation', [toolResult(msg.tool_call_id, text, msg.is_error === true)]);
    }
    return null;
  }

  if (kind === 'context.append_loop_event') {
    const content = p.content && typeof p.content === 'object' ? p.content : p;
    if (content.tool_result || content.type === 'tool_result') {
      const r = content.tool_result ?? content;
      const callId = typeof r.tool_call_id === 'string' ? r.tool_call_id : typeof r.id === 'string' ? r.id : null;
      if (!callId) return null;
      const text = typeof r.output === 'string' ? r.output : typeof r.content === 'string' ? r.content : typeof r.text === 'string' ? r.text : '';
      return entry('tool', 'observation', [toolResult(callId, text, r.is_error === true || r.status === 'error')]);
    }
    const parts = partsFrom(content.part ?? content.parts ?? content);
    const step = parts.some((x) => x.type === 'tool_call') ? 'tool_execution' : 'llm_call';
    return entry('assistant', step, parts);
  }

  return null;
}
