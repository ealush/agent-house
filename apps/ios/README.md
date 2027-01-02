<img src="docs/native/assets/app-icon-light.svg" width="96" height="96" alt="Agent House's icon: an arrow up that reads as a house">

# Agent House, the native app

Native iPhone, iPad and Mac client for [Agent House](../../README.md), in the same repository as its server: your agent sessions, their asks, transcripts and terminals, the iPad workspace, stack review and settings, as a UIKit + SwiftUI app.

**Stack:** iOS/iPadOS 26+, Swift 6 (complete strict concurrency), UIKit lifecycle/scenes/navigation/keyboard, SwiftUI content in `UIHostingController`, Observation, GRDB 7.11.1, SwiftTerm 1.99.1, Keychain and the Secure Enclave. The `ah` host stays the authority for sessions and agents.

Start with [ARCHITECTURE](docs/native/ARCHITECTURE.md), [TRANSPORT](docs/native/TRANSPORT.md) and [DECISIONS](docs/native/DECISIONS.md). What the app does is in the [product spec](../../docs/spec/README.md), with the server's and the web app's.

The port from the web app left records, which are history now: [AUDIT](AUDIT.md), [SPEC](SPEC.md), [WORKSPACE-SPEC](WORKSPACE-SPEC.md), [PARITY](docs/native/PARITY.md), [TEST-MATRIX](docs/native/TEST-MATRIX.md) and [RISKS](docs/native/RISKS.md).

To install the app and set up a host for it, follow the [install guide](../../docs/install.md) (it's [on the App Store](https://apps.apple.com/app/agenthouse/id6834570872)). This page is for building it.

## Status

- **iPhone and iPad:** [on the App Store](https://apps.apple.com/app/agenthouse/id6834570872).
- **Mac:** [a DMG](https://github.com/ealush/agent-house/releases/latest/download/Agent-House.dmg), signed and notarized, on GitHub Releases.
- **CI** builds the app, runs its unit tests on Linux and on an iOS simulator, and runs its client against a real `ah` server. UI tests that need a demo host are run by hand (`scripts/demo/`).

## On a Mac

Xcode 26+, an iOS 26+ simulator runtime, XcodeGen 2.44+.

```bash
brew install xcodegen
./scripts/bootstrap.sh          # generate AgentHubNative.xcodeproj, resolve packages
./scripts/verify.sh             # static checks + unit and UI tests on a simulator
./scripts/mac-install.sh        # the Mac app, built and put in /Applications (--dmg: a DMG too)
```

The Mac app ships outside the App Store, as a Developer ID-signed, notarized DMG on GitHub Releases: [docs/native/MAC-RELEASE.md](docs/native/MAC-RELEASE.md).

To run it on a device, copy `Config/Local.xcconfig.example` to `Config/Local.xcconfig` and put in your own team and bundle ID. It needs a paid team: a free one can't sign Push Notifications or Time Sensitive Notifications. With a free one, take both out of `Config/AgentHubNative.entitlements`, and the app alerts you only while it runs. For notifications from your host, [give it your key](../../docs/apps.md#use-your-own-apple-key).

## On Linux, or anywhere with Swift 6

```bash
./scripts/verify.sh --static    # workspace, links, plists, provenance
swift test                      # every non-UI source
./scripts/integration.sh        # against a disposable host from this repository's server
```

`Package.swift` compiles all of `Sources` except `Features` and `Platform` (the UIKit/SwiftUI layer) as one module, so the models, keyboard routing and persistence run in plain `swift test`.

## Shipping

Follow the repository's [AGENTS.md](../../AGENTS.md) and [CONTRIBUTING.md](../../CONTRIBUTING.md): stacked pull requests, one logical change each, never directly to `main`.
