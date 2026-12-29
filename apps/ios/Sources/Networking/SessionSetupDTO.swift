import Foundation

/// How a session's own checkout was set up (a window's `setup`).
struct SessionSetupDTO: Codable, Equatable, Sendable {
    struct Left: Codable, Equatable, Sendable {
        let path: String
        let why: String
    }
    /// "running" (its agent starts after it), "done", "failed", "unknown", "without"; a newer one reads as unknown.
    let state: String
    /// Epoch seconds: since when it runs, or when it ended.
    let at: Double?
    let command: String?
    let exit: Int?
    /// Why it started without one.
    let why: String?
    /// Files that weren't copied.
    let left: [Left]
    /// Since when its command runs once more, in the session's terminal; its agent goes on.
    let again: Double?

    /// This time of it, among all sessions': one that goes wrong anew is another.
    func name(_ uid: String) -> String { "\(uid) \(state) \(Int(at ?? 0))" }
}

/// `GET /api/sessions/:uid/setup`: the end of what a setup that failed printed, nil when that isn't kept.
struct SetupSaidDTO: Codable, Equatable, Sendable {
    /// Nil for a session that started without a setup.
    let command: String?
    let said: String?
    /// There was more before it.
    let cut: Bool
    /// The line you agree to at this moment, that running it again would run; or why there's none.
    struct Now: Codable, Equatable, Sendable {
        let command: String?
        /// What it runs with.
        var env: CheckoutSetupDTO.Variables? = nil
        let why: String?
        /// The session's own checkout, where it runs, wherever its window is by now. Nil when that's gone.
        var root: String? = nil
        /// Whose setup it is, by its path.
        var project: String? = nil
    }
    let now: Now
}
