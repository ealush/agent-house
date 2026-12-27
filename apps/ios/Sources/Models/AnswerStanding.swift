import Foundation

/// Whether an answer takes a finger that came down then: it must have been under that point for a moment.
/// A card that has just moved puts "Yes" where "No" was, and the finger was already on its way. Judged by the
/// point, not by the card: movement that leaves the finger on the same answer costs nothing. And it must have
/// been the thing on top there: a toast that goes as the finger comes down leaves the answer under it.
struct AnswerStanding: Equatable, Sendable {
    /// From seeing where to press to the finger being there.
    static let usual: TimeInterval = 0.4
    /// How late a busy app may hear of a finger: what stood here that long ago can still say something.
    static let patience: TimeInterval = 5
    let moment: TimeInterval

    private struct Place: Equatable, Sendable {
        let frame: CGRect
        /// What lay over it then and took the touch: a toast, a sheet, the keyboard.
        let covers: [CGRect]
        /// How far the finger itself had scrolled by then: that movement is its own.
        let scrolled: CGPoint
        let since: TimeInterval
    }

    /// Each place it has had, since when: at rest there's one, however long.
    private var places: [Place] = []

    /// Written out: with a private property, Swift before 6.4 keeps the one it makes itself to this file.
    init(moment: TimeInterval = AnswerStanding.usual) { self.moment = moment }

    /// It stands at `frame`, in its window, under `covers`. Whether that's news.
    @discardableResult
    mutating func saw(_ frame: CGRect, under covers: [CGRect] = [], scrolled: CGPoint = .zero, at now: TimeInterval) -> Bool {
        if let last = places.last, last.frame == frame, last.covers == covers, last.scrolled == scrolled { return false }
        places.append(Place(frame: frame, covers: covers, scrolled: scrolled, since: now))
        // What it left longer ago says nothing any more, not even about a finger heard of late.
        while places.count > 1, now - places[1].since >= moment + Self.patience { places.removeFirst() }
        return true
    }

    /// Whether a finger that came down at `point` then meets the answer that was there, with nothing over it. Asked
    /// after a look, however late: what has come there since the finger did isn't what it was going for.
    func takes(_ point: CGPoint, at came: TimeInterval) -> Bool {
        guard let first = places.first, let last = places.last, came - first.since >= moment else { return false }
        return places.indices.allSatisfy { index in
            let place = places[index]
            // Left more than a moment before the finger came.
            if index + 1 < places.count, came - places[index + 1].since >= moment { return true }
            return place.frame.offsetBy(dx: place.scrolled.x - last.scrolled.x, dy: place.scrolled.y - last.scrolled.y).contains(point)
                && !place.covers.contains { $0.contains(point) }
        }
    }
}

/// Whether a card takes a finger that came down then: what it asks must have been on screen for a moment. An answer
/// acts at once, and the next request takes the place of the one just answered.
struct CardStanding: Equatable, Sendable {
    private(set) var moment: TimeInterval
    private var request: String?
    /// Since when it's on screen; nil while it's only on its way there.
    private var since: TimeInterval?
    /// Known from a press on it, before the card said so.
    private var isHeardOf = false

    init(moment: TimeInterval) { self.moment = moment }

    /// What it asks now. Whether that's another request, not on screen yet.
    /// `moment`: how long that one needs, where it isn't as long as the last.
    mutating func asks(_ request: String, moment: TimeInterval? = nil) -> Bool {
        guard request != self.request || isHeardOf else { return false }
        self.request = request
        isHeardOf = false
        if let moment { self.moment = moment }
        since = nil
        return true
    }

    /// Somebody presses an answer to it. One this didn't know of is there from now on: nobody has had the moment to read
    /// it, and the next press has. It starts anew when the card itself says it's drawn.
    mutating func pressed(for request: String, at now: TimeInterval) {
        guard request != self.request else { return }
        self.request = request
        since = now
        isHeardOf = true
    }

    /// A frame with it in has gone to the screen.
    mutating func drawn(at now: TimeInterval) { since = since ?? now }

    func takes(at came: TimeInterval) -> Bool { since.map { came - $0 >= moment } ?? false }
}

/// When a press came down, as the system says it. An app that's busy hears of it later, and then the time it hears
/// of it says nothing of what the finger or the key was going for.
enum PressTime {
    /// On the clock that says `now`, seconds since the machine started. Now itself where the event doesn't say (0).
    static func came(_ timestamp: TimeInterval, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> TimeInterval {
        timestamp > 0 ? min(timestamp, now) : now
    }

    /// The same on the clock the keys' rules keep (`AnswerGate`, `SpentKey`).
    static func instant(_ timestamp: TimeInterval, uptime: TimeInterval = ProcessInfo.processInfo.systemUptime, now: ContinuousClock.Instant = .now) -> ContinuousClock.Instant {
        now - .seconds(uptime - came(timestamp, now: uptime))
    }
}
