import Foundation
import Observation

/// A list's rows as they stood when a finger came down on it (a pointer moved over it), for as long as it's there
/// and a moment after: nothing comes, goes or moves under it.
@MainActor @Observable
final class UnderFinger<Lists: Sendable> {
    private(set) var held: Lists?
    @ObservationIgnored private var down = false
    @ObservationIgnored private var last = ContinuousClock.now
    @ObservationIgnored private var release: Task<Void, Never>?
    @ObservationIgnored private let rests: Duration
    /// What stood over the list as the finger came down, while it is.
    @ObservationIgnored private var over: Set<String>?
    @ObservationIgnored private var keptOut = false
    /// The finger is up and something waited for that.
    private var turn = 0
    /// What stands over the list moves its rows.
    @ObservationIgnored let moves = RowMoves()

    /// `rests`: how long after the last touch.
    init(rests: Duration = .seconds(4)) { self.rests = rests }

    /// `drawn`: the list as it's on screen.
    func touch(_ drawn: Lists, down: Bool = false) {
        last = .now
        self.down = down
        if held == nil { held = drawn }
        guard release == nil else { return }
        release = Task { [weak self, rests] in
            while !Task.isCancelled {
                guard let left = self?.left(of: rests) else { return }
                if left <= .zero { self?.letGo(); return }
                try? await Task.sleep(for: left)
            }
        }
    }

    private func left(of rests: Duration) -> Duration { down ? rests : rests - (ContinuousClock.now - last) }

    /// The finger is on it, `came` when: `over`, the ids of what stands over the list.
    func press(_ drawn: Lists, over: [String], came: TimeInterval, now: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        touch(drawn, down: true)
        self.over = Set(over)
        moves.down(came: came, now: now)
    }

    /// Whether this may stand over the list: nothing comes in there while a finger is down, for it moves every row.
    func lets(_ id: String) -> Bool {
        _ = turn
        guard let over, !over.contains(id) else { return true }
        keptOut = true
        return false
    }

    /// The finger is up.
    func lift(now: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        guard down else { return }
        down = false
        last = .now
        moves.up(now: now)
        letIn()
    }

    private func letIn() {
        over = nil
        guard keptOut else { return }
        keptOut = false
        turn += 1
    }

    func letGo() {
        release?.cancel()
        release = nil
        down = false
        letIn()
        if held != nil { held = nil }
    }
}

/// Whether a tap on a row meets the row it was going for. A request that comes in over the list, or goes, takes every
/// row to another place, and the finger was already on its way. As with answers (`AnswerStanding`), but by what moved
/// them: after your own scroll or tap a row takes the next one at once. Times are the system's uptime.
@MainActor
final class RowMoves {
    /// The list takes its rows there (InboxView's own animation).
    static let way: TimeInterval = 0.35
    /// From something coming in over the list to a finger that has seen it.
    static let rest: TimeInterval = way + AnswerStanding.usual
    private var over: [String]?
    private var until: TimeInterval = 0
    /// What came in over the list while it was looked at, and when.
    private var since: [String: TimeInterval] = [:]
    /// The finger that's down, or was a moment ago: whether it missed, and when it went.
    private var finger: (missed: Bool, up: TimeInterval?)?

    /// What stands over the list now. The first time, the page is only being opened.
    func stands(_ ids: [String], now: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        defer { over = ids }
        guard let over, over != ids else { return }
        until = now + Self.rest
        since = since.filter { ids.contains($0.key) }
        for id in ids where !over.contains(id) { since[id] = now }
    }

    /// Another Space, or the page opened anew: the rows are others, none was moved.
    func forget() {
        until = 0
        since = [:]
    }

    /// Whether an answer of `id`, which stands over the list, takes a finger that came down then. One that has just come
    /// in stands where a row was, and the finger was going for that: it rests for as long as the rows do.
    func answers(_ id: String, came: TimeInterval) -> Bool { since[id].map { came - $0 >= Self.rest } ?? true }

    /// `came`: when it touched the glass, which a busy app hears of later.
    func down(came: TimeInterval, now: TimeInterval) { finger = (min(came, now) < until, nil) }

    func up(now: TimeInterval) { finger?.up = now }

    /// Whether a row that's pressed opens. With no finger known of, VoiceOver or a key pressed it; `pointer`: or a
    /// click, that nobody told of.
    func takes(pointer: Bool = false, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Bool {
        if let finger, finger.up.map({ now - $0 < 0.5 }) ?? true { return !finger.missed }
        return !pointer || now >= until
    }
}

/// What an Inbox keeps while it's looked at, so that nothing in it moves by itself.
@MainActor @Observable
final class SteadyPage {
    private(set) var older = OlderFold()
    private(set) var pick: StandingPick?
    let still = UnderFinger<InboxSections>()
    /// The Chief whose box you write in, on which page, and that as it stood when you began.
    private(set) var writing: (chief: String, project: InboxProject?, since: InboxSections)?
    /// That box's height, with what it shows over itself (suggestions).
    var boxHeight: Double = 0
    /// What you closed meanwhile: the host lists it no more, and it doesn't come back for that.
    private var closed: Set<String> = []

    /// `sections` as they're drawn, all of the page alike: held under a finger, and over a box you write in.
    func drawn(_ sections: InboxSections, on project: InboxProject?, closed hidden: Set<String> = []) -> InboxSections {
        let gone = closed.union(hidden), lists = sections.standing(as: still.held, closed: gone)
        guard let writing, writing.project == project else { return lists }
        return lists.standing(writingTo: writing.chief, since: writing.since, closed: gone)
    }

    /// Those at work, in the lists' order, without the Chiefs that have a card: as they stood when a finger came down,
    /// each as it is now.
    func atWork(_ lists: InboxSections) -> [SessionRow] {
        let working = Set((still.held ?? lists).everyone.filter { Standing($0) == .working }.map(\.key)).subtracting(lists.leads.map(\.key))
        return lists.everyone.filter { working.contains($0.key) }
    }

    /// The caret is in the box of `chief`, on a page `drawn` so.
    func write(to chief: String, on project: InboxProject?, drawn: InboxSections) {
        guard writing?.chief != chief || writing?.project != project else { return }
        closed = []
        writing = (chief, project, drawn)
    }

    func close(_ hidden: Set<String>) {
        if writing != nil, !hidden.isSubset(of: closed) { closed.formUnion(hidden) }
    }

    /// Out of that box; nil: out of any, for the page is gone.
    func endWriting(to chief: String? = nil) {
        guard let writing, chief == nil || writing.chief == chief else { return }
        self.writing = nil
        closed = []
    }

    /// The page comes to be looked at: opened, back from the background, another Space.
    func open(_ rows: [SessionRow], now: Double = Date().timeIntervalSince1970) {
        still.letGo()
        still.moves.forget()
        pick = nil
        settle(rows, now: now)
    }

    /// Which are older, once the host has said how they stand.
    func settle(_ rows: [SessionRow], now: Double = Date().timeIntervalSince1970) {
        let next = OlderFold(rows, now: now)
        if next != older { older = next }
    }

    /// The filter: those alone, or all of them (nil). The chosen one again changes nothing: those that were shown stay.
    func choose(_ standing: Standing?, of sections: InboxSections) {
        still.letGo()
        guard pick?.standing != standing else { return }
        pick = standing.map { StandingPick($0, among: sections.everyone) }
    }

    /// Those that have come to the chosen filter since.
    func join(_ rows: [SessionRow]) {
        guard var next = pick else { return }
        next.join(rows)
        if next != pick { pick = next }
    }
}
