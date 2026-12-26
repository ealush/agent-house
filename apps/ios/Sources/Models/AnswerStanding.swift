import Foundation

/// Whether an answer takes a finger that comes down now: it must have been under that point for a moment.
/// A card that has just moved puts "Yes" where "No" was, and the finger was already on its way. Judged by the
/// point, not by the card: movement that leaves the finger on the same answer costs nothing.
struct AnswerStanding: Equatable, Sendable {
    /// From seeing where to press to the finger being there.
    static let usual: TimeInterval = 0.4
    var moment = Self.usual

    private struct Seen: Equatable, Sendable {
        let frame: CGRect
        /// How far the finger itself had scrolled by then: that movement is its own.
        let scrolled: CGPoint
        let at: TimeInterval
    }

    private var seen: [Seen] = []

    /// It stands at `frame`, in its window.
    mutating func saw(_ frame: CGRect, scrolled: CGPoint = .zero, at now: TimeInterval) {
        seen.append(Seen(frame: frame, scrolled: scrolled, at: now))
        // The newest one from before the moment stays, however old (the app was away, or stood still): it says
        // where the answer was as the moment began.
        while seen.count > 1, now - seen[1].at >= moment { seen.removeFirst() }
    }

    /// Whether a finger at `point`, after the last look, meets the answer that was there.
    func takes(_ point: CGPoint) -> Bool {
        guard let first = seen.first, let last = seen.last, last.at - first.at >= moment else { return false }
        return seen.allSatisfy { look in
            look.frame.offsetBy(dx: look.scrolled.x - last.scrolled.x, dy: look.scrolled.y - last.scrolled.y).contains(point)
        }
    }
}
