# 18 · Checkouts (`CHK`) — Concurrent Agent Workspaces

Worktrees solve filesystem isolation; they do not by themselves solve concurrent agent
coordination. This spec makes concurrent agent work in a Git repository a first-class
concept in ah: **Project (repository) → Checkouts → Sessions**.

Asked for by the owner on 22 November 2026: automatic isolation by default, exclusive
writer ownership enforced on the server across every launch path, runtime resource
allocation, observable overlap and integration checks, a repository-level concurrency
and storage view, and automatic disk-pressure-aware worktree reclamation.

## Vocabulary and relationship to Spaces and Workspaces

- A **Project** is a repository, known by its git root (`repoRoot`). It may be attached to a [Space](17-spaces.md).
- A **Workspace** ([05](05-workspace.md)) remains a device-local screen/pane layout (Workspaces 1–9).
- A **Checkout** (`CHK`) is one working tree of a repository: either the canonical
  **main checkout** (`kind: "main"`) or an ah-managed **worktree** (`kind: "worktree"`)
  under `<parent>/.worktrees/<repo>/<slug>`.
- A **Session** belongs to a Checkout, not directly to a raw repository path.

**Central principle:** Multiple agents may work on the same repository concurrently. At
most one independent writing session may own a Checkout at a time. Integration is
explicit, observable, and recoverable. Worktree storage is managed automatically without
ever discarding unpreserved work.

## Contract

Follows the conductor contract rules ([13](13-conductor.md#contract-rules-all-of-cnd)):
`api` stays `28`, the capability is `checkouts: 1` in `features`, every refusal uses
`{ error, code? }`, and every route is behind sign-in.

| Feature | Version | Routes |
|---|---|---|
| `checkouts` | 1 | `GET /api/checkouts`, `GET /api/checkouts/:id`, `POST /api/checkouts/:id/pin`, `POST /api/checkouts/:id/check`, `POST /api/checkouts/:id/recreate`, `DELETE /api/checkouts/:id`, `POST /api/checkouts/gc` |

Existing `/api/worktrees` routes remain supported and additive for older clients.

### Error codes

| Code | Status | Means |
|---|---|---|
| `checkout_owned` | 409 | Another active writing session already owns this checkout. |
| `checkout_not_found` | 404 | No checkout by that id or path. |
| `checkout_busy` | 409 | A live session or child process is using this checkout. |
| `checkout_dirty` | 409 | Uncommitted or untracked files are present; archive or force explicitly. |
| `checkout_main_protected` | 409 | The canonical repository checkout cannot be removed or reclaimed. |
| `checkout_pinned` | 409 | A pinned checkout is exempt from automatic reclamation. |
| `checkout_branch_missing` | 409 | A reclaimed checkout cannot be recreated because its branch and commit are gone. |
| `checkout_unborn_repo` | 409 | A worktree cannot be created until the repository has at least one commit. |

## CHK-1 · Automatic isolation

Every new writable coding-agent session launched in a Git repository with at least one
commit receives its own managed worktree checkout and `ah/<slug>` branch automatically
when `checkouts.autoIsolate` is enabled (the default).

Making it may take up to ten minutes: git runs the project's own `post-checkout` hook with it, and one
that installs takes a while. One that can't be made is taken back, folder and branch, and the refusal
names the hook when that's what failed or never ended. A checkout made again for a session that goes on
stays also when its hook fails: all of it is there. Two sessions that shared one and come back at once
get the same one again. Only the start that made something takes it away. Meanwhile everything else goes
on: a fork holds nothing of its parent while its checkout is made. An ah that's stopped while the hook
runs answers nobody, so the next one ends the hook and takes the checkout and its branch back. Whoever starts or
resumes something there meanwhile waits for that, and a cleaned-up checkout is then made again, whole. One that
somebody has taken up since stays: with a session in it, or anything git didn't put there and doesn't ignore, but for
what a hook that still ran was writing. What git hadn't written of it yet is added.

Isolation is skipped automatically when:
- the preset is a plain shell (`!preset.command` or `preset.id === "shell"`),
- the target directory is not inside a Git repository, or the repository has no commits yet (`unborn`),
- the request is creating a brand-new folder (`create: true`),
- the request is continuing the last conversation in-place (`resume: true`),
- the session continues a conversation in another agent (Continue in, `ah.continued`): it
  always runs in the source's checkout, main or worktree, even while the source is live,
- the session is a scheduled job run: a job keeps its own saved `worktree` setting, and a
  job without one runs in place (no branch per run), or
- the caller explicitly opted out (`worktree: false`, "Use main checkout").

git that doesn't answer (its time limit, a computer too busy to run it) is no reason to skip it: whether the
folder is a repository, or has a commit, isn't known then. A session that would get its own checkout isn't started in
the project's folder instead. `POST /api/windows` and `GET /api/dir` answer `503 git_unanswered`, nothing is started, and
starting in the folder itself is the person's own word (`worktree: false`). So too where it falls silent only while the
checkout is made: what there was of it is taken back. What git refuses is an answer: no
repository there, one it won't touch, a computer without git.
A start nobody watches is refused the same way and says so: `session_spawn` to the agent that called it, a job in its
run, which is tried again as its `retries` say. Nothing was started, so another try never makes a second session, and one
under the same `requestId` isn't told the old refusal: it starts it.
A session that goes on in a checkout that's there (resumed, brought back, moved, continued in another agent) is started
all the same; with that checkout on ah's record it keeps its ports and its place there. One whose checkout was cleaned up
isn't started elsewhere: `503 git_unanswered`. Brought back by ah itself, it's tried that once and waits for you with the
reason.

The session starts in the folder it was asked for: one started in the project's
`packages/app` runs in the worktree's `packages/app`, as do a fork of it and a conversation
continued in a new worktree. When the worktree's commit hasn't that folder (nobody
committed it), it's the nearest one above it. `AH_WORKSPACE_ROOT` is the worktree's top.

A session resumed after its worktree was cleaned up gets the worktree back, and its folder in
it: made again, empty, when the branch has done away with it, since an agent keeps a
conversation under its folder. A conversation continued there in another agent takes the
nearest folder that's left. Neither follows a link that leads out of the worktree by now.

A worktree kept behind a link is one checkout by either name, the link's or its real place, which
is the one git and tmux give: one row, one block of ports, one writer.

If session launch fails after creating a worktree, ah rolls back the checkout, ownership
claim, and disposable temp directory immediately.

## CHK-2 · Exclusive writer ownership

At most one live or starting writing session may own a worktree Checkout at any time.
The repository's main checkout is shared on purpose: it is tracked (its live writers are
listed) and new-session clients warn when agents are already writing there, but it has no
owner and a launch into it is never refused.

- Ownership is persisted in SQLite (`Checkout.ownerUid`) and acquired atomically inside a
  database write transaction so concurrent requests (web, native, CLI, jobs, fork, resume,
  recovery) cannot assign two writers to the same checkout.
- Before refusing with `409 checkout_owned`, the server reconciles stale owners whose
  sessions have ended or crashed. A claim made in the last 30 seconds counts as live while
  its window is still starting.
- Only a new launch is refused. Resume, restore, crash recovery and continuations never
  fail on ownership: when another session owns the checkout they share it.
- Plain shells (`shell`) are observers: they do not acquire or conflict with writer
  ownership (so you can open a shell inside an agent's checkout to inspect it), though any
  live shell still protects that checkout from reclamation.
- `409 checkout_owned` includes the conflict context (`ownerUid`, `ownerTitle`, `path`,
  `branch`) so clients can jump to the owning session or launch in an isolated worktree.

## CHK-3 · Runtime resource allocation

Each managed checkout receives deterministic, non-overlapping runtime allocations stored
on its record and injected into its session environment:

- `AH_WORKSPACE_ID` — the stable checkout id (`ck-...`)
- `AH_WORKSPACE_ROOT` — the checkout's absolute path
- `AH_REPO_ROOT` — the canonical repository root
- `AH_DEV_PORT` and `AH_DEV_PORT_END` — the first and last port of a contiguous block
  allocated from `checkouts.portRange` (default `41000–41999`, 4 ports per checkout,
  disjoint from `preview.ports`). `AH_PORT` isn't one of them: in every session it's the
  port ah itself answers on
- `AH_TEMP_DIR` — a per-checkout disposable temp directory reclaimed when the checkout is
  removed

Repositories may optionally place `.ah/workspace.json` at the repo root to declare extra
static environment variables (with `${AH_DEV_PORT}`, `${AH_DEV_PORT_END}`,
`${AH_WORKSPACE_ID}`, `${AH_TEMP_DIR}`, `${AH_WORKSPACE_ROOT}` interpolation; `${AH_PORT}`
and `${AH_PORT_END}`, the ports' former names, still mean them there). A repository can't
set what decides which programs run or what they load (`PATH`, `HOME`, `SHELL`, `LD_*`,
`DYLD_*`, `NODE_OPTIONS`, `PYTHON*`, `GIT_*`, …) nor ah's own `AH_*`; those entries are
ignored.

*Scope note:* Worktrees and environment allocation are not OS sandboxes. An unrestricted
agent shell can still write outside its working directory by absolute path; filesystem
confinement requires OS-level sandboxing.

## CHK-4 · Observable overlap and integration checks

For each tracked checkout in a repository, ah records `baseSha`, `baseBranch`, current
`branch`, `ahead`, `dirty`, and the set of changed files (committed since `baseSha` plus
working-tree modifications and untracked files).

- **Pairwise overlap detection:** Whenever two non-reclaimed checkouts in the same
  repository touch overlapping file paths, ah computes and exposes those overlaps on both
  checkouts and in the repository summary.
- **Non-destructive compatibility check (`POST /api/checkouts/:id/check`):** Uses
  `git merge-tree --write-tree <trunk> <branch>` to evaluate whether a checkout's branch
  merges cleanly with the latest integration branch without touching any working tree or
  index. Never silently rebases or merges into an active agent's checkout.
- **Review handoff:** Once a checkout's branch has a PR, Stack Review ([12](12-review.md))
  remains the authority for PR review, checks, and merging.

## CHK-5 · Lifecycle and automatic disk reclamation

A checkout is **managed** when ah made its worktree for a session (`Checkout.managed`).
Worktrees found on disk under `.worktrees/<repo>/` (made by hand, or by ah before
Checkouts) are listed with their owners, sizes and overlaps, and can be removed by hand,
but are never reclaimed automatically.

Every managed worktree checkout moves through an explicit lifecycle:

| State | Meaning |
|---|---|
| `active` | Owning agent is `live`/`starting`, or a live shell/process is running in it. |
| `retained` | No active owner; work preserved (dirty files, resumable session, or inside retention window). |
| `archived` | Clean and merged into trunk (or explicitly archived); eligible after grace period. |
| `reclaimed` | Worktree directory and disposable temp dir removed; Git branch and DB record preserved. |

### Default retention policy (configurable under `config.json → "checkouts"`)

| Condition | Automatic behavior |
|---|---|
| Main repository checkout | Never delete |
| Worktree ah didn't make (found on disk) | Never auto-delete |
| Active session or live process | Never delete |
| Pinned checkout | Exempt from automatic cleanup |
| Dirty or untracked files | Never auto-delete (even under disk pressure) |
| Clean, merged into trunk, no active owner | Reclaim after `mergedRetentionHours` (default 24h) idle |
| Clean, unmerged branch, no active owner | Reclaim checkout after `unmergedRetentionDays` (default 7d) idle; preserve Git branch |
| Failed session launch | Roll back immediately |
| Disk pressure (`free < minFreeBytes` or `total > diskBudgetBytes`) | Reclaim oldest-eligible clean, unpinned, non-active measured checkouts early, until the threshold is met; never one idle under an hour or whose conversation can still be resumed |

Idle time runs from the later of the checkout's own activity and its sessions' last
activity. A resumable conversation's checkout waits out its window; after that, resuming
recreates it (below). An `ah/*` branch that never got a commit is deleted with its
checkout; any branch with work stays.

### Safety and recovery guarantees

- Cleanup runs at server startup (after registry load and reconciliation), periodically
  every `gcIntervalSeconds` (default 15 minutes), and on demand (`POST /api/checkouts/gc`,
  supporting `dryRun: true`).
- Immediately before removing any checkout, ah revalidates ownership, live windows, any
  process whose working directory is inside it (Linux), managed-root containment, pin
  state, and Git dirty status.
- Uses `git worktree remove` and `git worktree prune`; never blindly deletes directories.
- **Resume after reclamation:** Conversation transcripts live independently of worktrees.
  When resuming a session whose checkout was `reclaimed`, ah recreates the worktree at its
  original path from the preserved branch (or base commit) before starting the agent. Only
  when that's impossible (branch and commit both gone) does it fall back to `~`, as before.
- The sweep stays out of the way: two checkouts at a time, after any request that waits. A
  checkout's uncommitted changes are read every time; what follows from commits alone (how far
  ahead, which files, merged or not) only when its HEAD, base or trunk moved.
- Multi-host checkouts are reconciled and reclaimed independently per host.

## CHK-6 · Clients and CLI

- **New session (web & native):** Coding agents in a Git repository default to an isolated
  checkout automatically, with an explicit toggle to use the main checkout instead. On
  `409 checkout_owned`, the client surfaces who owns the checkout and lets the user launch
  an isolated checkout instead. On `503 git_unanswered` it offers both: try again, or start in
  the folder itself. Untouched, the switch shows what the host does: `GET /api/dir` says
  `isolates: false` where `checkouts.autoIsolate` is off. Against a host without the `checkouts`
  feature, both keep the old opt-in switch, off by default.
- **Checkouts & storage view (web & native):** Groups checkouts by repository,
  showing owner agent and status, branch, ahead/dirty counts, overlapping files,
  compatibility check status, pin toggle, a new session in the repository, and what they take on
  disk with a Cleanup trigger. On the web it's the *Worktrees* dialog, one height before
  its list has come and after: a row is one worktree and
  opens its session, its actions come with the pointer, a right click or the ···, a cleaned-up one
  is folded away, and the next list is asked for only once the last one has arrived.
- **CLI:** `ah new` supports `--no-worktree` (alongside `--worktree`); `ah checkouts`
  lists repositories, overlaps, and storage, with `ah checkouts gc [--dry-run]`,
  `ah checkouts check <id>`, and `ah checkouts pin <id> [--unpin]`.
  `ah checkouts setup [dir]` shows a project's setup (CHK-7), its variables by name alone
  where people sign in, and can't change it.

## CHK-7 · A project's setup

What a new session's checkout needs before an agent can work in it: one shell line to run, and
files git ignores (`.env.local`) to copy from the main checkout. Kept per project and per machine
(`server/checkouts/setup.ts`); it doesn't travel with a session, a backup or the House.

- **Yours to say.** Setting it takes a person signed in, in a browser or the app: not a session, a
  Chief, an API token or the command line (`403 person_only`).
- **Two answers.** Trusting a project doesn't accept its setup. Until it's trusted nothing can be
  set (`409 project_not_trusted`) and its files aren't looked through; taking the trust back forgets the setup.
- **An answer is to that very project**: the git folder it was given for, and not only its path. Another one put
  there later (a clone where the first one was moved away) is asked about anew, its trust too (SES-2).
- **A project may propose the line**, as `setup` in `.ah/workspace.json`. It's read from the main
  checkout only, never from a session's own, where an agent could write one. It does nothing until
  you've answered. An answer names the proposal it was shown; one that has changed since is
  `409 setup_changed`. A proposal that changes later asks again, the old one beside it, and nothing
  runs meanwhile. Nor is it given over somebody's newer one: `at` names the answer it was shown, and another
  given since is `409 setup_changed` too. The page keeps what you wrote, shows the line saved meanwhile, and Save
  answers again.
- **A yes is to the line and to the variables the project sets for it** (`env` in that file, CHK-3), one of your own too: they
  can have the same line run another program (`npm_config_script_shell`, `MAKEFLAGS`). Clients show them beside the line, each
  as `NAME=value`, whole and marked as the line is (`env`), and an answer names the ones it was shown. Any other since, one
  more or one less, is `changed`: nothing runs, and it's asked again with the old ones beside them (`wasEnv`); `newLine` says
  whether the line proposed is another one as well, or the first since an answer. The line's
  window gets those that were agreed to, never what the file says by then; and line and variables are compared once more, as
  one yes, just before the line is typed. An answer from before they were part of it is asked for once more where there are
  any, and says that they weren't shown then (`wasEnv.shown` false), never that there were none. It's the line that doesn't
  run without a yes: the session itself gets the project's variables as ever, with a setup or without, and nobody is asked.
- **What a variable says is for a person's eyes**: it can be a key. Anybody else gets the names (`env.names`; `lines` and `id`
  null), the host's own token included, and so the `ah` command. Where sign-in is off nobody can tell, and whoever asks sees them,
  but a session that says it's one.
- **Another machine's projects** are set up from here by a person too (`?host=`): this ah tells that one whether a person
  asks, as it found itself. One too old to hear that is refused with `501 unsupported_on_host`, and nothing is set.
  Where sign-in is off here, nobody can tell who asks. A machine with sign-in on takes that for nobody's yes (`403
  person_only`, and names only): sign in here, or agree on that machine itself. One with sign-in off takes it from
  whoever asks, as it does its own.
- **The line is exactly what you saw.** Clients show it whole, with a mark for every character that
  can't be seen. One line, up to 2,000 characters; line breaks, control characters and invisible
  ones are refused (`400 setup_command`).
- **Files** are ordinary files git ignores, by exact path in the project: no folder, no link, nothing
  outside it (`400 setup_file`); at most 20 MB each, 50 MB and 50 files in all. One that looks like
  a secret, by its name or what's in it, is copied only when ticked by itself (`409 setup_secret`,
  its `files` named). What's in a file is never shown, and neither it nor the line goes in the security log.
- **Copied** into a checkout ah made (for a new session, a fork, one continued in another agent, one that moved here) or
  made again after cleanup, with their own permissions, before the agent of the first session there starts. Each is looked at again
  then: one that's gone, grew too large, became a link, looks like a secret nobody ticked, is there already, is being
  written all the while, or isn't ignored on that branch is left out, and the session keeps which and why (`ah.setup`).
  A start never fails by it. One in a project whose proposal is unanswered or changed goes on without, and says so. A
  session in the main checkout, or in one that has had its setup, gets nothing.
- **Silence is no answer here either.** While git gives none, reading a project's setup or saving it is
  `503 git_unanswered`, not "no project" and not "no files". A checkout made in that moment starts without its setup and says that
  it couldn't be read; a file git wasn't heard about is left out, with that as the reason, and git isn't waited for again
  with each of the others.
- **What a session keeps of it is so.** A checkout says in its own git folder that its setup is still to come
  (`ah-setup-due`), from before anybody can be in it until the session's record is written. An ah that's stopped
  meanwhile leaves that, and the next start there goes on with the copying. A checkout made again is a new one: what its
  sessions kept of the one before goes, also when there's nothing to copy by now. A file is there whole or not at all: it's
  written under another name beside it (`.ah-copying-…`) and linked into place, never over another.
- **They stay there and go with it.** The changes view, side chat, snapshots, overlaps, every count of
  changes, a move and kept work leave them out by name (`server/copied.ts`), also once the branch stops
  ignoring them, and staged ones too. A side chat that asks for one is refused, by any name or link. They
  keep no finished checkout from cleanup, and go with it or not at all. One the branch commits is the project's from then on.
- **Only what ah put there.** A name stands for that file: what's in a folder that took the name is the session's work
  like any. A copy that has been written in since, where git doesn't ignore it, keeps the checkout (`uncommitted
  changes`) until you remove it yourself.
- **One that's staged is said**: the agent's next commit takes it. The changes view names it under
  *Copied files about to be committed* (`copied: true` on its file), and never shows what's in it.
- **The command runs in the session's own window, before its agent starts** (`server/setupRun.ts`), after all of its
  shell's own start, at the top of the checkout whichever folder of it the session is in, with the checkout's environment
  (`AH_DEV_PORT`), so its output is on screen, what it asks can be answered and Stop is Ctrl-C. It has no time limit.
  Meanwhile the session is `busy`, its window's `setup.state` is `running`, and what it's sent waits in its queue
  (`starting`): nothing is typed into the setup.
- **One line is typed for it, and nothing of the setup is in that line**: ` source …/setups/<session>-…/go`, the name of a
  file. It goes in, Enter and all in one step, as the last thing of a start: right after the window opens, before anybody
  can have typed there, and not at all if somebody has that window in front of them by then. Everything else goes by files, in a
  folder in ah's own state that only you can read, made for that one start and gone after it: the command, how it ended,
  and the line that starts the agent, for which the window's shell waits. So ah never presses Enter behind something half
  typed, and never types a line twice.
- **What runs is the command to the letter.** The window first prints it as you agreed to it, then a shell of its own beside
  the window's reads exactly that (`eval '…'`, `fish -c '…'`; where the window's shell is one ah doesn't know, `sh`). So "!"
  is no earlier command of yours, a quote left open is an error and takes nothing typed after it, and `exit` ends only that
  shell. The cost: what the command exports (a `PATH`, an activated environment) ends with it and doesn't reach the agent.
  What it leaves running in the background (`server &`) goes on beside the agent and ends when ah closes that window: as the
  session ends, and also as ah restarts it (with another model, say). It's missing from then on, for the setup isn't run
  again. A window closed by anything but ah (tmux's own `kill-window`) leaves it running, its port taken. A command that
  ends in a backslash is refused: the rest of it is missing.
- **However it ends, the agent starts**, in the session's own folder and the window's own shell, so quitting it leaves you at
  your prompt. (Its line isn't in that shell's history; Resume has it.) A shell around the command's notes how it ended, also
  after Ctrl-C (`setup`: `done`, or `failed` with its `exit`; 130 is stopped, or a command that says 130 itself; `unknown`
  where nobody can say). An agent whose setup failed is told by ah in front of the first message it gets, never by itself:
  that would begin a turn nobody asked for.
- **Where that shell doesn't go on by itself, the session needs you.** Either the line didn't reach that shell, so nothing of
  the setup has run (something it asked as it started took the line, or somebody had the window open already); or it hasn't
  come to it after 15 seconds (it asks for a passphrase, say); or the setup was left with Ctrl-Z, so it isn't over and the
  agent hasn't started; or it's over and that shell no longer waits (the setup moved its own checkout); or it read the
  agent's line and no agent came of that, as a shell drops what it reads at a Ctrl-C. So that line is kept until ah has seen
  the agent, or the line has run to its end by itself: ten seconds at the prompt without either, and it's there again. Only a setup still
  running in front in its window is left to itself, however long. ah types nothing there. It's a request like any screen in front of an agent (`status` `waiting`,
  `ask.gate` with `kind` `setup`): in the Inbox and as an alert, with the line to enter as its `code`, whole and there to copy.
  No other session may answer it, and a message sent meanwhile waits behind it. `setup.why` says the same in one text. Where ah can't write
  the agent's line (a full disk) it says that, and goes on by itself once it can.
- **What's typed while the setup runs is the setup's**, so what it asks can be answered. What it didn't read, unfinished lines
  too, is thrown away right before the agent starts: it's neither words for the agent nor an answer to what that asks first.
  Ctrl-C as well: the one that stopped the setup is seldom the last, and the next would meet the agent's start. So that waits
  until nothing has been pressed for half a second, and some seconds at most where a key is held down.
- **What a setup prints stands in its window, and nowhere ah tells or keeps**: it may be a key. While it runs, the session's
  `detail` is ah's own words, and after one that failed, was stopped or was cut off they stay until that window has an agent or
  somebody has entered a command there. Of every screen ah reads by itself it leaves out all that stands over the place where the
  setup ended, whatever it says, with the whole of a line that began over it: so that's in no state, alert, list for another
  session, or file. It finds the place again, in a window of any size, by the last lines there were as the setup ended: a hash of
  each, in their order, kept with the window alone (`server/setupSaid.ts`). Whoever
  opens the terminal has them, and so has a session that reads that terminal on purpose. What a program that the setup left
  running prints later isn't told apart from what else is printed there. A joined machine on an older ah still sends the last
  line its setup printed: a hub can't tell which line that is.
- **That line works in the session's own terminal alone, and once.** In any other it runs nothing and says where it
  belongs: the agent would start where ah doesn't see it. Entered again it finds its note gone, or the agent's line.
- **One that didn't go well says what it said.** `GET /api/sessions/:uid/setup` gives a person the end of what it printed (`said`;
  `cut` when there was more, also when the terminal no longer has all of it). It can hold a key: it's kept by tmux with the
  session's window and goes with it, never in ah's files, its log or its state, and an agent isn't given it by this
  route. It does stand in the terminal, which an agent on this machine can read, as any other. One whose window went while
  it ran is `unknown`, its words gone with it: `setup.at` says when it began.
- **And it can be run again**: the command you agree to at that moment, a corrected one too, with the variables agreed to
  with it. `GET` names both (`now`: `command` and `env`, or `why` there's none), a client shows them beside its button, and
  `POST` there names them back. If they aren't exactly the ones agreed to by then (changed, taken away, the trust taken back),
  nothing runs: 409 `setup_changed`, with the reason. **It runs in the checkout the setup was given for**, which is kept with
  what it came to (its place, and which folder that was): never in the one the session's window stands in, that a `cd` makes
  another session's, or the project's main checkout, where no setup runs. That one's port and variables go with it, and `now`
  says which it is (`root`), and whose setup it is (`project`), also for a session that started without one: it can be answered from there. Gone, moved, another one at its place or another session's by now: `root` is null, `why` says it,
  and nothing runs (409 `setup_nowhere`); looked at once more right before the line is typed. It runs from its top, in the session's own terminal (09), as its agent has the window by
  then: `setup.again` says since when, no other command is taken there meanwhile (`terminal_busy`), a second press is
  refused (`setup_running`), and how it ends is how the checkout is set up. Cured before its agent heard of the failure,
  it isn't told. Its line goes into a terminal opened for that press, once its shell reads: nobody had that
  one in front of them, so nobody typed there. In one that's open already its shell is replaced by a fresh one first, with
  those variables and none of the old ones, what stood there kept in its history (`freshShell`). That's done only at a free prompt,
  below the line ah typed there last: after any command of yours, behind something half typed, in one you opened
  yourself, or with a program in front, nothing is touched and it says so (`409 window_not_free`). And should what looked like a
  free prompt have been the rest of a half entered command, that's gone with its shell and never runs. Closing that terminal
  always helps: a new one opens for it. Where something else takes the line all the
  same, it hasn't run, doesn't run later, and the setup is what it was. Meanwhile the session isn't moved (`session_busy`):
  half of what it makes would go along. For a session on another machine both are asked there, on that machine's own page.
- **It goes on while ah is stopped.** What comes after it is kept with its window; the next ah takes it up from there.
- It runs once for each checkout, with the first session that starts in it, and only that start carries it: resumed or
  restarted there, with another model or none, nothing is run again, whatever is agreed to by then. An ah that's stopped
  before the line is typed leaves it to the next start, in a window of its own; the one it had opened is closed if nobody
  touched it, and otherwise Resume says to end that session first (`409 window_not_free`).
- **The file takes the note that it's still to come away itself**, before the command, and the note bears the name of that
  one start (`ah-setup-due-<session>-…`, in the worktree's own git folder, beside the checkout and not in it). Each file is
  one chain on one line (`cd … && rm … && …`): only a shell that went to the checkout and took the note goes on, and one it
  isn't written for, which a `.bashrc` may hand over to, runs none of it. So the setup runs once, however often and by
  whomever that line is entered; one left standing at a prompt does nothing once the setup is another start's, or taken
  back. While the note is there it hasn't run, and never reads `done`. `unknown` is one that nobody saw end.
- A session that moves has the setup of the machine it moves to, after its unfinished work is in place. The setup of the
  one it left doesn't travel.
- A session started without it, for want of your answer, has `setup.state` `without` and `why` (`ask`, `changed`,
  `untrusted`, `error`); a job's run says so too (`outcome.withoutSetup`).
- A lockfile suggests a line (`pnpm install`). A suggestion is only shown.
- **Where you say it**: New session's Setup page. While nothing of it runs yet, that's the first thing it says:
  "Nothing runs until you save." A proposal stands there whole, with a mark for whatever can't be
  seen in it, and beside the one before when it has changed; **Use this line** puts it in the box, **Save** answers
  exactly what's shown, **Save without a setup** is an answer too (**Remove setup** where there is one). A line that looks like it holds a key says that every agent
  in the project could read it. Under it stand the variables the project sets for it, each whole, and those agreed to before when they
  have changed; with no line there are none. The files are listed with their size; one that looks like a secret says so and is never ticked for you,
  nor one you ticked before it held one ("Looks like a secret now"), also when that shows only as Save is refused: the next Save
  isn't a yes to it. **A press is a yes only to what stood there to be read before it**: the line, each variable and what's proposed have
  been in sight since they last changed, all of each, clear of the bars and the keyboard, for a moment at rest. Until then the button takes
  you there ("Look at the variable first"), and after a refused Save the page goes to the first that changed by itself. Nothing of it was
  new for a second before the press began. So the second of two quick presses, or Enter again and again, answers nothing that the first brought up. The same
  goes for Start under the page as it closes, and in a session for running the line again, for putting away what it says, and for
  the chat's Send and Stop and the terminal's keys as the page goes from over them.
  As the words on a button change, no other answer comes to stand where it was. What was new since this page opened stands
  beside what it had shown, also where nobody had answered that yet.
  An answer that comes after its page was closed closes nothing else,
  and what's written while it's saved stays, to be saved too.
- **What can't be read holds nothing up**: with no answer about the folder or its setup within five seconds New session says so,
  with **Try again**, and asks again by itself; one that comes after all is taken. A press on Start before that waits for
  it, starts nothing past a question nobody saw, and says so; the next one starts. Where the answer comes after all, "Not started yet"
  stays until that next press: nothing starts by itself later.
- **In the session**: "Setting up" with its time, where its state stands; then nothing when it went well. Where its shell doesn't go on by itself the
  session needs you, and its request says why, with the line to enter. **Setup failed** opens under the header by itself: the line of its output that says why, whole, and that something may be missing. A line
  that looks like it holds a key isn't shown there, and that's said: it waits behind "See what it said". What was put
  away, and **Setup stopped**, **Setup may be unfinished** (`unknown`), **No setup** or what wasn't copied, is a word in the header
  that opens the same. The line that runs again stands beside its button, on one row when all of it is a press away with
  everything it printed ("See what it said"), else whole, or six rows of it that are seen to go on, and "Show all of it". The variables it runs with stand under it the same way.

`GET /api/checkouts/setup?cwd=` says all this of the project a folder is in; `PUT` there
(`{ cwd, command, files, secrets, proposal, env, at }`) answers it, with neither a command nor files for none.
