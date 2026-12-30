# 07 · Continuity

ah follows you between devices, restarts and resumes. This is the part of the
product that makes it one thing rather than a set of screens.

## CON-1 · Stable links — shipped

A URL is `/#<uid>` (or `#history`, `#settings/<section>`, `#search`). Links,
layouts, workspaces, scratchpad, notifications and drafts point at a session
uid, so they survive resume, relaunch, tmux restarts and reboots and never
point at a different window. Pages and sessions are history entries: the Back
chevron, the edge swipe and the Settings sheet go through `history.back()`.
A link to a page (or Back to one) leaves a split, as picking the page in the
sidebar does.

A link may name a session the page hasn't heard of yet: one started a moment
ago. The page keeps its place with a quiet *Opening…*, nothing in it to press or
type in but a phone's Back, and asks the host. It opens as soon as a list has it; one the host
doesn't have either ends on the Inbox after about three seconds, and a host that
doesn't answer shows the Inbox after ten. Once found it stays on the page, also
when a list from before it still comes. Gone elsewhere meanwhile, you stay there.
A session that goes just as you leave it never takes you anywhere but where you were going.

On the web, what you asked for and left while the host was at it doesn't take you with it when it's done: a session
started, resumed or forked, a shell from Worktrees, a review opened from a session or a link, and in Review a layer
merged, closed or taken out, a stack started, added to or removed. It's done all the same. Still there, or back by
then, you go on to it, and whoever stands on what's gone leaves it. In a split, there is the pane you asked in.

**Known limit (the web).** A link followed in the few milliseconds of one of four moves the page makes itself may
lose to it: a split's session taking its new id after a relaunch, an old link (a window's id) becoming its uid, a
split dropped because its code didn't load, a new note getting its id.

## CON-2 · Ended in place — shipped

A session that ends, or a link to one, shows in place with Resume (⌘↵),
instead of bouncing to the Inbox. Panes after a reboot offer the same.

## CON-3 · Handoff — shipped

Each device reports the session it is on (`/api/focus`). Opening ah on another
device marks it for a quarter of an hour: its own row says "From iPhone" (ATT-7), until
you open it, hide the mark, or use it on this device.

## CON-4 · Drafts follow you — shipped

Unsent composer text is kept per session on the host (debounced, owner-only,
dropped after 14 days untouched). The box you are typing in always wins; the
other side pulls on focus and says which device a draft came from. The host says a draft is
saved once it's on its disk, so one that dies right after still has it. A save names the
draft it was written over (`over`): with another device's there by then, the host refuses it
(`draft_newer`) and writes nothing, and the page keeps both, one in the box and one over it.
The app doesn't name one yet, and an older host doesn't look: there the last save wins.
In the app,
words the host doesn't have yet are written down on the device as they're typed:
a session's box, New Session's, a message on its way or one that couldn't go, and
what's attached to them. They're there after the app was ended, with the host away
too, until the host has them. Opened again with words on both sides, the newer are
in the box and the others in a line over it, with where and when they were
written (Use, or delete): neither goes without a press, unless the box begins with
all of the other's words, whole ("not now" isn't "no" with more behind it). A queued
message taken back to edit sets aside what's in the box, too; one that had
already left the queue isn't, as the agent may have it, and it says so. A session started again
here with another model takes its box, and what's over it, along to its new id. While the caret is in the box nothing in it is swapped:
its words stay, and the newer ones are in the line. A box writes over the host's draft
only once it has read it: when it opens, after a time without the host, and when the
state lists a draft newer than the last one read or saved here. Each session
in the state carries its draft, plain and clipped (`draft`, `draftPreview`), and the
app's lists show it under the title as "Draft: …" once you've stepped out of the
conversation (not on the iPad sidebar's row for the session on screen), after what a
waiting session asks and before the last thing said.

What you write is never lost with its page (web; the app's rules are below):

- Every change to a message box is on the device in the step that made it, before the network; a
  message is there, with its id, before its box empties. They go only when the host has them, or you
  empty or dismiss them, sign out, or remove the machine their session is on now. Untouched for 30 days, they're
  dropped once pages opened on 30 different days have found them so: a device's clock may be years off for a moment, and
  one look at it erases nothing.
- A page that comes back finds them: the box as it was, and the draft on the host once it can be
  reached, its session open or not.
- Both sides have words: the newer is in the box, but never swapped under your hands: with the caret in
  it, what you're writing stays. A draft the host has no name for ("Sender unknown") never takes the place of yours.
  The other is a card in the box, over your words (in the app one line over the box): up to three lines of it, where and when
  it was written, **Swap** (**Use** with nothing in the box) and a cross. Nothing is said where one only goes on
  from the other, in whole words.
- Nothing put in a box goes over what's in it: **Edit** on a queued message, and a new session's first message
  that couldn't go, leave the words you had begun on that line, or stand there themselves.
- **Edit** on a queued message keeps it on the device before it's taken out. Answer lost, or the page closed before
  it: still queued, it stays; gone in, it's in the conversation; else its words are in the box.
- A closed window's words are this one's in the session they were for. A draft it had saved in another session
  still stands beside yours, on that line.
- A draft sent from another device leaves the box it was begun in, without a word, unless your caret is still in it. Where this page never heard whether
  its last save arrived, it goes only if the same words went out after you last typed, by the host's clock. Went out
  before, they're another message, and the draft stays in the box. Within a second or two, or on a session that runs on
  another machine (its clock isn't the host's), it can't be told: the draft stands on the line.
- A session that goes on under a new id (relaunched with another model or mode) takes its draft along on the
  host, and on the device the words, the lines and what's Not sent. A draft saved under the old id reaches it.
- The page that relaunched it goes on to the new id in the old one's place (its own pane in a split; Back skips
  the old id), once the new session is listed, in whatever order the host's answer and its lists come. Without an
  answer it follows the running session of the same conversation. Refused, it stays. Whoever went elsewhere stays there.
- An ended session's page has the session's own box: what was in it, or else a message that couldn't go. That one stays
  kept as **Not sent** while it's shown, until the host has it, you change it (then it's the draft) or you empty it.
- A message is known by its id, never by its words and a time from two clocks: said twice, it's two messages. One
  the page never saw answered is asked after by that id (`GET /api/sessions/:uid/sent/:id`, `sendId` 2; an older
  host's queue and conversation are searched for its words, as before). There, it's gone. Nowhere, it stands as **Not sent** (**May have been sent**, where that can't be known): in a session's
  conversation, with **Send again**, **Change it** and a cross; where the host never answered or answered 500 and above, **Copy details** stands with them, copying a small block (what, when in UTC, the host's code, the page's commit) that never carries the words, a name, or a path. Send again keeps its id, so the host never types it twice. It never goes by itself: the agent
  may be asking something by now. On the page that sent it, a lost answer is asked for again under its id for
  a few seconds, unless the session asks something meanwhile.
- Taken to change (**Change it**, **Edit**), a message is still the one it is as long as its words say the same, wherever
  they've been since: beside the box, on the next page, on its session's ended page. Sent changed, it's a new one, and
  the host lets go of the old one first, should it have it waiting after all; also when the new one couldn't go
  either and is sent again later. That holds while its words are in the box. Take the last of them out, or write over all of
  them at once, and it ends: what you write next is a new message, with its own id. One that may have arrived stands for
  itself again: it waits, or is in the conversation, where the host has it, else it's **May have been sent**. An undo that
  brings the words back brings this back too. One the host refused goes with its words.
- A file still uploading can't be kept: the words come back, and it says which file to attach again. Nor can
  dictation that isn't in the box yet: what was said is gone with the page.
- Each tab keeps its own. A closed one leaves them to the next that looks; an open one's are never taken.
  Two closed ones' for one box: the newer is in it, the other over it, also where the browser frees the newer only
  later. Once you've typed in the box, or your caret is in it, what's there stays.
- With the browser's storage full or refused, they're in the page's memory only, and that's said once: a page
  lost before the host has them loses them. The 30 days are ah's; a browser may clear a site's storage sooner,
  and an ah on the Home Screen has its own, apart from the browser's.
- Locking ah hands them to the host first; what it couldn't take is only deleted once you say so.
- The other boxes keep their words on the device the same way, until they're sent or emptied: New session
  (with its files that are on the host, and what was chosen), an answer typed on a request or in the Inbox,
  Send to…, the side chat, a comment on a review's lines, the reviewer. Of an answer only the words are
  kept, never a pick, and they go when the request does. The host keeps no draft of these, so
  they don't follow you to another device. A side chat's question the page closed over stands with Retry,
  unless the chat has it.

**A message that didn't go (the app).** It stays over its session's box, several in
the order they were sent, with Send (Send Again where it can double), Edit and Delete. A line deleted over the box,
a message or words from elsewhere, comes back with Undo. "Not sent": it never left the
device, or the host refused it. "May have been sent": its answer was lost, or the app
ended before it. Every message has an id, one written outside a box too (an alert's
reply, a shortcut, a new session's first), and the device keeps its copy until the
message shows in the host's queue or conversation, not only until the host answers.
One that waited for its files to go up isn't sent if the session asked or was
answered something meanwhile. The app never sends one again by itself, however short the wait: the
agent may ask something else by now and take it for the answer. Before one that may
have been sent goes again, the host's queue and conversation are read back to when it
was sent; there, it isn't sent. What was in the conversation before it was sent is never
it, by the host's own order; the time counts only where that wasn't known, as the
clocks may differ. The same words sent twice within seconds, or waiting in the queue
already, can't be told apart: then only its id counts. Otherwise it goes under the id it had, which the host
answers for among a session's last 64, over its own restarts and the session's move to
another machine. One that may have been sent goes from over the box once its turn
shows in the conversation, however late. A session that ended keeps its words where it was. A message that
only picks a row of what's asked on screen ("2") is an answer to that and to nothing
else: it's never written down, nor kept to send again.

Removing a host from the device deletes its unsent words, and the question before it
says so; Pair Again keeps them. With no room left on the device, the box says once that
what's typed is lost if the app closes.

**Unsent (the app).** Everything a host doesn't have yet, wherever its session is now:
from Settings › Security, beside removing the host, and from "Not Connected", when no
session can be opened. Each to copy or delete.

## CON-5 · Presence — shipped

A session knows which devices are viewing it (per page, however many
connections it holds); the header says "On Desk too" when another device is
looking. Viewing marks a session seen (clears done). The GUI counts as
viewing.

## CON-6 · Notifications — shipped

Web Push per device, opt-in per event: **needs you** (high urgency) and
**finished** (a working session that stopped while nobody watched; "hit its
usage limit" when that is why). A 1-tap notification opens the session.
Restarting ah never replays alerts; a cooldown stops repeats. HTTPS required;
on iOS, the home-screen app. A notification is titled with the session's
title ("Fix Safari login flash needs you") and says what it asks ("Wants to
run pnpm test --filter auth").

## CON-7 · App badge — shipped

The installed app's icon carries the needs-you count (service worker), and
the Inbox nav item and tab show it.

## CON-8 · Reconnect — shipped

One stream per host, all of a page's over one WebSocket (`/ws/live`; an SSE stream
each on an older host), with exponential backoff and an immediate retry on wake / online; terminals reattach (tmux repaints the screen, so a reattach is
always consistent). The open session is restored from the URL. Unreachable
hosts read as such, in every browser's wording ("Can't reach the host").

## CON-9 · Updates — shipped

The page is served fresh from `dist/`. A page newer than the running server
shows a banner with **Restart** (the same as Settings → System → Restart);
Rebuild and restart is in Settings → System. The page reconnects on its own.

## CON-10 · What is whose — shipped

| Host-wide (every device sees the same) | This device only |
|---|---|
| sessions, titles, order, pins | theme, Omarchy mode |
| queue, drafts, prompt history | split layouts, workspaces 1–9 |
| side chats, subscriptions | Terminal / GUI choice per session |
| environment, agents shown in New session | hide steps, on-screen keys |
| search index, snapshots | shortcut bindings |
| device names, passkeys | notification opt-in |
| | sidebar group order, Inbox grouping |
| | most-used agents in New session |

## CON-11 · Instant first paint — shipped

The session list paints from an encrypted cache before the stream answers;
the GUI paints its last page from IndexedDB (VIEW-5). Terminal, markdown,
passkeys and Settings load on demand (main script ~147 KB gz).
