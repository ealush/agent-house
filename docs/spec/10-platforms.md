# 10 · Platforms

One web app, shaped by the device it runs on. "Narrow" (a phone, portrait or
sideways) is one media query shared by script and CSS.

## PLT-1 · Desktop — shipped

The window runs edge to edge: the sidebar, one hairline, the page. Split
workspace; keyboard first; hover reveals row actions; popovers grow from their
button.

## PLT-2 · iPad — shipped

Laid out by the window's width, as iPadOS apps are by size class, so an 11"
iPad in landscape, in portrait, in Stage Manager and in Split View each get
the layout that fits:

- **1100 px and wider** (landscape, a large window): the desktop layout, the
  sidebar beside the page.
- **761–1099 px** (portrait, a Stage Manager window, a narrow desktop window):
  the page keeps the width; the sidebar **slides over it** from the rail's
  button, Ctrl+Shift+E, or a drag in from the left edge, over a dimmed page.
  Picking anything, a drag to the left, Escape or a tap on the page puts it
  away. A drag moves it with the finger (its edge under the finger coming
  in, the page dimming as far), and the release settles it: open past 40%
  of its width, shut short of it, and a flick either way decides alone. A
  finger can take it again while it settles.
- **760 px and narrower** (Split View, Slide Over): the phone's layout.

Touch sizing throughout: 44 px menu rows, 36 px segments and chips.

**A hardware keyboard** (a Magic Keyboard) makes the iPad a keyboard device.
ah notices one by the first key iPadOS's on-screen keyboard can't send
(Escape, an arrow, Ctrl, ⌘ or Option) and forgets it when the on-screen
keyboard rises over a field; this device remembers. With one: key hints show
in menus, the palette, the sidebar and buttons; a session takes the keyboard
as it opens, as on a desktop; the terminal's on-screen key bar steps aside
(the session menu still shows it). Every chord works either way.

**Menus, as iPadOS's.** A finger held still on a session row, or a secondary
click (two fingers on a trackpad, a right click), opens the row's menu; the
lift opens nothing, and a drag that starts instead still reorders. Menus are
placed against the screen: under their button when they fit, over it when
that fits, else on the roomier side as tall as the room, scrolling inside
(44 px rows make long menus).

**Window buttons.** In a Stage Manager window iPadOS 26 draws its window
buttons over the top-left corner. A native app gets a 32 pt strip at the top
for them; a home-screen web app gets none (its top inset reads 0), so ah
takes the strip itself whenever it is a home-screen app on an iPad in a
window (narrower than the screen, or clearly shorter), and gives it back in
full screen. Settings → Appearance → Window buttons: *In a window* (the
default), *Always* or *Never*. `?vh=1` shows the numbers it decides by.

**Pointer and finger.** Hover is the pointer's — the trackpad's, a mouse's,
the Pencil hovering — never a finger's: a tap made Safari count a hover and
keep it, which left a button lit and a session row's Terminate showing a tap
away. `<html data-touch>` is set while the last pointer was a finger, and
every `:hover` rule is scoped `:where(:root:not([data-touch]))` (no added
specificity; a stylesheet test keeps new ones scoped). With the trackpad, a
row shows ··· and Terminate under the pointer, as on a desktop (no grips: a
row is dragged by itself, and they would shift the list between finger and
trackpad). A size goes by `data-touchable`, whether a finger can come at all: by `data-touch`
what's under the finger would move as it comes down.

## PLT-3 · Phone — shipped

- Floating glass **tab bar**: Inbox, Review and More, with Search apart (ATT-8).
- **Large titles** that collapse into a frosted bar on scroll.
- Sessions push in and pop out like an iOS navigation stack; **swipe back**
  from the edge (the page underneath follows the finger; commits past ⅓ or on
  a flick; never starts in a text field; iOS's own edge gesture is blocked so
  only one runs).
- **Sheets** for every modal except confirmations: rise from the bottom,
  scroll inside, grabber and ✕, drag down to close. New session and Settings
  are sheets.
  A finger takes one wherever it is, rising, settling or on its way out, and
  lets it go where its speed says; only held, it goes on where it was going.
  So does a sidebar that was let go of, and a dialog or a picture closed as it
  opens goes back from where it's seen.
- **Action sheet** for the session menu (VIEW-3).
- **Context menus**, as iOS lists have: on a phone (narrow touch layout), a
  finger held on a session row (Inbox, its search) grows the row into a
  fixed-size preview card over the blurred page (screen width less 14 px a side,
  348 px high; lowered only when card and menu don't fit, never under 200 px,
  never resizing once up), with its actions in a menu under it. The card shows
  the row's mark, name and age, your last message (two lines, plain text loaded
  from the feed tail — falling back to `/feed/prompts` when a long turn puts
  more than 40 entries after it — with three grey lines of the same height in
  its place until it answers, so the agent's block doesn't move), the agent's
  last words (three lines, plain text from the list at once and then the feed,
  skipping harness wrappers), any waiting request in an accent-bordered box
  (never with answer buttons) and the queued count; a shell shows its last
  terminal lines from the bottom up. A slow or failed feed leaves the card as it
  is with no error words. Pressing the card opens the session; the menu offers
  Open, Rename, Pin/Unpin, Send to, Fork and Terminate (the desktop row menu's
  choices), where pin, fork and terminate act in place. On a wide touch screen
  (an iPad's Inbox rows), and for History rows (the Inbox's search) and notes
  everywhere on touch screens, holding a row keeps the lifted row over the
  blurred page with its actions under it (over it near the bottom; the row moves
  up when neither fits); History offers Resume, Fork and Hide. The lift opens
  nothing; a tap elsewhere or Escape puts it back. Touch screens only.
- **Swipe actions**, as Mail's: a session row swipes left to **Pin** and
  **Terminate**, a History row to **Fork** and **Hide**. Past half the
  actions it stays open; past 60% of the row, letting go runs the outermost
  (Terminate still asks). One row open at a time; a tap on it, or anywhere
  else, closes it. Only a sideways drag counts, so lists still scroll.
- **Settings as iOS Settings**: the sheet opens on a grouped list (*This
  device*: Appearance, Notifications, Shortcuts; *This host*: Agents,
  Subscriptions, Voice, Environment, Spaces, Hosts, Security, Search, System), each row a colored
  tile, its name and a chevron. A section is a page of its own, named in the
  sheet's bar with Back to the list. A link to a section (`#settings/agents`)
  opens it, and Back returns to the list. A desktop's `#settings` is Appearance
  beside the section list.
- **Switches** for on/off settings everywhere (notifications, the agents New
  session offers, content search, snapshots, New session's options, a secret
  variable, @mention): the words first, the switch at the row's end. Safari
  draws its own `<input type="checkbox" switch>`; other browsers get a drawn
  one. Picking items stays checkboxes.
- **Haptics** where iOS apps tick: a held row's menu opening, a swipe
  passing the point where letting go acts (and back). Android vibrates;
  iOS Safari has no vibration API, so ah flips a hidden
  `<input type="checkbox" switch>` through its label, which ticks Safari's
  switch haptic (iOS 18+), and only inside a user gesture: a tick timed from
  a held finger may not come. The flip's click reaches no other listener.
  An answer is felt as pressed (a tap); that it worked is felt only in the
  app, once the host has taken it.
- Agents open in the **GUI** unless you chose the terminal for that session.
- 44 pt minimum targets; 16 px fields (no zoom); safe areas and the keyboard
  offset respected; edge fades on scrolling strips.

## PLT-4 · Desktop app — shipped

`ah setup desktop` or Settings → System: an Omarchy web app (or a freedesktop
entry elsewhere) that opens ah in its own window, from the app launcher
(Super+Space); a Hyprland bind to copy; `ah open` opens the tmux window you
are in.

## PLT-5 · Home-screen app (PWA) — shipped

Manifest and icons; Share → Add to Home Screen on iOS. Required for Web Push
on iOS; badges its icon (CON-7).

iOS can start a home-screen app with its page a little short of the screen
(about 60 pt on an iPhone, 33 pt on an iPad in full screen). ah fills the whole
screen anyway, and keeps it filled while you type on a hardware keyboard: the
app doesn't move when a field takes focus.

**Updates.** A page left open (the home-screen app, an iPad) notices when the
host serves a newer build: when the host comes back after a drop (a deploy
restarts it), when you return to the page, and every 15 minutes in front. It
shows "ah was updated" with Reload; every draft reaches the host before the
reload, and comes back in its box after it. Put down, the page reloads by
itself, but never with a dialog open, a draft the host hasn't got or words only
the page has.
A part of the page that the host no longer has loads the new build by itself,
once, and never over those words either: whatever you've written in a box that
nothing else keeps, a dictation, a half-given answer. It waits until they're
sent, saved or gone and the host is there; after two seconds it says "ah was
updated · What you've written may not be saved yet", with Reload anyway.
Dictating goes on without its waves if they can't load.

**Opening by keys.** The switcher, the palette and New session have the
keyboard from the next key on, the first time after the page loads too: they're
fetched once it's idle, and drawn as soon as they're asked for.

**Leaving a dialog.** On a computer it lets go of the page as it starts to go,
whichever way it was closed (Escape, a click beside it, Cancel): focus is back
where it was, a click reaches what's behind it, and its motion goes on without
it. So the letters typed right after Escape are all in the message, and the
palette's key pressed then opens it again. The press that closed it does nothing
else, nor does the second of a double click. Another Escape before the motion's
end does nothing: it was meant for the dialog, and in a terminal it would
interrupt the agent. What a session asks behind it takes no key pressed right
after, nor Approve's shortcut or an answer sent from the message box: only one
after a pause of 0.6 s (SES-7's rule for keys). On a phone a sheet keeps the page
out of reach until it's down, while a finger can still take it back.

**Without the host.** The service worker keeps the page and the build's files
(`/assets/`), never anything from `/api`: a launch with the host out of reach
(Tailscale down, the machine asleep) opens ah's own "Can't reach <host>" screen,
which keeps asking and opens ah where it was once the host answers. Nothing the
host said is kept on the device for this (the conversation cache stays sealed
with a key the host hands out per sign-in), so that screen shows none of it. An
open page that loses the host keeps what it shows, says "Can't reach <host>" (or
"This device is offline") until it's back, and a part of the page asked for
meanwhile loads once the host answers, without a reload.
A new build is made beside the page being served and takes its place once whole
(`apps/server/scripts/build-page.mjs`), and an empty script or style is answered as
missing: a browser keeps what it's given under `/assets/` for a year. The worker
asks for what it keeps itself, never with the page's own request.
Nothing waits on the worker alone: a page and its files take the first good
answer, the host's or the worker's, and `/api` never asks it. So ah opens in a new
tab right after one of its tabs crashed, while the browser still waits for the
worker that went with it (Chrome and others with static routes; elsewhere as before).

A browser keeps six connections to a plain-http address, all its tabs and panes
together, and each open conversation and linked machine holds one. With all taken a
request waits as it would for a host that's gone, so ah never says the host is away on
that ground: the tabs count together what they hold and hear (`web/otherTabs.ts`, tab to
tab, no connection needed). A tab that can't open says "No connection left for this tab"
and opens once another closes; an open page says nothing can be sent, and what to close:
a pane when its own panes hold them all, else a pane or another tab.

**Installing.** The manifest names the app (`id`), gives Android and Chrome a
maskable icon and a 192 px one, and the icon's menu New session, Search, Inbox
and Review (`/#new` opens New session). Launched while it's already open, the
installed app takes the launch in its window (`launch_handler`,
`focus-existing`). Text or a link shared to ah from another app (the share
target: Android, desktop Chrome; iOS Safari has none) opens "Shared to ah":
start a new session with it, or keep it as a note.

**Alerts (Web Push).** An alert about a prompt Approve or Deny can answer has
**Deny**, answered on the host for that very prompt (its ask id: a Deny that
arrives after the agent asked something else answers nothing, and the alert says
it didn't take), and **Approve…**, which opens ah on the session. Approving from
the notification itself is deliberately absent on the web: the app asks for the
device to be unlocked before it approves (iOS's authentication-required action),
and a browser's notification can't ask that. Alerts close once done with: needing
you once the session moved on, finished once you open it. Android shows a
one-colour badge. The app's **Approve** (an alert, a Live Activity) answers without
opening anything, so the host offers it only for a short
list of what is proven: a command Claude Code draws on one row, alone between its two rules
with the question right under them and the highlight on a plain yes; the hook's own words for it the
same to the letter, with nothing cut off but plain space at the end (an older hook doesn't say, so has none);
plain ASCII, one space at a time; 60 characters at most with "Wants to run" (chosen short,
not yet measured on a phone); a project name before it that is as plain, cut at 40. Another agent's
command names that agent in the line, or has no Approve; nor has one under a heading ah doesn't
know to the letter. Never for
an edit or another tool, a warning under the command, a private alert, or one forwarded with
`ah forward`, whose words are the sender's. Anything else opens the session with a tap: "Wants
to run git status … and more". The screen's reader says so once, in `ask.whole`
(`server/permission.ts`), and `packages/protocol/approve.json` holds the cases the host and the
app are both tested on. A Live Activity is told so by `whole` and the request's id, and the app
draws Approve there only with all of the line in sight; an app that knows no `whole` cuts it at
two lines, so it is offered none. A subscription the push service replaces is handed to the host
with the old one's settings; one the host forgot is made again from the choice
this device made.

**Device abilities.** Where the browser has a share sheet (iPhone, iPad,
Android, a Mac), a session's menu, Review's links and a note's menu have
**Share…** beside Copy Link; put away without sharing, nothing more happens, and
a sheet that won't open copies the link instead. The master-password field offers
this device's passkey in its autofill. The screen stays on while dictation
listens (and while Read Aloud speaks, once the web has it), and lets go when it
stops.

**Foldables.** Where the browser reports a fold (the Viewport Segments API:
Chrome on foldables, and any browser that adopts it), ah follows it as the app
does on iPhone Duo. Open like a book, the sidebar is the left page and the page
the right one, instead of sliding over; with the sidebar hidden, two panes side
by side divide at the fold. Held like a laptop, panes one above the other divide
at it. The split you saved is kept for when the screen is flat again.

## PLT-6 · Omarchy — shipped

Appearance → Omarchy (SET-2); Run in Space (SES-4) mirrors Omarchy's launcher;
the palette is shaped like Omarchy's menu; workspaces and pane mode follow
Hyprland.

## PLT-7 · Accessibility and motion — shipped

Every control is named; focus is managed after every action (KEY-6); reduced
motion removes transitions; Reduce Transparency and Increase Contrast make
glass solid; light-theme secondary text meets AA (tested).

## PLT-8 · Mac app (native)

The native app built for the Mac (Mac Catalyst), not an iPad app in a window.

- **One bar.** Each window has one toolbar, and no page draws a header under it.
  Over the sidebar: Show/Hide Sidebar. Past the divider: what the window shows,
  then that page's own actions, and New Session last, the same on every page (a
  note, a review, a Space and a window are in the File menu and the palette). A
  button is its symbol on the bar, 13 pt at the text's weight, with no capsule round it; only a choice
  (Messages or Terminal) and a word (Start a Review, Cancel) have a shape.
  - A page says its name. A session says its agent, title and state, with its
    project and branch in one quiet line; idle says nothing. A note says where
    it's kept, and how it syncs only when that's news. It has all the room the
    buttons leave, and is cut in the middle past that; no button gives way to it.
  - Inbox: what it shows and how it's grouped. Review: Start a Review. Session:
    Messages or Terminal, a red shield while its permissions are dangerous,
    Review, the side panel, and ··· for the rest (its Space, its Chief of Staff,
    splits, a new window). New Session: Cancel.
  - Search is the sidebar's field; it's in the bar only while the sidebar is hidden, and
    not on the Search page, which then has the field itself.
  - In a split each pane has a header of its own, one 40 pt line: the agent's mark,
    the title and its state, project and branch while there's room (as in the bar, each
    cut on its own when it's short), then the other
    view, the side panel, ··· and close. Too narrow, the view and the panels go in
    ···. The bar has no title. Panes meet at a hairline, with no gutters or rounded
    frames, and the one the keys go to has a line along its top in the text's color.
  - A side panel starts on the same line: a row of its tabs as on the web (04-session, "Side
    panels"), its own actions, ··· for the other panels, close. The header's panel button opens it
    where it was or puts it away; held, or with the other button, it's a menu of every panel.
- **New Session** is one group at most 720 pt wide: the agents (one 32 pt row, the one
  picked on a neutral tint), the folder and machine, the composer. The composer's
  middle stands at 49% of the window's height, and stays there. Every option, with its
  value, is in the menu of one control in the composer; only those that aren't at the
  agent's default stand under it, as their value ("Opus 5.6", "High effort", "Plan
  mode"), each a menu to change it. It explains only a problem, or a folder it will
  make. Sent, the choices go and the composer is where a session's is.
- **Reading width.** A conversation, its cards and its composer share one column of at
  most 752 pt, their edges the same, and at least 16 pt from the pane's.
- **The composer** is 48 pt tall at rest, 12 pt from the window's foot, with 32 pt
  controls: + (files, then @, # and / for who types), the text, the session's settings,
  the microphone, Send. It says only whom it messages ("Message Claude Code") and what
  holds a message back. The settings are one menu, each with its value under it, then
  the session's subagents and commits; there's no handle to pull. Panels are the
  window bar's.
- **A session with nothing said** has its suggestions, flat 36 pt rows without a box, and
  one quiet row that opens Search for an earlier one. Whose it is and where it works are in
  the bar.
- **The conversation** is flat: a finished step is one 32 pt line (its mark, what it did, a
  chevron) and says how long it took in its details. A finding, a table and a verdict are
  headings, words and a small button on the page's ground; a verdict's tone is a dot before
  its title. A turn has one quiet time under it, with how long it took in the tooltip.
- **Answers.** They're equally wide, the filled "Yes" too: 36 pt, or 48 with a description,
  8 apart, in a column at most 480 pt wide with their keys at its end. The terminal and talking it over are under "More ways to answer". The ring is
  on the answer the keys are on.
- **Needs you is said once.** While the request is on screen the session's header leaves it
  out; scrolled away, the round button at the foot says "Question" and goes there. In the
  sidebar the title comes first: without room for both, the label is a 16 pt pink circle
  with a question mark, and "3 queued" is the queue's mark and a 3.
- **A permission** says what it wants in the text's color: the round "?" before it says it's yours to
  answer, and the only other pink is the answer's. Its command is one flat band across the card, and in the
  Inbox its answers start where the command's words do.
- **A side panel's** header is 36 pt, its name quieter than the session's title. Its rows
  lie flat on the panel, from the name's left edge; a diff's lines are flat bands to its
  sides. An empty panel is one line ("No uncommitted changes.").
- Every control's tooltip names its keys. No keycaps rest on a button.
- **The sidebar** runs to the top, beside the window's buttons: the search field,
  Inbox and Review, then every session on one 34 pt line, the same list on every
  page. A line is the agent's mark (no tile behind it), the name, and one mark at its end: a turning cyan ring and how long (working), a green dot and
  a bolder name (finished, not seen), *Needs you* filled in pink, *Limited*. Idle
  says nothing. The count beside Inbox is a quiet number: the lines under it say
  which. A session open on another device has that device's symbol, with "From iPad"
  where there's room; opening it carries on from there. Its project, uncommitted files, pull request, terminal, fork and last words
  are in its tooltip and on its page.
  - A Space heads its sessions in sentence case; with no Spaces there's no heading.
    New Session there, Pin and Terminate come up under the pointer, and are on the
    right-click menu with the rest.
  - The foot names the host, with an amber dot only while it can't be reached live,
    and ··· holds Jobs, Usage, Worktrees, Settings and every command.
- **The Inbox** is only what wants attention, in one centred column of at most
  920 pt: what needs you, *Held up* (at its plan's limit, or a message that
  wasn't sent), *Working*, *Finished* (not seen since), each with its last words.
  The other sessions are one closed row, "6 quiet"; it starts open while the
  sidebar, which lists them all, is hidden. Grouped by Space, the same rows stand
  under their Spaces. Nothing to say, it says "Nothing needs you."
  - What needs you comes first, under "Needs you 3". The first request is open: its card,
    as tall as what it asks, with a thin line round it (DS-11). The others wait as 48 pt
    lines, a hairline apart (who, what it asks, since when: the heading says they wait); a click, or Return, opens one where it
    is, and it stays open. Their count, in the sidebar, is all of them: sessions,
    reviews, jobs' decisions and interruptions.
  - Sessions that were cut off are one plain 48 pt line above it, with Dismiss and Restore at
    its end; when, why and which are under it, a click away. What didn't come back is always said.
  - *Finished* shows its three newest, then "4 more".
  - Every word starts on one edge, 48 pt into the column: headings, titles, a card's
    question, answers and buttons. Marks, circles and flags hang left of it, with no tile. A row
    with words is 48 pt, without them 36.
  - A row's last words are plain words, in every list: a table in a message isn't read out as bars
    and dashes, only what stands around it.
  - ↑ and ↓ move a neutral highlight over the rows, Return opens one, ⌘⌫ asks to
    end it, Esc lets go. While the pointer moves over the list, rows keep their
    places; a change of order waits until it rests.
- **A question's card** (in the Inbox and over the composer) has no outline. Its answers are buttons
  (DS-11), 36 pt high, 48 with a description. The answer the arrows are on has a 2 pt ring in ink.
  Chat About This and Answer in Terminal are behind "More ways to answer".
- **The palette and the switcher** come and go with their keys at once (an 80 ms fade), and
  each step inside them is at once too. A row is one 32 pt line: its mark, its name, where a
  session is, and one thing at its end (a session's state, a command's keys, › for more
  inside). Only the picked command says what it does. The picked row has the neutral tint.
  The pointer picks a row by moving onto it, not by the list scrolling under it.
- **A sheet with a Close** has a Mac's bar: its name at the left, on the edge its rows start
  on; what it does, then Close, at the right. Esc closes it. Usage's period is in its bar, 28 pt high and 13 pt like the rest there. The
  shortcuts' search is their first row. A sheet you fill in keeps Cancel and its one button.
- **Jobs, Usage, Worktrees and Keyboard Shortcuts** are flat lists on their sheet: one text
  edge, hairlines between rows, quiet headings, no cards. A job says when it runs next, or
  what stops it; being scheduled says nothing more. One whose question stands over the list, under
  "Needs you", doesn't ask again in its row. A schedule is in words where they're exact ("Mondays
  at 10:00", "Every 15 minutes"), else as it was written; its time, like every other in the app's
  Jobs and Usage, has the device's own 12 or 24 hours. Usage's totals are four numbers in a
  row, what each counts in its tooltip; its bars are neutral, the day under the pointer in
  full ink with its numbers under the chart. A limit takes a color from 70% used. A state is
  a word in its color, not a pill: on a Mac a pill is something to click.
- **Type.** What you read is 14 pt, what goes with it 13 or 12, and nothing you read is
  under 12, code and line numbers included. Bold is for what's new or asks; a group's heading
  is 12 pt, semibold. ⌘+ and ⌘− scale all of it.
- **Search** (⇧⌘F) is typed in one place, the sidebar's field; the results are the page,
  in the Inbox's column: one line a session, past conversation or note, and what was said
  with the words that matched. Groups are 24 pt apart, as the Inbox's; every time is short ("20m",
  in full for VoiceOver), and a row with nothing to mark ends with it on the marks' edge. ↑ and ↓ move through all of them while you type, Return opens
  the marked one, Esc empties the field and then goes back to where you were. The filters are
  the bar's one menu (Status, Look In, Said By, When, Host, Space, Clear Filters); over the
  results stand only those that are on, each a 28 pt button that takes it off. ⌘K is the
  switcher, as before. **A note's** words are at most
  760 pt wide in the middle of the window, its scroll bar at the window's edge, and nothing
  stands under them. Send and Preview are in the bar; its ··· has Dictate (⌃⌥V), Attach
  (⌥⌘A), New Session from Note, Put in a Session's Box and Save as File (⇧⌘S), and File in the
  menu bar has New Session From Note and Save Note as File too. While it listens, the waves
  with cancel and done are at the foot, and go with the last word.
- **Settings is a window** (⌘,) named after the section it shows; no page repeats the name
  under its bar. The sections stand on the main window's sidebar ground. A row that does
  something is ink, not pink; the palette in use wears a ring of ink. A section's link is in
  its row's right-click menu. Shortcuts has its search as the first row, and every key of a
  shortcut is drawn. An agent the host doesn't have says "Not installed" at the row's end.
- **Weights.** 600 is for what's new, what asks and headings. Everything else is 400, the answers in
  a job's question too, which are 36 pt rows in a column of at most 480. No 500 beside a 600.
- **A menu has about ten entries at its first level.** A session's own menu starts with Rename and
  Pin, then its review, Fork and what's waiting to be sent, then one step further by name:
  Continue In, Open, Copy, Split and More. Terminate is last, on its own. A row's right-click menu
  has the ways to open it under Open In, and another agent or machine under Continue In.
  Every action stays, there and in the palette.
- **The message rail** is drawn only while the pointer is on the conversation's leading edge, the
  message in view in the text's color. VoiceOver always has it.
- **A conversation's rhythm.** 24 where the speaker changes, 16 before a request, 8 between one
  turn's own rows and before its time, none between two steps.
- **One canvas.** The sidebar has the quieter ground and everything beside it one other, the bar
  too: opening a session, or one that has ended, never changes the shade.
- **The Review menu** holds what Review's page does: start a review, all stacks, next and
  previous layer (⌥⌘↑ and ⌥⌘↓, the way the rail reads), stack details, mark reviewed, ask
  the reviewer, merge, manage, sync, open on GitHub. An item that does nothing now is dimmed.
- **Review** lists each stack once, on one 52 pt row in the Inbox's column: its title,
  repository, size and what holds it, and "0 of 3 reviewed". An open one is a 240 pt rail
  beside the layer being read. The rail alone has the stack's order and progress: `main` at
  the bottom, the newest layer on top, a hollow ring to review, a check once reviewed, the
  merge glyph once merged. Reading goes up it, and so do ⌥⌘↑, ↑ and K (⌥⌘↓, ↓ and J go
  down). Under 760 pt of room the rail is a menu, "0 of 3 reviewed".
  - A review the host doesn't have any more says that, that it may have been deleted, and has a
    button back to the list: an empty page's one button is 28 pt high, neutral.
  - *Stack · 0 of 3 reviewed*, over the rail, opens its details: what it's for, who made it and where
    fixes go, decisions, plan, drafts, and *Review #101*, the next to read (⌘↩).
  - A layer's name, number, branches and author are in the window's bar. Under it, one row:
    Changes (where it opens), Overview, Conversation, History and Architecture, the one shown
    on the neutral tint; which diff (*This PR*), and *Files · 0/2*. Then one line of only what
    holds it: a failing check, a draft, a conflict, what it waits for. Each is said once.
  - A diff runs edge to edge on the page's own ground, its first line at most 200 pt from the
    window's top: a change is a band, a finding is words under its lines, and nothing is a box.
  - Overview says what the layer does; the rest of the model's briefing is a click away, by its
    parts' names. The other pages are flat on the page; words are at most 752 pt wide.
  - The foot has the reviewer and the feedback on its left, the next layer and the one thing
    to do on its right. Mark Reviewed is raised, not pink; sending, accepting and merging are
    pink.
