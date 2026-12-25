// A Worker of this package in Cloudflare's own runtime, on this machine and without an account.
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import workerd from 'workerd';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

const freePort = () => new Promise<number>((ok, no) => {
  const s = createServer().once('error', no).listen(0, '127.0.0.1', () => {
    const { port } = s.address() as { port: number };
    s.close(() => ok(port));
  });
});

/** Starts `entry` with the bindings `env`; `log` is all it printed. `trust`: an authority of the test's own (PEM), beside the public ones. */
export async function worker(entry: string, env: Record<string, string>, { trust = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-relay-'));
  const port = await freePort();
  // Its modules as they are written, less their types: nothing is bundled.
  const files = [entry, ...readdirSync(SRC).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts')).map((f) => join(SRC, f)).filter((f) => f !== entry)];
  const text = (s: string) => JSON.stringify(s);
  const modules = files.map((f, i) => {
    writeFileSync(join(dir, `${i}.js`), stripTypeScriptTypes(readFileSync(f, 'utf8')).replaceAll("'../src/", "'./"));
    return `(name = ${text(basename(f))}, esModule = embed ${text(`${i}.js`)})`;
  });
  writeFileSync(join(dir, 'config.capnp'), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = .main), (name = "internet", network = (allow = ["public", "private"], tlsOptions = (trustBrowserCas = true${trust && `, trustedCertificates = [${text(trust)}]`})))],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")]);
const main :Workerd.Worker = (
  modules = [${modules.join(', ')}],
  compatibilityDate = "2026-12-01",
  bindings = [${Object.entries(env).map(([k, v]) => `(name = ${text(k)}, text = ${text(v)})`).join(', ')}]);
`);
  const p = spawn(workerd.default, ['serve', join(dir, 'config.capnp')], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (log += d));
  const gone = new Promise<void>((r) => p.once('exit', () => r()));
  const stop = async () => {
    p.kill();
    await gone;
    rmSync(dir, { recursive: true, force: true });
  };
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (await fetch(origin).then(() => true, () => false)) break;
    if (p.exitCode !== null || i > 100) {
      await stop();
      throw new Error(`workerd didn't start:\n${log}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { origin, stop, log: () => log };
}
