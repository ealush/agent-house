# 08 · Settings and host

These are the web client's sections. The app has the same ones; there, this device's name is under
Appearance, and a Mac's Security also runs the host on that Mac (start, stop, Tailscale Serve).

Settings is a page on desktop (the section list beside flat, titled groups of rows) and a sheet
over the current page on a phone (the same list, going into a section). One order everywhere, by
what people come for: *This device* (Appearance, Notifications, Shortcuts), then *This host*
(Agents, Subscriptions, Voice, Environment, Spaces, Hosts, Security, Search, System). Bare
`#settings` is the first section on a desktop, the list on a phone. Sections
are addressable (`#settings/<section>`); things that take one click also run
from the palette's Settings branch (`web/settingsNodes.ts`). What a section is for is said only
while it's empty; what isn't set up is a line, not a card saying there's none. A row's Edit,
Remove and the like show under the pointer or the keyboard, and always on touch.

## SET-1 · Security — shipped

- **This device**: its name (used for Handoff, drafts, presence), Rename,
  Lock now.
- **Add a device**: create a one-time setup code (10 minutes, once).
- **Passkeys**: list, remove. With none, a line under *Other ways in*, as API tokens and the
  master password are.
- **Signed-in devices**: list with last use, revoke one (closes its
  terminals), sign out every other device.
- **Hosts that can reach this one**: machine tokens, revoke.
- **Master password**: whether one is set (set it on the host only).
- **Prompt history**: Clear prompt history.
- **Recent activity**: the audit log, readable: the last six, then *Show all*. Every event has words
  of its own, and what came from this machine says *this host*.
- **Trusted folders**: the projects and Spaces whose folder question ah answers for you on this
  machine (SES-2, SPC-4), newest first: the path, since when, and the device you said yes on.
  *Remove* asks first; the next session there asks you again. None: one line that says so.
- With sign-in off, says so first and hides what doesn't apply.

## SET-10 · Hosts — shipped

The machines sessions run on, what keeps each out of step with this one (an older ah, an agent it
lacks or has an older CLI of), checking a machine's agents again, and adding one:
[HSE-7](20-one-house.md#hse-7-clients).

## SET-2 · Appearance — shipped

*Theme*, this device: a row that names the one in use and opens them all on a press, one always
marked. **Agent House** comes first, ah's own colors, as System, Dark or Light; then **Omarchy**
where the host has it (wear the host's current Omarchy theme and monospace font on every device,
terminal included, and follow it when the desktop switches themes); then the palettes. Sessions are grouped **By Space** or not at all, and
ordered by your latest message (the default: only you move them), the latest of either side, or as arranged; what's pinned and the Chiefs stand over them in any order (ATT-2): picked in place, or on a phone from
a list. Where the sessions' list is always there, its own heading has both too (ATT-1).

Pictures in messages, this device: **Stack** (the default: several in a
message sit in a pile) or **Grid** (side by side as tiles).

## SET-3 · Shortcuts — shipped

The shortcut table (KEY-8): a command, what it does on one line, and its keys; where it's narrow (a
phone) its name and keys.

## SET-4 · Notifications — shipped

This device: enable Web Push, then choose **Needs you** and **Finished**;
what's needed when it can't (HTTPS, the home-screen app on iOS).

In the iPhone and iPad app, on a host that alerts through a relay (`pushRelay`): **Alerts while the
app is closed**, a switch of its own, off until you turn it on (being notified already isn't a yes to
it), with what the relay sees and doesn't under it. While it's on: **Send a Test Alert**, which says
how it went, and in its place what stops alerts and what to do (the app needs an update, Apple no
longer takes this device's address). A build signed for development says it can't have them. Nothing
of it shows where the host has an Apple key of its own or no relay, or in the Mac app.

## SET-5 · Agents — shipped

Every agent this host knows: mark, name, command, installed version and what
changed with it, a switch for whether New session offers it, **Check for updates**; the ones not
installed folded under a count;
**Add an agent** (a dropdown of known CLIs on PATH, or any command); remove
added ones.

## SET-6 · Subscriptions — shipped

Chat subscriptions (bring your own key): named OpenAI-compatible endpoints for
side chat, Review and Send to's summaries. Keys live on the host, masked; blank
on edit keeps the stored one; hand the key to sessions as an environment
variable. One is **active** (a radio in the list): it answers wherever nothing
else is picked. Every place a subscription answers — side chat, a Review thread,
Review's briefings, Send to — shows the one in use in the same menu and can
switch it; a side chat or thread keeps its pick, briefings and re-checks share
one choice (also here), and Send to starts with what it used last (SES-18).

A new one starts from a provider — Claude, OpenAI, Gemini, Muse, Groq — that fills in
its endpoint, name and a model and links to where keys are made; **Other** takes
any OpenAI-compatible URL. Once a key is in, Model lists the endpoint's chat
models to pick from (a saved key is only sent to its own URL); one can still be
typed by hand.

## SET-7 · Environment — shipped

Variables every session starts with: name, value (secrets write-only and
masked), remove. **Running sessions** on older values, each with Restart, and
"Restart N idle sessions".

## SET-8 · Search — shipped

Content search on or off (off drops the index), what is indexed, index status,
Rebuild.

## SET-9 · System — shipped

- **Agent hooks**: per agent, how many events are wired and where; Install /
  Remove hooks; the screen-rule audit (caught / missed per agent with the
  last missed screen; Clear).
- **Desktop app**: whether ah is in the app launcher; Add / Remove; the
  Hyprland bind to copy.
- **Server**: Restart server; Rebuild and restart (deletes dist, builds from
  this checkout, restarts); Reload page (this device only). Sessions keep
  running.
- **Version** (feature `serverUpdate`, `server/update.ts`): the commit, branch
  and date the host runs, and the app releases (`ios/v<version>` tags) its
  checkout contains. *Check for updates* fetches GitHub's main and says how far
  ahead it is; *Update and restart* fast-forwards the checkout to it, runs the
  workspace build (`pnpm build`: locked dependencies, then the page) and
  restarts. Only a clean `main` moves, and only forward, to a main that still
  announces API 28 and every feature the client `requires` (the app sends the
  ones it gates on). A failed build puts the checkout back, builds that again,
  and nothing restarts (`GET /api/system/version`, `POST /api/system/update`;
  codes in `packages/protocol/errors.md`). GitHub is compared with what the
  server runs (`running`: the commit it started from), not the checkout: a
  checkout moved on by hand without a build and a restart, or a page built
  before the checkout last moved, is said (`rebuild`) and built and restarted
  into by an update, through the same watchdog.
- **Uploads**: size of the uploads folder; Clear. Clear deletes pasted and dropped files that
  nothing still needs: what a waiting message, a draft, a job, a note or your recent prompts
  name stays, and so does everything from the last day. It says how many went and how many
  stay, or whose words keep the whole folder ("the job “Sort pictures” works on the whole
  folder"). The rules, and what a host before `uploads` 3 does, are in
  [13-conductor.md](13-conductor.md#clear-v3).

- **Developer**: logs for debugging, each switched on here and off by default.
  - *Host log*: JSON lines in `~/.local/state/ah/logs/<day>/server.jsonl`, a
    folder per local day. Folders older than today and the two days before it
    are deleted. In it: starts and stops (and whether the run before ended
    cleanly), restarts and rebuilds asked for, every API request (method,
    path, status, time; query secrets redacted), messages sent (their words
    up to 2,000 characters, attachments' sizes, never their bytes), the
    queue's moves, uploads' sizes, terminals, warnings and errors. Never
    cookies, tokens or setup codes. Settings lists the kept days and their
    files (`GET`/`PUT /api/system/logging`, feature `logging`).
  - *This device's log*: kept on the device (the last three days, capped) and
    sent to the host as a bundle on request (`POST
    /api/system/logging/client`), saved beside the host's as
    `client-<time>-<app>-<device>.jsonl` for an agent to read. It holds
    messages sent and their attachments' sizes, network requests and the
    ones that failed, the live connection's drops, and errors.
