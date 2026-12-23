// `ah setup`: does what `ah doctor` finds missing, from the background service to the address other
// devices open. It says what it will do before it does any of it, leaves alone what works, and can
// be run again at any time. A person runs it: the server itself never changes how it's reached.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { expandHome, isExecutableOnPath } from './config.ts';
import { atLeast, diagnose, reach, type Machine, type Report } from './doctor.ts';
import { installClaude, installCodex } from './hooks.ts';
import { joinPaths } from './shellPath.ts';
import { LABEL, launchdJobs, systemdUnits, type File, type Place } from './service.ts';

/** What setup may do to the machine, besides look (a test stands in for some of it). */
export type Hands = {
  home: string;
  /** The PATH of the user's terminal and sessions. */
  path: string;
  env: NodeJS.ProcessEnv;
  /** Runs a command the person sees and can answer (a password, a link to open): its exit code. */
  show(command: string, args: string[]): Promise<number>;
  say(line: string): void;
  /** How long the server and a sign-in may take, ms. */
  patience?: { server: number; signIn: number };
};
export type Step = {
  id: string;
  does: string;
  /** What to know before agreeing to it. */
  note?: string;
  /** Not tried when this one failed. */
  after?: string;
  /** What came of it, in a line. Throws when it couldn't. */
  run(): Promise<string>;
};

/** What stops setup before it starts: the tools it doesn't install (pnpm only while ah has yet to be built). */
export function blockers(r: Report) {
  const missing = r.checks.filter((c) => c.state === 'missing');
  return missing.filter((c) => ['git', 'tmux', 'node', ...(missing.some((b) => b.id === 'build') ? ['pnpm'] : [])].includes(c.id));
}

export function plan(r: Report, m: Machine, h: Hands, o: { tailscale: boolean }): Step[] {
  const missing = (id: string) => r.checks.some((c) => c.id === id && c.state === 'missing');
  const known = (id: string) => r.checks.find((c) => c.id === id)?.state;
  const mac = m.platform === 'darwin';
  const root = expandHome(m.root);
  const steps: Step[] = [];
  const add = (when: boolean, step: Step) => void (when && steps.push(step));

  add(missing('build'), {
    id: 'build',
    does: 'Install its packages and build the web page (pnpm build)',
    run: async () => {
      if ((await h.show('pnpm', ['--dir', root, 'build'])) !== 0) throw new Error('the build failed; what it said is above');
      return 'Built.';
    },
  });
  add(missing('command') && !linked(join(root, 'bin/ah.js'), h), { id: 'command', does: 'Put the `ah` command in ~/.local/bin', run: async () => link(join(root, 'bin/ah.js'), h) });
  const projects = expandHome(m.projectRoots[0] ?? '~/code');
  add(missing('projects'), {
    id: 'projects',
    does: `Make a folder for your projects, ${m.projectRoots[0] ?? '~/code'}`,
    run: async () => (mkdirSync(projects, { recursive: true }), `Made ${projects}.`),
  });
  // `unknown` is a machine without systemd's user services: there's nothing to install into.
  add(known('service') !== 'unknown' && (missing('service') || missing('server')), {
    id: 'service',
    does: `Run ah in the background, from ${mac ? 'login' : 'boot'} (${mac ? 'launchd' : 'systemd'})`,
    after: 'build',
    run: () => service(m, h, root),
  });
  add(missing('linger'), {
    id: 'linger',
    does: 'Keep ah running while you are logged out (loginctl enable-linger)',
    run: async () => {
      if ((await h.show('loginctl', ['enable-linger', m.user])) !== 0) throw new Error('loginctl refused; what it said is above');
      return 'It stays up while you are logged out.';
    },
  });
  add(missing('hooks'), {
    id: 'hooks',
    does: "Add ah's hooks to your agents' settings, so they say when they wait for you",
    run: async () => {
      const { codex } = m.hooks();
      return [...(m.has('claude') ? [installClaude()] : []), ...(m.has('codex') && !codex.otherNotify ? [installCodex()] : [])].join('\n');
    },
  });

  if (!o.tailscale) return steps;
  const absent = r.checks.some((c) => c.id === 'tailscale' && c.state === 'missing');
  const installed = !r.checks.some((c) => c.id === 'tailscale' && c.detail.startsWith('not installed'));
  const sudo = !mac && m.user !== 'root';
  add(absent, {
    id: 'tailscale',
    does: `${installed ? 'Connect' : 'Install'} Tailscale${installed ? '' : ' and sign in'}, for your phone to reach this machine`,
    note: sudo ? 'asks for your password' : undefined,
    run: () => tailscale(m, h, mac, sudo),
  });
  add(sudo && !m.hub && (absent || missing('operator')), {
    id: 'operator',
    does: 'Let ah use Tailscale without your password',
    after: 'tailscale',
    run: async () => {
      if (!(await stillMissing(m, 'operator'))) return 'Already allowed.';
      if ((await h.show('sudo', [m.tailscale, 'set', `--operator=${m.user}`])) !== 0) throw new Error('Tailscale refused; what it said is above');
      return 'Allowed.';
    },
  });
  add(!m.hub && (absent || missing('address')), {
    id: 'address',
    does: 'Give ah an https address on your tailnet (tailscale serve)',
    note: "only your own devices can open it, but its certificate puts this machine's name and your tailnet's in public logs",
    after: 'tailscale',
    run: () => address(m, h),
  });
  return steps;
}

/** Runs the steps in turn. One that fails is said, and those that don't need it still run. */
export async function carryOut(steps: Step[], h: Hands): Promise<string[]> {
  const failed: string[] = [];
  for (const [i, step] of steps.entries()) {
    h.say(`\n[${i + 1}/${steps.length}] ${step.does}`);
    if (step.after && failed.includes(step.after)) {
      failed.push(step.id);
      h.say('  Skipped: it needs the one that failed.');
      continue;
    }
    try {
      for (const line of (await step.run()).split('\n')) h.say(`  ${line}`);
    } catch (err) {
      failed.push(step.id);
      h.say(`  ✗ ${(err as Error).message}`);
    }
  }
  return failed;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(is: () => Promise<boolean>, ms: number, hopeless: () => Promise<boolean> = async () => false): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await is()) return true;
    if (Date.now() >= end || (await hopeless())) return false;
    await wait(500);
  }
}

const linked = (to: string, h: Hands) => {
  const at = join(h.home, '.local/bin/ah');
  return !!lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(at) === to;
};

function link(to: string, h: Hands): string {
  const dir = join(h.home, '.local/bin');
  const at = join(dir, 'ah');
  const there = lstatSync(at, { throwIfNoEntry: false });
  if (there && !(there.isSymbolicLink() && (readlinkSync(at) === to || !existsSync(at)))) throw new Error(`${at} is something else already; it's left as it is. Link ${to} as \`ah\` somewhere on your PATH`);
  if (there) rmSync(at);
  mkdirSync(dir, { recursive: true });
  symlinkSync(to, at);
  // When that folder isn't on PATH, the end says how to put it there (doctor.ts).
  return `Linked ${at}.`;
}

/** Where a program is on a PATH. */
const find = (program: string, path: string) => path.split(delimiter).map((d) => d && join(d, program)).find((f) => f && isExecutableOnPath(f, ''));

/** What the service is written with: folders that stay when Node is updated (a version manager's own shims) before one version's. */
async function place(m: Machine, h: Hands, root: string): Promise<Place> {
  const tmux = find('tmux', h.path);
  if (!tmux) throw new Error('tmux is nowhere on your PATH');
  const onPath = find('node', h.path);
  let nodeDir: string | null = null;
  for (const dir of [join(h.home, '.local/share/mise/shims'), ...(onPath ? [dirname(onPath)] : []), dirname(process.execPath)]) {
    const said = isExecutableOnPath(join(dir, 'node'), '') ? await m.run(join(dir, 'node'), ['--version'], root) : null;
    if (said?.code === 0 && atLeast(said.out.trim(), 23, 6)) {
      nodeDir = dir;
      break;
    }
  }
  if (!nodeDir) throw new Error('no Node 23.6 or newer on your PATH');
  const dirs = [tmux, find('pnpm', h.path), find('git', h.path), find('tailscale', h.path)].filter((f) => f !== undefined && f !== '').map((f) => dirname(f!));
  const path = joinPaths(nodeDir, join(h.home, '.local/bin'), dirs.join(':'), m.platform === 'darwin' ? '/opt/homebrew/bin:/opt/homebrew/sbin' : '', '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin');
  const env = Object.fromEntries(['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME'].flatMap((k) => (h.env[k] ? [[k, h.env[k]]] : [])));
  return { home: h.home, root, nodeDir, tmux, path, env };
}

async function service(m: Machine, h: Hands, root: string): Promise<string> {
  const mac = m.platform === 'darwin';
  const unitDir = join(h.env.XDG_CONFIG_HOME || join(h.home, '.config'), 'systemd/user');
  const answers = async () => (await m.server()) !== null;
  const here = await place(m, h, root);
  const { ah, tmux } = mac ? launchdJobs(here) : systemdUnits(here, unitDir);
  const loaded = mac ? (await m.run('launchctl', ['print', `gui/${m.uid}/${LABEL.ah}`]))?.code === 0 : /ActiveState=active/.test((await m.run('systemctl', ['--user', 'show', 'ah.service', '-p', 'ActiveState']))?.out ?? '');
  // Started by hand, in a terminal: a second one couldn't have its port.
  if (!loaded && (await answers())) throw new Error(`ah already runs at http://localhost:${m.port}, started some other way (\`pnpm start\` in a terminal?). Stop that one, then run \`ah setup\` again`);
  if (loaded && !mac && (await answers())) {
    // It runs, and only doesn't start by itself yet.
    if ((await m.run('systemctl', ['--user', 'enable', 'ah-tmux.service', 'ah.service']))?.code !== 0) throw new Error('`systemctl --user enable ah-tmux ah` failed');
    return 'It starts with the machine now.';
  }
  if (mac) mkdirSync(join(h.home, '.local/state/ah'), { recursive: true });

  const patience = h.patience?.server ?? 90_000;
  const start = async (files: File[]) => (mac ? startJobs(m, files) : startUnits(m));
  const said: string[] = [];
  // systemd starts one that fails over and over: the second time says enough.
  const failing = async () => {
    if (mac) return false;
    const is = (await m.run('systemctl', ['--user', 'show', 'ah.service', '-p', 'ActiveState,NRestarts']))?.out ?? '';
    return /ActiveState=(failed|inactive)/.test(is) || Number(is.match(/NRestarts=(\d+)/)?.[1] ?? 0) >= 2;
  };
  const differs = (f: File) => existsSync(f.path) && readFileSync(f.path, 'utf8') !== f.text;
  if (!existsSync(tmux.path)) write(tmux);
  if (differs(ah) || differs(tmux)) {
    if (!existsSync(ah.path)) write(ah);
    // One that's there may be set up on purpose: it gets to run first, and is replaced only if it can't.
    const error = await start([tmux, ah]);
    if (!error && (await until(answers, Math.min(patience, 30_000), failing))) return 'Started the service that was already installed.';
    for (const f of [ah, tmux].filter(differs)) {
      copyFileSync(f.path, `${f.path}.ah-backup`);
      said.push(`The one installed didn't start; it's kept as ${f.path}.ah-backup.`);
      write(f);
    }
  }
  write(ah);
  const error = await start([tmux, ah]);
  if (error) throw new Error(error);
  if (!(await until(answers, patience, failing))) throw new Error(`it's installed, and doesn't answer at http://localhost:${m.port} yet. Its log: ${mac ? join(h.home, '.local/state/ah/ah.log') : 'journalctl --user -u ah -n 40'}`);
  return [...said, `Running, at http://localhost:${m.port}.`].join('\n');
}

function write(f: File) {
  mkdirSync(dirname(f.path), { recursive: true });
  writeFileSync(f.path, f.text);
}

/** Starting tmux's unit when it already runs does nothing: sessions stay. Returns what went wrong. */
async function startUnits(m: Machine): Promise<string | null> {
  for (const args of [['daemon-reload'], ['enable', 'ah-tmux.service', 'ah.service'], ['start', 'ah-tmux.service'], ['restart', 'ah.service']]) {
    const r = await m.run('systemctl', ['--user', ...args]);
    if (r?.code !== 0) return `\`systemctl --user ${args.join(' ')}\` failed. Its log: journalctl --user -u ah -n 40`;
  }
  return null;
}

async function startJobs(m: Machine, [tmux, ah]: File[]): Promise<string | null> {
  const domain = `gui/${m.uid}`;
  const load = async (label: string, file: File) => (await m.run('launchctl', ['bootstrap', domain, file.path]))?.code === 0 || (await m.run('launchctl', ['print', `${domain}/${label}`]))?.code === 0;
  // tmux's job is never unloaded: sessions are its.
  if (!(await load(LABEL.tmux, tmux))) return `launchd refused ${tmux.path}. Run this in a terminal on the Mac itself, logged in`;
  if ((await m.run('launchctl', ['bootout', `${domain}/${LABEL.ah}`]))?.code === 0) await until(async () => (await m.run('launchctl', ['print', `${domain}/${LABEL.ah}`]))?.code !== 0, 10_000);
  return (await load(LABEL.ah, ah)) ? null : `launchd refused ${ah.path}. Run this in a terminal on the Mac itself, logged in`;
}

/** Whether a Tailscale check still isn't met, asked again now. */
const stillMissing = async (m: Machine, id: string) => (await reach(m, m.platform === 'darwin')).some((c) => c.id === id && c.state === 'missing');

async function tailscale(m: Machine, h: Hands, mac: boolean, sudo: boolean): Promise<string> {
  const root = (command: string, args: string[]) => (sudo ? h.show('sudo', [command, ...args]) : h.show(command, args));
  if (!(await m.run(m.tailscale, ['version']))) {
    if (mac && !m.has('brew')) throw new Error('Install Tailscale from https://tailscale.com/download, open it and sign in, then run `ah setup` again');
    const code = mac ? await h.show('brew', ['install', '--cask', 'tailscale-app']) : await h.show('sh', ['-c', 'curl -fsSL https://tailscale.com/install.sh | sh']);
    if (code !== 0 || !(await m.run(m.tailscale, ['version']))) throw new Error("Tailscale didn't install; what it said is above. https://tailscale.com/download has other ways");
  }
  if (mac) {
    await h.show('open', ['-a', 'Tailscale']);
    h.say("  Sign in from Tailscale's window (or its menu bar icon); this waits for it.");
  } else {
    // Its daemon may be installed and stopped: then nothing answers, not even that it's signed out.
    const status = await m.run(m.tailscale, ['status', '--json']);
    if (!status?.out.includes('BackendState')) await root('systemctl', ['enable', '--now', 'tailscaled']);
    h.say('  Open the link it prints (or scan the code) and sign in, as you will on your phone.');
    if ((await root(m.tailscale, ['up', '--qr', '--timeout=10m'])) !== 0) throw new Error("Tailscale didn't connect; what it said is above");
  }
  if (!(await until(async () => !(await stillMissing(m, 'tailscale')), h.patience?.signIn ?? 600_000))) throw new Error("Tailscale isn't connected yet. Sign in, then run `ah setup` again");
  return 'Connected.';
}

async function address(m: Machine, h: Hands): Promise<string> {
  const served = async () => (await reach(m, m.platform === 'darwin')).find((c) => c.id === 'address' && c.state === 'ok')?.detail;
  const already = await served();
  if (already) return already;
  const other = await taken(m);
  if (other) throw new Error(`Tailscale Serve already gives this machine's address to ${other}; that's left as it is. \`ah setup tailscale\` puts ah there instead`);
  const code = await h.show(m.tailscale, ['serve', '--bg', '--https=443', `http://127.0.0.1:${m.port}`]);
  const now = code === 0 ? await served() : undefined;
  if (!now) throw new Error('Tailscale Serve said no; what it said is above. If it gave a link, open it to turn on HTTPS for your tailnet, then run `ah setup` again');
  return now;
}

/** What Serve publishes at port 443 that isn't ah, if anything. */
async function taken(m: Machine): Promise<string | null> {
  const r = await m.run(m.tailscale, ['serve', 'status', '--json']);
  let cfg: { TCP?: Record<string, { TCPForward?: string }>; Web?: Record<string, { Handlers?: Record<string, { Proxy?: string; Path?: string }> }> } = {};
  try {
    cfg = JSON.parse(r?.out || '{}') ?? {};
  } catch {}
  const forward = cfg.TCP?.['443']?.TCPForward;
  if (forward) return forward;
  const root = Object.entries(cfg.Web ?? {}).find(([at]) => at.endsWith(':443'))?.[1].Handlers?.['/'];
  return root ? (root.Proxy ?? root.Path ?? 'something else') : null;
}

/** What's left once setup is through, and where to go from there. */
export async function ending(m: Machine, code: string | null, o: { tailscale: boolean }): Promise<string> {
  const r = await diagnose(m);
  const at = (id: string) => r.checks.find((c) => c.id === id);
  const later = o.tailscale ? ['device', 'agents'] : ['device', 'agents', 'tailscale', 'operator', 'address'];
  const left = r.checks.filter((c) => c.state === 'missing' && c.need !== 'optional' && !later.includes(c.id));
  const url = at('address')?.state === 'ok' ? at('address')!.detail : null;
  const lines = left.length ? ['Still to do:', ...left.map((c) => `  ✗ ${c.name}: ${c.detail}${c.fix ? `\n    → ${c.fix}` : ''}`), ''] : [];
  if (at('server')?.state !== 'ok') return [...lines, 'Run `ah setup` again once that is done: it goes on from there.'].join('\n');
  if (at('agents')?.state === 'missing') lines.push(`No agents here yet. ${at('agents')!.fix}.`, '');
  if (m.hub) return [...lines, `Ready: this machine runs sessions for ${m.hub}.`].join('\n');
  const how = code ? `and enter this code: ${code}   (it works once, for 10 minutes)` : 'and enter the code `ah auth code` gives';
  if (at('device')?.state === 'missing') lines.push(`On this machine: open http://localhost:${m.port} ${how}`);
  else lines.push(`On this machine: http://localhost:${m.port}`);
  if (url) lines.push(`On your phone: install Tailscale and sign in to the same account, then AgentHouse from the App Store.\n  Host address: ${url}\n  Setup code: \`ah auth code\` gives a new one for each device`);
  return lines.join('\n');
}
