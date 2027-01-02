# GUI view

Every agent session can be drawn two ways: as its own terminal (xterm.js attached
to the tmux window), or as a GUI built from the agent's **structured transcript**.
Switch with the Terminal / GUI toggle in the session header; the choice is
remembered per device. Both views show the same live session. The GUI never parses
the terminal screen, and switching never restarts anything.

## How it works

```
agent (in tmux) ──writes──▶ transcript (JSONL)
                                 │  server/feed/adapters/<harness>.ts
                                 ▼
                          typed entries (server/feed/schema.ts)
                                 │  GET /api/sessions/:ref/feed/stream (SSE)
                                 ▼
                 web/gui: reducer over the event log ─▶ dispatch to components
```

- **One adapter per harness** turns its native log into one vocabulary: entries
  with a role, a step type and typed parts (`text`, `reasoning`, `media`,
  `tool_call`, `tool_result`, `widget`, `notice`). Claude Code, Codex, Grok,
  Muse, Copilot, pi, Kimi, Cursor Agent, Droid and Mistral Vibe ship as line
  adapters; Gemini (agy's SQLite database), opencode, Hermes and Goose ship as
  document adapters whose loader returns the whole conversation per poll. A preset
  opts in with `"feed": "<adapter>"`. Agents without an adapter (Crush, Qwen Code)
  are terminal-only. See [gui-adapters.md](gui-adapters.md) for the per-harness
  format research and what is verified vs documented.
- **`seq` is the transcript line number**: the only ordering authority. The stream
  sends a `snapshot`, then `append`s; older entries are paged with
  `GET /api/sessions/:ref/feed?before=<seq>`. If the transcript is replaced (a
  `/clear`) or truncated, a new snapshot rebuilds the view. A document adapter's
  entries are rewritten where they stand (agy streams a reply into one step): an
  `append` re-sends each rewritten entry under its seq, replacing the viewer's copy;
  only entries gone or replaced rebuild the view. Nothing is invented: a
  session with no transcript or no adapter gets an `unavailable` message that says
  which.
- **Tool calls are objects** (`name`, `id`, `args`, and later a result folded in by
  id). `web/gui/tools.tsx` maps tool names to views (command and output, diffs,
  checklists, questions…) with a default for everything else. Adding a view is
  adding an entry there; the server already sends everything a view needs.
- **Composing.** `/` at the start of a message lists that session's slash commands
  (the agent's own, plus the skills and commands in this project and in your home;
  Grok's whole menu, including `.grok`, `.agents`, `.claude` and `.cursor`); `@` lists
  the project's files (`git ls-files`, or a bounded walk outside git). Messages
  you send show at once until the transcript records them; queued follow-ups sit
  under the live turn with Send now / Edit / Cancel. Esc in an empty composer
  stops a working agent.
- **Sending is unchanged.** The GUI composer, widget buttons and approvals go through
  the same send / answer API as the terminal, so the agent sees ordinary text.
- **Answering without the terminal.** A waiting agent's numbered picker (a
  permission prompt's "Yes / Yes, and don't ask again / No") is read off the
  screen and drawn as buttons; Claude Code's question dialog (AskUserQuestion) is
  drawn as a form from the questions its hook records, or from the transcript;
  agy's question ("Question 1/2: …", boxes on a multiple choice) as one from the screen,
  named by its call in agy's conversation when a short pane cuts the header off.
  Digits pick, arrows move, Space toggles, Enter submits. The server types the
  keys (`server/choices.ts`) only after re-checking that the same picker is still
  on screen and untouched, so a stale click never lands in a live agent.
- **Another session's words are theirs.** What ah types into a session for
  something other than you (a Chief's event about a worker, one session's
  `ah send` / `session_send` to another, a mail's wake-up note) goes in wrapped
  in a signed `<ah-message kind="event|message|mail" session="…" title="…" …>`
  tag (`server/envelope.ts`), so the agent reads whom it's from and how to answer
  (`read`, `reply`). The feed takes the tag off and gives the entry `from`
  (feature `messageFrom`): the GUI draws it on the left under that session's
  agent mark and name (a chip that opens it), events folded to a line, never as
  your bubble, your prompts' rail or your recent prompts. Only a tag carrying
  this host's HMAC counts; one typed by hand stays your message, as typed.
- **Words nobody can be named for say so.** What comes with this host's own token and no session, or an
  API token, is your terminal's or any program's: ah can't tell which. It's typed in with
  `title="Sender unknown"` (`messageFrom` v3, `event: "unknown"`) and drawn on the left, never as your
  bubble or among your recent prompts. Your own `ah send` reads that way too, and so does what you send
  from a linked computer. Such a sender may say a name and one emoji (`messageFrom` v4, `claims`/`icon`):
  the card keeps its dashed frame and reads the name with "name not verified" beside it, in the queue too.
  On a computer the emoji stands in the margin chip where the terminal mark was; on a phone, before the name.
  The name is what the sender says, never who it is.
- **What ah says itself is ah's.** The same tag with `by="ah"` (`messageFrom` v2, title "Agent
  House"), drawn on the left under ah's own mark, with no session to open:
  - `kind="answer"`: your answer to the session's question (`question`, `run`). A card reads "You
    answered" and the question on one muted line (tap it for the whole question), and under it what
    you said. To the agent it's the one tag that is your word: its `means` says so, and so do the
    playbooks. A session can't make one: its own tags are defused before they're typed, and the feed
    believes only a signed one.
  - `kind="event"` is ah's own word, folded to a line: a question that `expired`, that you `closed` or that the session
    took back (`withdrawn`: from the state's `jobs.over`, never typed in),
    a session `interrupted` and restarted or told to `continue`, a message it `scheduled` to itself or
    that you `decided` on, `mail` of yours waiting.

  None is a prompt of yours: not in the rail, recent prompts, titles, or your side of search. A
  machine whose ah is older gets answers as an event it can sign. Answers passed on before this, in
  plain words ("[ah] The user answered …"), are drawn the same only when they're word for word what
  the question's run kept; anything else stays as it is.
- **A turn nobody sent isn't yours**: Claude Code's background-task notices, other agents' reports and
  its own scheduled prompts are left out by the origin it records with each (`origin`, `turnOrigin`),
  never by how they read. A turn that doesn't say, or says something unknown, stays your message.
- **Some things exist only in the terminal**: other pickers the agent draws
  (`/model`) and raw keys. The GUI offers "More ways to answer → Answer in terminal" for those.

The two views are separate component trees: `web/TerminalSurface.tsx` and
`web/gui/` (loaded on first use). `web/surface.ts` is the only place that knows
both exist.

## Widgets (generative UI)

An agent can ask the GUI to draw something by writing a fenced block with the
language `ah-widget` holding one JSON object with a `type`. In the terminal it's an
ordinary code block. A block that isn't valid JSON stays text, and an unknown
`type` is shown as its raw fields.

| `type` | Fields |
|---|---|
| `card` | `title`, `body` (markdown), `tone` (`info` `success` `warning` `danger`), `actions: [{label, reply}]` |
| `choices` | `prompt`, `options: [string \| {label, reply?, description?}]`. A click sends `reply` (or the label) as your answer. |
| `table` | `title`, `columns: string[]`, `rows: (string\|number)[][]` |
| `checklist` | `title`, `items: [{text, done: true \| false \| "in_progress"}]` |
| `stats` | `title`, `items: [{label, value, delta?, tone?}]` |
| `bar-chart` | `title`, `unit`, `data: [{label, value}]` (one series) |
| `progress` | `label`, `value`, `max` (default 100) |
| `links` | `title`, `items: [{label, url, description?}]` |
| `image` | `src` (absolute path on the host, or a `data:image/…` URL), `alt`, `caption` |
| `code` | `title`, `code` |
| `diff` | `title`, `patch` (unified diff) |

Paths in links and images open through ah's file API, so they are limited to the
folders in `files.roots`.

To have an agent use widgets, add something like this to its `CLAUDE.md` or
`AGENTS.md`:

````markdown
When a result is easier to read as UI (a table, a choice for me, stats, a short
chart), you may add a fenced block with language `ah-widget` containing one JSON
object, e.g.

```ah-widget
{"type": "choices", "prompt": "Which fix?", "options": [{"label": "Retry", "reply": "Add the retry"}, "Skip it"]}
```

Types: card, choices, table, checklist, stats, bar-chart, progress, links, image,
code, diff. Always say the same thing in prose too; the widget is a convenience.
````
