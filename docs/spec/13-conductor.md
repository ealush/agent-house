# 13 · Conductor (`CND`)

ah as an always-on conductor: conversations that move between agents and hosts,
work that runs on a schedule or when other work finishes, agents that recover from
temporary failures, and a view of what it all uses. Lifted from the feature freeze
by the owner on 14 November 2026.

This file is both the product spec and the **protocol reference** for clients (the
web app, the CLI, the native app). Every shape below is what the server sends;
TypeScript sources of truth are named beside each section.

## Contract rules (all of `CND`)

- **`api` stays 28.** Shipped native apps accept exactly that value. New capabilities
  are announced in `features` instead: a map of feature name → contract version, in
  `GET /api/hello` (before sign-in; versions only), in the state stream (`features`
  top-level key), and in `GET /api/capabilities` (with limits). A host that doesn't
  list a feature doesn't have it; a client says so instead of guessing.
  (`server/features.ts`)
- **Additive only.** New fields are optional; no existing field changes meaning; no
  new value appears in an existing enum (`status`, `statusSource`, history `kind`, ask
  `kind`): new state lives in new fields.
- **Errors** are `{ "error": string, "code"?: string }`. `code` is stable and meant
  for branching; `error` is for people. Clients that only read `error` keep working.
- **Same gate as everything else.** Every route below is behind sign-in (or the host
  token), X-AH and exact Origin on writes, the native bearer rules, revocation. None
  is public. Sessions are only ever started from configured agents, through the same
  launch path as New session, and every action is in the audit log.
- **Idempotency.** Operations that start something take an `idempotencyKey`
  (8–120 of `[\w:.-]`). The same key returns the same operation (`existed: true`,
  HTTP 200) and starts nothing new, also when two requests race.
- **One answer per prompt** (feature `answerOnce`). Approve, deny, choosing a row and
  a free-text answer sent while it waits type keys: a second answer to the prompt just answered is refused, 409
  `already_answered`, until the session leaves that prompt (or 4 s pass); a prompt ah couldn't read is never held.
- **Messages are named too** (feature `sendId`). `POST /api/sessions/:ref/send` takes
  an optional `id` (1–40 of `[\w-]`). Asked again with the same id, a message still
  queued answers `queued` (its `queueId` is the id) and one already typed answers
  `delivered`, with nothing typed twice: each session remembers the ids of its last 64
  delivered messages, across restarts. Without an id, every send is a new message.
- **A message names the request it answers** (`answerOnce` 2): `prompt`, optional, is the `askId` its sender saw.
  One key ("2") picks a row of that request; when the session asks something else by now it's 409 `prompt_changed`,
  when it waits for nothing 409 `not_waiting`, and nothing is typed or queued. Words that would be typed as the
  answer to another request are refused the same way; words that wait for a picker, or go in as a message, go on
  as before. An older host doesn't read it.

Every feature and its current version is in [`versions.json`](../../packages/protocol/versions.json). The
ones this page is about:

| Feature | Version | Routes |
|---|---|---|
| `capabilities` | 1 | `GET /api/capabilities` |
| `uploads` | 3 | `POST /api/upload`, `POST /api/fs/upload` (streamed, limits, `code`); v3: `POST /api/system/uploads/clear` deletes only what nothing still needs, and says what stayed |
| `concurrentCreate` | 1 | `POST /api/windows` safe under concurrent requests |
| `portable` | 1 | `/api/portable/*` |
| `migration` | 1 | `/api/migrations/*` |
| `jobs` | 3 | `/api/jobs/*`, state `jobs` (v2: `every` interval triggers, `session` `waiting`/`stalled`/`repeat`/`*`, `overlap` triggers, `skipIfBusy`/`ifLive` policies, non-transcript settlement) |
| `sessionForward` | 1 | `POST /api/sessions/:uid/forward` (escalate a session prompt to user devices), canonical permission levels (`plan`/`ask`/`edits`/`auto`/`bypass`) |
| `supervision` | 1 | `PUT /api/sessions/:uid/supervision`, `GET /api/system/audit`, `X-AH-Session` actor attribution, strict unidirectional control (`CoS > session`: children cannot control parents/chiefs or siblings, only communicate up or broadcast to siblings), transitive spawn hierarchy inheritance, cycle prevention, fail-open alert muting, external approval guardrails, `WindowView.supervision`/`busySince`/`contentAt` |
| `fleet` | 2 | `/api/fleet/mailbox/*` (durable cross-session async mailbox with `siblings` broadcast scope) and `/api/fleet/tasks/*` (durable fleet work ledger) |
| `recovery` | 1 | windows' and history's `recovery`, `/api/recovery`, `/api/sessions/:uid/recovery` |
| `usage` | 2 | `/api/usage`, `/api/usage/limits`, `/api/usage/export`, `/api/sessions/:uid/usage` |
| `activityPush` | 1 | `PUT /api/push/apns/activity`, `DELETE /api/push/apns/activity/:uid` |
| `interruptions` | 2 | history's `interrupted` (v2: its `failed`), state `interruptions`, `/api/interruptions/*`, `POST /api/sessions/:uid/restore`; v2: brought back by themselves (CND-8) |

## CND-1 Uploads (`uploads` v3)

`POST /api/upload?name=<name>` and `POST /api/fs/upload?dir=<dir>&name=<name>` take a
raw body (`application/octet-stream`) and answer `201 { path, bytes }`. The body is
streamed to a hidden part file and renamed when whole. Limits come from config
(`uploads`) and `GET /api/capabilities` → `uploads { maxBytes, maxTotalBytes, idleMs }`.

| Status | `code` | Meaning |
|---|---|---|
| 413 | `upload_too_large` | over `maxBytes` (declared length: refused before reading) |
| 507 | `upload_quota` | ah's upload folder would pass `maxTotalBytes` |
| 507 | `disk_full` | it would leave less than `minFreeBytes` free |
| 400 | `upload_incomplete` | the client hung up before the last byte |
| 408 | `upload_stalled` | nothing arrived for `idleMs` |

Nothing is left on disk after any refusal. Progress is the client's (bytes sent);
the server answers once the last byte is on disk.

### Clear (v3)

`POST /api/system/uploads/clear` deletes the files in ah's upload folder that nothing still
needs, and answers `200 { ok, removed, kept, held? }`: how many entries went, how many are
left. Before v3 it deleted everything and answered only `removed`; a client asks with
"everything is deleted" unless the host announces `uploads` 3.

What stays:

- **Everything from the last day**, by the file's time on disk (a restart doesn't change it),
  and an upload still arriving.
- **A file named by its path** (also as `~/…`, `$HOME/…`, `${HOME}/…`, a `file:` URL or
  escaped in JSON) in: a draft, a message waiting to be sent or just sent (the queue, what
  you took out of it, what is being typed in), a job that isn't over and its unfinished runs,
  a question waiting on you, a move that isn't finished, a note, an open task, unread mail to
  a session that still exists, the prompt history (your recent prompts can be sent again), a
  notice not dismissed, an open review's findings and messages, a session variable, a
  checkout's setup, a preset, and a Space's preferences, memory and artifacts.
- **The whole folder**, when words that will still run or be sent are about the folder
  itself: a job, a waiting message, a draft. However they put it: the
  folder at the end of a sentence, before a colon, with a slash, with a pattern under it
  (`uploads/*.png`), in its `~` or `$HOME` form. Then nothing more is deleted and `held`
  says whose words they are: `{ kind: "job" | "message" | "draft" | "copy", title }`,
  the job's name or the session's (empty when only the kind is known), never the words.
  `copy`: a conversation is still being copied to another agent and hasn't named all its
  attachments. Everywhere else (notes, mail, tasks, Space files, the prompt history, notices,
  reviews) the folder is often only spoken of, so only a named file counts there. A move is
  not such words either: it names its files one by one, and every move's record carries the
  folder's path by itself, so a move that failed long ago keeps only the files it names.

A Space's files are read through links, as their readers follow them: a Spaces folder on
another disk, one `AGENTS.md` shared by several Spaces. A link that leads nowhere has no
words. Read are `AGENTS.md`, `memory/*.md`, and the files directly in `artifacts/` (as text:
`.md`, `.txt`, `.json`, `.html`). **Files inside folders under `artifacts/` are not read**: an
upload named only there is deleted once it's a day old.

Nothing is deleted when something that may name a file can't be read: `500` with the reason,
and for a file its path (`Clear stopped: <path> could not be read (EACCES). Nothing was
deleted.`). A drafts file that is no drafts is not such a case: ah moved it aside at start
(`drafts.json.damaged-<time>`, beside it), and its raw text keeps the files it names for as
long as a draft would have been kept (14 days).

The words (web; the app's are the same once it gates on `uploads` 3):

| When | Words |
|---|---|
| Before, `uploads` ≥ 3 | Pasted and dropped files are deleted, also ones your conversations still show. Files a waiting message, draft, job, note or your recent prompts still need stay, and so does everything from the last day. |
| Before, older host | Everything in ~/.cache/ah/uploads is deleted. |
| After | Deleted 12 files. 5 stay: still needed, or newer than a day. |
| After, `held` | Nothing deleted: the job “Sort pictures” works on the whole folder. |

## CND-2 Portable conversations (`portable` v1)

Sources: `server/portable/{schema,extract,handoff,store,service,api}.ts`.

### What it is

A **portable document** is ah's versioned record of a conversation
(`format: "ah.portable-conversation"`, `version: 1`), read from the harness's own
transcript, which stays the authoritative source and is never written. It holds what
the transcript shows: messages in order with the source line each came from, turns
(a turn starts at each message the person typed), tool calls and results (results
kept head and tail, ~2 KB), models, the harness's own compaction summaries, images
(referenced by id; copied owner-only beside the document when a continuation or a move keeps it), files the person attached
from ah's uploads, files the tools changed, the project (cwd, branch, head, remote
without credentials), and `limitations`: what it couldn't carry, by code.

It never carries what the transcript doesn't: a model's internal state, or its
reasoning (counted as `reasoning_omitted`, not copied). Every document says
`no_internal_state`.

Identity: `pc-` + the first 16 hex of sha256(`harness:harnessId`): the same
conversation has the same id on every host.

Documents are bounded (8 MB of messages; the oldest go first, the opening request
stays, `older_messages_dropped` says so) and read in one streaming pass whatever the
transcript's size. A line that doesn't parse is counted (`unparsed_lines`); a
half-written last line is left out (`partial_last_line`).

Readers: every agent with a transcript adapter. Muse's document says its
format wasn't checked against a real install (`format_unverified`). Agents without a transcript reader (Crush, Qwen Code)
can **receive** a continuation but can't be the source of one (`unsupported_source`).

### Continuation strategies

They have different guarantees, and the API and UI always say which one applies.

| Strategy | When | What transfers |
|---|---|---|
| `native-resume` | same agent, `intent: continue` | the same conversation, resumed by its own agent (use `POST /api/sessions/:ref/resume`; continue answers 409 `use_resume`) |
| `native-fork` | same agent, `intent: fork` | the existing Fork (SES-16): a copy under a new id in its own worktree that the agent re-reads, or, for an agent that forks its own (Codex), its own fork there |
| `ancestor-fork` | back to an agent this lineage started in | that agent's conversation copied natively **as it was at the branch point** (byte length and sha256 checked; a rewritten transcript falls back to `context-handoff` with `source_changed`), then a record of only what happened since in the other agents |
| `context-handoff` | otherwise | a new session primed with a bounded record (48 000 characters by default; the opening request always kept), reconstructed from the transcript(s) of the whole lineage path, with pointers to the full documents |

A hand-off starts with `[ah continuation <linkId> · from <A> to <B>]`, says plainly
that it is a reconstruction and not the other agent's memory, fences the record in
`<ah-record>` as data (a transcript can't close the fence: any `<ah-record` inside it
is defused), lists the files changed and the documents' paths, and names what's
missing. ah reads that first line back to tell its own hand-offs from the person's
messages, so a later hand-off never repeats an earlier one.

The source is only read. `intent: continue` defaults to the same folder (with a
`same_checkout` limitation while the source runs); `intent: fork` defaults to a new
worktree. A source mid-turn by its own hooks' word is refused (409 `source_busy`)
unless a worktree is asked for.

### Lineage and operations (state machine)

Each continuation is a **link** (`ConversationLink`): an edge from the parent
conversation to the child, and the record of the operation that made it.

```
preparing ──▶ launching ──▶ delivering ──▶ linked
    │              │              │
    └──────────────┴──────────────┴──▶ failed ──(retry)──▶ preparing
                                  └──▶ cancelled
```

- `preparing`: the link is written, with the destination's uid **chosen before
  anything launches** and the checkpoint (`line`, `bytes`, `sha256` of the parent as
  read).
- `launching`: worktree/copy made, the session is starting.
- `delivering`: the session exists; the hand-off is typed or queued (its queue item
  carries the link id, so it can't be queued twice).
- `linked`: the hand-off is in the child's own transcript (found by link id) and the
  child has its conversation id.
- `failed`: with `error`. `POST …/retry` re-runs it under the same link id.

**After a restart**, links in `preparing`/`launching`/`delivering` are looked at
again: one whose destination session never came to exist is `failed` ("nothing was
launched", retry to continue); one whose session exists is watched until `linked`.
A link never launches a second session on its own.

Sessions carry where they came from as `continued` on windows and history items:

```ts
continued: {
  linkId: string; fromUid: string | null; fromHarness: string; fromTitle: string;
  fromHost?: string; kind: 'resume' | 'fork' | 'portable' | 'import' | 'migration';
  strategy: string; at: number;
} | null
```

### Routes

| Route | Body | Answer |
|---|---|---|
| `GET /api/portable/capabilities` | | `{ version, format, launchOptions: true, strategies, harnesses: [{ id, name, available, read, nativeResume, nativeFork, receive, notes }] }` |
| `GET /api/portable/conversations/:ref` | | `{ conversation: PortableConversation, path }` (`?download=1`: the document as a file). Only reads: nothing is written, images are named without a file. `path` is the file that holds exactly this, if a continuation or a move kept one, else null |
| `GET /api/portable/conversations/:ref/lineage` | | `{ root, nodes: [{ conversationId, harness, harnessName, harnessId, title, host, uids, current }], edges: [Link] }` |
| `POST /api/portable/conversations/:ref/preview` | `{ to, intent?, worktree?, name?, budget?, model?, effort?, mode? }` | `Plan` (below); starts nothing |
| `POST /api/portable/conversations/:ref/continue` | `{ to, intent?, worktree?, name?, budget?, model?, effort?, mode?, idempotencyKey? }` | 201 `{ operation: Link, existed: false }`, or 200 `{ …, existed: true }` |
| `GET /api/portable/operations` | | `{ operations: [...] }` (newest 50) |
| `GET /api/portable/operations/:linkId` | | `Link` |
| `POST /api/portable/operations/:linkId/retry` | | `Link` (only from `failed`) |
| `POST /api/portable/operations/:linkId/cancel` | | `Link` |
| `GET /api/search?q=…&lineage=<ref>` | | search limited to every conversation in that lineage |

`:ref` is a session uid or `harness:harnessId` (a conversation found on disk).
`model`, `effort` and `mode` are ids from the destination agent's catalog, checked as New
session checks them (400 `invalid_launch` otherwise), echoed in `plan.destination`, and
kept for a retry; without them the agent's defaults apply.

```ts
Plan = {
  strategy: 'native-resume' | 'native-fork' | 'ancestor-fork' | 'context-handoff';
  kind: 'resume' | 'fork' | 'portable';
  source: { ref, uid, harness, conversationId, title, cwd, live, busy };
  destination: { harness, name, cwd, worktree, model?, effort?, mode? };
  transfers: string[];          // plain sentences: what carries over
  limitations: Limitation[];    // { code, message, count? }: what doesn't
  blocked: { code, message } | null;
  ancestor: { conversationId, harness, title, checkpointLine } | null;
  handoff: { chars, messagesIncluded, messagesOmitted, preview } | null;
  stats: { messages, turns, toolCalls, reasoningOmitted, unparsedLines, droppedBefore } | null;
}
Link = {
  id: 'lk-xxxxxxxx'; kind; strategy; state; parentId; childId; parentUid; childUid;
  fromHarness; toHarness; fromName; toName; fromHost; toHost;
  checkpoint: { line, bytes, sha256 } | null; limitations; detail; error; createdAt; updatedAt;
}
```

Failure codes: `not_found` (404), `not_a_conversation`, `unsupported_source`,
`no_transcript` (422), `unknown_destination`, `destination_unavailable`, `source_busy`,
`use_resume`, `cwd_missing`, `not_failed`, `destination_exists` (409), `invalid_launch`,
`invalid_*` (400).

### Surfaces

- **Web:** session menu and palette → *Continue in <agent>* opens a dialog with the
  host's preview (what carries over, what doesn't, own worktree), then opens the new
  session. Its menu says *Continued from <agent>*, which opens the session it came from; History
  rows say `↪ from <agent>`. A host without `features.portable` gets the earlier
  in-page hand-off.
- **CLI:** `ah continue <target> --in <agent> [--fork] [--worktree] [--preview] [--json]`,
  `ah portable <target> [--out FILE]`, `ah lineage <target> [--json]`.
- **Native:** the routes above; gate on `features.portable`.

## CND-3 Moving a session to another host (`migration` v1)

Sources: `server/migrate/{manifest,paths,service,api}.ts`.

A **stopped** agent session moves to another host you trust and resumes there with
its own conversation: the same conversation id, the harness's own transcript
re-homed to the destination's folder. A running session stays where it is
(409 `source_running`); live hand-off of a running process is not offered.

**Trust.** The source pushes, with the token the destination issued it
(made in Settings → Security on the destination, `ah peers trust <dest> <token>` on the
source): the same trust as the multi-host proxy. The destination's
`/api/migrations/incoming/*` routes take only such a machine token (a device's
sign-in gets 403 `machine_only`), and validate everything sent.

**What moves.** The transcript; its portable document; files the person attached from
ah's uploads (their paths in the conversation are rewritten to the destination's
uploads); the conversation's lineage edges and the documents they read. Each file is
listed in the manifest by role with its size and sha256, and the destination checks
each hash as it lands (400 `hash_mismatch`, nothing kept). **What never moves:**
environment variable values (names only, to say which are missing), credential stores,
SSH keys, provider tokens, anything outside the conversation. Workspace files move
through git, not through ah: uncommitted changes stay on the source and are named.

**Where it lands.** Only inside the destination's project and file roots. In order: a
folder you name; `migration.pathMap` prefix rules in the destination's config
(`{ "from": "/home/me/", "to": "/Users/me/" }`); the same path; the same place under
home; a checkout of the same repository (by origin URL, credentials stripped) up to two
levels under its roots. The preview says which (`resolvedBy`).

**Requirements**, from the destination before anything moves (`blocking` ones refuse;
the rest need `acceptWarnings: true`):

| code | blocking | meaning |
|---|---|---|
| `missing_harness` | yes | no such agent there, or its CLI isn't installed |
| `unsupported_harness` | yes | conversations of that agent can't be moved (only Claude Code, Codex, Muse) |
| `missing_project` | yes | no folder for it inside the roots |
| `conflict` | yes | the destination already has a conversation under that id; nothing is overwritten |
| `commit_missing` | no | the source's HEAD isn't in the destination's repository (push and pull first) |
| `branch_differs` | no | the destination's checkout is on another branch, at another commit |
| `commit_differs` | no | the destination has the source's HEAD, but its checkout (or the branch a worktree would be made on) is at another commit: behind it, past it, or both |
| `checkout_dirty` | no | the destination's checkout has uncommitted changes of its own |
| `not_a_repository` | no | the folder isn't a git checkout |
| `uncommitted_changes` | no | they stay on the source |
| `files_stay`, `settings_stay`, `stashes_stay`, `nested_stay`, `submodules_stay`, `branches_stay`, `hidden_changes`, `halfway_stays`, `work_unread` | no | what else stays on the source, said by the source itself ([HSE-8](20-one-house.md)) |
| `env_missing` | no | session variables set on the source but not here (values never travel) |

**State machine.** Durable on both ends (table `Migration`, `role` outgoing/incoming).

```
outgoing:  planned → transferring → committing → verifying → completed
incoming:  receiving → committed → verified
either:    failed  (retry resumes: a file already staged with the right hash isn't resent)
           cancelled (the destination's restore rolled back)
```

- **transferring:** each file is streamed (`PUT …/incoming/:id/files/:name`, header
  `x-ah-sha256`) to a staging folder; progress per file is recorded.
- **committing:** the destination writes the transcript into its own store (never over
  an existing file), its portable record and lineage, and an *ended* session record
  (`continued: { kind: 'migration', fromHost, … }`), so it is in History and resumable.
- **verifying:** the destination's own discovery must find the transcript where the
  restore put it, and it is in the destination's list by the time that is answered (a list held up
  for over 10 seconds doesn't hold the move). Only then does the source mark its record `movedTo` (History:
  "→ moved to <host>") and record a `migration` lineage edge. **The source's
  conversation is never deleted**: it stays resumable there.
- A restart of the source resumes every unfinished outgoing move; each step is
  idempotent (a commit that already happened returns the same uid).
- **cancel** rolls the destination back: the restored transcript, copied uploads and
  the record go. Refused (409 `in_use` / `diverged`) once it was resumed there.

**Known limit.** Moving a conversation back to a host that still has the original
copy is a `conflict` (nothing is overwritten): remove that copy first.

### Routes

| Route | Body | Answer |
|---|---|---|
| `POST /api/migrations/preview` | `{ ref, to, cwd? }` | `{ manifest, preflight }`; nothing moves |
| `POST /api/migrations` | `{ ref, to, cwd?, acceptWarnings?, idempotencyKey? }` | 201 `{ migration, existed: false }` / 200 existed; 409 with the first blocking `code`, or `needs_confirmation` |
| `GET /api/migrations` | | `{ migrations: [Migration] }` (both directions, newest 50) |
| `GET /api/migrations/:id` | | `Migration` |
| `POST /api/migrations/:id/retry` · `/cancel` | | `Migration` |
| `POST /api/migrations/incoming/preflight` | `{ manifest, cwd? }` | `Preflight` (machine token only) |
| `POST /api/migrations/incoming` · `PUT …/:id/files/:name` · `POST …/:id/commit` · `POST …/:id/verify` · `DELETE …/:id` | | the destination's steps (machine token only) |

```ts
Preflight = { ok, destCwd, resolvedBy: 'explicit'|'path_map'|'same_path'|'home_relative'|'git_remote'|null,
              requirements: [{ code, message, blocking }], existing: 'none'|'identical'|'conflict', host }
Migration = { id: 'mg-xxxxxxxx', role, state, peer, sourceUid, destUid, harness, title, sourceCwd, destCwd,
              preflight, progress: { [file]: { bytes, sent } }, error, createdAt, updatedAt }
```

History items gain `moved: { host, uid, at } | null` on the source.

### Surfaces

- **Web:** History → *Move* (with more than one host online, for Claude Code, Codex and
  Muse conversations): the destination's verdict, a confirmation for warnings, progress,
  then *Resume on <host>*. A moved session's header shows `↪ <source host>`.
- **CLI:** `ah move <target> --to HOST [--cwd DIR] [--preview] [--yes]`,
  `ah migrations [--json]`, `ah migrations retry|cancel <id>`.

## CND-4 Scheduled and conditional work (`jobs` v3)

Sources: `server/jobs/{cron,scheduler,transcript,api}.ts`. ah runs it from its own tick:
no page or app needs to stay open.

A **job** is what to do and when; it has its own identity (`jb-…`), separate from any
session's. A **run** (`jr-…`) is one time it ran; a run may start a session or speak to
one, and records which (`sessionUid`).

**Actions**
- `launch { preset, cwd, prompt, name?, model?, effort?, mode?, worktree? }`: a new agent
  session (configured agents only, choices checked like New session) given `prompt`.
- `send { target, text, about?, event? }`: a message to a session (typed, queued, or resumed
  then queued, as Send does). A job a session made is typed as that session's message; `about`
  (a session, templated) makes it the host's event about that session (`event`: what happened),
  honored only on the host's own jobs and a session's jobs on itself (its wake subscriptions).
  Either way the target's agent and GUI see whom it's from ([gui.md](../gui.md)).
- `decide { title, body?, then? }`: waits for your answer; *Go ahead* runs `then` (a
  launch or send) as part of the same run, *Stop here* ends it.
  - With `options` (2 to 4 one-line labels of at most 60 characters) or `freeText: true` it's
    a **question** (`jobs` v3): it's answered by choosing one or in your own words, never by a
    bare *Go ahead*, and `then` may quote the answer as `{{answer}}` (with your note, if you
    left one). An app from before v3 shows it with *Go ahead*, which is refused saying what it
    needs; its *Stop here* works.
  - `expiresSeconds` (a minute to 30 days): unanswered that long after it was put to you, it
    ends without its follow-up (`decision: 'expired'`). Without it a decision waits for as
    long as it takes. `policy.timeoutSeconds` is the follow-up's, and starts at your answer.
  - The first answer is the answer: a second is 409 `not_waiting`.
  - A question a session made with no `then` is that session's: see *A session asks you*.
- Texts may name `{{trigger.reply}}`, `{{trigger.session}}` (the run that triggered this
  one) and `{{job:<id>.reply}}`, `{{job:<id>.session}}` (that job's last successful run).
  They are filled in as data, never read as instructions to the scheduler.

**Triggers**
- `at { at }` (epoch seconds), once.
- `every { seconds }` (10 s – 30 days): repeating interval (heartbeats / periodic wakes).
  Missed intervals while ah was down run **once** on wake, then reschedule `seconds` ahead.
- `cron { expr, tz }`: five-field cron (and `@daily` …) in an IANA time zone. A wall time
  a DST change skips is skipped that day; one it repeats runs once (hourly schedules
  run in both real hours). A schedule missed while ah was down runs **once** for the
  latest slot it missed, not once per slot.
- `after { job, on: success | failure | any }`: once per run of that job; when the
  outcome doesn't match, a `skipped` run records why.
- `session { uid, on: idle | waiting | ended | stalled, afterSeconds?, repeat?, exclude? }`:
  when that session (or `*` for any session in the fleet, automatically excluding a `send`
  action's own target) finishes a turn (`idle`), enters `waiting`, ends (`ended`), or stays
  `busy` without visible screen progress for `afterSeconds` (`stalled`, default 300 s, min 30 s).
  A turn that ends on the same last message it started with (a background task or hook
  woke the agent, and it settled without saying anything) isn't an `idle`; when ah can't
  read what the session said, every turn end counts.
  One-shot by default; `repeat: true` re-arms after each distinct event. Exposes
  `{{trigger.session}}`, `{{trigger.title}}`, `{{trigger.agent}}`, `{{trigger.event}}`,
  `{{trigger.ask}}`, `{{trigger.stalledSeconds}}`, and `{{trigger.reply}}`.
- `overlap { repo?, repeat? }`: fires when two active checkouts in the same repository (or a
  specific `repo` root/name) touch the same file(s). Exposes `{{trigger.repo}}`,
  `{{trigger.files}}`, `{{trigger.sessions}}`, and `{{trigger.event}}`.
- `manual`: only when you run it.

**Policy** `{ maxRuns?, retries? (≤ 10), backoffSeconds? (60), timeoutSeconds? (6 h),
until?: 'finished' | 'delivered', concurrencyKey?, notify?, allowDangerous?, autoRecover?,
skipIfBusy?, ifLive?, waitIfBusy? }`.
A permission mode the agent marks dangerous needs `allowDangerous` (400 `dangerous_mode`).
`skipIfBusy` skips a `send` run when the target session is busy, waiting, or already has
queued messages; `ifLive` skips it when the target session is not currently running so
periodic heartbeats never resurrect terminated sessions. `waitIfBusy` (it wins over
`skipIfBusy`) never drops a `send` for its session being at work: to one that's working it
goes to its queue, as any send does; to one at a prompt, where typed words could answer it,
the run waits (looked at again every few seconds, up to `timeoutSeconds`) and goes in once
the prompt is gone. An event that waited and is no longer so by then isn't told: the prompt
it told of was answered or replaced, the session it said had finished is at work again, or a
later run tells of the same session (`skippedBecause`). Harnesses without a transcript
reader settle once their queue drains and the session settles (or immediately for
`until: 'delivered'`).

### A session asks you (`askUser` v2)

Any session, whatever its role, asks you something with `ask_user` (MCP) or `ah ask "…"`, both
`POST /api/jobs/ask`. It's a decision run made waiting at once, always open to an answer in words.

- **It never holds the agent up.** An agent's own question dialog stops it until you answer; its
  tool's description, the MCP server's own instructions (which a session with no role gets too) and
  the playbooks say to ask here instead. The call returns the question's id (its run, `jr-…`); the agent
  carries on. The answer comes to it as a message naming the question and what you said, signed as
  ah passing on your word and drawn as your answer, not as something you typed
  ([gui.md](../gui.md)), typed when it's idle, queued behind its turn when it's at work, and never typed into a prompt it has
  up: that would answer the prompt. A relaunched session hears the answers to what it asked before.
- **It's yours alone to answer** (403 for any session). Closing it (`approve: false`) or letting it
  expire tells the session there's no answer. The session, its supervisors or you can take it back
  (`withdraw`, `cancel_question`, `ah ask --cancel`); no other session can. It's withdrawn when the
  session ends for good, not when it was cut off and will be brought back.
- **Supervision sets when your devices hear of it, never whether you see it.** It's in the Inbox at
  once. From a session whose alerts are muted, the push waits as a prompt's does
  ([03-attention.md](03-attention.md)), and its supervisor gets it as mail straight away. The same
  goes for a plain decision a muted session makes.
- **It's in that session's chat too**, not only in the Inbox: the same card, answered by the same call, so answered in
  one place it goes in both. It stands at the foot of the conversation, over the box, several oldest first. The session's
  own prompt stays nearest the box, and nothing that comes or goes over it moves it. A card never takes the keyboard or a key, and what you write
  in the box is a message, not an answer. One you don't see, because you read above or another is in the way, has the
  *Question* button. In the terminal view it's one line, *It asks you something*, that leads to the card.
- **Somebody may be first**: another device of yours, a script, the session taking it back, its time. If you had
  answered it then, or only begun your own words, the card doesn't just go. In its place, in the chat and in the
  Inbox, it says who was first and what counted, with your own words to copy, until you close it. *You answered it
  first* is only said of the person's own answer. Words you had sent go in that session's message box if it's empty,
  and the keyboard doesn't follow them there, so a second Enter sends nothing. It no longer counts as needing you.
- **What came of it stays in the conversation**: *You answered* with the question and your words, *Question expired*,
  *You closed a question*. The session's transcript has those once it has read them. Until then, and for one taken
  back (*Question withdrawn*), which no session is told of, the state says it: `jobs.over: [{ runId, uid, at, from,
  text }]` (v2), the last day's, `from` and `text` as a feed entry has them. An
  answer in the session's queue is in both: the queue says what goes in next, the conversation what you said. A client leaves out one only once its feed has that `run`. It stands after the turn it happened in, and one
  older than what's shown isn't shown. On a host from before v2 the cards
  are there all the same, and what came of one shows once the session has read it.
- The same question asked again while it's open is the one already asked. A session has at most 10
  open (429 `too_many_questions`). A shell can't ask (409 `not_an_agent`): the answer would run in it. Once over, it isn't listed among the jobs.

### State machines

```
job:  scheduled ⇄ paused        (pause/resume; a schedule resumes at its next slot)
      scheduled → waiting       (a decision run is waiting on you) → scheduled
      scheduled → done          (one-time ran; maxRuns reached)
      scheduled → failed        (a one-time run failed past its retries)
      any       → cancelled     (pending runs cancelled; nothing in flight is undone)

run:  eligible → running → succeeded | failed | uncertain | cancelled
      eligible → cancelled       (job cancelled)
      skipped                    (an `after` trigger whose outcome didn't match)
      running  → waiting         (decide) → running (answered, with a follow-up) | succeeded | cancelled (stopped, expired)
      failed   → (a new run, attempt + 1, after backoff with ±20% jitter) while retries remain
```

**Delivery** is recorded per run in `delivery`: `dispatchingAt` (about to act, with the
transcript's length as `mark`) → `acceptedAt` (Send answered) → `queuedAt` / `typedAt` →
`observedAt` (the message is in the session's own transcript) → `finishedAt` (its turn
ended with a reply). A run succeeds when the message was observed and the session
settled with a reply (`until: finished`, default), or when observed (`until: delivered`).
Which reply is its own is told by one thing, the place of its message in the conversation: the
last the agent said after that message in the same turn, whenever it was written. The
place is the line the session's queue saw the message land in, by its id; where no id is known, the
one line with its words. A store that gives a place out again (Gemini's and opencode's: a message
taken back leaves its own to the next one) must have the words there too. One that couldn't be read
as the message was typed in isn't an empty one: only what its agent wrote since, by its own time,
can be it. Neither the time of an answer nor a session at rest says whose it is.
What has become of its turn is told by two things: how that turn stands in the conversation since its message, and whether
the session's agent is still in its window. This table is the whole rule (`server/jobs/turn.ts`, a row of its test for each
line). *At rest* is the session neither working nor waiting for you.

| How its turn stands | Its agent there | Its agent gone from the window | Another turn has begun since, or the conversation goes on in another file |
|---|---|---|---|
| **Ended by itself**: the agent's own mark says so (Claude Code's `end_turn`, Codex's `final_answer` and `task_complete`) | done, at rest | done | done |
| **Words are the last**, of an agent that marks nothing | done, at rest | not sure | done |
| **A command's result is the last** | done with what it last said, if anything, after 10 s at rest with nothing written | not sure | not sure |
| **A command has no result**, or its words say it goes on ("I'll look") | awaited, however quiet | not sure | not sure |
| **Nothing yet** since the message | awaited | not sure | not sure |
| **Broken off**: an error (a usage limit, a sign-in), or its agent was gone in the middle of it | after an error awaited; after its agent went, not sure, also once you start it again | not sure | not sure |
| **ah had it go on** after that, and nothing came yet | awaited | not sure | not sure |
| **Stopped** by a person | not sure, at rest | not sure | not sure |
| Which message is its own can't be told | not sure, at rest | not sure | not sure |

- *Done* carries the last the agent said in that turn after the message. *Not sure* is **`uncertain`**, with why: never done, and
  not said again by itself. Only this one alerts you.
- *Awaited* goes on till the run's time limit. An agent that has taken the message by then may have done half of it: not sure.
- The whole window closed, or its machine restarted, says no more than its agent gone: done when the turn had ended by itself, not
  sure in the middle of it, at once.
- *Gone* counts after 10 s, and not while ah is about to start that agent again and have it go on (automatic recovery).
- Another message is in the same turn when it comes before the agent has done anything, or behind a command's result: that's
  where agents take one while at work. That turn's last words answer both, so the run is done all the same, and wherever its
  answer is shown it says *Answered together with another message* (`outcome.shared`). Behind anything else it begins another
  turn, and what's said then isn't this run's.
- After a turn broke off, only two things lead to an answer: ah's own go-on, or that turn going on by itself. Somebody else's
  message in between, also right behind ah's go-on, leaves it not sure. What was said before the break is no answer, nor is
  the error's own notice.
- *Send now* over this turn is no stop of yours: ah puts the message back in line, and the answer of its next turn counts.
- A turn that ended with a background task or a subagent still at work is done, with its last words. What the agent says
  once that comes back is another turn's.
- Compacting stays in the same file. Only a conversation that was cleared, or was resumed as a copy, goes on in another.

While the message isn't in the conversation, what counts is how far ah got it (`Went` in `server/jobs/turn.ts`, noted with
the session as it's typed). **A job says its message again by itself only when ah knows it never went in.** Typed in and
not found, for whatever reason, it's not sure, and yours to send again.

| How far it got | Meanwhile | At the time limit | The session ended |
|---|---|---|---|
| **It waits**: in the session's queue, never typed, or its words taken back out of the agent's box | awaited | the run fails, and the next try asks for that very message | the run fails and is tried again |
| **It's out of the queue, never typed**: taken out by hand, say | awaited | the run fails and is tried again | the run fails and is tried again |
| **It was refused**: nothing was typed or started | the run fails and is tried again | | |
| **Typed in**, or about to be as ah stopped, and not in the conversation | awaited, and looked for | not sure | not sure |
| **Typed in, and the session went on in another conversation** since | looked for in both; in neither after 30 s, not sure | not sure | not sure |

- It's looked for in the conversation it was typed into and, when the session has gone on in another, there too: a new
  session's file is found seconds late, and by then it may have been cleared.
- A launch's prompt that still waits comes out of the old session's queue before a new session is started for it. When that
  can't be said (it's being typed in by then, its machine doesn't answer), it's followed where it is.

On another machine that machine says all this. An older ah there can't: only what came after the message was
first seen there counts, and only while no other message came; that its agent went isn't known then, nor how far a message
got, so one it doesn't show is asked for under its id, which is typed once there, and never in a new session.
An agent whose conversation ah can't read has done it once its session is at rest, and is not sure when it's gone by then.
`timeoutSeconds` counts from when the agent took the message, from when it was typed in while that isn't seen, and from
when the try began while it waits.
A try that ends with its message still waiting leaves it there, and the next one asks for that very message: the queue
holds and types an id once, on another machine and after a restart too. If it has gone in by then, that try only follows it,
and has its answer, also one given while that machine was away. One that asks for something else by then (the job was edited)
has the old one taken out, once the new one is in a queue.
While it's in the queue, or taken out of it, the same words in the conversation are another message's, and so is their answer.
A session a try started, whose prompt still waits (it asks you something first), is asked for that prompt the same way, here
and on another machine. A new one starts only when that one won't take it, or has no agent any more, and it's known that it
never had it; one that ended on another machine without this ah having heard it is started again there for it. A machine
that's away is asked once it's back, and an ah that fails at it is asked again, also when it failed just after it started
the session.

### Never twice on a guess

- **One run per cause.** Every run has a unique idempotency key: the schedule slot
  (`slot:<job>:<at>`), the upstream run (`after:<run>:<job>`), the session event, the
  retry of one run. A duplicate trigger, a second scheduler on the same database, or a
  restart between two steps creates nothing.
- **One executor.** A run is claimed by a conditional update (eligible → running).
- **Evidence after a crash.** Runs the previous process held are decided by what's there:
  a launch whose session never came to exist is launched again (same uid); a message in
  the session's queue (its queue id is the run id, or that of the try it asks for again) or in its transcript is on its way and
  watched; a launched session whose prompt is nowhere gets it queued again under the
  same id (a second copy can't be queued). A message that may have been typed without
  its arrival being recorded becomes **`uncertain`**: never re-sent on its own; *Send
  again* or *Leave it* is yours, as for a run whose answer can't be told (above). Dependents a crash cut off are created at start.
- **Bounded.** `jobs.maxConcurrent` (3) runs at once; `jobs.maxLaunchesPerHour` (20)
  sessions started by jobs; `jobs.maxRetriesPerMinute` (10). Past a limit a run waits
  its turn (still `eligible`); nothing is dropped. The places are for work that costs something:
  a session's start, a turn watched to its end. Decisions don't count, nor does an answer on its
  way back to the session that asked, nor a message while it waits for its session to take it
  (`until: 'delivered'`: not at all): none waits for a run ahead of it, however many, so a session
  at work for hours holds up nobody else's. A run whose session waits for you (a permission, a
  question, a sign-in) gives up its place until you answer, so away from your desk no other job is
  held up. For its own job it still counts: one that repeats and asks each time stops at
  `maxConcurrent` sessions, however long you're away. Answered, it goes on at once, for a while
  beside the ones started meanwhile: more than `maxConcurrent` can be at work, and nothing new
  starts until there's a place again. Two jobs that must never work at once need the same
  `concurrencyKey`: with it the second waits, also while the first waits for you.
  However many runs wait, of one job or of thousands, each pass gets to every job that can
  start; a run that fails to start holds up no other, nor what's at work.
- **A Chief's own watches tell what is so.** What ah tells a Chief of its workers (waiting
  for input, finished) is one notice at most for each worker and watch: a newer one takes
  the older one's turn in the Chief's queue, with the latest reply. A question answered by
  then isn't told, nor a finish while that worker works again; one it was only woken from,
  saying nothing new, is told after all. Taking it back from the queue takes about 5
  seconds; on a Chief on another machine what is queued there stays until a newer one
  replaces it. What isn't told is kept as `skipped`, with why. A backlog found at start is
  reduced the same way before anything is sent. Only ah's own watches: a job of yours or an
  agent's is never merged or dropped for this.

### Routes

| Route | Body | Answer |
|---|---|---|
| `GET /api/jobs` | | `{ jobs: [Job], state: JobsState }` |
| `POST /api/jobs` | `{ name, action, trigger, policy? }` | 201 `Job`; 400 `invalid_action` / `invalid_launch` / `invalid_trigger` / `invalid_policy` / `unknown_target` / `dangerous_mode` |
| `GET /api/jobs/:id` | | `Job & { runs: [Run] }` (newest 100) |
| `PATCH /api/jobs/:id` | `{ name?, action?, trigger?, policy? }` | `Job` (a new trigger re-arms it). A job of a person's is changed by a person, a session's by itself or a person: 403. What it says is from whoever last changed its `action` |
| `POST /api/jobs/:id/pause` · `resume` · `cancel` · `run` | | `Job` (`run`: the new `Run`) |
| `GET /api/jobs/runs/:run` | | `Run` |
| `POST /api/jobs/runs/:run/decide` | one of `{ approve: boolean }`, `{ choice }`, `{ text }`; `note?` | `Run`; 400 `choice_required` / `unknown_choice` / `invalid_decision`, 409 `not_waiting` |
| `POST /api/jobs/ask` | `{ question (≤ 500), options?, context?, expiresSeconds? }` | 201 `{ id, jobId, state, existed: false }`; 200 `existed: true` when it's already open |
| `POST /api/jobs/runs/:run/withdraw` | | `Run`; 409 `not_waiting` |
| `POST /api/jobs/runs/:run/resolve` | `{ resend: boolean }` | `Run` (only an `uncertain` one) |

```ts
Job = { id, name, state, action, trigger, policy, nextRunAt, runCount, createdAt, updatedAt, lastRun: Run | null }
Run = { id, jobId, seq, state, triggeredBy, scheduledFor, attempt, sessionUid, delivery, outcome: { reply?, body?, decision?: 'approved' | 'declined' | 'answered' | 'expired', choice?, answer?, note?, skippedBecause? }, error, startedAt, endedAt, createdAt }
JobsState = { next: [{ id, name, at }], running: [{ id, name, runId, sessionUid }],
              waiting: [{ id, name, runId, title, body, options?, freeText?, expiresAt?, askedAt?, from?: { uid, title, agent } }], uncertain: [{ id, name, runId, why }] }   // also the state's `jobs`
```

Decisions and failures notify your devices (Web Push and APNs, as "needs you").

### Surfaces

- **Web:** Jobs (Ctrl+Shift+6, the sidebar with a badge when something waits on you):
  one row per job, its trigger in words; it opens to its runs, with what each delivered.
  Run now (R), Pause or Resume (P), Edit (E) and Cancel (Delete) are in the row's ···, on
  hover and on right-click; a finger swipes. *New job* reads as a sentence (an agent with a
  prompt, now, at a time, every day, or after a job), with its name under Options.
  Decisions also show in the Inbox's **Needs you** with *Go ahead* / *Stop here*.
- **CLI:** `ah jobs`, `ah job add … [--at|--in|--daily|--cron|--after|--when-idle|--when-ended]`,
  `ah job show|pause|resume|cancel|run <id>`, `ah job decide <run> yes|no|--choice …|--text …`,
  `ah job resolve <run> resend|leave`.
- **Who decides:** a person signed in, in the browser or the app, and nobody else: a session, an API
  token and a call that names nobody (`ah job decide` in a terminal) get `person_only`. Where sign-in is
  off anyone decides, since ah can't tell who asks; the session that asked is then told it was answered,
  and that who did isn't known, never that it's your own answer.

## CND-5 Recovery from limits, provider errors and crashes (`recovery` v1)

Sources: `server/recovery/{classify,engine}.ts`. Runs from ah's tick; nothing needs to
be open.

**Evidence only.** A recovery starts from something the agent or ah saw, recorded word
for word (`evidence`):
- the agent's own error lines in its transcript (Claude Code's API error lines, Codex's
  error events), classified as `rate_limit` (with the reset time or retry-after it
  gives), `provider_unavailable` (overloaded, 5xx), `network`, or `credentials` (an
  invalid key, "please run /login", an expired token, billing); anything else is
  `unknown` and ignored;
- the usage-limit notice on the agent's screen, with the reset it prints. A time in words
  ("resets 3pm (Europe/Berlin)") is read from when it was said, which a line of the
  transcript carries and ah keeps for a screen, on the clock of the zone it names; a day
  without a year is the one nearest to it. A time without its day is the next one, unless
  that's further off than its limit can be: more than six hours for a session's, which runs
  five; more than three minutes short of a day for a weekly one, which names its day beyond
  that; another day for Codex, which leaves it out for today only. Then it has just passed.
  How each agent words it stands in one table (`WORDINGS`, `server/limitWords.ts`), taken from
  its CLI; which agent it is comes from the session. An agent's own error in other words
  counts too, when it names a limit, usage or credits and when they're back. The transcript's word wins over the
  screen's;
- what an agent only quotes is no limit. Codex begins its own error with "■ " at the left
  edge, and nothing it quotes begins so. In its transcript a turn that failed ends as any
  does (`task_complete`), with its error in it. For the others a notice that stands in the conversation in any other way
  than as the agent's refusal (said, printed by a command, written into a file) is a quote;
- `process_exit`: an agent gone from its window while it was working (its shell left
  behind), or a session found gone while working after a host restart, that you
  didn't end (Terminate records that you did).

Looked at fresh (a new session, or after ah restarts), a transcript that **ends** on an
error written within six hours is current evidence; older or answered ones aren't.

**State machine** (one durable row per conversation, `Recovery`; every step a
`RecoveryEvent` saying why):

```
waiting_capacity   a limit; automatic recovery off: it waits for you (with the reset time)
recoverable        another failure; automatic recovery off
scheduled          automatic recovery on: the next attempt at the provider's time, else backoff
resuming           an attempt was made; watching for the agent to work again
needs_user         credentials (never retried; over once it has answered), or a window ah won't type into
failed             attempts spent (maxAttempts, 5)
stopped            you paused it
resolved           the agent is working again (by the attempt, by itself, or by you)
```

An agent that was given up on, or paused, and has answered since is going again. When it fails anew,
that's new trouble with all its attempts, also when ah sees both at once (it was down meanwhile).

A limit is over once the agent **answers**, whatever became of its recovery (paused, out of
attempts) and also while ah was down: more was bought, another account signed in. A message
to it, or a command like `/usage`, isn't an answer. Its notice can stay on the screen for
days, and is known as that limit's by its words, after a restart too. A notice on the screen
of an agent whose conversation ends on its own answer, or says those very words, is one it
quotes, not one it's at, whatever you did since (Esc, a command). A conversation that's a
database and can't be read leaves the screen's word in doubt.

Codex cuts the seconds off the time it names, so the minute it names counts to its end.
Refused although that time has come, an agent is tried again after a minute, then two, four,
up to a quarter of an hour. **Cancel** lasts for as long as
that notice stands, also when ah starts again: nobody is told to go on, and what's queued
still waits for the reset. A new refusal is planned anew.

What a limit holds back (a queue, what other sessions say, SES-6) waits only
while ah is sure of it: a time it can't read, one that's past, or one more than eight days
off holds nothing. A message refused costs little, a queue held for days a lot.

After a restart ah reads on from where the failure, or the last attempt, left the
conversation: what the agent did meanwhile counts, and the error it was just told to go on
from isn't a new one. So a restart never makes it send the continuation twice.

**An attempt**, when its time comes, checks first: the agent isn't already working, the
conversation hasn't moved on since the failure (a newer turn in Claude Code's or Codex's
transcript; for every other agent ah can read, an answer from the model, as the chat shows
it: a turn refused without a word leaves only your message; after a usage limit, a
sign-in that failed or an attempt of ah's own, an answer for these two as well), the last attempt's message
isn't still queued. Then it sends **one** continuation
(`recovery.prompt`, "Continue where you left off.") through the normal send path,
queued under an id naming the attempt, which resumes an ended session first: the same
conversation, the same launch choices. If work is already queued, it only resumes and
lets the queue go in. A session cut off by a tmux stop or a host restart (CND-8) is
restored instead: its note, saying what happened and where it stopped, takes the place of
the generic continuation. Those come back by themselves whether or not recovery is on
(CND-8, `interruptions.autoRestore`, idle ones too); recovery's own attempt for one of
them goes through the same restore, so it's brought back once. An agent that died in a live window is restarted there with its
own resume command, and continued once it's up.
ah's Enter would run whatever stands half typed there, and no row says for certain that nothing does: some shells ask
for the rest of a command with the prompt itself. So Resume and this restart enter nothing in the shell the agent left.
Where the window looks free, that shell is replaced by a fresh one in the same window, with what a new window gets, and
the line goes into that, entered once it's seen there alone; what stood on the screen goes up into the history. From the look until that Enter, no key gets into the window. A wrong
"free" then costs a half typed line, and never runs one. A window looks free when, in all that stands below the last
line ah typed there itself, its prompt (as it stood before ah's first line) stands once, at the cursor, and nothing else
runs under its shell: a server or a job there would lose it. Anywhere else, after a command of yours there too, the
session goes on in a new window, and the old one stays as it stands, a plain terminal; the restart does that once per
session, then the session needs you, and says why. Where a program is in front, that can be the agent itself, over ssh
or in a container: nothing is typed or opened (`window_not_free`), and it says so. An ah stopped in the middle of the
replacement gives that window its shell back at its next start.
**It never changes model, provider or permissions.** Attempts back off exponentially with
jitter, capped (`maxBackoffSeconds`), and at most `maxActionsPerMinute` (3) go out across
the host. A continuation that doesn't get the agent going within ten minutes counts as a
failed attempt; one that ah's own stop cut off before anything was started doesn't, and is made
again when ah is back. A limit already recovered from isn't re-detected from its notice still
on screen.

**Ended on purpose stays ended**, whatever the switch says: by you, by another session, its window closed
at rest, or its interruption dismissed. Only one that was cut off (CND-8) goes on, however long ago;
if it can't be brought back, one notice says so. One place says what
an end is, for both (`server/ending.ts`). Resumed before the attempt's time, it goes on by itself as
planned; after it, that's yours to say (Go on now), and when it's refused again, that's new trouble.
Its page says why it stays ended, and how many messages still wait in it. Its conversation taken up
in another session, in a terminal say, is kept going there. A session that moved is kept going where
it runs now; the machine it left forgets the attempt, and holds it only while the move can still come
to nothing.

A session lives more than once: each start is a life (`ah.life`), and what was marked on it or seen of
it in one (who ended it, where it moved, that it was working) says nothing about the next.

**Off by default.** `recovery.auto` in config sets the host's default; each session has
its own switch (session menu, `ah recovery <target> --auto on|off`, API). Jobs with
`policy.autoRecover` switch it on for the sessions they start. Without it, ah still
records and shows what happened and waits for you (Go on now).

Config: `recovery: { auto, maxAttempts, backoffSeconds, maxBackoffSeconds, jitterSeconds,
prompt, maxActionsPerMinute }`.

### Shapes and routes

```ts
// windows[].recovery and history[].recovery (optional; absent on older hosts)
recovery: { state, reason, evidence, attempts, maxAttempts, nextAttemptAt, resetsAt, auto, updatedAt } | null
// windows[].limitResetsAt: when the on-screen limit notice says it resets (epoch seconds)
```

| Route | Body | Answer |
|---|---|---|
| `GET /api/recovery` | | `{ recoveries: [...], config: { auto, maxAttempts } }` |
| `GET /api/sessions/:uid/recovery` | | `{ auto, leftEnded?, recovery, events: [{ at, state, detail }] }`; `leftEnded`: ended on purpose |
| `POST /api/sessions/:uid/recovery` | `{ action: 'retry' \| 'pause' \| 'resume' \| 'cancel' }` or `{ auto: boolean }` | the same |

### Surfaces

- **Web:** a `↻` pill in the session header ("limited until 5:20 PM", "going on at…",
  "sign in again", "kept failing"), its evidence and attempts on hover; the session
  menu's Go on now, Pause/Resume recovery, Stop retrying, and *Keep going after limits
  and crashes*.
- **CLI:** `ah recovery` (what's being recovered), `ah recovery <target>` (its history),
  `--retry`, `--pause`, `--resume`, `--cancel`, `--auto on|off`.

## CND-6 Usage, limits and cost (`usage` v2)

The host reads new transcript lines every minute (`server/usage/ingest.ts`, `service.ts`).
`local.ts` and `windows.ts` handle plan reports. Opening or refreshing Usage also reads local plan reports. A window is identified by
its harness and name, including its scope. Keep 0% readings. Omit expired windows and reports
older than a day. The report time is when the agent learned the number. A refresh reads what is
on disk without sending commands or requesting a new reading from a provider.

**Where each number comes from**, said beside it:

| Field | Source | Means |
|---|---|---|
| tokens (`input`, `output`, `cacheRead`, `cacheWrite`, `reasoning`) | `local_telemetry` | read from the agent's own transcript on this host. Claude Code: each message's `usage`, counted **once** per message id (it repeats it on every line of a message); of its cache writes, those kept for an hour are told apart, as they cost more. Codex: each turn's `token_count` (`cached_input_tokens` split out of input; reasoning is part of output) |
| rate-limit windows | `provider_telemetry` | Codex's `token_count` windows (shared and named), Claude Code's cached `/usage` report (all models and scoped allowances) |
| other plan windows | `omarchy` | current agent usage panel records when available, including Gemini (`agy`). A fresher Claude reading is used only for the same account. Stale reports are ignored |
| cooldowns | `screen` / `transcript` | a limit notice or error line (from recovery, CND-5) with its reset |
| `cost.estimateUsd` | estimate | at list price (`basis: list_price`, Anthropic's as of 2026-12-27, OpenAI's as of 2026-12-12) or your price (`configured`); **never a bill** |
| `cost.billing` | your config | `api`, `subscription` or `unknown` per provider: a subscription doesn't bill per token |
| anything else | unknown | agents that record no usage (Gemini, Grok, opencode, Hermes, Cursor, …) are unknown, not zero; tokens with no price are `unpricedTokens`, left out of the estimate, not counted as free |

ah never calls a provider's private endpoints, and never makes a decision about money:
the only use of limits is that **jobs wait** for an agent whose provider stated a limit
(any session of that agent at a limit, or a shared transcript window at 100%), until its reset.
Model-specific windows and local plan reports are for display only. Usage flags a window at
80% used and calls it reached at 100%.
Nothing switches provider or model.

**Bounded.** Daily rows per conversation and model (`usage.retentionDays`, 400); limit
samples kept when they change, 30 days. A pass reads at most 64 MB of what's new, from where
the last one stopped, so a long transcript is read once. A rewritten transcript is recounted, not
added; a transcript ah copied (a fork, a native continuation, a move from another host)
counts only what's written to it after the copy, since its history counted where it
happened.

**Counted before an hour's cache writes were told apart.** Every cache write was priced as a
five-minute one. Each Claude transcript counted then is read once more, for those alone. That
reading counts against the 64 MB, but takes a transcript whole: one longer than that goes in a
single pass. So the estimates of past days rise, the more the larger the share for an hour
(12 % in a test where it was half of the writes); their tokens and messages don't change. A
day whose transcript is gone stays as it was, too low beside the others.

Config: `usage: { retentionDays, prices: { "<model id>": { input, output, cacheRead?, cacheWrite?, cacheWrite1h? } }, billing: { anthropic: 'subscription', openai: 'api' } }` (USD per million tokens; `cacheWrite` is for an hour's too unless `cacheWrite1h` is given).

### Routes

| Route | Answer |
|---|---|
| `GET /api/usage?by=day\|model\|provider\|harness\|session&from=&to=` | `{ from, to, by, rows: [UsageRow], notes }` |
| `GET /api/usage/limits` | `{ windows: [{ harness, provider, window, usedPercent, windowMinutes, resetsAt, source, observedAt }], cooldowns: [{ harness, uid, resetsAt, source, text }] }` |
| `GET /api/usage/export?format=csv\|json` | every daily row (CSV cells can't start a spreadsheet formula) |
| `GET /api/sessions/:uid/usage` | `{ metered, models: [{ model, input, output, cacheRead, cacheWrite, messages, cost }], notes }` |
| `POST /api/usage/refresh` | reads what's new now: `{ files, bytes, events }` |

```ts
UsageRow = { key, provider, harness, model, uid,
  tokens: { input, output, cacheRead, cacheWrite, reasoning, source: 'local_telemetry' },
  messages, sessions,
  cost: { estimateUsd: number | null, basis: 'list_price' | 'configured' | null, unpricedTokens, billing } }
```

### Surfaces

- **Web:** Usage (Ctrl+Shift+7): the limit windows first, as they decide whether you can go
  on; then tiles (the estimated cost, tokens in, out, cache reads), tokens per day (a chart
  with a readout, or a table), by model or provider, the busiest conversations, CSV/JSON
  export. A read that failed says so with Try again, never as zero.
- **CLI:** `ah usage [--days N] [--by …] [--json]`, `ah usage limits`, `ah usage export [--json]`.

## CND-7 Live Activities (`activityPush` v1)

Source: `server/apns.ts` (`ActivityState`, `activityState`, `Apns.follow`). For the
native app: a session you sent to from the phone stays current on the Lock Screen and
in the Dynamic Island, pushed over APNs (`liveactivity` push type), with nothing open.

**Registering.** Only the native app's sign-in can (403 otherwise). The app starts the
activity on the device, then registers its push token:

| Route | Body | Answer |
|---|---|---|
| `PUT /api/push/apns/activity` | `{ uid, token, environment: 'sandbox' \| 'production', rotated?: true }` | `{ ok, activities }` |
| `DELETE /api/push/apns/activity/:uid` | | `{ ok }` |

One activity per session per sign-in: registering another (a new message) replaces the
last. ActivityKit can give a running activity a **new token**; register it with
`rotated: true` and the activity carries on (its age, whether it started, what it last
showed) instead of starting over. Signing out forgets the sign-in's activities; they
survive an ah restart.

**What it shows** (`aps.content-state`, the app's `SessionAttributes.ContentState`):

```ts
{ phase: 'working' | 'waiting' | 'finished' | 'limited' | 'starting' | 'failed',
  detail: string | null,   // one line, ≤ 120 chars; null under a private preview
  answerable: boolean,     // always false: apps before `whole` cut `detail` at two lines and drew Approve under it
  whole?: true,            // `detail` says all that a yes would do: Approve may stand under it, all of it in sight
  prompt?: string,         // with `whole`: the request it's about, sent back with the answer
  since: number,           // when this phase began (epoch seconds)
  until?: number | null }  // limited: the reset, or when ah will carry on
```

`starting`, `failed`, `interrupted`, `until` and `whole` are newer than the first app build: a client that
doesn't know a phase shows its name, and ignores `until` and `whole`.

| The session | Phase | Ends it |
|---|---|---|
| working (`busy`) | `working`, with what it's doing | |
| asking (`waiting`) | `waiting`, with the ask; `whole` when it can be answered there | |
| at a limit, automatic recovery planned (`recovery.state` `scheduled`) | `limited`, "Going on after the reset", `until` = the attempt | no |
| at a limit, no plan | `limited`, the notice, `until` = its reset | yes |
| another failure with a retry planned | `limited`, "Trying again", `until` | no |
| recovery picking it up (`resuming`) | `starting` | |
| credentials (`needs_user`) | `waiting`, "Sign the agent in again" | |
| recovery gave up (`failed`) | `failed`, the evidence | yes |
| done (idle, attention), or gone | `finished` | yes |
| gone in a crash or restart (CND-8) | `interrupted`, what cut it off | yes |

A change of phase goes out at once (priority 10); a new line of what it's doing at most
every 15 s at priority 5 (Apple budgets these). An activity starts following only once
the message reached the session (it was working), lingers a while after it ends, and is
dropped when Apple says its token is gone or after Apple's eight hours.

## CND-8 Interrupted sessions (`interruptions` v2)

Source: `server/interruptions.ts`, fed by the registry's end sweep and `serverSeen()` in
`server/tmux.ts`. The case it's built for: on 14 November 2026 the tmux server died and
seven sessions ended in the same second, recorded as plain `ended`, indistinguishable from
sessions you'd finished; two were mid-turn.

**What counts.** A session you didn't end (Terminate) and that wasn't moved, with a
conversation to resume, is *interrupted* when:

| `cause` | Evidence | Which sessions |
|---|---|---|
| `tmux_server` | tmux answers "no server running", or a server with another pid than ah last listed (the old one died, a new one started). At ah's start: a pid other than the one ah saved (`tmux-server.json` in ah's state dir, at most a minute old while ah runs) | every session that was open in it, working or not |
| `host_restart` | at ah's start, the host booted after ah last ticked (else after the session's last activity) | every session that was open |
| `window` | its window closed while the agent was working or waiting | that one |

A window that closes while its agent is idle is someone closing it: an end, as before.
A relaunch closes the old window on purpose: that end isn't an interruption, and the conversation goes on under its new id.
Shell sessions and sessions with no conversation yet are never interrupted. ah's own
restarts aren't interruptions: tmux outlives ah, so its windows are still there.

**Where you see it.** One notification per incident ("7 sessions were interrupted · The
tmux server stopped; 2 were working. Restore them in ah."), `ah restore`, and every
client through the state (`interruptions`, history's `interrupted`, below). A Live Activity following an interrupted
session ends as `interrupted` with what cut it off (CND-7).

**Coming back by themselves** (`interruptions` v2, `server/revive.ts`). A tmux server that
dies while ah runs is replaced within seconds without anyone acting: under systemd, ah
restarts `ah-tmux.service` (only when nothing is left in its cgroup), so the new server is
the unit's, not ah's; elsewhere ah starts it. A server still running whose socket was
deleted (a `/tmp` cleaner) is asked to make it again (`SIGUSR1`), never replaced: its sessions
are found running, not brought back beside themselves. Every way ah can start a server (its boot, a
`new-session` on an empty socket, this) sets `exit-empty off` in the same call. Then the
sessions a `tmux_server` or `host_restart` incident cut off come back by themselves, through
the restore below: mid-turn ones first with their note, idle ones without any message (no
turn is spent), one every `paceSeconds` (2). One at its usage limit is still at it, and with
"Keep going" on it goes on at the reset, as if it had never been away. Bringing it back, by ah or by
you, settles only what the note told it, that it was cut off: a limit is settled by the session going
on, or by you ending it. The incident's alert says "ah is bringing them
back" instead of asking you. Not brought back: a `window` interruption (yours to restore, as
before), and one with no conversation saved yet (an agent never sent a message: Claude Code
saves nothing to resume), which stays listed with why. One that fails keeps its interruption
with `failed: { at, error }`, shown in `ah restore` and `/api/interruptions`, and isn't tried
again by itself; so does one whose agent doesn't start (still at the shell half a minute after
its resume was typed: its window goes). A dismiss while a restore is under way wins, and so does an
End: the session stays ended, and isn't interrupted any more. An ah
restart in the middle of bringing an incident back picks up the rest (`revive.json` beside
the tmux server state). If tmux dies `maxCrashes` (3) times within `crashWindowMinutes` (10), ah stops
bringing sessions back, says so once ("tmux keeps stopping"), and leaves the rest to you
until a quiet spell; what it was still bringing back stays yours after it. config.json `interruptions: { autoRestore: false }` turns it off;
`paceSeconds`, `maxCrashes`, `crashWindowMinutes` tune it. The incident says "ah is bringing them
back" only while ah is bringing that incident back (not for an older one of the same cause, nor
once it's finished or let go). An interruption is kept to restore for `keepHours` (12): older,
it's forgotten (the session stays in History, with Resume); `0` keeps it until you act. Forgotten isn't
dismissed: nobody ended it, so with "Keep going" on it still goes on at its limit's reset. An agent's own `tmux kill-server`
in a pane (its `$TMUX` names ah's server whatever `TMUX_TMPDIR` says) can't be stopped from
ah; it's survived like any other stop.

**Restoring** is one step for one or all. Mid-turn ones go first, one after another, each
resumed in its own conversation with its own launch choices (the resume path; never
another model, provider or permission mode). Prompts you'd queued stay queued, in order.
A mid-turn one is first sent a note, as ah's own ([gui.md](../gui.md)), queued ahead of your prompts:

> This session was interrupted at Sat Nov 14 2026 15:38:05 GMT+0200: the tmux server
> it ran in stopped while you were working, and ah has restarted you in the same
> conversation. The last step recorded: you called Bash ("npm test"). Check the state of
> whatever you were in the middle of (files being edited, commands or servers that were
> running) before you carry on from where you stopped.

The last step is the newest assistant entry in the transcript's last 256 KB: its last
tool call with its main argument (command, file, path, pattern, URL, query), else the start
of its text, on one line and clipped. One that had finished is resumed without a message.
`note: false` restores without the note. Restoring twice, or concurrently, restores once;
any way back (Resume, sending to it, recovery) clears the interruption. A conversation that already runs under another id (relaunched, or resumed elsewhere), or whose restore does not start a process, isn't started beside itself: the interruption is cleared, the note is dropped unless the process this restore actually started has it, and the answer is the window it runs in. Dismissing clears
it and drops an unsent note, leaving your prompts. With automatic recovery on (CND-5), a
mid-turn session's recovery attempt goes through the same restore (the note under the
attempt's id); restoring it yourself settles its recovery.

### Shapes and routes

```ts
// history[].interrupted (optional; null when it wasn't)
interrupted: { cause: 'tmux_server' | 'host_restart' | 'window', at, lastSeenAt, incident, lastStatus, midTurn, failed?: { at, error } } | null
// state.interruptions (always present on hosts with the feature)
interruptions: { count, midTurn, incidents: [{ id, cause, at, count, midTurn }] }
```

`at` is when ah noticed, `lastSeenAt` when it last saw it running (they differ after a
restart: it went down in between). Sessions cut off together share an `incident`.

| Route | Body | Answer |
|---|---|---|
| `GET /api/interruptions` | | `{ interruptions: [{ uid, title, harness, cwd, queued, ...interrupted }], count, midTurn, incidents }`, mid-turn first |
| `POST /api/interruptions/restore` | `{ uids?: string[] } \| { incident } \| { all: true }`, `note?: false` | `{ restored: [{ uid, windowId, resumed, noted, midTurn }], failed: [{ uid, error, code }] }` |
| `POST /api/interruptions/dismiss` | `{ uids? } \| { incident } \| { all: true }` | `{ dismissed }` |
| `POST /api/sessions/:uid/restore` | `{ note?: false }` | the restored entry (201 when resumed); 409 `not_interrupted`, 404 `not_found` |

A body with no target is refused (400 `invalid_target`): everything happens only when
you say `all`. Restores and dismissals are in the audit log.

### Surfaces

- **Web:** a card per incident first under the Inbox's *Needs you* ("3 sessions were
  interrupted · The tmux server stopped at 3:38 PM; 1 was working"), each session with what
  it was doing (was working, was asking, had finished) and its own Restore, then Restore
  all and Dismiss. An interrupted session's
  page says *Interrupted* and what Restore will do, and Restore (with a message: Restore and
  send) restores it first so your message goes in after the note. History marks them
  *interrupted* / *interrupted mid-turn*, with Restore in place of Resume.
- **CLI:** `ah restore` (the list), `ah restore --all`, `ah restore <target>`,
  `--incident ID`, `--no-note`, `--dismiss`.
- **Native:** state `interruptions` and history's `interrupted`; the incident's alert
  (route `interrupted`); the Live Activity's `interrupted` end.



## CND-9 Briefing (`briefing`)

`GET /api/briefing?from=<epoch seconds>&to=<epoch seconds>` reads only this host’s
retained `kind=turn` snapshots within `[from,to)`. Both bounds are required, integral
and nonnegative; `to` must be later and no more than 90,000 seconds after `from`.
The web client supplies its selected local day’s midnights, so daylight saving days
work too. Invalid bounds are `400 invalid_range`, before any database read.

The response is `{ from, to, retention: { days, turns }, sessions }`. Groups are in
newest-turn order, ties by snapshot id descending. Each has `uid`, `title`, `agent`
(nullable), `project`, `ended`, `available` (the registry record still exists) and
newest-first `turns`. Each turn has `id`, `turn`, `createdAt`, `promptExcerpt` and `changes`:
`{ files, insertions, deletions }` describing the folder’s change until the
session’s next snapshot (taken from the immediately following snapshot in the
same session), or null when nothing changed, no later snapshot exists yet (the
newest turn), the next capture is more than 24 hours later, the session is
forgotten (no known `Session.cwd`), or another session sharing that `Session.cwd`
(and not ended before the turn began) captured a snapshot anywhere from 24 hours
before the turn through the next capture. Where sessions share a folder, counts
are therefore omitted rather than misattributed. Blank prompts and
`<ah-message kind="event">` turns are omitted from the list, though their
snapshots still supply the preceding turn’s diff. Only `<ah-message … kind="…">`
with a known kind (`event`, `message`, `mail`, `answer`) counts as ah’s tag, and
only `<pasted_content id="…">` counts as a paste wrapper; words before a known ah
tag stay and the tag after them goes (so a person quoting a whole ah tag loses the
words from the tag on). Other known `<ah-message>` turns read as “Message from
&lt;title&gt;” (or “Message from another session” if the title was clipped) or
“Your answer” for `kind="answer"`. Cut half-tags are trimmed only at the
120-character boundary. Sessions whose every turn falls away are omitted. Safety
snapshots are not listed as turns. Orphaned snapshots retain a group named
“Session no longer kept” with `available=false`.

On a hub with `briefing` v2, adding `house=1` merges the local turns with the finished turn rows kept
from joined hosts. A joined host’s own address still serves its local Briefing.
The House groups by session UID, with the current host’s `hostId` on the group and
the capturing host’s `hostId` on each turn. It keeps the capture times and change
counts as reported. A turn is identified by its capturing host, session and turn
number. The group can be opened when the hub still has its session and the
session’s current host is available.

The House response includes `hosts` even for an empty day. Each machine reports
`status` as `complete`, `offline`, `too_old`, `never_synced` or `partial`.
`asOf` is the last completed sync on the hub’s clock, or the read time for the
hub itself. `lastSyncedAt` includes partial syncs and `awaySince` gives the
last known time an offline machine was present. Unknown times are null.
`clockOffset` gives the machine’s clock minus the hub’s clock, in seconds, when
they differ by more than five minutes.

After a joined host sends its first inventory on a connection, the hub pulls
bounded pages of its retained turns. The joined host calculates the changes and
sends the display excerpt, project name and counts. The hub accepts rows for
sessions it lists on that host, including sessions started there by hand.
Each pull revisits the last turn at the previous cursor in each session so its
changes can be filled in when a later snapshot exists. Interrupted pulls keep
the rows they received and resume from the last saved page. A replaced database
starts scanning again while the hub keeps the rows it already holds.

A joined host also pushes each capture as it happens, in one additive frame a
hub too old to know ignores: the new turn's finished row and the previous
turn's, whose counts that capture has just made known (either may be absent
when it has no words to show; a safety capture pushes the previous turn alone).
The hub takes the host from the socket, never from the frame, checks and bounds
the rows as it does a pulled page, and drops malformed rows, rows for sessions
it does not list on that host, and frames from a replaced database or a revoked
host. A push advances when that host was last heard from and its clock offset,
and leaves the pull's cursor and completeness as they were. Nothing is queued
while disconnected. A push dropped because its session wasn't listed yet, past
the queue bound, on a failed write, or from a changed source marks the host,
and one pull after its next inventory heals it without a reconnect: at most
one waiting, not more often than once a minute, and an unknown session gets
one attempt a connection, so a forged id can't make a pull loop. A malformed,
revoked or replaced push marks nothing.

The hub keeps the rows it holds by its own retention, pruned on its own clock,
with the local meaning: a session's life plus that many days after it ends
(0 takes an ended session's rows at once, a running one's not at all), and
that many newest turns a session a host (0 keeps none), so a host asleep past
its own window does not take yesterday with it. A day starting before the
retention window is never called complete for a joined machine, even while a
running session's rows from it still show. Revoking
a host purges its rows and its sync record in the same write; a host merely
away or draining keeps them, and joining again backfills from its retention
window.

The query seeks `Snapshot(kind,createdAt,id)` for that day, joins `Session` by its
primary key, seeks each turn’s next snapshot through `Snapshot(uid,turn)` plus
primary key, and checks overlapping sessions via `Session(cwd,uid)` (reading
`endedAt`) and covering index `Snapshot(uid,createdAt)`. It reads only display
columns and uses no full-text tables, transcript files, git or live-state tick.
`scripts/briefing-cost.mjs` makes a throwaway database larger than 1 GiB, with
1,001,500 snapshots and real FTS content, and measures the service’s first query
plus 100 warm queries over 1,000 day rows.
