// `ah mcp` answers its agent in time: a call ah never answers ends as the tool's own error, which
// for a start says how to ask again, before the agent gives up on the call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));

test('a start ah never answers ends as an error that names its requestId, well inside what an agent gives a tool', async () => {
  // Takes the request and says nothing, as an ah that's stuck does.
  const sockets = new Set<Socket>();
  // …or, later, begins an answer (its headers) and never finishes it.
  let begins = false;
  const silent = createServer((s) => {
    sockets.add(s);
    s.on('data', () => begins && s.write('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\n\r\n'));
    s.on('error', () => {});
  }).listen(0, '127.0.0.1');
  await new Promise((r) => silent.once('listening', r));
  const dir = mkdtempSync(join(tmpdir(), 'ah-mcp-timeout-'));
  const env = { ...process.env, HOME: dir, XDG_STATE_HOME: join(dir, 'state'), XDG_CONFIG_HOME: join(dir, 'config'), AH_PORT: String((silent.address() as AddressInfo).port), AH_ROLE: 'chief', AH_SPACE: 'Ops', AH_MCP_TIMEOUT_MS: '400' };
  delete (env as Record<string, unknown>).AH_SESSION_UID;
  delete (env as Record<string, unknown>).AH_SESSION_TOKEN;
  const child = spawn(process.execPath, [CLI, 'mcp'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d));
    const answer = (id: number) =>
      new Promise<{ result: { isError?: boolean; content: Array<{ text: string }> } }>((done, fail) => {
        const timer = setTimeout(() => fail(new Error(`no answer to ${id} in 15 s: ${out}`)), 15_000);
        const look = () => {
          const line = out.split('\n').find((l) => l.includes(`"id":${id}`));
          if (!line) return void setTimeout(look, 20);
          clearTimeout(timer);
          if (!JSON.parse(line).result) return fail(new Error(line));
          done(JSON.parse(line));
        };
        look();
      });
    const began = Date.now();
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'session_spawn', arguments: { preset: 'claude', cwd: '/srv/project', prompt: 'go' } } })}\n`);
    const first = (await answer(1)).result;
    assert.equal(first.isError, true);
    const said = first.content[0].text;
    assert.match(said, /no answer in 0 s/);
    const requestId = /requestId "([0-9a-f-]{36})"/.exec(said)?.[1];
    assert.ok(requestId, `it says how to ask again: ${said}`);
    assert.match(said, /cwd "\/srv\/project"/);
    assert.ok(Date.now() - began < 10_000, 'in its own time, not the agent\'s');
    // Asked again as it says: under the same name, so ah never starts a second one.
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'session_spawn', arguments: { preset: 'claude', cwd: '/srv/project', prompt: 'go', requestId } } })}\n`);
    assert.match((await answer(2)).result.content[0].text, new RegExp(`requestId "${requestId}"`));
    // Any other call ends as its error too, and the server goes on.
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'space_sessions', arguments: {} } })}\n`);
    const other = (await answer(3)).result;
    assert.equal(other.isError, true);
    assert.match(other.content[0].text, /ah didn't answer: no answer in 0 s/);
    // An answer begun and never finished is no answer: not a start that "succeeded" with nothing in it.
    begins = true;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'session_spawn', arguments: { preset: 'claude', cwd: '/srv/project' } } })}\n`);
    const half = (await answer(4)).result;
    assert.equal(half.isError, true, half.content[0].text);
    assert.match(half.content[0].text, /no answer in 0 s[\s\S]*requestId "[0-9a-f-]{36}"/);
  } finally {
    child.kill('SIGKILL');
    for (const s of sockets) s.destroy();
    silent.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
