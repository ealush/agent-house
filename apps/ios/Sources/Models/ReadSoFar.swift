import Foundation

/// How far something that has to be read has been: what a yes counts for (`SetupSight`). The web has the same rule, tested by
/// the same cases (`apps/server/web/readSoFar.ts`).
struct ReadSoFar: Equatable {
    struct Part: Equatable { var from: Double, to: Double, since: TimeInterval }
    /// What's in sight counts once it has stood there this long: not what a scroll flies past, nor where it stood until its page had its shape.
    static let stands: TimeInterval = 0.3

    /// Read from its beginning down to there, of `tall`.
    private(set) var to = 0.0
    private(set) var tall = 0.0
    /// What of it is in sight now, from the top down, each part with since when.
    private(set) var parts: [Part] = []

    /// Looked at anew: `from` to `end` of it is in sight now, `at`. What has stood there is read, where that goes on from what was
    /// read before it. The words that the edge cuts through aren't in sight, until they're whole.
    mutating func look(from: Double, to end: Double, of tall: Double, at: TimeInterval) {
        // As tall as something else: it's laid out anew, and what was where isn't known any more.
        if abs(self.tall - tall) > 1 { self = ReadSoFar() }
        self.tall = tall
        let from = max(0, from)
        let end = end >= tall - 1 ? tall : end - min(24, max(0, end - from) / 4)
        guard end > from else { return parts = [] }
        parts = parts.compactMap { part in
            let still = Part(from: max(part.from, from), to: min(part.to, end), since: part.since)
            return still.to > still.from ? still : nil
        }
        let top = parts.first?.from ?? end, foot = parts.last?.to ?? end
        // What came into sight since, over it and under it.
        if from < top { parts.insert(Part(from: from, to: top, since: at), at: 0) }
        if foot < end { parts.append(Part(from: foot, to: end, since: at)) }
        for part in parts where at - part.since >= Self.stands && part.from <= to + 1 { to = max(to, part.to) }
    }

    /// Nobody could look for a while: what's in sight now stands there from now on.
    mutating func rest() { parts = [] }

    var isRead: Bool { tall > 0 && to >= tall - 1 }
    /// More of it is read if this stays in sight.
    var goesOn: Bool { (parts.first.map { $0.from <= to + 1 } ?? false) && (parts.last.map { $0.to > to + 1 } ?? false) }
    /// All that's left of it is.
    var comes: Bool { goesOn && (parts.last.map { $0.to >= tall - 1 } ?? false) }
}
