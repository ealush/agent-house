// Two hosts of one House for the tests (docs/spec/20-one-house.md): a hub and a machine that
// joined it, each the real server with its own home, project folder, database, runtime state and
// tmux server. They share nothing but the connection, which goes through a relay the test can
// cut or freeze: a cut is a network that's gone, frozen is a laptop that's asleep.
import { execFile, execFileSync } from 'node:child_process';
import { connect, createServer, type Socket } from 'node:net';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { fileURLToPath } from 'node:url';
import { bedDir, fakePresets } from './fake-agents.ts';
import { cleanup, http, startAh, until, type Ah } from './helpers.ts';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));
const run = promisify(execFile);

export type Relay = { port: number; to: (port: number) => void; cut: () => void; freeze: () => void; /** What the host says is held back; what it's asked still arrives. */ mute: () => void; /** How many asks the host has made that mute held back (a busy host makes one later than it's told to). */ held: () => number; /** The other way round: the hub hears the host, and its answers don't come. */ deafen: () => void; /** Every ask the host makes from now on, and what it says behind it, arrives this much later (a hub busy starting). */ late: (ms: number) => void; mend: () => void; close: () => Promise<void> };

/**
 * The text frames a WebSocket client sends, from the first byte of its connection (the upgrade
 * request, then frames). A client masks them with a key it sends alongside, so the relay can read them.
 */
function hostFrames(): (chunk: Buffer) => string[] {
  let buf = Buffer.alloc(0);
  let upgraded = false;
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return [];
      upgraded = true;
      buf = buf.subarray(end + 4);
    }
    const texts: string[] = [];
    for (;;) {
      if (buf.length < 2) break;
      let len = buf[1] & 0x7f;
      let at = 2;
      if (len === 126) (len = buf.length >= 4 ? buf.readUInt16BE(2) : -1), (at = 4);
      else if (len === 127) (len = buf.length >= 10 ? Number(buf.readBigUInt64BE(2)) : -1), (at = 10);
      const masked = (buf[1] & 0x80) !== 0;
      if (len < 0 || buf.length < at + (masked ? 4 : 0) + len) break;
      const key = masked ? buf.subarray(at, at + 4) : null;
      const body = Buffer.from(buf.subarray(at + (masked ? 4 : 0), at + (masked ? 4 : 0) + len));
      if (key) for (let i = 0; i < body.length; i++) body[i] ^= key[i & 3];
      if ((buf[0] & 0x0f) === 1) texts.push(body.toString());
      buf = buf.subarray(at + (masked ? 4 : 0) + len);
    }
    return texts;
  };
}

/** A fixed address for a hub whose port changes as it restarts. */
export async function relay(target: number): Promise<Relay> {
  let state: 'open' | 'cut' | 'frozen' | 'muted' | 'deaf' = 'open';
  const pairs = new Set<[Socket, Socket]>();
  let held = 0;
  let lateBy = 0;
  const server = createServer((a) => {
    if (state === 'cut') return void a.destroy();
    const b = connect(target, '127.0.0.1');
    const pair: [Socket, Socket] = [a, b];
    pairs.add(pair);
    for (const [from, to] of [[a, b], [b, a]] as const) {
      from.on('error', () => {});
      from.on('close', () => (pairs.delete(pair), to.destroy()));
    }
    b.pipe(a);
    // What the host says is read as it says it, so what mute holds back can be told apart.
    const frames = hostFrames();
    let behind: Buffer[] | null = null;
    a.on('data', (chunk: Buffer) => {
      const asks = frames(chunk).filter((text) => /^\{"t":"ask"/.test(text)).length;
      if (state === 'muted') return void (held += asks);
      if (behind) return void behind.push(chunk);
      if (!asks || !lateBy) return void b.write(chunk);
      behind = [chunk];
      setTimeout(() => {
        for (const c of behind!) b.write(c);
        behind = null;
      }, lateBy);
    });
    a.on('end', () => b.end());
    if (state === 'frozen') for (const s of pair) s.pause();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as { port: number }).port,
    to: (port) => (target = port),
    cut: () => {
      state = 'cut';
      for (const [a, b] of pairs) (a.destroy(), b.destroy());
    },
    freeze: () => {
      state = 'frozen';
      for (const pair of pairs) for (const s of pair) s.pause();
    },
    mute: () => {
      state = 'muted';
      held = 0;
    },
    held: () => held,
    deafen: () => {
      state = 'deaf';
      for (const [, b] of pairs) b.pause();
    },
    late: (ms) => void (lateBy = ms),
    mend: () => {
      // What was held while frozen is dropped with its connection, as a network does.
      if (state !== 'open' && state !== 'cut') for (const [a, b] of pairs) (a.destroy(), b.destroy());
      state = 'open';
    },
    close: () =>
      new Promise((r) => {
        for (const [a, b] of pairs) (a.destroy(), b.destroy());
        server.close(() => r());
      }),
  };
}

export type House = { hub: Ah; far: Ah; wire: Relay; farId: string; project: string; farProject: string; farBin: string; /** `samePort`: back where it listened, as a restart under systemd is. `config`: added to its config for this start. */ restartHub: (o?: { samePort?: boolean; config?: Record<string, unknown> }) => Promise<Ah>; restartFar: (o?: { samePort?: boolean; config?: Record<string, unknown> }) => Promise<Ah>; close: () => Promise<void> };

/** Fast enough that a test sees a host go, slow enough that a busy machine isn't called away. */
/** A heartbeat quick enough to test losing a host; a process starved for two of them counts as lost. */
export const QUICK_PING_MS = 1000;

const withEnv = async <T>(env: Record<string, string>, fn: () => Promise<T>): Promise<T> => {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
};

/** `ah join`, as a person runs it on the machine in `dir`. */
export function joinCli(dir: string, args: string[], o: { PATH?: string; command?: string } = {}) {
  mkdirSync(join(dir, 'home'), { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(dir, 'home'), XDG_CONFIG_HOME: join(dir, 'config'), XDG_STATE_HOME: join(dir, 'state'), ...(o.PATH ? { PATH: o.PATH } : {}) };
  for (const k of Object.keys(env)) if (/^(AH_|TMUX)/.test(k)) delete env[k];
  return run(process.execPath, [CLI, o.command ?? 'join', ...args], { env }).then((r) => ({ ok: true, out: r.stdout + r.stderr }), (e) => ({ ok: false, out: `${e.stdout}${e.stderr}` }));
}

/** `ah`, as you run it on that machine: its words, or a line for a shell. */
export function ahCli(ah: Ah, words: string[] | string) {
  const env: NodeJS.ProcessEnv = { ...ah.env, AH_PORT: String(ah.port) };
  for (const k of Object.keys(env)) if (/^(AH_SESSION|AH_SPACE|AH_ROLE|AH_MANAGED|TMUX)/.test(k)) delete env[k];
  const asked = typeof words === 'string' ? run('sh', ['-c', `ah() { '${process.execPath}' '${CLI}' "$@"; }\n${words}`], { env }) : run(process.execPath, [CLI, ...words], { env });
  return asked.then((r) => ({ code: 0, out: r.stdout, err: r.stderr }), (e) => ({ code: e.code as number, out: String(e.stdout), err: String(e.stderr) }));
}

export async function pairCode(hub: Ah): Promise<string> {
  const r = await http(hub, 'POST', '/api/hosts/pair', { token: hub.localToken() });
  if (r.status !== 200) throw new Error(`pair: ${r.status} ${r.body}`);
  return r.json().code;
}

export const executionHosts = async (hub: Ah): Promise<any[]> => (await http(hub, 'GET', '/api/state', { token: hub.localToken() })).json().executionHosts ?? [];
export const hostNamed = async (hub: Ah, name: string) => (await executionHosts(hub)).find((h) => h.name === name);

/**
 * `pingMs`: only where a test freezes a host or its link. Otherwise the real heartbeat, which a busy machine doesn't miss.
 * `farTmux: false`: the far host has no tmux server until a session starts there, nor after its last one, as a real machine.
 * `auth`: the hub's clients sign in; `farAuth`: the far host's own do too.
 */
export async function startHouse({ agents = [], farPresets = fakePresets, pingMs, farTmux, auth = false, farAuth = false, config = {}, env = {}, farName = 'far' }: { agents?: unknown[]; /** What the far one is called in the House. */ farName?: string; /** The far host's own, where they aren't the hub's: given its folder of CLIs. */ farPresets?: (bin: string) => unknown[]; /** Added to both hosts' config. */ config?: Record<string, unknown>; pingMs?: number; farTmux?: boolean; auth?: boolean; farAuth?: boolean; /** Each one's own environment, as its unit gives it. */ env?: { hub?: Record<string, string>; far?: Record<string, string> } } = {}): Promise<House> {
  const a = bedDir();
  const b = bedDir();
  const common = { idleAfter: 1, ...config };
  const start = (d: { dir: string; bin: string }, port?: number, more: Record<string, unknown> = {}) => withEnv({ ...(pingMs ? { AH_HOST_PING_MS: String(pingMs) } : {}), ...((d === a ? env.hub : env.far) ?? {}) }, () => startAh({ ...common, ...more, ...((d === a ? auth : farAuth) ? {} : { auth: { mode: 'off' } }), presets: [...(d === b ? farPresets : fakePresets)(d.bin), ...agents] }, d.dir, { ...(d === b ? { tmux: farTmux } : {}), port }));
  const house = { hub: await start(a), wire: null as unknown as Relay } as House;
  house.wire = await relay(house.hub.port);
  const joined = await joinCli(b.dir, [`http://127.0.0.1:${house.wire.port}`, await pairCode(house.hub), '--name', farName, '--root', join(b.dir, 'files')]);
  if (!joined.ok) throw new Error(`join: ${joined.out}`);
  house.far = await start(b);
  house.farId = (await until(async () => (await hostNamed(house.hub, farName))?.online && hostNamed(house.hub, farName), 10_000, 'the far host connected')).id;
  return Object.assign(house, {
    project: a.project,
    farProject: b.project,
    farBin: b.bin,
    restartHub: async ({ samePort = false, config: more = {} } = {}) => {
      const port = house.hub.port;
      await house.hub.stop();
      const next = await start(a, samePort ? port : undefined, more);
      house.hub.next = next;
      house.wire.to(next.port);
      return (house.hub = next);
    },
    restartFar: async ({ samePort = false, config: more = {} } = {}) => {
      const port = house.far.port;
      await house.far.stop();
      const next = await start(b, samePort ? port : undefined, more);
      house.far.next = next;
      return (house.far = next);
    },
    close: async () => {
      await cleanup(house.far);
      await cleanup(house.hub);
      await house.wire.close();
    },
  });
}

export const state = async (ah: Ah) => (await http(ah, 'GET', '/api/state')).json();
/** What ah started there: not the window each test's tmux server begins with. */
export const started = async (ah: Ah) => (await state(ah)).windows.filter((w: any) => w.session !== '_harness' && !w.host);
export const windowOf = async (ah: Ah, uid: string) => (await state(ah)).windows.find((w: any) => w.uid === uid);

/** A terminal as a client has one: what it was sent, and what it can do. */
export function terminal(ah: Ah, id: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${id}?cols=100&rows=30&device=test`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}` } });
  let out = '';
  let code: number | null = null;
  ws.on('error', () => {});
  ws.on('message', (d, binary) => binary && (out += d.toString()));
  ws.on('close', (c) => (code = c));
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  return { ws, out: () => out, closed: () => code, type: (d: string) => send({ t: 'i', d }), resize: (c: number, r: number) => send({ t: 'r', c, r }) };
}

/**
 * The secret ah gave a session, as its own processes have it. macOS hides its own shells'
 * environment (System Integrity Protection), so there it's read from what the shell started.
 */
export const sessionToken = (pid: string) => {
  const tokenIn = (env: string[]) => env.find((v) => v.startsWith('AH_SESSION_TOKEN='))?.split('=')[1].trim();
  if (existsSync('/proc')) return tokenIn(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'))!;
  const procs = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/));
  const tree = [pid];
  for (const at of tree) tree.push(...procs.filter(([, parent]) => parent === at).map(([p]) => p));
  for (const p of tree) {
    const token = tokenIn(execFileSync('ps', ['eww', '-o', 'command=', '-p', p], { encoding: 'utf8' }).split(' '));
    if (token) return token;
  }
  throw new Error(`no session token under process ${pid}`);
};

/** `sessionToken` of an agent just started: on macOS nothing shows it until its shell has started the agent. */
export const agentToken = (pid: string) => until(async () => {
  try {
    return sessionToken(pid);
  } catch {
    return null;
  }
}, 10_000, `the session token under process ${pid}`);

/** What a session proves it is with: read from its own process, on the machine it runs on. */
export async function identityOf(ah: Ah, uid: string, cookie?: string): Promise<Record<string, string>> {
  const w = (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((x: any) => x.uid === uid);
  const pid = ah.tmux('display-message', '-p', '-t', w.id, '#{pane_pid}').trim();
  const token = () => {
    try {
      return sessionToken(pid);
    } catch {
      return null;
    }
  };
  let found = token();
  if (!found) {
    // A bare shell on macOS shows nothing: something of ours that it started does.
    ah.tmux('send-keys', '-t', w.id, `${process.execPath} -e 'setTimeout(() => {}, 120000)' &`, 'Enter');
    found = await until(token, 5000, `the secret of ${uid}`);
  }
  return { 'x-ah-session': uid, 'x-ah-session-token': found };
}

/** `ah` as the session `uid` runs it on its own machine: its environment, its own machine's ah and nothing of the hub's. */
export async function ahAs(ah: Ah, uid: string, args: string[], input?: string) {
  const id = await identityOf(ah, uid);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(ah.dir, 'home'), XDG_CONFIG_HOME: join(ah.dir, 'config'), XDG_STATE_HOME: join(ah.dir, 'state') };
  for (const k of Object.keys(env)) if (/^(AH_|TMUX)/.test(k)) delete env[k];
  Object.assign(env, { AH_PORT: String(ah.port), AH_SESSION_UID: uid, AH_SESSION_TOKEN: id['x-ah-session-token'], AH_ROLE: 'chief' });
  const p = run(process.execPath, [CLI, ...args], { env, timeout: 30_000 });
  if (input !== undefined) p.child.stdin!.end(input);
  return p.then((r) => ({ ok: true, out: r.stdout, err: r.stderr }), (e) => ({ ok: false, out: String(e.stdout), err: String(e.stderr) }));
}

/** An MCP tool as the session `uid` calls it. */
export async function tool(ah: Ah, uid: string, name: string, args: Record<string, unknown>) {
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
  const r = await ahAs(ah, uid, ['mcp'], `${JSON.stringify(call)}\n`);
  const result = JSON.parse(r.out.split('\n').find((l) => l.includes('"id":1'))!).result;
  return { error: result.isError === true, text: result.content[0].text as string };
}
