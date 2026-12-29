import Foundation

/// Settings > Notifications on alerts through the relay: what there is to offer, and how it stands, in words.
enum RelayOffer: Equatable, Sendable {
    /// Nothing drawn: the host has no relay (or an Apple key of its own), or this build knows none.
    case none
    /// Said, not offered: Apple would refuse this build's token at the relay.
    case developmentBuild
    case offered

    init(_ status: RelayStatus?, keys: [PushTicket.RelayKey] = PushTicket.RelayKey.builtIn, environment: String) {
        guard !keys.isEmpty, status?.configured == true else { self = .none; return }
        self = environment == "production" ? .offered : .developmentBuild
    }
}

enum RelayWords {
    static let developmentBuild = "This build is signed for development, so it can’t be alerted while it’s closed. The ones from the App Store and TestFlight can."

    /// A host with neither an Apple key of its own nor a relay. No word of a key: one of theirs works only with an app they sign.
    static func onlyWhileOpen(_ host: String) -> String {
        "\(host) can’t alert this device while the app is closed. Agent House tells you itself while it’s running."
    }

    /// What the relay sees, and what it doesn't.
    static func sees(_ host: String) -> String {
        "\(host) seals each alert for this device, and a relay passes it on to Apple. Neither can read it. The relay sees this device’s address at Apple, \(host)’s internet address, the time, and whether it’s an alert or a silent update."
    }

    /// Something to know while it's switched on. Nil: it's on and working, or not known yet.
    static func trouble(_ state: RelayAlerts.State?) -> String? {
        switch state {
        case nil, .on, .off: nil
        case .developmentBuild: developmentBuild
        case .needsUpdate: "The relay no longer takes this version of Agent House. Update the app to be alerted while it’s closed again."
        case .tokenGone: "Apple no longer takes this device’s address, so nothing is sent. iOS has been asked for a new one."
        }
    }

    /// How a test alert went (`POST /api/push/relay/test`).
    static func test(_ outcome: String, host: String) -> String {
        switch outcome {
        case "sent": "Sent. It should be here in a few seconds."
        case "ticket": "The relay didn’t take it. This device has given \(host) a new pass: try once more."
        case "gone": "Apple no longer takes this device’s address. iOS has been asked for a new one: try again in a minute."
        case "slow_down": "Too many alerts just now. Try again in a few minutes."
        case "relay_unavailable": "\(host) couldn’t reach the relay. Until it can, nothing arrives while the app is closed."
        default: "It wasn’t sent."
        }
    }
}
