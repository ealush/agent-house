import Foundation

/// Keyboard movement through the Inbox's rows on a Mac: ↑ and ↓ move a highlight over the
/// sessions in the order they're listed, Return opens it, ⌘⌫ asks to terminate it (the swipe's
/// and the context menu's action, with the same confirmation).
enum InboxKeyNav {
    /// The row a step lands on: the first with no row highlighted going down, the last going up;
    /// otherwise one over, stopping at the ends (a list doesn't wrap). A highlighted row that left
    /// the list starts over, and no rows is no highlight.
    static func moved(_ keys: [String], from current: String?, by step: Int) -> String? {
        guard !keys.isEmpty else { return nil }
        guard let current, let index = keys.firstIndex(of: current) else { return step >= 0 ? keys.first : keys.last }
        return keys[min(keys.count - 1, max(0, index + step))]
    }

    /// What a key does to the highlighted row.
    enum Action: Equatable { case up, down, open, terminate }

    /// `delete` is ⌫ (or ⌦); only with ⌘, so a stray key never ends a session.
    static func action(for key: Key, command: Bool) -> Action? {
        switch key {
        case .up: return command ? nil : .up
        case .down: return command ? nil : .down
        case .return: return command ? nil : .open
        case .delete: return command ? .terminate : nil
        }
    }

    enum Key { case up, down, `return`, delete }
}
