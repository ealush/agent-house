import Foundation

/// Keeps a key from answering a request nobody has read. An answer types into a live agent, and a
/// request can land under a key already on its way: Return sends your message, the box empties, the
/// agent asks to run a command, and the same Return, held or pressed twice, would have said yes.
/// So a key answers only when it went down after the request had been up for a moment. One still
/// held from before went down too early, however often it repeats, until it's let go.
@MainActor
final class AnswerGate {
    /// How long a request is up before a key can answer it.
    static let settle: TimeInterval = 0.5

    private var request: String?
    private var up = Date.distantPast
    private let keys: KeysDown

    init(keys: KeysDown = .shared) { self.keys = keys }

    /// The request that waits now (the host's `askId`), nil when none does. The same one again changes nothing.
    func asks(_ id: String?, at now: Date = Date()) {
        guard id != request else { return }
        request = id
        if id != nil { up = now }
    }

    /// It has just come on screen: its session was opened, perhaps with a Return still held.
    func shown(at now: Date = Date()) { up = max(up, now) }

    /// An answer is on its way: what comes next is another request, the same words or not.
    func answered(at now: Date = Date()) { shown(at: now) }

    /// Whether the key being pressed may answer.
    func takes(at now: Date = Date()) -> Bool {
        let ready = up.addingTimeInterval(Self.settle)
        return now >= ready && (keys.last.map { $0.at >= ready } ?? true)
    }
}

/// When the key last pressed went down, while it's held: from the window, which sees every
/// hardware key before whatever takes it. A held key comes again and again; its time stays the first.
@MainActor
final class KeysDown {
    static let shared = KeysDown()

    /// Nil once it's up, and for a key no hardware pressed.
    private(set) var last: (code: Int, at: Date)?
    private var held: [Int: Date] = [:]

    func down(_ code: Int, at now: Date = Date()) {
        let first = held[code] ?? now
        held[code] = first
        last = (code, first)
    }

    func up(_ code: Int) {
        held[code] = nil
        if last?.code == code { last = nil }
    }

    /// Away from the app, a key can come up unseen.
    func forget() {
        held = [:]
        last = nil
    }
}
