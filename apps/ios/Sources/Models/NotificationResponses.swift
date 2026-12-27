import Foundation

/// What a notification's `ah` payload names (`server/apns.ts`): where to go and what for, and
/// what a newer host adds: the prompt a "needs you" alert showed, and its count of sessions
/// waiting on you. The app's own alerts (`LocalAlerts`, failure notes) use the same shape.
struct PushPayload: Equatable, Sendable {
    let link: DeepLink
    /// "waiting", "done", "resolved" (a quiet push: a session stopped waiting), or the app's
    /// own "failed" (an action from a notification that didn't go through).
    let event: String
    /// The `askId` of the prompt a "needs you" alert is about. Approve and Deny send it back,
    /// and the host refuses them if the session asks something else now. Nil from older hosts.
    let prompt: String?
    /// The sending host's count of sessions waiting on you, as of this push.
    let waiting: Int?
    /// A reply that couldn't be sent from a notification, kept for the session's composer. The app's own only.
    let draft: String?
    let source: Source

    /// Who can have written it.
    enum Source: Equatable, Sendable {
        /// This app, on this device.
        case app
        /// Whoever may push to it: a host with an Apple key of its own, or the relay.
        case push
        /// The account whose secret opened its box: nobody else has it.
        case box(origin: String)
    }

    /// The account it came from, where that's known for certain. Never from what a push says of itself.
    var origin: String? {
        if case .box(let origin) = source { return origin }
        return nil
    }

    /// The job whose question an alert is about, by the alert's own id (the host's tag, `job-<id>`).
    static func question(alert id: String) -> String? { id.hasPrefix("job-") ? String(id.dropFirst(4)) : nil }

    init?(_ userInfo: [AnyHashable: Any], from source: Source = .push) {
        guard let ah = userInfo["ah"] as? [String: Any], let route = ah["route"] as? String else { return nil }
        link = DeepLink(route: route, host: ah["host"] as? String)
        event = ah["event"] as? String ?? ""
        prompt = (ah["prompt"] as? String).flatMap { $0.isEmpty || $0.count > 64 ? nil : $0 }
        waiting = (ah["waiting"] as? Int) ?? (ah["waiting"] as? NSNumber)?.intValue
        draft = source == .app ? ah["draft"] as? String : nil
        self.source = source
    }

    /// An alert as it stands in Notification Center. One with a box is read from the box, and from nothing
    /// written beside it: opened again here, whether or not the extension could as it came, and however old.
    /// - Parameter pushed: iOS says it came as a push; else the app posted it.
    init?(_ userInfo: [AnyHashable: Any], pushed: Bool, signIns: () -> [String: PushSignIn]) {
        guard pushed, SealedAlert.box(userInfo) != nil else {
            self.init(userInfo, from: pushed ? .push : .app)
            return
        }
        guard let alert = SealedAlert(userInfo, as: .alert, signIns: signIns()), let ah = alert.ah else { return nil }
        self.init(["ah": ah], from: .box(origin: alert.origin))
    }

    /// The `userInfo` of an alert the app posts itself, shaped like a host's.
    static func userInfo(host: String?, route: String, event: String, prompt: String? = nil, draft: String? = nil) -> [String: Any] {
        var ah: [String: Any] = ["v": 1, "route": route, "event": event]
        if let host { ah["host"] = host }
        if let prompt { ah["prompt"] = prompt }
        if let draft { ah["draft"] = draft }
        return ["ah": ah]
    }
}

/// A signed-in host as a notification response sees it.
struct NotifiedAccount: Equatable, Sendable {
    let origin: String
    /// The account's own hostname, and the peers it reaches.
    let hostname: String
    let peers: [String]

    func serves(_ host: String?) -> Bool {
        guard let host else { return false }
        return hostname == host || peers.contains(host)
    }
}

/// What a tap or an action on an alert does, decided against the hosts this device is signed
/// in to right now. It never falls back to some other host: an Approve meant for a host this
/// device isn't signed in to is refused here, not sent somewhere else.
enum NotificationPlan: Equatable, Sendable {
    /// Open the place in a window (on that account; nil leaves the window's own).
    case open(DeepLink, origin: String?)
    case answer(origin: String, key: String, approve: Bool, prompt: String?)
    /// `prompt`: what it asked as it alerted. "2" is a row of that request, and of no later one.
    case reply(origin: String, key: String, text: String, prompt: String? = nil)
    /// Answered on an alert the relay could have written: nothing is sent, and its session is opened
    /// to see what is really asked.
    case openInstead(DeepLink, origin: String, Doubt)
    /// Nothing can be sent: the host it's from isn't signed in here.
    case notSignedIn(host: String?)
    case nothing

    enum Doubt: Equatable, Sendable {
        /// Its host's alerts come sealed, and this one didn't.
        case unsealed
        /// It doesn't say which request it's about, so its host couldn't tell an old or made-up one.
        case unnamed
        /// Nothing proves it shows all of what a yes would do (a host older than that rule sends such an Approve).
        case partly
        /// It asks something else by now.
        case changed
        /// It waits for nothing any more, or is gone.
        case over
    }
}

enum NotificationResponses {
    /// `UNNotificationDefaultActionIdentifier` and `UNNotificationDismissActionIdentifier`.
    static let defaultAction = "com.apple.UNNotificationDefaultActionIdentifier"
    static let dismissAction = "com.apple.UNNotificationDismissActionIdentifier"
    static let approveAction = "AH_APPROVE"
    static let denyAction = "AH_DENY"
    static let replyAction = "AH_REPLY_SEND"

    /// The signed-in account that serves the alert's host. An alert without a host (an old
    /// one) belongs to the only signed-in account, or to none.
    static func account(for payload: PushPayload, in accounts: [NotifiedAccount]) -> NotifiedAccount? {
        // Whatever host it names: one signed in to can't send you to another.
        if let origin = payload.origin { return accounts.first { $0.origin == origin } }
        let link = payload.link
        if let host = link.host { return accounts.first { $0.serves(host) } }
        return accounts.count == 1 ? accounts.first : nil
    }

    /// - Parameter relayed: whose alerts come through the relay. A push without a box isn't from one of those, and
    ///   once there is one, the relay could write such a push in any host's name.
    static func plan(_ payload: PushPayload, action: String, reply: String?, accounts: [NotifiedAccount], relayed: RelayedHosts = .none) -> NotificationPlan {
        let account = account(for: payload, in: accounts)
        if action != defaultAction, action != dismissAction, payload.source == .push, let account, relayed.contains(account.origin) {
            return .openInstead(payload.link, origin: account.origin, .unsealed)
        }
        switch action {
        case dismissAction:
            return .nothing
        case approveAction, denyAction:
            guard let account else { return .notSignedIn(host: payload.link.host) }
            guard let key = payload.link.sessionKey(localHost: account.hostname) else { return .open(payload.link, origin: account.origin) }
            // With the request's id, its host refuses an answer to anything but what it asks now.
            if payload.source == .push, payload.prompt == nil, relayed.any { return .openInstead(payload.link, origin: account.origin, .unnamed) }
            return .answer(origin: account.origin, key: key, approve: action == approveAction, prompt: payload.prompt)
        case replyAction:
            let text = reply?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard let account else { return text.isEmpty ? .open(payload.link, origin: nil) : .notSignedIn(host: payload.link.host) }
            guard !text.isEmpty, let key = payload.link.sessionKey(localHost: account.hostname) else { return .open(payload.link, origin: account.origin) }
            return .reply(origin: account.origin, key: key, text: text, prompt: payload.prompt)
        default:
            return .open(payload.link, origin: account?.origin)
        }
    }

    /// Why an Approve pressed without the app open isn't sent; nil: it may be. Only for the very request that
    /// was just read (`dto`), and only if `shown`, the words it was pressed under, are word for word what
    /// that request `said`, proven whole: a forwarded one has a note before the command, an older host's
    /// may lack its end. Nothing is left for a host to refuse: an older one might not.
    static func doubt(_ dto: SessionDTO?, prompt: String?, shown: String?, as said: (SessionDTO) -> (line: String, whole: Bool)) -> NotificationPlan.Doubt? {
        guard let dto, dto.status == .waiting else { return .over }
        guard prompt == nil || dto.askId == prompt else { return .changed }
        let asked = said(dto)
        guard asked.whole, shown == asked.line else { return .partly }
        return dto.askId == nil ? .unnamed : nil
    }

    /// An Approve from an alert, once it's known what the session asks: sent, or the session opened.
    static func checked(_ plan: NotificationPlan, shown: String, asks dto: SessionDTO?, link: DeepLink) -> NotificationPlan {
        guard case .answer(let origin, let key, true, let prompt) = plan else { return plan }
        if let doubt = doubt(dto, prompt: prompt, shown: shown, as: { AlertWatcher.asks($0) }) { return .openInstead(link, origin: origin, doubt) }
        return .answer(origin: origin, key: key, approve: true, prompt: dto?.askId)
    }

    /// The note posted when an action from a notification didn't go through: what happened,
    /// in words that don't claim more than the app knows. Nil when it went through.
    struct Failure: Equatable, Sendable {
        let title: String
        let body: String
    }

    static func failure(_ plan: NotificationPlan, error: APIError?, hostname: String?, keeps: Bool = true) -> Failure? {
        let host = hostname ?? "its host"
        switch plan {
        case .notSignedIn(let name):
            return Failure(title: "Nothing was sent", body: "This device isn’t signed in to \(name ?? "that host"). Open Agent House to sign in.")
        case .answer(_, _, let approve, _):
            guard let error else { return nil }
            let verb = approve ? "approved" : "denied"
            switch error {
            case .promptChanged:
                return Failure(title: "Not \(verb)", body: "It’s asking something else now. Open it to see what.")
            case .notAYes:
                return Failure(title: "Not \(verb)", body: AnswerOutcome.notAYesWords)
            case .notWaiting, .conflict, .notFound:
                return Failure(title: "Not \(verb)", body: "It’s no longer waiting on that: answered elsewhere, or it moved on.")
            case .unauthorized:
                return Failure(title: "Not \(verb)", body: "Your sign-in to \(host) ended. Open Agent House to sign in again.")
            case .transport:
                return Failure(title: "Couldn’t reach \(host)", body: "Agent House couldn’t confirm it was \(verb). Open it to see where it stands.")
            default:
                return Failure(title: "Not \(verb)", body: error.message)
            }
        case .reply:
            guard let error else { return nil }
            let kept = keeps ? "Your words are kept: tap" : "Tap"
            switch error {
            case .unauthorized:
                return Failure(title: "Reply not sent", body: "Your sign-in to \(host) ended. \(kept) to open it.")
            case .transport:
                return Failure(title: "Couldn’t reach \(host)", body: "Agent House couldn’t confirm your reply was sent. \(kept) to check.")
            default:
                return Failure(title: "Reply not sent", body: "\(error.message) \(kept) to open it.")
            }
        case .openInstead(_, _, .unnamed):
            return Failure(title: "Nothing was sent", body: "This alert doesn’t say which request it’s about, so it can’t be answered from here. Open it to see what’s asked.")
        case .openInstead(_, _, .partly):
            return Failure(title: "Nothing was sent", body: "This alert may not show all of what’s asked, so it can’t be approved from here. Open it to read all of it.")
        case .openInstead(_, _, .changed):
            return Failure(title: "Nothing was sent", body: "It’s asking something else now. Open it to see what.")
        case .openInstead(_, _, .over):
            return Failure(title: "Nothing was sent", body: AnswerOutcome.overWords)
        case .openInstead(_, _, .unsealed):
            return Failure(title: "Nothing was sent", body: "This alert wasn’t sealed by \(host), so it can’t be answered from here. Open it to see what’s asked.")
        case .open, .nothing:
            return nil
        }
    }
}

/// The host-side count of sessions waiting on you, per signed-in host, for the icon badge
/// when the app is woken by a host's push and its own lists may be out of date.
struct BadgeLedger: Equatable, Sendable {
    private(set) var counts: [String: Int]

    init(_ counts: [String: Int] = [:]) { self.counts = counts }

    /// A live list (or a push) says `origin` has `count` sessions waiting.
    mutating func set(_ count: Int, for origin: String) { counts[origin] = max(0, count) }
    /// Only hosts still signed in count.
    mutating func keep(_ origins: Set<String>) { counts = counts.filter { origins.contains($0.key) } }
    var total: Int { counts.values.reduce(0, +) }
}
