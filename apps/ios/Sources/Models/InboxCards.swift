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
        case worker(under: SessionRow)
        /// "14 more": the workers past the first few, shown or not.
        case more([SessionRow], open: Bool)
    }

    /// The session; for a team's lines, its Chief.
    let row: SessionRow
    let part: Part
    let place: CardPlace

    var id: String {
        switch part {
        case .team: "team:\(row.key)"
        case .more: "more:\(row.key)"
        case .session, .worker: row.key
        }
    }

    /// The Chief a worker's row is under.
    var chief: SessionRow? {
        if case .worker(let chief) = part { chief } else { nil }
    }

    /// A row that opens a session.
    var isSession: Bool { id == row.key }

    /// A group's sessions as the rows of one card, a Chief's workers right under it. `teams`: all of a Chief's,
    /// also one that stands elsewhere, for the line that counts them; without it there's no such line. `folded`:
    /// the Chiefs whose workers aren't shown; `whole`: those with every one of them. `open`: the session on
    /// screen, never folded away. `after`: how many rows of another kind end the card.
    static func rows(_ sessions: [SessionRow], on group: String, workers: [String: [SessionRow]], teams: [String: [SessionRow]]? = nil, folded: Set<String> = [], whole: Set<String> = [], open: String? = nil, after: Int = 0) -> [InboxCardRow] {
        var rows: [(row: SessionRow, part: Part, line: CardPlace.Line, joins: Bool)] = []
        for session in sessions {
            let team = workers[session.key] ?? []
            rows.append((session, .session, .words, teams != nil && !team.isEmpty))
            guard !team.isEmpty else { continue }
            if let teams { rows.append((session, .team(teams[session.key] ?? team, open: !folded.contains(session.key)), .none, false)) }
            if teams != nil, folded.contains(session.key) { continue }
            // One over is shown, not counted: "1 more" takes its room.
            let first = SessionOrdering.firstWorkers, rest = team.count > first + 1 ? Array(team.dropFirst(first)) : []
            let all = rest.isEmpty || whole.contains(session.key)
            for (index, worker) in team.enumerated() where all || index < first || worker.key == open { rows.append((worker, .worker(under: session), .worker, false)) }
            if !rest.isEmpty { rows.append((session, .more(rest, open: all), .worker, false)) }
        }
        return rows.enumerated().map { index, item in
            InboxCardRow(row: item.row, part: item.part, place: CardPlace(index, of: rows.count + after, on: CardName(group: group), line: item.line, joins: item.joins))
        }
    }

    /// "14 more · 3 working".
    static func more(_ workers: [SessionRow], open: Bool) -> String {
        open ? "Show fewer" : (["\(workers.count) more"] + (workers.atWork > 0 ? ["\(workers.atWork) working"] : [])).joined(separator: " · ")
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
