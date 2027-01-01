# Server architecture

How `server/` is put together, which rules hold, and where each kind of code goes. Paths
on this page are inside [`apps/server`](../apps/server) unless they start with `docs/`.
Rules marked *(checked)* are enforced by tests (`test/architecture.test.ts`,
`server/errors.test.ts`, `server/routes.test.ts`, `test/contract.test.ts`); the rest
are conventions a reviewer holds you to. Keep this page current: change it in the same
commit as the code it describes.

## Shape: a modular monolith, functional core, imperative shell

One process (`node server/main.ts`) serves the web client, the native app, the CLI and
peer hosts. Inside it:

| Layer | What it is | May depend on |
|---|---|---|
| **Domain core** | Decisions, policies, parsing, state transitions: plain values in, plain values out. | Other core modules; types from anywhere. |
| **Application services** | A context's use cases (send a note, run a job, recover a session). Orchestrate effects through *ports* they're handed (a `deps` object, a `PrismaClient` passed in). | Core; ports (interfaces) only. |
| **Infrastructure** | tmux, processes, the filesystem, Prisma, gh/git, providers, APNs/Web Push. | Node, packages. Never routes. |
| **Delivery** | `admission.ts` (who gets in), `api/*.ts` (one route table per context), the sub-routers (`review/api.ts`, `jobs/api.ts`, …), SSE, the terminal WebSocket, the CLI. Decode and validate input, authorize, call one use case, map its outcome to the protocol. | Application services, `http.ts`, `errors.ts`. |
| **Composition root** | `main.ts`: builds every service, connects their ports (`core.connect`, each context's `deps`), starts the server. The only place that knows every context. | Everything. Nothing depends on it. |

A request, end to end: `handle()` (main.ts) → the gate (`gate.ts`: Host, Serve
identity) → `admitRequest()` (`admission.ts`: CSRF, `/h/<host>`, default deny) →
`api()` → the first matching route in its context's table (`api/<context>.ts`) →
one service call → `send()`; any `DomainError` on the way becomes its status and
`{ error, code? }` (`errorReply()`), anything else a logged 500.

## Rules

1. **No import cycles.** *(checked)*
2. **The functional core reaches no I/O on its own.** Modules listed in `CORE` in
   `test/architecture.test.ts` may not import `fs`, `child_process`, sockets, Prisma or
   the like, directly or through anything they load. Effects come in through ports.
   Grow the list as decisions are extracted; never shrink it. *(checked)*
3. **Reading the config loads nothing else.** `config.ts` parses `config.json`; each
   context owns its settings type and defaults in a leaf module (`usage/settings.ts`,
   `recovery/settings.ts`). *(checked)*
4. **Domains say no with a `DomainError`.** Each context has its own subclass
   (`JobError`, `NoteError`, …) carrying an HTTP-meaningful `status`, a message and a
   stable `code`. The edge turns any of them into a response with `errorReply()`
   (`errors.ts`); anything else is a logged 500 that says only "internal error". Routes
   don't catch and re-wrap domain errors. Codes a client acts on are listed in
   `packages/protocol/errors.md`. *(checked: every exported `*Error` a request can meet extends
   `DomainError`; every code the sessions use is in the list)*
5. **A context is used through its service and its types, not its internals.** Another
   context calls `scheduler.create(…)`, never reads the scheduler's tables.
6. **Ports are narrow and named for what the caller needs** (`send`, `resolve`,
   `queueIds`), not for how the host does it. A context never imports `core.ts`; the
   composition root implements its ports, through `SessionGateway` where they're
   about sessions.
7. **Who gets in is one pure decision.** `admission.ts` decides every request and
   WebSocket upgrade that passed the gate: CSRF (X-AH plus ah's own Origin, or the
   native app with nothing ambient), `/h/<host>` routing, and default deny outside
   `PUBLIC_ROUTES`. `handle()` and `upgrade()` only gather the facts and carry out the
   answer. Change a rule there, with its test, never in a handler.
8. **Routes live in their context's table.** `server/api/<context>.ts` exports
   `<context>Routes(deps)`: an ordered list of `route(method, /^…$/, handler)`, given
   only the services it uses. `api/index.ts` puts the tables together. The full list is
   pinned in `packages/protocol/api-routes.txt` (`server/routes.test.ts`, which also fails on a
   route shadowed by an earlier one and on a public route admission doesn't let
   through). *(checked)*
9. **Wire shapes are contracts.** Paths, field names, status codes, error `code`s, SSE
   frames and WebSocket close codes are consumed by the native app and the web client.
   Change them only additively, and announce new capabilities in `features.ts`;
   `API_VERSION` (core.ts) stays 28 while the native app checks it for equality.
   `test/contract.test.ts` pins what clients read (hello, auth status, state,
   capabilities, the first SSE frame, a send, a queue, the error body) in
   `packages/protocol/wire-shapes.txt`: every listed field must stay, with its type, and
   the real answers it was taken from (`packages/protocol/fixtures`) decode in the app's own
   decoders (`apps/ios/Tests/Core/ProtocolFixtureTests.swift`). *(checked)*

10. **Every action is in the audit log.** A route that changes something calls
    `audit(req, event, detail)` (never with secrets or message text), or is listed in
    `NOT_AUDITED` in `server/routes.test.ts` with why not; `/api/auth` is audited inside
    `auth.ts`. *(checked)*

11. **A session elsewhere is never read as if it were here.** `Session.hostId` says where a
    session runs. `registry.all()` is this machine's sessions, for anything that reads a
    folder, a window or a transcript; `registry.everywhere()` is for naming and ranking them
    (supervision, order, refs). A host's inventory ends only its own sessions
    ([spec 20](spec/20-one-house.md)). `core.current()` is this machine's state too;
    `core.published()` is what clients get, with the other hosts' sessions added.
12. **A host is asked by name, never by command line.** `hosts/operations.ts` lists what can be
    asked of a session elsewhere; the host turns a name back into its own route. A request that
    isn't listed is refused at both ends.

## Effects, commit points and what a crash leaves

The operations that span more than one effect, in the order they take them, and why.

| Operation | Order | A crash or failure in between leaves |
|---|---|---|
| Start a session (`Core.launch`) | acquire checkout (worktree + atomic DB writer claim) → window → its options → registry `starting` (returns an undo) → command | `abandonStart(undo)` + checkout rollback: a newly created worktree, temp dir and writer claim are released; a resumed record is put back as it was, its queue returned. Never a leaked worktree or deleted session. |
| Start a session for a task (`POST /api/windows` with `taskId`) | validate the task in the session's Space and check its direct predecessors unless `startEarly` → reserve it on the launch receipt in that transaction → start → save the assignment and receipt in one transaction | A failed start leaves the task as it was. `task_waiting` leaves no reservation or receipt, so the same request can be tried again. An unsettled receipt holds the reservation until ah confirms the start or someone sets or clears the assignee by hand. |
| Send (`Core.send`) | resume if needed → input lock → queued? delivered? (by `id`) → snapshot → paste → note the id | A named message asked again answers `queued` / `delivered`; nothing is typed twice. Unnamed sends are new messages. A send to an ended record whose conversation runs in another window (relaunched) goes to that window; nothing new starts. A send to a live window whose agent is gone (its shell left behind) is queued, never typed into the shell; so is a queued follow-up due there. |
| Send by a job's run, here or asked by the hub (`queuedForGood`, `server/queued.ts`) | send → queued? wait for the session's row to be written | "Queued" counts as accepted only once the queue is on disk. One that couldn't be saved is asked for again under the same id, which finds it where it is; the run (an answer to an agent's question, say) isn't finished until then. |
| Deliver a queued follow-up (`deliverDue`, `sendNow`) | input lock → snapshot → **take**, saved → paste → note the id | The follow-up stays queued (on disk) until the instant it's typed. One whose leaving can't be saved isn't typed: it's put back, first in line (`kept`). A paste that typed nothing goes back first; once text landed it counts as delivered. |
| Answer a prompt (`answer`, `choose`, a free-text answer by `send`) | input lock → re-read the window (never a `tick()` under the lock): still the `prompt` the caller named? → claim the prompt (`AnswerGuard`) → keys | A second answer to the prompt just answered is 409 `already_answered` (a free-text one is queued); keys that failed release the claim. The hold lasts until a pass sees the prompt go, or 4 s. |
| Stop | input lock, waited for at most 1 s → keys | Not between a send's paste and its Enter; never more than a second late. |
| Relaunch | new window → input lock → kill the old one | A message that went in since relaunch's check cancels it; a message to the old uid afterwards follows the conversation. |
| Hand a note to an agent (`notes/handoff.ts`) | row `sending` → send (named) → wait for the queue on disk → row | Uncertain until confirmed; a retry is the same write. |
| Take PRs into a review (create, add layers, a sync joining) | per-repo claim → "not under review"? → insert | One PR is in at most one open review. |
| Dispatch review findings (`ReviewService.dispatch`) | dispatch row → send named `rd-<id>` → queue id | A failed send removes the row; a sent one is never unrecorded. |
| Registry writes (`Registry.flush`) | changed rows + deletions, one write at a time | A failed write is pending again (rows and deletions): the next flush retries. |

For a message to Claude Code, idle status alone is insufficient. Under the input lock,
`Core.asksFirst` looks at the screen before starting a delivery and again before typing.
While a view lies open over the input box the message stays queued (`queueHeld.reason` is
`covered`); a screen that shows neither the box nor such a view holds it for a minute in all
(`unread`), so that none ah doesn't know can hold it for ever. Another program in front of any
agent (an editor it opened with Ctrl+G, a pager) is told from the processes, not from the screen
(`programOver`): a child in the agent's own foreground group whose input and output are the
agent's terminal, which tmux still names as the agent. A command it runs in a terminal of its own isn't over it.
An editor or a pager known by name is, however soon it's opened; another program only when it began more than
3 s after the agent, since a launcher runs the agent itself that way (a Mac tells starts in whole seconds, so up
to 4 s there). A look that failed, or took over 300 ms and saw nobody, is taken again, three times at most
(`lookOver`); one that still can't tell holds a message as an unread screen does, a minute at most, and refuses Send Now
or an answer in words once: sent again within a minute, it goes. A program seen there for sure begins both anew. If the box disappears after
a paste, confirmation still checks the
conversation and leaves any uncertain delivery for the user to resolve.

Locks (all in-process, per session): the **input lock** (`Core.withInput`) serializes
everything typed into a session; snapshots have their own (`TurnSnapshots.exclusive`).
Nothing holding the input lock may wait on a pass (`tick()`): a pass delivers queued
follow-ups through the same lock, so the two would wait on each other forever.
Neither lock survives a restart: what must survive is on disk first (the queue, the message
being typed, the delivered-id ledger, the dispatch row). ah told to stop finishes what it's typing
(`Core.typingDone`, 6 s at most) and takes nothing more out of a queue; killed between a message
and its Enter, the next ah presses it or types it again. A slash command is in no conversation to
be looked for: only the first of the two covers it.

A start is finished before ah stops too, and answered (15 s at most). Killed in the middle of one,
the next ah knows it by its window: the command that opens it gives it its uid and `@ah-starting`, and
the one that presses Enter on the agent's line takes that off. Found still on it, no agent is coming:
the start is `never_started`, and the shell is closed if nobody has touched it (`Core.undoStartsCutShort`,
before the first pass). A worktree made for it stays, for the usual sweep; one that was still being made is written
down in the state folder (`making.ts`) and marked as its lock's reason: the next ah ends git and the project's hook,
and takes it back. One whose new checkout is being set up isn't cut short: the Enter on the setup's line takes
`@ah-starting` off and sets `@ah-setup`, with the agent's line beside it, and any ah sees that through (`setupRun.ts`).

Reading tmux into windows (`buildWindows`) is one read at a time: a read registers what
it finds (a new window gets its uid), so two overlapping reads could register one
window twice. The list counts only when it's whole (every field of every row, and as many
rows as tmux says there are). One cut short is read again, then fails the pass: the last
state stands, and nothing is registered or ended. A window that has lost its uid gets its
running session's back.

## Bounded contexts

| Context | Owns | Lives in | Talks to the rest through |
|---|---|---|---|
| Sessions & lifecycle | The registry of sessions (uid ↔ tmux window ↔ conversation), launch, resume, fork, status, the state stream | `core.ts`, `sessions.ts`, `registry.ts`, `launch.ts`, `tmux.ts`, `stateStream.ts` | `SessionGateway` (for other contexts), `Core` (for routes) |
| Messaging & delivery | Typing into an agent, the per-session queue, delivery confirmation, the delivered-id ledger | `queue.ts`, `core.ts` (send, sendNow) | `Core.send` → `SendResult` |
| Screens & answers | Reading an agent's screen (pickers, questions, sign-in/trust gates), answering it once | `choices.ts`, `wholeQuestion.ts` (pure), `agentgate.ts`, `answers.ts`, `knownProjects.ts` (the projects you've trusted, `TrustedProject`), `knownSpaces.ts` (the Spaces whose folder you have, `TrustedSpace`), `core.ts` (answering) | `WindowView.ask`, `askId` |
| Briefing | A day’s turns across this host, indexed by kind and capture time, or a House day with finished rows and sync progress kept at the hub. Backfill saves each page and its checkpoint together. | `briefing.ts`, `api/briefing.ts`, `hosts/briefingSync.ts` | `Briefing.day`, `Briefing.houseDay`, the runner’s `briefing` operation |
| Turn snapshots | The tree before each turn, the per-session switch, retention | `turnSnapshots.ts`, `snapshots.ts`; restore in `core.ts` | `Core.listSnapshots`, `restoreSnapshot` |
| Conversations & feeds | Transcripts on disk, per-harness adapters, the feed stream | `feed/`, `discovery.ts`, `replies.ts`, `search.ts` | `feedPage`, `streamFeed`, `discover` |
| Portability & migration | Continuing a conversation in another agent or host | `portable/`, `migrate/`, `fork.ts` | `PortableService`, `MigrationService` deps |
| Jobs | Scheduled and conditional runs | `jobs/` | `SchedulerDeps` |
| Recovery & interruptions | Sessions cut off or stuck on a provider error | `recovery/`, `interruptions.ts` | `RecoveryDeps`, `InterruptionDeps` |
| Notes | Scratchpads synced by revision, handed to agents | `notes/` | `NotesStore`, `Handoffs` deps |
| Spaces | Where sessions belong: the list, plain Spaces (their folder, preferences and memory), removing and restoring (docs/spec/17-spaces.md) | `spaces/` (`model.ts` pure; `files.ts`; `service.ts`) | `SpacesService` (Core reads `historyFilter` and `spaces.state()` through `CoreViews`) |
| Checkouts | Concurrent agent workspaces: automatic worktree isolation, atomic exclusive writer ownership, port/temp allocation, overlap & merge-tree checks, startup/periodic disk-pressure-aware GC (docs/spec/18-checkouts.md) | `checkouts/` (`settings.ts`, `model.ts`, `setupModel.ts` pure; `git.ts`; `service.ts`; `setup.ts`, what you agreed to have run and copied in a project's new checkouts, and `copyIn.ts`, which copies; `setupRun.ts` runs the command in the session's window, then starts its agent; `copied.ts` leaves those files out of whatever gathers a checkout's changes) | `CheckoutsService` (launch/resume/fork acquire & rollback, `api/checkouts.ts`, `CoreViews.checkouts`); `CheckoutSetups` |
| Subagents | The agents a session's agent spawned, as a tree of sessions: identity, lifecycle, capabilities, where each child's transcript is (docs/spec/16-subagents.md) | `subagents/` (`model.ts`, `claude.ts`, `codex.ts` pure; `store.ts` reads; `service.ts`) | `SubagentService` (Core holds it), `Core.subagentTree`, child refs through `Core.feedSource` |
| Review | Stacked PRs, reviewer chats, merges | `review/` (`view.ts`, `owners.ts`, `stack.ts` pure) | `ReviewService` deps |
| Outside agents | Key proofs, reserved names, owner decisions, per-Space grants and scoped reads. Needs-you approval, CLI profile/key, signed send/inbox, session reply. | `external/service.ts`, `external/signing.ts`, `api/external.ts` | `ExternalRegistry`, direct owner routes and separate admission results for registration and signed reads |
| Identity & access | Passkeys, native devices, tokens, the gate, admission | `auth.ts`, `gate.ts`, `admission.ts` | `Auth.identify` → `Caller` |
| Hosts | Peers, proxying `/h/<host>/…` | `peers.ts` | `Peers` |
| Hosts of this House | Machines that joined this ah: pairing, their connection, the sessions on them | `hosts/`: `protocol.ts`, `operations.ts` pure; `hub.ts`, `elsewhere.ts` on the hub; `runner.ts`, `execute.ts` on the host; `api/hosts.ts` | `HostStore` (`Host`), `Launches` (`Launch`), `Elsewhere` (`RemoteWindow`, the last inventory) |
| Files & uploads | Rooted file access, downloads streamed from a checked descriptor within their announced length, streamed uploads and ZIP64 folder downloads (bounded metadata walk, one open file and 64 KiB payload chunks); Clear preserves pending input, jobs, moves and receiving uploads | `files.ts`, `uploads.ts`, `uploadReferences.ts` (pure matching), `fileArchive.ts` | `safePath`, `receive`, `planArchive`, `sendArchive`; each owning context supplies pending content, wired in `main.ts` |
| Storage | Cached, read-only disk accounting per host; worktrees grouped under their repository, project shares and session detail | `storage/` (`model.ts` pure; `files.ts` metadata only; `service.ts`); the background SQLite reader measures index pages and text | `StorageService`, `api/storage.ts`; read-only host routes require `storage` 1 |
| Voice, side chats, subscriptions | Provider calls through your subscriptions | `voice.ts`, `sidechat.ts` | `VoiceService`, `SideChatStore` |
| Updates | Moving the checkout to GitHub's main, rebuild, watched restart and going back, on every machine of the House | `update.ts`, `updateWatchdog.ts`, `houseUpdate.ts` | `/api/system/version`, `/api/system/update` |
| Attention | Web Push, APNs, Live Activities, alerts through a relay | `push.ts`, `apns.ts`, `pushRelay.ts` | `Push.alert` |
| Supervision & fleet | Cross-session roles/ownership, fail-open alert muting, external approval guardrails, durable async mailbox & task ledger, pure CLI helpers | `supervision.ts` (pure), `cliHelpers.ts` (pure), `fleet/` (`mailbox.ts`, `tasks.ts`, `api.ts`) | `Core.setSupervision`, `MailboxStore`, `TaskStore`, `/api/fleet/*` |
| Reaching you | What agents ask you and tell you: questions are decisions (`jobs/question.ts` (pure), `Scheduler.ask`), notices their own store; a muted session's push held until its supervisor has had its time, then told together | `notices/store.ts`, `heldAlerts.ts` | `NoticeDeps`, `HeldAlerts` sources, `/api/notices`, `/api/jobs/ask` |
| Usage | Tokens and limits from transcripts, local plan reports for display | `usage/` (`windows.ts` pure, `local.ts` reads) | `UsageDeps` |

## Decisions

- **Late binding through one typed call, not constructor injection.** Core and the
  contexts built on it need each other (review shows in the state; review sends
  through Core). `core.connect({...})` takes every connection at once, required by its
  type, once; contexts get `deps` objects. A DI container would hide the same graph.
- **Route tables, not a framework.** `route(method, regex, handler)` and a first-match
  `match()` are 40 lines; the manifest test pins the result. Handlers keep using
  `send`/`readJson`/`str` directly.
- **At most once for typed text.** When ah can't tell whether text reached the agent
  (a paste that partly landed), it counts as delivered: a lost message is visible and
  can be sent again, a duplicate turn can't be taken back. Named messages make the
  retry safe.
- **Contracts are additive and observed.** The wire-shape manifest is generated from a
  running host and only ever checked for removals and retypes.

## Known debt (ranked)

1. **Core still reaches tmux directly** (`import * as t`): its ordering guarantees
   (Stop between a paste and its Enter, a double answer) can only be tested end to end
   with a fake agent. A `Terminal` port handed to Core would make them unit-testable.
2. **`Core.tick` is one long pass**: reading tmux, adopting transcripts, queue delivery,
   snapshots, alerts. Its pure parts (the state diff, turn boundaries, answer holds)
   are out; the pass's own ordering is still implicit.
3. **`review/service.ts`** still holds sync, merge and dispatch decisions
   next to their gh/git effects (`layerNeeds`, merge runs, the dispatch watcher). Its
   merge state (`merging`, `settle`) lives in memory and is lost on restart.
4. **Locks are per process.** A second server on one state folder is refused
   (`stateLock.ts`), but anything else writing the database isn't serialized; invariants
   that must hold across processes (one open review per PR, one position per layer)
   have no database constraint.
5. **A review dispatch has no outbox.** Its row is written before the message goes
   out (so a sent message is never unrecorded), but a crash between the two leaves a
   row whose message never went: it settles as "no push". Re-sending pending rows
   under their own id at start (the send ledger makes that safe) would close it.
6. **Tests aren't type-checked** (`tsconfig.json` covers `server/` and `web/`).


Clear asks the durable upload owners once in pages of 100 rows. It starts a temporary write
journal at the gated database boundary before that scan, including statements and transactions
already under way. The journal extracts matching upload names into a set; unrelated saves do
not prevent deletion. Each unlink follows a live draft/queue check without an intervening await.
No file is moved aside. A refused durable scan removes nothing, and stopping Clear leaves every
remaining file at its original path. Mail protects unread receivers still in the registry;
reading as the receiver records a receipt without acknowledging, independently for broadcasts.
Older mail without a recorded receipt remains conservatively unread until the receiver reads it.

Whose words they are decides what a mention of the folder itself means (`uploadReferences.ts`).
An owner of words that will still run or be sent (a job, a waiting message, a draft) hands
them over as `Owned`, with its kind and title: there the folder, however it's
written, keeps everything in it, and the route answers who (`held`). Everyone else hands over
plain content, where only a file named by its path counts: notes, mail and Space files speak
of the folder all the time, and every move's record carries its path (`from.uploadsDir`). The journal carries each write's table (`Written`), so a job saved
while Clear scans is read as a job's and a note as a note's.

Space files are read through links (`spaces/uploadFiles.ts`): `AGENTS.md`, `memory/*.md` and the
files directly in `artifacts/`. Files inside folders under `artifacts/` are not read. A drafts
file that can't be parsed is moved aside by `Drafts` at start and its raw text is still read;
a single bad row is only left out.

### Outside delivery (disabled pending web approval and compatible readers)

`external/ledger.ts` uses the incoming message row as its queue item. One transaction
checks the active agent, key and exact Space grant, records the thread, message and
audit event, and reserves the client ID. Only the original grant ID can release that
row. Pause, revoke, removal and grant withdrawal permanently refuse pending rows in
their own transactions. The owner can answer into the agent’s durable inbox without
typing into a session. Relaunch carries the thread forward and refuses any unsent
message signed for the prior UID.

After a tick, one drain looks at the first item per local session. `Core.sendExternal`
takes the input lock. It requires a live agent, an idle session, a readable empty box,
a clear screen and no outstanding ordinary input. There is no picker, answer, start,
interrupt or send-now operation here. The queue commits the conversation mark before
pasting. After that commit a restart only looks for the turn. A crash just before paste
can lose the send. A positive transcript match alone means delivered. After five
minutes an unresolved attempt becomes failed with reason `unconfirmed`, and is never
retried automatically. A person should check the conversation before resending.
