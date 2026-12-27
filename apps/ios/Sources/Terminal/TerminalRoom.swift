import Foundation

/// How a terminal's room is shared between the agent's window and what stands over it: the line that it asks you
/// something, and the card of a request. The window's height is the size the host is told, and the host reads the
/// request off that window: a card that took rows from it changed what the host saw, so what the card said, so its own
/// height, and a yes came and went without end. The card lies over the window instead, and none of its heights counts.
struct TerminalRoom: Equatable, Sendable {
    let height: Double
    /// How tall the two would be, 0 for one that isn't there.
    var question = 0.0
    var card = 0.0

    /// How tall the card can be; past that it scrolls. Two thirds of the room; in a low one (a phone on its side) all
    /// but two rows, up to where a command's beginning and an answer fit.
    var cardMost: Double { max((height * 2 / 3).rounded(.down), min(height - 36, 240)) }
    var cardHeight: Double { min(max(0, card), cardMost) }
    var questionHeight: Double { min(max(0, question), height) }
    /// Not the card's business. The line that it asks you something takes its room: it's one height, whatever it asks,
    /// and may stand for hours.
    var terminalHeight: Double { max(0, height - questionHeight) }
    /// The card at the foot, the line over it.
    var cardY: Double { height - cardHeight }
    var questionY: Double { max(0, cardY - questionHeight) }
    /// What of the window, from its top, neither of them covers.
    var clear: Double { questionHeight > 0 ? questionY : cardY }
}

/// Which of a terminal's rows are in sight while a card covers its lower part, in whole rows.
struct TerminalLook: Equatable, Sendable {
    /// How many rows stand clear of the card; nil without one.
    var clear: Int? { didSet { if clear == nil { dragged = nil } } }
    /// Where the last words, or the cursor, end.
    var end = 0
    private var dragged: Int?

    /// Raised so far that the last words stand just over the card.
    private var furthest: Int { clear.map { max(0, end - max(0, $0)) } ?? 0 }
    /// How many rows are out of sight at the top.
    var up: Int { min(dragged ?? furthest, furthest) }

    /// Back to the last words: something was typed, or another request came.
    mutating func follow() { dragged = nil }

    /// Where a screen's last words, or its cursor, end. A session on two devices has the smaller one's window: tmux
    /// fills the rest of the bigger screen with dots, behind a line, and those aren't words.
    static func end(of rows: [String], cursor: Int) -> Int {
        func only(_ row: some StringProtocol, _ marks: String) -> Bool { row.allSatisfy { $0.isWhitespace || marks.contains($0) } }
        var rows = rows[...]
        if let last = rows.last, last.contains("·"), only(last, "·") {
            while let last = rows.last, only(last, "·") { rows.removeLast() }
            if let last = rows.last, only(last, "─┘·") { rows.removeLast() }
        }
        let words = rows.lastIndex { row in
            guard let line = row.lastIndex(of: "│"), row[line...].contains("·"), only(row[line...], "│·") else { return !only(row, "") }
            return !only(row[..<line], "")
        }
        return max(words ?? -1, cursor) + 1
    }

    /// A drag by so many rows (down is more than 0, to what's above): the rows here come into sight first, and what's
    /// left over is the host's, to scroll its history by.
    mutating func drag(_ rows: Int) -> Int {
        let from = up, to = min(max(0, from - rows), furthest)
        dragged = to < furthest ? to : nil
        return rows - (from - to)
    }
}

/// How a request stands on a card with only so much room: what it asks over its answers.
struct AnswerRoom: Equatable, Sendable {
    let room: Double
    /// From the card's top to the end of the command's first line and the shortest fade; without one, a heading and a line.
    let beginning: Double
    /// All of the answers, with the space round them.
    let answers: Double
    /// One answer, with that space: the next one shows, fading, in what's under it.
    let first: Double

    /// Whether a yes may stand there: only with the beginning of what it's a yes to. Not from `answers`, which are
    /// fewer without it: that would bring it back.
    var yes: Bool { beginning + first <= room }
    /// How much the answers have under the beginning, which stays; they scroll in that when they need more. Nil: all of
    /// it scrolls as one, without a yes.
    var under: Double? { yes ? min(answers, room - beginning) : nil }
    /// How far what it asks fades where it's cut: never over the command's first line.
    var fade: Double { yes ? min(24, Self.shortest + room - beginning - min(answers, room - beginning)) : 24 }
    static let shortest = 8.0
}

/// The keyboard's ring on a request's answers, of which a yes may be left out for a while (`AnswerRoom`). It's kept by
/// the answer's number among all of them, so it never slides to another one as a yes goes or comes back.
/// `standing`: the numbers of those that stand here now.
enum AnswerRing {
    /// Where an arrow takes it; from nowhere, or from one that's left out, to the first that stands.
    static func moved(_ at: Int?, by: Int, among standing: [Int]) -> Int? {
        guard !standing.isEmpty else { return at }
        guard let place = at.flatMap(standing.firstIndex(of:)) else { return standing[0] }
        return standing[max(0, min(standing.count - 1, place + by))]
    }

    /// The answer it's on; nil on one that's left out.
    static func on(_ at: Int?, among standing: [Int]) -> Int? { at.flatMap { standing.contains($0) ? $0 : nil } }
}
