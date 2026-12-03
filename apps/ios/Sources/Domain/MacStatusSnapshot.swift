import Foundation

/// A compact, platform-agnostic summary of a live session for native macOS surfaces
/// (Dock menu, menu-bar status item). Pure Foundation so it compiles in AgentHubKit
/// and all extensions without pulling in UIKit or AppKit.
struct MacSessionSummary: Equatable, Sendable {
    let origin: String
    /// Nil for the account's own host; peer hostname for sessions on a peer host.
    let peerHost: String?
    let uid: String
    let title: String
    let subtitle: String
    let waiting: Bool
    let working: Bool
    let lastActive: Double

    /// Stable wire identifier passed across the AppKit plugin boundary.
    var identifier: String {
        Self.encodeIdentifier(origin: origin, peerHost: peerHost, uid: uid)
    }

    private static let separator: Character = "\u{001F}"

    static func encodeIdentifier(origin: String, peerHost: String?, uid: String) -> String {
        "\(origin)\(separator)\(peerHost ?? "")\(separator)\(uid)"
    }

    static func decodeIdentifier(_ id: String) -> (origin: String, peerHost: String?, uid: String)? {
        let parts = id.split(separator: separator, omittingEmptySubsequences: false)
        guard parts.count == 3 else { return nil }
        let origin = String(parts[0])
        let host = parts[1].isEmpty ? nil : String(parts[1])
        let uid = String(parts[2])
        guard !origin.isEmpty, !uid.isEmpty else { return nil }
        return (origin, host, uid)
    }
}

/// Snapshot of live sessions ordered for macOS Dock and menu-bar menus:
/// waiting sessions first (most recent first), then working/idle sessions (working before idle,
/// most recent first), with titles and subtitles sanitized and capped for menu readability.
struct MacStatusSnapshot: Equatable, Sendable {
    let waiting: [MacSessionSummary]
    let active: [MacSessionSummary]
    let totalWaiting: Int
    let totalActive: Int

    static let empty = MacStatusSnapshot(waiting: [], active: [], totalWaiting: 0, totalActive: 0)

    static func build(
        from sessions: [MacSessionSummary],
        maxWaiting: Int = 8,
        maxActive: Int = 8
    ) -> MacStatusSnapshot {
        let cleaned = sessions.map { item in
            MacSessionSummary(
                origin: item.origin,
                peerHost: item.peerHost,
                uid: item.uid,
                title: sanitize(item.title, fallback: "Session", maxLength: 56),
                subtitle: sanitize(item.subtitle, fallback: "", maxLength: 48),
                waiting: item.waiting,
                working: item.working,
                lastActive: item.lastActive
            )
        }

        let allWaiting = cleaned
            .filter(\.waiting)
            .sorted { lhs, rhs in
                if lhs.lastActive != rhs.lastActive { return lhs.lastActive > rhs.lastActive }
                return lhs.title.localizedCaseInsensitiveCompare(rhs.title) == .orderedAscending
            }

        let allActive = cleaned
            .filter { !$0.waiting }
            .sorted { lhs, rhs in
                if lhs.working != rhs.working { return lhs.working && !rhs.working }
                if lhs.lastActive != rhs.lastActive { return lhs.lastActive > rhs.lastActive }
                return lhs.title.localizedCaseInsensitiveCompare(rhs.title) == .orderedAscending
            }

        return MacStatusSnapshot(
            waiting: Array(allWaiting.prefix(max(0, maxWaiting))),
            active: Array(allActive.prefix(max(0, maxActive))),
            totalWaiting: allWaiting.count,
            totalActive: allActive.count
        )
    }

    /// Summary line for the menu-bar popover/menu header.
    var summaryText: String {
        if totalWaiting > 0 {
            return totalWaiting == 1 ? "1 session needs you" : "\(totalWaiting) sessions need you"
        }
        if totalActive > 0 {
            return totalActive == 1 ? "All quiet · 1 session" : "All quiet · \(totalActive) sessions"
        }
        return "No active sessions"
    }

    /// Property-list payload for the Objective-C AppKit plugin bridge.
    func bridgePayload() -> [[String: Any]] {
        (waiting + active).map { item in
            [
                "id": item.identifier,
                "title": item.title,
                "subtitle": item.subtitle,
                "waiting": item.waiting,
                "working": item.working,
            ]
        }
    }

    static func sanitize(_ raw: String, fallback: String, maxLength: Int) -> String {
        let collapsed = raw
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\t", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !collapsed.isEmpty else { return fallback }
        guard collapsed.count > maxLength, maxLength > 1 else { return collapsed }
        return String(collapsed.prefix(maxLength - 1)).trimmingCharacters(in: .whitespaces) + "…"
    }
}
