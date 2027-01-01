# @ealush/agenthouse

The short way to install [Agent House](https://ealush.com/agent-house/): your coding
agents, working as a team on your own computer. You make the decisions.

```bash
npx @ealush/agenthouse
```

That checks this machine, downloads the Agent House release this installer version is
pinned to into `~/code/ah`, then runs its setup, which lists what it will do and asks
before changing anything. An existing checkout is only updated when its origin is
verified to be the Agent House repository, and never moved backwards. Conversations
use your existing agent subscriptions; there is no Agent House account and no
analytics.

You need a Linux computer or a Mac that stays on, with `git`, `tmux`, `curl`, a C
compiler and Node 23.6+. If `pnpm` 11+ is missing, the installer uses a temporary,
exact-version copy for the build and installs nothing globally.

Options: `--dir DIR`, `--yes`, `--no-tailscale`, `--dry-run`. Source and docs:
<https://github.com/ealush/agent-house>.
