# 04 · Session view

One session, shown by exactly one **surface** at a time (Terminal or GUI),
with a shared header and side panels (`web/surface.ts`).

## Header

### VIEW-1 · Desktop header — shipped

One bar, at most 56 px. Agent mark, 22 px on no tile (its name on hover) · the **title** (click to rename), **how it stands** right
after it (a working ring, with its clock and **Stop** in the terminal; limited,
offline; never idle, and not that it needs you, which its request says right below), over **one quiet line** · **View** segmented
control (Chat | Terminal; agents with a transcript adapter only) · the branch's **pull request** · side panel toggle · **···** session menu.

The line is where it works and nothing else, as words, not pills: its Space or project (its machine
when that's another) and the **branch** (`*` when dirty; opens the branch switcher, SES-15). What else
is going on (subagents, keeping on after a limit) is beside the state. Its Chief, where it was continued
from and its forks are in the menu. The pull request is
one link: what its review waits for ("2 comments · #101"), else its number; it opens the review. GitHub,
and starting a review, are in the menu, as is who else has the session open. A tablet's line is the same, a finger
tall. In the chat view the clock, Stop and the queue are at the end of the conversation, so the
header doesn't repeat them.

### VIEW-2 · Phone header — shipped

56 px. Back (a flat circle, 44) · the title, which has the whole line, then how it stands (or, with nothing to say, what its review
waits for), over one line with its project and branch alone. On the web the session's mark stands small before those:
its agent's sign in a circle of 18 (34, before the title, on a desktop) with a ring that turns while it works and is pink
while it needs you · while it has subagents, their mark and how many
work (all of them once none does), which opens them · one flat capsule: the view you aren't in
(chat or terminal), and ···. Below it, the session's **tabs** pick what you look at:
Session, Diff, Files, Chat, Queue, Snapshots, Preview (and Stack while the
branch is in review), as icons with the open one named, so they all fit.

### VIEW-3 · Session menu — shipped

··· or ⌃⌥. Desktop: a popover; phone: an iOS action sheet (grouped, 48 px rows,
Cancel apart, drag down to close). Rows, each with its chord:

- Rename session · Pin · Move to Space… · Usage… · Open its Chief · Open its Space (phone) · Continued from … · Forks (n)
- Switch branch… (phone) · Open in Review (or Start a review) · Open on GitHub · Fork session… · Move to Another Machine…
- Send next queued now · Send later… · Send to… · **Continue in** (agent marks; on a phone each with its name)
- Terminal · Diff · Files · Preview · Stack · Side chat · Queue (n) · Snapshots (phone)
- Split right · Split below · Flip split · Replace pane… · Close pane
  (desktop, in a split)
- Hide/Show steps · Show/Hide on-screen keys · Scrollback as text · Copy attach command (
  `ah attach <id>`) · Keep going after limits and crashes · All commands…

  Its Chief, where it was continued from and its forks are at the first level, for a session that
  has any: one by its own name, more of them behind **Related sessions**.

  On a desktop the branch and its review are in the header and the panels are tabs beside the
  session, so the menu doesn't say them again; the palette and the shortcuts have them everywhere.
- **Terminate session** (danger)

## Terminal surface

### VIEW-4 · Terminal — shipped

xterm.js (WebGL) on a real tmux client; every device views independently
(FND-2). Selecting text copies it (Shift-drag, or Option-drag on macOS, when
the TUI captures the mouse); links open; Unicode 11 widths.

- **Phone:** edge to edge, exact-line touch scrolling with momentum, pinch to
  change the font size, the **key bar** (ctrl, alt, shift sticky; paste, esc,
  tab, arrows) with edge fades.
- **Scrollback as text** (session menu): the window's scrollback as
  selectable text, for phones.
- **Answer card** under the terminal while it waits: the ask summary and the
  picker's options as rows (SES-7, VIEW-6). With a keyboard, a question the agent
  draws its own picker for has no card: the picker is on the screen, with the keys on it.
  On the web the card lies over the terminal's lower part and never changes the size the host is told
  (`TerminalLook`): the host reads the request off that window, and a card that took a row from it lost its
  own Yes, gave the row back, and so on. The terminal moves up so that its last words stand over the card; a
  wheel or a finger shows the rows that went out of sight, then the history. The size goes out for a real change:
  the window, the keyboard, the font size, the line that it asks you something. In a low window
  things give way in this order (`cardRoom`): what it asks, to two lines with "Show all" under them; the card's
  heading; the terminal's last two rows. Then the answers scroll, under what they answer, which stays: a Yes that can be
  pressed never stands without the beginning of what it's for, and a sign that there's more of it, wherever the card is
  scrolled to. A shadow at the card's edge says more answers are below (a fade drew them as switched off), and another request starts at its beginning. Where even that has no
  room the card offers no answer, nor do its keys: it says so, and what gives it room (a taller window; the keyboard closed, on a phone
  with it up), over a button to answer in the terminal. **The card folds**, to read the terminal it lies over: to one low bar, *Waiting for
  you* and **Answer**, which brings it back as it was. The terminal then has its room. The keyboard stays on the bar, so the key that folds, held or pressed twice, never answers in the terminal: a click or Shift+Tab goes there. As the request ends the terminal has the keyboard again, but for a key still down. Where part of a
  request may be missing and fewer than six rows are in sight, the line that says so is the button for it, *Read it in the terminal*;
  elsewhere a small arrow in the heading's row is. No answer changes its place as that line comes late or goes: in a low
  window the card scrolls by as much under what it asks, and elsewhere its place stays empty until the request ends or is folded. Folded, no key approves; back again, its answers rest 400 ms, as a second press on
  Answer lands on one. The next request comes with its card (told in the same second, it stays folded). Nor does the card give an answer while
  anything lies over what it asks (`inSight.ts`: a menu, a notice, a phone's keyboard, by what is on top there), and for
  400 ms after: its answers are faded, and no press or key gives one. A phone's notices keep off it, a wide window's stand above its folded bar (`corner.ts`). Typing and
  the next request bring the terminal back to its last words.
  In the app the card lies over the terminal's lower part and never changes the size the host is told
  (`TerminalRoom`): the host reads the request off that window, and a card that took a row from it lost its
  own Yes, gave the row back, and so on. The terminal moves up so that its last words stand over the card; a
  drag shows the rows that went out of sight, then the history. The size goes out for a real change: the
  keyboard, rotation, the font size, the window, the line that it asks you something. Another request, or
  anything you type, goes back to the last words.
  A Yes stands on the card only with the beginning of its command in sight (`AnswerRoom`). The card opens at that
  beginning, for every request. In a low room (a phone on its side, the keyboard up) the beginning stays and the
  answers scroll under it, fading where there's more, never on the command's first line; with no room for even one answer the Yes is left out, its
  key too, and a line says to read the request in the terminal and answer there, or to make more room.
- **Terminal pool:** a terminal you leave is parked 4 s and adopted if you come
  back; "Attaching…" shows only after 400 ms.
- Omarchy theme and font when Appearance is Omarchy (SET-2).

## GUI surface

### VIEW-5 · Feed — shipped

Built from the agent's structured transcript (never from the screen), through
one adapter per agent (FND-10) and an SSE stream (snapshot, then appends;
older pages on demand). Same live session; switching views restarts nothing.

- **Earlier messages** (web and native app) are read in as you come near the top, one
  page at a time, and only while connected; at most four without another gesture, so a
  long turn whose steps fold into a line doesn't bring the whole conversation in. A page
  that comes in, however late, leaves the line you're reading where it is. One that
  failed isn't asked for again in the same gesture: the next one asks, after a pause that
  grows while it keeps failing. When the connection is back and you're still near the
  top, the page comes by itself, once. The button there says what is: "Earlier messages",
  "Loading…" while a request is out, "Couldn't load earlier messages. Try again".
- **Your messages** as right-aligned bubbles with time; attachments read as
  attachments, not upload paths. Messages you just sent show at once
  (outbox) until the transcript has them: here as "Sending…", or in the queue if they wait their turn.
  The app says they wait only while it knows the agent works, its state stream up and heard from since the
  app came back or reconnected, and within 20 s; else they stand here, and go to the queue if the host says so.
- **Pictures** in a message (what you attached, one pasted into the agent's
  terminal, what a tool saw) open over the conversation at the one tapped,
  growing out of its tile: swipe, the arrow keys or the dots go to the next,
  the first and last give, and a flick down or Esc puts it back in its tile.
  ⌘-click opens the file in a tab of its own. In the app they open in Quick
  Look, the message's pictures and videos together, to swipe through,
  growing out of the tile; pulled down (or its ×), it's put away, back to
  the conversation, as is any file opened there.
  Several sit in a pile (the first on top, two more askew under it, and how
  many), which opens from the first; or side by side as tiles (SET-2).
- **One column** (`--col`, a line of prose wide) for what's said, what's asked and
  the box you answer in: they share both edges, and the agent's mark stands in the
  margin beside the first line. Messages are 24 px apart, parts of one 12. What a
  message offers (copy, more, restore, its time) shows in the gap under it on a
  pointer's rest or the keyboard's focus, so nothing moves; a finger has it, and the
  time, in the message's menu. A turn ends with when it did; how long it took is in the message's menu.
- **Tables** wrap; one still too wide scrolls inside itself, and on a phone it's stacked (below,
  `TableBox.tsx`), so no column is ever cut off. Where the names stand over their
  cells, a row's first cell is its heading, and its column is named once.
- **Steps** are quiet lines with no box. Opened, one keeps its line, with how long it took at its end, and what it
  did stands under it on one ground: no boxes in it, and Copy and Run are plain marks.
- **Agent prose** as markdown (GFM tables, code with copy, links; local paths
  and `file://` URLs open through Files). A link into an agent's own artifact
  folder (`files.artifacts`: Gemini's ~/.gemini/antigravity-cli/brain, where it
  writes its reviews, and Claude's ~/.claude/plans) opens too, read-only, though
  those folders aren't browsed. Raw HTML never renders. A picture on the host
  (`![…](shot.png)`, relative to the session's folder, or a path) draws in the
  message and opens in the viewer; one on the web stays its name.
- **Points**: a list in an agent's answer whose every item opens in bold, or with a pull request's
  name (two items or more; no boxes to tick). Where the bullet was stands a mark; a numbered list keeps its
  numbers. What follows an item's opening stands beside it when it fits on that line, else under it. The words
  are the agent's, all of them, in their order: a mark is a picture with a label, so quoting an item, finding it
  and selecting its words are as in any list. An item about one pull request shows how it stands now: checks
  passed, running or failed, merged, closed, a draft, that no pull request has its number, or, when there's no
  word from GitHub, what was last known and when. Each mark has a shape of its own, without its color.
  Asked for a whole reply at a time, again each minute while it's on screen, and in seconds when there was no word
  (`GET /api/review/pulls/states`, feature `reviewPullStates`); three minutes without news, and what's shown says
  how old it is. Opened again, or back on the page, after longer than that, it isn't known until there's an answer (a
  plain dot, and the name as at first): nothing old is shown as today's. Merged stays merged.
  **A pull request's name**, there or in a sentence, opens a small card: its title, how it stands,
  and **Review** (or its page on GitHub, when it's no pull request). It stays by the name as the chat moves, and
  closes once the name is out of sight; Tab goes into it from the name, and on. Nothing here changes a pull
  request. An older host can't say how one stands: a plain dot, and the name opens the review at once. Both
  clients follow one list of cases for each:
  [`points-cases.json`](../../packages/protocol/points-cases.json) and
  [`pull-stands.json`](../../packages/protocol/pull-stands.json).
- **A table's row** in an agent's answer is quoted and reacted to by itself, as a point is: the same swipe, the same two
  buttons under a pointer (its names' row stands for the whole table). Quoted, it says what it is alone: each cell after
  its column's name, the first without it, an empty one not at all ("GET /refunds · Before 380 · After 520"), and a tap
  on that quote finds the row again. A row has a point's bullet and a hand's room, 48 px for a finger and 38 for a pointer; in
  columns the table stands on a ground of its own, and a column of nothing but numbers is set to the right in figures of one
  width. In a browser on a phone, a table that's stacked (below) and longer than five rows shows four and says how many
  follow ("18 more"); pressed, they're there and stay. Never on a computer, nor one that fits, nor one you've
  seen whole: while its answer was being written, or before, also after the page loaded again (kept on the device beside
  your place in the conversation, which is where it was only among the same rows). A search, a link and a quote that go to a hidden row
  open it first. Tables in your messages, in documents and in Review have none of this. The app quotes a table whole.
- **A table on a phone** that doesn't fit is a block per row: its first two cells on one line, the rest at
  full width under them. The first cell is the row's heading. Every other one stands after its column's name: beside
  it where both fit on a line, else under it. An empty cell isn't there, nor its name, and a column without a name has
  only its values. A screen reader says each name once. In an agent's answer in a browser there's one way for all of
  them: each value under its column's name, all from one edge, numbers too.
- **Quoting a reply** in the app: a brief tap on a message shows its actions,
  where **Quote in Reply** quotes all of it. A swipe right on an agent's reply
  quotes only the block under the finger (a paragraph, a list's item, a code
  block, a table), as it was written: that block alone slides with the finger,
  its chips with it (from a chip too), the rest of the message stays. A block wider than the message (code, a table)
  scrolls back first; at its start, the swipe quotes it. A tool's step has
  nothing to quote. A swipe right on your own bubble slides all of it and quotes
  it the same way (`> ` lines, at the caret; a picture's "[Image #3]" marker is
  left out, and a message of pictures alone quotes as "Picture"), never bare
  ahead of your words: putting it back to send again is its menu's **Edit &
  Send Again** / **Reuse in Composer**, which stays, with **Quote in
  Reply** beside it quoting it the same way. A drag that travels more
  up or down than sideways lets the swipe go and commits nothing. Selected words quote the same way (their edit
  menu's Quote in Reply). Words in a reply select as on a web page: hold on a
  word (or double tap it) and drag on, or drag a handle, and the selection runs
  across the reply's paragraphs, code blocks and tables (a table's cells whole),
  scrolling the conversation at its edges; Copy and Quote in Reply give it as
  Markdown (code in its fence, cells as the table's rows). Where there's nothing to quote, and from the
  screen's left edge, a swipe right is Back.
- **A tap on a quote** in one of your own messages, in the app, goes to where it's from: that paragraph, item of a
  list, code block or table's row comes to a little under the top edge and is marked for a moment, as a search's hit
  is (that block alone, not its whole message). The quote keeps no source: its words are looked for in the messages
  before yours, the nearest first, by the rule and the cases in `packages/protocol/quote-cases.json`, so quotes sent
  long ago lead somewhere too. A quote in an earlier message of yours is never the source. What isn't loaded yet is
  read in, as far back as for a link to a message; a finger that scrolls, a second tap or another jump gives up.
  Found nowhere, it says "Not found in this conversation", and "Not found in the messages loaded so far" while there
  are earlier ones. The arrow to the end brings you back. A link in the quote opens the link; holding, swiping and
  the message's own actions (a tap beside the quote) are as before. Reduce Motion: no glide, only the mark.
  VoiceOver has "Go to the quoted text" among the message's actions, one for each quote; reading message by message
  from the keyboard, `q` goes to the message's quotes, one after another (beside `c`, copy, and `r`, restore).
- **Reacting to a reply**: a few common answers to one block of a reply (a
  paragraph, a list's item, a code block, a table or, in a browser, its row), each sent at once, as your
  message: 👍 Agree, 👎 Disagree, ❓ Explain, ✅ Do it, 🚢 Ship it, in that order
  everywhere. The message is the block quoted (`> ` lines), then the reaction's
  emoji and word under it, so the agent reads what it's about and what you
  mean; what's in the box stays there. In the app, and on a phone in the
  browser, a swipe left on a block slides it (a face fills in behind it once
  letting go reacts), and letting go puts the reactions over it; one tapped
  sends, a tap anywhere else puts them away. On a desktop, the pointer resting
  on a block shows two small buttons at its end: **Quote** (into the box, as a
  swipe right does) and **React** (the reactions, right over that button, which stays
  and puts them away again); on a line of
  code they stand beside its Copy and Send to terminal, never over them. As the
  conversation moves on, they stay where they are under a pointer that's on them, and else
  go along with the words it rests on, or come for the ones it's on once the feed is still;
  open reactions stay too, until your own scroll. In the app a
  message's menu and selected words' menu have **React** too, for all of it
  (or the words), as do VoiceOver's actions. Your own bubble and a tool's step
  have no reactions. Not in a session that has ended.
- **A question a reply ends in has its answers under it** (web, `closingAsk.ts`), once the turn is over and until you've
  said something: "Should I merge it now?" has Yes and No, "Postgres or Redis?" those two, four at most. A press writes the
  question into the message box as a quote with the answer under it; another takes its place, what you wrote
  after it stays, and pressed again it goes with its question (a double press is one press: within 0.4 s and a finger's width of the first, the second does nothing, whatever came there as the box grew). Nothing is sent without Send: the key
  that pressed it, still held or pressed again before a pause, isn't Send's in the box it comes to, nor is it after a
  quote taken from a menu. On a phone the keyboard stays away. An answer is 44 px tall wherever a finger may come (`data-touchable`), not once it has: it would grow under it. The one in the box is the other way round, with a check. Where the answers aren't plain
  ("What should the limit be?", two questions in one paragraph) it stays words: a wrong button is worse than none.
- **A quote goes to where it's from**: a tap (a click) on a quoted block in one
  of your messages scrolls to the paragraph, list item, code block or table it
  quotes, a table's row or the first of its rows: a little under the top edge, lit
  as a search result is. Reduced motion: no glide. **Jump to latest** brings you
  back. It's found by its words, not its Markdown, in the messages before
  yours, so quotes sent long ago work too: a whole block, else the block the
  quoted words begin in, the nearest message first. Under 12 characters the
  words must be a whole block, or stand in one place only. What you quoted
  yourself is never the source; your own words are. While it isn't in what's
  loaded, earlier messages are read ("Looking in earlier messages…"): a second
  tap or a scroll gives up. Nowhere: "Not found in this conversation", and
  nothing moves. Selecting words, a hold's menu, swipes and links in the quote
  stay as they are. For the keyboard and a screen reader each quote has a button,
  "Go to the quoted text". Both clients follow one list of cases,
  [`quote-cases.json`](../../packages/protocol/quote-cases.json). In the browser
  a tap on the quote is this, not the message's menu, which the rest of the
  bubble and its ··· open.
- **Files open in their best form**: a link to a file on the host opens in
  the viewer over the conversation (⌘-click: a tab of its own). A Markdown
  document reads rendered, its own Markdown look at a page's width, with
  **Source** for its text: its pictures drawn (relative ones from its own
  folder), a link to another file on the host followed in the same viewer
  (**Back** returns), a web link left for a tab. In the app a Markdown file (a
  link, a chip, the Files panel, a Space's files) opens as a page drawn as the
  conversation draws Markdown: its relative pictures and links are the files
  beside it, another Markdown file it links opens on the page's own stack
  (Back returns), and Show Source shows what it says.
- **Diagrams**: a ` ```mermaid ` fence draws as its diagram, in a message and
  in a document in the viewer, following the theme, with **Source** under it
  for its code (and that code's copy). One that doesn't parse is its code,
  saying "Couldn't draw this diagram." On the web, mermaid is bundled and
  loaded the first time a diagram shows, drawn under the page's own CSP with
  `securityLevel: 'strict'` (no HTML labels or click handlers; its SVG
  sanitized). In the app it draws offline, from the app's own copy of
  mermaid in a hidden web view that loads nothing else, kept as a picture
  (a tap opens it full size), with Show Source and Copy Source beside it; one
  it can't read stays code and says why.
- **Screenshots named as code**: inline code that is nothing but the path of
  a picture on the host (`/tmp/…/shot.png`, `~/Pictures/a.jpg`, a `file://`
  URL), as agents name the screenshots they took, draws that picture under its
  paragraph (or table cell), as a Markdown image does; the code reads as written,
  and the picture opens in the viewer. Code in a fence or a link, a relative
  path, or anything that isn't a picture stays code.
- **Media links**: a link to a picture, video or sound on the host (a path or
  a `file://` URL, as agents write them) opens in a viewer over the
  conversation and plays there, streamed in byte ranges so a seek fetches only
  what it needs (`GET /api/fs/media`, feature `media`). It reads `files.roots`
  and `files.media` (~/Pictures, ~/Videos, ~/Music by default; those types
  only, read-only); a file the host won't serve says why. ⌘-click opens the
  stream in a tab of its own. In the app a video or sound plays in the system
  player, streamed with the device's sign-in; a picture opens in Quick Look,
  fetched through the same stream.
- **@mentions** in your messages and the agent's prose: an `@path` naming a
  file that's there is the composer's chip, and opens the file the same way.
  In code (inline or fenced) it stays code.
- **Tool calls as objects**: a row with a status dot, verb and subject
  (Ran, Read, Edited, Asked, Updated the plan), expandable to the command and
  output, a diff, a checklist, the question. Pending calls are in the present
  tense (Run, Edit); a call waiting on you says **Waiting for you**; a call the
  turn ended without says **No result**. Every kind of ask (a command, an
edit, a question) marks the call it is about.
- **Working line**: "Working · 12s" and what it is doing (that Esc stops it is said on the web's Stop button), from the
  moment you send to the moment the turn ends. On the web a step that's the last thing there is that line itself, with the
  clock at its end ("Running `pnpm test` · 12s"), also in the moment after it's done: one line, never two. Under what the
  agent said, that step's line, "Working" and the time the turn ends with take the same room: the words stay where they are. Its clock is the host's (`turnSince`):
  from the message that started the turn, through its waits and its questions, the
  same on every device and after a reload. The box reads the same answer
  (`web/turn.ts`), so the two never disagree. The turn over with agents it
  started still at work: "Working in the background · 2 subagents", no end time
  yet, and the box sends (there is no turn to wait for, or to stop).
- **Nothing to touch**: the host pings its streams; one that goes silent without
  closing (a laptop that slept, a tunnel gone) is opened again within 40 s.
- **Widgets** (generative UI): an agent's ```` ```ah-widget ```` block renders as
  card, choices, table, checklist, stats, bar chart, progress, links, image,
  code or diff ([docs/gui.md](../gui.md)). Choices are the same
  option rows as an agent's own question; digits pick.
  None has a box: a heading, prose or rows and a small button, on the words' own
  edges. Only a question that waits for you is raised. On an iPad and a Mac it has 8 points more over it and under it
  than a paragraph has. "Table", which shows a chart's numbers, is grey: pink is for what needs you.
- **Answered questions** fold to one line of what you said ("Asked: Postgres, Sign-ins"); pressed, it
  shows what was asked and the options.
- **A request comes fully into view** when you are at the end, or at the request before it; one taller
  than the room shows its top. **Latest** is never drawn over it; scrolled away from it, that button is
  **Question**, in the accent, and goes there. The words fade out above the box where the button stands over them.
- **A command that waits for a yes** is on its card alone: the conversation has no "Running" for it
  until it runs.
- **What stopped a turn**: an error the agent showed you in its own window
  (agy's "Individual quota reached … Resets in 2h5m", a request that failed)
  stays in the conversation as a line, where it happened.
- **What the agent says between steps** ("I'm checking the logs now") is a
  message like its last one. Claude Code writes it as a thinking block
  labelled `narration` in its signature; only its own thinking reads as
  thinking.
- **A step** is a row: what the agent did in words ("Running", "Edited"),
  what it was for (its own description, else the command or the file), and how it
  stands: a shape (a grey ✓, a red ×, a dot while it runs, a ring when it never finished), with a
  word where the shape needs one ("Failed", "Waiting for you"). One that was refused, by you or by
  the agent's own rules, never ran: "Run a command · Refused", with the ring, where the agent's record
  says so (Claude Code's does; the others' tell it no differently from a failure). A tap shows the command,
  its output and how long it took. It's a flat line, quieter than the answer.
  Finished steps in a row fold into one line that says what they came to ("Ran 3
  commands, read 2 files"); one that failed, is running, waits for you, or that you
  opened stays a row of its own, and so does the newest step of a turn still going.
  What the agent thought on the way is inside that line (one step's, first in its
  details); thinking that no step follows shows its first words. The app draws its
  steps the same way (DS-13). A finished turn's time says what it changed: "9:41 AM  2 files +15 −1", one file by its name. A press
  lists the files under it, each with its lines, a single one with its lines at once; at the end of the conversation the list comes
  into view and the line pressed stays in it. It counts the agent's own edits, as its record has them: what a command it ran changed isn't in
  it (`turnEdits.ts`). The number is exact or it isn't there: a file edited several times counts as it is now against what it was,
  one that's again what it was isn't listed, and where not every line is known (no patch and no whole lines, an edit in every
  place, a file taken away, something else writing in between) the line says only "2 files". A turn compacted midway counts from its
  beginning; one that began before what's loaded says "9+ files" until the rest is here. One command is one row: the script Codex wraps it in is read for what
  it runs (and shown under *As the agent called it*), and the `wait` calls it makes on a
  slow one join that command, running until it ends. A script whose command is made at
  run time is "Ran a script".
- **Hide steps** (per device): tool calls and thinking fold to one line per
  run, so the conversation reads as prose.
- **Message rail**: nothing at rest. With a pointer at the left edge, the keyboard on it, or a
  finger's scroll: a tick per message you sent, and "3 of 7" with its first words; the lit one
  is the turn in view; press and slide to jump. On a phone it
  keeps to the gutter.
- **Jump to latest**: a round arrow at the column's end, over the box; "New" beside it when
  something came in below, and "Question", in the accent, when one waits there.
- **Browse messages**, **Copy the agent's last reply**.
- **Unavailable** states say which: no transcript yet, or no adapter.
- **Instant paint**: the newest page of each conversation is cached in
  IndexedDB, AES-GCM encrypted with a key bound to this sign-in.
- A blank GUI offers three ways to start and, when the project has past conversations, one row that opens
  the search (**Recent sessions**); under a finger, the latest of them to resume in place.

### VIEW-6 · Ask panel — shipped

A waiting agent's ask, answered without the terminal (`AskPanel.tsx`):
Claude's question dialog as a form (whole set from hooks, else one question at
a time from the screen), agy's the same way from the screen, a numbered picker as buttons, or Approve / Deny.
Digits pick (an answer whose own key is a letter, as Codex's *Yes, proceed (y)*, by its place, and that digit stands on it), arrows move, Space toggles, ⌃↵ submits. Edit approvals render
with the GUI's own diff.

**A key answers only what you could have read** (`askGuard.ts`): held down, or pressed again within
0.6 s, it still belongs to what was on screen before, so the question that takes an answered one's
place, or appears as you type, isn't answered by it. On the web a key (a digit, Enter, Space, the shortcuts for
Approve and Deny) answers a request only once that has been on the page for 0.4 s (a second after your answer to the one before, below), however you came to it: Alt+Down and
a digit in one breath is for nobody, and nothing shows for it. The time is the request's, whatever is drawn anew in it.
The same key pressed again and again from too early on is taken as soon as the 0.4 s are over; with any other key among
them it's words, and so is a digit or letter within 0.25 s of itself ("22 things").
An answer written in the box waits as long, sent by Enter or by a press on Send: too soon, it stays in the box and a notice says why.
While the question has the keyboard and none of its answers does, a letter is never an answer (web), not even one's own key: *yes but use
pnpm* approves nothing. A letter or a paste begins your message there: it goes in the box, with all that follows it, digits too, unless a mouse left the keyboard there (below). **Reply** goes back to the question.
In the Inbox and under the terminal, where there's no box, a letter does nothing. An answer's own letter gives it once an arrow or Tab is on one
of them, or in the terminal itself.
A message in the box that would now be taken as
the answer stays there and says so. Approve and Deny name the prompt they were pressed for, and the
host refuses them for another.

**A mouse never brings the keyboard to an answer it didn't give** (web, `pressAnswers.ts`): a press that slid
off, by another button or on the card's words leaves it where you were writing. If the keyboard was on an answer, any
press takes it off, as it takes the ring away: no key presses what you can't see it on. (A tick you clicked in a form
does take the next Space, as any box in a browser: you see it change, and nothing is sent.) After that, or a click that
answered, Space, Enter and digits give nothing on the card until an arrow or Tab goes to a choice, or **Reply** to the
question, also for what's asked next, however the keyboard had come there. The same goes for what else a press does on a card:
"Show all", the menu of other ways to answer once it's closed again, and the last pick of a form of several questions,
after which Ctrl+Enter, Tab or the button sends it, and Enter alone doesn't. After an answer by a key the next
request takes keys as before.
A waiting session opened by a pointer, a link or a notification has the keyboard in its message box; one opened by a
key, or reached by **Reply**, has it on the question. The Terminal view has no message box: there it's the terminal's.

**A tap answers only what has stood there** (`standing.ts`): what a session asks takes no press of a finger
or a mouse for its first 400 ms, in the conversation and under the terminal as in the Inbox, so the second
of two quick taps isn't a yes to the next command, nor to "Submit answers". **What the same session asks next after your answer
rests a whole second** (web, `nextAfterYours`), for keys as well: it comes up under the finger that has just answered. It goes by the
request's name, whichever the page hears of first, the reply to your answer or the next request, and whether the card
went in between or not (then for 5 s after your answer). So does the look back of a form ("Submit answers"), which sends it all. A press on it says it wasn't sent. The next part of the same
question counts from your last press. A press on what has stood answers at once, and a key's or a screen
reader's press isn't held back by this. Until then nothing in it shrinks or lights up under a pointer, so
no press looks taken that wasn't. A sign-in stays the same request while the words around its link, code or
choices move. The decisions on the Jobs page hold the same when one moves up. On the web a request stands
at the end, over the box, however short the conversation: it's often drawn before that has come, which then moves nothing.

**A press is for what stood under it**, on the web, wherever there is something to answer: the Inbox, a conversation,
under the terminal, a decision, interrupted sessions, every notice at once, Review's next step, trusting a folder. (What only
opens, unfolds or puts away one thing takes every press.) As a finger
or the mouse comes down, the answer there must be the one that has been at that point for 400 ms; if something else
slid it there (a card above that goes, a machine out of reach, the queue, a command drawn longer), the press is
nobody's: nothing is sent, and it neither looks nor feels pressed. When the finger came down is what counts, also on
a page too busy to hear of it at once. And the press stays that answer's, by session, request and answer: lifted over
another one, or come down on plain words, it gives nothing, however long the other has stood by then. The same goes for
an answer that was covered: when a toast, a card, a menu or a sheet over it goes, by itself, by a key or by your own
press, it takes no press there until that's out of
sight, and for 400 ms more; under a modal, which dims the whole page, no answer does. An answer that moved but is still under the finger
takes the press, so answers that keep moving never lock, and what the agent goes on writing holds nothing back. Who moved
it isn't asked: an answer you scrolled to takes its press once it has been under that point for 400 ms, like any other. Keys and a screen reader press no point, and work as always.

**An open request stands still**, on the web, in the Inbox and in a conversation. While it's on the screen, nothing
that comes, goes or grows round it moves its answers: a machine's line, the bar about an older server, a card above
that ends, its own command or title drawn longer, what the agent goes on writing. What comes over it goes up, and what
goes leaves its room empty until the request is over, or until you've scrolled that room off the top. Room a whole card
left says whose it was, in one quiet line where its title stood: "Orbit · no longer needs you". The queue over the message box keeps the height it had, or
doesn't show until you've answered, unless you queue something yourself. Your own scroll, keys and presses, and the
keyboard or a turned phone, move it as ever.

It opens with the **ask summary** (`AskSummary`, `web/askView.ts`), the same in
the Inbox card, the GUI and the bar under the terminal: what it wants ("Wants
to run a command"), then the command as code with the agent's own description
(the hook's detail when there is one, so a wrapped command reads whole), or
the question. The description stands above the band as plain words, and the band has the command alone. In the app, only the
host's word for a command, or the two rules Claude Code draws round it, says where it ends, and the host's alone which rows a
window broke: without either every row stands as it's drawn, in the command's band and none above it as a description, and a
list's line says its first row "… and more". Codex marks its command with "$ ", under its reason: that counts in its own dialog alone, at the first such row; "Show terminal text", under "More ways to answer", discloses the screen. The card is one neutral
surface as tall as what it asks, the same colour in a session, over a terminal and in the Inbox, with a
thin line round it. A small round "?" in the accent stands before its heading, and the command is a band
from edge to edge of the card, eight lines of it, then "Show all 12 lines" on the band. A question's
card says "Question 1 of 2" when there are more, the question, then the answers in one column. Every answer looks like a button: the card's own ground, an edge of 3:1
on it, its words 16 px in ([DS-11](11-design-system.md)). The "Yes" is the card's
one filled one; a question's options are alike, and none is filled. On the web every answer is as wide as
the others and starts its words on the same line: only the fill says which is first. In the Mac app the filled one hugs
its word. Wider than a phone the answers are a column of at most 480 px. Radios and checkboxes are for
what you pick and then submit, or move on from: the same buttons with a mark, and a stronger edge once
picked; Submit is grey until it can be pressed. The description is under the label. An answer on one
line is 36 px high (48 under a finger), 8 apart, "Something else…" too; pressed, that is a field, with
Answer beside it once there are words in it. What an agent sets in `backticks` is drawn as code, never
with the ticks. The digit that picks one shows at its end only while the keyboard is in the
card, and the answer the keyboard is on has a 2 px ring in the text's colour: the ring is never around
the card. On the web the keyboard stays with the card from one question to the next, on none of its
answers, and goes to the box (the terminal, under a terminal) once the request is gone. A waiting
command has no row of its own in the conversation, since the card shows it. The ways out that aren't an
answer are behind one quiet "More ways to answer": "Chat about this" declines the questions and goes on
in words, and "Answer in terminal" switches view.

### VIEW-7 · Composer — shipped

GUI only (the terminal is its own input). Your words stay where they are, and what helps with them opens above. On the web
the box is your words over its **bottom line**: **+**, then the model and effort your words go to ("Opus 5.6 · High"), then
at the end the microphone and Send. The box grows upward, so the bottom line never moves as you write. With a pointer it
always stands like that. Under a finger it's one line of 56 px (+, the words, the microphone) until you're in it, and again
once it's empty and you've left it for 400 ms, so a press meant for what's over it lands first. With a request over it, it
keeps the shape it has, whoever comes and goes, so its answers never move for a touch: the one line then holds your words
too, with the settings and Send, until they need a second or a file comes in. With nothing to send the microphone has the
corner. While the agent works and nothing is written, Stop has it with a pointer, as Send does, the microphone left of it;
under a finger Stop is left of the microphone, which stays. A second press on Send, within 700 ms, is for neither. Its fill
is opaque and flat (a shade stronger while you write), with a hairline and a soft shadow: a capsule while it's one line, else corners of 24. What
opens from the bottom line stands on the box as part of it (its width, its fill, its corners at the top) and moves neither
the box nor the conversation, and is over the queue. A shell's box, the Chief's and the app's are one slim field, 48 px high
for a pointer and 56 for a finger, with no edge or shadow and the settings behind one button.

The placeholder is one short line at every size and says only what Send does now; in the app it's 4.5:1 or more on the field. While the agent works the box keeps
still: the header's ring and the conversation's "Working" line say so.

| State | Placeholder | Main button |
|---|---|---|
| idle / done | "Message Claude Code" | Send ↑ |
| working | "Say what's next" (the app: "Add to the queue") | Stop ■; Send ↑ once you write (the app: Queue) |
| working, and your words go now | the same | "Stop and send" |
| waiting | a reply answers the prompt | Send |
| ended | typing resumes it | Send (resumes) |

- **When your words go** (web, `WhenMenu.tsx`): while the agent works and there's something to send, the bottom line says
  **After this turn** beside the settings. Pressed, or with Send held for 450 ms, it offers two rows over your words: **Stop
  and send now**, with what that cuts off ("It stops editing src/x.ts"), and **After this turn**, with how long it has been
  at it. Choosing sends nothing: an Enter held, or pressed twice, on a choice in any menu of the box only chooses, and closed
  without one the keyboard is back in your words. With "now" the line says **Now** and Send says **Stop and send**, so nothing stops a turn
  without saying it; Enter does what Send says. The choice is for that one message and that one turn: sent, emptied, or the
  turn over, it's "After this turn" again, also when the next one begins at once; and if that happens while the message is on
  its way, nothing is stopped and it waits. ⌘Return (Ctrl+Enter) stops and sends without asking, as before.
- **One place, one thing at a time** (web): +, when your words go, the settings and what `@`, `#` and `/` find all open
  over your words, on the box, never as a sheet or a dialog. What opened it closes it; so do Escape, a press elsewhere and
  typing on; opening another takes its place. The settings say their name and have a cross too. It keeps two or three rows in
  sight whatever becomes of the screen while it's open (the phone turned, its keyboard up, a low window): your words give
  way and scroll in the box, and on a phone on its side with its keyboard up what waits steps aside while you write.
- **Nothing in the box hangs on a part that loads later** (web, `part.tsx`): its menus, tiles and lists are fetched once the
  page is idle. Until one is here, or for good if it never comes, your files, long pastes, other drafts and what waits stand
  by their names, to use or take away, and go with your words as ever. A menu or list says **This couldn’t load** where you
  opened it, with **Try again**. It's asked for again by itself too, and never takes the page down nor loads it again.
- **+** (`AddMenu.tsx`), nearest your words first: **Photos** (under a finger) and **Attach a file**; the three signs, which
  write themselves into your message so you learn them: `@` a file of the project, `#` a session or pull request, `/` a
  command (in an empty box); and **You sent lately**, the last two,
  with all of the recent ones, sent from every device, behind it. With words in the box one of those goes in beside them.
  (The host keeps each message once, so it can't say which you send often.) Under the signs: **Actions** (every action, by
  name), on a narrow phone with something written or the agent at work the **Session settings**, **Previous message** (↑ in an
  empty box) and, with one recalled, **Restore draft** (↓). In the app: attach files, mention a file, the agent's commands, the session's actions, the
  previous message, and recent messages.
- **Options**: one button, which on the web says the model and effort in force, and one menu: Model, Effort, Permissions
  (SES-11) and the session's commits, each with what it's at; choosing one closes it (in the app a sheet on a phone); the box
  stays where it is. On the web the button is always there, one press away: where a phone has no room for its words (one line,
  or when your words go stands beside it) it's the sliders alone, with the same name for a screen reader.
  In the app, on an upright phone, one line of words takes the button's room; past a line the words have the box's
  whole width, over a row of all its buttons, until it's empty.
- **A long message** (web, `wholeBox.ts`): the box grows to 13 lines, less where the keyboard leaves less. From the sixth a
  button in its corner gives it all the height up to the session's header, in place, also over the keyboard: the bottom line
  and the conversation stay where they are, everything else works as before, and the button, Escape or sending makes it small
  again. In the app it opens in a larger editor.
- **Send** is the box's one pink thing; **Stop** stands in its place, neutral, while there's
  nothing to send.
- **Attach** (paperclip), paste a screenshot, or drop files: uploaded to the
  host and inserted as paths.
  In the app a HEIC, which is what an iPhone's camera saves and no agent reads, goes up as a JPEG, however it was
  attached, also dropped on an agent's terminal or sent from the share sheet: upright, in sRGB, its longest side at most
  4,096 (2,048 from the share sheet, which gets little memory), without the place, camera and time written in it. One that
  can't be read isn't sent, and it says so. A shell and a folder in Files get the file as it is.
- **Dictation** (mic): VOX's page. On the web the words it isn't sure of yet stand muted under yours, and once it has tidied
  what you said, **Use what I said** brings your own words back.
- **Autocomplete**: `/` the agent's slash commands (built-in, yours, the
  project's); `@` the project's files; `#` sessions and reviews. On the web (`Finder.tsx`) each is two lines: a file and its
  folder, a session and what it's at, a pull request and the review it's of. A line's name never changes while it's there: a pull
  request's title and how it stands come beside it once the host has said. The best one is at the foot, nearest your words, and
  the arrows go the way it's drawn; Return or Tab picks, Escape closes it until you name something else.
- **@mentions as chips**: an `@path` naming a file that's there (in the
  session's folder, or absolute, or `~`) is a bordered chip where it's written:
  a tap opens the file (a preview sheet on the web, Quick Look in the app), the
  × in its @ takes it and its space out. The text stays the box's own (dictation,
  autocorrect). The mention still being completed, a name that's no file, and a
  shell's @ stay text. A file you attach is one too (`@paste.png`), where the
  caret was, beside its tile above the box: the message carries its path in
  that place (one whose chip was deleted as text goes in front), its chip or its
  tile's × takes both out, and the feed draws it in that place as well. New
  session's box has them too: the first message carries each path where its
  chip is. A picture the agent's terminal took out of your words and numbered
  ("[Image #1]") is a chip there in the feed (`@Picture-1`, `@Picture` for a
  lone one), which opens it among the message's pictures. Any
  chip drags to another place in the text (a press past a few points, a caret
  where it lands); a drag doesn't open it.
- **Quotes** stand in the message where you write, as many as you like, each a
  card with a bar and its first lines, never as `> ` lines: drag to reply, write
  your reply under the quote, drag the next paragraph, write under that one. A
  quote goes in on a line of its own under the line the caret is in (over it with
  the caret at its very start; under a block of code, never into it), and the
  caret stands on an empty line under it with the keyboard up. The empty lines
  right above it go; those between words stay. In a box you
  aren't writing in, that's where you last were, else the end. What's sent is
  what you see, in that order: `> ` lines, a blank line, your words, a blank
  line, the next quote. The same block quoted twice in a row is one quote;
  further down it may stand again.
  - A tap on a quote edits it, its × takes it out. Backspace right under it (or
    Delete right over it) marks it, a second takes it out; your words on either
    side are joined with a line break. Undo brings it back in its place.
  - The caret, a selection, copy, cut, undo, dictation and input methods go on
    through the whole message: the caret never stands in a quote, a selection
    takes it whole, and it's copied as `> ` lines, whole.
  - A draft keeps no more than its text: a run of `> ` lines with a blank line or
    the text's end on either side is a quote when it's opened (on another device,
    from the queue, back from "Not sent"), unless it's in a block of code, or the
    draft wouldn't be sent as the same text again. Both clients are held to one
    list of cases, `packages/protocol/quotes-in-place-cases.json`.
  - A quote is in the text the moment you let go: what you type next is under it. On
    a page just opened, which can't draw cards yet, it's its `> ` lines until it can.
  - A reused prompt or a long paste (8 lines, or 300 letters) is a chip in a row over the message, and goes
    first in it. On the web a paste is a dark tile with its first lines and how many there are; pressed, its words are in
    the message instead.
- Enter sends, Shift+Enter is a new line; Enter in an empty composer steers
  the top queued message; Esc in an empty composer stops the turn. Neither does so within 700 ms of a key that
  did something (sent, answered, closed a menu or a dialog), nor as that key repeats.
- **What waits** (SES-6) is one line in the box, over your words, as high for one message as for five: "Next", the
  first one's words, and how many are behind it ("+2"). It says why instead when something holds them, and "Queuing…" when
  one has been on its way for 600 ms. What you send stands in it from the first frame, and short words come to it from where you wrote them,
  across, then up, as they fly to the conversation when they go in at once (none with Reduce Motion): with others before it, the line says "Queued" and its words
  until the host has it, 5 s at least, then "Next" again; also held sideways, with the connection lost, and while the queue's own
  part is still loading. Sent as the turn had ended without the page knowing, it goes from the line into the conversation, with no
  moment in neither. Pressed, the messages open over the conversation, which stays where it is, as does the box: each with its
  place's number, which with two or more is the handle it's dragged by (↑ and ↓ on it too), two lines of its words, a bolt
  that sends that one now, and Remove, 44 px each for a finger. While a turn is on the bolt's name is **Stop and send this now**, else
  **Send this now**. A message pressed comes into the box to be changed, and goes back to its place. Another session's message
  isn't yours to change; it can be sent now or removed, and the line says whose it is ("Chips padding finished its turn"). (Enter in an empty box sends the first one now.) An Enter held, or pressed twice, does one thing here: Remove takes out that one, and Undo wants an Enter of its own. The line pressed again, Escape,
  a press outside, writing on, or anything else opened from the box closes it. One that may not have arrived stays in sight above the line. The app has a card of its own over the box,
  warmed with the accent, with **Send now** in its head for the next one. What you just added is named there for a moment, also folded or with no room for the
  queue (a phone on its side, the keyboard up): a message is never in neither place.
  On the web a message moved by keys keeps the keyboard, and the rows stay in the order you gave them until the host has
  answered; which are there is always as it is now. As one comes or goes the others move: for 0.4 s a finger or a mouse presses nothing where another message stood, and the line (beside the
  chat, the row you pressed) says "Not changed: the page had just moved." The handle, which only moves, is never held.
- **Its folder is gone** (the window's `cwdGone`, there while nothing is at its `cwd`): a quiet card in the box, over your words, says so, and
  that the agent can answer, not read or change files. You can still write to it. (In the app a line over the box.)
- **A message that couldn't go** stands in the conversation as an outline, where it would have been (web, `gui/NotSent.tsx`): **Send again**,
  **Change it** (it's in the box, and no longer there) and a cross with Undo. The box is free meanwhile. While that outline is out of sight, as you read further up, the box has one line
  for it, **Not sent** and its words (or how many there are), and a press on it brings you there. In the box itself stay only an
  answer to something the session asked since or no longer asks, and one whose files weren't up yet. CON-4 has the rules.
- **Draft** kept on the host (CON-4), and whose it is as the host knows it: "Sender unknown" when it can't say, and no session writes one; "from iPhone" when it came from another
  device.
- Keeps focus on Send so the phone keyboard stays up.
- What you type right behind going to another session is in that session's message, from the first letter, and
  never in the one you left (web). Arrows, Enter and shortcuts pressed meanwhile stay with the list. A digit right
  behind a key that goes to a session with a question is for nobody, and the question has the keyboard for the next one.
- With words in the box already, what you type goes on where you were in them, or at their end if you
  weren't in that box on this page (web).

### VIEW-8 · Ended session — shipped

An ended session stays in place: its conversation (GUI) or last screen, and
**Resume** (⌘↵). Typing a message resumes it (SES-5).

It has ended when its host says so. Until a page has heard anything of its session (it's just been
started, or a link named one this device hasn't been told of) the app says nothing of how it stands: no
name, no *Ended*, no *Resume*, and the box doesn't say a message resumes it. Everywhere that names a
session names it by its uid, and opens it where it runs: a review's **Made in** and **Fixes** too.

## Side panels

One panel at a time beside the session (desktop: resizable, ⌃⌥0–7; phone: a
sheet from the session's menu). First the Inbox (VIEW-21), by its mark, and a
hairline: it is everybody's, the others are this session's. The panels you go
between are tabs by name, in one order everywhere: Diff, Files, Terminal, Preview. Stack (REV-11), Side
chat, Queue and Snapshots are in the **···** beside them, each with its
shortcut, and stand with the tabs while open; Queue does so with its count
whenever something waits. × closes the panel, and the header's panel button
opens it again where it was. The two are parted by one hairline that drags.
Agent-only panels are absent for a shell. The header is 36 px (44 for a
finger), quieter than the session's title, the open one on a neutral tint; the
names and everything under them start on one line, 16 px in. A panel with
nothing in it says so in one line at the top.

### VIEW-21 · Inbox — shipped (web on a computer or tablet, iPad, Mac)

What the other sessions need, without leaving this one (⌃⌥0): their requests, answered
in place as on the Inbox's page (ATT-2), then the Chief's card with its message box, then
the notices. The Space chosen in the sidebar is this tab's too (ATT-1). What the open session
asks stays in its conversation: the tab neither lists nor counts it, and a Chief that's open
has no card here. The tab says how many others need you; while the panel is closed its
button in the header does. Nothing opens the panel or changes its tab by itself, and the
tab you're on stays from session to session. There is no list of sessions in it (the
sidebar has that), no search, and none of it on a phone, where the Inbox is a page away.
On the iPad and Mac only the Inbox goes with you from one session to the next (any other panel closes
with its session, unless that stays in a pane); a nudge isn't shown for a request the tab has.

### VIEW-9 · Diff — shipped

Uncommitted changes of the session's checkout, per file with real line
numbers. **Click a line** to send the agent a comment anchored to that file,
line and code. The changes stand still while you write it, so it quotes the line you saw;
left half-written, it's there when you come back, on its line if that still says the same,
else in the box of the next line you open. Footer: branch · files · +/−. Shells too (not agent-only).

### VIEW-10 · Files — shipped

Browse the host from the session's folder, within `files.roots` (Go to… a
root), go up, the session folder, show hidden files, new folder; download a file, preview it (CSP sandboxed);
Download is written on every file row and in its preview, including conversation links.
Select files downloads several in one action; a device may ask to allow several downloads.
Only from a home screen on iPhone or iPad, Download prepares up to 50 MB for a separate tap
that opens the system sheet (Save to Files on iPad); everywhere else, and for larger files,
Download uses the browser's download manager. A preview keeps the file's name large with its
folder small under it, cut first; the name is said once.
With `fileArchives` 1, **Download folder** first shows the folder's file count and source size, with
an explicit choice to include `.git` and `node_modules` (left out by default). Links and special
files are never followed; a file ah can't read is left out, counted and said, while the folder
itself unreadable refuses. The ZIP64 streams with backpressure, even above 4 GB, and executable
files keep their mark. Download asks for the plan again on the press and goes on when only files
changed; a refusal is said in the sheet. The plan's revision binds the download to what was
shown (409 if it changed) for clients that send it; the page doesn't send it. A file that grew while being sent goes in at its
announced length; a replaced or shorter file may end the transfer incomplete. Each joined
machine uses its own file roots. The zip answer alone may be framed by its own page
(`SAMEORIGIN`, `frame-ancestors 'self'`), so Safari starts it; every other answer keeps
`DENY` / `frame-ancestors 'none'`.
**Upload here** from this device into any folder; **Insert** a file or folder
path into the session (as an `@mention` for agents, quoted for shells).

### VIEW-11 · Side chat — shipped

Talk about the session's change with a chat subscription (SET-6) without
touching the agent's context; the server attaches the working diff, branch and
PR. Optimistic, chained sends; history follows the conversation across
devices; past chats list. Anything worth acting on goes to the session through
the normal send path. Empty state links to Settings → Subscriptions.

### VIEW-12 · Queue — shipped

The conversation's queue (SES-6) with Send now, Edit, Cancel per row and
Cancel all. Agents only.

### VIEW-13 · Snapshots — shipped

One row per turn ("Before turn N", time, branch, files changed, Restore), the
per-session switch, and a note on how snapshots are kept (SES-22). Agents only.

### VIEW-14 · Preview — shipped

See SES-23.
