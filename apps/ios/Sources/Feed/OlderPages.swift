import Foundation

/// Reading in the page before the oldest message shown: when it's asked for, and what the button over the
/// messages says. The transcript asks by itself near its top, at every step of a scroll there, so what keeps it
/// to one request, and quiet after one that failed, is here.
struct OlderPages: Equatable, Sendable {
    enum Phase: Equatable, Sendable {
        case idle
        /// A request is out.
        case loading
        /// The last one failed.
        case failed

        /// Without a connection nothing is loading, and nothing to press would help: it loads once it's back.
        func words(live: Bool) -> String {
            switch self {
            case .loading: Self.loadingWords
            case .failed where live: Self.failedWords
            default: Self.idleWords
            }
        }

        static let idleWords = "Earlier messages"
        static let loadingWords = "Loading…"
        static let failedWords = "Couldn’t load earlier messages. Try again"
    }

    enum Answer: Equatable, Sendable {
        case added
        /// The page was empty.
        case nothing
        case failed
        /// No request went out (no connection, nothing older), or the transcript is another one since.
        case notAsked
    }

    private(set) var phase = Phase.idle
    /// Asked for nothing: until another drag, or the connection comes back, nothing asks by itself.
    private var spent = false
    private var failures = 0
    private var notBefore = Date.distantPast
    private var live = false

    /// The pauses after one failure, two, and so on.
    static let pauses: [TimeInterval] = [2, 4, 8, 16, 30]

    /// The transcript is near its top: true when the page before is to be asked for now.
    mutating func nearTop(hasOlder: Bool, now: Date = .now) -> Bool {
        guard hasOlder, live, phase != .loading, !spent, now >= notBefore else { return false }
        phase = .loading
        return true
    }

    /// Asked for by hand, without a pause.
    mutating func pressed(hasOlder: Bool) -> Bool {
        guard hasOlder, live, phase != .loading else { return false }
        phase = .loading
        return true
    }

    mutating func answered(_ answer: Answer, now: Date = .now) {
        switch answer {
        case .added:
            phase = .idle
            (spent, failures, notBefore) = (false, 0, .distantPast)
        case .failed:
            phase = .failed
            spent = true
            notBefore = now + Self.pauses[min(failures, Self.pauses.count - 1)]
            failures += 1
        case .nothing, .notAsked:
            phase = .idle
            spent = true
        }
    }

    /// A finger starts another drag.
    mutating func dragBegan() { spent = false }

    /// The connection as it is now. Back again, what failed without it counts no more.
    mutating func connection(live now: Bool) {
        defer { live = now }
        guard now, !live else { return }
        (spent, failures, notBefore) = (false, 0, .distantPast)
        if phase == .failed { phase = .idle }
    }
}
