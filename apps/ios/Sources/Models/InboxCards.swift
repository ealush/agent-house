import Foundation

/// Which card of a list: its group, and for a group on several cards, which of them.
struct CardName: Hashable, Sendable {
    var group = ""
    var part = 0
}

/// Where a row stands on its card, and what parts it from the row over it.
struct CardPlace: Equatable, Sendable {
    /// A hairline over it, from the words of a session or, further in, of a worker; `edge`, from where a
    /// row with no mark starts.
    enum Line: Equatable, Sendable { case none, edge, words, worker }

    var card: CardName
    var index: Int
    var count: Int
    var line: Line
    /// Nothing parts it from the row under it: a Chief and its workers' line are one thing.
    var joins: Bool

    var first: Bool { index == 0 }
    var last: Bool { index == count - 1 }

    /// The `index`th of `count` rows on one card; the first has no line over it.
    init(_ index: Int, of count: Int, on card: CardName, line: Line = .words, joins: Bool = false) {
        self.index = index
        self.count = count
        self.card = card
        self.line = index == 0 ? .none : line
        self.joins = joins
    }

    init(_ index: Int, of count: Int, on group: String) { self.init(index, of: count, on: CardName(group: group)) }

    /// A request that waits its turn: the open one, a card of its own, parts those over it from those under it.
    static func waiting(_ index: Int, of count: Int, open: Int?, on group: String) -> CardPlace {
        guard let open else { return CardPlace(index, of: count, on: group) }
        return index < open ? CardPlace(index, of: open, on: CardName(group: group)) : CardPlace(index - open - 1, of: count - open - 1, on: CardName(group: group, part: 1))
    }
}

/// A row of a group's card: a session, the line that says how many work under it, or one of those.
struct InboxCardRow: Identifiable, Equatable, Sendable {
    enum Part: Equatable, Sendable {
        case session
        case team([SessionRow], open: Bool)
        /// `again`: it has a row of its own as well.
        case worker(under: SessionRow, again: Bool = false)
    }

    /// The session; for a team's line, its Chief.
    let row: SessionRow
    let part: Part
    let place: CardPlace

    var id: String {
        switch part {
        case .team: "team:\(row.key)"
        case .worker(let chief, again: true): "\(chief.key)>\(row.key)"
        case .session, .worker: row.key
        }
    }

    /// A group's sessions as the rows of one card, a Chief's workers right under it. `more`: a row
    /// of its own ends the card ("4 more"). `listed`: the sessions with a row of their own.
    static func rows(_ sessions: [SessionRow], on group: String, workers: [String: [SessionRow]], listed: Set<String> = [], open: Set<String>, more: Bool = false) -> [InboxCardRow] {
        var rows: [(row: SessionRow, part: Part, line: CardPlace.Line, joins: Bool)] = []
        for session in sessions {
            let team = workers[session.key] ?? []
            rows.append((session, .session, .words, !team.isEmpty))
            guard !team.isEmpty else { continue }
            let shown = open.contains(session.key)
            rows.append((session, .team(team, open: shown), .none, false))
            if shown { for worker in team { rows.append((worker, .worker(under: session, again: listed.contains(worker.key)), .worker, false)) } }
        }
        return rows.enumerated().map { index, item in
            InboxCardRow(row: item.row, part: item.part, place: CardPlace(index, of: rows.count + (more ? 1 : 0), on: CardName(group: group), line: item.line, joins: item.joins))
        }
    }
}

extension Collection where Element == SessionRow {
    /// How many are at work, as a Chief's line says it. One whose machine can't be reached was when last
    /// seen; that isn't what it's doing now.
    var atWork: Int { count { $0.word == .working && !$0.unavailable } }
}

extension SessionRow {
    /// The Chief of Staff it reports to, when that one is running too.
    func chief(among rows: [SessionRow]) -> SessionRow? {
        guard dto.supervision?.role == .worker, let owner = dto.supervision?.managedBy else { return nil }
        return rows.first { $0.uid == owner && $0.host == host }
    }
}
