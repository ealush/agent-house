# AGENTS.md — Agent House

One product, one repository: the self-hosted server (`ah`) with its web client and CLI, and
the native iPhone, iPad and Mac app that talks to it. Changes land as stacked pull requests, one logical
change each, every layer green on its own with proof.

## Layout

| Path | What it is | Built and tested with |
|---|---|---|
| `apps/server/` | The `ah` server (Node 26, TypeScript run directly: `server/`), the React web client (`web/`), the CLI and hooks (`bin/`), the SQLite schema and migrations (`prisma/`), their tests (`test/`, `server/*.test.ts`), the systemd units (`contrib/`). One pnpm package | pnpm |
| `apps/relay/` | The relay that passes sealed alerts from hosts to Apple: a Cloudflare Worker, [online, and used by no host yet](apps/relay/README.md). Its packages and lockfile are its own, so no `ah` install downloads them | pnpm |
| `apps/ios/` | The native app: Swift 6, UIKit + SwiftUI, Observation, GRDB, SwiftTerm. `Package.swift` is its portable half (everything but `Sources/Features` and `Sources/Platform`); `project.yml` generates the Xcode project | SwiftPM, XcodeGen, xcodebuild |
| `docs/` | User guides ([index](docs/README.md)), the product spec (`docs/spec/`, both clients), the server's architecture | — |
| `bin/` | `ah.js`, `ah-hook.js`: the stable entry points installs already use (the systemd unit's `node bin/ah.js serve`, hooks written by `ah hooks install`). They only import `apps/server/bin`; keep them | — |
| `installer/` | The `agenthouse` npm package behind `npx agenthouse` (owner's preference order `agenthouse`, `ahouse`, `ai-house`, scoped `@ealush/agenthouse` only if all fail; unscoped `agenthouse` differs from the taken `agent-house` in punctuation only, which npm may refuse at bootstrap): checks the machine, clones this repository at the `installer/v<version>` release tag after verifying an existing checkout's origin, hands over to `ah setup`. No dependencies; published from that tag through npm trusted publishing (`.github/workflows/publish-installer.yml`, owner-approved `npm` environment), never with a token; see `installer/PUBLISHING.md` | node --test |
| `packages/protocol/` | The contract between the app and the server: route, shape, error and version pins, and real captured answers | the server's tests (Node) and the app's (Swift) |
| `packages/design/` | Palettes and status colors as data, for both clients | — |
| `site/` | The landing page, <https://ealush.com/agent-house/>: `src/` (content, CSS, a little JS), `assets/`, and `build.mjs`, which needs only Node. [Its guide](site/README.md) | node |
| `scripts/` | Workspace scripts: `check.sh` (every check), what CI runs | — |
| `mise.toml` | Tool pins and the task interface below. It calls the tools; it builds nothing itself | mise |

Each app keeps its own guide: [`docs/architecture.md`](docs/architecture.md) for the server (its paths are inside `apps/server`)
(layers, the functional core, routes, errors, contracts) and
[`apps/ios/AGENTS.md`](apps/ios/AGENTS.md) for the app. They're binding; this page only adds
what spans both.

Neither app depends on the other at build or run time. The server deploys on Linux with no
Xcode; the app builds with Apple's tools alone. Only tests and scripts cross the line: the
app's integration suite starts a disposable server from this repository, and the server's
contract manifests pin what the app reads.

## How the app and the server talk

The server listens on loopback only; Tailscale Serve carries every other device to it.

- **HTTP JSON under `/api`**: browsers sign in with passkeys (cookies); the app enrolls a
  P-256 device key with a one-time setup code and sends `Authorization: Bearer`, `X-AH: 1` on
  writes. Details: [`apps/ios/docs/native/TRANSPORT.md`](apps/ios/docs/native/TRANSPORT.md),
  [`SECURITY.md`](SECURITY.md).
- **SSE**: `/api/events` (the whole state, then patches), a session's transcript feed.
- **WebSocket**: `/ws/@<window>`, a terminal; `/ws/live`, all of a web page's event streams over one
  connection (`server/live.ts`), since a browser keeps only six to an address over plain http.
- **Versioning**: `API_VERSION` (`apps/server/server/core.ts`) must equal what installed apps accept
  (`HubStateDTO.supportedAPIVersion`): never bump it. New abilities are announced per feature
  in `apps/server/server/features.ts` and read by the app with `supports("<feature>", version:)`.

The contract lives in [`packages/protocol`](packages/protocol/README.md), as data both sides
are tested against (nothing imports it at run time): every route (`api-routes.txt`), every
field clients read with its type (`wire-shapes.txt`), error codes (`errors.md`), the API and
feature versions (`versions.json`), and the real answers and state stream those were read
from (`fixtures/`). The server's tests regenerate and check them against a disposable host;
the app decodes the fixtures with its own decoders (`ProtocolFixtureTests.swift`), and
`check-app.mjs` holds its accepted API version and feature gates to `versions.json`. Changes
are additive only: a field may be added, never removed, retyped or made nullable, because
installed apps decode strictly.

## Commands

`mise tasks` lists them all. Without mise, each is the command in `mise.toml`; the root
`package.json` forwards the familiar `pnpm dev`, `pnpm test`, `pnpm build` … to `apps/server`
(its `build` links new dependencies first, so it's the safe one after a pull).

| | |
|---|---|
| `mise run setup` | `pnpm install` at the root (the workspace: builds node-pty, generates Prisma); on macOS also `ios:bootstrap` |
| `mise run server:dev` · `server:start` | The server on 127.0.0.1:7681 (dev: `--watch` and Vite) |
| `mise run server:typecheck` · `server:build` · `server:test` · `server:test:ui` · `server:test:security` · `server:prisma` | Typecheck, web build, server tests (real tmux), the page in Chromium, the attack suite, schema vs migrations |
| `mise run ios:static` · `ios:coverage` | The app's portable static checks; every server route reachable from the app |
| `mise run ios:test:core` | `swift test` on the portable package (Linux or macOS) |
| `mise run ios:bootstrap` · `ios:build` · `ios:test` | Generate the Xcode project; simulator + Mac Catalyst build; `verify.sh` (simulator unit + UI tests) — macOS |
| `mise run mac:install` · `mac:dmg` · `mac:release` | The Mac app into /Applications; a DMG of it; a Developer ID-signed, notarized DMG on GitHub Releases (`apps/ios/docs/native/MAC-RELEASE.md`) — macOS |
| `mise run relay:test` | The relay's typecheck and tests, against a stand-in for Apple; no account, nothing deployed |
| `mise run protocol:check` · `protocol:update` | The contract in `packages/protocol`: check both sides against it; regenerate it from a disposable host |
| `mise run integration` · `integration:review` | The app against a disposable real host built from this checkout |
| `mise run site:build` · `site:dev` | The landing page into `site/dist`; the same, served on 127.0.0.1:4173 |
| `mise run conformance` | ah against the agents' real CLIs on a disposable host (spends a little of their quota); run by ah itself when an agent's CLI updates ([`docs/conformance.md`](docs/conformance.md)) |
| `mise run check` | Everything this machine can run, then what it couldn't and why |

## A change on both sides

1. Change the server, additively. A new ability gets a `features.ts` entry (or a version bump
   of its feature); never change `API_VERSION`.
2. `mise run protocol:update`, then review `git diff packages/protocol`: that diff is the API
   change.
3. Change the app: its call, its decoding (optional for anything an older host doesn't
   send), and gate it on `supports(...)` so it still works against an older host.
4. `mise run protocol:check` (pins, fixtures, the app's version and gates, and every route
   reachable from the app), `mise run ios:test:core` (the app decodes the new fixtures),
   `mise run integration`, then `mise run check`.
5. Land server and app in one stack, server layers first.

## CI

One workflow, [`.github/workflows/ci.yml`](.github/workflows/ci.yml). A pull request runs what
its files can break ([`scripts/ci-changes.sh`](scripts/ci-changes.sh)): `apps/server` and the
root `bin/` run the server's jobs (tests, browser, security); `apps/ios` runs the app's (`swift
test` on Linux, `verify.sh` on macOS); `apps/relay` runs its own; `packages/protocol`, the workspace files, CI itself and
the few app files the server's tests read run everything; the app-against-server `integration` runs for either side; `contract` (the
app's static checks, its feature gates against the server's, every route reachable) always
runs. Docs alone run only `contract`. Pushes to `main` run everything. `ci-ok` is the check to
require: it passes only when every job the changes need succeeded, so one that was cancelled or
never got a runner fails it ([`scripts/ci-ok.mjs`](scripts/ci-ok.mjs)), and it lists the ones they
didn't need. A new job goes in its `needs` and in that script's list; a test holds the two together.

The landing page is published by [`.github/workflows/site.yml`](.github/workflows/site.yml) when `site/`
or the README changes on `main`; `contract` builds it on every pull request.

TestFlight builds come from Xcode Cloud, not this workflow: it runs
`apps/ios/ci_scripts/ci_post_clone.sh` (beside the generated project, where Xcode Cloud looks
for it). The Mac app's DMG comes from [`.github/workflows/mac-release.yml`](.github/workflows/mac-release.yml),
which runs only by hand (a `mac/v*` tag, or Run workflow): never on a pull request or `main`, so
CI needs none of its signing secrets.

[`.github/workflows/app-store-release.yml`](.github/workflows/app-store-release.yml) can submit the app
to the App Store every three days. It's off until the owner sets the repository variable
`AH_AUTO_RELEASE` ([how](apps/ios/docs/app-store-auto-release.md)): never set it, or run it, on your own.

## Boundaries that don't move

- The server binds loopback only and never changes its own exposure; no plain-http fallback.
- Restarting `ah` never ends sessions: tmux belongs to `ah-tmux.service`.
- Never spoof Origin or Tailscale identity headers, reuse the host's CLI token in the app,
  or loosen admission (`apps/server/server/admission.ts`) outside its tests. One exception, the
  owner's decision of 27 December 2026: the app may sign out (`POST /api/auth/logout`, that path
  exactly) without an Origin when its sign-in is idle and only its alerts go on.
- Secrets stay out of the tree, logs, fixtures and generated files: device keys in the
  Keychain, the APNs `.p8` beside the host config, App Store Connect keys in `~/.config`.
- State is the user's: `~/.local/state/ah` (SQLite, registry), `~/.config/ah`, tmux. Nothing
  here resets, moves or migrates it except the committed Prisma migrations at startup.
- Bundle IDs, signing team, entitlements and Keychain groups (`apps/ios/Config`) change only
  on purpose.

## Done means

`mise run check` passes, with every skipped line named in the PR and run where it can be (the
Mac for `ios:test`). Never report a check you didn't run, and never skip or weaken a test to
get green.
