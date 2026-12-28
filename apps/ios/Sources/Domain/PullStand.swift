import Foundation

/// How a pull request a session names stands now (`GET /api/review/pulls/states`, `features.reviewPullStates`).
struct PullStand: Codable, Equatable, Sendable {
    enum State: String, Codable, Sendable { case open, draft, merged, closed }
    /// `unknown`: GitHub won't say (a token that may not read them).
    enum Checks: String, Codable, Sendable { case pass, fail, pending, unknown }

    let number: Int
    let title: String
    let url: String
    let state: State
    /// nil: it has none.
    let checks: Checks?
    /// When it stood so, in seconds since 1970; `current` false: GitHub gave no word since.
    let at: Double
    let current: Bool

    /// The mark on its point and its name. ah's web/pullStands.ts is the same; both are held to
    /// `packages/protocol/pull-stands.json`. `missing`: no pull request has the number.
    enum Mark: String, Sendable, CaseIterable { case pass, fail, pending, merged, closed, draft, open, old, missing = "none" }

    var mark: Mark {
        if state == .merged { return .merged }
        if !current { return .old }
        switch (state, checks) {
        case (.closed, _): return .closed
        case (_, .fail): return .fail
        case (.draft, _): return .draft
        case (_, .pass): return .pass
        case (_, .pending): return .pending
        case (_, .unknown), (_, nil): return .open
        }
    }

    /// That in words, for VoiceOver and its card. `time`: how a moment is written.
    func words(_ time: (Double) -> String) -> String {
        if state == .merged { return "Merged" }
        guard current else {
            let was: String
            switch (state, checks) {
            case (.closed, _): was = "Closed"
            case (.draft, _): was = "A draft"
            case (_, .pass): was = "Checks had passed"
            case (_, .fail): was = "Checks had failed"
            case (_, .pending): was = "Checks were running"
            case (_, .unknown), (_, nil): was = "Open"
            }
            return "\(was) at \(time(at)). No word from GitHub since"
        }
        if state == .closed { return "Closed" }
        let how: String? = switch checks {
        case .pass: "hecks passed"
        case .fail: "hecks failed"
        case .pending: "hecks are running"
        case .unknown: "hecks unknown"
        case nil: nil
        }
        if state == .draft { return how.map { "Draft, c\($0)" } ?? "Draft" }
        if checks == .unknown { return "Open, checks unknown" }
        return how.map { "C\($0)" } ?? "Open, no checks"
    }
}

/// What was heard of a pull request a session names.
enum PullWord: Equatable, Sendable {
    case stands(PullStand)
    /// No pull request has its number.
    case missing
    /// There's no word on it so far.
    case silent

    var stand: PullStand? { if case .stands(let stand) = self { stand } else { nil } }

    var mark: PullStand.Mark {
        switch self {
        case .stands(let stand): stand.mark
        case .missing: .missing
        case .silent: .old
        }
    }

    func words(_ time: (Double) -> String) -> String {
        switch self {
        case .stands(let stand): stand.words(time)
        case .missing: "No pull request by this number"
        case .silent: "No word from GitHub yet"
        }
    }
}
