#!/usr/bin/env node
// `npx @ealush/agenthouse`: the short way in. It checks this machine, downloads the
// Agent House release this installer version is pinned to (`installer/v<version>`, not
// whatever main holds today) into ~/code/ah (or --dir), then hands over to that
// checkout's own `ah setup`, which lists what it will do and asks before it changes
// anything. An existing checkout is only touched when its origin is verified to be
// this repository, it is on main, and it can fast-forward to the pinned release (or
// is already past it). This installer itself changes nothing until you agree, and
// never installs tools globally: a missing pnpm is covered by a temporary shim over
// an exact `npx pnpm@<version>` for this run only.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { COMMAND, PNPM_VERSION, REPO, dirPlan, isRepoRemote, movePlan, parseArgs, planLines, prerequisites, releaseTag } from '../lib/plan.js';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const TAG = releaseTag(VERSION);

const HELP = `Install Agent House on this computer.

  ${COMMAND} [--dir DIR] [--yes] [--no-tailscale] [--dry-run]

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

/** git in `dir`, quietly: its trimmed output, or null when git refuses. */
function git(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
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

function refuse(message) {
  console.error(`${message}\nNothing was changed.`);
  process.exitCode = 1;
}

/**
 * Fetch the pinned release into `dir` and say its commit, or null when the tag is not
 * there. Fetching main alongside keeps origin/main current for `ah update`, which
 * follows main from the pinned start.
 */
function fetchRelease(dir) {
  if (run('git', ['-C', dir, 'fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main', `+refs/tags/${TAG}:refs/tags/${TAG}`]) !== 0) return null;
  return git(dir, ['rev-parse', `${TAG}^{commit}`]);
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
    console.error(`Install these first, then run \`${COMMAND}\` again. Nothing was changed.`);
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
    return refuse(`${dir} already holds something that is not Agent House, so it is left alone.\nPick another folder: ${COMMAND} --dir ~/code/ah`);
  }
  if (action === 'update') {
    // Before anything is pulled or run from it: this checkout must be this
    // repository's, on main, with no tracked changes of its own to lose.
    const origin = git(dir, ['remote', 'get-url', 'origin']);
    if (!isRepoRemote(origin)) {
      return refuse(`${dir} looks like Agent House but its origin is ${origin ?? 'not set'}, not ${REPO}, so it is left alone and its setup is not run.\nPick another folder: ${COMMAND} --dir ~/code/ah`);
    }
    const branch = git(dir, ['branch', '--show-current']);
    if (branch !== 'main') {
      return refuse(`${dir} is on ${branch ? `branch ${branch}` : 'a detached commit'}, not main. Switch it back to main, or pick another folder: ${COMMAND} --dir ~/code/ah`);
    }
    if (git(dir, ['status', '--porcelain', '--untracked-files=no']) !== '') {
      return refuse(`${dir} has changes of its own. Commit or discard them first, so updating cannot lose them.`);
    }
  }

  const pnpmShim = notes.length > 0;
  console.log(`Agent House installer ${VERSION}${o.dryRun ? ' (dry run)' : ''} will:`);
  for (const [i, line] of planLines({ dir, action, tailscale: o.tailscale, pnpmShim, tag: TAG }).entries()) console.log(`  ${i + 1}. ${line}`);
  for (const note of notes) console.log(`  (${note})`);
  if (o.dryRun) return console.log('Dry run: nothing was changed.');
  if (!o.yes) {
    if (!process.stdin.isTTY) {
      console.error(`Nothing was changed. \`${COMMAND} --yes\` does this.`);
      process.exitCode = 1;
      return;
    }
    if (!(await agreed('\nGo ahead? [Y/n] '))) return console.log('Nothing was changed.');
  }

  if (action === 'clone') {
    mkdirSync(join(dir, '..'), { recursive: true });
    // Clone main single-branch (the other branches hold about a gigabyte of
    // screenshots), then put local main on the pinned release before any of it runs.
    // Local main, not a detached tag: `ah update` follows main and refuses detached.
    const cloned = run('git', ['clone', '--single-branch', '--branch', 'main', REPO, dir]) === 0;
    const release = cloned ? fetchRelease(dir) : null;
    const pinned =
      release &&
      run('git', ['-C', dir, 'checkout', '-B', 'main', release]) === 0 &&
      run('git', ['-C', dir, 'branch', '--set-upstream-to=origin/main', 'main']) === 0 &&
      git(dir, ['rev-parse', 'HEAD']) === release;
    if (!pinned) {
      // Only the folder this run just made is removed; setup never ran from it.
      rmSync(dir, { recursive: true, force: true });
      console.error(`The download of release ${TAG} failed; what git said is above. Setup was not run and the partial download was removed.`);
      process.exitCode = 1;
      return;
    }
  } else {
    const release = fetchRelease(dir);
    if (!release) {
      console.error(`Release ${TAG} could not be fetched from ${REPO}; what git said is above. Setup was not run.`);
      process.exitCode = 1;
      return;
    }
    const move = movePlan({
      headIsTagAncestor: git(dir, ['merge-base', '--is-ancestor', 'HEAD', release]) !== null,
      tagIsHeadAncestor: git(dir, ['merge-base', '--is-ancestor', release, 'HEAD']) !== null,
    });
    if (move === 'refuse') {
      console.error(`${dir} and release ${TAG} have diverged, so the checkout is not moved and setup is not run. Sort it out by hand, then run this again.`);
      process.exitCode = 1;
      return;
    }
    if (move === 'move' && run('git', ['-C', dir, 'merge', '--ff-only', release]) !== 0) {
      console.error('Updating failed; what git said is above. Setup was not run.');
      process.exitCode = 1;
      return;
    }
    if (move === 'keep') console.log(`  ${dir} is already at or past release ${TAG}; it is left where it is.`);
  }

  // A pnpm for this run only: a shim in a temp folder, first on the PATH setup inherits.
  let shimDir = null;
  const env = { ...process.env };
  if (pnpmShim) {
    shimDir = mkdtempSync(join(tmpdir(), 'agenthouse-pnpm-'));
    const shim = join(shimDir, 'pnpm');
    writeFileSync(shim, `#!/bin/sh\nexec npx -y pnpm@${PNPM_VERSION} "$@"\n`);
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
