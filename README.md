<p align="center">
  <img src="apps/server/web/public/icon.svg" width="80" height="80" alt="Agent House logo: an arrow up that reads as a house">
</p>

<h1 align="center">Agent House</h1>

<p align="center"><strong>Your coding agents, working as a team. You make the decisions.</strong></p>

<p align="center">
  <a href="https://ealush.com/agent-house/"><strong>Website</strong></a> ·
  <a href="#install"><strong>Install</strong></a> ·
  <a href="https://apps.apple.com/app/agenthouse/id6834570872">iPhone and iPad</a> ·
  <a href="docs/features.md">Features</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <a href="https://apps.apple.com/app/agenthouse/id6834570872"><img src="https://img.shields.io/itunes/v/6834570872?style=flat&label=App%20Store&color=d81b60" alt="Version on the App Store"></a>
  <img src="https://img.shields.io/badge/runs%20on-Linux%20%7C%20macOS-555?style=flat" alt="Runs on Linux and macOS">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/hero-light.webp">
    <img src="docs/images/hero-dark.webp" width="100%" alt="The Agent House Inbox on a desktop, with a phone in front of it. On both, an agent asks to run ./keys/rotate.sh, with buttons to allow or refuse. Below it are the sessions that are working and finished.">
  </picture>
</p>

Claude Code, Codex, Gemini and [13 more](#supported-agents) run on your own computer, talk to each
other, and escalate only what needs you. One session can manage the others. You assign, review and
decide from your phone, iPad or browser.

Agent House (`ah`) does not run its own model, and it is not just a dashboard. It runs the real
command-line tools you already subscribe to, signed in to your own accounts, and gives them a shared
place to work. One Inbox shows who is waiting for you, who is working and who is done, with the ones
that need you first.

## What you get

- **Agents that work together.** They can start, message and wait for each other across models, or work
  under one that runs the show and escalates only the decisions that are yours.
- **One Inbox for every agent.** See who is waiting for you, who is working and who is done.
- **Answer from anywhere.** Approve a command, pick an option or write back from a browser, iPhone,
  iPad, Mac or terminal.
- **Sessions that don't die.** They live in [tmux](https://github.com/tmux/tmux). Close the laptop, lose
  the connection or restart Agent House, and they keep running.
- **Agents that don't collide.** In a git project, each new session gets its own branch and folder.
- **Your subscriptions.** Conversations use the subscriptions you already pay for. Agent House drives
  the real command-line tools and never resells tokens. API keys are only for optional features such as
  Side chat, the AI reviewer and speech.
- **Private by design.** No account, no cloud, no tracking. Your devices connect over your own
  [Tailscale](https://tailscale.com) network and sign in with a passkey.

## A team of agents, with a Chief of Staff

<p align="center">
  <img src="docs/images/chief.gif" width="100%" alt="You ask the Chief of Staff to ship saved searches. It starts three sessions: Claude Code and Codex on one computer, and Claude Code on another. One worker messages back that the API is ready, and the Chief tells the next one to start.">
</p>

- **[Spaces](docs/features.md#spaces)** group sessions from any number of projects, with shared instructions,
  memory and files.
- **[A Chief of Staff](docs/features.md#chief-of-staff)** runs a Space. Tell it what you want. It starts the
  other agents, hands out the work, follows it and reports back.
- **[Sessions talk to each other](docs/features.md#agents-working-together).** Claude Code can message Codex,
  even on another computer. You always see who said what.

The Chief is a normal session with instructions to manage the others, running in a Space. How much it
decides alone is up to those instructions. Set it cautious and it will sometimes send back work you
would have approved. That false block costs a glance. A false "done" costs the bug.

## How is this different?

There are good tools in this wave, and some may fit you better.
[T3 Code](https://t3code.org/) is a polished control plane with desktop, web and phone clients.
[Orca](https://onorca.dev) is a full agent IDE with parallel worktrees, coordinator agents and mobile
companions. [Herdr](https://herdr.dev) keeps agents running across your machines, lets them run
helpers, and lets your agent reshape the app itself.

We share a lot of ground: agents you already subscribe to, parallel sessions, phone access, worktrees
and diffs in varying forms. None of that is unique here. [Nadir](https://getnadir.com/) is a
different category again: it routes each task to a cheaper model, which can sit beside any of these.

Agent House is the take shaped by how its author develops at Meta: a Space per project, a Chief that
escalates decisions, and your phone as the place you make them. Checked against their homepages on
Jan 1, 2027.

- **Spaces and a Chief.** Sessions for a project share instructions, memory, files and tasks. The
  Chief is a normal session you instruct, and how much it decides alone is up to those instructions.
- **Mail you can read.** Sessions message each other across models and machines, and you see who said
  what. Underneath, every session is a real tmux session you can attach to.
- **Yours, end to end.** Self-hosted on your computer, reached over your own Tailscale network, signed
  in with a passkey. No Agent House account, no analytics. Native iPhone and iPad, plus any browser.

## Features

<table>
<tr>
<td width="50%">

### Answer from your phone

The command or question with the agent's own answers as buttons, and a warning when part of it may be
missing. Get a notification when an agent needs you, answer in two taps, and it carries on.

[Docs →](docs/features.md#inbox)

</td>
<td width="50%" align="center"><img src="docs/images/answer-from-phone.gif" width="62%" alt="On a phone: answering an agent's two questions, then allowing another agent's command. The count of sessions that need you drops from three to one."></td>
</tr>
<tr>
<td width="50%">

### Chat or terminal

Read a clean conversation with diffs, plans and buttons, or switch to the real terminal. It's the same
live session, and nothing restarts.

[Docs →](docs/features.md#sessions)

</td>
<td width="50%"><img src="docs/images/steer.gif" width="100%" alt="In a chat: pressing a suggested reply. The agent reads a file, makes two edits, runs the tests and reports the result."></td>
</tr>
<tr>
<td width="50%">

### Files and live preview

Browse a session's files, upload and download, and open pictures and documents. Preview the site your agent
is building from any device, with live reload.

[Docs →](docs/features.md#files-diff-and-preview)

</td>
<td width="50%"><img src="docs/images/close-files.webp" width="100%" alt="Two side panels: a project's files, and a live preview of the page the agent is building."></td>
</tr>
<tr>
<td width="50%">

### All your computers, one Inbox

Join another Linux computer or Mac, and pick where each session runs. Move a session to another computer and
it goes on in the same conversation.

[Docs →](docs/features.md#several-computers)

</td>
<td width="50%"><img src="docs/images/close-machines.webp" width="100%" alt="New session: a row of agents, a project, and a menu to pick which of two computers it runs on."></td>
</tr>
<tr>
<td width="50%">

### Switch agents mid-conversation

Hit a limit in Claude Code? Continue in Codex, or most other agents. You see what carries over first, and the
original stays as it was.

[Docs →](docs/features.md#continue-in-another-agent)

</td>
<td width="50%"><img src="docs/images/close-continue.webp" width="100%" alt="Continue in Codex: what carries over from the Claude Code conversation, with a choice of model and effort."></td>
</tr>
<tr>
<td width="50%">

### Review stacked pull requests

Go one layer at a time, with an AI reviewer if you want one. Send your findings to the agent that wrote
the code, then check only what changed.

[Docs →](docs/features.md#review)

</td>
<td width="50%"><img src="docs/images/close-review.webp" width="100%" alt="Review: a stack of three pull requests beside the diff of the first one."></td>
</tr>
<tr>
<td width="50%">

### Side by side

Split the window between chats, terminals and shells. Nine workspaces, and a shortcut for nearly
everything.

[Workspace →](docs/features.md#workspace) · [Keyboard →](docs/keyboard.md)

</td>
<td width="50%"><img src="docs/images/close-tiles.webp" width="100%" alt="A split window: a Claude Code chat on the left, a Codex chat and a shell on the right."></td>
</tr>
<tr>
<td width="50%">

### Work on a schedule

Start agents every morning, after another job, or when a session finishes. A job can stop and wait for
your go-ahead.

[Docs →](docs/features.md#jobs)

</td>
<td width="50%"><img src="docs/images/close-jobs.webp" width="100%" alt="Jobs: one waits for a decision, Deploy orbit-web to staging, above five scheduled jobs."></td>
</tr>
<tr>
<td width="50%">

### Know what it costs

Tokens and estimated cost by model, provider and day. For Codex, also how much of your limits is used.

[Docs →](docs/features.md#usage)

</td>
<td width="50%"><img src="docs/images/close-usage.webp" width="100%" alt="Usage: limit bars, estimated cost, tokens in and out, and a bar chart of tokens per day."></td>
</tr>
</table>

**And also:** [continuing after usage limits](docs/features.md#recovery), [undoing a turn](docs/features.md#sessions),
[notes](docs/features.md#notes), [voice](docs/features.md#voice) and a [CLI](docs/cli.md) for all of it.

## Install

You need a **Linux computer or a Mac** that stays on, with `git`, `tmux`, `curl`, a C compiler,
[Node](https://nodejs.org) 23.6+ and [pnpm](https://pnpm.io/installation) 11+
([how to get them](docs/install.md#1-get-the-tools)). A home server or Mac mini is ideal; your laptop
can stay closed. Conversations use your existing subscriptions, so no new API keys are needed for
them. There is no native Android app: the web app works on Android, and the native app is for iPhone
and iPad (iOS and iPadOS 26+). On a Mac (macOS 26+), [download the app](https://github.com/ealush/agent-house/releases/latest/download/Agent-House.dmg).

### 1. Your computer

```bash
git clone --single-branch https://github.com/ealush/agent-house.git ~/code/ah
cd ~/code/ah
node bin/ah.js setup
```

Setup says what it will do and asks before it starts. It builds Agent House, keeps it running in the
background, connects it to Claude Code and Codex, and sets up Tailscale for your other devices.

It ends with a code. Open **<http://localhost:7681>** and enter it to sign in.

### 2. Your phone

Install [Tailscale](https://tailscale.com/download) and sign in with the same account. Then either:

- **Use the app:** get [AgentHouse from the App Store](https://apps.apple.com/app/agenthouse/id6834570872)
  (iOS and iPadOS 26+), or
- **Use the browser:** open the `https://….ts.net` address setup gave you, and add it to the Home
  Screen. Choose this one for notifications while it's closed.

Each device needs its own code. Run `ah auth code` to make one.

If something is missing, `ah doctor` says what and how to fix it. The [install guide](docs/install.md)
has every step, the Mac app, updating and uninstalling.

### Install with your coding agent

<details>
<summary>Copy this prompt into Claude Code, Codex or another agent</summary>

```text
Set up Agent House on this computer: https://github.com/ealush/agent-house
Follow docs/install.md in that repository. Skip what is already done.

1. Check for git, tmux, curl, a C compiler, Node 23.6+ and pnpm 11+. Tell me what is
   missing and how you would install it, and wait for my OK.
2. If ~/code/ah doesn't exist, run:
   git clone --single-branch https://github.com/ealush/agent-house.git ~/code/ah
3. In ~/code/ah, run `node bin/ah.js doctor` and tell me what setup will change.
   Mention that it adds hooks to ~/.claude/settings.json and ~/.codex/config.toml, and
   that Tailscale's HTTPS puts this computer's name in public certificate logs.
   Wait for my OK.
4. Run `node bin/ah.js setup --yes`. If a step needs my password or a Tailscale sign-in,
   give me the exact command or link, wait, then run setup again.
5. Run `node bin/ah.js doctor` again. Tell me what is done, what is left, the address to
   open on my phone, and to run `ah auth code` for each device I add.

Don't use Tailscale Funnel, open any port, or turn off sign-in.
```

</details>

## Supported agents

<p align="center">
  <img src="docs/images/agents.webp" width="880" alt="Claude Code, Codex, Gemini, Cursor, Copilot, opencode, Grok, Muse, Hermes, Kimi, Goose, Droid, Mistral Vibe, pi, Crush and Qwen Code">
</p>

Plus any shell, and [any other command-line agent you add](docs/agents.md#add-your-own).

## How it works

```
 phone · tablet · laptop                       the computer your agents run on
┌────────────────────────┐   Tailscale    ┌───────────────────────────────────┐
│  app, browser or CLI   │ ─── https ───▶ │  ah  ──▶  tmux  ──▶  your agents  │
└────────────────────────┘                └───────────────────────────────────┘
```

tmux owns the processes and Agent House owns the experience. You can always run `tmux attach` and find
the same sessions there.

Signing in to Agent House is as powerful as having a shell on that computer. So it listens only on the
computer itself, and other devices need both your Tailscale identity and a passkey. Your agents still
talk to their own providers. See [SECURITY.md](SECURITY.md) for the threat model and
[PRIVACY.md](PRIVACY.md) for where data goes.

## Documentation

| Goal | Start here |
|---|---|
| Set it up | [Install](docs/install.md) · [iPhone, iPad and Mac](docs/apps.md) · [Agents](docs/agents.md) |
| Use it | [Features](docs/features.md) · [Keyboard](docs/keyboard.md) · [CLI](docs/cli.md) |
| Configure and secure it | [Configuration](docs/configuration.md) · [Security](SECURITY.md) · [Privacy](PRIVACY.md) |
| Work on it | [Contributing](CONTRIBUTING.md) · [Architecture](docs/architecture.md) · [Product spec](docs/spec/README.md) |
| Point an AI at it | [llms.txt](llms.txt) · [AGENTS.md](AGENTS.md) |

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to build, test and send a change. For bugs and ideas,
[open an issue](https://github.com/ealush/agent-house/issues). Report security problems
[privately](SECURITY.md#reporting).

## License

[MIT](LICENSE). The bundled Rubik and JetBrains Mono fonts are under the SIL Open Font License. Agent names
and logos belong to their owners.
