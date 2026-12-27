# 06 · Keyboard and commands

## KEY-1 · One command catalog — shipped

Every app action is a **command** in `web/shortcuts.ts` (id, group, label,
detail, chords, scopes, search terms), in three groups
(Navigate, Session, Workspace; the last includes workspace 1–9 and send to
workspace 1–9). Menus,
the palette, the shortcut table, which-key and chord hints all read labels
and chords from it (`commandLabel`), so a command reads the same everywhere:
"Diff", "Queue", "Pin", "Send next queued now", "Copy attach command".

Rules:

- A chord needs Ctrl, Alt or Super, so a plain letter always reaches the
  agent.
- Matching uses the character the layout produces (Colemak works), except
  digits and punctuation, which stay on the physical key.
- **Scopes**: `app`, `terminal`, `field`, `dialog`, `ask`. Ctrl+Alt session
  chords work from the composer too; a question form owns its keys.
- Platform-aware keycaps: ⌘ ⌥ ⌃ ⇧ on a Mac; Ctrl, Alt, Shift and Super
  elsewhere, as the keys and tooltips say. ↵, Esc and arrows are glyphs
  everywhere. Touch-only devices show no key hints.

## KEY-2 · Command palette — shipped

⌃⇧P (⌘⇧P). A tree like Omarchy's menu: New session, New Space, Search or
jump, Scratchpad shell, **Run in Space**, **Go to**, **Session** (Answer,
Turn and queue, Model and effort, Panels, View, Manage, Continue in…),
**Workspace** (Open as a new pane, Split, Focus pane, Move pane, Workspaces,
Resize), **Settings** (theme, reload, restart, rebuild, clear uploads, and the
pages), **Help**. Live branches: open sessions, each queued message (Send now /
Edit / Cancel), the session's models, efforts and modes, agents to continue
in, projects. ↑↓ move, → or Enter opens, ← or Backspace goes back, typing
searches everything below where you are; chords sit on their rows; rows
carry agent marks. The palette only offers what can run now.
What you choose there has the keyboard: until it's done, the session you were in doesn't get it back (an Enter
would send what's begun there), and a letter has it done at once and is in the message it leads to. A command that
goes nowhere gives the keyboard back. Search or jump leads the same way. Nor does the Enter that goes on with it send a message begun where you arrive: not until you've written, moved the caret,
clicked or paused.

## KEY-3 · Session chords — shipped

Ctrl+Alt (⌃⌥) + R reply · ↵ approve · ⌫ deny · X stop · S send next queued now
· M model · E effort · N rename · F fork · T send to · C copy last reply ·
P replace pane · H hide steps · B browse messages · End jump to latest ·
1–7 panels · `.` session menu. Esc in an empty composer
stops the turn.

## KEY-4 · Navigation chords — shipped

⌃⇧P palette · ⌘K / ⌃⇧K switcher · ⌃⇧↵ new session · ⌃⇧1/3/4/5/6/7/8 Inbox /
Settings / Review / Search (the Inbox's field, with History; ⌃⇧2 is free) / Jobs / Usage / Notes · ⌃⇧0 sidebar ·
⌃⇧9 or Esc back to the session · Alt+↑/↓ previous / next session · ⌃⇧E sidebar · ⌃⇧G Terminal / Chat · ⌃⇧J side panel · ⌃⇧/ shortcut
table.

## KEY-5 · ⌘↵ presses the main button — shipped

Start, Fork, Terminate, Send, Resume, Unlock… Every main button registers
while mounted and shows its keycap; ⌘↵ (⌃↵) presses the newest one in the
current dialog or screen. Anything that owns ⌃↵ itself (a question form, a
diff comment, the switcher) wins; a terminal keeps the key.

## KEY-6 · Lists move with arrows — shipped

Sidebar, Inbox, History, menus, pickers, the queue (`data-rove`). Tab moves in
and out. Arrows enter an unfocused page's list. Focus lands where you are
after every action (dialogs give it back; a session claims the keyboard until
it lands; lists keep your place when an item goes).

A terminal has the keyboard before it has connected. Words you type then wait for it, up to 30 s, and stand in it, yours
to send: an Enter, or any other key that acts, is never sent to a screen you haven't seen. They go in only where an
agent's own input box is up or a shell is at its prompt, never where something is asked, nor do pasted lines. Words that
don't go in are never lost silently: a notice says so, with Copy.

## KEY-7 · Which-key — shipped

Hold ⌃⌥ or ⌃⇧ (⌘⇧ on a Mac) for a moment: an overlay shows what each key does
there right now. Pane mode and resize mode show theirs.

## KEY-8 · Shortcut table — shipped

⌃⇧/ or Settings → Shortcuts: every command with its keys, where it works in
their tooltip, *Not available here* on one that can't run now, Reset on one you changed; search; rebind any command on this
device (`ah.shortcuts.v1`), with conflicts shown.
