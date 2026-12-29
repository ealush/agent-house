# 20 · One House, multiple hosts — shipped (automatic placement not built)

A session belongs to a Space and runs on a host. You sign in once, to one address, and open one
Inbox with every session in it, whichever machine runs it. Only placement, and operations that
need a particular machine, show the difference. The owner asked for this on 20 December 2026.

This is not peers ([FND-13](01-foundation.md#fnd-13--hosts--shipped)). A peer is an
independent ah with its own database, reached under `/h/<host>/`. Peers stay as they are. A
**joined host** has no sign-ins, Spaces, tasks or supervision of its own: it runs sessions for
the one ah it joined, its **hub**, and never shows up as a peer.

| Layer | What it brings | State |
|---|---|---|
| HSE-1 Host identity | every session knows its host by a stable id | built |
| HSE-2 Joining | pairing, the runner's connection, the host list | built |
| HSE-3 Run on | explicit placement; open, answer, stop a session there | built |
| HSE-4 Coordination | CLI and MCP on the joined host reach the hub; mail, tasks and Chiefs across hosts | built |
| HSE-5 Automatic placement | capabilities, project mappings, pinned commits | not built |
| HSE-6 Artifacts and Space context | uploads to the hub, context on the runner, history while a host is away | artifacts built; conversations while a host is away aren't |
| HSE-7 Clients | a machine in New session, moving a session, unavailable states, Settings → Hosts | built on web and native |
| HSE-8 Moving | a session goes on on another machine, as itself | built; its clients with HSE-7 |
| HSE-9 Parity | what a session here can do, one on another machine can | built |

## The acceptance demo

From the phone, tell the Chief: "Fix the composer jump. Record the same interaction before and
after on an iPhone simulator." A Linux session fixes it; a session on the Mac records both
commits; you can open, read, answer, stop or take over either one; the two videos play from the
hub with the Mac asleep. A remote command that produces a file but can't be opened as a session
fails it. This needs HSE-1 to HSE-7 and two real machines. Until then the proof is two real
servers with separate tmux, homes and state on one machine (`apps/server/test/hosts.test.ts`),
and is described as that.

## HSE-1 Host identity

- Each ah makes a random host id once and keeps it in its database (`Host`, kind `local`).
  Names are labels: renaming the machine changes the label, never the id.
- `Session.hostId` says where a session runs. Sessions from before have the local id.
- A host's inventory ends only that host's sessions. Local code that lists sessions
  (checkouts, cleanup, review, previews, recovery) sees local ones only: a path on another
  machine is never taken for a path here.

## HSE-2 Joining

- The hub makes a pairing code (`ah hosts pair`, or `POST /api/hosts/pair`): ten minutes, one
  use, and good only for a host, never for a device. A session's agent can't make one.
- On the other machine, `ah join <hub address> <code>` trades it for a credential of its own,
  kept in `runner.json` (0600) and nowhere else: not in prompts, logs or agents' environment.
  The hub keeps its hash. The address must be https, or loopback.
- An ah that already has a database refuses to join: its sessions and history stay untouched.
  Use a state directory and a tmux socket of its own on such a machine.
- The joined host dials out, over the hub's existing private address, and keeps dialing. It
  listens on loopback only. The credential opens the runner's sockets and no API route.
- Each connection has a generation. A new one replaces the old; what the old one still says is
  ignored. A host that stops answering is **unavailable**, which says nothing about its
  processes: its sessions stay listed as last seen.
- Versions: the two sides agree on a runner protocol version when they connect. No common
  version means not connected, said in the host list. `API_VERSION` is unrelated.
- Rename, drain (no new sessions; running ones go on) and revoke (its sockets close and its
  credential stops working; its processes aren't stopped, and ah says so).

## HSE-3 Run on

- Joining the same hub again, with a new code, is the same host: the machine shows the credential
  it had, which no longer lets it in but says which it is, and what still runs there is back.
- `POST /api/windows` takes `placement: { hostId }` and `requestId`; the CLI takes
  `ah new … --on <host>`. A named host is a hard constraint: unavailable, draining or unknown
  is an error, never another host. A constraint ah doesn't support yet (`requires`, `source`)
  is refused, never ignored.
- The hub picks the session's uid and writes down what it's about to ask before asking. The
  runner writes down that it accepted before starting. Asking again with the same `requestId`
  answers with the first result, but for `503 git_unanswered` ([CHK-1](18-checkouts.md)): that passes, and nothing had
  started. When the answer is lost, the launch is **uncertain**
  (`launch_uncertain`): the hub settles it from the runner's record once it's back, and never
  starts it again or elsewhere.
- `ah new` and `session_spawn` name every start. One whose answer was lost says its id, and how to
  ask again under it (`--request-id`, `requestId`): that says what became of it, and neither the
  session nor its first message comes twice.
- The runner starts sessions only inside the folders given at `ah join --root`.
- Afterwards the uid is enough. Messages, answers, pickers, questions, Stop, model and mode,
  rename, end, resume, the queue, the conversation, the screen, changes and the terminal go to
  the host the session is on, and so does the rest ([HSE-9](#hse-9-parity)).
- Two hosts can both have tmux window `@3`. Clients see an alias for a window elsewhere, from a
  range tmux never reaches, never reused. An alias ah doesn't know is "not found", never a
  local window. The runner checks the session is still in that window before attaching.
- Supervision and Spaces are decided on the hub, before anything is sent. The approval
  guardrails run again on the runner, against the prompt on screen there.
- Terminals and feeds each have a connection of their own, open while someone looks, with
  backpressure from the viewer to the runner. They can't hold up the control connection.
- Keystrokes are never replayed. A message keeps its id, so a retry isn't typed twice.
- The hub trusts a host with that host's sessions and nothing else. What it says it runs is
  checked and bounded, its answers are never served as a page of the hub, and what it calls a
  conversation never stands for one here: a session elsewhere is named by its uid.

- **What a host can start is its own word** (`hostPresets` 1). It says each agent's models, efforts,
  modes and defaults, as its own CLIs and config describe them, and the version each CLI gave: as it
  connects, and again whenever that changes (an agent installed, updated or hidden there). The hub
  keeps it and serves it as the host's `presets`, in the state's `executionHosts` and `GET
  /api/hosts`, also while the host is away. How an agent is run never crosses: not its command line,
  its flags or its environment, which on that machine may hold a key; only the program's name. An
  agent hidden on the hub (Settings → Agents) is hidden on every machine. A host too old to say
  has no `presets`: clients go by its `agents` and the hub's own presets, as before. A hub too old
  to know the message ignores it.
- **What a host lacks is refused before it's asked** (`hostPresets` 2). A start whose agent, model,
  mode or effort isn't there answers `not_on_host`, with the machine, what it lacks, what it has
  and what to do: update the agent there, or pick what it has. Nothing is started or written down,
  so the same request works once it's there. A job is checked the same way as it's saved. A model id
  typed by hand goes as it is, where the agent takes one. So with the hub's requests about a
  session or a machine: each says the version of ah it needs there, and one an older host doesn't
  have is refused by name (`unsupported_on_host`), not found out from its answer.
- **What keeps a host out of step is said** (`hostPresets` 3): `GET /api/hosts` has `attention` for
  each joined host, in words every client shows as they are: its ah behind (by how many commits, and
  how to update it), ahead of or apart from the hub's; an agent the hub has that isn't installed
  there, or whose CLI is older there; and what the hub asks of its hosts that its ah doesn't have yet.
  An agent kept out of New session on either isn't missed. A version nobody said isn't guessed at.
  `summary` is the House in one line: who needs attention, who's away, and "All in step." only when
  every host is there and is.
- A host's agents are checked again from the hub: `POST /api/harnesses/check?host=<id>` asks each
  CLI there its version, and what changed is said as above.

## HSE-4 Coordination

- A session on a joined host uses `ah` and its tools as one on the hub does. It talks to its own
  machine's ah, with its own secret, as ever; it never holds the host's credential or the hub's
  address. That ah passes a listed request on to the hub with the session's uid, and the hub
  answers it as that session: the same routes, the same supervision, the same audit log.
- The hub takes a uid only from the host that session runs on. A missing, wrong or borrowed
  identity is refused on the joined host, before anything is passed on. A request that fails is an
  error to the agent; it's never done as you, nor by the joined host in the hub's place.
- What may be asked (`server/hosts/asks.ts`): the state and its events, sessions (read, message,
  answer, stop, rename, start, end), Spaces and their memory, notes, tasks, mail and scheduled
  work. Not sign-ins, hosts, settings, files (but for a Space's artifacts, which it adds), updates or
  the companion terminal.
- A shell is a command line: a session can't start one on another machine, or type into one there,
  now or on a schedule, whichever machine it's on, the hub included. Nor can it open a terminal on
  another machine, whatever runs in it. You can do all of it.
- A session a host says it runs, that this House didn't start there, is shown and yours to use. It
  can't ask the hub for anything: a host could otherwise make one up.
- A Chief of Staff can run on any host and supervise sessions on every host. It's woken by what
  happens to a worker wherever the worker runs. Sessions mail, broadcast and share tasks as
  before. Its agent is told its role, its Chief and its Space as it starts and as it resumes.
- A session that starts another without naming a machine means its own. `--on` (`ah new`,
  `ah space chief`) and `session_spawn`'s `host` name one, the hub included.
- With the hub away, an ask answers `hub_unavailable` and nothing was done. Cut off before the
  answer, its ah asks again by itself under the same id, and hears what came of the first: mail, a
  task or a session is made once. A hub that isn't back within half a minute, or restarted
  meanwhile, is `host_lost`: it may have been done, and whoever asked is told so. Each run of a hub
  has an id, said as a host connects, and what's asked again names the run it was first asked of.
- A Space's files are on the hub. A session elsewhere reads its preferences and memory through
  `ah space context`, and adds artifacts with `ah space artifacts add` and its tool: the file goes to
  its own ah, the hub fetches it from there, and from then on it's the hub's, with that machine asleep.
- This is runner protocol 2. With an older ah on one side, sessions there are used as in HSE-3,
  what they ask is refused, and a Chief there isn't started.

## HSE-7 Clients

What the web and the native app do, from `multiHostExecution` 3 and only once a host has joined.

- **New session** asks which machine: "in *folder* on *machine*", a menu with this ah, the joined
  hosts and, after them, peers. One that's unavailable or draining says so and can't be picked.
- It opens on the machine you last started a session on for that project, from any device
  (`GET /api/hosts/last`), in the project's folder there; else on the one the folder is on. A machine
  too slow to say which project a folder is, is asked again the next time. If that
  machine can't start anything now, it stays on this ah and says why. What you've chosen is never
  changed: not the machine, not the folder, and a start never goes to another machine. If the one
  you chose leaves the House, the web form says so and starts nothing until you pick another, this ah
  included. Start Chief of Staff (web) does the same. A job whose machine left says so in its editor
  (web), where another, or this ah, can be picked.
- A project on two machines is the same one when its repository is: the same `origin`, and the same
  folder in it, as each machine's ah reads them (`project` in `GET /api/dir`). Where either can't
  say, only the very same path is. A folder's name never says it: two clients' `app` are two projects.
- Another machine's folder is the one sessions on the project used there, else the same path
  where that host allows it, else the first folder it was given. Suggestions, the check, browsing
  and `@` are that machine's (`/api/hosts/:id/…`), and only the agents it has are offered.
- So are its agents' models, efforts and modes (`hostPresets` 1): in New session, a job, Start
  Chief of Staff, Fork, Continue in, and changing a session that runs there. What you chose goes along
  to the machine picked where it has it; what it doesn't have is named, and its own default is used.
  A host too old to say has this ah's, as before, and refuses for itself what it lacks.
- A press of Start has one `requestId`, kept when its answer was lost or is `launch_uncertain`:
  pressed again, it says what became of it and starts nothing new.
- What's attached goes to the machine the session runs on, whose agent reads it there (web,
  `multiHostExecution` 6, `host=` on the upload). Picking another machine, or moving the session,
  sends what's waiting there again. Below 6 nothing can be attached: it says so, and lets go of what
  already was. The Space and the Chief stay, as they're this ah's. A draft names its files by path and
  not by machine: one that isn't on the session's machine is looked for on the others that are
  online, and sent there from the one that has it. Files that go with a review's findings go to the
  machine of the session they're for.
- **A session elsewhere has the same controls as one here** (web), each from the version that
  carries it there, and hidden below it: from 5 fork, restart and what it changes (model, effort,
  mode), snapshots, the terminal beside it, preview, side chat, recovery, usage, switching branch
  and Continue in; from 6 its files: pictures, media, links, `@`, the Files panel, dropping on it.
  A path is always its own machine's: this ah's file under the same path is never shown for it.
  From 9 Review, its layer, the Stack panel and the commits it made.
- Hidden at any version, because only the machine itself can: Copy attach command (`ah attach`
  opens a local window).
- **Usage** and **Checkouts** (7) have a machine to pick, this ah first, once another joined.
  One that's away is listed and can't be picked. Export is this ah's own usage only.
- **Start Chief of Staff** (web) asks for the machine as New session does, and says the folder it
  runs in there. **Search** finds what was said on every machine, says which, and opens the session.
- **Rows and the header** say the machine of a session that runs on a joined host. Away, its status
  reads *offline*, since what it was doing when last seen isn't what it's doing.
- **Its files** are reached from `multiHostExecution` 6. Below that there's no Files panel for it, a
  path it names opens nothing, and nothing can be attached.
- **Move to Another Machine…** (`multiHostExecution` 4: Claude Code, Codex and Muse), in a
  session's menu, its row's and History's, and the command palette (web): pick the machine, see the folder it would work in (and
  change it) and what to know first, agree to that, and it's moved. It's the same session, with
  its link, its Space and its place in lists. A running one goes on there; an ended one stays
  ended. A copy to a peer is as before ([CND-3](13-conductor.md)), from the same dialog.
- **Settings → Hosts says what's out of step** (`hostPresets` 3): the summary (at the top on the web,
  under the machines in the app), and on
  each machine what needs attention (nothing on one that's in step). A machine's actions are in its ···
  (web: a right click too). **Check agents** (the app's
  Check Agents Again) asks that
  machine's CLIs their versions again (`hostPresets` 2, on both).
- **Settings → Hosts** (`multiHostExecution` 2, on every hub: it's where the first machine is
  added) lists this machine and each joined one: online or when last seen, its OS, its ah, its
  agents, its folders and how many sessions run there. Rename, Pause new sessions (draining), Test
  and Remove, which says first that what runs there goes on and the House stops seeing it.
  **Add a machine** shows the `ah join` command to run there, with this ah's address and a code
  good once for ten minutes. The code is only ever in that sheet, gone when it closes, when its
  time is up or when a machine joins; the machine shows up by itself. `ah hosts` does the same.

## HSE-8 Moving a session

- `POST /api/sessions/:uid/move` `{ hostId, cwd?, prepare?, bring? }`, `ah move <target> --to <host> [--make] [--bring]`. Claude Code,
  Codex and Muse sessions, running or ended, between the hub and a joined host or between two
  joined hosts. The session keeps its uid, so its Space, Chief, mail, tasks and place in the list
  stay as they are; its agent resumes the same conversation there.
- `preview: true` says the folder it would work in and what to know first, and changes nothing.
  The folder is the one you name, else the same project there: by path, by its place under home,
  by its repository's origin, the folder this session was in there before, or the one you last
  started the same repository in. What isn't blocking has to be
  accepted (`acceptWarnings`, `--yes`), else `needs_confirmation`.
- Accepted is what was shown, and nothing else (`moveAccepted` 1). Each warning has a `state`, a mark
  of exactly what it's about (which files are changed, which commit it's at), and the move names the
  ones that were on screen (`accepted`). It's looked at again once a folder was made, once the
  session has stopped, and by the other machine as it takes it. A warning that isn't among them
  stops the move there: what was made or sent is taken back, the session runs where it was, and
  the answer is `needs_confirmation` with today's `requirements`. A warning that has gone is no
  reason to ask. The same files changed further aren't told apart. A client that names none (from
  before this) is taken to have seen what there was as it asked. What only the folder a move made
  could show (its commit isn't at the origin after all) is said by the next plan.
- Unless it's asked to bring its unfinished work (below), only the conversation moves. Uncommitted
  changes, branches and worktrees stay where they are, and the preview says so. ah never commits to
  your branches or pushes to bring them along.
- All that stays is named (`server/migrate/stays.ts`), each a warning to accept: uncommitted files,
  every one counted; the files of a folder that isn't a repository (`files_stay`); ignored files
  somebody wrote, `.env`
  and the like (`settings_stay`); stashes made on its branch (`stashes_stay`); repositories inside the
  folder (`nested_stay`) and submodules with changes or commits not pushed (`submodules_stay`);
  branches on top of its unpushed commits (`branches_stay`); changes git was told not to show
  (`hidden_changes`); a merge or rebase half done (`halfway_stays`). When it can't be read, that is said
  (`work_unread`). Other ignored files, what a build makes mostly, are only told, in the plan's
  `notes`: nothing to accept. The machine it leaves reads names, never what's in the files. One on an
  older ah names only its uncommitted files.
- A machine with no folder for it, when none is named, says what it would make (`prepare`,
  `movePrepare` 1), and makes it when the move asks (`prepare: true`, `ah move --make`): a clone of
  its repository's origin into its first project folder, with its own access to it (no prompt for a
  password or a host key; only an origin that names a repository elsewhere, never a path on the
  machine it leaves); in it, or in the checkout it has, the session's own worktree if it had one,
  on its branch at its commit; for a folder that isn't a repository, the same folder under that
  project folder as it was under home (home itself: the project folder). Its commits the origin
  doesn't have, as the machine it leaves last fetched, go with it as a git bundle, carried by the
  hub like its conversation, into a checkout the move made (`commits_travel`, a warning to accept);
  nothing is pushed, there or anywhere. A checkout that was there already gets none of them: that's
  a warning to push them first (`commit_missing`), or the agent works on the branch as it is there. Having the commit isn't enough: a checkout or a branch there that stands at another one is a warning (`commit_differs`), and so are changes in it (`checkout_dirty`). It's made before the session stops, inside the folders
  sessions may start in there, and what was made is taken back if the move doesn't happen;
  nothing that was there before is changed.
- What a move makes is written down before it's made: on the machine that makes it (`made/` in ah's
  state) and, as the move's, on the hub. Whichever of them stops in between, it's taken back when both
  are there again. A clone has a hidden name of its own until it's whole. Taking back deletes only
  what the move made, told by a mark in its git folder (and in its branch's log), never by its path
  or its looks: the same clone made there by hand stays. So does the move's own once there's
  anything else in it (a file changed, new or ignored, a commit its origin doesn't have, a stash,
  another worktree, a process at work there), or when git can't say. The answer names what stays.
  After 30 days nothing is taken back any more.
- **Its unfinished work goes with it** when that's asked for (`bring`, `prepare: true`, `ah move
  --bring`; `moveWork` 1): the commits its origin doesn't have, what's staged, and its files as they
  are on disk, new ones and half-staged ones too. There it's the same to the byte: both machines
  work out the same two git trees, or it doesn't move. `AH_MOVE_WORK=0` turns it off on a machine,
  which then doesn't announce `moveWork` and answers as an ah from before it.
  - **What it leaves isn't written to**: not its files, its index, its branches or `.git`. It's
    packed as two git bundles in ah's own state, readable by this user only. The folder stays until
    you remove it.
  - **It never goes on top of anything.** It goes into a checkout the move makes: a clone, or a new
    worktree when that machine has the project, on the session's branch, or `<branch>-2` when there's
    one by that name (`will_prepare` says where). So a session that comes back does so to a new
    folder too, and the one it left first stays as it was left: there and back is two folders. A
    folder you name takes no work, nor does another repository by the same path (`work_stays`, with
    where it stays and why). A repository there that's behind is fetched first.
  - **Files that look like secrets stay**, by their name or by what's in them, and are named
    (`secrets_stay`), until a person signed in ticks each (`bring.secrets`, `secrets_travel`). Anybody
    else who asks for one is refused (`owner_only`): a session, the CLI, an API token. One in a commit
    that isn't pushed can't be left out, so only a person can bring such work (`secrets_committed`). The
    look can miss some, and a file too long to be read whole is said to be that (`work_partly_read`).
  - **An agent may move a session with its work**, one it may move at all (its workers', for a Chief),
    and never with a secret in it. Every move is in the audit log of the machine the House is on
    (`session.move` in `audit.log`): who asked, where it went, and as `brought` how many files went
    and how many of them look like a secret. Never a name.
  - Local branches on the same unpushed commits go along by name (`branches_travel`), never over one
    that's there (`branches_there`). One with more on top that looks like it has a secret, or is in
    Git LFS, stays (`branches_stay`).
  - What git ignores stays, and so do stashes, submodules' own changes and repositories inside the
    folder, each named as above. A merge half done, conflicts, or files in Git LFS keep all of it where
    it is (`work_stays`). Another session's changes in the same folder go too, and it's named
    (`work_shared`). Above 200 MB its size is a warning (`work_large`).
  - **Said in two sentences**, by the plan so that every client says the same: what goes, into which
    folder by name, and what stays, where and for how long (`work.goes`, `work.stays`). The web's
    dialog has them over its button, with **Bring its unfinished work** ticked from the start, and
    under them each file that looks like a secret, unticked. A warning that says no more than those is
    marked `told`: pressing Move agrees to it. Any other, as a secret in a commit that isn't pushed,
    is listed and needs **Move it anyway** too. Whoever isn't signed in gets the list without ticks
    (`work.tick`). When the work isn't brought, the plan says that as plainly, as its own `goes` and
    `stays`: having unticked it is agreeing to leave it. Work that can't be brought is still a warning
    to agree to (`work_stays`). The app's sheet is the same, with switches in place of ticks.
  - Agreed to is the list that was shown. A file or a secret that turns up after it stops the move; a
    listed file that changed further goes as it is then.
  - Refused before anything stops: more than that machine takes, less than 1 GB left free there, or
    two names that are one on its disk (`Readme` and `README` on a Mac).
  - What arrives isn't trusted: a path that leaves the checkout or goes into `.git`, and anything that
    isn't what it's said to be, is refused. Links are made and never followed, and none of the
    repository's hooks or filters are run on it.
  - Stopped anywhere on the way, by either machine or the connection, it's as if nobody had asked:
    what was packed and what was put there goes, and never anybody's work.
  - **A copy stays for 30 days** on the machine it left (`kept/` in ah's state), without the secrets
    that were ticked. One in a commit you agreed to is in it. `ah kept` (`GET /api/kept`) lists the
    copies of every machine of the House, says what's in one and how to get it back, and removes it
    for good. They're yours: a session is refused. On the web they're in
    **Settings → Hosts**, under the machine that has them and only when it has some: whose, how much,
    until when, from which folder, and **Remove**.
- A session that's working, waiting for an answer, or has messages queued isn't moved
  (`session_busy`), as its own machine finds it. An idle one is stopped, moved and resumed. Until it
  runs again it takes no messages and no other move (`session_moving`).
  Meanwhile it hasn't ended: its row in the state's history has `moving: {to}`, the other machine's
  name, and its page says "Moving to studio…" on every device, with nothing to resume, until it's
  there or the move failed.
- It brings what ah knows of its messages: one asked for again by its id isn't typed twice, and one
  ah never saw arrive still shows as not confirmed.
- The hub reads the conversation from one host and gives it to the other, over the hosts' own
  connections; its hash is checked where it arrives, and it's read back before anything else
  changes. If any of it fails, the session is resumed where it was, and the error says so.
- It's the other machine's from one write in the hub's database, which also says which copy is
  still to be put away. A write that fails is a move that failed. Once it's written the move is done: what's refreshed after it can fail without taking it back.
  Nothing is put away before it,
  and a hub that stops right after it finishes the job when it's back.
- The host it left puts its copy away in ah's state folder (`moved/`), out of the agent's own
  list, so the conversation can't be resumed twice. A host that's away then does it as it's back.
  It's asked about the one copy, by the move that brought it, so one that came back since stays.
- Where it's going is written down before anything is sent. A move cut off by the machine, the
  connection or the hub leaves a copy nothing uses: it's taken back when that host is there again.
- That it was running and is being stopped for the move is written down first. When ah was stopped in
  between, or the machine it runs on went away, it's started again there once that's back, within an
  hour. Later it isn't started unasked: it's listed as interrupted, for you to restore. Resumed,
  moved, continued, forked or deleted meanwhile, or its Space removed: neither.
- Not brought along: a running terminal's screen, the agent's own child processes, files attached
  before (their text references stay), snapshots and the session's environment variables.

## HSE-9 Parity

Whatever you can do with a session here, you can do with one on another machine, from the same
place. Its own ah does it, by its own rules; the hub decides who may, and keeps what's the House's.

- **The session** (`multiHostExecution` 5): rollback and snapshots, switching branches, its usage,
  its subagents and their conversations, side chat (kept on the hub; its tools read the repository
  there), recovery and its controls, restoring one that was cut off, and its companion terminal.
- **One that makes another**: fork, relaunch with other settings, going on in another agent. The hub
  names the new session and gives it its place (Space, Chief, pin, order, label) before it asks, so
  it's never a stranger when it comes up. Both ends write it down under that name, as a start is: an
  answer that's lost is `launch_uncertain`, settled from its machine's record once it's back, and
  one asked for again by its name (`requestId`; going on in another agent, `idempotencyKey`) is the
  same one. Relaunched, it takes the old one's place, with its mail, tasks and workers, also when it
  ended before that was known.
- **Preview**: the hub's own preview, behind the hub's sign-in, over the host's connection. What's
  open through it ends with that sign-in, and the preview when the session moves. Each connection
  goes to the address that session's own server listens on, looked up as it's made. Only a
  port that session's own processes listen on: nothing else on that machine can be reached. An
  answer arrives whole, or the browser sees it break off: the host lets a connection go only once
  the hub has said it has everything.
- **Files** (6): `?host=<id>` on the file routes lists, reads, streams (byte ranges too), makes and
  uploads on that machine, inside the folders its own config serves. A session's attachments go to
  the machine it runs on. An upload that's cut off leaves nothing. Only you: a session can't name
  another machine's files. Types are the hub's to decide: never a page on its origin.
  With `fileArchives` 1 on both ends, `/api/fs/archive/plan` says a folder's source bytes
  and file count; `/api/fs/archive` streams its zip through the same backpressured connection.
  The target machine confines the walk to its own roots, leaving links out.
- **The machine** (7): `?host=<id>` on usage, harnesses, worktrees and checkouts. Search finds what
  was said in the House's sessions there (nothing else that machine has), and says which machine
  couldn't be asked. History says what one there was forked from or continued, and its worktree.
- **Cut off there** (a crash, a restart, tmux gone): said in the same banner and alert, with the
  machine's name; restored and dismissed from here, one or all.
- **Scheduled work** (`multiHostExecution` 8) starts sessions on any machine (a launch action's `hostId`, `ah job add … --on`),
  in that machine's folder. Whether a scheduled message arrived, and what came of it, is read from
  the conversation where it is. New and Edit job have the machine, with its own agents and the
  project's folder there.
  When that machine was asked and its answer was lost, the run hasn't failed: it's asked again under
  the same id, which that machine does at most once, also after either ah restarted. Only a start or
  message known not to have happened is retried as a new run. Past the job's time limit you decide.
  What a run asks for (the words filled in, the session, the machine) is written down with it before
  anything is asked, and is what's asked again: editing the job changes its next runs only. A session
  such a run hasn't heard back from isn't moved (`session_busy`): the other machine wouldn't know.
  A decision's follow-up is the one it put to you, whatever the job says by the time you say yes.
  A message for a session whose machine is away waits for it, up to the job's time limit: an event
  a Chief isn't told is told once it's back. (A schedule's waits for its next time.)
  An ah from before there were other machines, rolled back to, fails such a start and says why; it
  never starts it here. Sessions on other machines are in its History as if they were its own: they
  can't be resumed there, and are as they were once ah is updated again.

- **Review** (`multiHostExecution` 9) knows a session on another machine by its checkout's GitHub repository: the review is
  of this machine's clone of it, found by what's pushed. The session owns stacks and takes findings
  like one here in another clone: offered, never picked for you, and neither is one here that it
  could as well be. The repository is its `origin`: a fork isn't its upstream.
- A route that isn't asked of hosts answers `unsupported_on_host` to `?host=`. It's never done on
  the hub instead. An older ah on a joined host says what it can't do.
- The preview and "folder in use" checks read `/proc` on Linux and ask `lsof` on a Mac, so a Mac's
  dev servers are found and a worktree something still works in isn't removed.

## HSE-10 Updating the House

Settings → Version on the hub, and `ah update` there, update every machine of the House (#763,
`houseUpdate` 1, `server/houseUpdate.ts`).

- **The hub first.** A newer hub works with older hosts (the runner protocol and per-host features
  allow mixed versions); an older hub may not understand a newer host. The hub updates itself as
  before, under its own watchdog. Only once its watchdog says the new server came up and kept
  answering is any host asked; an update of the hub that's undone asks none.
- **One commit for all.** The hub asks each joined host, together, for the very commit it moved to,
  so the machines match however far `main` moved since. A host's own `ah update` runs to that commit:
  it fetches from its own GitHub, builds, and restarts under its own watchdog, which undoes it there
  if its new server doesn't start.
- **A request, never code.** The hub sends a whole commit id and nothing else; it runs nothing on
  the host. A host goes only to a commit its own `origin/main` holds, never back past where it is,
  and refuses its hub altogether with `"updatesFromHub": false` in its config. A session can't
  update the House: not from the hub (`owner_only`), not through a joined host (it's not among
  what a session there may ask, HSE-4).
- **Each machine's outcome**, on its row in Version (`GET /api/system/version` `hosts`, `house`):
  the commit it runs; asked, restarting, running the update; refused and why; its build failed;
  its new server didn't start and it went back, and why. A host is back, and reconnected, before
  its watchdog has decided (its new server must keep answering, and its rollback starts the old
  one before saying so), so while that watchdog decides on the House's commit the row stays
  "updating" and the hub asks the host how it went (`lastUpdate`) until it says.
  A host that's away is shown as behind, and asked when it's back. The record
  (`house-update.json`, the hub's state directory) outlasts the hub's own restart.
- **Sessions go on.** Restarting ah never ends sessions, on any machine.
- **Known limit.** A host joined at the first multi-host version doesn't know the request
  (`unsupported_on_host`): its row says to run `ah update` there once, and Version covers it after.

## What doesn't change

With no joined host, nothing: same form, same state, same routes. Peers keep `/h/<host>/` and
`--host`. The hub is the only writer of shared state and there is no failover: with the hub
down, sessions run on and can't be reached until it's back.
