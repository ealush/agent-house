import Foundation

/// Which Live Activities their hosts may move by push, and telling them. A host writes its own words into one
/// (what it's doing, what it asks) and hears of "Hide what it says on the lock screen" only from alerts that are
/// on, so with that switch on it's given none, whatever else is switched. What it had before, it's told to leave,
/// until it has heard: one that couldn't be reached is told again.
@MainActor
final class ActivityPushes {
    struct Name: Hashable, Sendable { let origin: String, uid: String }

    private enum Wish: Equatable { case token(String), stop(since: Date) }

    /// The token to move it by, or nil: no longer. An error: it wasn't heard, or refused.
    private let tell: @MainActor (Name, String?) async throws -> Void
    /// What its host hasn't heard yet. One request at a time for each, so the last wish is the last it hears.
    private var wishes: [Name: Wish] = [:]
    private var asking: Set<Name> = []
    /// Given to its host, as far as anybody knows: also where the answer was lost.
    private var given: Set<Name> = []
    /// The host said yes: it keeps this one current.
    private(set) var taken: Set<Name> = []
    /// A host drops an activity after this long by itself.
    static let forgottenAfter: TimeInterval = 8 * 3600

    init(tell: @escaping @MainActor (Name, String?) async throws -> Void) { self.tell = tell }

    /// "Hide what it says on the lock screen" decides alone: not whether alerts are on, nor for which hosts.
    func follow(_ preferences: DevicePreferences.Notifications) { hidden = preferences.privatePreview }

    private(set) var hidden = false {
        didSet { if hidden, !oldValue { for name in given.union(wishes.keys) { stop(name) } } }
    }

    func offer(_ name: Name, token: String) {
        guard !hidden else { return }
        wishes[name] = .token(token)
        ask(name)
    }

    /// - Parameter always: also for one this run never gave away: the app was closed since.
    func stop(_ name: Name, always: Bool = false) {
        taken.remove(name)
        if case .stop = wishes[name] { return }
        guard always || given.contains(name) || wishes[name] != nil else { return }
        wishes[name] = .stop(since: Date())
        ask(name)
    }

    /// Once more to those that didn't hear: now and then, and as an account signs in again.
    func again(now: Date = Date()) {
        for (name, wish) in wishes {
            guard case .stop(let since) = wish else { continue }
            if now.timeIntervalSince(since) > Self.forgottenAfter { wishes[name] = nil } else { ask(name) }
        }
    }

    var isIdle: Bool { asking.isEmpty }

    private func ask(_ name: Name) {
        guard asking.insert(name).inserted else { return }
        Task {
            defer { asking.remove(name) }
            while let wish = wishes[name] {
                var token: String?
                if case .token(let it) = wish { token = it; given.insert(name) }
                do {
                    try await tell(name, token)
                } catch {
                    // Not heard to stop: kept for `again`, unless something newer is wished for by now.
                    if token == nil { if wishes[name] == wish { return } else { continue } }
                    if case .transport = APIError.wrap(error) {} else { given.remove(name) }
                    taken.remove(name)
                    // A host without an Apple key, or out of reach: the app moves it while it runs.
                    if wishes[name] == wish { wishes[name] = nil }
                    continue
                }
                if token == nil { given.remove(name) }
                guard wishes[name] == wish else { continue }
                wishes[name] = nil
                if token != nil { taken.insert(name) }
            }
        }
    }
}
