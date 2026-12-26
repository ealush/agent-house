import Foundation

/// What the app does with ah's alerts while it's in use (`server/apns.ts`): no banner for a
/// session you're looking at, Notification Center only while the app is in front (its own
/// nudge says it), and alerts that no longer mean anything taken out of Notification Center.
enum AlertRules {
    enum Presentation: Equatable, Sendable {
        /// Banner, Notification Center and sound: the app isn't in front.
        case banner
        /// Kept in Notification Center, quietly: the app is in front and nudges on its own.
        case listOnly
        /// Nothing: you're looking at that session.
        case nothing
    }

    /// An alert arriving while the app runs. `key` is the session it's about (nil for a stack
    /// review, which nothing in the app nudges for).
    static func presentation(key: String?, onScreen: Bool, appActive: Bool) -> Presentation {
        guard let key, !key.isEmpty else { return .banner }
        if onScreen { return .nothing }
        return appActive ? .listOnly : .banner
    }

    /// A delivered alert, as the app can read it: its id, the session it's about, and its event.
    struct Delivered: Equatable, Sendable {
        let id: String
        let key: String?
        let event: String
        /// Its host's session list is live: only then does "not waiting" mean answered.
        var live = true
    }

    /// Alerts to take out of Notification Center: "needs you" for a session that no longer
    /// waits (answered anywhere, or ended; known only while its host's list is live), and
    /// anything about a session now on screen.
    static func stale(_ delivered: [Delivered], waiting: Set<String>, seen: Set<String>) -> [String] {
        delivered.compactMap { alert in
            guard let key = alert.key else { return nil }
            if seen.contains(key) { return alert.id }
            if alert.event == "waiting", alert.live, !waiting.contains(key) { return alert.id }
            return nil
        }
    }
}

extension SessionRow {
    /// Its "finished" is its supervisor's to hear, not yours: a worker's whose alerts are muted, while
    /// its supervisor is there. As the host's push has it (`server/supervision.ts shouldMuteAlert`).
    func finishIsSupervisors(among rows: [SessionRow]) -> Bool {
        guard dto.supervision?.muteAlerts == true, let by = dto.supervision?.managedBy else { return false }
        return rows.contains { $0.uid == by && $0.host == host }
    }
}

/// The alerts ah's host sends (`server/push.ts observe`), worked out by the app from the
/// session lists it already has: for a build that can't receive the host's push (no APNs
/// capability), or a device that didn't register for it. A session that starts needing
/// you (at most once every 30 seconds), or whose turn has stayed finished a while
/// (`Finishes`), unless that's its supervisor's to hear; and the first look at a list alerts nothing.
struct AlertWatcher {
    enum Event: String, Equatable, Sendable { case waiting, done }

    struct Alert: Equatable, Sendable {
        /// Unique across hosts: "<origin>#<session key>".
        let id: String
        let event: Event
        let title: String
        let body: String
        /// Where the alert opens (`ah` payload: host and route).
        let host: String
        let uid: String
        /// One-tap Approve / Deny is safe: a plain permission prompt, and `body` says all a yes would do.
        let answerable: Bool
        /// The prompt it's about (the host's `askId`), sent back with Approve / Deny.
        var prompt: String? = nil
    }

    private var last: [String: SessionDTO.Status] = [:]
    private var primed: Set<String> = []
    private var sentAt: [String: Date] = [:]
    /// Each host's turns that have truly ended.
    private var finishes: [String: Finishes] = [:]
    static let cooldown: TimeInterval = 30

    /// When a finish still waiting could be due: look again then, even if nothing changes.
    var next: Date? { finishes.values.compactMap(\.next).min() }

    /// What an alert says a waiting session asks, as the host's do (`server/push.ts`): empty with nothing to
    /// say of it. `whole`: Approve may stand under it.
    static func asks(_ dto: SessionDTO) -> (line: String, whole: Bool) {
        let asked = AskParts.said(dto.ask, detail: dto.detail), place = AskParts.besides(dto.project)
        return (asked.line.isEmpty ? "" : "\(place.name) · \(asked.line)", asked.whole && place.plain)
    }

    /// One host's session list, as it is now. `origin` names the host's sign-in;
    /// `agentName` turns an agent id into its name ("Claude Code").
    mutating func observe(origin: String, rows: [SessionRow], now: Date = Date(), agentName: (String) -> String = { $0 }) -> [Alert] {
        var alerts: [Alert] = []
        let firstLook = !primed.contains(origin)
        primed.insert(origin)
        let finished = finishes[origin, default: Finishes()].observe(rows, now: now)
        for row in rows {
            let id = "\(origin)#\(row.key)"
            let previous = last[id]
            last[id] = row.dto.status
            guard !firstLook, let previous else { continue }
            let event: Event
            if row.dto.status == .waiting, previous != .waiting {
                if let sent = sentAt[id], now.timeIntervalSince(sent) < Self.cooldown { continue }
                event = .waiting
            } else if finished.contains(row.key), !row.finishIsSupervisors(among: rows) {
                event = .done
            } else {
                continue
            }
            sentAt[id] = now
            let title = row.title
            let asked = Self.asks(row.dto)
            // What was said last, as the host's alerts have it (`server/push.ts`), not the tool it ran.
            let fallback = row.dto.limit ?? SessionActivityRules.lastSaid(row.dto.reply, max: 240) ?? row.dto.agent.map(agentName) ?? "Shell"
            alerts.append(Alert(
                id: id,
                event: event,
                title: event == .waiting ? "\(title) needs you" : row.dto.limit != nil ? "\(title) hit its usage limit" : "\(title) finished",
                body: event == .waiting && !asked.line.isEmpty ? asked.line : "\(row.dto.project) · \(fallback)",
                host: row.host,
                uid: row.uid,
                answerable: event == .waiting && row.dto.answerable && asked.whole,
                prompt: event == .waiting ? row.dto.askId : nil
            ))
        }
        return alerts
    }
}
