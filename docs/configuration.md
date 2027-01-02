# Configuration

Agent House works without any configuration. To change something, create
`~/.config/ah/config.json` on the host. Every key is optional.

```json
{
  "projectRoots": ["~/code", "~/work"],
  "auth": { "idleHours": 72 }
}
```

- Restart after a change: `systemctl --user restart ah` on Linux, or **Settings → System → Restart server**.
  Sessions keep running.
- If the file isn't valid JSON, the server doesn't start. A typo should never change who can get in.
- `~` works in paths. Sizes are in bytes.

Many choices aren't in this file. Themes, shortcuts, notifications, AI providers, voice and environment
variables are in **Settings**.

## Basics

| Key | Default | What it does |
|---|---|---|
| `port` | `7681` | Port on this computer |
| `host` | `"127.0.0.1"` | Only `127.0.0.1` or `::1`. Agent House never listens on your network |
| `projectRoots` | `["~/code"]` | Folders whose subfolders are offered as projects |
| `defaultSession` | `"agents"` | The tmux session new windows go in |
| `idleAfter` | `4` | Seconds without output before a session without hooks counts as idle |
| `promptHistory` | `60` | Recent prompts to remember. `0` keeps none |
| `sourceControl` | `true` | Show git changes and pull requests in session lists |
| `queue.maxWait` | `600` | Seconds a queued message waits for the turn to end. Then it goes into the running turn, for an agent that takes it there (Claude Code, Grok); otherwise you're told. `0` waits forever |
| `spaces.root` | `"~/spaces"` | Where [Spaces](features.md#spaces) are made |

## Sign-in

| Key | Default | What it does |
|---|---|---|
| `auth.idleHours` | `24` | Signs a device out after this long unused. The app's alerts go on until `auth.maxDays`, or until you sign it out |
| `auth.maxDays` | `30` | Signs a device out after this long, used or not |
| `auth.mode` | `"passkey"` | `"off"` removes sign-in |

> [!WARNING]
> With `"mode": "off"`, anyone who can reach the server has a shell on this computer. See
> [SECURITY.md](../SECURITY.md).

## Files

| Key | Default | What it does |
|---|---|---|
| `files.roots` | your `projectRoots`, `spaces.root`, `~/.cache/ah/uploads`, `/tmp` | Folders you can browse and write to. Add `"~"` only if you want your whole home, keys and all |
| `files.media` | `~/Pictures`, `~/Videos`, `~/Music` | Folders to play pictures, video and sound from. Read only |
| `files.artifacts` | `~/.gemini/antigravity-cli/brain`, `~/.claude/plans` | Folders whose files open when an agent links to them. Read only, not browsable |
| `uploads.maxBytes` | 4 GiB | Largest upload |
| `uploads.maxTotalBytes` | 20 GiB | Most the upload folder can hold |
| `uploads.minFreeBytes` | 1 GiB | Free disk space an upload must leave |
| `uploads.idleMs` | `120000` | Drops an upload that sends nothing for this long |

Setting a list replaces the default list.

## Previews

| Key | Default | What it does |
|---|---|---|
| `preview.ports` | `[47600, 47699]` | First and last port for [previews](features.md#files-diff-and-preview) |

## Checkouts

| Key | Default | What it does |
|---|---|---|
| `checkouts.autoIsolate` | `true` | Gives each new agent session in a git project its own branch and folder |
| `checkouts.gcEnabled` | `true` | Cleans up checkouts that are safe to remove |
| `checkouts.gcIntervalSeconds` | `900` | How often it looks |
| `checkouts.mergedRetentionHours` | `24` | How long to keep one whose branch is merged |
| `checkouts.unmergedRetentionDays` | `7` | How long to keep one whose branch isn't |
| `checkouts.diskBudgetBytes` | `null` | Most space they may use. `null` is no limit |
| `checkouts.minFreeBytes` | 2 GiB | Cleans up sooner when the disk has less than this |
| `checkouts.portRange` | `[41000, 41999]` | Ports to share out |
| `checkouts.portsPerCheckout` | `4` | Ports for each checkout |

## Snapshots

| Key | Default | What it does |
|---|---|---|
| `snapshots.enabled` | `true` | Save files before each turn, so you can go back. Each session can change it |
| `snapshots.maxFileBytes` | 10 MiB | Skips untracked files larger than this |
| `snapshots.keepTurns` | `50` | Turns to keep for each session |
| `snapshots.retentionDays` | `7` | Days to keep them after a session ends |

## Jobs, recovery and interruptions

| Key | Default | What it does |
|---|---|---|
| `jobs.maxConcurrent` | `3` | Jobs running at once. One that waits for you counts only for its own job |
| `jobs.maxLaunchesPerHour` | `20` | Sessions jobs may start in an hour |
| `jobs.maxRetriesPerMinute` | `10` | Retries in a minute |
| `recovery.auto` | `false` | Continue after usage limits, provider errors and crashes |
| `recovery.maxAttempts` | `5` | Tries before giving up |
| `recovery.backoffSeconds` | `60` | Wait before the first retry |
| `recovery.maxBackoffSeconds` | `3600` | Longest wait between retries |
| `recovery.jitterSeconds` | `30` | Random time added to each wait |
| `recovery.maxActionsPerMinute` | `3` | Most sessions continued in a minute |
| `recovery.prompt` | `"Continue where you left off."` | What to say to the agent |
| `interruptions.autoRestore` | `true` | Bring sessions back after a computer restart or a tmux stop |
| `interruptions.paceSeconds` | `2` | Pause between sessions |
| `interruptions.maxCrashes` | `3` | Stops after this many crashes… |
| `interruptions.crashWindowMinutes` | `10` | …in this time |
| `interruptions.keepHours` | `12` | How long an interrupted session can be restored |

## Usage

| Key | Default | What it does |
|---|---|---|
| `usage.retentionDays` | `400` | Days of counts to keep |
| `usage.billing` | `{}` | How each provider bills you: `{ "anthropic": "subscription" }` (`api`, `subscription` or `unknown`) |
| `usage.prices` | `{}` | Your prices per model, in USD per million tokens |

## Agent checks

| Key | Default | What it does |
|---|---|---|
| `conformance.onUpdate` | `true` | [Test an agent](agents.md#when-an-agent-updates) when it updates. Uses a little of your quota |
| `conformance.agents` | `["claude", "codex", "gemini", "grok", "muse"]` | Agents to test |

## Several computers

| Key | Default | What it does |
|---|---|---|
| `peers` | `[]` | See below |
| `updatesFromHub` | `true` | On a joined computer: let the main one update it |
| `migration.pathMap` | `[]` | Where another computer's paths are on this one: `[{ "from": "/home/me/", "to": "/Users/me/" }]` |

### Peers

`peers` is either a list or `"auto"`, which finds your own online computers that run Agent House:

```json
{ "peers": [{ "name": "studio", "url": "https://studio.example.ts.net" }] }
```

The other computer must also let this one in:

1. On the other computer, open Settings → Security and make a token named after this computer. It's shown
   once. A token is a full shell on the computer that makes it.
2. On this computer, run `ah peers trust <peer> <token>`.

## Apple notifications

`apns` is for people who [build and sign the app themselves](apps.md#use-your-own-apple-key).

`pushRelay` is the `https://` address of [a relay](../apps/relay/README.md) that alerts the App Store app
while it's closed. The developer's relay hasn't been opened for use yet, so leave it out.

## Presets

`presets` lists the agents New session offers. Setting it replaces the
[built-in list](agents.md#built-in), so most people should use **Settings → Agents → Add an agent**
instead.

```json
{
  "presets": [
    { "id": "shell", "name": "Shell", "command": "" },
    {
      "id": "claude",
      "name": "Claude Code",
      "command": "claude",
      "resume": "claude --continue",
      "resumeId": "claude --resume {id}",
      "match": "^claude$",
      "waitingPatterns": ["Do you want to (proceed|make this edit)"],
      "approveKeys": ["Enter"],
      "denyKeys": ["Escape"]
    }
  ]
}
```

Every field is described in the `Preset` type in [`config.ts`](../apps/server/server/config.ts).

You can give every answer a request shows from anywhere. For an alert with Approve on it, or a yes from a Chief
or another session, the request has to prove that all of it is in sight, and each agent shows that its own way.
A preset with an `id` of its own that runs Claude Code, Codex or Antigravity has that proof only if it says so:
`"questions": "claude"`, `"codex"` or `"agy"`. Without it, the card says that part of the request may be missing,
and the yes is yours alone. [More](agents.md#answering-a-request)

## AI providers

Side chat, the AI reviewer and voice use an API key of your own. Add one in **Settings → Subscriptions**.
Claude, OpenAI, Gemini, Muse and Groq are ready to pick, and any OpenAI-compatible address works. Keys
stay on the host.

## Where things are kept

| Path | What |
|---|---|
| `~/.config/ah/config.json` | this configuration |
| `~/.local/state/ah/` | the database, sign-ins and logs. Only you can read it. [What each file holds](../SECURITY.md#sensitive-state-on-disk) |
| `~/.cache/ah/uploads/` | uploaded files |
| `~/spaces/` | your Spaces |

`XDG_CONFIG_HOME` and `XDG_STATE_HOME` move the first two.
