# 11 · Design system

How ah looks, as one system. This file records the system as built; the
redesign (see the end) replaces its values, not its rules.

## DS-1 · Principles

1. **Status is the loudest thing on screen.** Only *needs you* uses the
   brand colour as a fill; everything else is quiet until it changes.
2. **One thing, one look.** A session row, a status pill, an option to pick,
   a keycap, a project chip: each has exactly one component, used everywhere.
3. **Words, not terminal.** No raw screen text, tool JSON, upload paths or
   lowercase monospace labels where prose can say it. Monospace is for code,
   commands, paths and the terminal only.
4. **Native on each device.** iOS conventions on a phone (tab bar, sheets,
   large titles, swipe back), keyboard first on a desktop, the same tokens on
   both.
5. **Motion explains.** Things arrive from where they come from; nothing moves
   for decoration.

## DS-2 · Tokens — shipped

One file, `web/tokens.css`, sets every value from the design system: dark and
light, the glass, depth, type stacks, radii and motion. `styles.css`,
`site-theme.css` and `gui.css` only read it. The app's working names
(`--bg`, `--raised`, `--text`, `--accent`…) carry the values, because
Appearance → Omarchy overrides them at runtime; the design system's names
(`--ground`, `--surface-raised`, `--ink`, `--accent-fill`…) are aliases of
them for new code.

| Role | Dark | Light |
|---|---|---|
| Ground / surface / raised / sunken | `#191a25` `#202231` `#2a2c3e` `#15161f` | `#eef0f4` `#ffffff` `#f5f6f9` `#eceef3` |
| Text / text-2 / muted / faint | `#ffffff` `#c9cad3` `#a2a4b3` `#8d8fa3` | `#1c1d27` `#474a58` `#5f6272` `#686b7a` |
| Brand (marks) / accent (text) / accent-strong (fills) | `#e91e63` `#f47199` `#d81b60` | `#e91e63` `#c2185b` `#d81b60` |
| Working / done / limited / danger | `#4dd9ea` `#81d88a` `#f5b84b` `#ff8a80` | `#00737d` `#276b2b` `#8a5a00` `#c62828` |
| Agents | `--c-<agent>`: one tint each, logos are the agents' own | darker tints |
| Projects | `--project-0` to `-6`, seven, by the name (`projectTones.ts`): no pink, cyan, green or red, which mean something | the same hues, darker |
| Type | `--ui` Rubik Variable, `--mono` JetBrains Mono | bundled; no third-party fonts (CSP) |

A project's color reads at 4.5 to 1 or more on every ground a row of the Inbox has and on the page, in both of these and in every palette
(held by its test). What's worked out from a palette, so that words and the projects' names read on it, comes on the web in a
part of its own (`fittedTones.ts`), loaded once one is worn and kept on the device: the next visit opens in the colors this one had. Until it's
here a palette has its own colors.
In the web's Inbox the group that needs you stands on a request's own tone (`--ask`, on a wide page with a thin line round it) and the others on a card's, and the greys and
the colored words (at work, limited, a draft) on each are toned for it: words 4.5 to 1, an answer's line 3 to 1, in every theme.

The app icon, the PWA's theme color and the terminal's palette (sunken
ground, pink cursor) use the same values.

## DS-3 · Scales (enforced by `test/design.test.ts`)

- **Type**: 11, 12, 13, 14, 15, 16, 17, 20, 22, 24, 28 px, at most four on a
  screen, nothing people read under 12. A pointer's body is 14/20, a finger's 16.
  Page titles are 24 (28 on a phone) with the pink full stop ("Inbox."). Hierarchy
  comes from weight and ink before size. Tabular figures for counts and times;
  balanced headings.
- **Space**: 4, 8, 12, 16, 24, 32, 48 (`--space-*`). Inside a group is always
  tighter than between groups. Titles, headings, cards and a row's words share
  one text edge.
- **Measure**: prose about 740 px (`--measure-prose`), lists, settings and forms
  920 px (`--measure-list`). A page with a second pane sets its own
  `--page-measure`. A wider window gets air, not longer lines.
- **Weight**: 400 to read, 600 for headings, what's new and what asks, 700 for a page's title.
  500 is a button's word only: in Rubik it looks like 600, so it never means "less than bold".
- **Radius**: on the web, by what a thing is (`--corner-*` in `tokens.css`, the only place with
  numbers): a card that waits on you 16 (20 under a finger), a sheet 20, the message box and a group of the Inbox 24, a menu
  14 with rows of 10, an answer 14 however many lines it has, a field, code and anything else on its own ground 12, a button and a row 10
  (a capsule and 14 under a finger), what stands in a line of text 4, a picture a quarter of its
  size, a pane and a diff 0. Segmented controls and state labels are capsules. Concentric corners come from
  padding, not new radii.
- **Layers**: on the web, what stands over the page takes a `--layer-*` (`tokens.css`, the only
  place with the numbers, from the tab bar up to the key hints); a scrim is one under its panel.
  Parts of one component order themselves with plain numbers under 10.
- **Targets**: no control under 28 px for a pointer or 32 for a finger (smoke test on
  desktop, iPad, iPhone); 44 pt for a finger: a control drawn smaller answers across 44, or as far as its neighbour, the room between them shared. `--control` (32 / 44) is a control's height,
  `--row` (36 / 60) a list row's: by the pointer, not the window's width.
- **Case**: sentence case. No ALL CAPS and no underlined headings.

## DS-4 · Material

- **Frame**: a desktop window runs edge to edge: the sidebar on the ground colour,
  one hairline, the page on the surface: every page, a conversation, New session and
  their headers alike, so opening a session never changes the ground (`--canvas`). On a
  phone lists stand on the ground colour, and what you read or write (a
  conversation, a note, New session) on the surface with its header, strip and box, one tone
  from the status bar to the home indicator: going in changes the ground. A light palette whose
  surface is darker than its background reads on the background: reading never gets darker. Sheets are the
  surface too.
- **One look for every conversation**, on the web, iPhone, iPad and Mac: the theme's own ground and one color for your messages, whatever the
  project, in every theme, dark and light. A project's color is for its small name in lists, nowhere else (`projectColor.ts`; the app
  holds the same rule, `ProjectColor`, and paints nothing with it yet). Graphite's seven are greys, each still read at 4.5.
- **Graphite's light page is near white** (#f7f7f7), also where the Inbox, Review and Search stand on cards: a hairline round
  each card bounds it, where other light palettes have a deeper page under their cards.
- **A palette with two sides** (Graphite: white and clean greys, and its inverse) is one entry in the picker and follows the
  device's light or dark look, live and from the first paint, as ah's own does; its terminal follows too. Where a theme's
  accent is a grey, data in its charts is a grey as well (3:1 or more on the surface), and the logo's arrow takes the
  accent's ink wherever white doesn't read.
- **On a conversation.** Your bubble (1.13:1 in light, 1.22 in dark), inline
  code (1.10), code blocks and another session's card (1.06) stand out on it at least that much,
  and never less than they did on the ground, in every palette (`readingTones.ts`; the app's `ReadingTones`, DS-15). A link's
  words are the theme's accent, moved toward the text's colour only as far as 4.5:1 needs on what they stand on:
  the page, your bubble, a card, a request, an opened step, and in Review a comment's box and a fold in a pull request's
  words, where it goes 52% of the way at most, so it still looks like a link (`linkTone`). A link that's code has code's edge, not its
  fill, so it stands on that same ground. A chip (an
  @file, a session, a pull request) is filled with 12% of the accent, or less, in whole percent down to 2, as far as its words need to
  read at 4.5:1 on what it stands on, as painted (a tint this faint can be a whole step of colour off), the box you type in too; only where 2% is still too much do the words move, as a
  link's do (`chipTone`). Its outline is 40% of the accent everywhere, and all of it under the pointer. Grey
  words are the theme's own grey, moved toward the text's colour only as far as 4.5:1 needs on the background and on the
  surface alike, and in your bubble, a card, a request and an opened step for each of them (`greyTone`): in most palettes
  that grey is a comment's, too faint for a time or a label. What an empty message box says reads at 4.5:1 on that box,
  the caret in it or not (`--read-box-hint`); so do the Mac's, measured on the box's glass, and its search field's. On the web a green and a red (`--done`, `--danger`) are the theme's own, darker in
  a light theme and lighter in a dark one only as far as 4.5:1 needs on the background, the surface and a request, so the hue
  stays; words on a tint of the same colour have a tone of their own for it (`-tinted`). A
  terminal keeps its theme's. No gutters round rounded panels. Raised
  surfaces are for decisions, inputs and what floats.
- **In the app** the greys in your message, a table's headings among them, read at 4.5:1 on it. A quote in the box you write
  in is a step off the box, lighter in dark.
- **Two levels on a page**: the page, and what asks you something or takes your words. A
  request is raised on a card of its own (DS-11); a field has its border. All else is
  on the page itself: a finding, a claim, a job and a pull request are rows between
  hairlines, a recommendation is a line and its button, code is one ground with square
  bands and no card round a file. Weight says what's new or asks: an ordinary title is
  regular.
- **Glass** for floating chrome (the sidebar slid over a page, tab bar, bar buttons, nav
  capsules, menus): translucent `--glass-fill`, live `--glass-blur`,
  `--glass-depth` for thin inset edges before the elevation shadow (both at once:
  `--glass-elev-0`, `-1`, `-2`). Never
  paint a rim gradient under a translucent fill: `border-box` also covers
  the interior. Panels and sheets use denser translucent fills, with stronger
  secondary ink. The sidebar filters a backing pseudo-element so its fixed
  menus still use the viewport. Pressed glass
  swells (1.08) and springs back. Never put a view-transition-name, filter,
  opacity or mask on a glass element's ancestor (it stops the blur).
- **In the app, what floats over content is the system's glass** on iPhone and iPad: toasts, nudges,
  notices, dictation's cues, the terminal's state, the maximized pane's badge (`floats(in:)`). An
  error leads with its glyph.
- **That glass always has a ground of ours** on iPhone and iPad (`ahGlass`, `ahGlassButton`): the raised
  tone (light: the surface) with a 1 pt edge (softer on option chips and suggestions), stronger with
  Increase Contrast, or the fill of a prominent button. So the composer, its chips, a page's floating buttons and the notices keep their
  shape if the glass isn't drawn, and nothing scrolled under them reads through. No other line or
  shadow is drawn around them. Buttons in the system's bar at the top keep the system's glass.
  Each piece is glass of its own, never in a shared `GlassEffectContainer`: a menu's button in one
  loses the choices that lie over it.
- **The page fades out under a pull request's buttons** on iPhone and iPad (the system's soft scroll
  edge), so no line of it reads between them.
- **A small card that points at something stands apart from what's behind it** (the app: a pull request's, `FloatTones`), in
  every theme: in dark its tone is 1.3:1 or more off the page, a raised thing and your message; in light it's the theme's lightest.
  One line goes round it and its arrow, 1.6:1 or more off any of those (3 with Increase Contrast), with a wide soft shadow
  under it. Its words read at 4.5:1 on it, its button's line at 3:1. A Mac draws the shape, line and shadow of a popover itself: there
  the card has the dark tone, or in light the raised one, since the lightest is the page's own.
- **Elevation**: two steps (`--elev-1` menus, popovers, toasts; `--elev-2`
  dialogs); one scrim.
- Reduce Transparency / Increase Contrast: glass turns solid.
- **A phone's tab bar has a ground of ours under the system's glass** (`PhoneTabBarController`): the
  tabs' capsule and Search's circle each stand on the raised tone (light: the surface) with a 1 pt
  edge, stronger with Increase Contrast. It's solid, so nothing scrolled under the bar reads through
  it, and the bar keeps its shape if the glass isn't drawn. The platters are found by place and
  shape; a bar built another way is left as the system draws it, and the log says so.

## DS-5 · Motion

One curve (`--ease`), two durations (120 ms state, 200 ms arrival). The browser's own curves
go by what they're for: `--ease-fade` (a color changing in place), `--ease-settle` (arrives and
dies down), `--ease-breathe` (back and forth). A transition names what it changes, never `all`. Views
arrive from where they are (down/up the sidebar, iOS push/pop, workspaces
sideways); one gliding selection per list (Glide); rows FLIP between sections;
what opens grows out of its button; sheets rise; toasts rise and sink. Reduced
motion leaves a 1 ms scrim fade, and what opens fades in, in 120 ms.

**What opens is one shape** (`.opens` in `styles.css`): it grows out of what you pressed, a menu, a popover, what
stands on the message box, a pull request's card, the reactions. Its ground goes from the button's size to its own on one spring
(`--spring-open`: response 0.30, damping 0.78, at rest after about 340 ms), 2 % past its place and back, with its corners round all
the way. What's in it is uncovered by that edge and stands still: no scale, no slide, no cross-fade. Its lines take a key and a
press from the first moment, uncovered or not, and what's under it takes none. On the message box there is never a gap.
Only opening moves. What closes is gone at once, even while it's still growing.

**An answer never moves under a press.** It lights up instead, from where the pointer came down (its middle for a key), in
400 ms, under its words and inside its edge, which keeps its 3:1. The light is the fill an answer has while it's held down and goes
no further than that, so its words read on it as they do then (4:1 or more for that moment). A finger's comes once it has
rested there for 80 ms or is lifted, and goes out if it scrolls. A press that gives no answer (the second of two, a key held
down) lights none. Every other button gives a little: 97 %, and springs back.

**A menu's current line** is a shade off the menu, for the pointer and for a key alike; no ring stands round the menu. With Increase
Contrast, and in the system's own colors, a key's has an edge of 2 px in the text's color too.

**What arrives late moves nothing.** On the web a part still being read has its room from the first
paint, so what stands under it is where it stays: the height it had last on this device (`useRoom`
in `web/states.tsx`; a number, nothing of what it says), or a usual one the first time. A
placeholder comes after a beat, inside that room, and never adds to it.

**On a computer what takes you somewhere takes 90 ms** (`--dur-go`): the command palette with its
levels and Search or jump, coming and going, a page's change from the old one to the new with the
sidebar's highlight, the side panel. A computer is a mouse or a trackpad and room (`onComputer` in
`web/motion.ts`). A phone and an iPad keep theirs, what a finger drags keeps the finger's speed, a
highlight whose own row moves keeps the list's time, and Reduce Motion is as it was.

A page that is changing still takes your press: one on what stands through the change (the sidebar, a
phone's tabs, Back) ends it there and goes where it was aimed, and you're on what you pressed last. The
second of a double tap reaches nothing on the next page, with the change shown or not; on a control that's
still there under it, it's pressed again.

On an iPhone and an iPad **what opens grows out of what you pressed** (`Opening`): the settings, the suggestions and
dictation's card out from behind the message box, the reactions from the start of the block they're for, uncovered by their
own edge. The spring goes 2 % past and is there in about 340 ms; closing takes 260 ms and never goes past. Pressed
again midway it turns round from where it is, with its speed. With Reduce Motion it fades in place, 120 ms. The
conversation itself never moves for it.

In the app, Reduce Motion takes the spring, the slide and the animated scroll
away: what changes is there at once, and what comes or goes may fade. Every such
move in SwiftUI says `.moves(…)` or asks for the setting itself (a static check). A button in the
message box's corner, or a row others close up behind, says `.comes(…)`: it fades in, and is gone at once.

## DS-6 · Components (as built)

The parts every page is made of, one component each:

- **Page header** (`PageHead`): the title, what can be done here at its end, and a
  line under it only for something that changes. What a page is for belongs in its
  empty state.
- **Section heading** (`SectionLabel`): 13 px, semibold, quiet, no colour. The rows
  carry the state.
- **New button** (`NewButton`): the same quiet raised button with a plus on every
  page, its shortcut in the tooltip; a round plus on a phone.
- **Status mark** (`StatusMark`): one per session per row, at the row's end. Idle:
  nothing. Working: the moving cyan ring and the time. Finished and unseen: a green
  dot and a bolder title. Needs you: the filled pink pill; in a
  sidebar without room for it and the title, a round pink "?" with the same name, because a title
  is never cut for its label. Limited and offline (its
  machine can't be reached; the row is dimmed): a quiet word. Uncommitted changes are said where they can be acted on, not as a dot.
- **Focus**: one ring, 2 px in the page's ink and 2 px clear, on the thing itself; inside its
  edge where something clips it. Never pink, never round a whole card. A click leaves none: a
  text box then has its caret, and is ringed only when Tab brought the keyboard. In an open
  menu and a list you type into, the lit row is where the keyboard is.
- **List row** (`ListRow`): one line and actions on hover or focus for a pointer; two
  lines and a ··· for a finger. A note's title and a job's name have two lines there. Selected is a neutral tint.
- **Tooltip** (`tooltip.ts`): above its control; beside it in a column (the sidebar,
  Settings' sections), so it never covers a neighbour. Not for the control you just
  pressed, until the pointer leaves it. Approve, Deny and Reply on a request have none: it lay on the command they're about.
- **The same words never stack** (in the app): a toast said again while it's up stays, and its time starts over; one
  with an undo is its own.
- **A word on the button** (web, `useBriefly.ts`): "Copied" stands in Copy's place for a second or two. Pressed
  again, its time starts over, and the button is as wide as its longer word all along.
- **Toast** (`toast.tsx`) and **nudge** (`Nudges.tsx`): in a window with a sidebar, 320 px
  wide in the bottom corner, above the composer, its queue or any page action there (`corner.ts`); on
  a phone, under the header. A toast goes under a session's bar, or the bar a page's title settles
  into, but not onto a waiting request; under a title that scrolls away only where there's nothing
  to press, else at the very top, as over a dialog. It holds still while the page scrolls.
  In a low window neither lies over the card of a terminal's request: it goes up over the header.
  A word goes after 4 s, an Undo after 6, a failure after 10; a nudge that a session needs you
  stays until it doesn't. None for the session on screen, nor, on iPhone and iPad, for a request
  while the Inbox's top is in front, which has it under Needs you.
- **Nudges are one stack** (web and app): two or three take one card's room. In front stands what needs you before
  what's finished, then the newest; a finished one never pushes out one that needs you. More than three are
  three cards still, and all are counted (*5 finished*). Under its name is what's there in words, each with its glyph
  (*1 needs you · 2 finished*), and past it the others' edges, 9 px each and off their ground. The cards are solid:
  nothing under them shows through. *Open* has the accent on what needs you and is outlined on what's finished (its
  edge 3:1, its word 4.5:1, in every palette); in a stack the front card decides.
  - **A worker's finish isn't told** while its supervisor is there: it's the supervisor's to hear. No card, not counted,
    nothing said, as your devices aren't alerted either (its alerts are muted, as a supervised worker's are from the
    start). Its dot, its row and the Inbox are as ever, and that it needs you is told as any session's. With the
    supervisor gone, or its alerts unmuted, it's told again.
  - **It fans out** at a tap, with the mouse on it and, on the web, with the keyboard in it. The front card stays where
    it is and the others slide out below it, or above it in a window's bottom corner, each with its own Open and ×.
    Where there's no room the list scrolls. One that comes meanwhile joins at the end and moves none.
    Those past the third are a quiet line after the last card, *2 more in the Inbox*: a press opens the Inbox, and the
    stack goes. When a card is put away, the next of them takes the end.
  - **It folds** as the mouse or the keyboard leaves, on Escape and on a tap elsewhere. That key and that tap do nothing
    else: no agent is stopped, and a request's Yes under the finger isn't pressed. As they start to fold, the
    page has its touches again; an answer that lay under them takes a press
    once they have faded and 0.4 s more.
  - **Folded, × and a swipe put away the whole stack**, every one it counts; everything is in the Inbox still. What came
    less than 0.4 s before the press stays: it isn't what was put away.
  - Finished ones go together, 4 s after the last one came (6 on iPhone and iPad), and not while it's fanned out, under a
    mouse or a finger, or with the keyboard in it.
  - For 0.4 s after a card takes another's place a press on its Open does nothing: it was meant for the one before.
- **Undo is only for what's gone, or can't be made again with one press.** Putting a nudge away or pinning a session
  has none, and says nothing either: you see it.
- **Undo after a delete** (the web, `offerUndo` in `ask.tsx`): a finding, a Space's task or a queued message goes at
  once, with no question, and a toast offers Undo for six seconds. The host has deleted it by then, so a
  page closed or a connection lost leaves it deleted; Undo asks the host for the same one back, by its
  own id, where it stood. A host too old for that deletes as before, and nothing offers Undo. Deleted from the keyboard, the focus goes to Undo, and it waits there.
  A message that had left the queue by then says so, with no Undo, and Edit leaves your box alone.
- **A request that fails never takes your words with it** (the web): a dialog or box you typed in stays
  open until what it asked for is done. A failure is one line in it, above its buttons (*Couldn't pin
  it*, and why), and the same button tries again. For one line of text that's `askText`'s `save`
  and `failed` (`ask.tsx`), which it can't be called without. Put away while it was still going, a
  failure is a toast. A failure the host never answered, or answered 500 and above, offers **Copy
  details** on that toast (inside **Details** where the reason is long): a small block of what, when
  in UTC, the host's code and the page's commit, never the host's words, a name, or a path, safe to
  paste into a public issue; a refusal with a reason explains itself and has none.
- **Menu** (`AhMenu`): lines up with what opened it (a title's with its start, a row's
  ··· with its end), near solid, the current item a neutral tint, what can't be undone
  last and after a line. About ten entries at most, the usual ones first; a button right
  beside the menu isn't repeated in it. Sentence case.
- **Palette and switcher**: one shell. Commands are one line; what the current one does is
  said once, in the footer. The path shows only inside a category.

The rest: buttons (primary pink, secondary outline, ghost, danger, icon, glass circle),
segmented control (capsule, lens thumb, slide to choose), chips, status pill
(the UI face, a capsule, one tint per status; only *needs you* filled), tags
(agent, model, project: names in the UI face), status dot, keycap, agent mark,
session row (one line, `sessionLine.tsx`), the ask summary and option rows
(`AskSummary`, OptionList), panel tabs (icons, the open one named), setting
chips (a quiet name and the value), fields (words by default, `.mono` for
paths, commands and keys), the info note (`.note`), cards
(`sec-card`), the ask card / panel, tool row, widget set, composer, menu /
action sheet, dialog / sheet, toast, empty state, large title, tab bar, side
panel tabs.

How the web draws some of them:

- **Buttons**: pink fill is for the one answer. One that can't be pressed yet is grey, under the
  pointer too, never a faded pink. A phone's buttons carry no keycaps.
- **Switches**: on is the text's colour, not pink: a page of settings isn't a page of alerts.
- **Sheets**: on a phone a sheet's title is in its bar, beside its close button, and nowhere
  else. A dialog that gives `SheetBar` no title has its own heading shown there.
- **Menus**: drawn on the page, or inside the dialog their button is in (a modal dialog leaves
  nothing outside it to press). The press that closes a menu, with a mouse, a finger or a pen,
  does nothing else: not what it lands on, nor the focus. A finger that goes on to scroll scrolls.
- **Forms**: a dialog's form stacks its fields. A field with its button beside it, inside a
  dialog, is an `.inline-form` and stays a row.

## DS-7 · Voice

Sentence case everywhere (tabs and buttons included). Say what will happen
("Restarts this session with it"), not what the code does. Plurals are right
("1 conversation"). Errors say what happened and what ah does next. Touch
devices never name keys.

## DS-8 · Redesign (October 2026)

The full system is redesigned in Claude Design as one cohesive, functional,
premium look:

- **Design system "ah"** — https://claude.ai/artifact/2T5PJyjouhLem3Gmh6JFtz:
  one token set for both themes (contrast-checked), Rubik and JetBrains Mono,
  the icon set, the agents' marks, the app icon in the brand colors, and 28
  components (`ah-` classes in one stylesheet) that settle the audit's design
  findings: one SessionRow, one AskCard, one OptionList, one ToolRow, one
  session Menu, Notice, styled Fields, PanelTabs that always fit.
- **Redesign canvas** — https://claude.ai/artifact/XKVpwYoyvXQ8299qmPE4Sx:
  every screen built from those components: 12 desktop screens (Inbox,
  session needing you with Diff, working with a queue, terminal with the ask
  bar, split workspace, palette, switcher, New session, Fork, History, Search,
  Settings), 7 phone screens (Inbox, session, action sheet, Sessions, New
  session, History, Settings), and the light theme.

The design system is the source for DS-2 to DS-6; implementing it replaces
`styles.css` + `site-theme.css` with one token file (A-17).

## DS-9 · Right-to-left text — shipped

Hebrew, Arabic, Persian and every other right-to-left script read as they are
written, in what people and agents write; the chrome keeps its own direction.

- **A block's direction is its first strong letter's** (Unicode P2/P3, HTML's
  `dir="auto"`): every paragraph, heading, list (and each item), quote and
  table of a message, yours or an agent's. A right-to-left block is
  right-aligned, its list markers and its quote's bar on the right, its table's
  first column on the right. An English block under it stays left.
- **Inline code and links are runs of their own**, isolated in their own
  direction, and never decide their sentence's: "`npm test` מריץ את הבדיקות" is
  a Hebrew sentence. Chips (files, sessions, pull requests, reviews) the same.
- **Code is left to right**, its Hebrew or Arabic strings and comments read in
  place. A fence without a language (or `text`) that starts in a right-to-left
  script is prose, and reads right to left. Copy and Run stay at its right.
- **A question an agent asks** starts on its own words' side, and so does each of
  its answers; their marks and keys stay on the app's.
- **The composer writes line by line**: each line of the box (and of every
  text field) in its own direction and alignment as it's typed, the chips' layer
  with it; a quote card of right-to-left words has its bar and words on the right.
  The caret stands where the next letter goes, at a right-to-left line's left end:
  the box's `dir` follows the line the caret is in (`web/caretDir.ts`; Safari
  places it by the box's direction, not the line's).
- Session titles, the questions an agent asks and their options, and the
  previews that quote a message (the rail, a folded reasoning, another
  session's message) are isolated in their own direction.

Web: `web/bidi.ts` (`test/bidi.test.ts`, `test/ui/rtl.test.ts`).
App: `Sources/Markdown/TextDirection.swift` (`Tests/Core/TextDirectionTests.swift`), the
same rules in the transcript's text (`SelectableProse`, `ContentViews`), your bubbles, the
chips and the composer (`ComposerView`); `/rtl` in the demo agent draws them all.

## DS-10 · The app's lists: one mark each — shipped

iPhone, iPad and Mac draw every session row, wherever it is, from `SessionRowView` and
`StatusMark` (`apps/ios/Sources/Platform/Style.swift`):

- **One mark a row, at its end, and never a place.** How a session stands moves no row and changes no row's height. Needs you:
  the words, in pink, first on the row's second line, where its question would be: its card over the list asks that (a search,
  which has no card, says the question and has the words at the row's end, as the sidebar does). Working: a small turning cyan
  ring and how long, in minutes: no list has running seconds. Finished and not yet seen: a green dot and a bolder name.
  Stopped on a limit: the limit's own words, once, in the limit's color. Idle: no mark. **What the heading over a row says, its
  mark doesn't**: with the count of the working ones pressed, their rows have their time alone, in grey, and the finished ones
  no dot (`StatusWord.isSaid`); one that differs keeps its mark, and VoiceOver says every row's. The ring becomes the dot in
  140 ms where it stood; Reduce Motion fades it.
- **No idle, in words either**: a session's subtitle, menus and the palette say what it's doing
  only when it's doing something. VoiceOver still says every row's state, and "idle" still finds
  a session in the palette.
- **The sidebar's rows are one line**, the name and the mark; what was last said is in the Inbox.
  Under a Space's name, rows don't say the Space again. Messages queued read "2 queued".
- **Section headings** on a page are 13 pt, semibold, quiet and in sentence case, with a faint count.
  Over the Inbox's cards they're 15 pt in the text's own color (DS-12). In a form or a sheet's list on
  iPhone and iPad they're the system's own, in the theme's grey.
- **The line by the Inbox's title** says only what the sections under it don't: "Nothing needs
  you.", and hosts that are offline.

## DS-11 · What needs you: one open, the rest in line — shipped

- **One request is open**: a card with its answers. The first
  to come in, or the one you tap; it stays open while others come and go, and once it's answered
  the next takes its place, unless, on iPhone and iPad, the same session asks again within three seconds and you've
  opened nothing else: then it has its place back. The others are rows: who asks, what in one line, and
  since when. A worker's request names its Chief too, before its project: "Release desk · orbit-web". A review alert is a row that opens its page.
- **What's over the open one stands still** (the app, `StandingOrder`): while its card is in sight, a request that comes
  goes under it, whatever the list's order, and one that ends over it leaves its room: its row stays, faded, and
  can't be tapped. So do the lines over the list (offline, an older host): one that comes stands under the
  requests, one that goes leaves its height. The heading's count is right all along. The list's own order is
  back once you answer, open another, scroll the card off or leave the Inbox; on a Mac it's held as long
  as the Inbox is on screen, wherever the pointer is, and the one that's open stays that one until it ends.
- **The card** (`decisionCard()`): one column, 16 pt inside, 20 pt corners on touch and 16 on the
  Mac, as tall as what it says. The keyboard's place is a ring on the answer it's at (2 pt
  in the text's color, 2 clear), and only once an arrow is pressed: never one around the card.
- **Its words**: what it wants, or the question, is semibold in the text's color, after a round "?" in
  the accent, the mark that means "needs you"; the answers are
  regular, their descriptions 13 pt and quieter. The accent is that mark's and the filled answer's alone:
  never the card's ground, which would read as an error. All its words read at 4.5:1 or more, the time too.
- **Its ground** (the app: `RequestTones`): a card like a list's own, in the Inbox, in a session and over the
  terminal. Among a phone's cards it's one of them; anywhere else a line goes round it (1.36:1, and 3:1 with Increase
  Contrast), because a light conversation is as white as the card. In a phone's dark conversation the card is lifted, to stand as far off that
  ground as a list's card off its own (1.22:1). The web's: below.
- **Over the terminal the card** takes at most two thirds of the room: each row it takes is one less for the agent's
  own window, which the host reads the request off. Its answers are held at its foot; what it asks scrolls over them,
  from the first line, and goes out where it's cut. Where the heading and the command's first line don't fit over the
  answers (a phone on its side), all of it scrolls, from the top: never an answer to something unread. Its words stop
  growing at an ordinary text size (`xxxLarge`, `xLarge` with three answers or more), as the terminal's don't grow at
  all; the conversation has them at full size. A request that isn't whole says "Read it above", without a way to the terminal.
- **The command is a band**, set into the card from edge to edge (at least 1.14:1, as deep in a
  conversation as in the Inbox), its words on the line of the words around it: no box in a box, so only the answers look like
  something to press.
- **A control looks like what it does.** Circles and squares, at the left, only where you pick
  first and answer after. A permission's answers act at once, so they're buttons: "Yes" is the one
  filled, right under the command it runs, and never one that grants more than this once: a
  capsule under a finger, a button under a pointer, as wide as the others.
- **Every answer looks like a button**, by a fill and an edge. On the web the fill in dark is 10% of the text's color over the card (1.15:1 or more in
  every palette), 14 under the pointer, 18 pressed; in light it's the card's own ground, so the edge alone draws it, 5 under the pointer and 12 pressed; its words and what says more under them at 4.5:1 or more (4 for the moment of a press), and the edge 3:1 or more against the card in every palette and room (`--ask-edge`), since a fill
  that faint is gone in the sun and to weak eyes. In a reply both are worked out for the conversation's ground (`--read-edge`; the fill 1.14:1 or more in dark, none in light).
  The filled one has an edge of its own color, a step further off the card where the fill alone stands nearer than 3:1 (`--ask-lead-edge`: ah's own dark), and
  the one that's in the box its own. Corners of 14 on one line or five; the keyboard's ring is 2 px outside the edge.
  Held down, by a finger, a mouse or a key, only its fill gets stronger: it never moves, shrinks or fades. In the app each has an edge of at least 3:1 against the card in every palette,
  on the card's own ground, and the filled one a line of its own color where its fill alone stands nearer than that. The edge is
  stronger with Increase Contrast; its words start 16 in. Approve and Deny, and a job's Go Ahead and Stop Here, are equally wide on every device. A question's options are
  alike: none is filled. On one line it's a capsule under a finger; wrapped or with a description, a
  block with 14 pt corners. 8 apart, as wide as a phone's card, else a column of 480 at most. Pressed,
  it sinks towards the card, its words as readable as before (4.5:1); picked, before you submit, its mark is filled and its edge stronger. "Or in your
  own words" has the same height, corner and edge, and Answer beside it once there's something to send.
  Its hint is whole at every text size, on more lines where it needs them.
- **A way out isn't an answer**: *Dismiss* and *More ways to answer* are words without a ground,
  smaller, quieter and further off.
- **`Backticks` are code**: in a question's title, its text and its answers, waiting or answered, never drawn as ticks. What stands between
  two fences is a block on lines of its own, without the fences and their language.
- **An address opens**: in a question's title and text, a go-ahead's words, a notice and an agent's own question,
  `http` and `https` alone. It's shown as itself, never under other words: the host whole and first
  (after any `user@`; another alphabet's as `xn--…`), then the path, 40 signs together, and "…" for the
  rest, a query and a `#` part included. A sentence's closing `. , ; : ! ? … ) ]` and quotes aren't its own; a bracket
  that opens inside it is. A tap on it opens the page and does nothing else. It breaks over lines and
  isn't cut there, nor by "Show All". Not in a command, code, an answer or a row, whose own tap does something else.
- **Heights**: 48 pt under a finger; under a pointer 36, or 48 with a description. Their keys show at
  the end only with a keyboard.
- **One way to the rest**: talking it over and the terminal are under *More ways to answer*, a small
  line with a finger's reach; the reach goes into the card's own room, not on top of it.
- **A question isn't introduced**: no "Asked you" or "Waiting for you" over it; it is the title, said once.
  Asked in more than one sentence, the last is the title and what leads up to it is under it, whole.
- **What a yes allows is read before the answers**: what the agent's screen says besides its question is under it,
  small and whole, in the Inbox as in the conversation.
- **While an answer is sent** it keeps its look, with a spinner; the others step back to 40 %.
- **One count.** The Inbox's tab, the iPad and Mac sidebar and the "Needs you" heading count the
  same things (`HubStore.needsYou`), job decisions and cut-off sessions included.
- **A key answers only what you could have read** (iPhone, iPad and Mac; the card, the empty message
  box and Approve/Deny's own keys): it must go down at least half a second after the request came
  up. One held from before, or repeating, answers nothing until it's let go; one whose release was never heard
  (Command held, or two seconds without repeating) is a new press. No answer has the
  keyboard's cursor until an arrow puts it there, and each request starts without one.
- **One tap, one answer**: for its first 0.4 s (0.6 on the Mac) a card takes no tap, nor when its request becomes
  another one, so the second tap of two never answers what has just come up. A card that has stood
  answers at once. (Keys: half a second, and never one that was down before.) In the app one that comes in over a list while
  you look at it takes no finger or click for 0.75 s, as long as the list's rows take none: its Yes comes where a row was, and
  the finger was going for that. Keys and VoiceOver answer it as any other. In the app the moment starts when
  the card is on screen, and a finger, a click or a key counts from when it came down, however late a busy app
  hears of it. **The button itself asks**, as it's pressed and before anything is felt, shown or sent
  (`AnswerDoor`): what lies over the answers can be passed by, as the system looks once for what's under a
  finger, and an answer that comes there afterwards still gets its lift. So does every answer of a request, whatever gives it:
  a card's in the Inbox, a conversation or over the terminal, a question's Answer, a sign-in's Send, a job's
  decision, Restore and Dismiss, and the confirming Merge and Move, whose list may have changed (then a second).
  A press on a request its card hasn't shown yet is held too, and starts that one's moment.
  VoiceOver, Switch Control and Voice Control press without a finger: that press counts as coming now, so the
  first moment is all it ever waits.
  **What the same session asks next after your answer stands for a whole second first** (`YourAnswers`, the web's `nextAfterYours`),
  for a finger, a click and a key, in the Inbox, the conversation and over the terminal: it comes up under the finger that has just
  answered. A question an agent puts to you itself counts as its session's. It goes by the request's name, whichever is heard of
  first, the host's reply or the next request, and also when the card went in between, then for 5 s after your answer. The next part of the
  same question is none, and an answer that was refused or lost leaves its own request free. Nothing shows for it. An alert's and a Live Activity's Approve names its request to the host instead.
- **A key or a typed number answers only the request in sight** (`AskSight`; iPhone, iPad and Mac): Approve and Deny
  by their keys, the menu or the palette, a key in the empty message box or on the card, and a number sent as a message.
  In sight is the beginning of its command, or of its question without one, clear of the bars. Out of sight, or with its yes left
  out (04), nothing is answered: the card comes into sight at its beginning, from another page with its session, and over the
  terminal also one that was put aside. The next press, once it has stood there for a moment, answers. A number stays in the
  box meanwhile, as does one written for the request before, and says "Read what it asks now, then send your answer."
  It's sent with the name of its request, so a host that reads it (`answerOnce` 2) refuses it for another one (13); so is a reply to an
  alert. A Shortcut sends no such number: nobody sees there what it would answer. **What's typed into the terminal
  itself stays raw**, its key bar too: there a key goes to the agent as it's pressed, and what it answers is on the
  terminal's own screen.
- **Not sure how it went** (Jobs; each run says why): Send Again and Leave It ask the door too, and wait a moment as one of the runs beside them goes.
- **On the web the card is neutral** (`--ask`, `readingTones.ts`), one tone a theme wherever it stands: a step off
  the lighter of the background and the surface, 1.21:1 toward the text's color in dark, 1.13 toward white in
  light and no further than white. A thin line says it's a card, but not on a phone's Inbox, where its
  tone does. The accent is on a small round "?" before what it asks, one a card, and on the filled answer. The
  command is a band from edge to edge (1.15:1 or more on the card), no box in it and no outline, its words on the
  card's text edge. Every other answer has its fill and an edge of 3:1 (4.5 with Increase
  Contrast). A request's answers are equally wide, the filled one too. Approve and Deny, or Go ahead and Stop here, share a
  phone's width evenly; on a wide screen they're the two halves of the 480 px column a picker's answers are. Words on the card and the band read at 4.5:1, the greys too.
- **A filled button has its own ink**, not that of the words around it: 4.5:1 on its fill in every theme, which goes away from the ink as far as that takes.
  One that can't be pressed now is neutral, and its words can still be read (3:1). Every filled button in a
  page is this one (`ahFilled`; a static check holds it), and the other answers beside it are `ahQuiet`: the
  same height and corners. A toolbar's is the system's glass, which picks its own ink.

## DS-12 · The app's Inbox: what wants attention — shipped

- **Needs you, Held up, Working, Finished, then "6 quiet"**, the Mac's groups: *Held up* is a
  session at its plan's limit, or with messages that weren't sent or wait in it at rest; *Finished*
  hasn't been seen since. The quiet ones are one row, opened by a tap. It starts closed beside a
  sidebar, which lists them anyway, and open where there's none (a phone, an iPad with its sidebar
  hidden).
- **A request that waits its turn is as findable as the open one**: a 64 pt row
  right under the open card, on a card of the Inbox's own, its mark in pink when no agent's mark says who asks, and a chevron.
- **One text edge** (iPad): the title, the headings and every row's name start on one line, 52 pt
  into the list; marks hang to its left (16 in, 24 wide, 20 on a phone, 12 to the words). A phone's title and
  headings stand over the marks. In the open request, what it asks and every answer start under its
  name, "Yes" too, 16 further in than the names around it: its card stands on the page's margin, 16 from the pane's
  edges. On a phone they have the card's whole width, all on its margin. A session's row is 64 pt with one line under its name; what's
  only running never takes more room than what's new.
- **Another device's session** is marked on its own row, a small device and "From iPad"; opening
  it goes on from there. No banner over the list.
- **A group is a card** (a phone, a narrow window: where the Inbox lies on the ground). 16 pt from the
  edge, 20 pt corners, its words 16 in; no border, no shadow. Its name stands over it at 15 pt, semibold, in the
  text's color, 24 from the card before and 8 from its own. Hairlines stand only between two rows of a
  card, from the names on. The rows fade out under the tab bar.
- **A card is one shape at every frame** (`CardGrounds`): one ground behind its rows, never a piece per
  row. When rows come or go it takes its new size on the list's own animation, four round corners all the
  way, and cuts them off at its edge. Their words may fade, its ground doesn't. With Reduce Motion it's
  there at once.
- **A swipe stays on its card**: the section itself has the card's margins (`cardSection()`), so the actions stand
  on the card, as far from its edge as in the system's own inset lists, and the row's words end at the edge: a
  piece of the page lies over what's left of them beside it.
- **The card's tone is found, not picked** (`CardTones`): 1.22:1 from the page in a dark palette, white on
  at least 1.13:1 in a light one, whose page goes a little deeper where white has less than that to stand on. A
  row's second line reads at 6:1 on it. All sixteen built-in palettes and a host's own theme come out of the same
  rule. With Increase Contrast the card has an edge and its hairlines are that strong, 3:1.
- **No row goes through another** (the app's sidebar, one close line each): when the order changes, the rows are at their new
  places at once. Sliding there, one was read through the names it passed, and one was seen to stay on another's place for
  minutes. A moment after what moves the rows (their order, workers or a project opened or folded, a banner, turning the iPad), and as
  the app comes back, a row that stays anywhere but in its place is put there; one on its way is left to arrive.
- **A Chief and its workers are one card, their own**: the Chief, right under it a 44 pt line ("19 workers · 5
  working · 2 finished"; in the sidebar, where no card leads there, "19 workers · 1 needs you" in their place while one of them waits), and opened, all of its workers in the order they were opened, 60 pt each, moved in to the Chief's
  words with a smaller mark. They're closed until you open them, and stay as you leave them on this device. Opened, the line
  says only how many: the rows say the rest. A Chief has its card without workers too, so none splits off as
  its first one starts; the sessions between two such cards share one, 8 pt from each. One you pinned
  stands with the pinned ones. A worker's second line leaves out the Space and project its Chief's row says; elsewhere it says
  "Under" and its Chief's name.
- **The filter** (`FilterButton`) is one round button at the end of the title's line, right of Sessions and Notes: 32 pt to the eye, as
  the switch, 44 to a finger, on the floating buttons' glass. Its menu has All, Working 1, Finished 0 and Held up 1, with a check at the
  chosen one; one with none can't be chosen. In the list it takes no room. While one is chosen the button is filled as the switch's chosen half is (on a
  light page that's white already, darker), with a line that's 3:1 on the page in every theme (`FilterTones`), never pink, which is for what needs you; and the list begins with
  "Working 1" and **Show All** at its end (`FilterHeading`). What needs you is never filtered. One that was shown stays until you
  leave or choose another, whatever it does next; the heading counts those that do it now and says the others, "Working 1 · 2 changed", and "Nothing working" stands only over an empty list (`FilteredWords`).
  Scrolled so far that neither the button nor the heading is in sight, the bar's small title says it, "Orbit · Working" (`FilteredTitle`): the name shortens, never the filter's word. It's back at All when the page is opened anew, the app comes back from the background, or another Space is shown.
  On Notes the button goes and its place stays, so the switch doesn't move. A long name gives way to both; at the largest text sizes they stand under it.
  The Mac's page has no such line: the four are in the window bar's menu of what the Inbox shows, whose icon is filled then too, and the window's title says "Orbit · Working".
- **What's pinned has no heading**: it stands first, and each row has a small pin at the end of its second line, under the
  time, after "2 not confirmed" or "3 queued" where one stands there. On the Mac, whose rows have what stands at their end on one line, it's before the time.
- **Flat beside a sidebar**: the wide page is the surface, white in light, where a card has nothing to
  stand on. Its rows lie on it with a hairline between two of them, none over or under a group.
- An agent's mark has no tile behind it.
- **One window** (iPad): the sidebar is the system's bar and list, on the ground, with the page
  on the surface beside it and one hairline between them; the page runs edge to edge beside it. No panel is framed
  inside another (split panes keep their frames: several are on screen). New Note, New Session and
  More are plain bar buttons. Rows are 44 pt, one line; the one that's open has a tint of ink and
  touch's row corner, so pink there still means "needs you".
- **A name isn't cut for a label**: where "Needs you" and the whole name don't both fit in a
  sidebar row, a round "?" stands for it in the same pink, with the same words for VoiceOver.
- **A session on another machine** says which, quietly, where the time stands. One whose machine
  can't be reached is dimmed and says "Offline" in place of what it's doing.
- **One of each**: with the sidebar out, New Session and Search are its own. Without it, the page
  has them: one round New (a tap starts a session, held it offers a note too).
- **Sessions or Notes** is the system's segmented control, on the title's line.
- **Search** draws what it finds in flat rows. It has no tagline: the field says what it finds.
- **Settings** lists its sections by name, one line each.

## DS-13 · The app's session: one bar, and what was said — shipped

- **One bar on an iPad**: the agent's mark, the name with how it stands right after it, and where
  it is under them (Space, branch). Review, the view switch, panels, split and ··· on the right.
  Not in a Space, or open on another device as well, isn't said there.
- **What was said is in the text's full ink**: an agent's reply, another session's message and your
  own, as on the web. Thinking, steps and times are the quieter lines around it.
- **A step is a line, not a card**: 32 high, no ground, no border, a finger's reach past it. Finished
  steps in a row are one line saying what was done. What runs or failed is a row of its own, and so
  is a delegated task. Its words say what isn't seen without them (it failed, it was refused, tests passed): not "Running" beside
  its ring, nor "Waiting for you" over the card that asks.
- **A line down the left side has no color**: a quote's bar is grey, in the box and in a reply, and so is the one by the lines a
  finding is about. Where a jump lands is washed, with no bar.
- **What waits for a yes isn't running**: a command or question that's on its card isn't a step as
  well. An edit or a plan stays: it shows what it would do. The header doesn't say "Needs you" over a
  card; with the card out of sight, the button at the foot says "Question" and goes there.
- **Rhythm**: 8 from words to a step and back, 16 over a heading and 8 under it, 16 over what the
  agent is doing or asks, 24 where the speaker changes.
- **What you unfold stays where you tapped it** and grows downwards: a thought, a step, a message from
  another session. Done at the end of the conversation, folding it takes you back there; with the end
  out of reach meanwhile, what comes is announced, not scrolled to. A conversation shorter than the
  screen first uses the empty room over it.
- **One time a turn**: when it finished. How long it took is for a pointer and VoiceOver.
- **A delegated task opens its agent** with one tap; its details are in its menu.
- **What ah types itself is ah's** ([gui.md](../gui.md)): on the left under ah's mark, never your bubble,
  with no session to open. Your answer to a question is a card: "You answered", the question under it as
  it was asked, muted, in lines of 1.4, then your words. A question of more than five lines shows four and unfolds; with
  nothing hidden there is nothing to press. "Question expired" and "You closed a question" show the
  question the same way, without a card, and unfold to ah's words; the rest is a line that unfolds. The
  queue and search name it on one line. Its own words are muted, quieter than what anyone
  said, a quote in them too; your answer is yours, so it's in the full ink.
- **Tables take their card's width**, the long column getting the room. Where their columns can't be
  read (a phone), each row is a block: its first two cells on one line, the others under them at full
  width. Each but the row's heading stands after its column's name, which is quieter than it; a screen reader
  says the same. In a reply in a browser each is on a line of its own, under that name. Only a table
  of pictures, and code, scroll sideways. What an answer approves doesn't: a request's command wraps, inside a
  long word if it must, eight lines of it in sight; past that it fades out at the foot over **Show all**.
- **What an agent draws stands on the page**: a table, a verdict or a chart has no box. A verdict says
  how it turned out with a mark before its title. One exception, in a browser: a reply's table in columns lies on a
  card's ground, 20 px round, as each of its rows is quoted by itself; stacked, it's on the page.
- **A chart's words** (names, numbers, dates) are the theme's grey, 4.5:1 or better; in the app stronger with Increase Contrast.
- **An agent's choices** are buttons, as a request's answers are (DS-11), sent by a tap, and fold into the one
  you chose.
- **752 to read**: prose, cards and the box you write in are never wider, on any screen.
- **The box you write in has room for words at every text size.** Its controls grow with the text; where fewer than
  about eight letters fit between + and Send (an iPhone from the second of the accessibility sizes), the words
  have a line of their own over the row, as wide as the box.
  Under a request, an empty box of that size is its line of words alone, so the answers have the room; + and the
  microphone are back as it takes the keyboard.
- **A notice over a list never stands between you and a request.** At the accessibility text sizes it's one line, its
  short form and its button (up to the first of those sizes, so both fit); a tap opens the rest at your size.

## DS-14 · The app's stack page: one rail — shipped

- **The title, how much is reviewed, how big it is**, then one button on a phone: "Review #101", the
  layer that wants you next (`ReviewStack.toReview`). Merge joins it once something can land, and
  takes its place, in green, when all is read. Nothing floats over the list.
- **The rail**: the last layer to land at the top, the trunk at the foot, a mark a layer: hollow
  until reviewed, in its state's color. Each says its number, its state and what's in its way;
  passing checks go unsaid. Progress is drawn nowhere else on the page.
- **Stack details** is closed under it: drafts to mark ready, who started it and why, a decision to
  pin, the plan. Decisions already pinned stay in sight, over it.
- An account GitHub no longer has ("ghost") isn't named.
- **A pull request's page starts with its title and one line**: its number, how it stands and its
  size. What's in its way and the session it came from follow, with no box; then the code. Its
  branches and commit are in Overview, its page on GitHub in the menu. Its place in the stack is a
  row of segments, and only where the stack's rail isn't beside it.

- **Review's stacks and Search's results stand on the Inbox's cards** in a phone's layout, a group to a
  card: the same tone, corners, room and hairlines, which start where the row's words do. On a wide iPad
  they lie flat on the surface. "Show All" and "More Results" end their card.
- **In Review's list** a stack is two lines, its name semibold
  while it needs you, then what holds it up and where to go on: "1 failing, next up #101 · orbit-api".
  How far it has come and its size are on its page. Checks that pass say nothing. The whole row opens
  it; merge, its session and remove are its swipes and its menu, and "Merge" stands in the row once
  it's ready. The title has no sentence under it unless something needs you.
- **A pull request's parts stand on cards** (`ReviewBox`), the Inbox's own, each under its heading: what
  you read, and the `code` in it, is never on a phone's grey ground. `code` there stands 1.10:1 off the
  card (`CardTones.code`). On a wide iPad the page is the surface and they're tiles. No description is
  not a line of its own.
- **A phone's foot on a pull request is one row**: the decision, then one step that follows it (your
  open findings, or the next layer once this one is read), then a menu with the rest, all of it on
  screen: the ways to pass the pull request on are under one *Share*. The Reviewer is
  in the bar at the top. The tabs make way, as they do for a session.

## DS-15 · The app's grounds: lists on the ground, reading on the surface — shipped

- **A phone's lists of cards** (the Inbox, Jobs, Settings, a Space) stand on the ground (`Theme.page`).
- **What you read or write stands on the surface**: a conversation, a note, New Session, and what fades
  into it (its bar, the sub-sessions' strip, the composer), from edge to edge with no band. In a light
  theme whose surface is darker than its background (Catppuccin Latte, Gruvbox Light, Solarized
  Light), a phone reads on the background: reading never gets darker (`ThemePalette.reading`). The ground
  changing as you open one says you went in. A sheet is the surface too.
- **An iPad** and a Mac have the ground in the sidebar and the surface beside it, whatever is open, with
  one hairline between them. The terminal keeps its theme's own ground.
- **What stands on it is measured, in every palette** (`ReadingTones`, as `CardTones` for a list): your
  message at least 1.22:1 off that ground in dark and 1.13 in light, where the lists' ground is the
  natural bubble; code and chips 1.10, on a message or a card with a ground of its own too; another session's card 1.06 and its dashed line; a request's
  card 1.22 in dark, and in light a line round it (DS-11). The palette's own tone where it's far enough, a step further
  where it isn't. What you wrote is in the theme's own ink (5:1 or more on your message), its quieter words (a quote's)
  are at 7:1 or more, its greys at 4.5, in a table and a block of code there too. An iPad and a Mac take the palette's own
  raised and sunken tones, but for your message: there it's the phone's, words and all. In the light themes whose
  surface is darker than their background (Catppuccin Latte, Gruvbox Light, Solarized Light) it's measured on that surface
  instead: the raised tone, or a step further. Tables and blocks of code in it keep the sunken tone where that's 1.10 off it;
  `code` among its words is 1.10 off it, no more.
- **A link among words reads at 4.5:1 on what it stands on**, in every palette (`LinkTones`): the page, your
  message, another session's, a request's card, a list, a box or a card on a review's page, and a table on any of them. It's the theme's accent wherever that does; where it
  doesn't, the accent moved toward the theme's text only as far as it takes, in whole percent (Gruvbox Light on a
  phone's page 21, in your message there 30). In a review's box it goes 52 percent at most:
  past that it looks like the words around it. Only Everforest ends short of 4.5 there (4.37), with the link's
  mark (the globe, GitHub's) beside it to tell it by.
  Where the ground is a see-through tint (a table, on a wide screen another session's card, a Mac's
  box to write in), it reads on it painted one step nearer the link as well, as a chip's words do.
- **Grey words in the app** are the web's (`greyTone`): a theme's own grey, moved toward its text's color only as far as
  4.5:1 takes on the background and on the surface (`GreyTones`, where a theme's palette is made).
  A list's card on a phone is lighter than a dark theme's page, so the words on it have greys of their own, as far as the card
  takes (`CardTones`; a row gets them from `ahRow`, a page that writes its rows itself takes `\.theme.inRow`).
  Words on a tag there have theirs, measured on the tag (`inTag`), so the card's stay calm. The Mac has no cards.
  A list's or a form's section has its heading and note in the theme's grey too (`AhSection`), not the system's. A menu's
  stay the system's (`MenuSection`).
- **A chip in the app** (@file, #session, a pull request) goes by the web's rule: filled with 12 percent of the
  accent, or less, down to 2, as far as its words need to read at 4.5:1 on what it stands on, as painted (a step
  of color off what the fill works out to); only where 2 is still too much do they move, as a link's do
  (`ChipTones`). Its edge is 40 percent of the accent. The box you write in is the system's glass on a Mac, taken
  for the color it's drawn in there.
- **A link leads somewhere, or it's words.** In Review a link nothing would open is its words alone: a path in the
  repository, a place on the page, a file on the host. In a text from GitHub `/owner/repo/…` is on
  github.com. Before a link's words stands where it goes: GitHub's mark, a globe for the rest of the web, an
  envelope for a mail address.
- **A phone's floating controls** stand on both grounds: their edge is mixed from
  the one it's harder to tell from (`platterEdge`).

## DS-16 · The app's New Job: what it does, then the rest — shipped

- **A job's row** says its state only when that isn't "scheduled", and not while its question stands
  over the list.
- **The job's words come first**, the form's whole width. Agent, folder and time follow.
- **Everything it runs well without is one row, "Options"**: name, model, effort, permissions,
  worktree, retries, limits, notices. Closed, it names what isn't as usual ("1 retry · 30 min at
  most"). A switch the job can't start without is never behind it.
- **Start is under the thumb** on a phone: a capsule across the foot, with what's still missing said
  over it. Elsewhere it's the sheet's own bar button.

## DS-17 · The app's New Session: the agent in the middle — shipped

- **Every setting is on the page**, a capsule of its own and one tap from its menu: model, effort,
  permissions, Space, supervision, Setup, More. They wrap onto centered lines, never behind one control.
  At the agent's default a capsule says what it sets; changed, its value. A Mac shows the same capsules,
  under the box.
- **Trust the folder automatically** stands under them, a switch and not behind More, for an agent that asks
  about it: on until you turn it off, and then off for that agent from there on. On, a project you haven't
  trusted before still asks you, once ([SES-2](02-sessions.md)).
- **The choice sits in the middle**, with room around it: the agents, the picked one's name, "in" the folder
  ("on" the machine), a line that says Send starts it, then the settings. With less room (the keyboard, a phone on
  its side, a short browser window) the name and that line, which only say again, go first.
- **The agents are marks**, a name under each, in centered rows of equal places, as even as they come. At rest
  **every one is on the page**, on a phone too, with no swipe; a page shorter than all of it scrolls as a whole. The
  one picked has the accent around its mark; the others an edge you can see, stronger with Increase Contrast.
- **Over the keyboard, or at the largest text**, where the rows would push a setting off, the agents are one line
  that scrolls sideways: the picked one in sight, half a mark at its end, and a fade under a chevron at each end
  that has more past it.
- **The folder and the machine are the accent**, "in" and "on" in grey beside them. While it's chosen,
  the folder isn't in the title as well.
