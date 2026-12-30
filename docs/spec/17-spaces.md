# 17 · Spaces (`SPC`)

A Space is a place sessions belong to: a collection of conversations, from any number of
projects, sharing preferences, a memory, artifacts, a history and (optionally) a Chief of
Staff. Asked for by the owner on 21 November 2026 ("an option to delete old spaces from there,
and also create projects that are not repo based, basically a collection of sessions
with shared memory, preferences and history"), after the Inbox's menu filled with probe
folders and worktrees that no longer existed.

Revised on 24 November 2026 (`spaces` 3), asked for by the owner: "Spaces are like their own
place, like a virtual folder or virtual space. They should not be tied to a given work tree,
and they can combine multiple sessions from multiple projects. They should not be bound to a
given GitHub repository or to a given folder." So:

- **A Space is one you made** (New Space…): a folder in the Spaces folder (`~/spaces/<name>`
  unless `spaces.root` says otherwise) holding its preferences (`AGENTS.md`), its memory
  (`memory/`) and its deliverables (`artifacts/`). A repository or a folder is a **project**,
  never a Space; a worktree is its repository's project (`.worktrees/<repo>/<slug>` reads as
  `<repo>`), and so is a worktree that's gone.
- **Projects attach to a Space** (SPC-8): a session started in an attached project is in that
  Space. A project is attached to one Space at most.
- **A session can be put in any Space by hand** (New session's Space, Move to Space…), which
  wins over its project's; or taken out of every Space. A session in no Space is listed under
  *Not in a Space*.
- Within one host, the name is the Space's identity; another host's Space of the same name is
  another Space (the Inbox shows the host beside it). Each Space also has a stable `id`
  (`sp-xxxxxxxx`).

The state's `space` on a session (and on a History entry) is the Space it is in, worked out by
the host: the one it was put in, else its project's, else absent. A client never falls back
to the session's `project` for this on a `spaces` 3 host (an older host sends `space` only for
a session put in one, and its clients grouped the rest by `project`).

The routes follow the conductor's contract rules ([13](13-conductor.md#contract-rules-all-of-cnd)):
`api` stays 28, the capability is `spaces` in `features`, errors are `{ error, code? }`,
every route is behind sign-in. A host without `spaces` still has projects in the Inbox's
menu, made from its sessions and History; a client offers none of the below.

| Feature | Version | Routes |
|---|---|---|
| `spaces` | 1 | `GET`/`POST /api/spaces`, `POST /api/spaces/remove`, `POST /api/spaces/restore`, `GET`/`PUT /api/spaces/:name/preferences`, `GET /api/spaces/:name/memory`, `PUT`/`DELETE /api/spaces/:name/memory/:file` |
| `spaces` | 2 | Adds `PUT /api/sessions/:uid/space`, `POST /api/spaces/:name/knowledge/promote`, `GET /api/spaces/:name/brief`, `GET /api/spaces/:name/context`, Space-owned `contextPath`, stable `id` & `roots`, optimistic concurrency (`expectedUpdatedAt` → `409 space_conflict`), and automatic harness Space context & artifacts injection |
| `spaces` | 3 | Only made Spaces are listed (a repository or folder is a project); `PUT /api/spaces/:name/projects` and `POST /api/spaces` `projects`; `space` on sessions and History is the Space each is in; `PUT /api/sessions/:uid/space` `''` takes a session out of every Space |
| `spaces` | 4 | `projects` (and, asked by a session, `you`) in the list; `PUT /api/spaces/:name/name` (SPC-9); names in any script |

## SPC-1 The list

`GET /api/spaces` answers `{ root, spaces, projects, removed, you? }`:

- `root`: the Spaces folder, as a short path (`~/spaces`).
- `spaces`: every Space made in the Spaces folder (a folder there that is a git repository is a
  project, not a Space), empty or not, sorted by name. Each is `{ id, name, kind: "space",
  path, contextPath, projects, roots, exists, live, conversations, lastActivityAt }`: `path`
  its folder (short), `projects` the projects attached to it (SPC-8), `roots` the folders its
  sessions work in besides its own, `live` the sessions in it, `conversations` the History in
  it, `lastActivityAt` seconds (0 for an empty Space).
- `projects` (4): the folders sessions run or ran in that are no Space, most used first, each
  `{ name, path, live, conversations, space }`: `space` the one it's attached to, or null. It's
  what a client groups its sessions by when they're in no Space, so the list is never empty
  beside a screen that isn't.
- `you` (4): for a call made by a session (`X-AH-Session`), where it is: `{ uid, title, space,
  project, projectPath }`, `space` null in none.
- `removed`: the Spaces taken off the list (SPC-5), newest first, each
  `{ name, kind, path, removedAt, conversations, archived }`.

## SPC-2 A new Space

`POST /api/spaces` `{ name, preferences?, projects? }` makes `<root>/<name>` (and attaches
`projects`, SPC-8) and answers **201**
`{ space }`. A name is 1–64 characters of letters and digits (of any script), spaces, `.`, `_` and `-`, not
starting with `.` or a space and not ending with a space (`invalid_space_name`, 400). A name
that is already a Space on this host (whatever its case), a removed Space's (restore it
instead), or a folder already in the Spaces folder is **409 `space_exists`**.

The folder gets four files, so every agent reads the same preferences and keeps the same
memory without ah in the middle:

- `AGENTS.md`: the Space's preferences (SPC-3): `preferences` if given, else a starting
  text that says what the Space is for and how its memory works.
- `CLAUDE.md` and `GEMINI.md`: `@AGENTS.md`, so Claude Code and Gemini (agy) read it too.
- `memory/MEMORY.md`: the memory's index (SPC-4).

It's a plain folder: New session offers it like any project (the Spaces folder is one of
the project roots), and its sessions are the Space's history.

## SPC-3 Preferences

`GET /api/spaces/:name/preferences` answers `{ text, file: "AGENTS.md", updatedAt }`;
`PUT` `{ text, expectedUpdatedAt? }` writes the whole file (at most 65 536 characters, else
**413 `preferences_too_long`**; stale `expectedUpdatedAt` returns **409 `space_conflict`**)
and answers the same. A session already running reads it again when its agent does (most
read instructions when a conversation starts or compacts). Every session in the Space reads them as
yours, so they're written by you, signed in, or by that Space's own Chief: **403 `person_only`** to a
call that names no session, **403 `not_managed_by_caller`** to any other session.

A Space keeps them in `<space>/AGENTS.md`; a project's own files are never touched. A name
that is no Space: **404 `space_not_found`**.

## SPC-4 Memory

The memory is Markdown files in `memory/`, written by the agents (the starting
`AGENTS.md` tells them to read `memory/MEMORY.md` first and keep durable facts there, one
topic a file, never a secret) and by the person.

- `GET /api/spaces/:name/memory` answers `{ files }`: each `.md` file in `memory/` as
  `{ name, text, bytes, updatedAt }`, `MEMORY.md` first then by name, at most 200 files;
  a file over 262 144 bytes comes back cut to that, with `truncated: true`.
- `PUT /api/spaces/:name/memory/:file` `{ text, expectedUpdatedAt? }` writes one (at most
  262 144 characters, **413 `memory_too_long`**; stale `expectedUpdatedAt` returns **409
  `space_conflict`**); `DELETE` removes one (`MEMORY.md` can't be removed: **409
  `memory_index`**). A file name is 1–80 letters, digits, `.`, `_`, `-`, ending in `.md`
  (`invalid_memory_file`, 400); one that isn't there to remove is **404 `memory_not_found`**.
- Written through ah by a session, a file's last line says so (`<!-- Last written by session "Docs" (ab12cd34) -->`),
  replaced each time and gone when you write it. A call that names no session writes none (**403 `person_only`**).
  The files are in a folder: an agent that edits one there leaves no name.

A session in the Space reads them wherever it works: its harness gets `--add-dir` to the
Space's folder and the Space's pointer (SPC-7), so nothing is written into a project.
Grok works only in its own folder: it gets the pointer alone, which says where the Space's folder is.
Claude Code asks about that folder as a session starts, unless it was trusted there before: "Adding
a new directory", with *No, start without it* and *Yes, add it*. The request says which folder.

**A Space's folder is trusted once.** Claude Code's yes holds for one session, so it asks at every
start. Once you've said yes to it in a Space, ah gives that yes itself in the Space's later sessions,
a worker's and a resumed one's too. It's a question of its own, not the folder-trust one (SES-2):
neither makes the other known.

- Only your yes counts, by SES-2's rule: a person signed in gives it on the request or by its row's
  number. Another session's, the CLI's, an API token's, a job's, or one typed in a terminal lets that
  session go on, and the Space asks again. A no is never remembered as a yes, nor given by ah.
- Only the Space's own folder: the path in the question, its links followed, is that folder. One that
  goes over two lines, is cut, or is any other folder is asked about, and so is a Space whose folder
  is a link or a repository.
- Only in a session ah started in that Space and gave that folder, by ah's record of both, and only
  while the whole question is on the screen in Claude Code's own words, with nothing under it.
- With "Trust the folder automatically" off, a session asks here too.
- Per machine. A rename keeps it. Forgotten when the Space is deleted, restored or not, and when
  another folder is in its place, even at the same path.

## SPC-5 Removing and restoring

`POST /api/spaces/remove` `{ name }` takes a Space off the Inbox's menu, New session's
folders and the list, and its conversations out of History. Nothing is deleted:

- Its conversations are hidden, not forgotten: a transcript stays on disk, an ended
  session's record stays in the registry. The removal keeps which conversations it hid.
- A plain Space's folder moves to `<root>/.archive/<name>` (`<name> 2`, `<name> 3`… when
  that's taken), files and memory with it.
- A repository or a folder is never touched.

A Space with a session running in its own folder is **409 `space_busy`** (end them first);
its sessions working in projects just leave it. A removed Space attaches no projects until
it's restored. The answer is
`{ removed }`, as listed in SPC-1.

`POST /api/spaces/restore` `{ name }` puts it back and answers `{ space }` (`null` when
nothing is left to list: a folder Space with no conversations): its conversations return to History,
a plain Space's folder comes back from the archive (**409 `space_exists`** if a folder of
that name was made since). Not removed: **404 `space_not_found`**.

A removed Space comes back by itself when it's used again: a session starts in its folder
(at or after the removal), or a conversation appears in it that the removal didn't hide.
Its hidden conversations come back with it. Removing hides what was there; it doesn't stop
the Space from being used.

Removals are kept in `spaces.json` beside the registry (`~/.local/state/ah`).

## SPC-6 The clients

- **One New Space**, the same form wherever it's pressed (the sidebar's +, the command, the
  Inbox's menu, a project's block, Move to Space): it makes a Space, starts no session, and
  then shows it. From a project it's named after it and has it attached, and says how many of
  its running sessions join and which Space it leaves, if any. A name that's taken is refused
  with **Open <name>**, so pressing it twice never makes two. On a host from before Spaces
  the app's New Space starts a session in a new folder, titled *New Project*.
- **The sidebar** lists **Spaces** (the empty ones too; *None yet* when there are none), then
  **Projects**: the folders that sessions in no Space run in. A project's block has **Make
  <name> a Space**, and no Space's page behind its name. A Space and a project of the same name
  are two blocks. With several hosts the blocks are the hosts, under *Sessions*.
- **The Inbox's menu** lists *All sessions*, then the Spaces (an empty one too, each with
  its projects beside it), then *Not in a Space* when a session is in none; then **New
  Space…** (a name, the projects to attach, optional preferences; then the new Space is the
  one shown) and, with a Space shown, **Space settings…**. A project, a worktree or a cache
  folder is never an entry.
- **Space settings** (web: a dialog; app: a sheet): the Space's name (**Rename**, `spaces` 4:
  its folder keeps its first name) and folder, its
  **Projects** (attach one from the projects sessions have used, or any folder; detach),
  its live sessions and conversations, Preferences (the text of `AGENTS.md`, saved on
  demand) and Memory (each file, opened, edited or deleted); **Remove Space…** with what it
  does and doesn't touch, said before it does it.
- **Space Portal** (web and native iOS/iPad/Mac): selecting a Space in the Inbox enters
  that Space's workspace portal: **Sessions** (its Chiefs of Staff over them, each in a card with its active
  Wakes pills with pause/resume, and *Start Chief of Staff*, which starts the Chief in the
  Space's own folder, with unidirectional `Chief > worker` control), **Notes** (filtered
  to this Space and its projects; *New note* files automatically under the Space, can hand
  off directly to its
  Chief of Staff, and can promote to Space Knowledge), **Files & Artifacts** (rooted at the
  Space's folder, with upload, hidden-file toggle, send-to-Chief, and quick jumps to
  `artifacts/` and `memory/`), **Tasks** (Space-scoped fleet task ledger with reassignment
  and status controls), and **Knowledge** (inline `AGENTS.md` and `memory/`), plus a
  **Context** inspector showing the live bundle injected into harnesses. One Chief of Staff
  per Space is the default, not a restriction—multiple Chiefs per Space or fleet-wide Chiefs
  work too.
  - **Start a session for a task** with `ah new --task ID` or `session_spawn` with
    `taskId`. Ah assigns the task when the session starts and advances `todo` to
    `in_progress`. It refuses a missing task, a task in another Space, a done or
    cancelled task, a task held by a live session or another launch, or a request to
    create the working folder at launch. Setting or clearing the task's assignee by
    hand releases any launch reservation.
  - **Launch in dependency order.** A task launch answers `task_waiting` (409) until each
    direct predecessor's stored status is `done`. It names unfinished and missing
    predecessors and lets you retry with the same `requestId`. To start early on purpose, use
    `ah new --task ID --start-early` or set `startEarly: true` with `taskId` in
    `session_spawn`. The caller needs permission to manage the task, and ah audits
    the early start. A task can also be assigned by hand to an existing session.
  - **A task's last check** (`lastVerify`): a session runs it (`ah verify … --task`) and tells
    ah how it went, so it's shown as *reported*, with when. A task said to be done whose last
    check failed isn't settled: its state reads *Says done, check failed*, it isn't struck out,
    it counts as open and it stands on top. Its stored status stays `done`. The host sends these
    first, before its limit on how many. A record that doesn't say it passed didn't.
  - **A Space's Chief owns its sessions** (`features.spaceChief`): every agent session in
    the Space, running or ended, that isn't a Chief and that no live session supervises is
    its Chief's worker, with nothing to adopt. The host writes it as the session's
    `supervision` on each pass (so control, wakes and a later resume follow it) and at
    launch, so one started in the Space knows its Chief from its first line. A Space with
    several Chiefs is owned by the earliest opened; a session's own live supervisor keeps
    it; one whose supervisor ended is taken over; shells, and a session that supervises the
    Chief, are never taken. The alert of what it asks waits for its Chief as any supervised
    session's does ([03-attention.md](03-attention.md)); muting the rest is asked for, per session.
    Against an older host the clients still offer *Adopt N* and adoption when starting a
    Chief.
  - **New session says whose it will be, before it starts** (web): **Supervision** names the
    Space's Chief, the one the host will give it to, however the form was opened, and follows its
    Space and folder as they change. *Independent* is offered only where it's true: in no Space, in
    one without a Chief, or on a host from before `spaceChief`. Under the choice: what the Chief may
    do, and that No Space is the way to a session without one. A shell is nobody's.
  - **A Chief's workers are counted one way** (web): all its live ones, whatever their Space and
    wherever each is listed. The line under its row in the Inbox ("6 workers · 2 working"), its card
    on the Space's page and the bar over its conversation say the same number. The line opens to all
    of them; one that's working, asks or has a queue keeps its own row above as well.
  - **A Chief stands once on its Space's page**: over the lists, in a card that is its row in the Inbox (mark, name,
    *Chief*, state, time, its last words) with everything a row does, then its message box, then the line that
    counts its workers and opens them in the same card, open or shut as you left it, here or in the Inbox. Under all,
    what wakes it and, on an older host, *Adopt N*. No Chiefs heading, and no second row in the lists. The box never
    moves for what comes or opens: that stands under it, and the row over it is always as high. Two Chiefs have a card each,
    in the lists' order. A filter leaves the card and picks from its workers; without workers there's no line.
    The app has a crown where the web says *Chief*, leaves *what wakes it* to Jobs, and shows the workers a filter
    picks in the filtered list, not on the card.
  - **Both clients** keep the Space's sessions first, right under the search: a **Sessions ·
    Notes** switch (each with its count) is all that stands between them, so a Space's notes
    are a tap away instead of after every session (the app's whole Inbox has the same switch
    when it has notes; the app puts it on the title's line, each side a glyph and its count,
    and the Inbox's summary beside the title while both fit). Everything else is the Space's own menu in the header (the app: the
    bar, beside More; the web: beside New session, an action sheet on a phone), its folder
    at its head: Files, Tasks, Knowledge and Context (each a sheet), New note (web),
    *Start Chief of Staff…* (*Another Chief of Staff…* once it has one) and *Space
    Settings…* (its projects, preferences, memory, Remove). The title's menu only switches
    Spaces (and New Space…). With no Chief there is no Chief card in the list (a Space
    needn't have one; New Session can start one too); a Chief it has shows over its sessions.
  - **The app** keeps a Chief quiet: it's one session that reaches down to others, not the
    Space's centrepiece. Its row in a list has a small crown by its name and nothing else;
    its workers' rows and headers say nothing of being managed (the Chief's own header lists
    them). Over the Space's sessions, a Chief is one line (its crown, name, workers and
    status; a tap opens it; *Adopt N* beside it only on a host whose Chief doesn't own its
    Space's sessions by itself)
    and its box: the session's own composer, lean (dictation, pasted and attached media,
    @files, # sessions and / commands), whose messages go as they would from its screen.
    Its wakes are in Jobs.
- **Session mentions & Chief sub-sessions** (web and native): typing `#` in a chat composer
  autocompletes live sessions (the most recently active first; equally recent, managed
  sub-sessions and same-Space sessions first)
  and inserts `#<uid> `; full session URLs, `#<uid>`, and bare `<uid>` render as clickable
  session-name chips and expand on send into a session reference for the agent. Chief
  sessions show their managed sub-sessions bar directly above the transcript.
- **Move to Space…** on a session: any Space, its project's (when attached), or none.
- **Settings → Spaces**: the Spaces folder and the removed Spaces, each with **Restore**.
- **New session** has a **Space** beside the folder: picking a Space proposes its first
  project (or its own folder); picking a folder proposes the Space its project is attached
  to. A Space different from the folder's is the session's own choice (`space`); "No Space"
  sends `space: ""`.

## SPC-7 Harness context & artifacts injection

Every session started, resumed, or forked in a Space (put in it, or started in a project
attached to it) automatically receives access to that Space's preferences (`AGENTS.md`),
shared memory (`memory/`), artifacts (`artifacts/`), and Space notes without modifying any
git repository:

- **Context bundle:** Before launch/resume/fork (and whenever preferences or memory change), ah
  writes `<contextDir>/.ah-space-context.md` (alongside `CLAUDE.md` and `GEMINI.md` pointing at
  `@AGENTS.md` inside `contextDir`).
- **Environment variables:** All harnesses receive `AH_PORT`, `AH_SPACE`, `AH_SPACE_DIR`,
  `AH_SPACE_MEMORY_DIR`, `AH_SPACE_ARTIFACTS_DIR`, `AH_SPACE_CONTEXT_FILE`, plus `AH_ROLE` and
  `AH_MANAGED_BY` when supervised.
- **Native CLI, MCP & hook injection:** Harnesses with verified flags receive
  `--add-dir <contextDir>` (`claude`, `gemini`/`agy`; `codex` a writable root; not `grok`, which
  starts no conversation with a second folder), a compact Space + role
  pointer (`claude` `--append-system-prompt`, `codex` `-c developer_instructions=...`, `grok`
  `--rules`), and Agent House's built-in stdio MCP server (`node bin/ah.js mcp`) with role-scoped
  tools (`claude` `--mcp-config` + `--allowedTools mcp__ah__*`, `codex` `-c mcp_servers.ah.*`).
  Claude Code's `SessionStart` hook (`ah-hook.js`) additionally re-injects the role playbook and
  `AH_SPACE_CONTEXT_FILE` via `hookSpecificOutput.additionalContext` on start, resume, and
  compaction.
- **Auto-subscribed Space Chiefs:** Starting a Chief of Staff in a Space automatically registers
  Space-scoped event-wake jobs (`waiting` and finished turns, `ifLive: true`, excluding the Chief
  itself), rekeyed across relaunches and cancelled automatically when the Chief ends. Both are
  about its own workers only (`managedBy`): another Chief's workers are that Chief's to answer,
  and a session nobody supervises asks its person. Neither is dropped because the Chief is at
  work (`waitIfBusy`, [13-conductor.md](13-conductor.md)): it waits in the Chief's queue, or,
  while the Chief is at a prompt of its own, until that prompt is gone. Each wake
  is the host's event about that worker (`about`, `event` on the job's send), typed in a signed
  `<ah-message kind="event">` tag and shown as the worker's, not the user's ([gui.md](../gui.md)).
- **API & CLI:** `GET /api/spaces/:name/context` returns the full bundle (preferences, memory
  index/entries, artifacts inventory, Space notes, paths, and rendered markdown). Agents and users
  can also run `ah space context [space]`, `ah space artifacts [space]`, and
  `ah space artifacts add <file> [space]` (defaulting to `$AH_SPACE`).

## SPC-8 Projects

`PUT /api/spaces/:name/projects` `{ projects }` replaces the projects attached to a Space and
answers `{ space }` (as SPC-1 lists it). Each is a folder's path, absolute or `~/…`
(`invalid_project`, 400); a worktree's path is its repository's; at most 50
(`too_many_projects`, 400). A project attached to another Space moves to this one. A Space
that isn't there: **404 `space_not_found`**. `ah space projects <space> [add|remove <folder>…]`
does the same from a terminal.

A session's Space, worked out each pass: the one it was put in (`ah.space`: by New
session's `space`, `PUT /api/sessions/:uid/space` `{ space }`, a Chief scoping its workers,
or a fork inheriting its parent's), else the Space its project is attached to, else none.
`PUT /api/sessions/:uid/space` `{ space: "" }` takes it out of every Space (its project's
too); `{ space: null }` returns it to its project's. Putting one in a Space that isn't there:
**404 `space_not_found`**. Resume, relaunch and fork keep the choice.

## SPC-9 A new name

`PUT /api/spaces/:name/name` `{ name }` renames a Space and answers `{ space }`; a name that's
taken, by a Space or a removed one, is **409 `space_exists`**. The folder stays where it was
made: sessions are working in it, and agents find their conversations by it. So its `id`,
`path`, projects, files, sessions and History stay, and the new name is written wherever the old
one was kept (a session's own choice, a Chief's and its workers' scope, tasks, jobs). A session
started before has the old name in `$AH_SPACE`: the routes above take any name a Space had,
until another Space is made with it (in a folder of its own, numbered if the first still has it).

## From a terminal

`ah spaces` lists the Spaces, then the projects in none, says where the session that asked is,
and with a project in no Space, the command that makes one of it (`--json`: the list above, and
`note`, the difference in words). `ah space new <name> --project <folder>` makes a Space with the
project's sessions in it; `ah space rename <name> <new name>`. `ah space context` and
`ah space artifacts` are the Space the session is in *now*: it may have been put in one, or its
Space renamed, since it started.

## Wording

*Space* replaces *project* (README's vocabulary) everywhere a person reads it: the Inbox's
menu and its Space grouping, New session's Space field and New Space, the sidebar's Spaces
(sessions in none are under *Projects*, the one place that word is for folders),
a note's Space, Run in Space, Review's Start from a Space, Settings, the CLI's SPACE
column. What programs read keeps its name, so installed apps and scripts go on working:
the API's `project` fields, `/api/projects`, the `new-project` command id, the switcher's
`p:` token.

## Not yet in scope

A Space spanning multiple hosts, a project in more than one Space, and full-text memory search.
