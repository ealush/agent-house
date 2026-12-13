// Goose (Block / AAIF): ~/.local/share/goose/sessions/sessions.db (XDG_DATA_HOME
// honored). One SQLite database holds `sessions` (id, working_dir, name,
// description, model_config_json, updated_at) and `messages` (id, session_id,
// role, content_json, created_timestamp). Like opencode and Hermes, this is a
// document loader opened read-only per poll and never held.
//
// Format status: documented from Goose's public SQLite schema (v1.10+), NOT
// verified against a local Goose install. Unknown content blocks are skipped.
import type { Entry, Part } from '../schema.ts';
import { ms, parseArgs, textParts, toolResult } from '../parts.ts';

export type GooseRow = {
  id: number;
  message_id: string | null;
  role: string;
  content_json: string;
  created_timestamp: number;
};

function json(text: string | null): any {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function outputText(output: unknown): string {
  if (typeof output === 'string') return output;
  if (!Array.isArray(output)) return '';
  return output
    .map((p: any) => (typeof p?.text === 'string' ? p.text : typeof p?.content === 'string' ? p.content : ''))
    .filter(Boolean)
    .join('\n');
}

export function gooseEntries(rows: GooseRow[]): Entry[] {
  const out: Entry[] = [];
  for (const row of rows) {
    const blocks = json(row.content_json);
    if (!Array.isArray(blocks)) continue;
    const at = row.created_timestamp > 1e12 ? row.created_timestamp : Math.round(row.created_timestamp * 1000) || ms(row.created_timestamp);
    const id = row.message_id || String(row.id);
    const parts: Part[] = [];
    let hasToolResult = false;

    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        if (row.role === 'user') parts.push({ type: 'text', text: b.text.trim() });
        else parts.push(...textParts(b.text));
      } else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
        parts.push({ type: 'reasoning', text: b.thinking.trim() });
      } else if (b.type === 'toolRequest' && typeof b.id === 'string') {
        const val = b.toolCall?.value ?? b.toolCall ?? {};
        if (typeof val.name === 'string') {
          parts.push({ type: 'tool_call', call: { id: b.id, name: val.name, args: parseArgs(val.arguments) } });
        }
      } else if (b.type === 'toolResponse' && typeof b.id === 'string') {
        hasToolResult = true;
        const res = b.toolResult ?? {};
        const isError = res.status === 'error' || res.isError === true || typeof res.error === 'string';
        const raw =
          typeof res.error === 'string'
            ? res.error
            : outputText(res.output ?? res.value?.content ?? res.content);
        parts.push(toolResult(b.id, raw, isError));
      }
    }

    if (!parts.length) continue;
    const onlyResults = hasToolResult && parts.every((p) => p.type === 'tool_result');
    const role: Entry['role'] = onlyResults ? 'tool' : row.role === 'user' ? 'user' : 'assistant';
    const step: Entry['step'] = onlyResults
      ? 'observation'
      : parts.some((p) => p.type === 'tool_call')
        ? 'tool_execution'
        : role === 'user'
          ? 'message'
          : 'llm_call';
    out.push({ seq: row.id, id, role, step, at, parts });
  }
  return out;
}

/** Document loader registered in DOC_ADAPTERS; `source` is "<db path>#<session id>". */
export async function loadGoose(source: string): Promise<Entry[] | null> {
  const hash = source.lastIndexOf('#');
  if (hash < 0) return null;
  const dbPath = source.slice(0, hash);
  const sessionId = source.slice(hash + 1);
  const { DatabaseSync } = (await import('node:sqlite')) as any;
  let db: any;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
  try {
    const rows = db
      .prepare('SELECT id, message_id, role, content_json, created_timestamp FROM messages WHERE session_id = ? ORDER BY id')
      .all(sessionId) as GooseRow[];
    return gooseEntries(rows);
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {}
  }
}
