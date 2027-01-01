// Pure decisions for the npx installer: argument parsing, prerequisite verdicts and the
// install plan. The bin does the looking and the running; everything here is testable
// without a machine.

// The owner's name preference, in order. `agenthouse` is first despite the risk: npm
// refuses a new unscoped name that differs from an existing one in punctuation only,
// and `agent-house` is taken, so the bootstrap publish may be rejected as too similar.
// Only a publish attempt settles it. If it is refused, the fallbacks are `ahouse`, then
// `ai-house`, and the scoped name only if all three fail (installer/PUBLISHING.md).
// Whichever name wins, this constant, package.json and the docs are renamed to it
// before merge; the command it installs is always `agenthouse` (package.json `bin`).
export const NAME_PREFERENCE = ['agenthouse', 'ahouse', 'ai-house', '@ealush/agenthouse'];
export const PACKAGE = NAME_PREFERENCE[0];
export const COMMAND = `npx ${PACKAGE}`;
export const REPO = 'https://github.com/ealush/agent-house.git';
export const MIN_NODE = [23, 6];
export const MIN_PNPM = [11, 0];
// Exact, never a floating major: the shim downloads this pnpm and runs the build with
// it, so what a given installer version does must not change under it. Bump it with
// installer releases, after CI has run the workspace on it.
export const PNPM_VERSION = '11.29.2';

/**
 * The git tag a published installer installs: `installer/v<its own version>`, pushed
 * before that version is published (installer/PUBLISHING.md). The installer is
 * versioned and provenance-attested; the checkout it runs setup from is pinned to the
 * same release, not whatever `main` holds on the day. `ah update` moves the host to
 * main afterwards, as it does for a hand clone.
 */
export const releaseTag = (version) => `installer/v${version}`;

/**
 * Is `url` this repository's origin, in any spelling git accepts for it? An existing
 * checkout is only updated and run when its origin is exactly this repository: a
 * folder that merely looks like Agent House must never have its setup run, and a
 * checkout pointing elsewhere must never be pulled into. Compared as host + path, so
 * https, ssh and the scp-like form all count, and a lookalike host or another
 * repository does not.
 */
export function isRepoRemote(url) {
  if (typeof url !== 'string') return false;
  const m = url
    .trim()
    .match(/^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|(?:[^@/]+@)?([^/:]+):)(.+?)\/?$/);
  if (!m) return false;
  const host = (m[1] ?? m[2]).toLowerCase();
  const path = m[3].replace(/\.git$/, '').toLowerCase();
  return host === 'github.com' && path === 'ealush/agent-house';
}

export function parseArgs(argv) {
  const o = { dir: null, yes: false, dryRun: false, tailscale: true, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--yes' || a === '-y') o.yes = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--no-tailscale') o.tailscale = false;
    else if (a === '--help' || a === '-h' || a === 'help') o.help = true;
    else if (a === '--dir') {
      if (!argv[i + 1]) throw new Error(`--dir needs a folder: ${COMMAND} --dir ~/code/ah`);
      o.dir = argv[++i];
    } else if (a.startsWith('--dir=')) o.dir = a.slice('--dir='.length);
    else if (a === 'setup' || a === 'install') continue; // `npx agenthouse setup` reads naturally too
    else throw new Error(`agenthouse doesn't know ${JSON.stringify(a)}: ${COMMAND} [--dir DIR] [--yes] [--no-tailscale] [--dry-run]`);
  }
  return o;
}

export const atLeast = (v, [major, minor]) => {
  const [a = 0, b = 0] = String(v).replace(/^v/, '').split('.').map(Number);
  return a > major || (a === major && b >= minor);
};

/**
 * Prerequisite verdicts from what the bin found. `found` maps a tool to its version
 * string, or null when it isn't there. pnpm is the one tool the installer can stand in
 * for (a temporary shim over `npx pnpm@<exact>`), so missing pnpm is a note, not a blocker.
 */
export function prerequisites({ platform, node, found }) {
  const mac = platform === 'darwin';
  const blockers = [];
  const notes = [];
  if (platform !== 'linux' && !mac)
    blockers.push({ name: 'Operating system', detail: `Agent House runs on Linux or a Mac; this is ${platform}`, fix: 'Run this on the Linux computer or Mac that stays on' });
  if (!atLeast(node, MIN_NODE))
    blockers.push({ name: 'Node', detail: `${node} is too old: Agent House needs 23.6 or newer`, fix: 'Install Node 26 from https://nodejs.org, or: mise use -g node@26 (https://mise.jdx.dev)' });
  const tool = (id, name, why, fix) => {
    if (!found[id]) blockers.push({ name, detail: `not installed: ${why}`, fix });
  };
  tool('git', 'Git', 'it downloads and updates Agent House', mac ? 'xcode-select --install' : 'Install git with your system package manager');
  tool('tmux', 'tmux', 'it keeps your sessions running', mac ? 'brew install tmux' : 'Install tmux with your system package manager');
  tool('curl', 'curl', 'setup and agents use it', mac ? 'curl ships with macOS; something is off with your PATH' : 'Install curl with your system package manager');
  tool('cc', 'C compiler', 'it builds the terminal library', mac ? 'xcode-select --install' : 'Install a C compiler, make and python3 with your system package manager');
  if (!found.pnpm || !atLeast(found.pnpm, MIN_PNPM))
    notes.push(`pnpm 11+ is not installed; the installer will use a temporary copy (npx pnpm@${PNPM_VERSION}) for this run and change nothing globally. Install it for updates: mise use -g pnpm@${PNPM_VERSION}`);
  return { blockers, notes };
}

/**
 * What installing into `dir` means, given what is already there:
 * 'clone' (nothing or an empty folder), 'update' (an Agent House checkout),
 * 'refuse' (something else lives there; never touch it).
 */
export function dirPlan({ exists, empty, isCheckout }) {
  if (!exists || empty) return 'clone';
  return isCheckout ? 'update' : 'refuse';
}

/**
 * How an existing checkout meets this installer's pinned release: 'move' when it is
 * behind the tag (fast-forward only), 'keep' when it already holds the tag or
 * something newer (an installer never moves a host backwards), 'refuse' when the two
 * have diverged and only the owner can say which wins.
 */
export function movePlan({ headIsTagAncestor, tagIsHeadAncestor }) {
  if (headIsTagAncestor && !tagIsHeadAncestor) return 'move';
  if (tagIsHeadAncestor) return 'keep';
  return 'refuse';
}

export function planLines({ dir, action, tailscale, pnpmShim, tag }) {
  const lines = [
    action === 'clone'
      ? `Download Agent House release ${tag} into ${dir} (git clone --single-branch, pinned to that tag)`
      : `Bring the Agent House checkout in ${dir} up to release ${tag} if it is behind it (fast-forward only, never backwards; its origin is verified first)`,
  ];
  if (pnpmShim) lines.push(`Use a temporary pnpm (npx pnpm@${PNPM_VERSION}) for the build; nothing is installed globally`);
  lines.push(`Run its setup, which lists its own steps and asks before changing anything${tailscale ? '' : ' (without Tailscale)'}`);
  return lines;
}
