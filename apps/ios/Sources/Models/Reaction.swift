import Foundation

/// A reaction to one block of an agent's reply (VIEW-5): a few common answers, sent at once as
/// your message. The block goes quoted, the reaction under it in words the agent reads as an
/// answer, so it knows what you mean and what about:
///
///     > the paragraph you reacted to
///
///     👍 Agree
///
/// The web offers the same, in the same order (`web/reactions.ts`).
struct Reaction: Equatable, Hashable, Sendable, Identifiable {
    let emoji: String
    let label: String

    var id: String { label }

    /// What it says under its quote, and what it's called aloud.
    var words: String { "\(emoji) \(label)" }

    /// The reactions, in the order they're offered.
    static let all: [Reaction] = [
        Reaction(emoji: "👍", label: "Agree"),
        Reaction(emoji: "👎", label: "Disagree"),
        Reaction(emoji: "❓", label: "Explain"),
        Reaction(emoji: "✅", label: "Do it"),
        Reaction(emoji: "🚢", label: "Ship it"),
    ]
}
