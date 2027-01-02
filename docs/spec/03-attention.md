# 03 · Attention

Where ah tells you what needs you, and how you get to any session or
conversation. Every list here sorts and labels sessions the same way (FND-8).

## ATT-1 · Sidebar (desktop and iPad) — shipped

On the window's own ground beside the page (glass when it slides over one), top to bottom:

1. **ah.** mark, this host's name (marked only while it can't be reached), collapse
   button (⌃⇧E toggles the sidebar).
2. **Search or jump** (opens the switcher, ATT-6); its shortcut is in its tooltip.
3. **Inbox** with one quiet number for everything that needs you (questions, reviews,
   job decisions, a crash's sessions), said once, here; then **Briefing** where the host supports it (ATT-9), **Review**, **Notes**, **Jobs**.
4. The sessions' list, under a heading of its own: the Space it shows ("All sessions" with none chosen), which opens
   the same menu as the Inbox's title (one choice for both) with **New Space**, and **Filter, group and order**: by Space or
   not at all (by host with several), and SET-2's three orders. With a Space chosen only its sessions are listed (in
   the app its notes too), under no second heading, and next and previous session (Alt+↑ / ↓) go through those; the
   switcher, the palette and the pane chooser keep them all. The list comes narrowed also before the Space's host has
   listed its Spaces, where a session in it is known. An empty Space says so. On the web + ends the heading: New
   Space, or with a Space chosen New session in it.
   The menu's **Show** is the Inbox's filter (ATT-2: All, Working, Finished, Held up, with how many): the button is filled while
   it's on, "Working 2" and **Show all** stand over the rows, a Chief's workers that do it show without opening them, and one
   that was shown stays until you choose again. Next and previous session still go through all of the list.
   Under it a block per Space, then **Projects**, a block per folder
   for the sessions in no Space (SPC-6); with several hosts, by host, and one that
   is offline said so. A block's name starts on its rows' edge; make-a-Space, + and the fold
   chevron show on its row's hover or focus. A block shut, or with rows out of sight, says how many in it need you; one whose rows say so doesn't count them again. On a single host, tmux sessions can group instead.
   Each row is two lines, always: agent mark, title and its one state at the end (a pink "Needs you",
   the working ring and time, a green dot when it finished unseen), with when it last did something where it neither
   works nor waits; and under the title, to the row's end, what it asks, has in its box or last said (ATT-0), cut with
   an ellipsis. A title is never cut for "Needs you": without
   room for both, that is a round "?". A session on another machine names it before its state,
   "Offline" when it can't be reached. More of that line, what's queued,
   folder and model are in its tooltip. 264 px wide; for a finger 304. ··· with the session menu's own rows
   (Open, Rename session, Pin, Send to…, Fork session…, Terminate session);
   hover ✕ terminates.
   A Chief's workers stand behind one line while it is shut: exactly one of them waiting for
   you, the line names it ("Checkout tests needs you", its name cut, "needs you" never);
   two or more, it counts them; none, or open, it says what they do.
   In a group: what's pinned, each Chief with its workers under it, then the rest (ATT-2's order). Rows and blocks drag to
   reorder (SES-13): what's pinned and the Chiefs always, the rest when it's ordered as arranged; a worker stands by when it was opened. A row dragged
   onto a pane's edge splits there (WS-3).
5. **New session** (⌃⇧↵), then **Worktrees**, **Usage** and **Settings** as icons.

Alt+↑ / Alt+↓ walk sessions in sidebar order; ⌃⇧0 focuses the list; arrows move;
Esc or ⌃⇧9 returns to the session. One gliding highlight marks the current row.

## ATT-0 · A session in a list — shipped

A row's time is when its session last spoke; while it waits for you, how long it has waited:
since that request came (the host's `waitingSince`), whatever redraws it, and anew with the next.
By latest message, a request that just came is just now.

Every list (the switcher, the pane chooser, the Inbox rows, History) gives a session the same line under its title
(`web/sessionLine.tsx`), chosen by state: what it needs from you ("Wants to
run `pnpm test`", or its question; where that's the "Do you want to proceed?" every request ends in,
the first line of what waits; "Wants your permission: read it in the terminal" once its beginning
has scrolled off the agent's screen, never a piece of it); else what it is doing now (a command as
code, else the words on its screen); else its agent and model. Ended and
saved conversations: agent · model · "ended". The project leads only where the
list isn't grouped by project, the host only with several hosts. Words are in
the UI face at 13px; commands are code.

## ATT-2 · Inbox — shipped

The home page, for three things: what needs you, what's working, and what
finished that you haven't seen. Everything else is one quiet line. Large title
"Inbox." with nothing under it while nothing is wrong (a phone, which has no
sidebar, names a machine that's away). The page has no search field until one is
asked for: `/`, ⌘K, ⌃⇧5 or the sidebar's Search (ATT-5). On a phone, ah-native
keeps no search on the page: it's the tab bar's **Search**, alone at the
bar's end. Tapped, the search field shows at the screen's foot over the tab
bar (Search chosen in it), a ✕ beside it, and rises with the keyboard, the two
moving as one (a chat's box does the same); the page over
it, **Search.**, shows what the Inbox's search shows, narrowed to the Inbox's
Space, and says so: "In Ah." under its title, "Search Ah" in the empty field.
A session found opens over it and Back comes back to it. The ✕ goes back to
the tab you were on, as that tab does, the search put away (its words stay in
the field). On an iPad the search is over the title, out
of sight under the bar until the list is pulled down; let go part way, it
comes all the way out or goes back up. ⌘F brings it out on either.

- **Beside the sidebar** (a computer, an iPad, the Mac; not a phone), which lists every session and filters them, the page lists
  none: it has **Needs you** ("Nothing needs you." with none), the **Chief** (each in a card with its message box, the sessions it
  manages behind their line), **Working now** and **Notices**, in that order. *Working now* has the sessions at work in the lists' order, a Chief in
  its own card only: each says what it does now (a command as code), how long it has worked, and how many files have uncommitted
  changes where its host says so. One that stops leaves, but while you're at them they stand; "Nothing is working." with none. A
  Space's page is the same of that Space, its Chiefs first, and its switch says **Inbox** in place of Sessions. With the sidebar put away
  the lists below are on the page.
- **Space** (was Project, [17](17-spaces.md)): a small chevron after the title (one button with it) opens a
  menu, an action sheet on a phone: **All Spaces**, then every Space with
  a live session or a past conversation, and every plain Space (empty ones too), by name; a Space is a name on a
  host ("name — host" with several hosts); then **Space settings…** (with one
  shown) and **New Space…** (SPC-6). The choice is checked, kept per
  device, and falls back to All Spaces when its Space is gone or removed. With one
  chosen, every list on the page is that project's: what needs you
  and what agents told you (below), the sections, the Project/Host
  blocks, and the search's Sessions, History and content hits. The title
  is its name in place of "Inbox" ("orbit-api." and the chevron, in the
  accent; a long name ends in an ellipsis), with "On mac" under it with several
  hosts, and an empty Inbox says "Nothing running in orbit-api.". Its page has a New
  session of its own, which
  starts in it: the folder of one of its live sessions, else of its newest
  conversation, on its host (the global ⌃⇧↵ stays as it was). All Spaces
  brings "Inbox." back. The tab badge and the sidebar's count stay the
  whole Inbox's.
- **What needs you, by Space**: the main Inbox has all of it; a Space (or *Not in a
  Space*) only what belongs there. A session's request and its question, and what it
  told you, are where that session is, also once it has ended (its row in History says
  where); a review is where its repository's sessions are (the alert's `project` and
  `space`, placed by the host); of sessions cut off together each Space has its own, and
  *Restore all* and *Dismiss* there are for those. What can't be placed (a scheduled
  job's question, a session nobody knows any more, another machine's session with the
  same id) shows in the main Inbox only. So that nothing is missed, the title's menu
  says beside each Space how many need you there, and the sidebar beside its block.
  Arrows, Enter and Escape work the menu, as the app's other menus.
- **What needs you, by Space**: the main Inbox has all of it; a Space (or *Not in a
  Space*) only what belongs there. A session's request and its question, and what it
  told you, are where that session is, also once it has ended (its row in History says
  where); a review is where its repository's sessions are (the alert's `project` and
  `space`, placed by the host; the app places an older host's by its repository's
  checkout); of sessions cut off together each Space has its own, and
  *Restore all* and *Dismiss* there are for those. What can't be placed (a scheduled
  job's question, a session nobody knows any more, another machine's session with the
  same id) shows in the main Inbox only. So that nothing is missed, the title's menu
  says beside each Space how many need you there, and the sidebar beside its block.
  In the app, a Space where nothing needs you says how many do elsewhere ("2 need you
  elsewhere"), a line that leads to all of them; and an alert, a link to the Inbox and the
  Home Screen's "3 Need You" open the main Inbox, a question's alert at that question.

- **Every session has one place, and only you change it.** Nothing a session does, says or asks moves a row, here, in the
  sidebar, in the switcher or on a Space's page (`standing`, sessionOrder.ts): it's a mark on the row. Under the cards of
  what needs you stand, in this order: what's **pinned**; the **Chiefs**, each a card of its own with the sessions it manages under
  it and no heading over them (the "Chief" badge on the row says it; a screen reader hears the group named); and **Sessions**, the rest. Pinned and Chiefs are in your arrangement, one never arranged by when it was opened, as a Chief's
  workers are. The rest has the one you wrote to last on top, and at its end those you never wrote to, which agents started, by when
  they were opened: one an agent starts moves nothing over it (SET-2 has two other orders). One you start on this device is yours before you've said a word. Who stands where, the first that fits: pinned
  by you, a worker too, and a pinned Chief brings its workers along; a Chief, with or without workers; a worker whose Chief is in this
  list; else the rest, where a worker says whose it is. A Chief's worker you started, wrote to, or answered is yours: it stands in **Sessions** once, with no heading or label of its own, and not under its Chief, whose line counts only the workers left under it; the Chief goes on managing it, and the page still names it as its Chief where it names or manages workers. Its finished alerts show like any session of yours. One that needs you has its card on top wherever its row is, folded away too. On a Space's page its Chiefs stand over the lists, each with its message box ([17](17-spaces.md)), and in none of them. When you last wrote to one only ever goes up: a host that starts again
  hasn't read it yet, and moves nothing.
- **A session that needs you keeps its row** and has its card besides: a request and its answer each move nothing but the card. The row
  has the pink ring and says in a few plain words what it waits for, as the card's heading does ("Wants to run a command"), where its last words were; what it asks stands on the card only.
- **One filter button**, and no room in the list for it: beside a Space's Sessions and Notes, to their right and as high; on the Inbox over all Spaces,
  which has no such switch, among the round buttons at the top. On Notes it goes, and the switch stays where it is. Its menu has **All**, **Working**,
  **Finished** and **Held up**, each but All with how many do it, over every session of the page; one nobody does can't be chosen. Held up is stopped by
  something other than you: a limit, or a message that hasn't gone in. While it's on it can't be missed: the button is filled as the switch's chosen half is, with an edge of 3:1,
  never pink, and the list begins with what it shows and how many, "Working 2", and **Show all** at the end of that line. The sessions stand in the same order, each Chief's workers
  too, without the Sessions heading. What needs you is never filtered. One that was shown stays until you choose again, whatever it does next, and one
  that comes to do the same joins; the line counts the rows under it, those that do it and those that
  only stayed: "Working 1 · 2 changed", "Working 0 · 2 changed"; "Nothing working" stands over no row. Scrolled down, where the button and that line have left the screen, the bar at the top
  says it after the page's name, "Inbox · Working": a long name is cut, the filter's word never. It lasts while the Inbox is open, into another Space too; a new start shows all.
- **Every row is as high as before whatever its session does**: a line of words under its name, two in a column (below). A
  name takes a second line for its own length, never for what stands beside it.
- **Group by** None | Host | Space: at the end of the title's menu, per device
  (Host only with several hosts), offered while all sessions show. None is the
  default. **Needs you** leads in every grouping. By Space or host the rest of the
  page is the sidebar's blocks in the sidebar's order, each with all of its sessions in the order above; a block that would be empty is not drawn.
- **What's pinned has no heading**, here, on a Space's page or in the sidebar: it stands first, and each has a small quiet pin, at the end of its second line under its time, after what stands there
  ("Pinned" to a screen reader), and in the sidebar before its name.
- **In the sidebar** what's pinned is one group over all Spaces, projects and hosts, each pinned Chief with its workers, and not a second time below.
  A project whose sessions are all up there has no block; a Space keeps its own. Pinning moves no other block (`sidebarSections`).
- **Needs you**, counted once: the heading, the sidebar's and the tab bar's badge and the
  tab's title all show the same number (`needsYou`, status.ts). One column:
  the first two are open, each as tall as what it asks;
  each next one is a plain line (mark, title, question, time) that a click
  opens in place, the keyboard on its title and never on an answer. One that comes later goes below them all. With one open,
  the line right under it opens by itself, and only that one: over an open card it would push that down. It waits until no hand
  is near: nothing pressed, scrolled or moved for a second, no mouse over the groups it would move (its own column, where they
  stand side by side), its line not over the top of the screen; and until a second after an answer of yours, 5 s after a card
  that went by itself. No open card moves as it opens, and it lets presses pass for its first 400 ms. On a phone one that opens by itself lets a finger or a click pass for 750 ms: it comes where the rows were, and its Yes under a finger that was going for one. Not the next part of the questions you're answering. You open as many as you like. A card's title, question
  and answers start where every row's title does. An open card stays open until
  it's answered; then the next one opens where it was, and for 400 ms lets presses pass, so
  one meant for the last card doesn't answer this one. On the web answers that were moved do the same (SES-7).
  On the web that's for a card you sent an answer from, there, no more than 5 s before. Opening or ticking something in it is
  none, nor an answer that didn't get to the host, nor a question with more of its form to come. The next one, in its place,
  takes no press for a whole second then: a finger pressing twice still means the one you answered. It says so, as a moved
  answer does. The same goes for what the same session asks next, on every card (SES-7). One that goes by itself (answered on another device, in a terminal, or by its agent) may have a finger on
  its way to it: the next one opens where its own line stood, down from there, and the room over it says whose it was. That room is drawn as a card's
  outline, and closes only while no press can be on its way to an answer: the page is hidden or another view opens, you press something beside the
  list, or a mouse has been off the list and still for a second, 5 s after the room came at the soonest. With a finger, never by the time. Its title and question are in sight: from the very bottom the page scrolls
  just as far as they need. Lines over the card that went stay lines.
  The place it leaves is given to nobody: one that wasn't there yet, coming with that or up to 5 s after, opens under it
  (several: the first of them, the others are lines below), and so does what the same session asks next, but for the next part of
  a question you're answering, and after an answer of yours that was refused (above). With another card open, it's a line. Scrolled off the top, the room goes sooner, and
  nothing on the screen moves as it does.
  After an answer the page doesn't scroll by itself: what stood under the card closes up, and nothing above it moves. The keyboard goes to the session's new
  row, or to the next item when it has none (its Chief's workers are folded), also seconds later, and takes the page nowhere.
  Where the sidebar has the rows, that is its row there, or its Chief's closed line.
  Answered by a key, that row is seen whole: once it stands, the page scrolls just as far as it needs, and not at all if it's in view.
  It is still seen when the lists are let go, 4 s after your last key.
  In the iPhone, iPad and Mac app a request is over as soon as the host
  took your answer, from a card, a key, an alert or a Live Activity, though the host's list may say
  "waiting" a while longer: its card goes, in the Inbox and the conversation, and the counts drop. It
  comes back if the host still shows the same request 10 s later; another request shows at once. While
  an answer is on its way its buttons take no second one and a spinner stands on it. Answered on
  another device first, it goes with one quiet line, never as a failure. **In the web client the same goes for an answer
  given in the Inbox**: its card, every count and its session's row say so as soon as the host took it; the conversation
  itself waits for the host's word. The card goes as part of your own press, however long the host took: what's under it comes up
  into its place, and an open one that does takes no press for a whole second. For as long, a second press on that spot opens no line or row that
  came up there, nor does Enter again until a pause of 0.6 s. Pressed something else meanwhile, or scrolled? Then it goes like one that
  goes by itself, and nothing moves under your hand. One that comes back stands in its own place again, but
  never over an open card: there it goes under the others, as what its session asks next always does. A screen in front of the prompt (a sign-in) may ask on after an answer: it goes when the host
  says so. In the web client an answer refused
  because its request has gone makes the page ask the host for the state at once, however live its
  stream looks: what's there now takes the old card's place, one line says
  the answer wasn't sent, and for 2 s that session's answers are faded and take no press, tap or key: a second,
  impatient press on the same spot was meant for the old one. A card that just goes needs neither, and what the
  agent asks after that is new: it's answered as ever, but for the 2 s from the refusal. The line shows
  as well when the old card is still there a second later, or the host doesn't say.
  **In the app an answer stays under
  the finger**: while an open request is in sight, nothing goes in or out over it (DS-11), and an answer
  takes a finger or a click only where it has already covered that point for 400 ms, as it comes down, and
  was the thing on top there: a toast, an undo, a menu or a sheet that has just gone leaves it no tap. When it
  came down is what counts, also in an app too busy to hear of it at once. And one that has stood takes the first
  tap: a tap refused there is as wrong as one taken by what has just come. The
  finger's own scroll doesn't count, nor does movement that leaves it on the same answer; one refused
  shows nothing and sends nothing. Keys and VoiceOver press as ever. The same in a session, where a
  queue that grows or empties moves the card. A card: agent mark, title (the
  link to the session), its place and agent quietly beside the time; the ask's summary
  (VIEW-6: what it wants, the command as code with its description, or the question;
  "Show terminal text" on request); the options as plain lines (digits work from
  anywhere on the card, and show while the keyboard is in it). Answering keeps focus on the card (SES-7).
- **A row**: its title over what it last said, and at its end where it is, its one mark and its time.
- **A Chief's workers** stand behind one line under it until you open it, and then all of them do, by when they were opened and never by what they
  do. The device remembers it. Closed, the line says what they do ("19 workers · 5 working · 2 finished"); open,
  only how many: a count speaks for what you can't see. The sidebar has the same line, with its own memory; the session on screen is never behind it.
  There it says instead who waits for you, in the accent ("19 workers · 1 needs you"): in the Inbox its card says so.
  In a Space its block also has the workers it has in others. A Chief with its workers is a card of its own, under Pinned too; those beside it share one.
- **What waits on you and is no session** (a review, a job's question, sessions cut off) stands as a session's request does, open or
  a line: its sign on the same ground with the same ring, its words on the same edge. A job's name is under what it asks in both.
- **A session's mark** in the Inbox is its agent's own logo in its own color, on a quiet round ground. A ring round it says
  what it's at, everywhere the same: pink while it needs you, turning in the working color while it works, none otherwise. A
  row that works says beside it only for how long, in minutes ("4m": no seconds run in a list), and to a screen reader that it works. One stopped on a limit says so in
  its own line, in the limit's color, and not again at its end. Its project's name is in a color of its own, the same on
  every device ([its colors](11-design-system.md)); under a Space's or a project's own heading a row on the web names it only where the rows come from more than one. A bold name has something new: it waits on you, or it finished.
  One that finished while nobody looked has a green dot as well.
- **Side by side**: in a window of 1240 px or more, with all sessions shown and not grouped, Needs you stands on the left, always the
  widest and always in the same place, whether something waits or not. Up to 1680 px the lists stand at its
  right one under the other (3 : 2); from there Pinned and Chiefs stand beside Sessions (4 : 3 : 3), if there are any.
  Both widths are for the browser's own text size, and grow with a larger one (77.5em, 105em). What needs you moves no
  list. With nothing there it says so in a line ("Nothing needs you."). The arrows
  and a screen reader go Needs you, Pinned, the Chiefs, Sessions in both. The page's title stands where it does then in every
  state of that window, also with nothing running or in another grouping: only what's under it is narrower. In a narrower
  window, on a phone, in a Space and in the other groupings they stand under each other. A row in a column is laid out as on a phone: the time
  beside the name, and its marks beside the words under it.
- **The page is never shorter than where you've scrolled to** (`useKeptRoom.ts`): a card that goes near its end pulls nothing
  down under your finger. The room it leaves goes as you scroll up.
- **"6 older"**: those of the rest you haven't written to for more than a day and where nothing goes on. Open until you close it, which
  this device remembers. The first five always show. Which they are is settled as you come to the page (opened, another Space chosen, back from
  another tab), never while you look: one that starts to work stays there and the line says it ("6 older · 1 working"); one you write to is back
  at once. A click opens it, and the device remembers. Where there is no sidebar (a phone, a hidden sidebar)
  and on a chosen Space's page it starts open.
- **New session** is in the page's header only where the sidebar's isn't in sight,
  or into the chosen Space.
- Empty: "Nothing running." and the most recent conversations to resume.
- A row that comes, goes or that you moved lets the others glide to their places (P25), but never under you: while the
  pointer moves over the lists, a finger is on them or a key is pressed in them, and 4 s
  after, every row stays where it is, one whose session has ended too. What you do to a session there (pin, close) shows at once. An answered card
  leaves at once. The keyboard's focus follows its
  session to its new place, and from its card to its row. What it's
  moved to that way takes Enter or Space only after the pause a new request asks for, so one still being
  pressed opens nothing.
- **A card over the rows** (a request, decision, interruption or notice) is not held back for the rows' sake. For 0.4 s after one came or went and moved them, a tap
  or click on a row opens nothing: it was on its way to the row that stood there. Not where the rows stood still (beside the cards on a computer), not after
  what you folded, pinned or counted yourself, and never for a key.
- **Searching**: from the field's first focus, or while it holds text, the
  page below it is Search's (ATT-5) and the grouping and Needs you step
  aside. **Cancel** beside the field, Escape on an empty field, or letting go
  of an empty field (not to press a result) puts the Inbox back. A session
  opened from the results comes back to the same search, as iOS's does.


### What agents raise themselves

A question an agent asks you (`ask_user`, `ah ask`: [CND-4](13-conductor.md), *A session asks you*)
is in **Needs you** at once, whoever supervises it: the whole question, its options as buttons, a field for your own
words, Dismiss to close it unanswered, who asks and until when. It's in the chat of the session that asks as well ([CND-4](13-conductor.md)). An alert opens the question; it never
answers from a browser's notification, which can't ask who you are first. Your devices hear of it at once too, unless the
session's alerts are muted; then the push waits for its supervisor as a prompt's does
(`escalateAfterSeconds`, 120 by default). What comes due together is one alert ("11 questions from
your agents"), and there's at most one such alert every two minutes. What's held survives a restart,
and nothing is said of what you answered meanwhile.

**In the iPhone, iPad and Mac app** the question also stands in its session's conversation, at the foot: the
Inbox's card without the line saying who asks. Several stand one under the other, the oldest first, over the
terminal's own request, which stays next to the box and never moves for them. Answered in either place it's over
in both at once, and your half-written words are in both. It takes no key of its own, and what you send from the
box is a message, not an answer. How it ended ("You answered", or "Answered" where nobody signed in did, "You
closed a question", "Question expired", "Question withdrawn") is said at once, from the state until ah's message
about it is in the conversation: at its own time among the messages, and not at all when it's older than the
first one shown. A host before `askUser` 2 doesn't say it there: the app asks for each, says "Answered" for one
answered on another device, and one the session took back is gone when the conversation is opened anew. Another
question goes under those in sight without moving them. Over the terminal there's one line, "It asks you
something", above the terminal's own request, which leads to the card; where the session has no conversation, to
the question in the Inbox, with all Spaces shown. A refused answer says why on the card.

An answer that comes second is never dropped. The card stays in its place, in the conversation, the Inbox and Jobs,
until Close: how it ended ("You answered it first, somewhere else:", or "not by you" where the host says so, "It was dismissed first, without an answer."), the answer that
counted, and yours ("Your answer didn't count:"). It no longer counts as something that needs you. Your own words, once sent,
also go into the session's box, to send or delete, if nothing is there on this device or the host; else the card has Copy.
Words begun and not sent stay on the card only ("You had begun:"). Word for word the same answer: nothing is said. A
question the host stops listing keeps its card and your words until the host says how it ended.

A **link** in a question's words or a notice opens its page in a new tab, and does nothing else: no answer, no
row opened, the keyboard where it was. Only `http` and `https`. It reads as its address, the real host whole
and first (`orbit.example/notes/12…`), never as other words. An answer, a one-line row, a command and
code show an address as plain text.

A **notice** (`notify_user`, `ah notify "…"`; `notices` v1) is something to know, not to answer. Any
session raises one, whatever its role.

- The web Inbox lists them under **Notices**, below Needs you, `attention` first, each with Dismiss and
  all with Dismiss all.
- It stays until **you** dismiss it, on every device at once; no session can dismiss one (403). It
  outlives the session that raised it and still says who that was.
- `info` is only in the Inbox. `attention` also reaches your devices, held as above when the
  session's alerts are muted. A supervisor has both as mail, and is woken only for `attention`.
- The same words while you still have them are the same notice. A session may raise 20 an hour (429
  `too_many_notices`), of at most 2000 characters each, and no more while you still have 50 of its
  (the same 429): it's told to wait until you dismiss some.
- The state carries the newest 50 and how many there are. One you dismissed is kept 30 days.

| Call | Body | Answer |
|---|---|---|
| `GET /api/notices` | | `{ count, open: [{ id, level, text, at, from?: { uid, title, agent } }] }`, as `notices` in the state |
| `POST /api/notices` | `{ text, level?: 'info' \| 'attention' }` | 201 `{ id, level, existed: false }`; 200 `existed: true` when you still have it |
| `POST /api/notices/dismiss` | `{ ids: [...] }` | `{ dismissed }`: how many were still open |

## ATT-3 · Sessions (phone) — merged into the Inbox

The phone's Sessions tab was a second list of the same sessions. It is the
Inbox grouped by project now (ATT-2): the same blocks and order, each row
with title, what it is doing, and its status pill, under the Needs you cards
(whose sessions the blocks leave out). `#sessions` opens the Inbox.

## ATT-4 · History — shipped, in the Inbox's search

Ended sessions and past conversations are the **History** section of the
Inbox's search (ATT-5), not a page of their own; `#history` opens the Inbox
searching. Rows: agent mark,
title, "Agent · Model · project" (or "· ended"), time flush right that swaps
to actions on hover (Resume or Restore, Fork, Move, Hide). Tap or Enter
resumes (SES-9); on a touch screen ··· has Resume, Fork…, Move…, Hide (an
action sheet on a phone), a held finger the same menu, a swipe Fork and
Hide. Rows use content-visibility for long lists.

## ATT-5 · Search — shipped, in the Inbox

Search is the Inbox's field, not a page of its own: `#search` and `#history`
open the Inbox searching. Searching, before anything is typed, the page is
every session and conversation to scroll through:
**Sessions** (live, newest activity first, the Inbox's rows with their
swipes and held-finger menu) and **History** (ATT-4). Typing filters both
at once, in the page: every word must be in the row's title, project, agent,
model, host or folder. With nothing to list: one empty state; with nothing
found anywhere: "No matches". `/` focuses the field; ↓ or Enter from it
reaches the first row; Escape clears it, then leaves search. A live session with every word typed in its
name comes before one that has them in its project, folder or branch; within each, the latest first. A link to
Search puts the keyboard in the field on a desktop only: a phone or iPad
comes to look through the list.

From two letters on, **In conversations** follows: full text over
transcripts and side chats, on every host (`server/search.ts`, SQLite FTS,
incremental, fingerprinted per source), results grouped by session,
paginated (Load more), each opening the conversation **at the matching
turn**; with a project chosen in the Inbox's title, that project's only.
Its own filters sit with it, labelled fields like every other form:
In (transcripts and chats / transcripts / chats), Who (any / you / agent),
From, To; on a phone they open from "Filter what was said". The switcher's
"See all results" opens the Inbox searching for its words; the palette's
Search and ⌃⇧5 show the Inbox with the keyboard in the field. While the
host's index is being brought up to date a search says so, and is asked
again every 2 s, unseen, until it is; in the app what that adds comes after
the rows shown, which stay where they are. Content
search can be switched off (drops the index) in Settings → Search; the
lists stay.

## ATT-6 · Switcher (⌘K / ⌃⇧K) — shipped

"Jump, resume, or search conversations." Live sessions first (status dot,
agent mark, project · detail), then history, then content matches. In each of the two, those with
everything typed in their name come first, then those that have it elsewhere, then those with only its
letters in that order; the list a new pane is chosen from goes the same way. Filters:
`h:` host or agent, `s:` status, `p:` project, `m:` model, `in:chats`,
`role:`, time ranges. Enter opens or resumes; ⌃↵ opens as a new pane (WS-4);
open-at-message for content hits. Works while a text field or another dialog
is open. While it's open the rows keep their places as sessions work and move, and
the choice is a session, not a row number: if that one ends, nothing is chosen and
Enter does nothing until you pick again. The pane chooser, @, # and / lists and New
session's agents hold your choice the same way.

## ATT-7 · Handoff mark — shipped

See CON-3. No banner and no row of its own: the session's row says it, wherever it's
listed. A small picture of the device, with "From iPad" in the Inbox, where there's room.
Opening the row continues it here; "Hide “From iPad”" in the row's menu stops it saying so.

## ATT-8 · Phone tab bar — shipped

A floating glass capsule above the home indicator: **Inbox** (needs-you
badge; its search field holds every session and past conversation, ATT-5)
**Briefing** where the host supports it (ATT-9), **Review** and **More** (Notes, Jobs, Usage, Commands and the rest), and apart
from them a round **Search**. Slide a finger along it to choose. Settings is reached from the Inbox's gear and opens as a sheet over
the current page; the Inbox's header has the gear and **+** (New session),
and no search button: the field is under it.


## ATT-9 · Briefing — web, behind `briefing` v1

A late-loaded page after Inbox in the sidebar and phone tab bar. Inbox remains first.
It shows one local calendar day of this host’s turns (CND-9), today first. Sessions
and their turns are newest first, one plain group per session; the heading has the
agent’s mark, title and project. Ended sessions say Ended. The newest five turns show
initially; “12 more” opens the rest in place. Each line gives the time the turn began,
what you said on one line (capped width, cut only at its end), and what changed right
after it (`words · 3 files +24 −6`, nothing for unchanged, ambiguous, or newest turns).
“Message from …” lines are set in the muted color. Blank prompts and ah event turns are
left out.

A line and its heading open the conversation (`#<uid>?view=gui` and `#<uid>`): the
page jumps to a message only by transcript `seq`, which snapshots do not keep. Turn
lines stay pressable by pointer and touch, while keyboard stops are only session
headings and “N more” buttons; Enter opens them. Back from a conversation restores
the day, unfolded sessions and scroll position. A forgotten session’s retained rows
have no link. Retention (7 days after a session ends, 50 turns a session by default)
is mentioned only as one plain line when the day asked for lies before that window.

Rows do not reorder while read: numbers filling in for an already-shown turn, a
changed title and Ended update in place, while new turns wait behind “3 new”
(from a day-only 30-second poll while visible, with a 15-second request timeout).
“Read again” retries without clearing what is shown. Left open over midnight on Today,
the heading switches to the date while still open and advances to the new day on
return (visibility). “Yesterday” at the end reads the preceding calendar day, then
“Previous day”; Today returns to today. No records: “Nothing yet today.”, with the
day-before button.
The one count of what needs you links to the whole Inbox; no request is repeated here.
A host without `briefing` has no navigation item and receives no Briefing query.

While the list is 900 px wide or more, a lane stands beside each session's
name, 44% of the card, and the hours stand once over the list, the same for
every session: from the full hour before the day's first turn to the next full
hour after now (today) or after its last turn, never less than four hours, a
number per hour and every second one from 13 hours on. A 2 × 16 px mark in the
text colour at 64% stands where each turn began, one colour for all. Today
only, a working session gets a 6 px bar in the working colour from its last
mark to now; nothing else gets a bar, since when a turn ended isn't recorded.
Pointing at a turn's line, by pointer or keys, makes its mark 3 × 24 px in the
full text colour, and pointing at a mark lights its turn's line; a turn behind
“5 more” lights nothing until it is shown. Marks aren't pressed and the lane is
hidden from screen readers, since the list says it all; the head row is as high
with a lane as without, and narrower than 900 px there is no lane and no
hours. A long title or project is cut with “…” before the lane, never under
a mark.
