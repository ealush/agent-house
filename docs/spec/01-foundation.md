# 01 · Foundation

What every surface stands on: the daemon, how sessions are known, and how ah
decides what a session is doing.

## FND-1 · Host daemon — shipped

- One Node process per machine (`server/main.ts`), no build step, listening on
  `127.0.0.1` (or `::1`) only. No flag or config makes it listen elsewhere.
- A **ticker** (`Core.tick`, every 1.5 s) re-derives the whole state:
  tmux windows → session views → registry → history → queue delivery → push →
  subscribers. Clients get the full state once, then **patches of changed
  fields** over one stream per host (`/api/events`; the web page's all go over
  one WebSocket, `/ws/live`, so tabs and panes don't use up the browser's connections).
- Restarting ah never touches a session. The tmux server is owned by
  `contrib/ah-tmux.service` (`exit-empty off`); ah also enforces that on boot.
- `API_VERSION` (28, and it stays 28: [13](13-conductor.md)): a page newer than the running server shows a
  "restart ah" banner instead of misbehaving (CON-9).

## FND-2 · tmux as the source of truth — shipped

- Every process lives in a tmux window. ah's per-window metadata lives in
  tmux user options (`@ah-harness`, `@ah-harness-id`, `@ah-state`,
  `@ah-state-at`, `@ah-done-at`, `@ah-detail`, `@ah-ask`, `@ah-wants`, `@ah-setup`, `@ah-call`, `@ah-model`,
  `@ah-seen`, `@ah-size`).
- Each viewer is its own throwaway tmux session grouped with the target
  (`server/terminal.ts`), so devices look at different windows independently,
  and tmux reaps a viewer when its connection goes.
- **Multi-writer policy: last active wins.** `window-size latest` gives the
  window's size to whoever typed last. No locks or leases.
- **A window isn't left small.** tmux keeps the last size when the last terminal on a window
  closes, so a phone's would leave an agent drawing for 49 columns, half of what it asks cut off.
  Three seconds after nobody's terminal is open on it, ah's or your own, a window under 80×24 gets
  the last full size it had (`@ah-size`); what it draws again for that doesn't make it unread. One
  you gave a size, or a rule for it, yourself keeps that.

## FND-3 · Registry — shipped

Durable record of every session this host has run (`server/registry.ts`,
SQLite `ah.db` through Prisma, owner-only). Fields: uid, host, harness,
harnessId, cwd, model, title, status, lifecycle, created / lastActivity /
ended, tmux target, and `meta` (`ah.*` keys: order, pin, launch choices,
worktree, fork lineage, queue, known transcripts).

- **Register on sight.** Every window is registered the first time it is seen,
  including shells and windows ah did not start.
- A failed load stops ah rather than starting empty (an empty registry would
  re-register live windows under new uids).

## FND-4 · Session identity — shipped

- A session's key is its **uid** (8 hex chars locally, `host/uid` on a peer).
  It outlives the tmux window: resume, relaunch and a tmux restart keep it.
- Old links keyed on window ids (`@12`) are upgraded once the windows are
  known (`web/sessionKeys.ts`).
- The HTTP API names sessions by uid: `/api/sessions/:uid/…` (send, answer,
  queue, feed, diff as `changes`, `branches`, `pull`, `chat`, `capture`,
  `name`, `terminate`…). The server resolves the window the session has now;
  the older `/api/windows/@N/…` routes stay as aliases for scripts.

## FND-5 · Conversation identity — shipped

- A conversation's key is `harness:harnessId`, the agent's own id.
- Hooks report the id (Claude Code, Codex). Resume and fork pass it
  explicitly. A session ah launched snapshots the ids known at launch
  (`ah.knownTranscripts`) and adopts only a **novel, unowned** id; never by
  recency, never by cwd. Windows ah did not launch fall back to recency.
- Transcripts, side chats and the queue attach to the conversation, and move
  with it when it is adopted or resumed under a new uid. Forks get a new id.

## FND-6 · Lifecycle — shipped

`starting → live → ended`, plus `unavailable` (its host is offline), with
`pendingResume` as an orthogonal flag. "Saved" is not a lifecycle state: it is
a conversation found on disk with no record (FND-11).

- An ended session keeps its harness id, cwd, title, pin, order and launch
  choices, and stays where it was in every list (CON-2).
- `exitCode` is always null: tmux does not keep it without `remain-on-exit`.

## FND-7 · Status detection — shipped (partial for F18/F20)

Sources, strongest first; each session records which it used (`statusSource`):

1. **Hooks** (`hook`): `@ah-state` written by `bin/ah-hook.js` — `working`,
   `waiting`, `done`, `idle`, `ended`. A Claude question dialog counts as
   waiting only while its dialog is on screen. A permission request is what
   its dialog says, never what the hook last heard of, and waits until Claude's
   input box is back in the dialog's place: Claude reports neither a refusal nor
   the end of a subagent's request, and a dialog ah can't read is still one.
   One that comes while words stand in Claude's box is drawn over the box, and
   waits too: until they're sent or cleared, only its terminal answers it.
   How to go on with a long conversation of hours ago ("Resume from summary",
   "Resume full session as-is", "Don't ask again") Claude Code asks with no hook:
   it's read from the screen, whatever the hook said last (in Claude Code's own
   place for it, never in what you're writing in its box), and its rows are its
   answers, "Don't ask again" the owner's alone. Send now is refused
   (`answer_first`) while it stands: the interrupt key would answer it.
   Codex's hook (its `notify` program) runs only as a turn ends, so its `done`
   holds until the screen shows a turn or a prompt, or ah types a message in: a
   turn is its "Working (12s • esc to interrupt)" row, a prompt is read as for
   an agent without hooks. It runs for every thread of the session; only the
   conversation's own counts, never a subagent's or the one that names it.
2. **Screen rules** (`screen`): per-preset `waitingPatterns` (permission
   prompts, question dialogs, cursor pickers, usage-limit notices).
   With the agent's own input box up, a request's words above it are the
   conversation's, not a request: nothing waits, and Approve or a picked row is
   refused (`not_waiting`) if the box is back by the time its keys would go in.
3. **Activity** (`activity`): output in the last `idleAfter` seconds (4), or a
   live tool shell below the agent, means working. An agent ah has just started
   is working until it draws something (8 seconds at most): loading isn't idle.

Then:

- **Unread:** a session that finished while nobody was viewing it is
  `attention` (shown as `done` / `new output`) until a device views it.
  Viewing sets `@ah-seen`. A start isn't a finish: with hooks, only the time a turn last
  ended (`@ah-done-at`) counts, so a session that has only started, or was cleared or
  resumed after you read it, is `idle`, and an unread answer stays unread over both.
- **Usage limit:** Claude's session/weekly and Codex's usage-limit notices,
  and agy's "quota reached" while it's the last thing agy said (its "Resets in
  1h8m" read from when ah saw it), make a stopped session `limited`, with the
  reset time, until that time passes or the agent answers again (its own answer in
  the conversation after the notice; a message to it or an error doesn't count).
- **Needs you is conservative:** only permission and question prompts.
  Idle nags and anything unknown read as done. No model classifier.
- **Background work:** a silent command in a tool shell keeps the agent
  working; a persistent service on its own does not. (partial: commands that
  replace their tool shell rely on hooks/activity)
- **Screen-rule audit:** while hooks run, every prompt a hook reports also
  tests the screen rules; misses are kept per harness with the last missed
  screen (Settings → System). (partial: no scheduled audit)

## FND-8 · Status vocabulary — shipped

One mapping, `web/status.ts`, used by rows, pills, headers, sections,
taglines, the switcher and notifications:

| Internal | Shown | Colour role | Sort |
|---|---|---|---|
| `waiting` | **needs you** | accent (pink) | 1 |
| `busy` | **working** | info (cyan) | 3 |
| `attention`, agent | **done** | success | 2 |
| `attention`, shell | **new output** | success | 2 |
| `idle` | **idle** | none | 4 |
| any stopped + limit | **limited** | warning | 2 |

On the web the line over the Inbox's lists counts who works, who finished and who is held up (ATT-2). The app's tagline has one
count per word, in this order: "2 sessions need you. 2 working. 1 limited. 1 done. 3 idle."
or "All quiet."

## FND-9 · What a session is doing — shipped

Every live session carries one line of **detail** (hook activity such as
"Editing src/x.ts" or "$ pnpm test", else the last meaningful line on
screen; for an idle shell, the command it last ran) and, when waiting, an
**ask**:

| `ask.kind` | Source | Rendered as |
|---|---|---|
| `command` | Bash permission (hook or screen) | the command, then the picker's options |
| `tool` | another tool's permission | the tool in words, then options |
| `choice` | Claude's AskUserQuestion, agy's question | a form: questions, options, free text |
| `question` | an elicitation | the question, Reply |
| `screen` | anything else read off the screen | the screen text, unwrapped |

`answerable` is true when one-tap Approve/Deny applies: a permission prompt whose
Approve is a plain yes. One rule (`approves` in `server/choices.ts`) offers it and
sends it, so what's offered isn't refused on a screen that stands still. The answer's
row that the agent's keys pick has to be in sight and say a plain yes and nothing more
("Yes" for Claude Code, never "No, exit" or "Yes, and don't ask again"). With no rows
at all ("Allow? (y/n)") nothing shows what a key does, and there's no Approve. Where it
isn't offered, `denies` says that Deny can still be given, and the page says that the yes
is given in the terminal and has a button beside Deny that opens it. An Approve that comes too late is refused (`not_a_yes`)
and nothing is typed.

A request is whole only where its beginning is proved to be in sight, never because
nothing speaks against it. Each agent shows that its own way (`BEGINS` in
`server/choices.ts`): Claude Code and Antigravity by the line they draw over a dialog, as
wide as the window from its very left; Codex by its heading, with an empty row over it
(for a command, permissions and input to a terminal; its question about edits leaves the edit out);
Grok by the bar its dialog stands on. A preset of your own that runs Claude Code,
Codex or Antigravity says so with `questions`. Where the agent itself says that it left lines out to fit its window, at
the top, in the middle or at the end, it isn't whole either (`ask.cut`), whatever a hook
told of the command, which may be another agent's. Without that proof `ask.unseen` is set.
Its answers are all given, its yes too, with "Part of this may be missing" over them: whether to
read the rest first is the owner's to decide. The yes is theirs alone, by its own row: a Chief, another session or a caller
nobody can name is refused (`guarded`), and so is Approve's key, which an alert may offer without showing the request.
In a pane too short for its answers (a phone with its keyboard up) those in sight are given. Where none of them says no,
"Cancel" is one too, as its foot says that Esc cancels: never a yes without a no. A job, a continuation or anything else
that runs with nobody there gives no such yes, whoever set it up (`unattended`); its no goes in.

Two requests that are cut off and show the same rows are told apart by the answer between them: a session's answers are
counted, and the count is part of `askId` (`server/answers.ts`). It moves on only once an answer went in and the request
was seen to go, or four seconds passed; no redraw moves it. So the same tap again never answers the next request. An
answer typed in the terminal itself isn't counted: there, only a hook's report tells the two apart.

Where only a command's end is in sight (a phone's narrow terminal), the request is said with all of it, from
the conversation, once that's proven to be this one: the hook told of one request that waits, the call is that one to
the letter, its spaces and line breaks too, and the rows in sight are its end and not that of another that asked before
or may ask yet. It's proven anew at every look. Then the card doesn't say that part is missing (`ask.unseen` without
`ask.cut`). `ask.unseen` stays, and with it everything about Approve and other sessions; an alert and an event to
another session say no more of it than the screen had. Without that proof, or for a command of more than 16,000
characters, it stands as the screen has it, with the note.

Nothing inside a request is ever taken for something that moves: only a spinner over it or
under it, and the countdown under the line that ends Claude Code's command. (On a sign-in there's nothing
to approve: a spinner is that wherever it stands alone, beside the field too.) Right before
the key goes in, every row of the request is compared with the one the answer was given for.

An answer goes only to the request it was given for. Right before its key the
screen and the hook's report are read once more, in one answer from tmux, and
the request's `askId` is worked out from them again; tmux itself looks, in the
same step as it types, that the request's rows still stand where they were read,
every sign and accent to the letter, and that the hook has reported nothing since
(`sendKeysWhile`). An answer of several keys (ticks, words of your own, Enter) looks
again before each: the question's own rows must still stand there, and before the
last Enter the words typed too. With no question on the screen, no further key goes in. Another request by then: `prompt_changed`, and nothing is
typed. What can't be seen is an agent that has moved on and not drawn it yet. On a list picked with the arrows,
`ah answer yes` takes the one row that says yes.

## FND-10 · Agents (harnesses and presets) — shipped

- A **preset** describes how to run an agent: `command`, `resume`
  (continue last), `resumeId` (`claude --resume {id}`), `match` (detection
  regex on the process), `waitingPatterns`, `approveKeys` / `denyKeys`,
  modes, models, effort flags, and `feed` (GUI adapter).
- Built in: Shell, Claude Code, Codex, Gemini (through agy), Grok, Muse, Hermes, opencode,
  Cursor Agent, Copilot, Crush, pi, Kimi, Qwen Code, Goose, Droid, Mistral Vibe. Presets whose command is not on the PATH
  sessions have (tmux's, and what the user's own shell profile adds, asked at start and
  whenever agents are checked: `server/shellPath.ts`) are hidden. Hosts can hide any agent and add any CLI (SET-5).
- **Detection:** the window's process tree (`/proc`; `ps` on a Mac), so `node …/claude`
  reads as Claude; agents that `exec` over their shell are still found.
- **Settings follow the CLI** (`server/harnesses.ts`): each installed CLI's
  `--version` is checked at start and hourly; a new version's `--help` is read
  and its mode and effort choices replace the written ones.
- **Live model catalogs** (`server/catalog.ts`): each agent's models and
  configured defaults, read from the CLI's own files and commands.
- **Transcript adapters** (`server/feed/adapters`): every built-in agent except Crush
  and Qwen Code, which are terminal-only (no chat view).

## FND-11 · Discovery — shipped

`server/discovery.ts` reads each agent's on-disk store for past conversations
(title, cwd, model; ~20 ms cold, cached per file), so a conversation ah never
started, or whose record is gone, still appears in History and resumes.

## FND-12 · Hooks — shipped

`ah hooks install` (or Settings → System) adds Claude Code hook entries and
Codex's notify program, each pointing at `bin/ah-hook.js`; backs both files up,
touches only its own entries. The hook writes state, conversation id, model,
what the agent is doing, and what it is blocked on into the window's options.
It works with ah down and never fails loudly. Any CLI can report:
`ah-hook.js <preset> <working|waiting|done> [id]`.

A session has one state for all its agents, and the main agent goes on while a subagent's request waits: its next
hook says "working" or "done". So a permission notice is also kept by itself (`@ah-wants`: when, and what), and the
session keeps waiting for as long as its screen has that request, with the same id, clock and alert. It's over when
the screen no longer has it; the notice goes once the input box has stood for a second. One an agent asked after
that notice waits for its own.

`PermissionRequest` names the very call Claude Code asks about, a subagent's too: of a
command it writes `@ah-told`, a digest, never the command, in front of those that wait already:
half a SHA-256 of it without spaces and line breaks, half a one of it to the letter. The first half finds
it on the screen, where a window breaks rows of its own. The second tells it from another with the same
letters: `cd app # tidy up`, then `rm -rf ~/work` on a line of its own, isn't
`cd app # tidy up rm -rf ~/work`. A client gets the hook's words for a command only where that half is
theirs and no row's end speaks against them (a row ends at a space only where the next word had no
room); else the rows as they're drawn. While two such commands wait or have begun, the owner's card says that it may not be
all, and nobody else says yes. Claude Code draws a request while that hook still
runs but waits for the one before a call, so `PreToolUse` writes the digest of a command as it
begins (with a capital). What the same agent asked before is kept then (all in capitals): it may be
over, or still be drawn, and as long as nothing asked since it counts for the owner's card. A command with a hidden sign, in it or in what's said of it, is told as
unknown (`x`), and while one waits or runs no heading is trusted. A digest goes when its call
ends (`PostToolUse`, `PostToolUseFailure`), its turn or its subagent (`SubagentStop`) ends, it's
answered from ah, or Claude Code's input box has stood for a second with nothing over it. That no
request is in sight says nothing: its transcript lies over one ("dialog waiting"), and one stands
over the box while words are in it. What is more than 2000 characters is cut off, oldest first;
`full` after `tells` says so until nothing is left, and as long only the owner says yes. A yes from anyone but the owner needs the digest of the one request that waits to
match the rows on screen, and no command begun that those rows may be a part of (one longer than what's
drawn, or any where a sign for lines left out stands there; the main agent's never under a heading
that names a subagent); else it is the owner's. A heading of a tool
that runs no command counts only right under the rule over this very request. The owner's card says that part of
a request may be missing (`ask.cut`) where none that waits matches, once this agent's hooks have
told anything (`tells`, until another agent starts there); hooks that never did change nothing on it.
The warning changes neither the request's id nor its clock.

What tmux doesn't take in time (2 s; a request is tried twice) the hook writes down, the same digests, in a file
beside tmux's socket that only you can read. The next hook of that pane tells it before anything of its own, and where that
fails too it holds its own back as well: a report that was lost never leaves another to pass for it. A command that begins
before the first request is told without `tells`, so losing the one report or the other doesn't hide it.

## FND-13 · Hosts — shipped

- Every machine runs the same daemon. The one you open (the hub) proxies the
  others under `/h/<host>/`; the browser talks to one origin.
- `peers`: `[]`, a list of `{ name, url }` (https only), or `"auto"` (your own
  online tailnet machines running ah).
- Peers trust with revocable tokens: made in Settings → Security on the peer, by a person signed in;
  `ah peers trust <peer> <token>` on the hub.
- The Inbox, sidebar, switcher and History merge every host; keys are
  `host/uid` for peers. A terminal is its host's too: tmux numbers windows alike on every machine,
  so a number alone never says which one.
- A session moves to another host with `ah move` or *Move to another machine*
  ([CND-3](13-conductor.md), [HSE-8](20-one-house.md#hse-8-moving-a-session)).
- A machine that runs sessions for this ah, rather than one of its own, is a joined
  host, not a peer: [20 One House](20-one-house.md).

## FND-14 · Configuration and state — shipped

- `~/.config/ah/config.json`: every key and its default is in
  [Configuration](../configuration.md).
- `~/.local/state/ah/` (owner-only): `ah.db` (registry, prompts, chats,
  subscriptions, environment, snapshots index, search index), `auth.json`,
  `local-token`, `peer-tokens.json`, `push.json`, `push-told.json`, `vapid.json`, `drafts.json`,
  `harnesses.json`, `hidden.json`, `spaces.json` (removed Spaces), `audit.log`.
- `~/.cache/ah/uploads/`: files sent from devices.

Another program may have `ah.db` open: a backup, a query (`server/sqliteAdapter.ts`). One that reads it keeps ah from
saving, one that writes keeps ah from reading too. ah tries again for up to 25 s, in short tries with the rest of the
server going on; what needs the database waits. After that each write is refused at once (`503`, "another program is
using ah's database") until the file is free, and nothing of it is kept. A send that couldn't be queued on disk is
refused the same way; yours to an idle agent goes in and is "delivered". Nothing goes in from a queue that can't be
saved: on disk it would still wait, and go in again after a restart. However a transaction ends (saved, undone, out of time, a full
disk), the next one starts clean. A write that a full disk refuses answers `503` and says so; the reason is in the log.

## FND-15 · Security — shipped

Summarised here, specified in [SECURITY.md](../../SECURITY.md):
loopback only; Tailscale Serve (never Funnel) with the owner's identity
required; passkeys per device, setup codes from the host, optional master
password; HttpOnly `__Host-` cookies (24 h idle, 30 days max); Origin + `X-AH`
on writes; strict CSP; files confined to `files.roots`; audit log; sessions
start only from presets.
