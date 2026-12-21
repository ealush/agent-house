// Two hosts of one House for the tests (docs/spec/20-one-house.md): a hub and a machine that
// joined it, each the real server with its own home, project folder, database, runtime state and
// tmux server. They share nothing but the connection, which goes through a relay the test can
// cut or freeze: a cut is a network that's gone, frozen is a laptop that's asleep.
import { execFile } from 'node:child_process';
import { connect, createServer, type Socket } from 'node:net';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { bedDir, fakePresets } from './fake-agents.ts';
import { cleanup, http, startAh, until, type Ah } from './helpers.ts';

const CLI = fileURLToPath(new URL('../bin/ah.js', import.meta.url));
const run = promisify(execFile);

export type Relay = { port: number; to: (port: number) => void; cut: () => void; freeze: () => void; mend: () => void; close: () => Promise<void> };

/** A fixed address for a hub whose port changes as it restarts. */
export async function relay(target: number): Promise<Relay> {
  let state: 'open' | 'cut' | 'frozen' = 'open';
  const pairs = new Set<[Socket, Socket]>();
  const server = createServer((a) => {
    if (state === 'cut') return void a.destroy();
    const b = connect(target, '127.0.0.1');
    const pair: [Socket, Socket] = [a, b];
    pairs.add(pair);
    for (const [from, to] of [[a, b], [b, a]] as const) {
      from.on('error', () => {});
      from.on('close', () => (pairs.delete(pair), to.destroy()));
      from.pipe(to);
    }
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
    mend: () => {
      // What was held while frozen is dropped with its connection, as a network does.
      if (state === 'frozen') for (const [a, b] of pairs) (a.destroy(), b.destroy());
      state = 'open';
    },
    close: () =>
      new Promise((r) => {
        for (const [a, b] of pairs) (a.destroy(), b.destroy());
        server.close(() => r());
      }),
  };
}

export type House = { hub: Ah; far: Ah; wire: Relay; farId: string; project: string; farProject: string; farBin: string; restartHub: () => Promise<Ah>; restartFar: () => Promise<Ah>; close: () => Promise<void> };

/** Fast enough that a test sees a host go, slow enough that a busy machine isn't called away. */
export const PING_MS = 400;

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
export function joinCli(dir: string, args: string[]) {
  mkdirSync(join(dir, 'home'), { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(dir, 'home'), XDG_CONFIG_HOME: join(dir, 'config'), XDG_STATE_HOME: join(dir, 'state') };
  for (const k of Object.keys(env)) if (/^(AH_|TMUX)/.test(k)) delete env[k];
  return run(process.execPath, [CLI, 'join', ...args], { env }).then((r) => ({ ok: true, out: r.stdout + r.stderr }), (e) => ({ ok: false, out: `${e.stdout}${e.stderr}` }));
}

export async function pairCode(hub: Ah): Promise<string> {
  const r = await http(hub, 'POST', '/api/hosts/pair', { token: hub.localToken() });
  if (r.status !== 200) throw new Error(`pair: ${r.status} ${r.body}`);
  return r.json().code;
}

export const executionHosts = async (hub: Ah): Promise<any[]> => (await http(hub, 'GET', '/api/state', { token: hub.localToken() })).json().executionHosts ?? [];
export const hostNamed = async (hub: Ah, name: string) => (await executionHosts(hub)).find((h) => h.name === name);

export async function startHouse(config: Record<string, unknown> = {}): Promise<House> {
  const a = bedDir();
  const b = bedDir();
  const common = { auth: { mode: 'off' }, idleAfter: 1, ...config };
  const start = (d: { dir: string; bin: string }) => withEnv({ AH_HOST_PING_MS: String(PING_MS) }, () => startAh({ ...common, presets: fakePresets(d.bin) }, d.dir));
  const house = { hub: await start(a), wire: null as unknown as Relay } as House;
  house.wire = await relay(house.hub.port);
  const joined = await joinCli(b.dir, [`http://127.0.0.1:${house.wire.port}`, await pairCode(house.hub), '--name', 'far', '--root', join(b.dir, 'files')]);
  if (!joined.ok) throw new Error(`join: ${joined.out}`);
  house.far = await start(b);
  house.farId = (await until(async () => (await hostNamed(house.hub, 'far'))?.online && hostNamed(house.hub, 'far'), 10_000, 'the far host connected')).id;
  return Object.assign(house, {
    project: a.project,
    farProject: b.project,
    farBin: b.bin,
    restartHub: async () => {
      await house.hub.stop();
      const next = await start(a);
      house.hub.next = next;
      house.wire.to(next.port);
      return (house.hub = next);
    },
    restartFar: async () => {
      await house.far.stop();
      const next = await start(b);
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
