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

    /// At most two thirds of the room; past that its words scroll.
    var cardHeight: Double { min(max(0, card), (height * 2 / 3).rounded(.down)) }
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

    /// A drag by so many rows (down is more than 0, to what's above): the rows here come into sight first, and what's
    /// left over is the host's, to scroll its history by.
    mutating func drag(_ rows: Int) -> Int {
        let from = up, to = min(max(0, from - rows), furthest)
        dragged = to < furthest ? to : nil
        return rows - (from - to)
    }
}
