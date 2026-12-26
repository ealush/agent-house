import Foundation

/// The order what needs you is drawn in while one of them is open. An answer acts at once, so nothing goes
/// in or out over the one you're about to press: what comes in goes under it, and what ends over it leaves
/// its room. The host's own order is back when you leave, answer, or open another.
struct StandingOrder: Equatable, Sendable {
    /// Down to the last open one, as drawn; nil while nothing is held.
    private(set) var stands: [String]?
    /// The open ones it's held for.
    private var open: Set<String> = []
    /// The Space the list is narrowed to.
    private let page: InboxProject?

    init(page: InboxProject? = nil) { self.page = page }

    /// For the list of `page`. Another Space's is another list: held over, what isn't there would stand in it
    /// as if it had just ended.
    func on(_ page: InboxProject?) -> StandingOrder { page == self.page ? self : StandingOrder(page: page) }

    /// What's drawn for `now`: what stands, ended or not, and under it the others in the host's order.
    func shown(_ now: [String]) -> [String] {
        guard let stands else { return now }
        let had = Set(stands)
        return stands + now.filter { !had.contains($0) }
    }

    /// Where several may be open (a Mac's Inbox): the first, as drawn, of those that can be, and any opened by
    /// hand. The first stays that one as long as it asks: one that sorts before it, with the same words and
    /// the same answers, would take its place under a click.
    func cards(_ now: [String], opens: Set<String>, chosen: Set<String>) -> Set<String> {
        let here = Set(now), asking = shown(now).filter { here.contains($0) && opens.contains($0) }
        return Set(asking.prefix(1)).union(chosen.intersection(asking))
    }

    /// The order after a change: `open` are the ones whose answers are shown, `held` whether they are on
    /// screen, a finger or a pointer near them or not. Pure, so a page draws the new one at once.
    func next(_ now: [String], open: Set<String>, held: Bool) -> StandingOrder {
        let here = open.intersection(now)
        guard held, !here.isEmpty else { return StandingOrder(page: page) }
        // Another one opened, or the open one ended: from the host's order again.
        let drawn = self.open.isDisjoint(with: here) ? now : shown(now)
        let last = drawn.lastIndex(where: here.contains) ?? 0
        var next = StandingOrder(page: page)
        next.stands = Array(drawn[...last])
        next.open = here
        return next
    }
}

/// The lines over what needs you (offline, an older host), held the same way: one that comes goes under the
/// open request, one that goes leaves its room.
struct StandingLines: Equatable, Sendable {
    enum Place: Equatable, Sendable {
        case none, over, under
        /// Over it, and gone: its height, empty.
        case room
    }

    /// The ones that were there when the open request was; nil while nothing is held.
    private var over: Set<String>?

    func place(_ line: String, shows: Bool) -> Place {
        guard let over else { return shows ? .over : .none }
        if over.contains(line) { return shows ? .over : .room }
        return shows ? .under : .none
    }

    mutating func hold(_ held: Bool, showing: Set<String>) {
        if !held { over = nil } else if over == nil { over = showing }
    }
}
