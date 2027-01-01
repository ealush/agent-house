// Pure decisions for the npx installer: argument parsing, prerequisite verdicts and the
// install plan. The bin does the looking and the running; everything here is testable
// without a machine.

export const REPO = 'https://github.com/ealush/agent-house.git';
export const MIN_NODE = [23, 6];
export const MIN_PNPM = [11, 0];

export function parseArgs(argv) {
  const o = { dir: null, yes: false, dryRun: false, tailscale: true, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--yes' || a === '-y') o.yes = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--no-tailscale') o.tailscale = false;
    else if (a === '--help' || a === '-h' || a === 'help') o.help = true;
    else if (a === '--dir') {
      if (!argv[i + 1]) throw new Error('--dir needs a folder: npx agenthouse --dir ~/code/ah');
      o.dir = argv[++i];
    } else if (a.startsWith('--dir=')) o.dir = a.slice('--dir='.length);
    else if (a === 'setup' || a === 'install') continue; // `npx agenthouse setup` reads naturally too
    else throw new Error(`agenthouse doesn't know ${JSON.stringify(a)}: npx agenthouse [--dir DIR] [--yes] [--no-tailscale] [--dry-run]`);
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
 * for (a temporary shim over `npx pnpm@11`), so missing pnpm is a note, not a blocker.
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
    notes.push('pnpm 11+ is not installed; the installer will use a temporary copy (npx pnpm@11) for this run and change nothing globally. Install it for updates: mise use -g pnpm@latest');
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

export function planLines({ dir, action, tailscale, pnpmShim }) {
  const lines = [
    action === 'clone'
      ? `Download Agent House into ${dir} (git clone --single-branch)`
      : `Update the Agent House checkout in ${dir} (git pull --ff-only)`,
  ];
  if (pnpmShim) lines.push('Use a temporary pnpm (npx pnpm@11) for the build; nothing is installed globally');
  lines.push(`Run its setup, which lists its own steps and asks before changing anything${tailscale ? '' : ' (without Tailscale)'}`);
  return lines;
}
