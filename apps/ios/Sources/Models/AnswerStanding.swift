import Foundation

/// Whether an answer takes a finger that comes down now: it must have been under that point for a moment.
/// A card that has just moved puts "Yes" where "No" was, and the finger was already on its way. Judged by the
/// point, not by the card: movement that leaves the finger on the same answer costs nothing. And it must have
/// been the thing on top there: a toast that goes as the finger comes down leaves the answer under it.
struct AnswerStanding: Equatable, Sendable {
    /// From seeing where to press to the finger being there.
    static let usual: TimeInterval = 0.4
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
        // What it left more than a moment ago says nothing any more.
        while places.count > 1, now - places[1].since >= moment { places.removeFirst() }
        return true
    }

    /// Whether a finger at `point` now, after a look, meets the answer that was there, with nothing over it.
    func takes(_ point: CGPoint, at now: TimeInterval) -> Bool {
        guard let first = places.first, let last = places.last, now - first.since >= moment else { return false }
        return places.indices.allSatisfy { index in
            let place = places[index]
            // Left more than a moment ago.
            if index + 1 < places.count, now - places[index + 1].since >= moment { return true }
            return place.frame.offsetBy(dx: place.scrolled.x - last.scrolled.x, dy: place.scrolled.y - last.scrolled.y).contains(point)
                && !place.covers.contains { $0.contains(point) }
        }
    }
}
