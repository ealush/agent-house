import Foundation

/// The Inbox beside a list of every session (docs/spec/03-attention.md): only what wants your
/// attention, in the order it wants it, and how many are left. Whose session list isn't on screen
/// opens the rest under them.
struct InboxAttention: Equatable, Sendable {
    /// It can't go on, and not for want of an answer: its plan's limit, or a message that wasn't sent.
    let held: [SessionRow]
    let working: [SessionRow]
    /// Finished, and not seen since.
    let finished: [SessionRow]
    /// The rest: idle, seen, or a Chief of Staff's workers, who report to it and not to you.
    let quiet: [SessionRow]

    init(_ sections: InboxSections) {
        let rows = sections.running + sections.rest
        func isHeld(_ row: SessionRow) -> Bool { row.word == .limited || row.dto.unsent > 0 }
        held = rows.filter(isHeld)
        working = sections.running.filter { !isHeld($0) }
        finished = sections.rest.filter { !isHeld($0) && $0.dto.status == .attention }
        quiet = sections.rest.filter { !isHeld($0) && $0.dto.status != .attention }
            + rows.flatMap { sections.workers[$0.key] ?? [] }
    }

    /// Every row shown above the quiet ones, in order: what the arrow keys walk.
    var shown: [SessionRow] { held + working + finished }

    /// Nothing that wants you, whatever is quiet.
    var isEmpty: Bool { held.isEmpty && working.isEmpty && finished.isEmpty }
}

/// Holds a list's order while a pointer is moving over it, so nothing moves out from under a click;
/// the rows themselves stay as they are now.
enum HeldOrder {
    /// `now` in the order it was `held` in. One that has come since goes after them, one that's gone
    /// is gone.
    static func rows(_ now: [String], held: [String]?) -> [String] {
        guard let held else { return now }
        let here = Set(now), had = Set(held)
        return held.filter(here.contains) + now.filter { !had.contains($0) }
    }
}
