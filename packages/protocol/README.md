# packages/protocol — what the app and the server agree on

Nothing imports this at run time. The server (TypeScript, `apps/server`) and the app (Swift,
`apps/ios`) each keep their own code; this folder is the contract between them, as data, with
the tests on each side that hold that side to it. A change to anything here is an API change:
review it as one, and run both sides' checks (CI does, for any change under `packages/`).

| File | What it is | Written by | Checked by |
|---|---|---|---|
| [`api-routes.txt`](api-routes.txt) | Every HTTP route under `/api`, in match order | `AH_UPDATE_ROUTES=1 node --test server/routes.test.ts` | `apps/server/server/routes.test.ts`; the app's `scripts/backend-coverage.mjs` (every route has a way in from the app, or a stated reason) |
| [`wire-shapes.txt`](wire-shapes.txt) | Every field clients read, with its JSON type | `AH_UPDATE_CONTRACT=1 node --test test/contract.test.ts`, against a disposable real host | `apps/server/test/contract.test.ts` |
| [`errors.md`](errors.md) | Error `code`s clients act on | by hand | `apps/server/server/errors.test.ts` |
| [`versions.json`](versions.json) | `API_VERSION` and every feature's version, as the server announces them | `apps/server/test/protocol.test.ts` (`AH_UPDATE_CONTRACT=1`) | that test (server); [`check-app.mjs`](check-app.mjs) and `ProtocolFixtureTests.swift` (app) |
| [`quotes-in-place-cases.json`](quotes-in-place-cases.json) | How a message with quotes in it behaves, for both clients: what each step in the box gives, what's sent, and how a draft's text is read back ([the rules](../../docs/spec/04-session.md)) | by hand | `apps/server/test/message.test.ts`; the app's composer tests |
| `AppProtocol.requires` (in the app) | What this app needs of a host: its feature gates, but those it lists as `optional` | `node packages/protocol/check-app.mjs --write` | `check-app.mjs`; `ProtocolFixtureTests.swift` (this checkout's server serves it) |
| [`keymap.json`](keymap.json) | Every keyboard command's default chords, for both clients: `"ctrl+alt+shift+meta+key"` (that order; `Space` for the space bar; a two-key chord's steps spaced, `"ctrl+k ctrl+s"`). `browserTakes`: chords a browser keeps for itself (⌘N a new window, ⌘⌥I the inspector, ⌘F find in the page), which the web leaves out. `only`: a command one client has; `mac`: the Mac app's own (Mac Catalyst builds only); `macChords`: the Mac app's chords where they differ (⌘[ is Back there, so the previous session is ⇧⌘[), written in `Commands.swift` as `chords: onMac ? [the Mac's] : [the others']` | by hand | `apps/server/test/keymap.test.ts` (the web reads it; the app's `Commands.swift` holds the same chords, in order, and no chord runs two commands); `apps/ios/Tests/Core/KeymapTests.swift` (the app's catalog against it) |
| [`push.json`](push.json), [`push.mjs`](push.mjs) | [Alerts through the relay](#alerts-through-the-relay): a ticket and boxes both sides must read, and bad ones they must refuse, with reference code for the side each lacks. Its keys are public test values | `node packages/protocol/push.mjs --write` | `apps/relay/test/ticket.test.ts` (opens the ticket); `apps/server/test/push-box.test.ts` (seals the same boxes, byte for byte). `apps/ios/Tests/Core/PushSealsTests.swift` (seals a ticket that opens, reads the boxes, refuses the bad ones) |
| [`approve.json`](approve.json) | Which requests an iPhone alert may answer with Approve: dialogs as Claude Code draws them, the hook's open call, what the host sends of each, and yes or no | the dialogs by hand; what's sent, `AH_UPDATE_CONTRACT=1 node --test server/askLine.test.ts` | `apps/server/server/askLine.test.ts`; `apps/ios/Tests/Core/AlertApproveTests.swift` |
| [`quote-cases.json`](quote-cases.json) | Where a quote in one of your messages is from: the rule in words, and cases of a quote, the messages before it and the block it goes to. No route or field: each client finds it by itself | by hand | `apps/server/test/quoteSource.test.ts` (the rule) and `test/ui/quote-source.test.ts` (as the page draws them) |
| [`points-cases.json`](points-cases.json) | Which lists in a reply are points, what each opens with, and the pull request it's about, for both clients ([the rules](../../docs/spec/04-session.md)) | by hand | `apps/server/test/points.test.ts`; the app's Markdown tests |
| [`pull-stands.json`](pull-stands.json) | How a pull request a reply names is shown to stand: its mark, and that in words, for both clients | by hand | `apps/server/test/pullStands.test.ts`; the app's core tests |
| [`send-to-cases.json`](send-to-cases.json) | Send to…: whose summary it starts with, and what it writes in the box, for both clients ([SES-18](../../docs/spec/02-sessions.md)) | by hand | `apps/server/test/sendTo.test.ts`; `SendToWordsTests.swift` |
| [`room-cases.json`](room-cases.json) | Which of seven colors a project has by its name, and those colors in every theme. No route or field: each client works it out by itself ([DS-4](../../docs/spec/11-design-system.md)) | from the web's rule (`projectColor.ts`, `projectTones.ts`) | `apps/server/test/roomCases.test.ts`; `apps/ios/Tests/Core/ProjectColorTests.swift` |
| [`closing-ask-cases.json`](closing-ask-cases.json) | Which question a finished reply ends in gets its answers under it, and which answers, for both clients. A press writes them in the message box and sends nothing | by hand | `apps/server/test/closingAskCases.test.ts`; the app's Markdown tests |
| [`table-row-cases.json`](table-row-cases.json) | What a row of a table says when it's quoted by itself, and which columns are numbers, for both clients | by hand | `apps/server/test/tableRows.test.ts`; the app's Markdown tests |
| [`fixtures/`](fixtures) | The real answers the manifest was read from (hello, auth status, state, capabilities, create, send, queue, errors) and the `?delta=1` state stream the app subscribes to: a snapshot, then a patch. `house-*.json`: what's only there once another machine joined, pinned as `House …`. Machine paths, names and ports scrubbed | `contract.test.ts` (`AH_UPDATE_CONTRACT=1`) | `protocol.test.ts` (they hold exactly the pinned shapes); `apps/ios/Tests/Core/ProtocolFixtureTests.swift` (the app's own decoders, parser and reducer read them) |

What isn't pinned here is covered live: the transcript feed, terminal WebSocket frames and
close codes, the event streams' WebSocket (`/ws/live`, `apps/server/test/security/live.test.ts`), device enrollment and sign-in signatures, revocation, uploads and drafts run in
the app's integration suite against a disposable host built from this checkout
(`apps/ios/Tests/Integration`, `mise run integration`). The transport itself is described in
[`apps/ios/docs/native/TRANSPORT.md`](../../apps/ios/docs/native/TRANSPORT.md).

## Alerts through the relay

For the App Store app, which only its developer's Apple key may alert. The host seals the words for
the app; the app seals its device token for the relay ([`apps/relay`](../../apps/relay/README.md)).
Neither the relay nor Apple can read the words, and the host never learns the token. base64url has no
padding; keys are the 65 bytes `04 ‖ x ‖ y`.

**The ticket**, app → host → relay: `t1.<kid>.<base64url(enc ‖ ciphertext)>`.

- HPKE base mode (RFC 9180), DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-256-GCM: CryptoKit's
  `HPKE.Ciphersuite.P256_SHA256_AES_GCM_256`. `info` is `agent-house push ticket v1`, the
  authenticated data is `kid`, `enc` the 65 bytes of `encapsulatedKey`.
- Inside, JSON: `{ "v": 1, "token": <hex, lowercase>, "env": "sandbox" | "production", "sender": <what the host gave>, "iat": <seconds> }`.
- `sender` is the SHA-256 of a 32-byte key the host makes for that sign-in and proves to the relay
  on each send, so a ticket is no use to anyone else.
- `kid` names the relay's key. The app has two public keys built in, the one in use and the next, and
  takes none from a host: a bad host could hand it one of its own and read the token. When the
  relay refuses a ticket it seals to the other; when both are refused, Settings says the app needs
  an update.
- A ticket ends after 90 days. The app makes a new one as it connects, once the last is a week old.

**The box**, host → relay → Apple → app: `base64url(nonce(12) ‖ AES-256-GCM ‖ tag(16))`.

- The secret is 32 random bytes the app makes for that sign-in and gives the host with the ticket.
  The key is HKDF-SHA256 of it, no salt, `info` `agent-house push box v1`; the authenticated data is
  `ah-push/1/alert` or `ah-push/1/quiet`.
- Inside, always 2048 bytes: the JSON's length (2 bytes, big-endian), the JSON, zeros.
- The JSON is `{ "v": 1, "at": <seconds>, "aps": …, "ah": … }`: the payload a host with an Apple key
  of its own sends Apple (`apps/server/server/apns.ts`). The app applies `aps` itself (title, body,
  badge, `thread-id`, `interruption-level`, `category`) and takes the older alert with the same
  `thread-id` away.
- The app takes no box for new whose `at` is over an hour old; the placeholder stays.

**What Apple delivers:** `{ "aps": …, "ah": { "v": 2, "box": … } }`, with the words "Agent House:
Something needs a look" and `mutable-content` for an alert, `content-available` alone for a quiet one.

**On the phone** the extension runs with the screen locked: the secret is in the Keychain group it
shares with the app, readable after the first unlock and on this device only
(`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`), so in no backup. Before the first unlock after a
restart it can't be read, and the placeholder stays. A box names no host: the app tries the secret
of each, and only the right one opens it.

**Turning it on**, over the connection the app has (feature `pushRelay` 1; the app's own sign-in only):

| Route | |
|---|---|
| `GET /api/push/relay` | `{ configured, sender, registration }`. `configured`: this host has a relay (false where it has an Apple key of its own). `sender`: for the ticket. `registration`: null while off, else `{ events: { waiting, done }, preview: "full" \| "private", at, stopped }` |
| `PUT /api/push/relay` | `{ ticket, secret, events, preview }`, on every new ticket or changed choice; answers as GET. 409 when no relay is set |
| `POST /api/push/relay/test` | An alert to this device now. `{ outcome }`: `sent`, `ticket`, `gone`, `slow_down` or `relay_unavailable`. Its box says `event: "test"`, with an empty route |
| `DELETE /api/push/relay` | Off. Signing out does it too |

`stopped` says why nothing is sent any more: `ticket`, the relay refused it (seal another, with the other
key if this one was new), or `gone`, Apple no longer takes the device token (ask iOS for it again). A PUT
clears it. Quiet boxes hold `{ aps: { "content-available": 1 }, ah: { event: "resolved", route, waiting, … } }`,
or `{ aps: { badge } }` alone.

## Rules

- **Additive only.** A field may be added; never removed, renamed, retyped or made nullable.
  Installed apps decode strictly and can't be updated in step with a host.
- **`API_VERSION` stays 28.** The app accepts exactly one value
  (`HubStateDTO.supportedAPIVersion`); a host that sends another is refused by every installed
  app. New abilities get a feature (or a feature version bump) in
  `apps/server/server/features.ts`, and the app asks `supports("feature", version:)`.
- **The app tolerates an older host.** Anything the app reads that an older host doesn't send
  is optional on the Swift side, behind its feature where it's a new route.

## The app's releases and the host they need

What a build of the app needs of a host is `AppProtocol.requires`
(`apps/ios/Sources/Networking/AppProtocol.swift`): every feature it gates on, at the highest
version it asks for. [`check-app.mjs`](check-app.mjs) holds it to the app's `supports(...)`
calls (`--write` rewrites it), so it can't drift. A gate no host has to pass is listed by hand in
`AppProtocol.optional` instead (the same check holds it to a gate, and out of `requires`): a host
without it is offered nothing for it and isn't behind. A host that announces less still works,
each gate falling back, but it's behind the app: the app says so and offers to update it,
sending `requires` to `POST /api/system/update`, which moves the host's checkout only to a
GitHub main that announces them (`apps/server/server/update.ts`).

An App Store release is tagged on the main commit it was built from, `ios/v<version>`.
The release automation does it itself on a confirmed submission, on the exact
commit the submitted Xcode Cloud build came from. A version submitted by hand
needs the same tag by hand, or a host's list of app releases goes stale
(it sat at 1.1.2 while 1.1.8 was installed, for want of these tags):

```bash
scripts/tag-app-release.sh 1.2 <commit> --push   # checks MARKETING_VERSION and that it's on main
```

At that commit the app, its `requires` and the server it was tested against are one tree.
A host's Settings → System lists the releases its checkout contains (`appReleases` in
`GET /api/system/version`), and `git show ios/v1.2:apps/ios/Sources/Networking/AppProtocol.swift`
says what release 1.2 asks of any host. Because the contract is additive, every later main
serves it too.

## Changing the contract

```bash
mise run protocol:update   # regenerate routes, shapes, versions and fixtures from a disposable host
git diff packages/protocol # the API change, to review
mise run protocol:check    # the server's tests of it, and the app's sources against it
mise run ios:test:core     # the app decodes the new fixtures (Swift)
mise run integration       # the app against a live host from this checkout (Swift + tmux)
```

## Why not OpenAPI or generated clients

Considered and left for later. The server's routes are regex tables with hand-written
validation, so an OpenAPI document would be a second hand-kept description, not a source.
The SSE state stream (snapshot, patches, `windowsDelta`) and the terminal WebSocket don't fit
OpenAPI. And the Swift models are deliberately uneven (strict where every host sends a field,
optional where older ones don't), which generated code would flatten. Pinning what the server
really sends, and decoding those exact bytes in the app, catches drift in both directions
without rewriting either side. Once routes declare their schemas in code, generate the
manifest (and an OpenAPI document for the HTTP part) from those declarations.

### Outside agent protocol v1

The registry uses its own routes in [api-routes.txt](api-routes.txt). It does not change API_VERSION. The CLI is `ah agent register|status|targets|inbox`, `ah send|mail send --as PROFILE`, and inside a session `ah agent threads|reply` (MCP: `external_threads`, `external_reply`). Neither the agent key nor a registration code is
accepted as a sign-in. Every base64url value here is unpadded and canonical.

1. POST `/api/agent/v1/register/challenge` with `X-AH: 1` and either the CLI/API bearer or
   `X-AH-Registration-Code`. Send neither cookies nor Origin or session headers. The response
   carries `hostId` and a one-use `challenge` valid for 120 seconds.
2. POST `/api/agent/v1/register` with the same credentials and a JSON object containing
   `challenge, publicKey, name, type, icon, about, spaceIds, signature`. Use empty strings
   for missing display fields. Sign five UTF-8 lines joined by LF with no final LF.
   In order these are `ah-agent-register-v1`, challenge, hostId, raw 32-byte Ed25519 public
   key in base64url, and `JSON.stringify([name,type,icon,about,spaceIds])` using canonical
   display values. The 202 response contains `id, agentId, keyId`. No access until approval.
3. Sign GET `/api/agent/v1/register/<id>/status` with the requesting key. Active keys can
   GET `/api/agent/v1/me` or `/api/agent/v1/targets`. Signed requests carry `X-AH-Agent`,
   `X-AH-Key`, `X-AH-Time`, `X-AH-Request-Id` and `X-AH-Signature` only for identity.
   The nine lines are `ah-agent-v1`, hostId, agentId, keyId, uppercase method, exact request
   target, decimal Unix seconds, request ID, lowercase hex SHA-256 of the raw body. The
   Ed25519 signature is base64url. Use a fresh ID per read. The host accepts five minutes
   of clock difference and remembers reads through expiry in memory, lost on restart.
   [Public test vector](external-agent.json) covers a signed write with UTF-8 content.

Use the separate owner routes under `/api/external` to list pending proofs, grant exact
Space IDs (empty string explicitly selects sessions with no Space), or deny, pause,
resume and revoke. One token or code leaves at most two requests pending (five on the
host) and a request lapses after four hours. The list's pending rows carry `wasRevoked`
where the name was an agent here before, and its `claimed` object says whether legacy
claimed senders are open on this host and when that default flips (1 March 2027;
`AH_CLAIMED_SENDERS=0` closes them now, `=1` keeps them open). Approving the same exact
revoked name with a fresh key starts a new agent with a fresh ID and only newly selected
grants: it inherits none of the old agent's threads, inbox or history. A retired key
stays retired.

**Signed messages and replies.** POST `/api/agent/v1/messages` with `X-AH: 1`, the five
signature headers and a JSON object `{to,body,intent?}`. Use an exact local session UID
and at most 131072 bytes for the whole request. The original receipt contains
`id, threadId, seq, state`. Retrying signs the same bytes and request ID with a fresh
timestamp. The response is the original receipt, even after delivery, for seven days:
past that the request ID may name a new message again. GET
`/api/agent/v1/messages/<id>` reads the current status. The queue accepts ten outstanding
messages per target, fifty outstanding per agent across targets, twenty new messages
per agent per minute, and sixty signed write attempts per agent per minute, replays and
refused targets included.

The owner can GET `/api/external/agents/<id>/thread?targetUid=<uid>` (omit the filter
for all targets, use `before` for older pages) and POST `/api/external/threads/<id>/reply`
with `{body,clientId}`; the session a thread named answers through
POST `/api/external/threads/<id>/session-reply` the same way (`ah agent reply`, MCP
`external_reply`), and no other session may. A reply's `clientId` stands for one reply
for seven days, like a signed message's request ID. The answer goes directly to the
outside agent, even if the target has stopped. An agent signs GET `/api/agent/v1/inbox?after=0&wait=25` with the exact
query as sent. A page returns up to 50 replies in increasing sequence order and the next
`after`. Wait is optional and capped at 25 seconds. Reading never consumes a reply.
