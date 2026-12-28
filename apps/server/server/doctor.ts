// What this machine still needs to run Agent House and be reached from a phone (`ah doctor`): one
// list, each thing with whether it's there and the one command that fixes it. It only looks. It
// runs without the server, since that may be what's missing.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { expandHome, isExecutableOnPath, type Config } from './config.ts';
import { servedAt } from './gate.ts';
import { hooksStatus, type HooksStatus } from './hooks.ts';
import { readJoined } from './hosts/joined.ts';
import { joinPaths, shellPath } from './shellPath.ts';
import { tailscaleBin } from './tailscale.ts';
import { alive, readRecord } from './updateWatchdog.ts';

/** `needed`: ah doesn't run without it. `advised`: it runs, and something people expect of it doesn't. `optional`: one feature's. */
export type Need = 'needed' | 'advised' | 'optional';
export type Check = {
  id: string;
  name: string;
  /** `unknown`: it couldn't be told, which is never counted as missing. */
  state: 'ok' | 'missing' | 'unknown';
  need: Need;
  detail: string;
  /** What to run, or do, about it. */
  fix?: string;
};
export type Report = { ok: boolean; platform: string; checks: Check[] };

/** What a check may ask of the machine it looks at (a test stands in for one). */
export type Machine = {
  platform: string;
  user: string;
  uid: number;
  /** The checkout's root. */
  root: string;
  port: number;
  /** Node's own version, as `process.version` says it. */
  node: string;
  exists(path: string): boolean;
  /** Whether a command is on the PATH sessions and terminals have. */
  has(command: string): boolean;
  /** Runs a command: its exit code and what it printed, or null when it isn't there or doesn't answer. */
  run(command: string, args: string[], cwd?: string): Promise<{ code: number; out: string } | null>;
  /** The running server's /api/auth/status, or null. */
  server(): Promise<{ enabled: boolean; enrolled: boolean } | null>;
  hooks(): HooksStatus;
  /** The hub this machine joined, if it runs sessions for another. */
  hub: string | null;
  /** The program to run for it. */
  readonly tailscale: string;
  /** Why an update keeps ah stopped, and what ends that (updateWatchdog.ts), or null. */
  waiting: { why: string; fix: string } | null;
  projectRoots: string[];
  agents: { id: string; name: string; command: string }[];
};

const version = (out: string | undefined) => out?.match(/\d+(?:\.\d+)+[a-z]?/)?.[0] ?? '';
export const atLeast = (v: string, major: number, minor = 0) => {
  const [a = 0, b = 0] = v.replace(/^v/, '').split('.').map(Number);
  return a > major || (a === major && b >= minor);
};
const json = (r: { code: number; out: string } | null): any => {
  if (r?.code !== 0) return null;
  try {
    return JSON.parse(r.out || '{}');
  } catch {
    return null;
  }
};

export async function diagnose(m: Machine): Promise<Report> {
  const mac = m.platform === 'darwin';
  const lists = await Promise.all([tools(m, mac), background(m, mac), agents(m), reach(m, mac)]);
  const checks = lists.flat();
  return { ok: !checks.some((c) => c.state === 'missing' && c.need === 'needed'), platform: m.platform, checks };
}

async function tools(m: Machine, mac: boolean): Promise<Check[]> {
  // macOS has a `git` that only offers to install Apple's tools, in a window: ask whether they're there first.
  const stub = mac && (await m.run('xcode-select', ['-p']))?.code !== 0;
  const [git, tmux, pnpm] = await Promise.all([stub ? null : m.run('git', ['--version']), m.run('tmux', ['-V']), m.run('pnpm', ['--version'])]);
  const install = (what: string) => (mac ? `brew install ${what}` : `Install ${what} with your system's package manager`);
  const pnpmIs = pnpm?.code === 0 ? version(pnpm.out) : '';
  return [
    git?.code === 0 ? { id: 'git', name: 'Git', state: 'ok', need: 'needed', detail: version(git.out) } : { id: 'git', name: 'Git', state: 'missing', need: 'needed', detail: stub ? "Apple's command line tools aren't installed" : 'not installed', fix: mac ? 'xcode-select --install' : install('git') },
    tmux?.code === 0 ? { id: 'tmux', name: 'tmux', state: 'ok', need: 'needed', detail: version(tmux.out) } : { id: 'tmux', name: 'tmux', state: 'missing', need: 'needed', detail: 'not installed', fix: install('tmux') },
    atLeast(m.node, 23, 6) ? { id: 'node', name: 'Node', state: 'ok', need: 'needed', detail: m.node.replace(/^v/, '') } : { id: 'node', name: 'Node', state: 'missing', need: 'needed', detail: `${m.node} is too old: 23.6 or newer`, fix: 'mise use -g node@26   (https://mise.jdx.dev)' },
    atLeast(pnpmIs || '0', 11)
      ? { id: 'pnpm', name: 'pnpm', state: 'ok', need: 'advised', detail: pnpmIs }
      : { id: 'pnpm', name: 'pnpm', state: 'missing', need: 'advised', detail: pnpmIs ? `${pnpmIs} is too old: 11 or newer, to build and update ah` : 'not installed: ah is built and updated with it', fix: 'mise use -g pnpm@latest   (https://mise.jdx.dev)' },
    m.exists(join(m.root, 'apps/server/dist/index.html'))
      ? { id: 'build', name: 'Web page', state: 'ok', need: 'needed', detail: 'built' }
      : { id: 'build', name: 'Web page', state: 'missing', need: 'needed', detail: 'not built yet', fix: `cd ${m.root} && pnpm build` },
    m.has('ah')
      ? { id: 'command', name: '`ah` command', state: 'ok', need: 'advised', detail: 'on your PATH' }
      : m.exists('~/.local/bin/ah')
        ? { id: 'command', name: '`ah` command', state: 'missing', need: 'advised', detail: "in ~/.local/bin, which isn't on your PATH", fix: `Add this to your shell's profile, then open a new terminal: export PATH="$HOME/.local/bin:$PATH"` }
        : { id: 'command', name: '`ah` command', state: 'missing', need: 'advised', detail: 'not on your PATH: agents and the instructions here use it', fix: `mkdir -p ~/.local/bin && ln -s ${m.root}/bin/ah.js ~/.local/bin/ah   (with ~/.local/bin on your PATH)` },
  ];
}

async function background(m: Machine, mac: boolean): Promise<Check[]> {
  const [server, runs] = await Promise.all([m.server(), mac ? launchd(m) : systemd(m)]);
  const waits = server ? null : m.waiting;
  // Starting it is what the update's watchdog does, once it can.
  const service = waits ? runs.map((c): Check => (c.id === 'service' ? { ...c, fix: undefined } : c)) : runs;
  const running: Check = server
    ? { id: 'server', name: 'Server', state: 'ok', need: 'needed', detail: `answers at http://localhost:${m.port}` }
    : { id: 'server', name: 'Server', state: 'missing', need: 'needed', detail: waits?.why ?? `nothing answers at http://localhost:${m.port}`, fix: waits?.fix ?? service.find((c) => c.id === 'service')?.fix ?? `cd ${m.root} && pnpm start` };
  const device: Check[] = !server
    ? []
    : m.hub
      ? [{ id: 'device', name: 'Signed in', state: 'ok', need: 'advised', detail: `runs sessions for ${m.hub}` }]
      : !server.enabled || server.enrolled
        ? [{ id: 'device', name: 'Signed in', state: 'ok', need: 'advised', detail: server.enabled ? 'at least one device' : 'sign-in is turned off' }]
        : [{ id: 'device', name: 'Signed in', state: 'missing', need: 'advised', detail: 'no device yet', fix: `Open http://localhost:${m.port} here and enter the code \`ah auth code\` gives` }];
  const roots = m.projectRoots.map(expandHome);
  const projects: Check = roots.some((r) => m.exists(r))
    ? { id: 'projects', name: 'Projects folder', state: 'ok', need: 'advised', detail: m.projectRoots.join(', ') }
    : { id: 'projects', name: 'Projects folder', state: 'missing', need: 'advised', detail: `${m.projectRoots.join(', ') || 'none set'}: New session has no projects to offer`, fix: `mkdir -p ${m.projectRoots[0] ?? '~/code'}   (or set projectRoots in ~/.config/ah/config.json)` };
  return [...service, running, ...device, projects];
}

async function systemd(m: Machine): Promise<Check[]> {
  const name = 'Background service';
  const show = await m.run('systemctl', ['--user', 'show', 'ah.service', '-p', 'LoadState,ActiveState,UnitFileState']);
  if (!show || show.code !== 0) return [{ id: 'service', name, state: 'unknown', need: 'advised', detail: "systemd's user services don't answer here" }];
  const is = Object.fromEntries(show.out.split('\n').map((l) => l.split('=') as [string, string]));
  const start = 'systemctl --user enable --now ah-tmux ah';
  const service: Check =
    is.LoadState !== 'loaded'
      ? { id: 'service', name, state: 'missing', need: 'advised', detail: "not installed: ah stops with the terminal it's started in", fix: 'ah setup' }
      : is.ActiveState !== 'active'
      ? { id: 'service', name, state: 'missing', need: 'advised', detail: `installed, ${is.ActiveState || 'not running'}`, fix: `${start}   (its log: journalctl --user -u ah -n 40)` }
      : ['enabled', 'enabled-runtime', 'linked', 'static', 'generated'].includes(is.UnitFileState)
        ? { id: 'service', name, state: 'ok', need: 'advised', detail: 'running, under systemd' }
        : { id: 'service', name, state: 'missing', need: 'advised', detail: "running, but doesn't start with the machine", fix: start };
  const linger = await m.run('loginctl', ['show-user', m.user, '-p', 'Linger']);
  const stays: Check =
    linger?.code !== 0
      ? { id: 'linger', name: 'Runs while logged out', state: 'unknown', need: 'advised', detail: "loginctl doesn't say" }
      : /Linger=yes/.test(linger.out)
        ? { id: 'linger', name: 'Runs while logged out', state: 'ok', need: 'advised', detail: 'yes' }
        : { id: 'linger', name: 'Runs while logged out', state: 'missing', need: 'advised', detail: 'ah and its sessions end when you log out', fix: 'loginctl enable-linger $USER' };
  return [service, stays];
}

async function launchd(m: Machine): Promise<Check[]> {
  const name = 'Background service';
  const job = await m.run('launchctl', ['print', `gui/${m.uid}/dev.ealush.ah`]);
  if (!job) return [{ id: 'service', name, state: 'unknown', need: 'advised', detail: "launchctl doesn't answer" }];
  return [
    job.code === 0
      ? { id: 'service', name, state: 'ok', need: 'advised', detail: 'running, under launchd' }
      : { id: 'service', name, state: 'missing', need: 'advised', detail: "not installed: ah stops with the terminal it's started in", fix: 'ah setup' },
  ];
}

async function agents(m: Machine): Promise<Check[]> {
  const found = m.agents.filter((a) => m.has(a.command));
  const list: Check = found.length
    ? { id: 'agents', name: 'Agents', state: 'ok', need: 'advised', detail: found.map((a) => a.name).join(', ') }
    : { id: 'agents', name: 'Agents', state: 'missing', need: 'advised', detail: 'none found: New session can only start a shell', fix: 'Install one, such as Claude Code (https://docs.anthropic.com/claude-code) or Codex, and run it once to sign in' };
  let hooks: Check[] = [];
  const LATE = "doesn't tell ah when it's waiting for you, so ah reads the screen, later and less exactly";
  try {
    const { claude, codex } = m.hooks();
    const without = [...(m.has('claude') && !claude.wired ? ['Claude Code'] : []), ...(m.has('codex') && !codex.wired && !codex.otherNotify ? ['Codex'] : [])];
    const wired = [...(m.has('claude') && claude.wired >= claude.of ? ['Claude Code'] : []), ...(m.has('codex') && codex.wired ? ['Codex'] : [])];
    const some = m.has('claude') && claude.wired > 0 && claude.wired < claude.of;
    if (some) hooks = [{ id: 'hooks', name: 'Agent hooks', state: 'missing', need: 'advised', detail: `Claude Code has ${claude.wired} of ${claude.of}: until the rest are in and its sessions restarted, only you can approve their commands, not another session${without.length ? `. ${without[0]} ${LATE}` : ''}`, fix: 'ah hooks install' }];
    else if (without.length) hooks = [{ id: 'hooks', name: 'Agent hooks', state: 'missing', need: 'advised', detail: `${without.join(' and ')} ${without.length > 1 ? "don't tell ah when they're waiting for you, so ah reads the screen, later and less exactly" : LATE}`, fix: 'ah hooks install' }];
    else if (wired.length) hooks = [{ id: 'hooks', name: 'Agent hooks', state: 'ok', need: 'advised', detail: wired.join(', ') }];
    else if (m.has('codex') && codex.otherNotify) hooks = [{ id: 'hooks', name: 'Agent hooks', state: 'unknown', need: 'advised', detail: "Codex has another notify program, and it allows only one" }];
  } catch (err) {
    hooks = [{ id: 'hooks', name: 'Agent hooks', state: 'unknown', need: 'advised', detail: `an agent's settings can't be read: ${(err as Error).message}` }];
  }
  // Its exit says it: what it prints is the token, and stays unread.
  const gh = m.has('gh') ? (await m.run('gh', ['auth', 'token']))?.code === 0 : null;
  return [
    list,
    ...hooks,
    gh
      ? { id: 'gh', name: 'GitHub', state: 'ok', need: 'optional', detail: 'signed in with gh' }
      : { id: 'gh', name: 'GitHub', state: 'missing', need: 'optional', detail: `${gh === null ? "gh isn't installed" : "gh isn't signed in"}: Review can't read your pull requests`, fix: gh === null ? 'https://cli.github.com, then: gh auth login' : 'gh auth login' },
  ];
}

/** Being reached from another device: Tailscale there, signed in, letting ah use it, and serving ah. */
export async function reach(m: Machine, mac: boolean): Promise<Check[]> {
  const name = 'Tailscale';
  const status = await m.run(m.tailscale, ['status', '--json']);
  if (!status) {
    return [{ id: 'tailscale', name, state: 'missing', need: 'advised', detail: "not installed: your phone can't reach this machine", fix: mac ? 'brew install --cask tailscale-app, then open Tailscale and sign in' : 'curl -fsSL https://tailscale.com/install.sh | sh, then: sudo tailscale up' }];
  }
  const s = json(status);
  if (s?.BackendState !== 'Running') {
    const why = s?.BackendState === 'NeedsLogin' ? 'signed out' : s?.BackendState === 'NeedsMachineAuth' ? "waiting for your tailnet's admin to approve this machine" : 'not running';
    return [{ id: 'tailscale', name, state: 'missing', need: 'advised', detail: why, fix: mac ? 'Open the Tailscale app and connect' : 'sudo tailscale up' }];
  }
  const checks: Check[] = [{ id: 'tailscale', name, state: 'ok', need: 'advised', detail: 'connected' }];
  // It runs sessions for a hub, which is what devices open.
  if (m.hub) return checks;
  if (!mac && m.user !== 'root') {
    const prefs = json(await m.run(m.tailscale, ['debug', 'prefs']));
    if (prefs && prefs.OperatorUser !== m.user) {
      checks.push({ id: 'operator', name: 'Tailscale permission', state: 'missing', need: 'advised', detail: "ah can't publish itself or previews without sudo", fix: 'sudo tailscale set --operator=$USER' });
    }
  }
  const serve = json(await m.run(m.tailscale, ['serve', 'status', '--json']));
  const address = serve && servedAt(serve, m.port);
  checks.push(
    address
      ? { id: 'address', name: 'Address for your devices', state: 'ok', need: 'advised', detail: address }
      : { id: 'address', name: 'Address for your devices', state: 'missing', need: 'advised', detail: "your other devices can't open ah yet", fix: 'ah setup tailscale' },
  );
  return checks;
}

/** What it says in a terminal: what's there on a line each, what isn't with its fix under it. */
export function describe(r: Report): string {
  const mark = { ok: '✓', missing: '✗', unknown: '?' };
  const wide = Math.max(...r.checks.map((c) => c.name.length));
  const lines = r.checks.flatMap((c) => [
    `  ${c.state === 'missing' && c.need === 'optional' ? '–' : mark[c.state]} ${c.name.padEnd(wide)}  ${c.detail}${c.state === 'missing' && c.need === 'optional' ? ' (optional)' : ''}`,
    ...(c.state === 'missing' && c.fix ? [`    ${' '.repeat(wide)}  → ${c.fix}`] : []),
  ]);
  const todo = r.checks.filter((c) => c.state === 'missing' && c.need !== 'optional').length;
  return [...lines, '', todo ? `${todo} ${todo === 1 ? 'thing' : 'things'} to do.${r.ok ? ' ah runs without them.' : ''} \`ah setup\` does most of it for you.` : 'Everything is in place.'].join('\n');
}

/** This machine, as its user's terminal and sessions see it. */
export async function thisMachine(o: { root: string; port: number; config: Config; stateDir: string }): Promise<Machine & { path: string }> {
  const path = joinPaths(process.env.PATH, await shellPath(process.env.SHELL || userInfo().shell || '/bin/sh'));
  const env = { ...process.env, PATH: path };
  let hub: string | null = null;
  try {
    hub = readJoined(o.stateDir)?.hub ?? null;
  } catch {}
  return {
    path,
    platform: process.platform,
    user: userInfo().username,
    uid: process.getuid?.() ?? 0,
    root: o.root.replace(homedir(), '~'),
    port: o.port,
    node: process.version,
    exists: (p) => existsSync(expandHome(p)),
    has: (c) => isExecutableOnPath(c, path),
    run: (command, args, cwd) => run(command, args, env, cwd),
    server: async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${o.port}/api/auth/status`, { signal: AbortSignal.timeout(3000) });
        const s = (await res.json()) as { enabled?: unknown; enrolled?: unknown };
        return typeof s.enabled === 'boolean' ? { enabled: s.enabled, enrolled: s.enrolled === true } : null;
      } catch {
        return null;
      }
    },
    hooks: hooksStatus,
    hub,
    get waiting() {
      const rec = readRecord(join(o.stateDir, 'update.json'));
      return rec?.waiting && alive(rec.watchdog) ? rec.waiting : null;
    },
    // Asked each time: setup may have just installed it.
    get tailscale() {
      return tailscaleBin(path);
    },
    projectRoots: o.config.projectRoots,
    agents: o.config.presets.filter((p) => p.command).map(({ id, name, command }) => ({ id, name, command })),
  };
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string): Promise<{ code: number; out: string } | null> {
  return new Promise((resolve) => {
    let out = '';
    const p = spawn(command, args, { env, cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000, killSignal: 'SIGKILL' });
    p.stdout.on('data', (d) => (out += d));
    p.on('error', () => resolve(null));
    p.on('close', (code) => resolve(code === null ? null : { code, out }));
  });
}
