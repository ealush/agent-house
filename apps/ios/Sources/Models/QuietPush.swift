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
        var userInfo = userInfo
        if SealedAlert.box(userInfo) != nil {
            guard let sealed = SealedAlert(userInfo, as: .quiet, signIns: signIns), sealed.isNews(at: now) else { return nil }
            origin = sealed.origin
            waiting = sealed.count
            // A count alone has nothing else in it.
            guard let inside = sealed.userInfo else {
                if waiting == nil { return nil }
                return
            }
            userInfo = inside
        }
        guard let payload = PushPayload(userInfo) else { return nil }
        origin = NotificationResponses.account(for: payload, in: accounts)?.origin
        waiting = payload.waiting
        resolved = payload.event == "resolved" ? payload.link : nil
    }
}
