import Foundation

/// Where a window has been, for Back and Forward (⌘[ and ⌘] on the Mac, as a browser's and
/// Codex's): the places it left, most recent last, and those Back stepped away from.
struct NavigationHistory: Equatable, Sendable {
    private(set) var back: [Place] = []
    private(set) var forward: [Place] = []
    /// As far back as it remembers.
    static let depth = 50

    var canGoBack: Bool { !back.isEmpty }
    var canGoForward: Bool { !forward.isEmpty }

    /// The window went from `from` to `to` on its own (not by Back or Forward): `from` is
    /// where Back goes, and what Forward had is gone, as in a browser.
    mutating func visit(from: Place, to: Place) {
        guard from != to else { return }
        if back.last != from { back.append(from) }
        if back.count > Self.depth { back.removeFirst(back.count - Self.depth) }
        forward.removeAll()
    }

    /// Back from `current`: the place to go to, `current` kept for Forward.
    mutating func goBack(from current: Place) -> Place? {
        guard let place = back.popLast() else { return nil }
        forward.append(current)
        return place
    }

    /// Forward from `current`: the place Back left, `current` kept for Back.
    mutating func goForward(from current: Place) -> Place? {
        guard let place = forward.popLast() else { return nil }
        back.append(current)
        return place
    }
}
