# Features

What Agent House does, one part at a time. For exact behavior, see the [product spec](spec/README.md).

**On this page:** [Inbox](#inbox) · [Sessions](#sessions) · [Continuity](#continuity) ·
[Workspace](#workspace) · [Files, diff and preview](#files-diff-and-preview) · [Checkouts](#checkouts) ·
[Review](#review) · [Jobs](#jobs) · [Recovery](#recovery) · [Usage](#usage) · [Spaces](#spaces) ·
[Chief of Staff](#chief-of-staff) · [Agents working together](#agents-working-together) · [Another agent](#continue-in-another-agent) ·
[Several computers](#several-computers) · [Notes](#notes) · [Voice](#voice) ·
[Notifications](#notifications) · [Appearance](#appearance)

## Inbox

Every session, with the ones that need you first. Under them each keeps its place, whatever it's doing: what you pinned, each Chief with its workers, then the rest by when you last wrote to them.

- A session that needs you shows the exact command or question, with buttons to answer.
- An answer is checked first: if the agent has moved on, nothing is typed.
- Group sessions by Space, and search them together with past conversations.

![The Inbox with a permission request open, one session working and four finished](images/hero-dark.webp)

## Sessions

A session is an agent, or a plain shell, running in tmux on your computer.

- **Chat or terminal.** Switch at any time. Both show the same live session. The chat has formatted text,
  diffs, plans, tool calls and [buttons the agent can draw](gui.md#widgets-generative-ui).
- **Send while it works.** Your message waits in a queue until the agent is free. You can edit it, cancel
  it or send it now. A message to an ended session resumes it first.
- **Choose how it runs.** Pick the model, effort and permission mode when you start, and change them later.
- **Go back.** Agent House saves your files before each turn, so you can undo what a turn changed.
- **Side terminal.** Open a shell in the session's folder beside the chat. Run a code block from a reply in
  it with one click.
- **Subagents.** Agents that your agent starts appear under it, each with its own conversation.
- **History.** Find and resume any past session, and Claude Code and Codex conversations already on the
  computer.

![A chat where the agent asks where to store sign-in sessions, with four answers to pick from](images/question.webp)

## Continuity

- Open Agent House on another device and it offers the session you just had open.
- A message you started typing follows you between devices.
- Links and notifications point at the session itself, so they still work after a resume or a restart.
- If the computer restarts or tmux stops, interrupted sessions come back by themselves.

## Workspace

- Split the window right or below, as many times as you like. Drag a session onto a pane to open it there.
- Nine workspaces keep separate layouts on each device.
- Pane mode moves, splits and resizes with single keys, like a tiling window manager.
- A scratchpad shell floats over anything.

[All shortcuts](keyboard.md)

![A split window: a Claude Code chat, a Codex chat and a shell](images/tiles.webp)

## Files, diff and preview

- **Files.** Browse the session's folder, upload, download, and open pictures, documents, video and code.
  Insert a path into your message.
- **Diff.** See uncommitted changes. Click a line to send the agent a comment about it.
- **Preview.** Open the session's dev server on any of your devices, with live reload. It uses the same
  sign-in, on an address of its own.

![A chat with an agent beside a live preview of the page it's building](images/preview.webp)

Agent House reads and writes only the [folders you allow](configuration.md#files).

## Checkouts

In a git project, each new agent session gets its own branch and folder (a git worktree), so agents don't
overwrite each other. Agent House also:

- shows when two checkouts change the same files;
- gives each checkout its own ports, from `$AH_DEV_PORT` to `$AH_DEV_PORT_END`, so two dev servers don't
  collide;
- cleans up finished checkouts when it's safe, and never deletes unsaved work.

A new folder has only what's in git: no installed packages, no `.env.local`. Choose **Setup** in New
session to say what each new one gets before its agent starts:

- **a command**, such as `pnpm install`. It runs in every new folder, with the scripts that lie there (its branch's, or
  a moved session's unfinished ones), in the session's own terminal: you see its output and can stop it. The agent starts afterwards, also when it failed, and
  is told. What the command only sets in its shell (`export`, an activated environment) doesn't reach the agent;
- **files that git ignores**, copied from the project's main folder. Those that look like secrets are marked, and
  none is copied unless you tick it. An agent can read what you copy. Agent House leaves these files out of
  Review and of moves to another computer, and deletes them with the folder.

A project can propose a command in `.ah/workspace.json` (`{ "setup": "pnpm install" }`). It runs only once you've
trusted the project and saved the command yourself, and you're asked again when the proposal changes. That file can also
set variables for the project's folders (`"env"`). The command runs with those, and they can change what it does. So
they're shown beside it, your yes is to both, and you're asked again when they change. What they say is shown only to you, as one
can be a key. The sessions themselves have them with or without a setup, as before: it's the command that doesn't run until you agree. The setup is kept per project and
per computer.

When it failed, the session says so under its title, with what the command printed last. The command that would run now
stands beside **Run again**. Change it there if it was wrong: the new one runs, and later folders get it too.
It runs in the session's own folder, named there too, even when you've gone to another one in its window. That happens in the
session's terminal, in a fresh shell, and only while you haven't typed or run anything there yourself since. Otherwise it
asks you to close that terminal, and opens a new one the next time. Once that folder is gone, it runs nowhere.

A session that **needs setting up** has a terminal that didn't go on by itself: your shell asked something as it started,
say, or the setup was left with Ctrl-Z. It shows the line to enter there. Nothing runs until you do.

Turn it off for one session in New session, or for all with
[`checkouts.autoIsolate`](configuration.md#checkouts).

## Review

Review pull requests that build on each other, one layer at a time. Agent House uses your
[GitHub CLI](https://cli.github.com) sign-in.

1. Add the bottom pull request, and the ones above it come along.
2. Read the diff. Ask an AI reviewer about it if you like, with [your own API key](configuration.md#ai-providers).
3. Turn what you find into notes on a line, and send them to the agent that wrote the code.
4. When it pushes, look at only what changed since your last review.
5. Merge. It goes through only if the code is still what you reviewed.

![Review: a stack of three pull requests, with the diff of the first](images/review.webp)

## Jobs

Work that starts without you.

- **When:** at a time, on a schedule, after another job, or when a session finishes, waits or ends.
- **What:** start an agent, message a session, or ask you to decide.
- A job can stop for your answer and then carry on.

Use **Jobs** in the app, or `ah job add` ([CLI](cli.md#schedule-work)).

![Jobs: one waits for a decision, and five are scheduled](images/jobs.webp)

## Recovery

When an agent hits a usage limit, a provider error or a crash, the session says so, for example "limited
until 5:20 PM".

Turn on *Keep going after limits and crashes* and Agent House waits, then continues the same conversation.
It never changes the model, provider or permissions. It is off unless you turn it on.

## Usage

- Tokens by model, provider, day and conversation.
- Plan limits for all models together and for individual models when reported, including unused
  allowances. Each shows when it was reported and when it resets, if known. At 80% used it says
  *Near limit*. For a fresh Claude Code reading, open `/usage` there and refresh Usage in Agent House.
  Codex reports limits in its transcripts. On Omarchy, other agents can also report limits through
  the local usage panel.
- An estimated cost at list prices. Your plan may bill differently.

Agent House reads local files on the selected machine. You can export daily token counts and cost estimates as CSV or JSON.

## Spaces

A Space groups sessions from any number of projects. Use one for each client, product or interest.

It's a folder on your computer, `~/spaces/<name>`, that every agent in the Space can read:

| In it | What it's for |
|---|---|
| `AGENTS.md` | preferences: how you want work done here |
| `memory/` | what agents learned and should remember |
| `artifacts/` | files they made for you |

- **Make one** with **+** beside Spaces in the sidebar, or `ah space new <name>`.
- **Attach a project**, and every session started in it joins the Space. You can also move any session in by
  hand.
- A Space's page has its sessions, notes, files, memory and preferences.
- Removing a Space can be undone.

## Chief of Staff

A Chief of Staff is an agent that runs a Space for you. Tell it what you want in one message. It can:

- start other agents, on any of your [computers](#several-computers), and give each its part;
- follow them, answer routine questions and pass results along;
- approve its workers' routine requests, and leave to you what only you should decide: anything destructive, and
  whatever installs software on the computer, starts or stops services, publishes, shows secrets or can't be read
  for sure.

What it approved stands in the worker's conversation: "Approved by another session", its name, and the command.

Its workers show under it, and you can open and talk to any of them yourself. Workers can report to the Chief
but can't control it.

Start one from the Space's page with **Start Chief of Staff**. It can be almost any agent you have. Who
supervises whom is yours to say, signed in, so `ah space chief <space>` works only from a Chief that's
already there, or where sign-in is off.

![A Chief of Staff splits a task between three sessions on two computers, and passes on a message from one](images/chief.gif)

## Agents working together

Sessions can work with each other with or without a Chief, whatever agent each one runs:

- **Start** another session and give it a task.
- **Message** it. A busy session gets the message when it's free. Mail waits until it's read.
- **Wait** for it, and read its answer.
- **Share** a task list.
- **Ask you** something. The question lands in your Inbox.

A message from another session carries its sender's name, so it never looks like yours. You can send one
yourself with **Send to…** in a session's menu. It starts with a link to the session it's from, which the other
agent can read, and a summary by the model you used last (or none, if that's what you picked).

See [Let agents drive agents](cli.md#let-agents-drive-agents).

## Continue in another agent

Carry a conversation from Claude Code to Codex, or between most other agents. You see what will and won't
carry over before you start, and the original stays as it was.

## Several computers

There are two ways to use Agent House on more than one computer:

| | One House | Peers |
|---|---|---|
| **What it is** | One main computer. The others only run sessions for it | A full Agent House on each computer |
| **Sign in** | once, on the main one | on each |
| **Set up** | `ah hosts pair` on the main one, then `ah join <address> <code>` on the other | set [`peers`](configuration.md#peers) |
| **Best for** | sending work to a bigger or different computer | computers that also work alone |

With one House, you pick the computer in **New session**, and every session shows in the same Inbox. Sessions
on different computers can message each other, and one Chief can run them all.

### Move a session

A session can stop on one computer and go on in the same conversation on another: **Move to Another Machine…**
in its menu, or `ah move <session> --to <computer>`. You first see what will happen.

- In one House, this works for Claude Code, Codex and Muse.
- The conversation moves, and its unfinished work with it: uncommitted changes and commits you haven't pushed
  go into a new folder there. Untick **Bring its unfinished work** to leave them. With the command, add `--bring`.
- Files that look like secrets stay, unless you tick them.
- What it left stays as it was, and a copy of that work for 30 days: **Settings → Hosts**, on the web, lists the copies
  and removes them, and so does `ah kept`.
- If the project isn't there yet, Agent House can clone it.

## Notes

Markdown notes that sync between your devices. Write an idea down, then hand it to an agent or save it
into a project. The iPhone, iPad and Mac app can write them offline.

## Voice

- **Dictate** a message in the app or the browser. A second model can tidy what you said into what you
  meant.
- **Listen** to a reply, read aloud.

Both use a speech provider, such as Groq or OpenAI, with your own key. Without one, the app transcribes on
the device and a browser uses its own speech recognition. Reading aloud needs a provider. Set it up in
**Settings → Voice**.

## Notifications

Get told when a session needs you or finishes, even with Agent House closed. Choose per device in
**Settings → Notifications**. [Which client can do what](apps.md#notifications).

## Appearance

System, dark and light themes, plus a set of others, per device. On an
[Omarchy](https://omarchy.org) desktop, Agent House can follow the desktop's theme and font everywhere.
`ah setup desktop` adds it to the app launcher.
