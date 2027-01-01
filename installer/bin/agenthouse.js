#!/usr/bin/env node
// `npx agenthouse`: the short way in. It checks this machine, downloads Agent House
// into ~/code/ah (or --dir), then hands over to that checkout's own `ah setup`, which
// lists what it will do and asks before it changes anything. This installer itself
// changes nothing until you agree, and never installs tools globally: a missing pnpm
// is covered by a temporary shim over `npx pnpm@11` for this run only.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { REPO, dirPlan, parseArgs, planLines, prerequisites } from '../lib/plan.js';

const HELP = `Install Agent House on this computer.

  npx agenthouse [--dir DIR] [--yes] [--no-tailscale] [--dry-run]

  --dir DIR       where Agent House lives (default ~/code/ah)
  --yes           don't ask; setup still can't enter your password or sign in to Tailscale
  --no-tailscale  leave Tailscale out, to try Agent House on this computer only
  --dry-run       check this machine and say what would happen; change nothing

Agent House needs a Linux computer or a Mac that stays on, with git, tmux, curl,
a C compiler and Node 23.6+. Conversations use your existing agent subscriptions.
Docs: https://ealush.com/agent-house/`;

function probe(command, args = ['--version']) {
  const r = spawnSync(command, args, { encoding: 'utf8' });
  if (r.error || r.status !== 0) return null;
  return (r.stdout || r.stderr || '').match(/\d+(?:\.\d+)+/)?.[0] ?? 'present';
}

async function agreed(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(y|yes|)$/i.test((await rl.question(question)).trim());
  } catch {
    return false;
  } finally {
    rl.close();
  }
}

function run(command, args, opts = {}) {
  console.log(`  $ ${[command, ...args].join(' ')}`);
  const r = spawnSync(command, args, { stdio: 'inherit', ...opts });
  return r.status ?? 1;
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
    return;
  }
  if (o.help) return console.log(HELP);

  const dir = resolve((o.dir ?? '~/code/ah').replace(/^~(?=\/|$)/, homedir()));
  const found = {
    git: probe('git'),
    tmux: probe('tmux', ['-V']),
    curl: probe('curl'),
    cc: probe('cc'),
    pnpm: probe('pnpm'),
  };
  const { blockers, notes } = prerequisites({ platform: process.platform, node: process.version, found });
  if (blockers.length) {
    console.error('Install these first, then run `npx agenthouse` again. Nothing was changed.');
    for (const b of blockers) console.error(`  ${b.name}: ${b.detail}\n    → ${b.fix}`);
    process.exitCode = 1;
    return;
  }

  const exists = existsSync(dir);
  const empty = exists && readdirSync(dir).length === 0;
  let isCheckout = false;
  if (exists && !empty) {
    try {
      isCheckout = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name === 'agent-house' && existsSync(join(dir, 'bin/ah.js'));
    } catch {}
  }
  const action = dirPlan({ exists, empty, isCheckout });
  if (action === 'refuse') {
    console.error(`${dir} already holds something that is not Agent House, so it is left alone. Nothing was changed.\nPick another folder: npx agenthouse --dir ~/code/ah`);
    process.exitCode = 1;
    return;
  }

  const pnpmShim = notes.length > 0;
  console.log(`Agent House installer${o.dryRun ? ' (dry run)' : ''} will:`);
  for (const [i, line] of planLines({ dir, action, tailscale: o.tailscale, pnpmShim }).entries()) console.log(`  ${i + 1}. ${line}`);
  for (const note of notes) console.log(`  (${note})`);
  if (o.dryRun) return console.log('Dry run: nothing was changed.');
  if (!o.yes) {
    if (!process.stdin.isTTY) {
      console.error('Nothing was changed. `npx agenthouse --yes` does this.');
      process.exitCode = 1;
      return;
    }
    if (!(await agreed('\nGo ahead? [Y/n] '))) return console.log('Nothing was changed.');
  }

  if (action === 'clone') {
    mkdirSync(join(dir, '..'), { recursive: true });
    if (run('git', ['clone', '--single-branch', REPO, dir]) !== 0) {
      console.error('The download failed; what git said is above. Nothing else was changed.');
      process.exitCode = 1;
      return;
    }
  } else if (run('git', ['-C', dir, 'pull', '--ff-only']) !== 0) {
    console.error('Updating failed; what git said is above. Setup was not run.');
    process.exitCode = 1;
    return;
  }

  // A pnpm for this run only: a shim in a temp folder, first on the PATH setup inherits.
  let shimDir = null;
  const env = { ...process.env };
  if (pnpmShim) {
    shimDir = mkdtempSync(join(tmpdir(), 'agenthouse-pnpm-'));
    const shim = join(shimDir, 'pnpm');
    writeFileSync(shim, '#!/bin/sh\nexec npx -y pnpm@11 "$@"\n');
    chmodSync(shim, 0o755);
    env.PATH = `${shimDir}${delimiter}${env.PATH ?? ''}`;
  }
  try {
    const args = [join(dir, 'bin/ah.js'), 'setup', ...(o.yes ? ['--yes'] : []), ...(o.tailscale ? [] : ['--no-tailscale'])];
    process.exitCode = run(process.execPath, args, { cwd: dir, env });
  } finally {
    if (shimDir) rmSync(shimDir, { recursive: true, force: true });
  }
}

await main();
