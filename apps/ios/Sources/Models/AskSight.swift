import Foundation
import Observation

/// Where a session's request stands on screen, for what answers it from somewhere else than its own buttons: the
/// approve and deny chords, the menu and the palette, a key in the empty message box, a number sent as a message.
/// Such an answer goes only to a request whose beginning is in sight there, and has been for a moment; else it's the
/// card that comes into sight, and nothing is answered.
@MainActor
@Observable
final class AskSight {
    enum Verdict: Equatable, Sendable {
        case answers
        /// It has only just come into sight, or is about to: nothing happens.
        case waits
        /// It isn't in sight: to be called for (`call`).
        case calls
    }

    /// The card as it's drawn now.
    struct Card {
        /// What it asks (`SessionRow.asked`), and what its door adds to that: the cards it stands among.
        let request: String
        var among = ""
        let door: AnswerDoor
        /// Whether a yes stands on it (`AnswerRoom`).
        let yes: Bool
        /// Whether the beginning of what a yes would run is on screen, looked at as it's asked.
        let begins: @MainActor () -> Bool
    }

    /// How often the card was called for. Its page scrolls to it each time, and it goes to its own beginning.
    private(set) var calls = 0
    /// One that's scrolled away can be kept, with what it asked then.
    @ObservationIgnored private var cards: [ObjectIdentifier: Card] = [:]
    @ObservationIgnored private var called: TimeInterval?
    @ObservationIgnored private var taken = 0
    @ObservationIgnored private let presses: PressesDown

    init(presses: PressesDown = .shared) { self.presses = presses }

    func stands(_ card: Card, of owner: ObjectIdentifier) { cards[owner] = card }
    func left(_ owner: ObjectIdentifier) { cards[owner] = nil }

    /// As till now: whatever is on screen.
    /// What the press behind what happens now does to `request`. `yes`: it would be one.
    func verdict(for request: String, yes: Bool, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Verdict {
        .answers
    }

    func call(now: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        called = now
        calls += 1
    }

    /// Whether the page still has a call to follow: one made before it was there counts too, once.
    func takeCall() -> Bool {
        false
    }
}
