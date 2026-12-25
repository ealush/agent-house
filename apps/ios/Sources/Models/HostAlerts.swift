import Foundation

/// Alerts from one host that go through the relay (packages/protocol/README.md, "Alerts through the relay"):
/// this device's token sealed for the relay, and the secret its words are sealed with.
@MainActor
struct RelayAlerts {
    enum State: Equatable, Sendable {
        case on
        case off
        /// Signed for development: Apple would refuse its token at the relay, so none is sealed.
        case developmentBuild
        /// The relay refused every key this build has.
        case needsUpdate
        /// Apple no longer takes the device token: iOS has to give one again first.
        case tokenGone
    }

    /// A ticket is made again once it's this old, as the app connects. The relay takes one for 90 days.
    static let renewAfter: TimeInterval = 7 * 24 * 3600

    let api: APIClient
    let origin: String
    let signIns: PushSignIns
    var keys: [PushTicket.RelayKey] = PushTicket.RelayKey.builtIn

    /// The host has this device's ticket, as far as this device knows.
    var known: Bool { (try? signIns.all()[origin])?.sealed != nil }

    /// Brings the host in step. Nil: this host doesn't alert through a relay.
    /// - Parameters:
    ///   - announced: the host says it can (feature `pushRelay`).
    ///   - askedAgain: iOS was asked for the token again since Apple refused it, and this is its answer.
    func sync(token: Data, environment: String, preferences: DevicePreferences.Notifications, announced: Bool, askedAgain: Bool = false, now: Date = Date()) async throws -> State? {
        // One it's on with is asked before its state has come in, too.
        guard !keys.isEmpty, try announced || signIns.all()[origin] != nil else { return nil }
        let status: RelayStatus
        do {
            status = try await api.relayStatus()
        } catch let error as APIError {
            guard case .notFound = error else { throw error }
            try signIns.set(nil, origin: origin)
            return nil
        }
        // It has an Apple key of its own, or no relay.
        guard status.configured, let sender = status.sender else {
            try signIns.set(nil, origin: origin)
            return nil
        }
        let wanted = preferences.enabled && preferences.whileClosed
        guard wanted, environment == "production" else {
            if status.registration != nil { try await api.unregisterRelay() }
            try signIns.set(nil, origin: origin)
            return wanted ? .developmentBuild : .off
        }

        // From here to the request nothing waits, so two of these at once keep one secret.
        let held = try signIns.all()[origin]
        var mine = held?.sender == sender ? held! : PushSignIn(sender: sender, secret: PushBox.newSecret())
        let fresh = mine.sealed.map { abs(now.timeIntervalSince($0.at)) < Self.renewAfter } ?? false
        let sameToken = mine.sealed?.token == PushSignIns.hash(token)
        mine.refused = mine.refused.filter { abs(now.timeIntervalSince($0.value)) < Self.renewAfter }
        let stopped = status.registration?.stopped
        if stopped == "gone", sameToken, !askedAgain { return .tokenGone }
        // An old ticket may only have run out; a fresh one was sealed to a key the relay no longer takes.
        if stopped == "ticket", fresh, let sealed = mine.sealed { mine.refused[sealed.kid] = now }

        let events = RelayRegistration.Events(waiting: preferences.needsYou, done: preferences.finished)
        let preview = preferences.privatePreview ? "private" : "full"
        if let there = status.registration, there.stopped == nil, there.events == events, there.preview == preview,
           fresh, sameToken, keys.contains(where: { $0.kid == mine.sealed?.kid }) { return .on }

        // The key that worked last, before one it may have replaced.
        let taken = keys.filter { mine.refused[$0.kid] == nil }
        guard let key = taken.first(where: { $0.kid == mine.sealed?.kid }) ?? taken.first else {
            try signIns.set(mine, origin: origin)
            return .needsUpdate
        }
        let ticket = try PushTicket.seal(token: token, environment: environment, sender: sender, to: key, at: now)
        // Kept before the host has it: a box it seals at once can be opened.
        try signIns.set(mine, origin: origin)
        _ = try await api.registerRelay(RelayRegistration(ticket: ticket, secret: Base64URL.encode(mine.secret), events: events, preview: preview))
        // Signed out meanwhile: what went with the sign-in stays gone.
        guard try signIns.all()[origin]?.sender == sender else { return .off }
        mine.sealed = .init(kid: key.kid, at: now, token: PushSignIns.hash(token))
        try signIns.set(mine, origin: origin)
        return .on
    }
}

/// Registers this device with one host for its alerts, the one way that host has: its own Apple key, as
/// always, or the relay. Never both.
@MainActor
struct HostAlerts {
    struct Outcome: Equatable, Sendable {
        /// The host alerts this device, so the app doesn't.
        var delivers = false
        /// No answer: worth trying again.
        var unreachable = false
        /// Nil: this host doesn't alert through a relay.
        var relay: RelayAlerts.State?
        var error: String?
    }

    let relay: RelayAlerts

    func register(token: Data, environment: String, preferences: DevicePreferences.Notifications, announced: Bool, askedAgain: Bool = false, now: Date = Date()) async -> Outcome {
        do {
            if let state = try await relay.sync(token: token, environment: environment, preferences: preferences, announced: announced, askedAgain: askedAgain, now: now) {
                return Outcome(delivers: state == .on, relay: state)
            }
        } catch {
            let wrapped = APIError.wrap(error)
            // What it had before still holds: it goes on alerting.
            var outcome = Outcome(delivers: preferences.enabled && relay.known, error: wrapped.message)
            if case .transport = wrapped { outcome.unreachable = true }
            return outcome
        }
        let settings = NotificationSettings(api: relay.api)
        await settings.register(token: token, environment: environment, preferences: preferences)
        return Outcome(delivers: settings.status?.registration != nil, unreachable: settings.unreachable, error: settings.error)
    }
}
