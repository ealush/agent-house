# Features

What Agent House does, one part at a time. For exact behavior, see the [product spec](spec/README.md).

**On this page:** [Inbox](#inbox) · [Sessions](#sessions) · [Continuity](#continuity) ·
[Workspace](#workspace) · [Files, diff and preview](#files-diff-and-preview) · [Checkouts](#checkouts) ·
[Review](#review) · [Jobs](#jobs) · [Recovery](#recovery) · [Usage](#usage) · [Spaces](#spaces) ·
[Agents working together](#agents-working-together) · [Another agent](#continue-in-another-agent) ·
[Several computers](#several-computers) · [Notes](#notes) · [Voice](#voice) ·
[Notifications](#notifications) · [Appearance](#appearance)

## Inbox

Every session, with the ones that need you first. Then the ones working, finished and quiet.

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

- **Files.** Browse, upload, download and preview. Insert a path into your message.
- **Diff.** See uncommitted changes. Click a line to send the agent a comment about it.
- **Preview.** Open the session's dev server on any of your devices, with live reload. It uses the same
  sign-in, on an address of its own.

Agent House reads and writes only the [folders you allow](configuration.md#files).

## Checkouts

In a git project, each new agent session gets its own branch and folder (a git worktree), so agents don't
overwrite each other. Agent House also:

- shows when two checkouts change the same files;
- gives each checkout its own ports;
- cleans up finished checkouts when it's safe, and never deletes unsaved work.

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
- How close you are to the limits your agents report.
- An estimated cost at list prices. Your plan may bill differently.

Everything is read from the agents' own files on your computer. Export it as CSV or JSON.

## Spaces

A Space groups sessions from any number of projects. It's a folder with shared preferences
(`AGENTS.md`), memory and files that every agent in it can read. Use one for each client, product or
interest.

## Agents working together

Agents in a session can use `ah` too. They can start other sessions, message them, wait for them, share a
task list and ask you a question that lands in your Inbox.

A Space can have a **Chief of Staff**: one agent that hands out work, watches it and reports back to you.
Messages agents send each other are marked with who sent them, so they never look like yours.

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

A session can move to another computer and carry on there: `ah move`, or **Move to another machine** in the session's menu.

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
