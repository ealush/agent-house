import Foundation

/// A push that shows nothing: what the app takes from it when iOS wakes it for one, from a host's own
/// Apple key or through the relay.
struct QuietPush: Equatable, Sendable {
    /// Whose sessions waiting on you it counts.
    var origin: String?
    var waiting: Int?
    /// The session that no longer waits: its "needs you" alert comes down.
    var resolved: DeepLink?

    /// Nil: nothing of ours, or nothing to go by any more.
    init?(_ userInfo: [AnyHashable: Any], signIns: [String: PushSignIn], accounts: [NotifiedAccount], now: Date = Date()) {
        guard SealedAlert.box(userInfo) != nil else {
            guard let payload = PushPayload(userInfo) else { return nil }
            let from = NotificationResponses.account(for: payload, in: accounts)?.origin
            // One whose pushes come sealed didn't send this.
            if let from, signIns[from]?.sealed != nil { return nil }
            origin = from
            waiting = payload.waiting
            resolved = payload.event == "resolved" ? payload.link : nil
            return
        }
        guard let push = SealedAlert(userInfo, as: .quiet, signIns: signIns), push.isNews(at: now) else { return nil }
        let payload = push.ah.flatMap { PushPayload(["ah": $0], from: .box(origin: push.origin)) }
        // A count alone has nothing else in it.
        guard payload != nil || push.count != nil else { return nil }
        origin = push.origin
        waiting = push.count
        resolved = payload?.event == "resolved" ? payload?.link : nil
    }
}
