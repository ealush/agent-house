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

/// A row of a group: a session, the line that opens those under it, one of those, or the room between two cards.
struct InboxCardRow: Identifiable, Equatable, Sendable {
    enum Part: Equatable, Sendable {
        case session
        /// The box to say something to a Chief, right under it.
        case box
        case team([SessionRow], open: Bool)
        case worker(under: SessionRow)
        /// Last on a Chief's card: the sessions beside it that it could take on.
        case adopt
        case gap
    }

    /// The session; for a team's lines, its Chief.
    let row: SessionRow
    let part: Part
    let place: CardPlace

    var id: String {
        switch part {
        case .team: "team:\(row.key)"
        case .box: "box:\(row.key)"
        case .adopt: "adopt:\(row.key)"
        case .gap: "gap:\(row.key)"
        case .session, .worker: row.key
        }
    }

    /// The Chief a worker's row is under.
    var chief: SessionRow? {
        if case .worker(let chief) = part { chief } else { nil }
    }

    /// A row that opens a session.
    var isSession: Bool { id == row.key }

    /// A group's sessions as rows, a Chief's workers right under it: a line that says how many, and the workers
    /// themselves once it's `opened`. Else only `open`, the session on screen, is seen of them. `apart`: a Chief
    /// has a card of its own, with workers or without (it would split off as its first one starts), and those
    /// between two such share one. `after`: how many rows of
    /// another kind end the group (`after(_:of:rows:on:)`). `boxed`: each has its box under it,
    /// and `adopts`, the button last.
    static func rows(_ sessions: [SessionRow], on group: String, workers: [String: [SessionRow]], opened: Set<String> = [], open: String? = nil, apart: Bool = false, boxed: Bool = false, adopts: Bool = false, after: Int = 0) -> [InboxCardRow] {
        typealias Line = (row: SessionRow, part: Part, line: CardPlace.Line, joins: Bool)
        var cards: [(name: CardName, lines: [Line])] = [], part = 0
        for session in sessions {
            let team = workers[session.key] ?? [], lead = apart && session.isChief
            if lead {
                cards.append((CardName(group: "\(group):\(session.key)"), []))
                part += 1
            } else if cards.last?.name != CardName(group: group, part: part) {
                cards.append((CardName(group: group, part: part), []))
            }
            var lines: [Line] = [(session, .session, .words, boxed || !team.isEmpty)]
            if boxed { lines.append((session, .box, .none, adopts || !team.isEmpty)) }
            if !team.isEmpty {
                let all = opened.contains(session.key)
                lines.append((session, .team(team, open: all), .none, false))
                lines += team.filter { all || $0.key == open }.map { ($0, .worker(under: session), .worker, false) }
            }
            if adopts { lines.append((session, .adopt, .none, false)) }
            cards[cards.count - 1].lines += lines
        }
        let shares = after > 0 && cards.last?.name.group == group
        var rows: [InboxCardRow] = []
        for (index, card) in cards.enumerated() {
            let last = index == cards.count - 1, count = card.lines.count + (last && shares ? after : 0)
            rows += card.lines.enumerated().map { InboxCardRow(row: $1.row, part: $1.part, place: CardPlace($0, of: count, on: card.name, line: $1.line, joins: $1.joins)) }
            if !last || after > 0 && !shares { rows.append(InboxCardRow(row: card.lines[0].row, part: .gap, place: CardPlace(0, of: 1, on: card.name))) }
        }
        return rows
    }

    /// The sessions a sidebar's blocks show, top to bottom.
    static func sessions(_ blocks: [SessionOrdering.Section], opened: Set<String>, open: String?) -> [SessionRow] {
        blocks.flatMap { block in
            let families = block.families
            return rows(families.sessions, on: block.id, workers: families.workers, opened: opened, open: open).filter(\.isSession).map(\.row)
        }
    }

    /// Where the `index`th of the `count` rows after a group's own stands (a Space's notes): on its last card, or on one of their own.
    static func after(_ index: Int, of count: Int, rows: [InboxCardRow], on group: String) -> CardPlace {
        guard let last = rows.last, last.part != .gap else { return CardPlace(index, of: count, on: CardName(group: "\(group):after")) }
        return CardPlace(last.place.index + 1 + index, of: last.place.count, on: last.place.card)
    }

    /// "19 workers · 5 working · 2 finished · 1 held up"; opened, their rows say the rest. Whole first, then
    /// shorter by a word each, for a line with less room.
    static func team(_ workers: [SessionRow], open: Bool) -> [String] {
        let all = "\(workers.count) worker\(workers.count == 1 ? "" : "s")"
        if open { return [all] }
        let how = Standing.allCases.compactMap { standing in
            let count = workers.count { Standing($0) == standing }
            return count > 0 ? standing.said(count) : nil
        }
        return (0...how.count).reversed().map { ([all] + how.prefix($0)).joined(separator: " · ") }
    }

    /// "1 needs you": what a sidebar says of a closed Chief's workers in place of the counts, for beside a
    /// conversation nothing else leads there. Over the Inbox's lists its card does.
    static func asking(_ workers: [SessionRow]) -> String? {
        let count = workers.count { $0.word == .needsYou }
        return count > 0 ? "\(count) need\(count == 1 ? "s" : "") you" : nil
    }
}

extension SessionRow {
    /// The Chief of Staff it reports to, a Chief itself or not, when that one is running too.
    func chief(among rows: [SessionRow]) -> SessionRow? {
        guard let owner = dto.supervision?.managedBy else { return nil }
        return rows.first { $0.uid == owner && $0.host == host && $0.isChief && $0.key != key }
    }
}
