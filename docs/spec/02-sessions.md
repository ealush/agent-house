# 02 · Sessions

Everything you can do *to* a session. The CLI's names for them are in [09](09-cli.md).

## SES-1 · Agents and shells — shipped

A session is an **agent** (a preset with an agent command) or a **shell**.

What runs in a window says which agent it is: its program's name, the script an interpreter runs
(`node …/claude`) or the program it was given to run (`sudo -u dev claude`), never a word it was only
told (`vim claude`). A shell in which an agent was typed is that agent's session while it runs, and
stays so if it had a conversation. If it had none, it's a shell again once the agent is gone.
Shells never offer agent-only actions: Fork, Continue in, Send to's agent
side, Queue, Snapshots, GUI, model / effort / permissions. They are absent, not
disabled.

## SES-2 · New session — shipped

Opened by ⌃⇧↵, the sidebar's New session, the Inbox's New session, the phone's
**+**, the palette, or a pane chooser's "New session…". On desktop it takes the
space the session will occupy (never a modal); on a phone it is a sheet.

One column, at most 720 px wide, on one left edge, in the order you decide:

1. **Who**: every agent installed and not hidden on that host, a mark and a name each, the ones you
   use most first, and Shell last. They wrap, on a phone too. The chosen one is heavier, not wider:
   choosing moves nothing.
2. **Where**: "in *app*", a menu of known projects, **Choose a folder…**, a path and
   **New folder**. A bare project name resolves to that project. A path that doesn't exist says
   what Start will create (one level, inside `files.roots`, optional `git init`). Once a host has
   joined this ah ([HSE-7](20-one-house.md#hse-7-clients)), "on *mac*" beside it: it opens on the
   one last used for the project. With peers alone, they're the buttons beside
   the title.
3. **How**, every setting in sight as a capsule, its name and what it's at, one press from its
   choices, which close once you've made one: **Model** (live catalog, or an exact custom id),
   **Effort**, **Permissions** (Skip permissions in red), **Space** and **Supervision**; only the
   ones this agent and host have. **Worktree** (own or shared, SES-14; in a repository) and
   **Conversation** (new, or the last one in the folder) change where they stand. With a worktree of its own,
   **Setup** says what that gets before the agent starts ([CHK-7](18-checkouts.md)) and opens its page. The last capsule
   holds the rare ones: Name, tmux session, additional CLI arguments (quoted, never concatenated
   into a shell string). One you changed has its value heavier. What the host still has to say when the page
   opens moves nothing on the web: its Spaces and a repository known already are drawn at once, and until the host
   says whether an unknown folder is one, Worktree's room is held. Under them, in words: who already
   writes in a shared checkout, and what the chosen permissions mean. For an agent that asks at
   its start whether to trust the folder, the checkbox **Trust the folder automatically**: on, ah
   says yes to that question for you in a project you've trusted before, and in a new one leaves it
   to you, once (below); off, the question is always yours, and it stays off for that
   agent on this device. An agent that never asks, and a shell, have no such checkbox; on another
   machine, that machine's agent counts. Last, once the project is trusted and until you've answered:
   the setup it proposes, that this has changed, or what an agent here would lack without one, with a link to its page.
4. **The box**, the same as a session's: + for files, the microphone, Send. The
   message is optional and goes once the session starts. While it starts, the message stands where
   the conversation will have it, over "Starting Claude Code…", and the box stays put; if it
   couldn't start, everything is as you left it. Gone elsewhere while it starts, you stay there, and it's
   in the list once it's up. The same goes for whatever else opens a session once the host has answered:
   a resume, the palette, a search hit, the scratchpad, a split's new shell, a Space's Chief, a past
   conversation picked in a blank session, a fork, *Continue in*, a relaunch. A session, a fork or
   *Continue in* that couldn't start after its window was closed says so where you are, with the reason,
   and with the message typed for it to copy when that's kept nowhere else. A Chief of Staff does
   too; one that started without its brief says that, and has the brief in its message box, to send. When it
   may have the brief already (the answer was lost, asked again too), it says to look there first.
   What's written here and left is there the next time. Opened with words of its own meanwhile (Send to…,
   a note, *Continue in* on an older host), New session sets it aside, and has it again once that one is
   started or closed. Closed with changes, that one says *Message closed* for ten seconds, with Open.

Defaults: the focused session's project (else the last one started from this
device, else the most recently active session's), and the last agent and
model used (P11). A device that has started nothing opens on Agent, with its
most-used agent (or one running on the host) chosen and the keyboard on it. Start is the ⌘↵ button. ah starts sessions only from presets.

**A project is trusted once.** Your yes to an agent's trust question, checkbox on or off, makes the
project known on that machine for every agent, and answers the sessions already waiting there with
the checkbox on. A no doesn't. Plain Approve and Deny are never offered for a trust question.
An agent that keeps no yes of its own asks at every start (Claude Code in your home folder): ah gives
yours again each time the session is resumed, brought back or relaunched.

- A project is its repository: its folders and its worktrees, by git's common directory. A clone is
  another project, whatever its remote, and so is a folder whose `.git` points at a repository that
  doesn't list it. Outside git it's that folder alone, not what's in it or above it. A repository at
  your home folder or above it covers nothing: a folder in it counts by itself.
- Another session's answer never counts as yours. A yes is yours only when a person signed in (the
  web page, the app) gives it on the question's card, or sends its row's key as a message. When ah
  can't tell who said it, the session goes on and the project asks again: a yes typed in a terminal,
  one from `ah` or an API token (any session on the machine can use those), any at all where
  sign-in is off, and one a hub on an older ah passes on.
- Known from the start are the projects where this machine's sessions say an agent has worked. A
  shell's folder isn't, nor where an agent that asks never got as far as a conversation.
- It's that git folder, not only where it is: another repository put at the same path asks again, and says why:
  "You trusted a project at this path before. This is another copy of it." (`gate.another`; in its setup, CHK-7, too).
  A folder outside git is known by its path.
- Each machine keeps its own: a session moved to another brings no trust with it.
- **It's seen when it's used.** Each time ah gives that yes, for a project or for a Space's folder
  (SPC-4), the session keeps when, for which folder and what you'd trusted, and its conversation has
  one quiet line: "Agent House trusted this folder: you've trusted it before.", or for a Space's
  "Agent House trusted the folder of the Space *Shop*: …". It's ah's own, not in
  the agent's transcript, and no message, unread or notification. It stands before the first thing
  the conversation has after it.
- **It can be taken back**: Settings → Security → Trusted folders, or `ah trust forget <path>`. The
  next time an agent asks there, it's yours; one that runs isn't touched. What an agent itself keeps
  of a yes is its own: ah doesn't change it, so that agent may not ask again in the same folder. Each entry says since when and from
  which signed-in device. One whose path has another project now is still listed, *not at this path now* (`away`): put back, it's trusted
  again. `GET /api/trust` lists them, `DELETE /api/trust` `{ path, kind? }` takes one
  back (404 `not_trusted`). No route or command adds one.

## SES-3 · New folder — shipped

New session's place menu, **New folder in <projects root>…**: name it, optionally `git init`,
and start any agent in it. It's a project, not a Space (SPC-6 has New Space). **Choose a
folder…** browses the host's: the way down to where you are, each step a button; *Up to
<folder>*; the folders inside; and **Use <folder>**. At the top of what ah may browse it lists
the other places it may, and says to type the path of one it can't.

## SES-4 · Run in Space — shipped

Palette → Run in Space → a Space → an agent or a shell: two keystrokes from
anywhere.

## SES-5 · Send (the one verb) — shipped

`Core.send` decides by state, and the caller cannot tell which happened
(unless it asks):

| Session is | The message |
|---|---|
| idle | is typed in now |
| waiting | is delivered now (it is the answer to the prompt) |
| working | is **queued** until the next idle (SES-6) |
| ended | resumes the session first, then is delivered |
| live, its agent gone (crashed, quit, failed to start), its shell left behind | is **queued**: never typed into that shell, where it would run as a command; an agent back in the window, or the conversation resumed, gets it |

Paste and Enter are one serialized operation per session, across every caller
(composer, CLI, queue, widget buttons, review comments).

**Delivered means the agent has it.** Keys can be lost on the way (an Enter
taken as a newline mid-paste, a redraw, tmux's scrollback), so every message
typed into an agent whose conversation ah reads (any with a chat view) is
watched until that conversation shows it from the user; the next one waits
behind it. One the agent settles without gets one more Enter where the agent can
take it. If Claude Code's box has disappeared, no Enter goes to the screen that
replaced it. If the message is still missing,
it is shown as **not confirmed** (first in the queue, `unsent: true`, for a client
that asks with `?unsent=1`), folded tray or not: "This may have arrived. Check the
conversation before sending it again." (said once: in the app's tray on the line above,
or, where that line says what's up next, under the message), never that the agent didn't take it: ah can't
know that. It's looked for again as ah starts, whenever the session settles, and once a
minute while a turn runs. **Send again** looks in the
conversation once more and lets it go if it's there; else it goes first in line
(a turn that runs, or a question, isn't stopped for it), and what's left of the first
one in the agent's box is taken out before it's typed. Cancel lets it go, out of
a box ah can read too, and it goes on its own once the conversation has it.
**Shown means that very message.** A turn confirms a message when it is the message:
all its words and no others, once what's put around it on the way is off (paste and
picture tags, characters nobody sees, which Claude Code leaves out of a pasted note, a picture's token for its path, ah's line after a link, the tag of a
session's message), or when it's made up of messages ah typed and nothing else (an agent
that joins what waited into one turn). One turn confirms one message: the same words sent
twice need two. A turn that has the words and more ("Do not merge PR #801" has "merge
PR #801"), the same letters with other marks between them, or most of it and nothing
else settles nothing, nor does a conversation ah can't read from where it was: that
message is never typed again unasked, it's shown as not confirmed until its own turn is
there or you send it again. Only one no turn could be is typed again. One about to be typed again is looked for once more first,
from where it was first typed: agents write late.
**One message, one place:** queued, on its way (the window's `delivering`, a
bubble that says Sending…), in the conversation, or not confirmed. Each move is
said as it happens, and every one of them survives a reload and ah restarting.
An agent ah can't read (a shell, a custom command) is typed into unwatched.

## SES-6 · Queue — shipped

- Persisted in the registry under the conversation; follows adoption and
  resume. At-most-once: an item is removed before it is typed; a paste that
  typed nothing is requeued.
- What the host answers about it (queued, sent, moved, removed, put back) is on its
  disk by then, so one that dies right after still has it. Sends that come
  together share a write.
- Delivered at the next idle, never into a waiting session (typed text would
  answer its prompt), except replies sent while waiting, which deliver at once.
- For an agent whose hook doesn't say it asks (Codex), the screen is read once
  more right before typing, and nothing is typed while the agent hasn't taken
  the terminal yet (a slow start, waited for up to two minutes, told by tmux's
  paste flag or by the line that started it still being the last on screen:
  the terminal would keep the message for whatever it draws first) or while a picker is the last thing on its screen,
  whatever its footer says (its update offer takes Enter as "Update now"). The
  message stays queued and goes in once the agent is at its prompt.
- At a usage limit whose reset the provider named, nothing of it goes in before then: the
  agent would refuse each message in turn. Nor does what another session, a job or ah itself
  says, which joins the end of the queue. What you send goes in at once, past those waiting,
  which stay in their order; so does Send now, and a queued message that switches the model,
  once it's the first in the queue, since a limit can be one model's. (A second one of yours, sent before the first is seen in
  the conversation, goes in right after it, still ahead of those that wait.) It's over as soon as the agent answers
  something, whatever the notice on its screen still says. In doubt nothing is held (CND-5).
- Says why it waits (the window's `queueHeld`: `working`, `prompt`, `gate`, `limit`,
  `starting`, `agent-gone`, `confirming`, `terminal`: something on its screen, no
  request ah knows, asks you first or may; `covered`: a view of Claude Code's own (/usage, its
  transcript …) lies over its box, also between turns; `unread`: neither its box nor such a view is
  known on its screen, which holds a message for a minute in all, and Send Now not at all; also said where
  ah can't tell whether a program lies over the agent, and there Send Now is refused once (409) and goes when pressed again; `covered`
  with `by`: a program lies over any agent, an editor opened from it (Ctrl+G) or a pager, and what's typed
  would go into that: "Close nvim in its terminal, then it goes", for as long as it's open, Send Now included, and an answer in words to a question is refused; `box`:
  unsent text in the box when a message is due
  mid-turn; `unsaved`: that it leaves the queue can't be saved, the disk being full or another program holding
  `ah.db`, and typed all the same it would go in again after a restart: it waits, first in line, until it can, and
  Send Now is refused (503) without stopping the turn) and since when its oldest was queued;
  the tray's line says it, with how long once that's a minute. A first message sent while its
  agent comes up waits for the agent (`starting`), never for a turn, though the screen moves
  as the agent draws itself; the ways to start stay away while it waits. Held past
  `queue.maxWait` (600 s; 0 waits quietly) it alerts once each time it sticks,
  never when a question or screen already alerted "needs you", never for a usage limit
  (the wait counts from its reset), and behind a
  running turn, or a box covered during one, only after six times as long.
- Claude Code can report idle with a view of its own open over its box. Even Send Now leaves
  the message queued until the box returns. No message is marked unconfirmed
  just for waiting there.
- Never types into a list. Before anything is typed, any agent's screen is looked at, hooks
  or none: one that ah knows for a list holds the message (`terminal`), and so does one that
  may be (rows to pick from under a cursor, numbers, letters or marks, or a yes or no) with no
  box to write in to be seen. It goes in once that's gone. Send now is refused at a list
  (`answer_first`); where ah can't tell, yours goes in.
- After a try that typed nothing there's none until the screen has changed (numbers, clocks
  and spinners apart); where tmux itself failed, one every 30 s. A session reads as working
  only once nothing stands in the way of typing.
- Past `queue.maxWait`, for an agent that takes a message into its running turn
  (preset `midTurnInput`: Claude Code, at its next tool call; Grok, into the composer
  it keeps up during the turn), the oldest goes in
  then, and the other sessions' messages behind it with it, as often as that
  happens in one turn: only into an empty prompt box (never over your typing,
  never into a dialog), never a slash command or a model switch. The box is empty
  when it shows only Claude Code's own hint ("Try …", "Press up to edit queued
  messages": it holds what it was given until its next tool call, and none of
  that is typed again). Grok's box is the ❯ inside its rounded frame; a plan
  approval uses that frame and is not it. Each is watched like any delivery, with those before it,
  across ah restarting; its conversation is looked in now and then while the turn
  runs. One that isn't there once it stops goes back in line, and so does one
  the agent went past three tool calls without, unless the agent wrote down that
  it has it (Claude Code's `queue-operation` lines).
  Claude Code keeps it as a `queued_command` attachment, read as your message.
- Other sessions' messages queued straight behind one of theirs go in right
  after it, each as sent, for an agent that takes them mid-turn: a Chief's ten
  reports in one turn, not ten. Each is watched; one never taken goes back in
  line, in order. Yours keep a turn each.
- Per item: **Send now** (stops the turn, delivers this; a prompt the stop
  hands back unanswered, as Claude Code does stopped before its first word,
  goes in again ahead of it, a blank line between, pictures and all, and the conversation shows
  each once, the urgent one with only its own words; a message typed in the
  5 s before that the stop ends unanswered, as Codex keeps one, goes back first in line, to
  go in after it), **Edit** (back into
  the composer), **Cancel**, and drag to reorder (two or more). **Cancel all**.
- Shown in the message box (GUI; VIEW-7), the Queue side panel, the
  palette's Turn and queue branch, and `ah queue`.

## SES-7 · Answer — shipped

Approve / Deny, a picker option, or Claude's question form, from the Inbox
card, the session (GUI ask panel or the terminal's answer card), the palette,
chords (⌃⌥↵ / ⌃⌥⌫, digits), or push → open. The server re-reads the screen
and types keys only if the same prompt is still there and untouched. What an answer
approves is sent whole, from the prompt's rule or heading down; when neither is on the
screen, however little is left of it, the host says that something may be missing
(`ask.cut`), and an agent can't approve it for another: it goes to you. So does a request whose agent
says that it left lines out, or whose hook told of a command that isn't all on the screen; anyone's yes but
yours is judged by the hook's command as well as by the screen. Where an older Claude Code
draws no rules round a command and only the hook's words say where it ends, `cut` is left out. What a client names as
the command is what stands in that dialog: the hook's word for it (`detail`) is used only for the same
command to the letter, for its line breaks, never in place of what the screen says. Where the beginning is missing, the
card, a notification and a Live Activity say so instead of naming a command, and the card opens the terminal in one tap. Pickers
ah can't drive (`/model`) say **Answer in terminal**.

## SES-8 · Stop the turn — shipped

Stop button, Esc in an empty composer, ⌃⌥X, the palette. Agents get Esc, shells
Ctrl-C; resolves once a hooked turn visibly stops. A Send just made holds Stop
for 700 ms, so a double tap on Send can't stop the turn it queued; Esc, or Enter in
an empty composer, waits as long after any key that did something.

## SES-9 · Resume — shipped

Brings an ended session or a saved conversation back **in place**: same uid,
title, pin, order and launch choices, with `resumeId` (`claude --resume <id>`)
or `resume` (continue last) for agents without ids. Concurrent resumes share
one launch. From the ended session's own view (⌘↵), History (tap a row), the
switcher, a recent conversation offered by an empty Inbox or a blank GUI,
typing a message into it (SES-5), `ah resume`.
It resumes on the host that holds the conversation; move it first to resume it elsewhere.

## SES-10 · Relaunch — shipped

Same conversation, fresh process: creates the new window first, keeps pin /
order / worktree / fork meta. Used by model / effort / mode changes the agent
can't make live, by Settings → Environment's Restart, and by bypass mode.

Only while the session is idle, except into a permission mode (`interrupt`,
`features.relaunchInterrupt`): a mode only a launch flag reaches, as agy's YOLO, is
wanted most while the agent works or waits on a prompt. After a confirm that says
so, ah stops the turn, relaunches into the mode, and puts "carry on from where you
left off" first in the new session's queue. Not past a sign-in or trust screen.

## SES-11 · Model, effort, permissions — shipped

From the GUI composer's chips, the palette's Model and effort branch, ⌃⌥M /
⌃⌥E, or New session / Fork. Each change is, in order of preference:

1. **live**, where the agent has a command (Claude's `/model`, `/effort`,
   Shift+Tab mode cycling until its footer shows the mode);
2. a **relaunch** of the same conversation with the new flag;
3. the agent's **own picker** in its terminal, when ah has no list.

Busy agents queue the change. The chip shows what is actually running (the
model the transcript reports; the mode the footer shows), not the launch flag.
The picker says which of the three a choice will do ("Changes this session" /
"Restarts this session with it").

## SES-12 · Rename — shipped

⌃⌥N, the session menu, the header title (click to edit), the palette.
Optimistic. Renames the tmux window; the title then wins over the agent's own.

## SES-13 · Pin and order — shipped

- **Pin to top** (session menu, palette): pinned sessions lead every list, then
  the Chiefs with their workers, then the rest ([ATT-2](03-attention.md)).
- **Drag to reorder** what's pinned and the Chiefs, always; the rest where the
  order is "As arranged" (Settings → Appearance). Sparse order keys persist on
  the host, so every device sees the same order. Groups themselves reorder per
  device.
- Open: keyboard reordering.

## SES-14 · Worktrees — shipped

- **Isolated git worktree** at start: `ah/<name>` branch in
  `<parent>/.worktrees/<repo>/`. One writing agent per checkout.
- **Worktrees** dialog (sidebar footer): every managed worktree with dirty /
  ahead / in-use, on-disk size (background), orphans, safe removal (branch
  kept), bulk clean-up, open a shell in one. `ah worktrees`.
- Reached from the sidebar's footer and the palette (Go to → Worktrees), so
  also from a phone.

## SES-15 · Branch — shipped

The header's branch chip (desktop), Branch in the session menu (every
device), or the palette's Switch branch…: switch to or create a branch in the
session's checkout; shows the pull request when there is one.

## SES-16 · Fork — shipped

Continues the conversation as a second one in a fresh `ah/<slug>` worktree, from
the last commit (uncommitted changes are named, not carried), with an optional
first message, model, effort and permissions. Claude Code and Muse: ah copies
the transcript under a new id (Muse opens the copy as a session of its own, which the
fork adopts). Codex: `codex fork <id>` in the worktree (its own store knows nothing of a
copied file), the thread it makes adopted when it appears.
The dialog, the default name ("Docs link audit (fork)") and the fork use the
session's title. Lineage in `ah.fork` meta: a fork count on the parent, "Fork of …" on the
child. From the session menu, sidebar row menu, History row menu, palette,
⌃⌥F, `ah fork`. Open: forking from a mid-transcript point.

## SES-17 · Continue in another agent — shipped

A new session on another agent in the same project, primed with this
conversation (its prose, newest last, within a budget; no model involved).
For a host too old to carry it over itself, the page puts those words together and opens New session with
them; gone elsewhere by then, you stay there, and a notice says it's ready and opens it.
Session menu row of agent marks, phone action sheet with names, palette.

## SES-18 · Send to… — shipped

Hand something from this session to another one (or a new one): which session
it's from, a summary written by a chat subscription, the last reply. Prefers an agent in the
same project, then any agent, then New session; never preselects a shell.
On the web that choice is made once, as it opens, and is then yours: sessions
that work, move or end never change it. If the one chosen ends, or its host
can't be reached, the dialog says so and Send waits for another choice; a note
handed to a session does the same. ⌃⌥T, session menu, palette.

- **Summary by** starts with what you used last, "No summary" too, on every device: the session's
  host keeps it (`GET /api/summarize/used`, `summaryUsed`; an older host doesn't, and each device
  keeps its own). A model counts as used once a summary came from it to a person signed in; one that
  fails never does, nor does one a session asked for. If the one it starts with fails, the next one
  you've used is asked, once, and it says so ("muse couldn't: no credits. Summary by Claude.");
  a model you never used isn't: it would get the conversation without your having picked it. One you
  pick yourself says why it failed, and the last reply stands there. The active subscription (SET-6)
  is what it starts with only while nothing was used, and nothing here changes it.
- **The first line** is `From #<uid>` (17-spaces' session mention): the chat draws a link with the session's name, and
  the host tells the agent how to print that conversation (`ah conversation`), on a joined machine too:
  the hub names the session with the message. A session of another Agent House, whose ah doesn't know
  it, gets `From "<title>"`; a shell gets no such line, since it would run it. The title is one line, its
  double quotes single, cut at 80 characters.
- What you write in it stays: the line taken out stays out, and another summary takes the place of the
  one before it and of nothing else. Changed by hand, a summary is yours and stays; none is asked for.

Both clients work this out by one list of cases, `packages/protocol/send-to-cases.json`.

## SES-19 · Terminate — shipped

Kills the tmux window, after a confirmation naming the session. The record and
conversation stay (History, resumable). Sidebar row ✕ and menu, session menu,
palette. `ah terminate`. Revoking a device also closes its terminals.

## SES-20 · Forget — shipped

History → ··· → Hide: removes an ended session or saved conversation from
History. The transcript on disk is untouched.

## SES-21 · Session environment — shipped

Variables every new, resumed, relaunched or forked window starts with
(`tmux new-window -e`). Secrets are write-only. A chat subscription can hand
its key to sessions under a name. Sessions on older values are listed with
Restart (SES-10). See SET-7.

## SES-22 · Snapshots and rollback — shipped

Per-turn git snapshots under `refs/ah-snapshots/`, captured at turn start
(per session, can be switched off). Restore takes a safety snapshot first, so
a restore is itself undoable; a failed restore says whether files are back or
half restored, and an agent not told about a rollback is flagged. Snapshots
panel, `ah snapshots`, `ah rollback`.

## SES-23 · Preview — shipped

A session's dev server in a browser pane: ports its processes listen on are
offered, any port can be typed. ah proxies it on a port of its own (range
`preview.ports`) behind the same sign-in, published on the tailnet as
`https://<node>.ts.net:<port>`; live reload works through it. One preview per
session; survives ah restarts. Side panel (⌃⌥6).

## SES-24 · Source control state — shipped

Every live session's row carries its branch's pull request as one faint glyph
beside when it last moved: open, draft, failing checks, or merged (a closed one
says nothing). Uncommitted changes are said where you can act on them, not in lists.
The session's Commits chip and list say the same about each branch. The app's rows
carry one mark, what the session is doing, so there the glyph is in the session alone,
by its composer and in Commits, where it can be acted on; the chip is there before the first
commit too, once files have changed. The host
reads it in the background (`git status` per checkout every 10 s, one `gh pr
list` per repository a minute) into windows' `scm` (feature `sourceControl`).
`"sourceControl": false` in the config reads none and shows none.

Refused by GitHub for its rate limit (the hourly one, or the one on bursts), the host
reads nothing more from GitHub by itself until the time GitHub named, or a minute that
doubles while it goes on, an hour at most (`server/githubLimit.ts`: one `gh` sign-in is
one budget, for these lists and for Review alike). Every row keeps the pull request it
last showed. What you ask for by hand (a merge, a review sent) is still asked.
