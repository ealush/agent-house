# Command line

`ah` does what the apps do, from a terminal. `ah help` lists every command and option. The full reference
is in the [CLI spec](spec/09-cli.md).

**A target** is a session's title or the start of it, its ID, its tmux window ID (`@12`), or `self` for the
session you're in. Most commands take `--json`.

## Every day

```bash
ah list                                  # live sessions
ah new claude --cwd ~/code/app --prompt "Fix the flaky login test"
ah attach "flaky login"                  # open it in this terminal
ah send "flaky login" "Also check Safari"   # typed now, or queued if it's busy
ah read "flaky login" --last             # its last reply
ah answer "flaky login" yes              # allow what it's asking
ah stop "flaky login"                    # stop this turn
ah resume "flaky login"                  # bring back one that ended
ah terminate "flaky login"               # end it. The conversation stays in history
```

`ah new` takes an [agent's](agents.md#built-in) ID, such as `claude`, `codex`, `gemini` or `shell`.
`ah harnesses` lists them with their models and permission modes.

| Option of `ah new` | What it does |
|---|---|
| `--worktree`, `--no-worktree` | its own branch and folder, or not |
| `--mode plan\|ask\|edits\|auto\|bypass` | how much it may do without asking |
| `--model M`, `--effort E` | which model, and how hard it thinks |
| `--on HOST` | run it on [another computer](features.md#several-computers) |
| `--args "…"` | its model, its effort, or a mode that asks. Any other argument is yours to give in ah, signed in |

The agent reads `--prompt`, and what `ah send` says, as from "Sender unknown": a command line looks the same
whoever typed it. Only words you send in ah, signed in, are [yours](../SECURITY.md). A program without a
session may say who it is: `ah send <target> "…" --from "Cosmo" --type muse --intent question` (the same on
`ah mail send`, or `AH_FROM` / `AH_TYPE` / `AH_INTENT` set once). The type says what kind of agent it is
(`muse`, `grokbot`, `duet`, `dots`, `instinct`, `hermes`, `openclaw`) and the intent what it's doing
(`idle`, `question`, `panic`, `notice`, `working`, `done`, `error`, `sleeping`); the host picks the picture
beside the name, so clients need no list of types. An explicit `--icon 🪐` (or `AH_ICON`) stands instead of
the picture. A type or an icon stands beside a name, never alone; an intent beside a type. The name is shown as said, with "name not verified": it opens nothing,
answers nothing, and never counts as yours or a session's. In a session `--from` is refused: it has its own name.
A default from `AH_FROM` never breaks a send: where the sender is known (a session, or sign-in off) it is dropped.

## See what's going on

```bash
ah show <target>          # everything about a session
ah conversation <target>  # what was said and done
ah diff <target>          # uncommitted changes
ah queue <target>         # waiting messages
ah search "rate limit"    # every session and chat
ah usage --days 7         # tokens and estimated cost
ah watch                  # live events from all sessions
```

## Schedule work

```bash
# every weekday at 9
ah job add --name triage --launch claude --cwd ~/code/app \
  --prompt "Sort the new issues" --cron "0 9 * * 1-5"

# when a session finishes its turn
ah job add --name review --send reviewer --text "Review the diff" --when-idle "flaky login"

ah jobs                   # what's next, running or waiting for you
ah job pause <id>         # also: show, resume, run, cancel, edit
```

A job you made in ah, signed in, is edited, resumed and run there. From the command line it can only be paused
or cancelled.

## Let agents drive agents

An agent in a session can run `ah` too. These are the building blocks:

```bash
ah new codex --name reviewer --cwd ~/code/app
ah send reviewer "Review the diff on this branch" && ah wait reviewer && ah read reviewer --last

ah ask "Ship it?" --option "Yes" --option "Wait"    # a question in your Inbox. The answer comes back
ah notify "The release is out"                      # tells you, and needs no answer
```

- `ah wait <target>` returns when the session finishes, needs input or ends.
- `ah mail` leaves messages for other sessions, and `ah tasks` keeps a shared task list.
- `ah supervise` sets which session manages which, for a Chief among its own; otherwise do it in ah, signed in.
- Claude Code, Codex and others get the same abilities as tools, through a built-in MCP server.

## Look after the host

| Command | What it does |
|---|---|
| `ah doctor` | says what's missing, and the command that fixes it |
| `ah setup` | does what `ah doctor` found missing |
| `ah update` | updates Agent House, and goes back if the new version fails |
| `ah auth code` | makes a one-time code for a new device |
| `ah auth status` | lists passkeys, signed-in devices and recent activity |
| `ah auth password` | sets an optional master password |
| `ah hooks install` | connects Claude Code and Codex |
| `ah hosts` | other computers. `ah hosts pair` adds one |
| `ah move <target> --to HOST` | moves a session to another computer. `--bring`: with its unfinished work |
| `ah kept` | unfinished work kept for 30 days where a moved session left it. `ah kept rm` removes one |
| `ah checkouts` | branches and folders agents are using, and their size |
| `ah checkouts setup` | what a new session's folder of this project gets before its agent starts. A person sets it, in New session |
| `ah recovery`, `ah restore` | sessions that hit a limit or were cut off |

`--host <peer>` runs any command on [another computer](configuration.md#peers).
