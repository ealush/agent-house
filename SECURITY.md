# Security

Agent House (`ah`) hands out shells. A single authorization mistake is remote code execution as your
user, so it's built to fail closed, and a suite of attacks (`pnpm test:security`) runs in CI on every
change to the server.

**On this page:** [reporting](#reporting) · [how it's protected](#how-its-protected) ·
[lost devices](#if-you-lose-a-device) · [threat model](#threat-model) ·
[invariants](#invariants-and-the-tests-that-pin-them) · [state on disk](#sensitive-state-on-disk) ·
[hardening](#hardening-checklist)

## Reporting

Please report vulnerabilities privately:
[report one on GitHub](https://github.com/ealush/agent-house/security/advisories/new), or email
**code@ealush.com**. Don't open a public issue.
Fixes go to `main`, and `ah update` installs them.

## How it's protected

There are two locks. A device needs both.

**1. The network: Tailscale.** `ah` listens only on the computer itself, and no setting changes that.
Other devices reach it through `tailscale serve`, never Funnel. Serve says who is asking, and `ah` lets in
only the computer's owner. Tagged devices, other users and unknown owners get 403.

**2. The person: a passkey.** Nothing but the lock screen loads until a device signs in.

- **Passkeys** (Face ID, Touch ID, Windows Hello, security keys) resist phishing, and the server stores no
  secret. The native app uses a key in the Secure Enclave instead.
- **A new device** needs a one-time code. Make one with `ah auth code` on the host, or in Settings →
  Security on a device that's signed in. The server also prints one when it starts and nobody is enrolled.
  Codes last 10 minutes and work once.
- **A master password** is optional, for browsers without passkeys. Set it on the host with
  `ah auth password`.
- **Sign-ins end** after 24 hours unused, and after 30 days in any case
  ([change it](docs/configuration.md#sign-in)). Only the app's alerts go on after those 24 hours,
  until the 30 days are up or you sign it out. On https they are HttpOnly, `SameSite=Strict`, `__Host-`
  cookies.
- **The `ah` command** uses a token only your user can read.
- **An API token is a full shell on this machine.** Whoever holds one, on whatever computer they keep it,
  can start sessions here, type into them and open a terminal. Make one only for a machine you trust as
  much as this one, and revoke it in Settings → Security when you're done with it.

**Some things only you decide.** These take a person signed in, in your browser or the app:

- answering a question put to you, and a job's go-ahead;
- a yes that says more than yes ("don't ask again", "allow this host in the future");
- a dangerous command, judged by what it does and not by how it's written (`server/deeds.ts`): running what it
  downloads, and what the project doesn't have (`npx` of a package not installed); anything as root; removing a folder
  outside the session's own and the system's temporary ones, or what can't be read (a variable, a command's answer but
  `mktemp -d`'s, what `xargs` hands on); throwing away changes that aren't committed, even of one file; publishing,
  deleting on another machine or service, changing infrastructure or a database's tables; writing settings that decide
  what runs later; showing a private key, a folder of them or the whole environment; installing software for the whole machine, starting
  or stopping services, ending programs by name (one found by its port isn't); signing in to ah (`ah auth`), ending
  another session or typing into it past ah (`tmux send-keys`), and opening this machine to others through a tunnel; and any command that can't be read for sure. And what lands on the trunk or lets it: a merge, an approval, a write to a branch
  through GitHub's API, or a push. A push is ordinary only when each branch it names isn't the trunk, or it names none;
- putting a session in a mode that lets it do more without asking than the one it has;
- starting an agent with arguments of your own, which can carry a first message, a conversation or settings
  (anyone else's say its model, its effort, or a mode that asks), adding an agent, and changing the environment
  every session starts with;
- leaving words in an agent's message box without sending them, and putting back a message you took out of its queue;
- saying which session supervises another (a supervisor does among its own workers);
- merging and marking a layer reviewed in Review, and what counts there as your decision: one a session adds
  carries its name, and holds nobody;
- writing in a session's side chat, and the models you connected for it;
- changing what a job of yours does, or a Space's rules (a Space's own Chief changes its rules too);
- seeing who is signed in, and making or ending a sign-in, a device, a passkey or an API token.

A session is refused, and so are an agent's own page previewed in the app, an API token, and any call
nobody can name: the `ah` command in your own terminal looks the same as an agent's shell that lost its
identity. That terminal keeps two things, because they're how you get in when no device is signed in:
`ah auth code` and `ah auth password`. A supervisor that names itself still approves its workers' plain
prompts: what it approved stands in the worker's conversation, with its name, and the security log says how that was judged
(`proven`: by the command the agent's hook told; `screen`: by what its screen showed) or which rule refused it, never the command. Settings → Security says of each decision whether it was you, on which device, which session,
the command line or an API token.

**What nobody can be named for says so.** A message, a mail, a question, a notice, a job's words or a draft
that came without a session, and from no one signed in, reads "Sender unknown", to you and to the agent
it's for. It's never passed off as yours, nor as whoever it says it is, and isn't kept among your recent
prompts. That includes `ah send` from your own terminal, and a job somebody else reworded: its words are from whoever
last changed them. A session ah has no record of is nobody it can name either. A session can't be called
"Agent House", "ah", "You", "Me", "User", "Owner" or "Sender unknown", nor by a session's id, nor anything that looks the same or puts more behind it ("You (iPhone)"). One called as another
live session is told with its id. Who wrote in a session's message box is said
over it, by what ah knows of the call, and what you've written there only you change or empty. Keys typed straight into a terminal carry no sender.

A session may still mark a pull request ready, change what it merges into, and close it, in Review as with `gh`:
none of these lands anything. Queued messages may be moved, dropped or sent at once by a call nobody can name;
the log says so, and the words stay whose they were. One taken out goes back only by you, or by the session
that took it out.

**In a House, update every machine, the main one first.** Each machine checks all this itself, but only its main
one knows who asked. An older main one doesn't say when nobody can be named for a call, so a newer machine takes
that call's words for yours. On an older second machine, what's typed at that machine itself still reads as yours.

This raises the bar; it isn't a wall. A Space's rules and memory are files in its folder: whoever can write files
as you can write them. A program running as you can type into a session's terminal, read
ah's files, or make itself a sign-in with `ah auth code`. Anything it signs in shows in Settings → Security.
Commands are told by how they're written: a merge inside a script, behind an alias, by git's own settings
(`-c remote.origin.push=…`) or another tool, a branch `xargs` hands on, or a plain `git push` while on `main` isn't recognized, unless the same command went to `main` first. If tmux itself fails between a
message and its Enter, the message stays in the box, unsent and unnamed, and would go in with your next one.

Approve and Deny check that the session is still asking the same thing before they type anything.

> [!WARNING]
> `"auth": { "mode": "off" }` removes the second lock. Anyone who gets past the first has a shell, and
> what only you decide is decided by whoever asks: ah can't tell you from an agent. The server warns you each time it starts.

## If you lose a device

1. On a device that's signed in, open **Settings → Security** and remove the lost one: a browser's
   passkey under **Passkeys**, the app under **Enrolled devices**. That ends every sign-in made with it
   and closes their terminals and streams at once. A passkey your devices share (iCloud Keychain, a
   password manager) signs all of them out. A browser that signed in with the master password has no
   passkey: **Sign out** beside it, and change the password on the host.
2. Remove it from your Tailscale network too.
3. If you have no other device, run `ah auth code` on the host and sign in there. If you've lost every
   passkey, this is also how you get back in.

## Threat model

**Protected against**

- **Other devices and people on your tailnet.** ah listens on loopback only and is
  reached through `tailscale serve`. Requests through Serve must carry the machine
  owner's Tailscale identity (Serve strips client-supplied identity headers and omits
  them for tagged devices), so shared nodes, tagged servers and other users get 403.
- **A lost or borrowed device.** Every device must sign in with a passkey (or the
  optional master password); sessions expire after 24h idle / 30 days, and can be
  revoked from any signed-in device, which also closes what they have open: terminals and
  streams, on this machine and on ones linked through it. The app's alerts are the one thing that
  outlives the 24h: the owner decided they go on in full, so a phone you've lost shows session
  names and commands on its lock screen (unless it's set to hide them) until you sign out on
  it, sign it out or remove it from another device, or its 30 days are up. Signed out on the phone
  while this host can't be reached, it goes on until the app is next opened and reaches it: sign it
  out from another device to be sure. It's listed as "alerts only" meanwhile, and
  can read and answer nothing. Ending it stops at once whatever hasn't left this host; what Apple
  already holds for a phone that's switched off (up to an hour) can't be called back.
- **A lost or stolen phone running the native app.** The iPhone/iPad app enrolls with the
  same host-issued one-time code, then holds a device key that never leaves the Secure
  Enclave and needs Face ID/Touch ID to sign. Each sign-in signs a fresh, single-use
  challenge bound to its purpose, the addressed host and the device's name, and becomes an
  ordinary session (same expiry and revocation, which also closes its streams and
  terminals) carried as a bearer secret in the Keychain. Removing the device from Settings
  ends all of its sign-ins.
- **Malicious web pages you visit.** Host allowlist (DNS rebinding), exact-Origin checks
  on WebSockets and writes (a dev server on another port of the same name doesn't pass), an `X-AH` header on every write (needs a CORS preflight ah never
  grants), `SameSite=Strict` cookies, strict CSP with no third-party origins, no framing.
- **Brute force.** Guessable secrets (master password, setup codes) are throttled per
  source and per mechanism, with a global ceiling. Passkeys can't be guessed, so failed
  passkey attempts are never throttled — nobody can lock you out of passkey sign-in.
- **Hostile peers (multi-host, opt-in).** The hub forwards only the token that peer
  issued it, never the browser's cookie; redirects are not followed; peers are reached
  over https only (loopback http for local setups).
- **Crashes from bad input.** Malformed frames, oversized messages and bad requests
  close the offending connection; they don't take the server down.

**Not protected against (by design)**

- **Anything already running as your user on the host.** It can read ah's state files
  and drive tmux directly; ah adds nothing it can't already do. The file browser's
  path checks (`realpath` containment) can in principle be raced by such a process
  (time-of-check/time-of-use); that's within this boundary.
- **A compromised Tailscale account or tailscaled.** Tailscale is the network trust
  root.
- **What your agents do.** ah relays your approvals; it doesn't sandbox agents. A command a supervisor may approve is
  read, not run: what a script, a Makefile, a container or an installed package (`npm install` runs their own scripts)
  does by itself isn't seen, nor is every way to send a file away, to read a secret from a file of the project, or to
  write something down and have it run. It's a net under a supervisor, not a wall: if you want a wall, pick a mode in
  which its workers ask you.

## What leaves your machine

Nothing goes to the developer, unless you turn on alerts through the developer's relay, which can't read them
and keeps nothing. Your agents talk to their own providers, and some features use services you
choose, such as an AI or speech provider. [PRIVACY.md](PRIVACY.md) covers where data goes.

## Invariants (and the tests that pin them)

Test paths are inside [`apps/server`](apps/server).

| Invariant | Test |
|---|---|
| Listens on loopback only; no flag overrides it | `test/security/authz.test.ts` |
| What only a person decides is decided by one signed in, on any device; not by a session, an API token or a call that names nobody. The log says which it was | `test/security/person.test.ts`, `test/security/doors.test.ts` |
| Default deny: every route but the sign-in surface needs a session or token | `authz.test.ts` (route matrix) |
| Writes need X-AH + ah's exact Origin (scheme, host and port: another port on the same name is another site) | `authz.test.ts`, `websocket.test.ts` |
| Host allowlist; Serve requests need the owner's identity; loopback ignores the header | `authz.test.ts`, `websocket.test.ts` |
| WebSockets: same checks; revoke closes them; oversized frames don't crash ah | `websocket.test.ts` |
| The event streams' WebSocket (`/ws/live`, that one spelling): a terminal's checks; each subscription answered as its GET is, and only event streams; a sign-in that ends or runs out closes it; malformed frames and floods close it alone | `test/security/live.test.ts`, `server/admission.test.ts` |
| Access that ends ends what it has open, at once: a machine's token taken back, a sign-in revoked (linked machines' streams too), a device removed, a machine removed from the House, a sign-in that runs out unused | `test/security/revoked.test.ts`, `revoked-machine.test.ts`, `expired.test.ts`, `native.test.ts` |
| Native app: writes need X-AH; Origin may be absent only with a native bearer (or on the native sign-in routes) and no cookie; bearer and cookie secrets never substitute for each other | `test/security/native.test.ts` |
| Native sign-in: code spent only after the key proves possession; signatures bound to purpose/Host/challenge/label; revoking a sign-in or removing a device cuts its streams and terminals | `test/security/native.test.ts` |
| Browser alerts belong to the sign-in that turned them on: signing out, revocation or removing its passkey forgets them at once; one that ran out hears once that its alerts stopped, with no session's name, and nothing more until ah is opened there signed in; a renewed subscription keeps the choices of the one it replaces, and one the host can't place shows no names; either way what it was told, or a push service still holds for it, is replaced by a word with no name | `test/security/web-push.test.ts`, `server/push.test.ts` |
| Native push: only a native sign-in registers an APNs token; signing out, revocation, removing the device or its 30 days drops it, and stops one being sent; tokens go only to Apple's origins | `test/security/apns.test.ts`, `server/apns.test.ts` |
| An app's sign-in unused for 24h keeps its alerts, in full, and nothing else: refused on every route, terminal and stream; revoking, removing the device, signing out everywhere or 30 days ends them at once. So does signing out on it: the one write the app may send without an Origin from a sign-in that no longer holds (the owner's decision of 27 December 2026; `POST /api/auth/logout`, that path exactly). It ends only the sign-in whose secret it carries, and answers everybody the same | `test/security/alerts-only.test.ts`, `test/security/authz.test.ts`, `server/auth.test.ts`, `server/admission.test.ts` |
| Alerts through a relay (`pushRelay`, off until set): only a native sign-in turns them on, for itself; the relay gets a sealed box and a ticket, never a word, a name or an id; the ticket and secret go with the sign-in; they're sent to the relay set and nowhere it points | `test/security/push-relay.test.ts`, `test/push-relay.test.ts`, `apps/relay/test` |
| Hub never forwards cookies, never follows redirects, never uses plain-http LAN peers | `peers.test.ts` |
| A joined host is trusted with its own sessions only: what it says it runs is type-checked and bounded, its answers are never served as a page, its conversations never stand for local ones; revoking or re-joining ends its connection at once; its sessions can't make its own ah act | `server/hostStreams.test.ts`, `server/hostLinks.test.ts`, `test/hosts.test.ts` |
| A session on a joined host asks the hub only for what's listed, only as itself: its own ah checks its secret, the hub checks it runs on that host and applies supervision; no shell on another machine, no sign-ins, hosts, files or settings (`server/hosts/asks.ts`) | `test/hosts-coordination.test.ts` |
| What you ask of a joined host itself (`?host=`) is a fixed list of this ah's own routes, answered under that machine's own folder rules. A session that says it is one can't ask it. **Whoever holds the host's own token can**, and any program of yours here does, an agent that leaves out its session's name too: it reaches the files and checkouts of the joined machines as it does those here. How a project's checkouts are set up is a person's alone to say, there too: the hub says what it found itself of who asks, never what a request says of itself, and the joined machine takes its word for a person signed in to it, by their device. A hub with sign-in off can't say who asks: where sign-in is on at the joined machine that's nobody's yes, and it gets the names of the project's variables only. A file from there is served sandboxed, under the hub's own list of types | `test/hosts-parity.test.ts` |
| A session's unfinished work goes to another machine only when asked for. What looks like a secret goes only when a person signed in ticked that file, or agreed to the commit it's in: never on the word of a session, the CLI or an API token, nor with a list somebody else accepted. It's looked at again as it's packed, and one that turned up since stops the move. **The look can miss a secret**, and the machine it leaves takes the hub's word that a person ticked: it can't see that itself | `test/hosts-move-work.test.ts`, `server/migrate/pack.test.ts`, `server/hosts/moveConsent.test.ts` |
| Work that arrives is untrusted: nothing in it runs (hooks, filters), nothing is written outside the checkout the move made or into `.git`, links aren't followed, and what isn't as it was said to be is refused | `server/migrate/pack.test.ts` |
| The copy kept of it is for you alone (mode 0600, gone after 30 days or with `ah kept rm`): sessions are refused, and its file names are in no log or alert. It has none of the secret files you ticked, but **a secret in an unpushed commit you agreed to send is in it** | `test/hosts-move-work.test.ts` |
| A preview of a session elsewhere reaches only ports that session's own processes listen on there | `test/hosts-parity.test.ts` |
| Usage reads only the agents' own transcripts on this host: no provider endpoints, no credentials; exports neutralise spreadsheet formulas | `server/usage.test.ts`, `test/usage.test.ts` |
| Recovery acts only on recorded evidence and only when switched on; it never changes model, provider or permission mode, never retries a credentials failure, types into a crashed agent's window only at a shell prompt and only that agent's own resume command, and is bounded per session and per host | `test/recovery.test.ts`, `server/recovery.test.ts` |
| Jobs act only as you could: behind the same sign-in, launching configured agents only (choices checked as New session does), a dangerous permission mode only with `allowDangerous`, every create/decide/resolve audited; transcript text filled into a job's message is data, never a scheduler instruction | `test/jobs.test.ts`, `server/jobs.test.ts`, `authz.test.ts` |
| Moving a session between hosts: the destination's incoming routes take only a machine token it issued (never a device sign-in), check every file's sha256, write only inside its own roots and its harness stores, never over an existing conversation; environment values, credential stores and keys never travel; the source is never deleted | `test/migrate.test.ts` |
| Voice: audio and its text go only to the speech and cleanup subscriptions chosen in Settings → Voice, each with its own key; audio is held in memory for the one request and never written; the activity log records that a dictation happened and its size, never the words; the cleanup model gets the transcript as tagged data with rules not to act on it | `server/voice.test.ts`, `test/voice.test.ts`, `authz.test.ts` |
| Files: configured roots only, symlinks resolved, uploads 0600, downloads sandboxed; media (`/api/fs/media`) also from `files.media`, read-only, pictures, video and sound only by the real path's extension; a linked file also from the agents' artifact folders (`files.artifacts`), read-only, never listed or written | `files.test.ts`, `server/files.test.ts` |
| Uploads stream to a hidden part file and take their name only when whole; size, upload-folder total and free disk space are capped (`uploads` in config); refused, cut or stalled uploads leave nothing behind; names can't leave the folder | `test/reliability.test.ts` |
| Removing a passkey ends every sign-in made with it, this device's own too, and closes its streams and terminals, those on joined hosts too; a sign-in under way with it, and a passkey or an app its device had begun to add, are refused. One whose passkey was removed before ah did this ends as ah starts. A sign-in from before ah kept its passkey's id, that another passkey of the same name may have made, ends only when you say so | `test/security/passkeys.test.ts`, `server/auth.test.ts`, `test/hosts.test.ts` |
| Setup codes spent only after a passkey verifies; throttling per mechanism/source | `server/auth.test.ts` |
| Unreadable auth state stops startup instead of starting empty | `server/auth.test.ts` |
| ah crashing or being killed never kills sessions | `test/tmux.test.ts` |

## Sensitive state on disk

All under `~/.local/state/ah/` (mode 0700 directory, 0600 files):

| File | Contains |
|---|---|
| `auth.json` | passkey and native-device public keys, hashed session and token secrets, scrypt password hash, the browser cache secret |
| `local-token` | the host CLI's bearer token (regenerated each start) |
| `peer-tokens.json` | tokens other hosts issued to this one |
| `ah.db` (SQLite via Prisma) | the session registry (titles, directories, conversation ids, queued messages), recent prompts (may contain anything you pasted — `promptHistory: 0` keeps none; Security → Clear prompt history), chat API keys and side-chat history (the API returns a key only masked, its first and last few characters), session environment variables (Settings → Environment; secret values are returned masked the same way, and every window ah starts gets them, so any agent you run can read them), and loose settings. First boot imports `sessions.json`/`prompts.json`/`sidechat.json` once when present; those legacy files are then unused |
| `audit.log` | sign-ins, failures, enrollments, and session actions (create, send, approve, kill, upload, subscription save/remove, environment variable save/remove by name, never value, voice dictations by size and subscription, never the words) |
| `server.lock` | nothing: the running server holds a lock on it, so a second one on this folder is refused |
| `push.json`, `vapid.json` | Web Push subscriptions, each tied to the browser sign-in that made it, and keys |
| `push-told.json` | Which browsers were told that a session needs you, with its title: they're told when it no longer does |
| `apns.json` | the native app's APNs device tokens, each tied to the native sign-in that registered it (dropped when that sign-in ends). The APNs signing key itself is wherever `apns.keyFile` points |
| `push-relay.json` | only with `pushRelay` set: each app sign-in's sealed ticket (this host can't read the device token in it), the secret its alerts are sealed with, and the key this host proves itself to the relay with |
| `runner.json` | on a joined host only: its hub's address, and this machine's token for it |
| `backups/` | copies of `ah.db` from before migrations. They hold the same secrets |
| `logs/` | the developer log, off by default: requests and the words of messages you send. Kept 3 days |
| `portable/`, `migrations/`, `outgoing/`, `moved/`, `snapshots/` | conversations and file snapshots kept for hand-offs, moves and going back. While a session moves with its unfinished work, that too |
| `kept/` | for 30 days, the unfinished work of sessions that moved to another machine: files, staged changes and unpushed commits |
| `drafts.json` | unsent composer text per session (may contain anything you typed or pasted), so it follows you between devices; cleared when sent or emptied, dropped after 14 days untouched |

Uploads go to `~/.cache/ah/uploads/` (0600), streamed to disk: by default up to 4 GB a
file, 20 GB for the folder, and never below 1 GB free on the disk (`uploads.maxBytes`,
`maxTotalBytes`, `minFreeBytes`; an upload that sends nothing for `idleMs`, 2 minutes,
is dropped). Part files a crash left behind are swept at the next start.

Previews (a session's dev server, `server/preview.ts`) are proxied on ports of their
own (47600–47699 by default), each published with `tailscale serve`. A preview requires the
same Serve identity and sign-in as ah, never forwards ah's session cookie or Tailscale
identity headers to the dev server, drops any `Set-Cookie` that would overwrite ah's, and
may be framed only by ah and itself. What it has open, live reload's socket included, ends
with the sign-in that opened it. Being another origin, the previewed page can't read
ah's pages; ah's exact-Origin check keeps it from writing to ah or opening a terminal.
Mappings a crashed ah left behind are removed at start (only ours: a port proxied to
itself).

In the browser, the GUI keeps the newest page of recently viewed conversations, and a
copy of the session list (titles, directories, statuses; refreshed every 20s at most), in
IndexedDB (`ah-feed-cache`) so a reload paints at once. Every record is AES-GCM
encrypted with a key the server derives from that device's sign-in (`cacheSecret` in
`auth.json`, HMAC'd with the session); the key is fetched after sign-in and never
stored. Signing out deletes the cache; a revoked or expired sign-in leaves only
ciphertext nobody can read, and the next sign-in clears it.

What you've written and the host doesn't have yet (drafts, a message on its way) is in the browser's
`localStorage` (`ah.words.*`), as notes are, and **not encrypted**: it has to be there in the step
that wrote it, and still be there if the sign-in runs out first. ah removes it as soon as the host has it.
"Lock now" hands it to the host if it can, then removes it, asking first about what the host doesn't
have; a sign-in revoked from elsewhere, or expired, leaves it on that device. Never sent, it goes when it's 30 days old
and pages opened on 30 different days have found it so.

**Removed means ah no longer has it, not that it's wiped from the disk.** A browser may keep what a page
stored and deleted readable in its own files for a while (measured in Chromium), out of ah's reach:
whoever can read this device's disk may find it there. Encrypt the disk of a device you may lose, or
write in a private window, whose storage the browser drops when it closes.

## Hardening checklist

- Limit who can reach the host in your Tailscale policy (admin console → Access controls). Port 443 is
  `ah`, and 47600–47699 are previews:

  ```jsonc
  "grants": [
    { "src": ["you@example.com"], "dst": ["my-host"], "ip": ["443", "47600-47699"] }
  ]
  ```

- Keep `files.roots` narrow. Add `"~"` only if you want your whole home browsable. The default list
  includes `/tmp`.
- Leave `peers` empty unless you use several computers, and prefer a list to `"auto"`.

## Outside agent registry

The registry is on where sign-in is on and the host is not joined; `AH_EXTERNAL_AGENTS=0` turns it off. `ah agent register` makes the key locally (0600 profile), the owner approves the join request in Needs you, and nothing sends before that approval. An Ed25519
proof identifies a key. It cannot identify a person or model. A registration code or a host
token lets a program request access. Only a signed-in person on a named device can grant it.
A grant names a Space on this host by ID. Removing the Space revokes that grant. Restoring
it requires fresh consent. Revoking an agent reserves its name and permanently retires its key.
The same name asked for again is a new agent with a fresh ID, inheriting none of the old
agent's threads, inbox or history, and the approval card says the name was revoked before.
One token or code leaves at most two join requests waiting (five on the host), and a request
lapses after four hours, so one program cannot fill Needs you and lock other joins out.

Agent headers select a separate verifier before general API routing, including on public
routes. They confer no browser, native, terminal, peer or session authority. Cookies,
authorization, Origin and session headers invalidate a signed request. Registration has
its own two exact POST targets with X-AH and either an existing CLI/API token or a separate
one-use code. A program running under the host account may also read that account’s keys
or full-access local token. This provides attribution within the protocol, not OS isolation.

Legacy claimed senders (a name said with the host token, never checked) are open by default
only until 1 March 2027. `AH_CLAIMED_SENDERS=0` closes them now; `=1` keeps them open past
that date. The approval card and the agent page say which state the host is in. Closed means
closed at admission, before routing: a caller nobody can name (a CLI/API token or a preview,
no session named, no person signed in) is refused every write on every route, a peer's and a
terminal WebSocket included, not only the routes that carry words. Signing in (and, from this
machine's own terminal with the local token, making a device code or setting the master
password, so the owner can always get in), registering,
reads, a named session and a signed-in person are unaffected.
