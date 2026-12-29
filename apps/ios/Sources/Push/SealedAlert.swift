import Foundation

/// A push that came through the relay, `{ aps, ah: { v: 2, box } }`, once its box is open: what its host
/// meant by it. The app's notification extension and the app itself both read them here.
struct SealedAlert {
    /// The host whose secret opened it, by its account's origin: what the box says of itself isn't needed for that.
    let origin: String
    let at: Date
    /// As a host with an Apple key of its own sends them.
    let aps: [String: Any]
    let ah: [String: Any]?

    /// A box this old isn't news any more.
    static let news: TimeInterval = 3600

    static func box(_ userInfo: [AnyHashable: Any]) -> String? { (userInfo["ah"] as? [String: Any])?["box"] as? String }

    /// Nil: not from the relay, or for no sign-in this device still has. A box names no host, so each
    /// one's secret is tried.
    init?(_ userInfo: [AnyHashable: Any], as kind: PushBox.Kind, signIns: [String: PushSignIn]) {
        guard let box = Self.box(userInfo) else { return nil }
        for (origin, signIn) in signIns {
            guard let opened = try? PushBox.open(box, as: kind, with: signIn.secret) else { continue }
            guard let json = try? JSONSerialization.jsonObject(with: opened.json) as? [String: Any], let aps = json["aps"] as? [String: Any] else { return nil }
            self.origin = origin
            at = opened.at
            self.aps = aps
            ah = json["ah"] as? [String: Any]
            return
        }
        return nil
    }

    func isNews(at now: Date) -> Bool { now.timeIntervalSince(at) <= Self.news }

    /// The host's sessions waiting on you, as of this push.
    var count: Int? { Self.number(ah?["waiting"]) ?? Self.number(aps["badge"]) }

    private static func number(_ value: Any?) -> Int? { (value as? Int) ?? (value as? NSNumber)?.intValue }
}

/// What the extension makes of an alert before iOS shows it. Without one of these the placeholder stays
/// ("Agent House: Something needs a look"): no secret yet after a restart, a host signed out of, or an old box.
struct AlertWords {
    let title: String
    /// Empty where the host was asked to keep it private: the placeholder's own words go too.
    let body: String
    /// Over every host this device is signed in to.
    let badge: Int?
    let sound: Bool
    let thread: String
    /// The actions under it; only the app's own.
    let category: String
    let timeSensitive: Bool
    /// What stays on it: the box, which the app opens again for a tap, Approve, Deny and Reply. What's written
    /// beside it only says which older alert a newer one replaces.
    let userInfo: [String: Any]
    let origin: String
    /// This host's part of the badge.
    let count: Int?

    static let categories: Set<String> = ["AH_APPROVAL", "AH_REPLY"]
}

extension AlertWords {
    init?(_ userInfo: [AnyHashable: Any], signIns: [String: PushSignIn], counts: [String: Int], now: Date = Date()) {
        guard let alert = SealedAlert(userInfo, as: .alert, signIns: signIns), alert.isNews(at: now), let box = SealedAlert.box(userInfo), let ah = alert.ah,
              let words = alert.aps["alert"] as? [String: Any], let title = words["title"] as? String, !title.isEmpty else { return nil }
        self.title = title
        body = words["body"] as? String ?? ""
        origin = alert.origin
        count = alert.count
        badge = alert.count.map { count in counts.merging([alert.origin: count]) { $1 }.values.reduce(0) { $0 + max(0, $1) } }
        sound = alert.aps["sound"] != nil
        thread = alert.aps["thread-id"] as? String ?? ""
        let category = alert.aps["category"] as? String ?? ""
        self.category = Self.categories.contains(category) ? category : ""
        timeSensitive = alert.aps["interruption-level"] as? String == "time-sensitive"
        self.userInfo = ["ah": ah.merging(["v": 2, "box": box, "origin": alert.origin]) { $1 }]
    }

    /// An alert in Notification Center, as the extension finds it.
    struct Delivered {
        let id: String
        let thread: String
        let userInfo: [AnyHashable: Any]
    }

    /// The alerts this one takes the place of: the same session's, from the same host. A note the app left
    /// there itself (an answer that didn't go through) stays.
    struct Older: Sendable {
        let thread: String
        let origin: String

        func among(_ delivered: [Delivered]) -> [String] {
            guard !thread.isEmpty else { return [] }
            return delivered.filter { other in
                guard other.thread == thread, let ah = other.userInfo["ah"] as? [String: Any], ah["event"] as? String != "failed" else { return false }
                return ah["origin"] as? String == origin
            }.map(\.id)
        }
    }

    var older: Older { Older(thread: thread, origin: origin) }
}

/// Each host's last count of sessions waiting on you, for the badge while the app is closed: a host's own
/// push knows only its own.
struct PushCounts: Sendable {
    let store: any SecretStore
    static let account = "push-counts"

    func all() -> [String: Int] {
        guard let data = try? store.data(for: Self.account) else { return [:] }
        return (try? JSONDecoder().decode([String: Int].self, from: data)) ?? [:]
    }

    func save(_ counts: [String: Int]) throws {
        guard counts != all() else { return }
        try store.set(counts.isEmpty ? nil : JSONEncoder().encode(counts), for: Self.account)
    }
}
