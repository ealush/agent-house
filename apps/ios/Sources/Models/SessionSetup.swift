import Foundation

/// How a session's own checkout was set up, in words (`apps/server/web/setupSays.ts`).
extension SetupWords {
    /// The line of what a command printed that says why it failed: the first that names an error with more than its
    /// code, else the last one with anything in it.
    static func reason(_ said: String) -> String {
        func has(_ line: String, _ pattern: String) -> Bool { line.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil }
        let lines = said.split(whereSeparator: \.isNewline).map { $0.drop { " \t│├╰└─▶×✖✕".contains($0) }.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let named = lines.filter {
            has($0, #"error(?=[:\s!\[(]|$)|\bERR[_!]|\bfailed\b|\bfatal\b|not found|cannot|can[’']t|denied|no such"#) && !has($0, #"\bwarn(ing)?\b|\b(0|no) errors?\b"#)
        }
        // What stands around an error's words and tells nobody anything.
        func telling(_ line: String) -> Bool {
            line.split(whereSeparator: \.isWhitespace).filter { $0.range(of: #"^(npm|[Ee]rror:?|ERR!?|code|E[A-Z0-9_]+)$"#, options: .regularExpression) == nil }.count > 2
        }
        return named.first(where: telling) ?? named.first ?? lines.last ?? ""
    }

    /// It for a place that opens by itself, for whoever sees the screen. Nil: it looks as if it holds a key, and waits for a press.
    static func openly(_ reason: String) -> String? { holdsKey(reason) ? nil : reason }
    static let keyKept = "Its last words look like they hold a key, so they aren’t shown here."

    /// How a session's own setup went. `note`: the rest of it; `bad`: something may be missing in its checkout.
    struct Says: Equatable, Sendable {
        var says: String
        var note = ""
        var bad = false
        /// Its command ended with an error: what it said can be read, and it can be run again.
        var failed = false
        var exit: Int?
        /// Epoch seconds since it runs.
        var since: Double?
        /// Epoch seconds when it ran, for one whose end nobody knows.
        var ran: Double?

        /// Shown under the session's header by itself: while it runs, since its agent hasn't started, and once it failed,
        /// until you put it away. The rest is there to be asked for.
        func speaksUp(again: Bool, hidden: Bool) -> Bool { again || since != nil || (failed && !hidden) }

        /// Under the session's header. While it runs again, not how it ended before: that would read as this run's end.
        func title(again: Bool) -> String { again ? "Setup runs again" : says }
        func detail(again: Bool, on host: String? = nil) -> String {
            again ? "The agent goes on beside it." : (ran.map { "It ran \(Date(timeIntervalSince1970: $0).formatted(date: .abbreviated, time: .shortened)). " } ?? "") + note + (host.map { " It ran on \($0): what it said is there." } ?? "")
        }
    }

    private static let without = [
        "ask": "Nobody has answered yet how this project’s new checkouts are set up.",
        "changed": "The setup this project proposes has changed, and nobody has looked at it yet.",
        "untrusted": "The project wasn’t trusted yet.",
        "error": "Its setup couldn’t be read.",
    ]

    /// Nil while there's nothing to say. `who` started after it: its agent, or a shell.
    static func says(_ s: SessionSetupDTO?, who: String = "agent") -> Says? {
        guard let s else { return nil }
        let left = s.left.map { "\($0.path) \($0.why)" }.joined(separator: "; ")
        let and = left.isEmpty ? "" : " Not copied: \(left)."
        let missing = "The \(who) started without it, so what it installs or makes may be missing here.\(and)"
        switch s.state {
        case "running":
            // One that waits for you is a request, and says so itself.
            return s.why == nil ? Says(says: "Setting up", note: "Its \(who) starts once this is over.", since: s.at) : nil
        case "failed":
            if s.exit == 130 { return Says(says: "Setup stopped", note: missing, bad: true) }
            return Says(says: "Setup failed", note: missing, bad: true, failed: true, exit: s.exit)
        case "without":
            return Says(says: "No setup", note: "It started without one. \(s.why.flatMap { without[$0] } ?? "")".trimmingCharacters(in: .whitespaces), bad: true)
        case "done":
            guard !s.left.isEmpty else { return nil }
            return Says(says: s.left.count == 1 ? "1 file not copied" : "\(s.left.count) files not copied", note: "\(left).", bad: true)
        default: return Says(says: "Setup may be unfinished", note: "How it ended wasn’t seen, so what it installs or makes may be missing here.\(and)", bad: true, ran: s.at)
        }
    }
}
