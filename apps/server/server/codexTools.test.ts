// What Codex runs, out of the script it wraps it in (server/feed/adapters/codex.ts): the command as
// a command, its output without the wrapper, and one call for one command however often the agent
// had to wait for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ADAPTERS, JOINS, TranscriptFeed } from './feed/feed.ts';
import type { ToolCall, ToolResult } from './feed/schema.ts';

const START = Date.parse('2026-01-01T10:00:00Z');
type Line = { at: number; payload: object };
const exec = (at: number, id: string, input: string): Line => ({ at, payload: { type: 'custom_tool_call', name: 'exec', call_id: id, input } });
const wait = (at: number, id: string, cell: string): Line => ({ at, payload: { type: 'function_call', name: 'wait', call_id: id, arguments: JSON.stringify({ cell_id: cell, yield_time_ms: 10000 }) } });
const out = (at: number, id: string, head: string, ...texts: string[]): Line => ({
  at,
  payload: { type: id.startsWith('w') ? 'function_call_output' : 'custom_tool_call_output', call_id: id, output: [`${head}\nWall time 1.0 seconds\nOutput:\n`, ...texts].map((text) => ({ type: 'input_text', text })) },
});

async function read(lines: Line[]): Promise<{ calls: ToolCall[]; results: Record<string, ToolResult> }> {
  const dir = mkdtempSync(join(tmpdir(), 'ah-codex-'));
  try {
    const file = join(dir, 'rollout.jsonl');
    writeFileSync(file, lines.map((l) => JSON.stringify({ timestamp: new Date(START + l.at * 1000).toISOString(), type: 'response_item', payload: l.payload })).join('\n') + '\n');
    const feed = new TranscriptFeed(file, ADAPTERS.codex, 0, undefined, undefined, JOINS.codex);
    await feed.update();
    const parts = feed.entries.flatMap((e) => e.parts);
    return { calls: parts.flatMap((p) => (p.type === 'tool_call' ? [p.call] : [])), results: Object.fromEntries(parts.flatMap((p) => (p.type === 'tool_result' ? [[p.result.callId, p.result]] : []))) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a wrapped command reads as the command, why it was asked for, and what it printed; the script is kept', async () => {
  const script = `text(await tools.exec_command({cmd:"xcrun simctl list \\"runtimes\\"",sandbox_permissions:"require_escalated",justification:"Read the simulators installed?",workdir:"/w"}))`;
  const { calls, results } = await read([exec(0, 'c1', script), out(6, 'c1', 'Script completed', '{"chunk_id":"1","wall_time_seconds":5.2,"exit_code":0,"output":"iOS 27.0\\n"}')]);
  assert.deepEqual(calls, [{ id: 'c1', name: 'exec', args: { input: script, command: 'xcrun simctl list "runtimes"', description: 'Read the simulators installed?' } }]);
  assert.equal(results.c1.text, 'iOS 27.0\n');
  assert.equal(results.c1.isError, false);
  assert.equal(results.c1.ms, 6000);
});

test('several commands in one script are that many, each output in turn; one that failed says so', async () => {
  const { calls, results } = await read([
    exec(0, 'c1', "const r=await Promise.allSettled([tools.exec_command({cmd:'git status'}),tools.exec_command({\"cmd\":`ls -la`})]); for(const x of r)text(x)"),
    out(1, 'c1', 'Script completed', '{"status":"fulfilled","value":{"exit_code":0,"output":"clean"}}', '{"status":"fulfilled","value":{"exit_code":2,"output":"no such file"}}'),
  ]);
  assert.equal(calls[0].args.command, 'git status\nls -la');
  assert.equal(calls[0].args.commands, 2);
  assert.equal(results.c1.text, 'clean\nno such file');
  assert.equal(results.c1.isError, true);
});

test('a slow command is one call from start to end, however many waits it took, and running until then', async () => {
  const slow = [exec(0, 'c1', 'text(await tools.exec_command({cmd:"pnpm test"}))'), out(1, 'c1', 'Script running with cell ID 51', 'starting'), wait(2, 'w1', '51'), out(12, 'w1', 'Script running with cell ID 51', 'half way')];
  const during = await read(slow);
  assert.deepEqual(during.calls.map((c) => c.id), ['c1'], 'no row of its own for a wait');
  assert.equal(during.results.c1.running, true);
  assert.equal(during.results.c1.text, 'starting\nhalf way');
  const { calls, results } = await read([...slow, wait(13, 'w2', '51'), out(20, 'w2', 'Script completed', '{"exit_code":0,"output":"all passed"}')]);
  assert.equal(calls.length, 1);
  assert.deepEqual(results.c1, { callId: 'c1', text: 'starting\nhalf way\nall passed', isError: false, ms: 20_000 });
});

test('a wait for something this transcript does not hold stays a call; a patch, a tool and a script that runs none are themselves', async () => {
  const patch = '*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+b\n*** End Patch';
  const { calls, results } = await read([
    wait(0, 'w1', '9'),
    exec(1, 'c1', `text(await tools.apply_patch(${JSON.stringify(patch)}));`),
    exec(2, 'c2', 'text(await tools.mcp__ah__space_context({}))'),
    exec(3, 'c3', 'const c = load("cmd"); text(await tools.exec_command({cmd:c}))'),
    exec(4, 'c4', 'text(await tools.write_stdin({session_id:7,chars:"",yield_time_ms:1000}))'),
    out(5, 'c3', 'Script failed', 'ReferenceError'),
  ]);
  assert.deepEqual(calls.map((c) => c.name), ['wait', 'apply_patch', 'mcp__ah__space_context', 'exec', 'wait']);
  assert.equal(calls[1].args.input, patch);
  assert.equal(calls[3].args.command, undefined, 'not guessed');
  assert.equal(results.c3.isError, true);
});

test('a patch it couldn’t make, or that was refused, failed: it says so in words, with no exit code', async () => {
  const patch = (at: number, id: string): Line => ({ at, payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: id, input: '*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+b\n*** End Patch' } });
  const said = (at: number, id: string, output: string): Line => ({ at, payload: { type: 'custom_tool_call_output', call_id: id, output } });
  const { results } = await read([
    patch(0, 'c1'), said(1, 'c1', 'apply_patch verification failed: Failed to find expected lines in /w/a.ts:\na'),
    patch(2, 'c2'), said(3, 'c2', 'patch rejected by user'),
    patch(4, 'c3'), said(5, 'c3', 'patch rejected: writing outside of the project'),
    patch(6, 'c4'), said(7, 'c4', 'Success. Updated the following files:\nM a.ts'),
    patch(8, 'c5'), out(9, 'c5', 'Script completed', 'patch rejected by user'),
  ]);
  assert.deepEqual(['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => results[id].isError), [true, true, true, false, true]);
});
