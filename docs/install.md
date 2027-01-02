# Install Agent House

Agent House has two parts:

- **The host** is the computer your agents run on. It runs the `ah` server. Set this up first.
- **Clients** are what you reach it from: a browser, the iPhone and iPad app, or the Mac app.

**On this page:** [tools](#1-get-the-tools) · [host](#2-set-up-the-host) · [sign in](#3-sign-in) ·
[other devices](#4-add-your-other-devices) · [Mac app](#the-mac-app) · [update](#update) ·
[fix problems](#fix-problems) · [uninstall](#uninstall)

## 1. Get the tools

The host is a Linux computer or a Mac that stays on. It needs:

| Tool | Version | Why |
|---|---|---|
| `git`, `curl` | any | download and update Agent House |
| `tmux` | any recent | keeps your sessions running |
| C compiler, `make`, `python3` | any | builds the terminal library |
| [Node](https://nodejs.org) | 23.6 or newer, 26 recommended | runs the server |
| [pnpm](https://pnpm.io/installation) | 11 or newer | installs packages |
| [Tailscale](https://tailscale.com/download) | current | reaches the host from other devices (setup can install it) |

On a Mac, `xcode-select --install` gives you the compiler. On Linux, use your package manager.

If you don't have Node or pnpm, [mise](https://mise.jdx.dev) installs both:

```bash
curl https://mise.run | sh
~/.local/bin/mise use -g node@26 pnpm@11.29.2
export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"   # add this line to your shell profile too
```

You also need at least one [agent](agents.md), installed and signed in as usual. Agent House works with
a plain shell if you have none.

## 2. Set up the host

```bash
npx agenthouse
```

That checks the tools above, downloads the Agent House release that installer version
is pinned to into `~/code/ah`, then runs setup. An existing checkout there is only
updated when its origin is verified to be the Agent House repository, and never moved
backwards. A missing pnpm is covered by a temporary, exact-version copy for that run;
nothing is installed globally. Options: `--dir DIR`, `--yes`, `--no-tailscale`,
`--dry-run`.

Or clone it yourself:

```bash
git clone --single-branch https://github.com/ealush/agent-house.git ~/code/ah
cd ~/code/ah
node bin/ah.js setup
```

Keep `--single-branch`. The other branches hold about a gigabyte of screenshots.

Setup lists what this computer still needs, asks once, then:

1. installs packages and builds the web page;
2. puts the `ah` command in `~/.local/bin`, and makes `~/code` if you have no projects folder;
3. runs Agent House in the background, with systemd on Linux or launchd on a Mac. Your sessions get a
   service of their own, so they outlive its restarts;
4. adds [hooks](agents.md#hooks) to Claude Code and Codex, if you have them;
5. installs Tailscale, asks you to sign in, and gives the host an `https` address on your network.

It leaves alone what already works, and you can run it again at any time.

| Option | What it does |
|---|---|
| `ah setup --no-tailscale` | Leaves Tailscale out, to try Agent House on this computer only |
| `ah setup --yes` | Doesn't ask. For scripts and agents. It can't enter your password or sign in to Tailscale for you |

> [!NOTE]
> The `https` address uses a public certificate, so the names of your computer and your Tailscale
> network appear in public certificate logs. Only your own devices can open the address.

To do it by hand instead, follow the comments in the unit files in
[`apps/server/contrib`](../apps/server/contrib). To run it once in a terminal, use `pnpm build && pnpm start`.

## 3. Sign in

Every device signs in once with a code that only the host can make:

```bash
ah auth code      # works once, for 10 minutes
```

On the host, open **<http://localhost:7681>**, enter the code and create a passkey. Use `localhost`, not
`127.0.0.1`: a passkey belongs to a name.

Once one device is signed in, it can make codes for others in **Settings → Security**.

## 4. Add your other devices

Install [Tailscale](https://tailscale.com/download) on each device and sign in **as the same user** as on
the host. Agent House refuses other users and tagged devices.

Your host's address looks like `https://<computer>.<network>.ts.net`. `ah doctor` shows it.

### iPhone and iPad

1. Get [AgentHouse from the App Store](https://apps.apple.com/app/agenthouse/id6834570872) (iOS and
   iPadOS 26 or later).
2. Enter the host's address, a new code from `ah auth code`, and a name for the device.
3. Tap **Connect**. The device makes its own key and keeps it behind Face ID or Touch ID.

### Any browser

Open the host's address, enter a new code and create a passkey. On iPhone and iPad, **Share → Add to
Home Screen** installs it like an app.

### Notifications

Turn them on for each device in **Settings → Notifications**.

On iPhone and iPad, **use the Home Screen web app for alerts while it's closed**. The App Store app can
only alert you while it's running: Apple delivers an app's notifications only with its developer's key,
which your host doesn't have. If you [build the app yourself](apps.md#notifications),
your own key works.

### Set up Tailscale by hand

`ah setup` does this for you. By hand:

```bash
sudo tailscale up                        # Linux. On a Mac, sign in from the Tailscale app
sudo tailscale set --operator=$USER      # Linux: lets Agent House use Tailscale without sudo
ah setup tailscale                       # prints the host's address
```

## The Mac app

1. [Download Agent House for Mac](https://github.com/ealush/agent-house/releases/latest/download/Agent-House.dmg). It needs macOS 26 or later.
2. Open the file and drag **Agent House** into **Applications**.
3. Open it from Applications.

It's signed, and Apple has checked it: macOS only asks once whether to open a download. To update it, download it again and replace
the old one: your sign-ins and settings stay. Every version is on the
[releases page](https://github.com/ealush/agent-house/releases), with its SHA-256.

It opens with two choices:

- **This Mac** makes this Mac the host. **Set Up This Mac** installs what's missing first, in a terminal on
  the page: Homebrew (it asks for your Mac password), then the tools above. It uses `~/code/ah` or its own
  copy in `~/.local/share/ah/server`. Homebrew no longer installs on a Mac with an Intel processor: there,
  install the tools yourself first.
- **Another Host** connects to a host you already have, as on the iPhone.

To build it yourself instead, you need Xcode 26+ signed in to your Apple Account, XcodeGen
(`brew install xcodegen`), and your own team and bundle ID in `apps/ios/Config/Local.xcconfig` (copy
`Local.xcconfig.example`). Then `apps/ios/scripts/mac-install.sh` builds it into `/Applications`.

## Update

```bash
ah update              # or Settings → System → Version
ah update --check      # only look
```

This moves the host to the newest `main`, builds it and restarts. Your sessions keep running. If the new
version doesn't answer within three minutes, Agent House goes back to the version that worked, database
included, and tells you why.

Before each database change it saves a copy in `~/.local/state/ah/backups/migrate/` and keeps the two
newest. If Agent House is stopped in the middle of a change (a reboot, a power cut), the next start
puts that copy back and tries again. The copy needs as much free space as the database. Without it, or when
the database can't be read, Agent House doesn't start: it changes nothing, and says why and where the newest
copy is.

A copy goes back only while no other program is writing in the database. After an update that didn't come up,
Agent House waits for that as long as it takes, then starts again by itself. Until then `ah doctor` and
`systemctl --user status ah` (`~/.local/state/ah/ah.log` on a Mac) say what it's waiting for, and the command
that ends the wait.

With [several computers joined together](features.md#several-computers), updating the main one updates the
others too. Set `"updatesFromHub": false` on a computer to stop that.

If the server isn't running, update by hand. Nothing undoes this one if it fails:

```bash
cd ~/code/ah && git pull && pnpm build
systemctl --user restart ah              # Linux
```

Updating from before 21 November 2026? Read [the notes on that move](releases/2026-11-21-monorepo.md) first.

## Fix problems

Start with `ah doctor`. It checks everything setup does and prints the command that fixes each problem.

| Problem | Try |
|---|---|
| `ah: command not found` | Add `~/.local/bin` to your `PATH`, or run `node ~/code/ah/bin/ah.js` |
| The page doesn't open on the host | `ah doctor`. On Linux, read the log with `journalctl --user -u ah -f` |
| No passkey prompt | Open `http://localhost:7681`, not `127.0.0.1` |
| "403" on another device | Sign in to Tailscale there as the same user as the host. Tagged devices are refused |
| Setup prints a Tailscale link | Open it to turn on HTTPS for your network, then run `ah setup` again |
| The code doesn't work | Codes work once, for 10 minutes. Make another with `ah auth code` |
| You lost every passkey | Run `ah auth code` on the host and sign in again |
| An agent is missing from New session | Its command must be on the `PATH` your shell has. See [Agents](agents.md) |
| An agent always looks idle, or never asks | Install the [hooks](agents.md#hooks): `ah hooks install` |

Still stuck? [Open an issue](https://github.com/ealush/agent-house/issues) with the output of `ah doctor`.
Remove names you don't want to share.

## Uninstall

**This ends every running session.** Your code and your agents' own history stay.

```bash
ah setup tailscale --off                 # stop sharing it on your network
ah hooks uninstall                       # take the hooks out of Claude Code and Codex
```

Then stop the services. On Linux:

```bash
systemctl --user disable --now ah ah-tmux
rm ~/.config/systemd/user/ah.service ~/.config/systemd/user/ah-tmux.service
systemctl --user daemon-reload
```

On a Mac:

```bash
launchctl bootout gui/$(id -u)/dev.ealush.ah
launchctl bootout gui/$(id -u)/dev.ealush.ah-tmux
rm ~/Library/LaunchAgents/dev.ealush.ah.plist ~/Library/LaunchAgents/dev.ealush.ah-tmux.plist
```

Last, delete what you don't want to keep:

| Path | What it is |
|---|---|
| `~/.local/bin/ah` | the command |
| `~/code/ah` | the program |
| `~/.config/ah` | your configuration |
| `~/.local/state/ah` | sign-ins, session history, queued messages, saved keys |
| `~/.cache/ah` | uploads |
| `~/spaces` | your [Spaces](features.md#spaces): preferences, memory and files. Look before you delete |
