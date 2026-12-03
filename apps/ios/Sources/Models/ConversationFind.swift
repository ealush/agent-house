import Foundation

/// Find in a conversation (⌘F on the Mac, decision C): the messages whose words hold what's
/// typed, oldest first, and the one in sight. ⌘G and ⇧⌘G step through them.
struct ConversationFind: Equatable, Sendable {
    private(set) var query = ""
    /// The matching messages' transcript seqs, in order.
    private(set) var matches: [Int] = []
    private(set) var index: Int?

    var current: Int? { index.map { matches[$0] } }

    /// "3 of 7", "No matches", or nothing while the field is empty.
    var summary: String {
        if query.trimmingCharacters(in: .whitespaces).isEmpty { return "" }
        guard let index else { return "No matches" }
        return "\(index + 1) of \(matches.count)"
    }

    /// What's typed changed (or the conversation grew): the matches again, the newest one in
    /// sight, as the conversation reads from its end.
    mutating func search(_ query: String, in blocks: [FeedBlock]) {
        self.query = query
        let words = query.trimmingCharacters(in: .whitespaces)
        matches = words.isEmpty ? [] : blocks.filter { $0.text.localizedCaseInsensitiveContains(words) }.map(\.seq)
        index = matches.isEmpty ? nil : matches.count - 1
    }

    /// The next match (`by` 1) or the one before (-1), wrapping; its seq.
    mutating func step(_ by: Int) -> Int? {
        guard !matches.isEmpty else { return nil }
        index = ((index ?? 0) + by + matches.count) % matches.count
        return current
    }
}
