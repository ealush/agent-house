import Foundation

/// What this build of the app needs of a host, beyond API `HubStateDTO.supportedAPIVersion`:
/// every feature it gates on (`supports(name, version:)`) at the highest version it asks for,
/// but those in `optional`.
/// A host that announces less still works (each gate falls back), but it's behind this app:
/// the app says so and offers to update it (`POST /api/system/update`, which sends these so
/// the host only moves to a server that announces them).
///
/// Generated from the app's own gates and held to them by `packages/protocol/check-app.mjs`
/// (`--write` rewrites the block), so it can't drift. An App Store release is tagged
/// `ios/v<version>` (`scripts/tag-app-release.sh`): at that commit this list, the app and the
/// server it was tested against are one tree.
enum AppProtocol {
    static let requires: [String: Int] = [
        // BEGIN requires (check-app.mjs --write)
        "answerOnce": 2,
        "attachedTerminal": 2,
        "checkoutSetup": 2,
        "checkouts": 1,
        "draftParts": 1,
        "fleet": 1,
        "folderFiles": 1,
        "hostPresets": 2,
        "houseUpdate": 1,
        "interruptions": 1,
        "jobs": 1,
        "logging": 1,
        "media": 1,
        "multiHostExecution": 9,
        "notes": 2,
        "notices": 1,
        "passkeySignIns": 1,
        "portable": 1,
        "relaunchInterrupt": 1,
        "replyUserAt": 1,
        "resumeInPlace": 1,
        "reviewChecks": 1,
        "reviewContext": 1,
        "reviewKnownPulls": 1,
        "reviewLinks": 1,
        "reviewMergePlan": 1,
        "reviewPost": 1,
        "reviewPullStates": 1,
        "reviewPulls": 1,
        "reviewReady": 1,
        "reviewShownCommit": 1,
        "reviewVerdict": 1,
        "serverUpdate": 1,
        "spaceChief": 1,
        "spaces": 4,
        "subagents": 1,
        "supervision": 1,
        "trustOnce": 1,
        "unsent": 1,
        "usage": 2,
        "voice": 2,
        // END requires
    ]

    /// What the app gates on and no host has to have: one without it offers nothing for it, and isn't
    /// called behind. By hand; `check-app.mjs` holds each to a gate, and keeps it out of `requires`.
    static let optional: [String: Int] = [
        // BEGIN optional
        // Alerts through the relay: it joins `requires` once they're on for everyone. Till then no host is behind for them.
        "pushRelay": 1,
        // A host can have it turned off (`AH_MOVE_WORK=0`), which no update changes.
        "moveWork": 1,
        // How a question ended: without it the app asks for each (`GET /api/jobs/runs/:id`).
        "askUser": 2,
        // What Send To used last: without it each device keeps its own.
        "summaryUsed": 1,
        // Outside agents joining: a host can have it turned off (`AH_EXTERNAL_AGENTS=0`), which no update changes.
        "externalAgents": 2,
        // END optional
    ]

    /// What `features` (a host's announced versions; nil from one that predates them) lacks
    /// of `requires`, as "name version", by name. Empty: the host serves everything this app does.
    static func missing(from features: [String: Int]?) -> [String] {
        requires.keys.sorted().compactMap { name in
            let needed = requires[name]!
            return (features?[name] ?? 0) < needed ? "\(name) \(needed)" : nil
        }
    }

    /// Each of `requires` in people's words, as what a host behind this app doesn't have: what's said
    /// instead of its id. A gate without one fails `everyFeatureThisAppNeedsHasAName`.
    static let names: [String: String] = [
        "answerOnce": "refusing an answer meant for an earlier request",
        "attachedTerminal": "a terminal beside each session",
        "checkoutSetup": "setting up agents’ new working copies",
        "checkouts": "separate working copies for agents",
        "draftParts": "quotes kept in a draft",
        "fleet": "agents’ shared tasks and mail",
        "folderFiles": "file suggestions before a session starts",
        "hostPresets": "each machine’s own agents and models",
        "houseUpdate": "updating every machine at once",
        "interruptions": "bringing back sessions that were cut off",
        "jobs": "scheduled jobs",
        "logging": "the developer log",
        "media": "playing video and sound",
        "multiHostExecution": "everything for sessions on other machines",
        "notes": "the sessions a note started",
        "notices": "notices from your agents",
        "passkeySignIns": "signing browsers out with their passkey",
        "portable": "continuing in another agent",
        "relaunchInterrupt": "restarting an agent while it works",
        "replyUserAt": "sorting by your latest message",
        "resumeInPlace": "restarting an agent that quit",
        "reviewChecks": "a pull request’s checks",
        "reviewContext": "a pull request’s history",
        "reviewKnownPulls": "links from pull request numbers",
        "reviewLinks": "reviews opened from a GitHub link",
        "reviewMergePlan": "safer merging of a whole stack",
        "reviewPost": "posting your findings to GitHub",
        "reviewPullStates": "how a reply’s pull requests stand",
        "reviewPulls": "opening a pull request from a session",
        "reviewReady": "marking a whole stack ready",
        "reviewShownCommit": "reviewing exactly the code you read",
        "reviewVerdict": "approving on GitHub",
        "serverUpdate": "updating itself from the app",
        "spaceChief": "a Chief of Staff for a whole Space",
        "spaces": "renaming a Space",
        "subagents": "subagents’ conversations",
        "supervision": "agents that supervise others",
        "trustOnce": "asking about a folder only once",
        "unsent": "a warning when a message may not have arrived",
        "usage": "token usage",
        "voice": "reading aloud",
    ]

    /// What's `missing` (as `missing(from:)` says it), for a sentence: two at most, then how many more.
    /// One without a name is only counted; none with a name is "some newer parts". Never an id.
    static func inWords(_ missing: [String]) -> String {
        let named = missing.compactMap { entry in names[String(entry.prefix { $0 != " " })] }.prefix(2)
        guard !named.isEmpty else { return "some newer parts" }
        let more = missing.count - named.count
        let said = named.joined(separator: more > 0 ? ", " : " and ")
        return more > 0 ? "\(said) and \(more) more" : said
    }
}
