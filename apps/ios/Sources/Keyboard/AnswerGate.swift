import Foundation

/// Keeps a key from answering a request nobody has read. An answer types into a live agent, and a
/// request can land under a key already on its way: Return sends your message, the box empties, the
/// agent asks to run a command, and the same Return, held or pressed twice, would have said yes.
/// So a key answers only when it went down after the request had been up for a moment. One still
/// held from before went down too early, however often it repeats, until it's let go.
@MainActor
final class AnswerGate {
    /// How long a request is up before a key can answer it.
    static let settle: Duration = .milliseconds(500)

    private var request: String?
    /// A clock that only goes forward: the wall clock, set back or ahead, would hold a key for ever
    /// or let one through.
    private var up: ContinuousClock.Instant?
    private let keys: KeysDown
    private let presses: PressesDown

    init(keys: KeysDown = .shared, presses: PressesDown = .shared) {
        self.keys = keys
        self.presses = presses
    }

    /// The request that waits now (the host's `askId`), nil when none does. The same one again changes nothing.
    func asks(_ id: String?, at now: ContinuousClock.Instant = .now) {
        guard id != request else { return }
        request = id
        up = id == nil ? nil : now
    }

    /// It has just come on screen: its session was opened, perhaps with a Return still held.
    func shown(at now: ContinuousClock.Instant = .now) { up = max(up ?? now, now) }

    /// An answer is on its way: what comes next is another request, the same words or not.
    func answered(at now: ContinuousClock.Instant = .now) { shown(at: now) }

    /// Whether the key being pressed may answer; or the finger or the click, on Approve in a menu or the palette.
    func takes(at now: ContinuousClock.Instant = .now) -> Bool {
        guard let up else { return true }
        let ready = up + Self.settle
        return now >= ready && now - .seconds(presses.age()) >= ready && (keys.last.map { $0.at >= ready } ?? true)
    }
}

/// When the key last pressed went down, while it's held: from the window, which sees every
/// hardware key before whatever takes it. A held key comes again and again; its time stays the first.
@MainActor
final class KeysDown {
    static let shared = KeysDown()

    /// As `PressesDown`: one that comes again later than this was let go unseen, and is pressed anew.
    private static let repeatsWithin: Duration = .seconds(2)

    /// Nil once it's up, and for a key no hardware pressed.
    private(set) var last: (code: Int, at: ContinuousClock.Instant)?
    private var held: [Int: (first: ContinuousClock.Instant, latest: ContinuousClock.Instant)] = [:]

    func down(_ code: Int, at now: ContinuousClock.Instant = .now) {
        let first = held[code].flatMap { now - $0.latest < Self.repeatsWithin ? $0.first : nil } ?? now
        held[code] = (first, now)
        last = (code, first)
    }

    func up(_ code: Int) {
        held[code] = nil
        if last?.code == code { last = nil }
    }

    /// Command went up: with it held macOS doesn't say when another key does.
    func commandUp() { forget() }

    /// Away from the app, a key can come up unseen.
    func forget() {
        held = [:]
        last = nil
    }
}
