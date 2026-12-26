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
other side pulls on focus and says which device a draft came from. In the app,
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

One SSE stream per host with exponential backoff and an immediate retry on
wake / online; terminals reattach (tmux repaints the screen, so a reattach is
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
