# 19 · Saved prompts — proposed, not built

Words you send often ("Run the tests and fix what fails", "Summarize where this stands"), kept
once and a tap away in every session. This is a proposal: it adds a capability, so it waits for
the owner to lift the freeze for it ([README](README.md)). Nothing here is in the product.

## What it is, and isn't

- A saved prompt is **your words**. It goes in as your message, through the one send
  ([SES-5](02-sessions.md)): queued when the agent works, held when it asks you something.
- It isn't an agent's slash command (those are the agent's, listed by `/`), a Space's
  preferences ([17](17-spaces.md), read by every agent without being sent), or a job
  ([13](13-conductor.md), sent by the host at a time).

## PRM-1 The data

One row per prompt in the host's SQLite (`SavedPrompt`, a new migration):

| Field | |
|---|---|
| `id` | made by the client, so adding one again after a lost answer makes one |
| `title` | up to 40 characters; what the chip says. An emoji alone is a title |
| `text` | up to 8,000 characters; what is sent |
| `space` | a Space's name, or null: everywhere |
| `sends` | true: a tap sends it. False (the default): a tap puts it in the box |
| `order` | its place, as sessions keep theirs |
| `revision`, `updatedAt`, `deletedAt` | as notes sync ([15](15-scratchpads.md)) |

No variables, no nesting, no sharing between people. At most 50 a host.

## PRM-2 Where it's kept, and how it reaches each device

- The **hub** keeps them, whichever host a session is on: they're yours, not a machine's.
- `GET /api/prompts`; `PUT /api/prompts/:id` with the revision it was read at (409 with the
  host's copy when another device changed it); `DELETE /api/prompts/:id` leaves a tombstone.
- The state stream carries `prompts.revision`, and a client reads the list again when it moves.
- Announced as `features.savedPrompts: 1`. The app shows nothing on a host without it.
- Each client keeps the last list, so they're there offline. Editing needs the host.

## PRM-3 Where it shows

- **Composer, `+` menu → Saved prompts**: the list, this Space's first, with **New…** and
  **Edit…**. The one place, on every platform.
- **`/` in the composer**: saved prompts by title under their own heading, after the agent's
  own commands, which win a shared name.
- **Palette**: *Send a saved prompt…*, then which.
- **From a message you sent**: *Save as prompt*, titled with its first words.
- Not a row of chips above the box: that place says what's queued and what isn't sent, and
  two kinds of chip there would read as one.

## PRM-4 Sending

- Into the box: at the caret, as typed, so it can be finished first. A draft stays.
- `sends`: at once, as a message of its own; a draft in the box is left alone. While a
  permission prompt waits, it goes in the box instead: a tap never answers a prompt.

## PRM-5 First version, and what proves it

PRM-1 and PRM-2, the `+` menu and *Save as prompt*, on the web; then the app; then `/` and the
palette.

- Two devices editing one prompt: the later gets a conflict, and neither's words are lost.
- A tap during a turn queues once; during an approval it sends nothing.
- A prompt of a Space isn't offered outside it, and follows the Space when it's renamed.

## Open for the owner

- Whether the freeze lifts for it.
- Whether some come with ah. Proposed: none; an empty list that says how to add one.
