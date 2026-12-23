import Foundation

/// Where a row stands on its card: what rounds the card's corners, and what parts it from the row over it.
struct CardPlace: Equatable, Sendable {
    /// A hairline over it, from the words of a session or, further in, of a worker.
    enum Line: Equatable, Sendable { case none, words, worker }

    var first = false
    var last = false
    var line = Line.none
    /// Nothing parts it from the row under it: a Chief and its workers' line are one thing.
    var joins = false

    /// One row that is a card of its own.
    static let alone = CardPlace(first: true, last: true)

    init(first: Bool = false, last: Bool = false, line: Line = .none, joins: Bool = false) {
        self.first = first
        self.last = last
        self.line = line
        self.joins = joins
    }

    /// The `index`th of `count` like rows on one card.
    init(_ index: Int, of count: Int) {
        self.init(first: index == 0, last: index == count - 1, line: index == 0 ? .none : .words)
    }

    /// A request that waits its turn: the open one, a card of its own, parts those over it from those under it.
    static func waiting(_ index: Int, of count: Int, open: Int?) -> CardPlace {
        let first = index == 0 || index - 1 == open, last = index == count - 1 || index + 1 == open
        return CardPlace(first: first, last: last, line: first ? .none : .words)
    }
}

/// A row of a group's card: a session, the line that says how many work under it, or one of those.
struct InboxCardRow: Identifiable, Equatable, Sendable {
    enum Part: Equatable, Sendable {
        case session
        case team([SessionRow], open: Bool)
        case worker(under: SessionRow)
    }

    /// The session; for a team's line, its Chief.
    let row: SessionRow
    let part: Part
    let place: CardPlace

    var id: String { if case .team = part { return "team:\(row.key)" } else { return row.key } }

    /// A group's sessions as the rows of one card, a Chief's workers right under it. `more`: a row
    /// of its own ends the card ("4 more").
    static func rows(_ sessions: [SessionRow], workers: [String: [SessionRow]], open: Set<String>, more: Bool = false) -> [InboxCardRow] {
        var rows: [(row: SessionRow, part: Part, line: CardPlace.Line, joins: Bool)] = []
        for session in sessions {
            let team = workers[session.key] ?? []
            rows.append((session, .session, .words, !team.isEmpty))
            guard !team.isEmpty else { continue }
            let shown = open.contains(session.key)
            rows.append((session, .team(team, open: shown), .none, false))
            if shown { for worker in team { rows.append((worker, .worker(under: session), .worker, false)) } }
        }
        return rows.enumerated().map { index, item in
            let place = CardPlace(first: index == 0, last: index == rows.count - 1 && !more, line: index == 0 ? .none : item.line, joins: item.joins)
            return InboxCardRow(row: item.row, part: item.part, place: place)
        }
    }
}

extension SessionRow {
    /// The Chief of Staff it reports to, when that one is running too.
    func chief(among rows: [SessionRow]) -> SessionRow? {
        guard dto.supervision?.role == .worker, let owner = dto.supervision?.managedBy else { return nil }
        return rows.first { $0.uid == owner && $0.host == host }
    }
}
