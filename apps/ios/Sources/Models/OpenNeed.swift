import Foundation

/// Which of the things that need you is the open one. It stays open while others come and go, and
/// answered, the next takes its place. A session that asks again right after its answer gets the
/// place back: an agent asks again and again, and each time it would have been one tap more.
struct OpenNeed: Equatable {
    /// How long an answered one's place is kept. No longer: the one that took it is being read by then,
    /// and a finger on its way to an answer there would meet another request.
    static let kept: TimeInterval = 3

    private var chosen: String?
    /// The one that was open before the list moved on by itself, and until when it may come back.
    private var before: Before?

    private struct Before: Equatable {
        let id: String
        let until: Date
    }

    /// The open one of `ids`; `first` is the one to open when there is none.
    func open(among ids: [String], first: String?, at now: Date = .now) -> String? {
        if let before, now < before.until, ids.contains(before.id) { return before.id }
        if let chosen, ids.contains(chosen) { return chosen }
        return first
    }

    /// The list changed.
    mutating func follow(_ ids: [String], first: String?, at now: Date = .now) {
        let open = open(among: ids, first: first, at: now)
        if let chosen, !ids.contains(chosen) {
            before = Before(id: chosen, until: now.addingTimeInterval(Self.kept))
        } else if open == before?.id {
            before = nil
        }
        chosen = open
    }

    /// You opened this one: nothing else takes its place back.
    mutating func choose(_ id: String) {
        chosen = id
        before = nil
    }
}
