import Foundation

/// The notices that are up, front one first: one card's room for all of them, that fans out into a list.
/// Folded, what needs you comes before what finished, and the newest before the older. Fanned, they
/// stand still: one that comes joins below, and nothing changes place till it's folded again.
/// Three have a card; the words count them all.
struct NudgePile: Equatable, Sendable {
    static let room = 3
    /// How long a card has stood there before a press, or the cross, is meant for it.
    static let settling: TimeInterval = 0.4

    /// All it stands for.
    private(set) var nudges: [SceneModel.Nudge] = []
    /// Those with a card of their own, and how many have none.
    var cards: [SceneModel.Nudge] { Array(nudges.prefix(Self.room)) }
    var more: Int { max(0, nudges.count - Self.room) }
    /// When each came, by its id.
    private var came: [Int: Date] = [:]
    private(set) var isFanned = false
    /// When another card came under the finger than the one that was read, not by your doing.
    private var moved: Date?

    /// One notice a session: said again, it takes the place of what it said before.
    mutating func add(_ fresh: [SceneModel.Nudge], at now: Date) {
        change(at: now) { pile in
            for nudge in fresh {
                pile.came[nudge.id] = now
                if pile.isFanned, let at = pile.nudges.firstIndex(where: { $0.key == nudge.key }) {
                    pile.nudges[at] = nudge
                } else {
                    pile.nudges.removeAll { $0.key == nudge.key }
                    pile.nudges.append(nudge)
                }
            }
            // Those with a card stand still; of the others, what needs you is the next to get one.
            pile.nudges = pile.isFanned ? pile.cards + Self.ordered(Array(pile.nudges.dropFirst(Self.room))) : Self.ordered(pile.nudges)
        }
    }

    /// The cross or a swipe on it: all of them, fanned out that one. What has only just come stays: it
    /// wasn't there yet when you reached for it.
    mutating func putAway(_ nudge: SceneModel.Nudge, at now: Date, pressed ago: TimeInterval = 0) {
        let one = isFanned
        guard !one || takesPress(at: now, pressed: ago) else { return }
        let read = Set(nudges.filter { Self.settled(came[$0.id], at: now, pressed: ago) }.map(\.id))
        remove { (!one || $0.key == nudge.key) && read.contains($0.id) }
    }

    /// `at`: when they went by themselves (answered elsewhere, their time up). Nil, you put them away.
    mutating func remove(at now: Date? = nil, where gone: (SceneModel.Nudge) -> Bool) {
        guard nudges.contains(where: gone) else { return }
        change(at: now) { pile in
            pile.nudges.removeAll(where: gone)
            let left = Set(pile.nudges.map(\.id))
            pile.came = pile.came.filter { left.contains($0.key) }
            if pile.nudges.count < 2 { pile.isFanned = false }
        }
    }

    mutating func fan() {
        if nudges.count > 1 { isFanned = true }
    }

    mutating func fold(at now: Date) {
        guard isFanned else { return }
        isFanned = false
        change(at: now) { $0.nudges = Self.ordered($0.nudges) }
    }

    /// `ago`: how long since the finger came down, which is what counts.
    func takesPress(at now: Date, pressed ago: TimeInterval = 0) -> Bool { Self.settled(moved, at: now, pressed: ago) }

    private static func settled(_ since: Date?, at now: Date, pressed ago: TimeInterval) -> Bool {
        guard let since else { return true }
        let time = now.timeIntervalSince(since)
        return time < 0 || time - ago >= settling
    }

    /// A finished one never takes the card of one that needs you.
    private static func ordered(_ nudges: [SceneModel.Nudge]) -> [SceneModel.Nudge] {
        let newest = nudges.sorted { $0.id > $1.id }
        return newest.filter { $0.kind == .needsYou } + newest.filter { $0.kind == .finished }
    }

    private mutating func change(at now: Date?, _ body: (inout NudgePile) -> Void) {
        let before = cards.map(\.key)
        body(&self)
        guard let now else { return }
        // Folded, only the front one can be pressed; fanned, each of them.
        let pressable = isFanned ? before : Array(before.prefix(1))
        if zip(pressable, nudges).contains(where: { $0 != $1.key }) { moved = now }
    }

    /// What's in it, by kind: "1 needs you", "2 finished".
    var needing: Int { nudges.count { $0.kind == .needsYou } }
    var finished: Int { nudges.count - needing }
    var words: String { [needing > 0 ? Self.needing(needing) : nil, finished > 0 ? Self.finished(finished) : nil].compactMap(\.self).joined(separator: ", ") }
    static func more(_ count: Int) -> String { "\(count) more in the Inbox" }
    static func needing(_ count: Int) -> String { count == 1 ? "1 needs you" : "\(count) need you" }
    static func finished(_ count: Int) -> String { "\(count) finished" }
}
