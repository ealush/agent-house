// What this host can do, for clients to read before they offer a feature. The
// state's `api` must stay what shipped clients expect (the native app accepts
// exactly one value), so new capabilities are announced here instead: one
// version per feature, bumped when that feature's routes or shapes change in a
// way a client must know about. An older host sends no entry for a feature, and
// a client then says the host doesn't support it yet rather than guessing.
//
// Contract (docs/spec/13-conductor.md): `features` appears in GET /api/hello
// (before sign-in, versions only), in the state stream, and with each feature's
// limits in GET /api/capabilities.

/** Feature name → contract version. Each feature module adds itself when it ships. */
export const FEATURES: Record<string, number> = {
  /** GET /api/briefing?from=&to=: a day's turns on this host, end exclusive (at most 25 hours); each turn's changes come from the next snapshot in its session. 2: `house=1` reads kept turns from joined hosts, backfilled when they connect and pushed as each turn is captured there. */
  briefing: 2,
  /** Cached, per-host storage accounting and project detail. 2: GET/PUT /api/storage/attachments for opt-in age-based cleanup of old uploads. */
  storage: 2,
  /** Per-session companion shells: /api/sessions/:uid/terminal, windows' terminal status. 2: GET …/terminal/text, POST's `run: false`. */
  attachedTerminal: 2,
  /** GET /api/capabilities and these versions. */
  capabilities: 1,
  /**
   * /api/upload and /api/fs/upload stream to disk, with explicit limits and `code` on refusal.
   * 3: POST /api/system/uploads/clear deletes only what nothing still needs: files a waiting message, a draft, a job, a note,
   * the prompt history and the like name stay, and so does everything from the last day. It answers `kept` (how many are
   * left) and, when words still to run or be sent are about the whole folder, `held` `{ kind: job|message|draft|copy, title }`:
   * whose they are (the job's name, the session's), and then nothing more went. A client says so before it asks.
   */
  uploads: 3,
  /** GET /api/fs/archive/plan?path=&includeDependencies=1: name, files, bytes, skipped, links, excluded, other, unreadable, revision. GET /api/fs/archive with the same query and revision streams a ZIP64. No links followed; .git and node_modules excluded by default. Both take ?host= for a joined machine. */
  fileArchives: 1,
  /** POST /api/windows is safe under concurrent requests for the same tmux session. */
  concurrentCreate: 1,
  /** /api/portable: portable documents, preview/continue in another agent, lineage, operations (server/portable). */
  portable: 1,
  /** /api/migrations: move a stopped session to another trusted host, with progress, retry and rollback (server/migrate). */
  migration: 1,
  /** /api/jobs: scheduled, recurring, dependent and event-triggered agent work with decisions (server/jobs). 2: `every` interval heartbeats, `session` `waiting`/`repeat`/`*` triggers, `skipIfBusy`/`ifLive` policies, non-transcript harness settlement. 3: a decision with `options`, `freeText` and `expiresSeconds`, answered by `{ choice }` or `{ text }`, quoted as `{{answer}}`. */
  jobs: 3,
  /** POST /api/jobs/ask: a session of any role asks you something, told the answer as a message; POST /api/jobs/runs/:run/withdraw takes it back. State's `jobs.waiting[].from` and `askedAt`. 2: state's `jobs.over`: the questions of the last day that are over, each with `from` and `text` as a feed entry has them (`from.event: 'withdrawn'` for one taken back). */
  askUser: 2,
  /** What agents want you to know: state's `notices` ({ count, open }), POST /api/notices (from any session), POST /api/notices/dismiss { ids } (server/notices). */
  notices: 1,
  /** Recovery from rate limits, provider errors and crashes: windows' `recovery`, /api/sessions/:uid/recovery (server/recovery). */
  recovery: 1,
  /** POST /api/review/sessions/:uid/pulls: open a pull request for a branch the session committed on, and the review of it. */
  reviewPulls: 1,
  /** POST /api/review/pulls/open { repo: 'owner/name', pr, from? }: a pull request's review from a link to it on GitHub, the stack it's in or a new one from its chain (`{ stack, pr, created }`); 404 for a repository this host doesn't work in. */
  reviewLinks: 1,
  /** GET /api/review/pulls/known?repo=owner/name&n=1,2,…(≤50): which of those numbers are pull requests in that repository, any state (`{ repo, pulls, none }`; `none`: which aren't, and one in neither is one GitHub gave no word on; a host that sends no `none` doesn't say), so a session's "#286" is a chip only when it names one; 404 for a repository this host doesn't work in. */
  reviewKnownPulls: 1,
  /** GET /api/review/pulls/states?repo=owner/name&n=1,2,…(≤50): how those pull requests stand now (`{ repo, pulls: [{ number, title, url, state: open|draft|merged|closed, checks: pass|fail|pending|unknown|null, at, current }], none: [numbers] }`). `checks`: null when it has none, `unknown` when GitHub won't say. `at`: epoch seconds when it stood so; `current: false`: GitHub couldn't say how it stands by now. `none`: those that are no pull requests there; one in neither list: GitHub has given no word on it (yet). */
  reviewPullStates: 1,
  /** POST /api/review/stacks/:id/ready: every draft in the stack out of draft at once. */
  reviewReady: 1,
  /** POST …/layers/:pr/dispatch takes `postToGitHub` (what was sent goes on the PR as a review; the answer's `github` says how it went) and `attachments` (paths of uploads, for the agent only). */
  reviewPost: 1,
  /** GET /api/review/stacks/:id/layers/:pr/checks (check runs, failing tests/log excerpt, flaky detection, passed-above note) and POST …/checks/rerun (rerun failed workflow jobs). */
  reviewChecks: 1,
  /** GET /api/review/stacks/:id/layers/:pr/context: a layer beyond its diff, its author and dates, what it closes or names, labels, reviews, review threads, and one history of GitHub's timeline and Review's own record (`{ pr, url, github, events }`). */
  reviewContext: 1,
  /** POST /api/review/stacks/:id/layers/:pr/github-review { event: COMMENT|APPROVE|REQUEST_CHANGES, body, findingIds }: a review straight to the PR's author (`{ github, stack }`); requested changes wait on the author as a `github` dispatch. The context's `viewer` says when it's your own PR (comment only). */
  reviewVerdict: 1,
  /** POST /api/review/stacks/:id/merge and …/layers/:pr/merge take `plan` `[{ pr, head }]`: what was confirmed, each pull request that lands in order at the head it was shown at. What would land now is exactly that, or it's refused before anything is marked or merged (409 `stack_changed`). */
  reviewMergePlan: 1,
  /** Review is told the commit you were shown: `head` (and `base`, what it was compared with) on POST …/layers/:pr/approve, /accept and /dispatch. Marking or accepting another than the current one is 409 `layer_moved_on` with the current `head`; approving without one is 409 `commit_not_named`; accepting without one settles the findings and marks nothing reviewed. GET …/layers/:pr/diff takes `head`/`base` too (the diff as it was at that commit), and `mode=push&from=<revision id>`: what was pushed after it. A comment is of the commit it was written on: POST …/findings and a dispatch's `comment` keep `head`/`base` (one never here is 404 `revision_not_found`), a finding answers with its `head`, and GET …/dispatch drafts its words with them. */
  reviewShownCommit: 1,
  /** GET /api/review/stacks/:id/layers/:pr/diff says every file it changes, by git's own list: `files` `[{ path, from?, additions, deletions, binary, shown }]`. One not `shown` didn't fit in `text` (400 KB, whole files) and comes on its own with `&path=` (up to 8 MB; still not `shown`: longer than that). Absent for a `range`. */
  reviewDiffFiles: 1,
  /** A layer's `dispatch` (and `review.fixing[]` in the state) says where its message is: `phase` queued | delivered | working, by the message itself, and `asks` while the agent waits for your answer. `state` "unsent": you took it out of the queue. */
  reviewMessagePhase: 1,
  /** /api/usage: tokens per session, model, provider and day, rate-limit windows, estimates, export (server/usage).
   * 2: shared and model-specific plan windows, including Claude Code's local /usage report. */
  usage: 2,
  /** PUT/DELETE /api/push/apns/activity: Live Activity updates over APNs; phases incl. starting/failed, `until`, `rotated` tokens. */
  activityPush: 1,
  /** GET/PUT/DELETE /api/push/relay, POST /api/push/relay/test: alerts for the App Store app while it's closed, sealed for the phone and passed on by a relay (server/pushRelay.ts). Off until the host sets one: `configured`. */
  pushRelay: 1,
  /**
   * Sessions cut off by a tmux server stop, a host restart or a closed window: history's `interrupted`, state `interruptions`, /api/interruptions (server/interruptions).
   * 2: ah brings the first two causes back by itself (server/revive.ts); one it couldn't carries `interrupted.failed` ({ at, error }).
   */
  interruptions: 2,
  /** POST /api/sessions/:ref/resume on a live session whose agent has exited (Send Now's 409 `agent_gone`) starts the agent again in its window, in a fresh shell, on its conversation (`resumed: true`); what waited queued goes in once it's back. Where its shell isn't surely free (something half typed, a job still running under it), it goes on in a new window, and `left` names the old one, a terminal of its own now. */
  resumeInPlace: 1,
  /**
   * Sessions on other hosts of this House (docs/spec/20-one-house.md): POST /api/windows takes
   * `placement: { hostId }` and `requestId`; a session with `host` runs there, and is messaged,
   * answered, stopped and opened by its uid like any other (what isn't there yet answers 501
   * `unsupported_on_host`). `executionHosts` in the state, once there is more than one.
   * 2: a session there uses `ah` as one here does, and a Chief of Staff can run there.
   * 3: `executionHosts` say their agents and folders; GET /api/hosts/:id/projects|dir|list|complete
   * answer for a host as /api/projects, /api/dir, /api/fs/list and /api/fs/complete do here;
   * GET /api/hosts/last?cwd= says where you last started a session on that project.
   * 4: POST /api/sessions/:uid/move `{ hostId, cwd?, preview? | acceptWarnings? }` moves a session to another host, under its uid.
   * 5: everything /api/sessions/:uid does here it does for one there: snapshots, branches, usage, recovery, its terminal,
   * subagents, side chat, preview, fork, relaunch, and going on in another agent.
   * 6: `?host=<id>` on GET /api/fs/list|complete|file|media, POST /api/fs/mkdir|upload and POST /api/upload: that machine's files.
   * 7: `?host=<id>` on /api/usage (and /limits, /refresh), GET /api/harnesses, /api/worktrees (and /remove-bulk) and /api/checkouts;
   * /api/search and /api/search/all find its sessions' conversations (`uid`, `hostId`); history and `interruptions` say of them what they say of ones here.
   * 8: a job's launch action takes `hostId`.
   * 9: /api/review/sessions/:uid/* answer for one there, by the clone here of its GitHub repository, and reviews offer and send to it.
   */
  multiHostExecution: 9,
  /** `executionHosts` (and GET /api/hosts) say each joined host's own `presets`: its models, efforts, modes, defaults and CLI versions, as `presets` says this ah's, without command lines. Absent for a host whose ah is too old to say: its `agents`, by this ah's presets, as before.
   * 2: POST /api/windows refuses what that host doesn't have (an agent, model, mode or effort) before asking it, 400 `not_on_host`; POST /api/harnesses/check takes `?host=<id>`.
   * 3: GET /api/hosts says what keeps each joined host out of step with this ah, `attention: [{ kind: 'ah'|'agent'|'feature', text }]`, and `summary: { attention, text }` of them all (null while none joined). A joined host's `connection` goes up each time it connects: when to read that again. */
  hostPresets: 3,
  /** POST /api/sessions/:uid/relaunch takes `interrupt: true`: a working or waiting session restarts too (not one behind a sign-in or trust screen, 409 `gate_first`); its turn is stopped, and the agent is asked to carry on, first in its queue. For a mode only a relaunch reaches (agy's YOLO) mid-turn. */
  relaunchInterrupt: 1,
  /**
   * /api/voice: dictation through a speech subscription, cleanup by a chat one, the Voice settings (server/voice.ts, docs/spec/14-voice.md).
   * 2: reading aloud through a reading subscription: settings' `reading`, POST /api/voice/speak, POST /api/voice/models' `kind: 'reading'`.
   * 3: how the reading voice reads: settings' `reading.narration` (a direction, "warm" by default where the model takes one) and `reading.narrations`; `maxChars` leaves room for it.
   */
  voice: 3,
  /** /api/notes: scratchpads, Markdown notes kept as sessions of their own, synced by revision, saved as files, handed to agents (server/notes, docs/spec/15-scratchpads.md). */
  /** 2: a note's `sessions`, the ones it started or was handed to; POST /api/notes/:id/sessions records one started from it. */
  notes: 2,
  /** A session's draft (GET/PUT /api/sessions/:uid/draft) keeps the chips its box held over the words: optional `parts`, `[{ kind: 'quote' | 'reuse' | 'paste', body, source? }]`, which the text begins with. Saved without them, it has none. */
  draftParts: 1,
  /** PUT …/draft takes `over`: the `at` of the draft it was written over, or null for none. Another one there by then is 409 draft_newer, with that `draft`, and nothing is written. */
  draftOver: 1,
  /** Windows' `lastAskAt`: when the session last asked you something or was answered, later each time: whether that happened since a message was sent, also for a page that was cut off. */
  lastAsk: 1,
  /** Windows' `draft`: a session's unsent composer text, plain and clipped (`{ text, at }`, null when its box is empty), for lists to show as "Draft: …". */
  draftPreview: 1,
  /** GET /api/fs/complete?dir=&q=: the @ completion's files under a folder inside files.roots, for a box with no session (a note's Space). */
  folderFiles: 1,
  /** A prompt is answered once: a second approve/deny/choose for the prompt just answered is 409 `already_answered`. 2: POST …/send takes `prompt` too, the `askId` its sender saw: one key ("2") or words that would answer another request are 409 `prompt_changed`, one key for none 409 `not_waiting`, and nothing is typed or queued. */
  answerOnce: 2,
  /** Windows' `queueHeld` ({ reason, since }): why what's queued isn't going in now, and since when the oldest has waited. New reasons may be added: one a client doesn't know is its turn. `covered` may name the program that lies over the agent, `by`. */
  queueHeld: 1,
  /** Windows' `cwdGone`: true while nothing is at the session's `cwd` any more (its folder was deleted). */
  cwdGone: 1,
  /** POST /api/sessions/:ref/send takes an optional `id` ([\w-]{1,40}): asking again with it answers, never types twice. 2: GET /api/sessions/:uid/sent/:id says what became of it, sending nothing. */
  sendId: 2,
  /** Subagents as sessions (server/subagents, docs/spec/16-subagents.md): windows' `subagents` counts, GET /api/sessions/:ref/subagents, child refs' feeds. */
  subagents: 1,
  /** /api/spaces: where sessions belong; Spaces with shared preferences, memory, knowledge promotion & explicit session membership (server/spaces, docs/spec/17-spaces.md). 2: Space-owned context for all Space kinds, PUT /api/sessions/:uid/space, knowledge promote, Chief brief. 3: Spaces are only the ones made (a repository or folder is a project, attached to one with PUT /api/spaces/:name/projects); `space` on sessions and History is the Space each is in (absent: none). 4: the list also has the `projects` sessions run in and, asked by a session, where it is (`you`); PUT /api/spaces/:name/name renames one; a name may be in any script. */
  spaces: 4,
  /** /api/checkouts: concurrent agent workspaces with automatic worktree isolation, atomic exclusive writer ownership, runtime ports, overlap & merge-tree checks, and disk-pressure-aware GC (server/checkouts, docs/spec/18-checkouts.md). */
  checkouts: 1,
  /** GET /api/checkouts/setup?cwd= : what's run and copied in a new session's checkout of that project, what the project proposes and what could be copied, by name.
   * PUT (a person signed in, in a project they've trusted) `{ cwd, command, files, secrets, proposal, env, at }` answers it: `proposal` is the id of the one shown, `env` that of the variables shown, `at` (may be left out) when the answer shown was given, null for none; 409 `setup_changed` when one of them is another by now. Both take `?host=<id>` (server/checkouts/setup.ts). Windows' `setup` ({ state, at, command, exit, why, left, again }, or null) says how the session's own went: `running` (its agent starts after it), `done`, `failed`, `unknown`, `without`; a client that knows no other takes a new one for `unknown`.
   * 2: the view has `env` ({ id, names, lines }, or null), the variables the project's `.ah/workspace.json` sets for the line, and `wasEnv` ({ names, lines, shown }), those agreed to before they changed; `shown` false: agreed to before they were shown, so it isn't known which. `lines`, each as NAME=value, and `id` are for a person alone: null for anybody else. A yes is to the line and to them: a client shows both, and an answer with a command that doesn't name them is 409 `setup_changed`. A machine with 2 takes its hub's word that a person asks (`?host=`).
   * 3: GET /api/sessions/:uid/setup (a person signed in): `{ command, said, cut, now }`, the end of what a failed one printed, null when that's not kept (`command` null: it started without one); `now` ({ command, env, why, root, project }) is the line agreed to at this moment with the variables it runs with, or why there's none; `root` the session's own checkout, where it runs whatever folder its window is in (null: it's gone, or another's by now), `project` whose setup it is. POST there with that `command` and the id of that `env` runs it in the session's terminal, `again` in its row since when; 409 `setup_changed` when they're not those agreed to by then, `setup_nowhere` without that checkout. */
  checkoutSetup: 3,
  /** Every message ah types is watched until the agent's conversation shows it; one whose own turn isn't found is listed first in GET /api/sessions/:uid/queue?unsent=1 with `unsent: true` (it may have arrived, and clients say so; send-now sends it again, DELETE lets it go), counted in windows' `unsent`. 2: until it shows there, it's the window's `delivering` (`{ id, text, at }`, else null), and Send again takes what's left of the first one out of the agent's box before typing it again. */
  unsent: 2,
  /** Windows' `turnSince`: epoch seconds when the turn that runs (or asks you something) began, null between turns (server/turnClock.ts). Streams say `event: ping` with `{ every }` ms, so a connection gone silent is known for dead. */
  turnClock: 1,
  /** /api/system/logging: the host's developer log (on/off, daily folders, last three days kept) and devices' log bundles (server/devlog.ts). */
  logging: 1,
  /** GET /api/fs/media?path=: a picture, video or sound file streamed in byte ranges for the media viewers, read-only, from files.roots and files.media (server/files.ts). */
  media: 1,
  /** POST /api/sessions/:uid/forward: forward a session's prompt/attention to the user's devices; canonical permission levels across harnesses. */
  sessionForward: 1,
  /** PUT /api/sessions/:uid/supervision, GET /api/system/audit, fail-open alert muting, external approval guardrails and caller attribution. */
  supervision: 1,
  /** A Space's live Chief supervises every agent session in it, running or ended, that no live session supervises: written as their `supervision`, nothing to adopt (docs/spec/17-spaces.md). */
  spaceChief: 1,
  /**
   * /api/fleet/mailbox and /api/fleet/tasks: durable cross-session async mailbox and fleet task ledger.
   * 2: live `fleet.revision` in SSE state and per-recipient broadcast acks.
   * 3: POST /api/windows accepts `taskId` and assigns the task when the session starts.
   * 4: a task launch answers 409 `task_waiting` until its direct predecessors are done, unless `startEarly` is true.
   */
  fleet: 4,
  /** POST /api/review/stacks/:id/findings/:finding/restore and POST /api/fleet/tasks/:id/restore: Undo for one just deleted, as it was and by the same id; 404 once it's no longer kept (ten minutes, or a restart). 2: DELETE /api/sessions/:uid/queue/:id says how many were still waiting (`removed`; 0: the agent has it), and POST …/queue/:id/restore puts it back where it stood; 404 `queue_item_gone` when it can't. */
  undoDelete: 2,
  /** Windows' `scm`: files uncommitted in the session's checkout, and its branch's pull request (open, draft, merged, closed) with its checks in one word (server/scm.ts). */
  sourceControl: 1,
  /** GET /api/system/version (the checkout's commit, branch, app releases) and POST /api/system/update: move the checkout to GitHub's main when it serves the client's `requires`, build, restart (server/update.ts). 2: the restart is watched, an update that doesn't come up is rolled back, and the version says how the last update went (`lastUpdate`). */
  serverUpdate: 2,
  /** POST /api/system/update `house: true` on a hub: it first, then every joined host to the very commit it moved to (server/houseUpdate.ts); GET /api/system/version `hosts` (each machine, the commit it runs, its part in the last House update) and `house` (that update). */
  houseUpdate: 1,
  /** POST /api/sessions/:uid/move: the plan's `prepare` (what the other machine would make for it when it has no folder: its checkout, cloned from its remote; its worktree, on its branch at its commit; or a folder) and `prepare: true`, which makes it before the session stops and takes it back when the move doesn't happen (server/migrate/prepare.ts). */
  movePrepare: 1,
  /** POST /api/sessions/:uid/move: each warning of a plan has a `state`, a mark of exactly what it's about, and `accepted` names the ones that were shown. One that isn't among them, whenever it turns up on the way, stops the move: 409 `needs_confirmation` with `requirements`, and the session runs where it was. */
  moveAccepted: 1,
  /** POST /api/sessions/:uid/move with `bring: { secrets: [] }` and `prepare: true`: its unfinished work goes with it, into a checkout the other machine makes. The plan's `work` is what it is (`n` files, `bytes`, `largest`, `secrets`, `committed`, `branches`; `goes` and `stays`, that in plain words, and `tick`, whether who asks may tick a secret), null when it stays, and a `work_stays` warning says why. A plan that doesn't bring it has `goes` and `stays` of its own. A warning that those or the list of secrets say already is `told`. The answer's `brought` is how many files went, and how many of them look like a secret. A machine it's turned off on (`AH_MOVE_WORK=0`) doesn't announce it. `secrets`: the files that look like one which a person signed in ticked; anybody else's are refused (`owner_only`). GET /api/kept, GET and DELETE /api/kept/:host/:id: the copies kept for 30 days where they left (server/migrate/kept.ts). */
  moveWork: 1,
  /** What ah types into a session for another session or for the host (an event about a worker, a session's message, a mail's wake-up) says whom it's from: feed entries' and queue items' `from` (`{ kind: event|message|mail, session, title?, agent?, role?, space?, event?, subject?, mail? }`), their text its words alone (server/envelope.ts). 2: what ah says itself too: `by: 'ah'`, `kind: 'answer'` (your answer to the session's question: text your words, `question`, `run`) and events `expired`, `closed`, `interrupted`, `continue`, `scheduled`, `decided`, `mail`. 3: words sent without a session and by no one signed in: `kind: 'message'`, `event: 'unknown'`, titled "Sender unknown", `session` the one it's in; such a question, decision or notice has `unknown: true`, such a mail `sender: 'unknown'`, and a draft's `by` says who wrote it. 4: such a sender may say a name and one emoji (`claims`, `icon`, beside `event: 'unknown'` only; `title` stays "Sender unknown", the name is said, never checked, and opens nothing); mail keeps the name in `claimedFrom` (and `claimedIcon`). 5: it may also say what kind of agent it is and what it's doing (`type`, `intent`, beside a claimed name only); the host resolves that to its own picture (`avatar`, a path on this host, GET /api/avatars/v1/<type>-<intent>.png) unless an explicit `icon` stands instead. Clients render the path as sent and know no list of types, so a new type is a server change alone; mail keeps them in `claimedType`/`claimedIntent`/`claimedAvatar`. 6: a registered outside agent's words carry `external` (its `xa-…` id) and `message` (its ledger id) beside `event: 'unknown'`, its registered name in `claims` and the same picture fields; the host sets them alone, after checking the agent's key, and signs them. A reader that doesn't know them shows the claimed name, name not verified, as before; one that does says "outside agent" and opens its page. */
  messageFrom: 6,
  /** Registered outside agents: Needs-you join approval, per-Space grants, signed queue-only send and reply inbox (`ah agent register`, `--as`). Announced as 1 only where it's on (sign-in on, host not joined, AH_EXTERNAL_AGENTS not 0) and 0 where it is off, so a page never asks a host that would answer 404. GET /api/external/agents also says `claimed` ({ open, flipAt }) and each pending row's `wasRevoked`; legacy claimed senders default open only until 1 March 2027 (AH_CLAIMED_SENDERS=0 closes now, =1 keeps open), and closed refuses an unknown caller every write at admission. 2: an approval or a Settings edit may grant All spaces (including future) as `allSpaces`, and Settings lists every agent with its Spaces, pause/resume, revoke, and the rekey state of a revoked name. */
  externalAgents: 2,
  /** An agent's folder-trust question is asked once per project: launch `trust` says yes only in a project you've trusted on that machine, and a yes by a person signed in makes it one (server/knownProjects.ts). Without it, `trust` says yes in any folder. */
  trustOnce: 1,
  /** GET /api/trust: the projects and Spaces whose folder you've trusted on this machine, since when and from which device; DELETE /api/trust `{ path, kind? }` takes one back. A conversation says each yes ah gave from it, as an `info` notice (server/trusted.ts). */
  trustList: 1,
  /** Windows' `reply.userAt`: when the person last said something in the session's conversation (ms; `reply.at` when they have the last word), for lists ordered by the latest message of yours. */
  replyUserAt: 1,
  /** Windows' `yours` (epoch seconds when a person first started, wrote to, or answered the session) and `chief` (the uid of the Chief that manages it): a person's own state leaves `supervision.managedBy` out of a session that is theirs, so it stands in their list once and not under its Chief, while every other reader keeps the real field (server/yours.ts). */
  yourSessions: 1,
  /** WebSocket /ws/live: a page's event streams (/api/events, a session's /feed/stream, and a linked machine's as `/h/<host>/…`), all over one connection (server/live.ts, frames in server/mux/frames.ts). The same streams stay at their own addresses. */
  live: 1,
  /** GET /api/summarize/used `{ used }`: what wrote Send to…'s summaries, the last used first: ids of subscriptions a summary came from (POST /api/summarize, asked by a person), and "none" for "No summary", which PUT there `{ id: "none" }` says. Without it each device keeps its own. */
  summaryUsed: 1,
  /** DELETE /api/auth/passkeys/:id ends every sign-in made with it (`ended`: how many); GET /api/auth/overview's sessions say which passkeys can have made each (`madeWith`), and `?unsure=1` ends those with more than one too. */
  passkeySignIns: 1,
};

/**
 * Whether this machine sends and takes a session's unfinished work. `AH_MOVE_WORK=0` turns it off
 * here: then it answers as an ah from before it, asked or asking, and doesn't announce it.
 */
export const carriesWork = (): boolean => process.env.AH_MOVE_WORK !== '0';

let externalReady: boolean | (() => boolean) = process.env.AH_EXTERNAL_AGENTS !== '0';
/** The composition root says whether outside agents can actually join here. */
export const setExternalAgentsReady = (ready: boolean | (() => boolean)): void => { externalReady = ready; };

/** What this machine announces: each has its own, as a House can have some that are off on one of them. */

export function features(): Record<string, number> {
  const { moveWork, externalAgents, ...rest } = FEATURES;
  const outside = typeof externalReady === 'function' ? externalReady() : externalReady;
  return { ...rest, ...(carriesWork() ? { moveWork } : {}), externalAgents: outside ? externalAgents : 0 };
}
